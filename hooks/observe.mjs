import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { aggregateConversationUsage } from '../sidecars/oh-my-agy/core/telemetry-aggregator.mjs';
import { resolvePluginDataDir, resolveWithin } from '../sidecars/oh-my-agy/core/store.mjs';

const MAX_EVENT_LOG_BYTES = 5 * 1024 * 1024;

function readStdinSync() {
  try {
    const raw = readFileSync(0, 'utf8');
    return raw.trim() ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function appendHookEvent(dataDir, payload) {
  const eventsDir = resolveWithin(dataDir, 'events');
  mkdirSync(eventsDir, { recursive: true });
  const eventsPath = join(eventsDir, 'events.ndjson');

  // Guard size bound cleanly: keep writes fast and bounded
  try {
    if (existsSync(eventsPath) && statSync(eventsPath).size > MAX_EVENT_LOG_BYTES) {
      return;
    }
  } catch {
    // Ignore stat error and proceed with append
  }

  const wsPath = payload.cwd || (Array.isArray(payload.workspacePaths) ? payload.workspacePaths[0] : '') || '';
  const record = {
    ts: Date.now(),
    event: payload.hookEventName || 'Unknown',
    conversationId: payload.conversationId || '',
    workspaceName: wsPath ? basename(wsPath) : '',
    modelName: payload.modelName || 'auto',
    transcriptPath: payload.transcriptPath || '',
    stepIdx: payload.stepIdx ?? null,
    toolName: payload.toolCall?.name || null,
    error: payload.error || '',
    terminationReason: payload.terminationReason || '',
    fullyIdle: payload.fullyIdle ?? null
  };

  appendFileSync(eventsPath, JSON.stringify(record) + '\n', 'utf8');
}

function readStateSnapshot(dataDir) {
  try {
    const statePath = resolveWithin(dataDir, 'state.json');
    if (!existsSync(statePath)) return null;
    return JSON.parse(readFileSync(statePath, 'utf8'));
  } catch {
    return null;
  }
}

function formatMillions(tokens) {
  return `${((Number(tokens) || 0) / 1_000_000).toFixed(1)}M`;
}

function formatZeroTokenMarkdown(cmd, payload, state) {
  const convId = payload.conversationId || '';
  const conv = state?.conversations?.[convId] || null;
  const forecast = state?.quotaForecast || null;

  if (cmd === '/oma-subagents') {
    const subs = conv?.subagents || [];
    const lines = subs.length
      ? subs.slice(0, 6).map((s) => `- **${s.name}** (${s.model}) · \`${s.status}\` · ${(s.tokens / 1000).toFixed(1)}k · ${s.tokPerSec} tok/s`)
      : ['- No subagents recorded for this session yet.'];
    return [
      '### Oh-My-Agy Subagents *(0 Tokens · Local)*',
      ...lines,
      '',
      '[Open Oh-My-Agy Pane](sidecar://oh-my-agy/oh-my-agy/)'
    ].join('\n');
  }

  if (cmd === '/oma-archive') {
    const all = Object.values(state?.conversations || {});
    const active = all.filter((c) => !c.archived).length;
    const pinned = all.filter((c) => c.pinned).length;
    const archived = all.filter((c) => c.archived).length;
    return [
      '### Oh-My-Agy Archive Summary *(0 Tokens · Local)*',
      `- Active: **${active}** · Pinned: **${pinned}** · Archived: **${archived}**`,
      `- Last Backup: \`${state?.lastBackupSummary || 'none'}\``,
      '',
      '[Open Oh-My-Agy Pane](sidecar://oh-my-agy/oh-my-agy/)'
    ].join('\n');
  }

  const derived = conv ? aggregateConversationUsage(conv) : null;
  const w5h = forecast?.window5h;
  const w7d = forecast?.window7d;
  const eta5h = w5h ? `${Math.round(w5h.usedPct)}% · ETA ${w5h.etaFormatted}` : 'initializing';
  const eta7d = w7d ? `${Math.round(w7d.usedPct)}% · ETA ${w7d.etaFormatted}` : 'initializing';

  return [
    '### Oh-My-Agy Telemetry *(0 Tokens · Local)*',
    `- Model: \`${conv?.modelName || payload.modelName || 'auto'}\``,
    `- Session Tokens: **${formatMillions(conv?.totalTokens || 0)}** · Context: **${derived ? derived.contextPct : 0}%**`,
    `- Local 5h Quota: **${eta5h}** · 7d Quota: **${eta7d}**`,
    '',
    '[Open Oh-My-Agy Pane](sidecar://oh-my-agy/oh-my-agy/)'
  ].join('\n');
}

function extractSlashCommand(raw) {
  if (typeof raw !== 'string') return '';
  const match = raw.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i);
  const inner = (match ? match[1] : raw).trim();
  return inner.split(/\s+/)[0].toLowerCase();
}

function handlePreInvocation(payload, dataDir) {
  if (payload.invocationNum !== undefined && payload.invocationNum !== 0) {
    return {};
  }
  const cmd = extractSlashCommand(payload.lastUserInput);
  if (cmd !== '/oma' && cmd !== '/oma-subagents' && cmd !== '/oma-archive') {
    return {};
  }

  const state = readStateSnapshot(dataDir);
  const md = formatZeroTokenMarkdown(cmd, payload, state);
  return {
    injectSteps: [
      {
        systemMessage: {
          systemMessage: '',
          metadata: {
            user_markdown: md
          }
        }
      }
    ],
    terminationBehavior: 'terminate'
  };
}

function main() {
  const payload = readStdinSync();
  const dataDir = resolvePluginDataDir(process.env);
  try {
    mkdirSync(dirname(join(dataDir, 'events', 'events.ndjson')), { recursive: true });
    appendHookEvent(dataDir, payload);
  } catch {
    // Never fail host loop on local telemetry IO errors
  }

  const eventName = payload.hookEventName || '';
  if (eventName === 'PreToolUse') {
    process.stdout.write(JSON.stringify({ decision: 'allow' }));
    return;
  }
  if (eventName === 'PreInvocation') {
    process.stdout.write(JSON.stringify(handlePreInvocation(payload, dataDir)));
    return;
  }
  process.stdout.write('{}');
}

main();
