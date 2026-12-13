import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..');
const DIST_DIR = join(REPO_ROOT, 'dist');

const pluginManifest = JSON.parse(readFileSync(join(REPO_ROOT, 'plugin.json'), 'utf8'));
const version = pluginManifest.version || '0.0.0';
const zipName = `oh-my-agy-v${version}.zip`;
const stageDir = join(DIST_DIR, `_stage_v${version}`);
const zipPath = join(DIST_DIR, zipName);
const sumsPath = join(DIST_DIR, 'SHA256SUMS');

function copyCleanBundle() {
  rmSync(stageDir, { recursive: true, force: true });
  mkdirSync(stageDir, { recursive: true });

  for (const rel of ['plugin.json', 'hooks.json', 'assets', 'hooks', 'skills', 'README.md', 'LICENSE']) {
    const src = join(REPO_ROOT, rel);
    if (!existsSync(src)) continue;
    cpSync(src, join(stageDir, rel), { recursive: true });
  }

  cpSync(join(REPO_ROOT, 'sidecars'), join(stageDir, 'sidecars'), {
    recursive: true,
    filter: (srcPath) => !srcPath.endsWith(`${join('sidecars', 'oh-my-agy', 'test')}`) && !srcPath.includes(`${join('sidecars', 'oh-my-agy', 'test')}/`) && !srcPath.includes(`${join('sidecars', 'oh-my-agy', 'test')}\\`)
  });
}

function main() {
  mkdirSync(DIST_DIR, { recursive: true });
  try {
    copyCleanBundle();

    const validateOut = execFileSync('agy', ['plugin', 'validate', stageDir, '--strict', '--json'], {
      encoding: 'utf8',
      stdio: 'pipe'
    });
    const report = JSON.parse(validateOut);
    if ((report.findings || []).length > 0) {
      throw new Error(`Strict plugin validation returned findings: ${JSON.stringify(report.findings)}`);
    }

    rmSync(zipPath, { force: true });
    if (process.platform === 'win32') {
      execFileSync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', 'Compress-Archive -Path "$env:OMA_STAGE\\*" -DestinationPath $env:OMA_ZIP -Force'],
        { env: { ...process.env, OMA_STAGE: stageDir, OMA_ZIP: zipPath }, stdio: 'inherit' }
      );
    } else {
      execFileSync('zip', ['-rq', zipPath, '.'], { cwd: stageDir, stdio: 'inherit' });
    }

    const digest = createHash('sha256').update(readFileSync(zipPath)).digest('hex').toLowerCase();
    writeFileSync(sumsPath, `${digest}  ${zipName}\n`, 'utf8');
    console.log(JSON.stringify({ ok: true, zipPath, sumsPath, sha256: digest, version }, null, 2));
  } finally {
    rmSync(stageDir, { recursive: true, force: true });
  }
}

main();
