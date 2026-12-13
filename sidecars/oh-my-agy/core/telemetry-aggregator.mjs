/**
 * Infer a model's context window capacity (in tokens) from its identifier.
 */
export function inferContextWindowMax(modelName) {
  const name = String(modelName || '').trim().toLowerCase();
  if (!name || name === 'auto') return 512_000;
  if (name.includes('gemini')) return 512_000;
  if (name.includes('claude')) {
    if (name.includes('1m')) return 1_000_000;
    if (name.includes('5-5') || name.includes('5.5')) return 512_000;
    return 200_000;
  }
  if (name.includes('gpt-5') || name.includes('gpt5')) return 400_000;
  if (name.includes('gpt-4.1') || name.includes('gpt4.1')) return 1_000_000;
  if (name.includes('gpt-') || /\bo[134](?:\b|-)/.test(name)) return 200_000;
  if (name.includes('kimi') || name.includes('qwen') || name.includes('deepseek')) return 128_000;
  return 200_000;
}

/**
 * Compute agent breakdown, model breakdown (token-weighted speed & share %),
 * context breakdown, and stage distribution for one conversation.
 */
export function aggregateConversationUsage(conv) {
  const safeTotal = Math.max(0, Number(conv.totalTokens) || 0);
  const subagents = Array.isArray(conv.subagents) ? conv.subagents : [];
  const subTotalTokens = subagents.reduce((sum, s) => sum + Math.max(0, Number(s.tokens) || 0), 0);
  const modelStatsEntries = conv.modelStats && typeof conv.modelStats === 'object'
    ? Object.entries(conv.modelStats)
    : [];
  const hasModelStats = modelStatsEntries.length > 0;
  const mainAgentTokens = hasModelStats ? safeTotal : Math.max(0, safeTotal - subTotalTokens);
  const rawGrandTotal = mainAgentTokens + subTotalTokens;
  const grandTotalDiv = Math.max(1, rawGrandTotal);

  const modelMap = new Map();
  const recordModel = (modelName, tokens, speed, agentInc = 1) => {
    const key = modelName || 'Unknown';
    const cur = modelMap.get(key) || {
      model: key,
      tokens: 0,
      weightedSpeed: 0,
      rawSpeedSum: 0,
      agentCount: 0
    };
    const t = Math.max(0, Number(tokens) || 0);
    const sp = Math.max(0, Number(speed) || 0);
    cur.tokens += t;
    cur.weightedSpeed += t * sp;
    cur.rawSpeedSum += sp;
    cur.agentCount += agentInc;
    modelMap.set(key, cur);
  };

  if (hasModelStats) {
    for (const [modelName, st] of modelStatsEntries) {
      const t = Math.max(0, Number(st?.tokens) || 0);
      const avgSp = st?.speedTokens > 0 ? st.weightedSpeed / st.speedTokens : 0;
      recordModel(modelName, t, avgSp, 1);
    }
  } else if (conv.modelName || mainAgentTokens > 0 || subagents.length > 0) {
    recordModel(conv.modelName || 'Unknown', mainAgentTokens, conv.tokPerSec || 0, 1);
  }

  for (const sub of subagents) {
    const subStatsEntries = sub?.modelStats && typeof sub.modelStats === 'object'
      ? Object.entries(sub.modelStats)
      : [];
    if (subStatsEntries.length > 0) {
      for (const [modelName, st] of subStatsEntries) {
        const t = Math.max(0, Number(st?.tokens) || 0);
        const avgSp = st?.speedTokens > 0 ? st.weightedSpeed / st.speedTokens : 0;
        recordModel(modelName, t, avgSp, 1);
      }
    } else {
      recordModel(sub.model || conv.modelName || 'Unknown', sub.tokens || 0, sub.tokPerSec || 0, 1);
    }
  }

  const modelUsage = Array.from(modelMap.values())
    .sort((a, b) => b.tokens - a.tokens)
    .map((entry) => {
      const avgSpeed = entry.tokens > 0
        ? Math.round(entry.weightedSpeed / entry.tokens)
        : Math.round(entry.rawSpeedSum / Math.max(1, entry.agentCount));
      const sharePct = rawGrandTotal > 0 ? Number(((entry.tokens / grandTotalDiv) * 100).toFixed(1)) : 0;
      return {
        model: entry.model,
        tokens: entry.tokens,
        avgSpeed,
        sharePct,
        agentCount: entry.agentCount
      };
    });

  const ctxMax = Math.max(1, Number(conv.contextMax) || inferContextWindowMax(conv.modelName));
  const ctxUsed = Math.max(0, Number(conv.contextUsed) || 0);
  const contextPct = Number(Math.min(100, (ctxUsed / ctxMax) * 100).toFixed(1));

  const mainModels = hasModelStats
    ? modelStatsEntries
        .map(([model, st]) => ({ model, tokens: Math.max(0, Number(st?.tokens) || 0) }))
        .filter((m) => m.tokens > 0 || modelStatsEntries.length === 1)
        .sort((a, b) => b.tokens - a.tokens)
    : (conv.modelName ? [{ model: conv.modelName, tokens: mainAgentTokens }] : []);

  const convStages = conv.stages || {};
  const stages = {
    planning: Math.max(0, Number(convStages.planning) || 0),
    research: Math.max(0, Number(convStages.research) || 0),
    coding: Math.max(0, Number(convStages.coding) || 0),
    verification: Math.max(0, Number(convStages.verification) || 0)
  };
  for (const sub of subagents) {
    if (sub?.stages && typeof sub.stages === 'object') {
      stages.planning += Math.max(0, Number(sub.stages.planning) || 0);
      stages.research += Math.max(0, Number(sub.stages.research) || 0);
      stages.coding += Math.max(0, Number(sub.stages.coding) || 0);
      stages.verification += Math.max(0, Number(sub.stages.verification) || 0);
    } else if (hasModelStats && (Number(sub?.tokens) || 0) > 0) {
      stages.research += Math.max(0, Number(sub.tokens) || 0);
    }
  }

  return {
    mainAgentTokens,
    subTotalTokens,
    grandTotal: rawGrandTotal,
    mainSharePct: rawGrandTotal > 0 ? Number(((mainAgentTokens / grandTotalDiv) * 100).toFixed(1)) : 0,
    contextPct,
    mainModels,
    stages,
    modelUsage
  };
}

