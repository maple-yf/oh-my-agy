import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { atomicWriteJson, readJsonSafe, resolveWithin } from '../core/store.mjs';

export const OFFICIAL_REPO = 'maple-yf/oh-my-agy';
export const ALLOWED_DOWNLOAD_HOSTS = new Set([
  'api.github.com',
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com'
]);

const CORE_BUNDLE_ENTRIES = ['plugin.json', 'hooks.json', 'assets', 'hooks', 'skills', 'sidecars'];

/**
 * Detect whether plugin is managed by official Marketplace (numeric catalog ID directory)
 * or installed directly from GitHub / local directory.
 */
export function detectInstallSource(pluginRoot) {
  const dirName = basename(resolve(pluginRoot));
  return /^-?\d{6,}$/.test(dirName) ? 'marketplace' : 'direct';
}

/**
 * Compare two semver strings (v?major.minor.patch). Returns 1, -1, or 0.
 */
export function compareSemver(a, b) {
  const parse = (raw) =>
    String(raw || '0.0.0')
      .replace(/^v/i, '')
      .split('-')[0]
      .split('.')
      .slice(0, 3)
      .map((n) => parseInt(n, 10) || 0);

  const pa = parse(a);
  const pb = parse(b);
  for (let i = 0; i < 3; i++) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff > 0) return 1;
    if (diff < 0) return -1;
  }
  return 0;
}

/**
 * Parse SHA256SUMS file text to locate the expected lowercase hex digest for filename.
 */
export function parseSha256Sums(content, filename) {
  if (typeof content !== 'string' || !filename) return null;
  const lines = content.split(/\r?\n/);
  for (const line of lines) {
    const match = line.trim().match(/^([a-fA-F0-9]{64})\s+\*?(.+)$/);
    if (!match) continue;
    if (basename(match[2].trim()) === basename(filename)) {
      return match[1].toLowerCase();
    }
  }
  return null;
}

/**
 * Verify a file's SHA-256 digest matches expectedHex cleanly.
 */
export function verifySha256(filePath, expectedHex) {
  if (!expectedHex || !existsSync(filePath)) return false;
  const hash = createHash('sha256').update(readFileSync(filePath)).digest('hex').toLowerCase();
  return hash === String(expectedHex).trim().toLowerCase();
}

export function assertAllowedDownloadUrl(rawUrl) {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'https:' || !ALLOWED_DOWNLOAD_HOSTS.has(parsed.hostname)) {
    throw new Error(`Disallowed update URL host: ${parsed.hostname}`);
  }
  return parsed.toString();
}

function copyCoreEntries(srcRoot, dstRoot) {
  mkdirSync(dstRoot, { recursive: true });
  for (const entry of CORE_BUNDLE_ENTRIES) {
    const src = resolveWithin(srcRoot, entry);
    if (!existsSync(src)) continue;
    const dst = resolveWithin(dstRoot, entry);
    cpSync(src, dst, { recursive: true, force: true });
  }
}

function defaultExtractZip(zipPath, destDir) {
  mkdirSync(destDir, { recursive: true });
  if (process.platform === 'win32') {
    execFileSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', 'Expand-Archive -LiteralPath $env:OMA_ZIP -DestinationPath $env:OMA_DEST -Force'],
      { env: { ...process.env, OMA_ZIP: zipPath, OMA_DEST: destDir }, stdio: 'pipe' }
    );
    return;
  }
  execFileSync('unzip', ['-oq', zipPath, '-d', destDir], { stdio: 'pipe' });
}

function defaultValidatePlugin(dirPath) {
  const out = execFileSync('agy', ['plugin', 'validate', dirPath, '--strict', '--json'], { encoding: 'utf8', stdio: 'pipe' });
  const parsed = JSON.parse(out);
  const bad = (parsed.findings || []).filter((f) => f.severity === 'error' || f.severity === 'warning');
  if (bad.length > 0) {
    throw new Error(`Plugin validation failed: ${bad[0].message}`);
  }
}

/**
 * Boot-time self-healing rollback sentinel: if new update crashes twice before marking healthy,
 * automatically restore previous backup into pluginRoot without touching config.json.
 */
export function checkAndRollbackIfUnhealthy(dataDir, pluginRoot) {
  const sentinelPath = resolveWithin(dataDir, 'updates/pending-health.json');
  const sentinel = readJsonSafe(sentinelPath, null);
  if (!sentinel || typeof sentinel !== 'object') {
    return { status: 'clean', markHealthy: () => {} };
  }

  const attempts = Number(sentinel.attempts) || 0;
  if (attempts >= 2 && sentinel.backupDir && existsSync(sentinel.backupDir)) {
    copyCoreEntries(sentinel.backupDir, pluginRoot);
    rmSync(sentinelPath, { force: true });
    return {
      status: 'rolled-back',
      fromVersion: sentinel.fromVersion,
      toVersion: sentinel.toVersion,
      markHealthy: () => {}
    };
  }

  atomicWriteJson(sentinelPath, { ...sentinel, attempts: attempts + 1 });
  return {
    status: 'pending',
    markHealthy: () => {
      rmSync(sentinelPath, { force: true });
    }
  };
}

