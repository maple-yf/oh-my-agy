import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const WEB_DIR = resolve(__dirname, '../web');

test('en.json and zh-CN.json have 100% key parity and zero jargon', () => {
  const en = JSON.parse(readFileSync(resolve(WEB_DIR, 'locales/en.json'), 'utf8'));
  const zh = JSON.parse(readFileSync(resolve(WEB_DIR, 'locales/zh-CN.json'), 'utf8'));

  const enKeys = Object.keys(en);
  const zhKeys = Object.keys(zh);
  const enSet = new Set(enKeys);
  const zhSet = new Set(zhKeys);

  assert.deepEqual(enKeys.filter((k) => !zhSet.has(k)), []);
  assert.deepEqual(zhKeys.filter((k) => !enSet.has(k)), []);
  assert.deepEqual(
    [zh.tabSessions, zh.tabSubagents, zh.tabTelemetry, zh.tabSettings],
    ['会话', '子代理', '统计', '设置']
  );

  const zhRaw = JSON.stringify(zh);
  assert.equal(/\b(L1|L2)\b/.test(zhRaw), false);
  assert.equal(/遥测|钩子|舰队|配速|会话总览|策略与清单|大纲草稿|草稿/.test(zhRaw), false);
});

test('AUX_PANE web bundle obeys performance and zero-unsafe-DOM guardrails', () => {
  const html = readFileSync(resolve(WEB_DIR, 'index.html'), 'utf8');
  const css = readFileSync(resolve(WEB_DIR, 'app.css'), 'utf8');
  const js = readFileSync(resolve(WEB_DIR, 'app.js'), 'utf8');

  assert.match(html, /<html\s+lang="en"/);
  assert.equal(/<(?:script|link)\b[^>]*(?:src|href)=["']https?:\/\//i.test(html), false);
  assert.equal(/:has\(/.test(css) || /:has\(/.test(js), false);
  assert.equal(/backdrop-filter/.test(css) || /backdrop-filter/.test(js), false);
  assert.equal(/innerHTML/.test(js) || /innerHTML/.test(html), false);
  assert.equal(/[\u{1F512}\u{1F513}]/u.test(css + js + html), false);
  assert.match(css, /\.aux-telemetry-strip\s*\{[\s\S]*?flex-wrap:\s*nowrap/);
  assert.equal(js.includes('auxSearchInput'), false);
  assert.equal(js.includes('session-list'), false);
  assert.equal(html.includes('chimeToggleBtn'), false);
  assert.equal(html.includes('stripConfigBtn'), false);
  assert.equal(html.includes('stripConfigPopover'), false);
  assert.match(css, /\.aux-tab-btn\s*\{[^}]*cursor:\s*pointer/);
  assert.equal(/\.aux-tab-btn(?:\[draggable="true"\])?\s*\{[^}]*cursor:\s*grab\b/.test(css), false);
  assert.match(css, /\.aux-tab-btn\.is-dragging\s*\{[^}]*cursor:\s*grabbing/);
});