/**
 * Create a clean default conversation state object.
 */
export function createConversationRecord(id, overrides = {}) {
  return {
    id,
    title: overrides.title || `Conversation ${id.slice(0, 8)}`,
    workspace: overrides.workspace || 'default',
    status: overrides.status || 'idle',
    pinned: Boolean(overrides.pinned),
    archived: Boolean(overrides.archived),
    inactiveDays: Number(overrides.inactiveDays) || 0,
    isSubagent: Boolean(overrides.isSubagent),
    parentConversationId: overrides.parentConversationId || null,
    modelName: overrides.modelName || '',
    elapsedSec: Number(overrides.elapsedSec) || 0,
    startedAt: overrides.startedAt || null,
    lastActivityAt: overrides.lastActivityAt || Date.now(),
    totalTokens: Number(overrides.totalTokens) || 0,
    tokPerSec: Number(overrides.tokPerSec) || 0,
    contextUsed: Number(overrides.contextUsed) || 0,
    contextMax: Number(overrides.contextMax) || inferContextWindowMax(overrides.modelName),
    phase: overrides.phase || '',
    transcriptPath: overrides.transcriptPath || null,
    breakdown: {
      system: 0,
      history: 0,
      tools: 0,
      output: 0,
      ...(overrides.breakdown || {})
    },
    stages: {
      planning: 0,
      research: 0,
      coding: 0,
      verification: 0,
      ...(overrides.stages || {})
    },
    modelStats: overrides.modelStats && typeof overrides.modelStats === 'object' ? { ...overrides.modelStats } : {},
    recentSteps: Array.isArray(overrides.recentSteps) ? overrides.recentSteps.slice() : [],
    subagents: Array.isArray(overrides.subagents) ? overrides.subagents : []
  };
}

/**
 * Stateful conversation and telemetry aggregator fed by Hook events + TranscriptTailer.
 */
export class TelemetryAggregator {
  constructor(conversationsMap = {}, quotaForecaster = null) {
    this.conversations = conversationsMap;
    this.quotaForecaster = quotaForecaster;
  }

  ensureConversation(id, seed = {}) {
    if (!this.conversations[id]) {
      this.conversations[id] = createConversationRecord(id, seed);
    }
    return this.conversations[id];
  }