/**
 * Zero-risk GitHub Release hot-updater scoped strictly to $PLUGIN_ROOT and $PLUGIN_DATA.
 */
export class HotUpdater {
  constructor({
    pluginRoot,
    dataDir,
    repo = OFFICIAL_REPO,
    fetchFn = globalThis.fetch,
    extractZipFn = defaultExtractZip,
    validateFn = defaultValidatePlugin,
    exitFn = (code) => process.exit(code)
  }) {
    this.pluginRoot = resolve(pluginRoot);
    this.dataDir = resolve(dataDir);
    this.repo = repo;
    this.fetchFn = fetchFn;
    this.extractZipFn = extractZipFn;
    this.validateFn = validateFn;
    this.exitFn = exitFn;
  }

  getCurrentVersion() {
    const manifest = readJsonSafe(join(this.pluginRoot, 'plugin.json'), {});
    return manifest.version || '0.0.0';
  }

  async checkForUpdate() {
    const currentVersion = this.getCurrentVersion();
    const installSource = detectInstallSource(this.pluginRoot);
    if (installSource === 'marketplace') {
      return {
        installSource,
        currentVersion,
        latestVersion: currentVersion,
        hasUpdate: false
      };
    }

    const apiUrl = assertAllowedDownloadUrl(`https://api.github.com/repos/${this.repo}/releases/latest`);
    const res = await this.fetchFn(apiUrl, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'oh-my-agy-updater'
      }
    });
    if (!res || !res.ok) {
      throw new Error(`GitHub Releases check failed (${res ? res.status : 'network error'})`);
    }
    const rel = await res.json();
    const latestVersion = String(rel.tag_name || '').replace(/^v/i, '') || currentVersion;
    const assets = Array.isArray(rel.assets) ? rel.assets : [];
    const zipAsset = assets.find((a) => String(a.name || '').endsWith('.zip')) || null;
    const sumAsset = assets.find((a) => basename(String(a.name || '')) === 'SHA256SUMS') || null;

    if (zipAsset?.browser_download_url) assertAllowedDownloadUrl(zipAsset.browser_download_url);
    if (sumAsset?.browser_download_url) assertAllowedDownloadUrl(sumAsset.browser_download_url);

    return {
      installSource,
      currentVersion,
      latestVersion,
      hasUpdate: compareSemver(latestVersion, currentVersion) > 0 && Boolean(zipAsset && sumAsset),
      releaseNotes: rel.body || '',
      assetName: zipAsset?.name || '',
      assetUrl: zipAsset?.browser_download_url || '',
      sha256Url: sumAsset?.browser_download_url || ''
    };
  }

  async applyUpdate({ exitDelayMs = 150 } = {}) {
    const info = await this.checkForUpdate();
    if (info.installSource === 'marketplace' || !info.hasUpdate) {
      return { applied: false, reason: info.installSource === 'marketplace' ? 'marketplace' : 'up-to-date', info };
    }

    const verTag = info.latestVersion.replace(/[^a-zA-Z0-9._-]/g, '');
    const stageDir = resolveWithin(this.dataDir, `updates/staging/${verTag}`);
    const extractDir = resolveWithin(stageDir, 'extracted');
    const zipPath = resolveWithin(stageDir, basename(info.assetName));

    rmSync(stageDir, { recursive: true, force: true });
    mkdirSync(extractDir, { recursive: true });

    const sumRes = await this.fetchFn(assertAllowedDownloadUrl(info.sha256Url));
    if (!sumRes || !sumRes.ok) throw new Error('Failed to fetch SHA256SUMS');
    const sumText = await sumRes.text();
    const expectedHex = parseSha256Sums(sumText, info.assetName);
    if (!expectedHex) throw new Error(`Missing SHA-256 entry for ${info.assetName}`);

    const zipRes = await this.fetchFn(assertAllowedDownloadUrl(info.assetUrl));
    if (!zipRes || !zipRes.ok) throw new Error('Failed to fetch release zip');
    const zipBuf = Buffer.from(await zipRes.arrayBuffer());
    writeFileSync(zipPath, zipBuf);

    if (!verifySha256(zipPath, expectedHex)) {
      throw new Error('SHA-256 checksum mismatch; aborting update');
    }

    this.extractZipFn(zipPath, extractDir);
    if (this.validateFn) {
      this.validateFn(extractDir);
    }

    const oldTag = info.currentVersion.replace(/[^a-zA-Z0-9._-]/g, '');
    const backupDir = resolveWithin(this.dataDir, `updates/backup/${oldTag}`);
    rmSync(backupDir, { recursive: true, force: true });
    copyCoreEntries(this.pluginRoot, backupDir);

    const sentinelPath = resolveWithin(this.dataDir, 'updates/pending-health.json');
    atomicWriteJson(sentinelPath, {
      fromVersion: info.currentVersion,
      toVersion: info.latestVersion,
      backupDir,
      attempts: 0,
      at: Date.now()
    });

    copyCoreEntries(extractDir, this.pluginRoot);

    const timer = setTimeout(() => {
      this.exitFn(0);
    }, exitDelayMs);
    if (typeof timer.unref === 'function') timer.unref();

    return {
      applied: true,
      fromVersion: info.currentVersion,
      toVersion: info.latestVersion
    };
  }
}
