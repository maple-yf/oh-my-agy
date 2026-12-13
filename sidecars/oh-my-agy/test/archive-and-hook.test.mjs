import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { ArchiveBackupService } from '../core/archive-service.mjs';
import { PluginStore, normalizeTabOrder, resolveWithin } from '../core/store.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const HOOK_SCRIPT = resolve(__dirname, '../../../hooks/observe.mjs');

test('resolveWithin rejects traversal and absolute paths', () => {
  const base = '/tmp/oma-base';
  assert.throws(() => resolveWithin(base, '../escape.json'));
  assert.throws(() => resolveWithin(base, '/etc/passwd'));
  assert.ok(resolveWithin(base, 'archives/backup.json').endsWith('backup.json'));
});

test('PluginStore and ArchiveBackupService persist safely and protect pinned sessions', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'oma-store-'));
  try {
    const store = new PluginStore(dataDir);
    store.state.conversations = {
      c1: { id: 'c1', title: 'Pinned Old', status: 'done', pinned: true, archived: false, inactiveDays: 14, totalTokens: 500000, elapsedSec: 100 },
      c2: { id: 'c2', title: 'Unpinned Old', status: 'idle', pinned: false, archived: false, inactiveDays: 10, totalTokens: 300000, elapsedSec: 80 },
      c3: { id: 'c3', title: 'Working', status: 'working', pinned: false, archived: false, inactiveDays: 0, totalTokens: 100000, elapsedSec: 20 }
    };
    store.save();

    const svc = new ArchiveBackupService();
    const sweep = svc.sweepInactive(store.state.conversations, { thresholdDays: 7, pinProtect: true });
    assert.deepEqual(sweep.archivedIds, ['c2']);
    assert.equal(store.state.conversations.c1.archived, false);
    assert.equal(store.state.conversations.c3.archived, false);

    const backup = svc.exportBackup(store.state.conversations, resolveWithin(dataDir, 'archives'), {
      pinProtect: true,
      now: new Date('2026-12-13T10:00:00Z')
    });
    assert.equal(backup.sessionCount, 1);
    assert.equal(existsSync(backup.filePath), true);
    const parsed = JSON.parse(readFileSync(backup.filePath, 'utf8'));
    assert.equal(parsed.sessions[0].id, 'c2');
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('hooks/observe.mjs executes quickly, appends events, and handles 0-token PreInvocation', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'oma-hook-'));
  try {
    const store = new PluginStore(dataDir);
    store.state.conversations = {
      'conv-1': { id: 'conv-1', modelName: 'Gemini 4 Neon', totalTokens: 1_200_000, contextUsed: 100_000, contextMax: 200_000, subagents: [] }
    };
    store.state.quotaForecast = {
      window5h: { usedPct: 35, etaFormatted: '2h 10m' },
      window7d: { usedPct: 42, etaFormatted: '3.1d' }
    };
    store.save();

    const preInvOut = execFileSync(process.execPath, [HOOK_SCRIPT], {
      input: JSON.stringify({
        hookEventName: 'PreInvocation',
        conversationId: 'conv-1',
        modelName: 'Gemini 4 Neon',
        lastUserInput: '/oma'
      }),
      env: { ...process.env, PLUGIN_DATA: dataDir },
      encoding: 'utf8'
    });
    const res = JSON.parse(preInvOut);
    assert.equal(res.terminationBehavior, 'terminate');
    assert.equal(res.injectSteps[0].systemMessage.systemMessage, '');
    assert.match(res.injectSteps[0].systemMessage.metadata.user_markdown, /ETA 2h 10m/);
    assert.match(res.injectSteps[0].systemMessage.metadata.user_markdown, /sidecar:\/\/oh-my-agy\/oh-my-agy\//);

    const wrappedOut = execFileSync(process.execPath, [HOOK_SCRIPT], {
      input: JSON.stringify({
        hookEventName: 'PreInvocation',
        invocationNum: 0,
        conversationId: 'conv-1',
        lastUserInput: '<USER_REQUEST>\n/oma\n</USER_REQUEST>'
      }),
      env: { ...process.env, PLUGIN_DATA: dataDir },
      encoding: 'utf8'
    });
    assert.equal(JSON.parse(wrappedOut).terminationBehavior, 'terminate');

    const followUpOut = execFileSync(process.execPath, [HOOK_SCRIPT], {
      input: JSON.stringify({
        hookEventName: 'PreInvocation',
        invocationNum: 1,
        conversationId: 'conv-1',
        lastUserInput: '<USER_REQUEST>\n/oma\n</USER_REQUEST>'
      }),
      env: { ...process.env, PLUGIN_DATA: dataDir },
      encoding: 'utf8'
    });
    assert.deepEqual(JSON.parse(followUpOut), {});

    const normalOut = execFileSync(process.execPath, [HOOK_SCRIPT], {
      input: JSON.stringify({
        hookEventName: 'PreInvocation',
        conversationId: 'conv-1',
        lastUserInput: 'Fix the failing test'
      }),
      env: { ...process.env, PLUGIN_DATA: dataDir },
      encoding: 'utf8'
    });
    assert.deepEqual(JSON.parse(normalOut), {});

    const toolOut = execFileSync(process.execPath, [HOOK_SCRIPT], {
      input: JSON.stringify({
        hookEventName: 'PreToolUse',
        conversationId: 'conv-1',
        toolCall: { name: 'run_command' }
      }),
      env: { ...process.env, PLUGIN_DATA: dataDir },
      encoding: 'utf8'
    });
    assert.deepEqual(JSON.parse(toolOut), { decision: 'allow' });

    const eventsLog = readFileSync(join(dataDir, 'events', 'events.ndjson'), 'utf8').trim().split('\n');
    assert.equal(eventsLog.length, 5);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('PluginStore persists tailerCursors (v4), upgrades legacy default caps, and preserves custom caps', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'oma-migrate-'));
  try {
    const store = new PluginStore(dataDir);
    writeFileSync(
      store.statePath,
      JSON.stringify({
        schemaVersion: 3,
        settings: { lang: 'zh-CN', budgetCap5hM: 4.5, budgetCap7dM: 18 },
        lastBackupSummary: 'archive-backup-2026-12-13.json (1 sessions)',
        conversations: { c1: { id: 'c1', totalTokens: 99_999_999 } },
        hooksLog: [{ event: 'Stop' }],
        quotaBuckets: [{ ts: 1000, tokens: 99_999_999 }]
      }),
      'utf8'
    );

    const loaded = store.load();
    assert.equal(loaded.schemaVersion, 4);
    assert.equal(loaded.settings.lang, 'zh-CN');
    assert.equal(loaded.settings.budgetCap5hM, 25);
    assert.equal(loaded.settings.budgetCap7dM, 120);
    assert.equal(loaded.lastBackupSummary, 'archive-backup-2026-12-13.json (1 sessions)');
    assert.deepEqual(loaded.conversations, {});
    assert.deepEqual(loaded.hooksLog, []);
    assert.deepEqual(loaded.quotaBuckets, []);
    assert.deepEqual(loaded.tailerCursors, {});

    loaded.tailerCursors['/tmp/events.ndjson'] = { byteOffset: 512, ino: 42, partialLine: '' };
    store.updateSettings({
      budgetCap5hM: 12,
      contextMaxOverrideK: 500,
      tabOrder: ['telemetry', 'sessions', 'telemetry', 'invalid']
    });

    const reloaded = new PluginStore(dataDir).load();
    assert.equal(reloaded.tailerCursors['/tmp/events.ndjson'].byteOffset, 512);
    assert.equal(reloaded.settings.budgetCap5hM, 12);
    assert.equal(reloaded.settings.contextMaxOverrideK, 500);
    assert.deepEqual(reloaded.settings.tabOrder, ['telemetry', 'sessions', 'subagents', 'settings']);
    assert.deepEqual(normalizeTabOrder(['settings']), ['settings', 'sessions', 'subagents', 'telemetry']);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});