  applyHookEvent(ev) {
    if (!ev || !ev.conversationId) return null;
    const conv = this.ensureConversation(ev.conversationId, {
      modelName: ev.modelName || undefined,
      transcriptPath: ev.transcriptPath || undefined
    });

    const ts = Number.isFinite(ev.ts) ? ev.ts : Date.now();
    conv.lastActivityAt = ts;
    conv.inactiveDays = 0;
    if (ev.workspaceName) conv.workspace = ev.workspaceName;
    if (ev.modelName && ev.modelName !== 'auto') {
      conv.modelName = ev.modelName;
      conv.contextMax = inferContextWindowMax(ev.modelName);
    }
    if (ev.transcriptPath) conv.transcriptPath = ev.transcriptPath;

    if (ev.event === 'SessionStart') {
      conv.status = 'working';
      if (!conv.startedAt) conv.startedAt = ts;
    } else if (ev.event === 'PreInvocation') {
      conv.status = 'working';
      if (!conv.startedAt) conv.startedAt = ts;
      conv.lastInvocationStartTs = ts;
    } else if (ev.event === 'PostInvocation') {
      if (conv.lastInvocationStartTs) {
        conv.lastInvocationDurationMs = Math.max(200, ts - conv.lastInvocationStartTs);
      }
    } else if (ev.event === 'PreToolUse') {
      conv.status = ev.decision === 'ask' ? 'blocked' : 'working';
    } else if (ev.event === 'Stop') {
      conv.status = ev.error ? 'blocked' : 'done';
      if (conv.startedAt) {
        conv.elapsedSec += Math.max(0, Math.round((ts - conv.startedAt) / 1000));
        conv.startedAt = null;
      }
    }
    return conv;
  }

  applyTranscriptDelta(convId, delta) {
    const conv = this.ensureConversation(convId);
    if (!conv.modelStats || typeof conv.modelStats !== 'object') conv.modelStats = {};
    if (!Array.isArray(conv.recentSteps)) conv.recentSteps = [];

    if (delta.titleHint && (!conv.title || conv.title.startsWith('Conversation '))) {
      conv.title = delta.titleHint;
    }
    if (delta.modelName && delta.modelName !== 'auto') {
      conv.modelName = delta.modelName;
      conv.contextMax = Number(delta.contextMax) || inferContextWindowMax(delta.modelName);
    } else if (Number(delta.contextMax) > 0) {
      conv.contextMax = Number(delta.contextMax);
    }
    if (delta.phaseHint) conv.phase = delta.phaseHint;

    const u = delta.usage;
    if (u && u.total > 0) {
      conv.totalTokens += u.total;
      conv.breakdown.system += u.system;
      conv.breakdown.history += u.history;
      conv.breakdown.tools += u.tools;
      conv.breakdown.output += u.output;
      conv.contextUsed = Math.max(0, u.input + u.output);

      const stageKey = (delta.phaseHint || conv.phase || 'coding').toLowerCase();
      if (Object.prototype.hasOwnProperty.call(conv.stages, stageKey)) {
        conv.stages[stageKey] += u.total;
      } else {
        conv.stages.coding += u.total;
      }

      let speed = delta.tokPerSec;
      if (!(speed > 0) && u.output > 0 && conv.lastInvocationDurationMs > 0) {
        speed = Math.min(400, Math.max(1, Math.round((u.output * 1000) / conv.lastInvocationDurationMs)));
        conv.lastInvocationDurationMs = 0;
      }
      if (speed > 0) {
        conv.tokPerSec = conv.tokPerSec > 0
          ? Math.round(conv.tokPerSec * 0.6 + speed * 0.4)
          : speed;
      }

      const modelKey = (delta.modelName && delta.modelName !== 'auto' ? delta.modelName : conv.modelName) || 'Unknown';
      const curModel = conv.modelStats[modelKey] || {
        tokens: 0,
        outputTokens: 0,
        weightedSpeed: 0,
        speedTokens: 0,
        turns: 0
      };
      curModel.tokens += u.total;
      curModel.outputTokens += u.output;
      curModel.turns += 1;
      if (speed > 0) {
        curModel.weightedSpeed += u.total * speed;
        curModel.speedTokens += u.total;
      }
      conv.modelStats[modelKey] = curModel;

      if (this.quotaForecaster) {
        const quotaTokens = Number(u.quotaTokens) > 0 ? Number(u.quotaTokens) : u.total;
        this.quotaForecaster.recordUsage(delta.ts || Date.now(), quotaTokens, modelKey);
      }
    }

    if (Array.isArray(delta.toolNames) && delta.toolNames.length > 0) {
      for (const name of delta.toolNames) {
        conv.recentSteps.push(name);
      }
      if (conv.recentSteps.length > 20) {
        conv.recentSteps = conv.recentSteps.slice(-20);
      }
    }

    if (delta.subagentSpawn) {
      const hasConvId = Boolean(delta.subagentSpawn.conversationId);
      const subId = delta.subagentSpawn.conversationId || `sub-${conv.subagents.length + 1}`;
      if (!conv.subagents.some((s) => s.id === subId)) {
        conv.subagents.unshift({
          id: subId,
          pendingLink: !hasConvId,
          name: delta.subagentSpawn.name,
          role: delta.subagentSpawn.role,
          status: 'working',
          model: delta.subagentSpawn.model === 'inherit' ? (conv.modelName || '') : delta.subagentSpawn.model,
          effort: 'Default',
          elapsedSec: 0,
          startedAt: delta.ts || Date.now(),
          tokens: 0,
          tokPerSec: 0,
          overview: delta.subagentSpawn.promptPreview || '',
          steps: [],
          modelStats: {}
        });
      }
    }

    if (delta.subagentCreated && delta.subagentCreated.conversationId) {
      const childId = delta.subagentCreated.conversationId;
      const childTranscript = delta.subagentCreated.transcriptPath || null;
      const existing = conv.subagents.find((s) => s.id === childId);
      const pending = !existing ? conv.subagents.find((s) => s.pendingLink) : null;

      if (existing || pending) {
        const child = this.ensureConversation(childId, {
          isSubagent: true,
          parentConversationId: convId,
          transcriptPath: childTranscript || undefined,
          startedAt: delta.ts || Date.now()
        });
        child.isSubagent = true;
        child.parentConversationId = convId;
        if (!child.transcriptPath && childTranscript) {
          child.transcriptPath = childTranscript;
        }

        if (existing) {
          existing.pendingLink = false;
          if (childTranscript && !existing.transcriptPath) existing.transcriptPath = childTranscript;
        } else if (pending) {
          pending.id = childId;
          pending.pendingLink = false;
          if (childTranscript) pending.transcriptPath = childTranscript;
          if (!child.modelName && pending.model) child.modelName = pending.model;
        }
      }
    }

    if (delta.subagentMessageSender) {
      const senderSub = conv.subagents.find((s) => s.id === delta.subagentMessageSender);
      if (senderSub && !this.conversations[senderSub.id] && senderSub.status === 'working') {
        senderSub.status = 'done';
      }
    }

    return conv;
  }

