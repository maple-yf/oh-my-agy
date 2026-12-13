/**
 * Compute agent breakdown, model breakdown (token-weighted speed & share %),
 * context breakdown, and stage distribution for one conversation.
 */
export function aggregateConversationUsage(conv) {
  const safeTotal = Math.max(0, Number(conv.totalTokens) || 0);
  const subagents = Array.isArray(conv.subagents) ? conv.subagents : [];
  const subTotalTokens = subagents.reduce((sum, s) => sum + Math.max(0, Number(s.tokens) || 0), 0);
  const mainAgentTokens = Math.max(0, safeTotal - subTotalTokens);
  const grandTotal = Math.max(1, mainAgentTokens + subTotalTokens);

  const modelMap = new Map();
  const recordModel = (modelName, tokens, speed) => {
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
    cur.agentCount += 1;
    modelMap.set(key, cur);
  };

  recordModel(conv.modelName || 'Unknown', mainAgentTokens, conv.tokPerSec || 0);
  for (const sub of subagents) {
    recordModel(sub.model || conv.modelName || 'Unknown', sub.tokens || 0, sub.tokPerSec || 0);
  }

  const modelUsage = Array.from(modelMap.values())
    .sort((a, b) => b.tokens - a.tokens)
    .map((entry) => {
      const avgSpeed = entry.tokens > 0
        ? Math.round(entry.weightedSpeed / entry.tokens)
        : Math.round(entry.rawSpeedSum / Math.max(1, entry.agentCount));
      const sharePct = Number(((entry.tokens / grandTotal) * 100).toFixed(1));
      return {
        model: entry.model,
        tokens: entry.tokens,
        avgSpeed,
        sharePct,
        agentCount: entry.agentCount
      };
    });

  const ctxMax = Math.max(1, Number(conv.contextMax) || 200000);
  const ctxUsed = Math.max(0, Number(conv.contextUsed) || 0);
  const contextPct = Number(Math.min(100, (ctxUsed / ctxMax) * 100).toFixed(1));

  return {
    mainAgentTokens,
    subTotalTokens,
    grandTotal: mainAgentTokens + subTotalTokens,
    mainSharePct: Number(((mainAgentTokens / grandTotal) * 100).toFixed(1)),
    contextPct,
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
    modelName: overrides.modelName || 'Gemini 4 Neon',
    elapsedSec: Number(overrides.elapsedSec) || 0,
    startedAt: overrides.startedAt || null,
    lastActivityAt: overrides.lastActivityAt || Date.now(),
    totalTokens: Number(overrides.totalTokens) || 0,
    tokPerSec: Number(overrides.tokPerSec) || 0,
    contextUsed: Number(overrides.contextUsed) || 0,
    contextMax: Number(overrides.contextMax) || 200000,
    phase: overrides.phase || 'Planning',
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
    if (ev.modelName && ev.modelName !== 'auto') conv.modelName = ev.modelName;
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
    if (delta.titleHint && (!conv.title || conv.title.startsWith('Conversation '))) {
      conv.title = delta.titleHint;
    }
    if (delta.modelName && delta.modelName !== 'auto') conv.modelName = delta.modelName;
    if (delta.phaseHint) conv.phase = delta.phaseHint;

    const u = delta.usage;
    if (u && u.total > 0) {
      conv.totalTokens += u.total;
      conv.breakdown.system += u.system;
      conv.breakdown.history += u.history;
      conv.breakdown.tools += u.tools;
      conv.breakdown.output += u.output;
      conv.contextUsed = Math.min(conv.contextMax, Math.max(conv.contextUsed, u.input + u.output));

      const stageKey = (conv.phase || 'coding').toLowerCase();
      if (Object.prototype.hasOwnProperty.call(conv.stages, stageKey)) {
        conv.stages[stageKey] += u.total;
      } else {
        conv.stages.coding += u.total;
      }

      let speed = delta.tokPerSec;
      if (!(speed > 0) && u.output > 0 && conv.lastInvocationDurationMs > 0) {
        speed = Math.min(400, Math.max(1, Math.round((u.output * 1000) / conv.lastInvocationDurationMs)));
      }
      if (speed > 0) {
        conv.tokPerSec = conv.tokPerSec > 0
          ? Math.round(conv.tokPerSec * 0.6 + speed * 0.4)
          : speed;
      }

      if (this.quotaForecaster) {
        this.quotaForecaster.recordUsage(delta.ts || Date.now(), u.total, conv.modelName);
      }
    }

    if (delta.subagentSpawn) {
      const subId = delta.subagentSpawn.conversationId || `sub-${conv.subagents.length + 1}`;
      if (!conv.subagents.some((s) => s.id === subId)) {
        conv.subagents.unshift({
          id: subId,
          name: delta.subagentSpawn.name,
          role: delta.subagentSpawn.role,
          status: 'working',
          model: delta.subagentSpawn.model === 'inherit' ? conv.modelName : delta.subagentSpawn.model,
          effort: 'Default',
          elapsedSec: 0,
          tokens: 0,
          tokPerSec: 0,
          overview: 'Spawned via invoke_subagent',
          steps: []
        });
      }
    }
    return conv;
  }

  buildSummaryList(nowMs = Date.now()) {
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
