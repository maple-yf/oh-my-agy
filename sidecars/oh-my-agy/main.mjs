import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SidecarApp, Response } from 'sidecar_sdk';
import { ArchiveBackupService } from './core/archive-service.mjs';
import { QuotaForecaster, SEVEN_DAYS_MS } from './core/quota-forecaster.mjs';
import { PluginStore, readJsonSafe, resolveWithin } from './core/store.mjs';
import { TelemetryAggregator } from './core/telemetry-aggregator.mjs';
import { TranscriptTailer } from './core/transcript-tailer.mjs';
import { NotificationService } from './platform/notifier.mjs';
import { HotUpdater, checkAndRollbackIfUnhealthy, detectInstallSource } from './platform/updater.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = join(__dirname, '..', '..');
const INDEX_HTML_PATH = join(__dirname, 'web', 'index.html');
const ACTIVE_SYNC_MS = 1000;

const STATIC_ASSETS = {
  '/app.css': ['web/app.css', 'text/css'],
  '/app.js': ['web/app.js', 'application/javascript'],
  '/locales/en.json': ['web/locales/en.json', 'application/json'],
  '/locales/zh-CN.json': ['web/locales/zh-CN.json', 'application/json']
};

function readManifests() {
  return {
    'plugin.json': readJsonSafe(join(PLUGIN_ROOT, 'plugin.json'), {}),
    'sidecar.json': readJsonSafe(join(__dirname, 'sidecar.json'), {}),
    'hooks.json': readJsonSafe(join(PLUGIN_ROOT, 'hooks.json'), {})
  };
}

const store = new PluginStore();
const bootHealth = checkAndRollbackIfUnhealthy(store.dataDir, PLUGIN_ROOT);
store.load();

const forecaster = new QuotaForecaster(store.state.quotaBuckets);
const aggregator = new TelemetryAggregator(store.state.conversations, forecaster);
const archiveService = new ArchiveBackupService();
const tailer = new TranscriptTailer(store.state.tailerCursors);
const externalTailer = new TranscriptTailer();
const externalForecaster = new QuotaForecaster();
const externalTrackedPaths = new Set();
let lastExternalQuotaScanMs = 0;
const EXTERNAL_QUOTA_SCAN_MS = 30_000;
const notifier = new NotificationService();
const updater = new HotUpdater({ pluginRoot: PLUGIN_ROOT, dataDir: store.dataDir });
const eventsPath = resolveWithin(store.dataDir, 'events/events.ndjson');
const archiveDir = resolveWithin(store.dataDir, 'archives');

function notifyStatusTransition(conv, prevStatus) {
  if (!conv || prevStatus === conv.status) return;
  if (conv.status !== 'blocked' && conv.status !== 'done') return;
  const isZh = store.state.settings.lang === 'zh-CN';
  const title = conv.status === 'blocked'
    ? (isZh ? 'Oh-My-Agy：等待工具审批' : 'Oh-My-Agy: Approval Required')
    : (isZh ? 'Oh-My-Agy：回合已完成' : 'Oh-My-Agy: Turn Completed');
  notifier.notify({
    convId: conv.id,
    title,
    body: conv.title || conv.id,
    enabled: Boolean(store.state.settings.chimeEnabled)
  });
}

function parseHookLine(line) {
  const trimmed = line.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    return null;
  }
}

function resetConversationTelemetry(conv) {
  conv.totalTokens = 0;
  conv.breakdown = { system: 0, history: 0, tools: 0, output: 0 };
  conv.stages = { planning: 0, research: 0, coding: 0, verification: 0 };
  conv.modelStats = {};
  conv.contextUsed = 0;
  conv.tokPerSec = 0;
  conv.recentSteps = [];
}

