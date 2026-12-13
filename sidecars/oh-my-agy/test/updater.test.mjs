import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DEFAULT_SETTINGS, PluginStore } from '../core/store.mjs';
import {
  HotUpdater,
  assertAllowedDownloadUrl,
  checkAndRollbackIfUnhealthy,
  compareSemver,
  detectInstallSource,
  parseSha256Sums,
  verifySha256
} from '../platform/updater.mjs';

test('compareSemver, detectInstallSource, allowlist, and SHA-256 helpers work accurately', () => {
  assert.equal(compareSemver('1.2.0', '1.0.9'), 1);
  assert.equal(compareSemver('v1.0.0', '1.0.0'), 0);
  assert.equal(compareSemver('1.0.0', '1.0.1'), -1);

  assert.equal(detectInstallSource('/Users/x/.gemini/config/plugins/oh-my-agy'), 'direct');
  assert.equal(detectInstallSource('/Users/x/.gemini/config/plugins/-1870732469773246571'), 'marketplace');

  assert.throws(() => assertAllowedDownloadUrl('https://evil.example.com/a.zip'));
  assert.throws(() => assertAllowedDownloadUrl('http://github.com/maple-yf/oh-my-agy'));
  assert.ok(assertAllowedDownloadUrl('https://github.com/maple-yf/oh-my-agy/releases/download/v1.1.0/a.zip'));

  const sumText = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa  other.zip\nbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb *oh-my-agy-v1.1.0.zip\n';
  assert.equal(parseSha256Sums(sumText, 'oh-my-agy-v1.1.0.zip'), 'b'.repeat(64));
  assert.equal(parseSha256Sums(sumText, 'missing.zip'), null);
});

test('HotUpdater rejects tampered SHA-256, applies verified update, and rolls back unhealthy boot', async () => {
  const root = mkdtempSync(join(tmpdir(), 'oma-upd-'));
  const pluginRoot = join(root, 'oh-my-agy');
  const dataDir = join(root, 'plugin-data');
  try {
    mkdirSync(join(pluginRoot, 'sidecars', 'oh-my-agy'), { recursive: true });
    writeFileSync(join(pluginRoot, 'plugin.json'), JSON.stringify({ name: 'oh-my-agy', version: '1.0.0' }));
    writeFileSync(join(pluginRoot, 'hooks.json'), '{}');

    const payloadBytes = Buffer.from('FAKE_ZIP_CONTENT_V110');
    const realHash = createHash('sha256').update(payloadBytes).digest('hex');

    const mkMockFetch = (sumHex) => async (url) => {
      if (url.includes('api.github.com')) {
        return {
          ok: true,
          json: async () => ({
            tag_name: 'v1.1.0',
            body: 'Hot update release',
            assets: [
              { name: 'oh-my-agy-v1.1.0.zip', browser_download_url: 'https://github.com/maple-yf/oh-my-agy/releases/download/v1.1.0/oh-my-agy-v1.1.0.zip' },
              { name: 'SHA256SUMS', browser_download_url: 'https://github.com/maple-yf/oh-my-agy/releases/download/v1.1.0/SHA256SUMS' }
            ]
          })
        };
      }
      if (url.endsWith('SHA256SUMS')) {
        return { ok: true, text: async () => `${sumHex}  oh-my-agy-v1.1.0.zip\n` };
      }
      return { ok: true, arrayBuffer: async () => payloadBytes };
    };

    // 1. Tampered hash aborts cleanly
    const badUpdater = new HotUpdater({
      pluginRoot,
      dataDir,
      fetchFn: mkMockFetch('0'.repeat(64)),
      extractZipFn: () => {},
      validateFn: () => {}
    });
    await assert.rejects(() => badUpdater.applyUpdate({ exitDelayMs: 5 }), /SHA-256 checksum mismatch/);

    // 2. Valid update stages, backs up 1.0.0, writes 1.1.0 & pending-health sentinel, schedules exit
    let exited = null;
    const goodUpdater = new HotUpdater({
      pluginRoot,
      dataDir,
      fetchFn: mkMockFetch(realHash),
      extractZipFn: (_zip, dest) => {
        writeFileSync(join(dest, 'plugin.json'), JSON.stringify({ name: 'oh-my-agy', version: '1.1.0' }));
        writeFileSync(join(dest, 'hooks.json'), '{}');
      },
      validateFn: () => {},
      exitFn: (code) => { exited = code; }
    });

    const applied = await goodUpdater.applyUpdate({ exitDelayMs: 5 });
    assert.equal(applied.applied, true);
    assert.equal(JSON.parse(readFileSync(join(pluginRoot, 'plugin.json'), 'utf8')).version, '1.1.0');
    assert.equal(existsSync(join(dataDir, 'updates', 'backup', '1.0.0', 'plugin.json')), true);
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(exited, 0);

    // 3. Two crash boots trigger automatic rollback to 1.0.0
    const boot1 = checkAndRollbackIfUnhealthy(dataDir, pluginRoot);
    assert.equal(boot1.status, 'pending');
    const boot2 = checkAndRollbackIfUnhealthy(dataDir, pluginRoot);
    assert.equal(boot2.status, 'pending');
    const boot3 = checkAndRollbackIfUnhealthy(dataDir, pluginRoot);
    assert.equal(boot3.status, 'rolled-back');
    assert.equal(JSON.parse(readFileSync(join(pluginRoot, 'plugin.json'), 'utf8')).version, '1.0.0');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('verifySha256 returns false for missing files', () => {
  assert.equal(verifySha256('/nonexistent/file.zip', 'a'.repeat(64)), false);
});

test('PluginStore persists hotUpdateEnabled toggle independently', () => {
  assert.equal(DEFAULT_SETTINGS.hotUpdateEnabled, true);
  const dataDir = mkdtempSync(join(tmpdir(), 'oma-store-upd-'));
  try {
    const store = new PluginStore(dataDir);
    store.load();
    assert.equal(store.state.settings.hotUpdateEnabled, true);

    store.updateSettings({ hotUpdateEnabled: false });
    const reloaded = new PluginStore(dataDir);
    reloaded.load();
    assert.equal(reloaded.state.settings.hotUpdateEnabled, false);

    reloaded.updateSettings({ hotUpdateEnabled: true });
    const reEnabled = new PluginStore(dataDir);
    reEnabled.load();
    assert.equal(reEnabled.state.settings.hotUpdateEnabled, true);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});