  syncSubagentStats(nowMs = Date.now()) {
    for (const conv of Object.values(this.conversations)) {
      if (!Array.isArray(conv.subagents) || conv.subagents.length === 0) continue;
      for (const sub of conv.subagents) {
        const child = this.conversations[sub.id];
        if (child) {
          const liveExtra = child.status === 'working' && child.startedAt
            ? Math.max(0, Math.round((nowMs - child.startedAt) / 1000))
            : 0;
          sub.tokens = Math.max(0, Number(child.totalTokens) || 0);
          sub.tokPerSec = Math.max(0, Number(child.tokPerSec) || 0);
          sub.status = child.status || sub.status;
          if (child.modelName) sub.model = child.modelName;
          sub.elapsedSec = (Number(child.elapsedSec) || 0) + liveExtra;
          if (Array.isArray(child.recentSteps) && child.recentSteps.length > 0) {
            sub.steps = child.recentSteps.slice();
          }
          if (child.modelStats && Object.keys(child.modelStats).length > 0) {
            sub.modelStats = child.modelStats;
          }
          if (child.stages && typeof child.stages === 'object') {
            sub.stages = { ...child.stages };
          }
        } else if (conv.status === 'done' && sub.status === 'working') {
          sub.status = 'done';
        }
      }
    }
  }

  buildSummaryList(nowMs = Date.now()) {
    this.syncSubagentStats(nowMs);
    return Object.values(this.conversations)
      .sort((a, b) => (b.lastActivityAt || 0) - (a.lastActivityAt || 0))
      .map((conv) => {
        const liveExtraSec = conv.status === 'working' && conv.startedAt
          ? Math.max(0, Math.round((nowMs - conv.startedAt) / 1000))
          : 0;
        const derived = aggregateConversationUsage(conv);
        return {
          ...conv,
          elapsedSec: conv.elapsedSec + liveExtraSec,
          derived
        };
      });
  }
}