function scanExternalQuotaTranscripts(nowMs = Date.now()) {
  const brainDir = join(homedir(), '.gemini', 'antigravity', 'brain');
  if (!existsSync(brainDir)) return false;
  let updated = false;

  const trackedPaths = new Set(
    Object.values(aggregator.conversations).map((c) => c.transcriptPath).filter(Boolean)
  );
  for (const p of externalTrackedPaths) {
    if (trackedPaths.has(p)) {
      externalTailer.cursors.clear();
      externalForecaster.buckets.clear();
      externalTrackedPaths.clear();
      updated = true;
      break;
    }
  }

  const cutoffMs = nowMs - SEVEN_DAYS_MS;
  try {
    for (const entry of readdirSync(brainDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const logsDir = join(brainDir, entry.name, '.system_generated', 'logs');
      const fullPath = join(logsDir, 'transcript_full.jsonl');
      const basePath = join(logsDir, 'transcript.jsonl');
      if (trackedPaths.has(fullPath) || trackedPaths.has(basePath)) continue;
      const candidate = existsSync(fullPath) ? fullPath : (existsSync(basePath) ? basePath : null);
      if (!candidate) continue;

      let st;
      try {
        st = statSync(candidate);
      } catch {
        continue;
      }
      if (!st.isFile() || st.mtimeMs < cutoffMs) continue;

      const batch = externalTailer.tailFile(candidate);
      for (const delta of batch.entries) {
        if (delta.ts >= cutoffMs && delta.ts <= nowMs + 60_000 && delta.usage && delta.usage.total > 0) {
          const qTok = Number(delta.usage.quotaTokens) > 0 ? Number(delta.usage.quotaTokens) : delta.usage.total;
          externalForecaster.recordUsage(delta.ts, qTok, delta.modelName || 'unknown');
          updated = true;
        }
      }
      externalTrackedPaths.add(candidate);
    }
  } catch {
    // Ignore read-only directory scan errors cleanly
  }
  return updated;
}

function buildCombinedQuotaForecast(nowMs) {
  const combined = new QuotaForecaster(forecaster.exportBuckets());
  combined.mergeBuckets(externalForecaster.exportBuckets());
  return combined.getSnapshot(nowMs, store.state.settings);
}

function syncIncrementalState(nowMs = Date.now(), { suppressNotify = false, forceExternalScan = false } = {}) {
  let dirty = false;

  const hookBatch = tailer.tailFile(eventsPath, parseHookLine);
  for (const ev of hookBatch.entries) {
    const existing = aggregator.conversations[ev.conversationId];
    const prevStatus = existing?.status;
    const prevTranscriptPath = existing?.transcriptPath || null;
    const conv = aggregator.applyHookEvent(ev);
    if (conv && prevTranscriptPath && conv.transcriptPath && conv.transcriptPath !== prevTranscriptPath) {
      resetConversationTelemetry(conv);
    }
    if (!suppressNotify) notifyStatusTransition(conv, prevStatus);
    store.state.hooksLog.unshift(ev);
    if (store.state.hooksLog.length > 50) store.state.hooksLog.length = 50;
    dirty = true;
  }

  const tailedIds = new Set();
  let pending = true;
  while (pending) {
    pending = false;
    for (const conv of Object.values(aggregator.conversations)) {
      if (tailedIds.has(conv.id)) continue;
      tailedIds.add(conv.id);
      if (!conv.transcriptPath) continue;
      const tBatch = tailer.tailFile(conv.transcriptPath);
      if (tBatch.reset) {
        resetConversationTelemetry(conv);
        dirty = true;
      }
      for (const delta of tBatch.entries) {
        aggregator.applyTranscriptDelta(conv.id, delta);
        dirty = true;
      }
      pending = true;
    }
  }

  const overlapDetected = Object.values(aggregator.conversations).some(
    (c) => c.transcriptPath && externalTrackedPaths.has(c.transcriptPath)
  );
  let externalUpdated = false;
  if (forceExternalScan || overlapDetected || nowMs - lastExternalQuotaScanMs >= EXTERNAL_QUOTA_SCAN_MS) {
    externalUpdated = scanExternalQuotaTranscripts(nowMs);
    lastExternalQuotaScanMs = nowMs;
  }

  aggregator.syncSubagentStats(nowMs);
  const quotaForecast = buildCombinedQuotaForecast(nowMs);
  store.state.quotaBuckets = forecaster.exportBuckets();
  store.state.quotaForecast = quotaForecast;

  if (dirty) {
    store.state.tailerCursors = tailer.exportCursors();
  }
  if (dirty || externalUpdated) {
    store.save();
  }
  return quotaForecast;
}

const app = new SidecarApp();

app.page('/', () => readFileSync(INDEX_HTML_PATH, 'utf8'));

for (const [route, [relFile, contentType]] of Object.entries(STATIC_ASSETS)) {
  app.api(route, () => new Response(readFileSync(join(__dirname, relFile), 'utf8'), { contentType }), 'GET');
}

app.api('/api/state', (data = {}) => {
  const nowMs = Date.now();
  const quotaForecast = syncIncrementalState(nowMs);
  let conversations = aggregator.buildSummaryList(nowMs);
  const overrideK = Number(store.state.settings.contextMaxOverrideK) || 0;
  if (overrideK > 0) {
    const overrideMax = overrideK * 1000;
    conversations = conversations.map((conv) => ({
      ...conv,
      contextMax: overrideMax,
      derived: {
        ...conv.derived,
        contextPct: Number(Math.min(100, ((Number(conv.contextUsed) || 0) / overrideMax) * 100).toFixed(1))
      }
    }));
  }
  const activeConvId =
    data.conversationId ||
    app.config?.conversationId ||
    store.state.activeConvId ||
    (conversations.find((c) => !c.isSubagent)?.id ?? conversations[0]?.id ?? null);
  const activeConversation = conversations.find((c) => c.id === activeConvId) || null;

  const payload = {
    activeConvId,
    activeConversation,
    conversations,
    settings: store.state.settings,
    lastBackupSummary: store.state.lastBackupSummary,
    hooksLog: store.state.hooksLog,
    quotaForecast,
    manifests: readManifests()
  };

  const etag = createHash('sha256').update(JSON.stringify(payload)).digest('hex').slice(0, 24);
  if (data.etag && data.etag === etag) {
    return { unchanged: true, etag };
  }
  return { ...payload, etag };
}, 'GET');

app.api('/api/settings', (body = {}) => {
  const settings = store.updateSettings(body);
  return { ok: true, settings };
}, 'POST');

app.api('/api/sessions/pin', (body = {}) => {
  const conv = store.state.conversations[body.convId];
  if (!conv) return { ok: false, error: 'Conversation not found' };
  conv.pinned = typeof body.pinned === 'boolean' ? body.pinned : !conv.pinned;
  store.save();
  return { ok: true, convId: conv.id, pinned: conv.pinned };
}, 'POST');

app.api('/api/archive/toggle', (body = {}) => {
  const conv = store.state.conversations[body.convId];
  if (!conv) return { ok: false, error: 'Conversation not found' };
  conv.archived = typeof body.archived === 'boolean' ? body.archived : !conv.archived;
  store.save();
  return { ok: true, convId: conv.id, archived: conv.archived };
}, 'POST');

app.api('/api/archive/sweep', () => {
  const res = archiveService.sweepInactive(store.state.conversations, {
    thresholdDays: store.state.settings.archiveThresholdDays,
    pinProtect: store.state.settings.pinProtect
  });
  store.save();
  return { ok: true, ...res };
}, 'POST');

app.api('/api/archive/export', () => {
  const res = archiveService.exportBackup(store.state.conversations, archiveDir, {
    pinProtect: store.state.settings.pinProtect
  });
  store.state.lastBackupSummary = res.summary;
  store.save();
  return { ok: true, ...res };
}, 'POST');

app.api('/api/update/check', async () => {
  if (!store.state.settings.hotUpdateEnabled) {
    return {
      disabled: true,
      hasUpdate: false,
      installSource: detectInstallSource(PLUGIN_ROOT),
      currentVersion: updater.getCurrentVersion(),
      latestVersion: updater.getCurrentVersion()
    };
  }
  return updater.checkForUpdate();
}, 'GET');

app.api('/api/update/apply', async () => {
  if (!store.state.settings.hotUpdateEnabled) {
    return { applied: false, disabled: true, reason: 'disabled' };
  }
  return updater.applyUpdate();
}, 'POST');

syncIncrementalState(Date.now(), { suppressNotify: true, forceExternalScan: true });

const timer = setInterval(() => {
  const hasWorking = Object.values(aggregator.conversations).some((c) => c.status === 'working');
  if (hasWorking || existsSync(eventsPath)) {
    syncIncrementalState(Date.now());
  }
}, ACTIVE_SYNC_MS);
timer.unref();

app.run();
bootHealth.markHealthy();
