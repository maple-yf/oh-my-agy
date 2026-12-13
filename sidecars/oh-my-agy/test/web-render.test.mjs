import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { TelemetryAggregator } from '../core/telemetry-aggregator.mjs';
import { QuotaForecaster } from '../core/quota-forecaster.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const WEB_DIR = resolve(__dirname, '../web');

function createMockDom() {
  const byId = new Map();

  class FakeClassList {
    constructor(node) {
      this.node = node;
    }
    _set() {
      return new Set(String(this.node.className || '').split(/\s+/).filter(Boolean));
    }
    _save(set) {
      this.node.className = Array.from(set).join(' ');
    }
    add(...cls) {
      const s = this._set();
      cls.forEach((c) => s.add(c));
      this._save(s);
    }
    remove(...cls) {
      const s = this._set();
      cls.forEach((c) => s.delete(c));
      this._save(s);
    }
    toggle(c, force) {
      const s = this._set();
      const shouldAdd = force !== undefined ? Boolean(force) : !s.has(c);
      if (shouldAdd) s.add(c);
      else s.delete(c);
      this._save(s);
      return shouldAdd;
    }
    contains(c) {
      return this._set().has(c);
    }
  }

  class FakeNode {
    constructor(tagName, id = '') {
      this.tagName = String(tagName).toUpperCase();
      this._id = id;
      this.className = '';
      this.classList = new FakeClassList(this);
      this.children = [];
      this.parentNode = null;
      this.attributes = {};
      this.dataset = {};
      this.listeners = {};
      this._textContent = '';
      this.value = '';
      this.checked = false;
      this.selected = false;
      if (id) byId.set(id, this);
    }
    get id() {
      return this._id;
    }
    set id(v) {
      this._id = String(v);
      if (this._id) byId.set(this._id, this);
    }
    get textContent() {
      if (this.children.length === 0) return this._textContent;
      return this._textContent + this.children.map((c) => c.textContent).join('');
    }
    set textContent(v) {
      this.children = [];
      this._textContent = String(v ?? '');
    }
    setAttribute(k, v) {
      this.attributes[k] = String(v);
      if (k === 'id') this.id = v;
    }
    appendChild(child) {
      child.parentNode = this;
      this.children.push(child);
      return child;
    }
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) {
        this.children.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    }
    replaceChildren(...nodes) {
      this._textContent = '';
      this.children = [];
      for (const n of nodes) {
        if (n) this.appendChild(n);
      }
    }
    addEventListener(evt, fn) {
      const key = String(evt).toLowerCase();
      if (!this.listeners[key]) this.listeners[key] = [];
      this.listeners[key].push(fn);
    }
    async click() {
      const fns = this.listeners.click || [];
      for (const fn of fns) {
        await fn({ target: this, currentTarget: this, stopPropagation() {}, preventDefault() {} });
      }
    }
    async trigger(evt, extra = {}) {
      const key = String(evt).toLowerCase();
      const fns = this.listeners[key] || [];
      for (const fn of fns) {
        await fn({ target: this, currentTarget: this, stopPropagation() {}, preventDefault() {}, ...extra });
      }
    }
    contains(target) {
      if (target === this) return true;
      return this.children.some((c) => typeof c.contains === 'function' && c.contains(target));
    }
  }

  const docListeners = {};
  const document = {
    lang: 'en',
    hidden: false,
    documentElement: { lang: 'en' },
    createElement(tag) {
      return new FakeNode(tag);
    },
    createTextNode(txt) {
      const n = new FakeNode('#text');
      n._textContent = String(txt ?? '');
      return n;
    },
    getElementById(id) {
      return byId.get(id) || null;
    },
    querySelector() {
      return null;
    },
    addEventListener(evt, fn) {
      const key = String(evt).toLowerCase();
      if (!docListeners[key]) docListeners[key] = [];
      docListeners[key].push(fn);
    }
  };

  for (const id of [
    'auxPane',
    'auxEntrypointBadge',
    'auxThemeSelect',
    'langToggleBtn',
    'auxTelemetryStrip',
    'auxTabBar',
    'auxBody',
    'compliancePillText',
    'toastStack'
  ]) {
    new FakeNode('div', id);
  }

  return { document, byId };
}

test('AUX_PANE app.js renders all 4 tabs and header controls without ReferenceErrors across locales', async () => {
  const enDict = JSON.parse(readFileSync(resolve(WEB_DIR, 'locales/en.json'), 'utf8'));
  const zhDict = JSON.parse(readFileSync(resolve(WEB_DIR, 'locales/zh-CN.json'), 'utf8'));
  const htmlSource = readFileSync(resolve(WEB_DIR, 'index.html'), 'utf8');
  const appSource = readFileSync(resolve(WEB_DIR, 'app.js'), 'utf8');

  assert.equal(htmlSource.includes('footerMetaText'), false);
  assert.equal(htmlSource.includes('$PLUGIN_DATA'), false);
  assert.equal(htmlSource.includes('chimeToggleBtn'), false);
  assert.equal(htmlSource.includes('stripConfigBtn'), false);

  const now = Date.now();
  const forecaster = new QuotaForecaster();
  const agg = new TelemetryAggregator({}, forecaster);
  agg.applyHookEvent({ ts: now - 5000, event: 'SessionStart', conversationId: 'conv-live', workspaceName: 'oh-my-agy', modelName: 'gemini-4-neon-medium' });
  agg.applyTranscriptDelta('conv-live', {
    ts: now - 4000,
    modelName: 'gemini-4-hydrogen-xhigh',
    phaseHint: 'Planning',
    tokPerSec: 110,
    usage: { total: 20000, input: 18000, output: 2000, system: 10000, history: 8000, tools: 0, quotaTokens: 1200000 }
  });
  agg.applyTranscriptDelta('conv-live', {
    ts: now - 3000,
    modelName: 'gemini-4-neon-medium',
    phaseHint: 'Coding',
    tokPerSec: 85,
    usage: { total: 42000, input: 38000, output: 4000, system: 10000, history: 25000, tools: 3000, quotaTokens: 1800000 },
    toolNames: ['invoke_subagent'],
    subagentSpawn: { conversationId: null, name: 'Repo Inspector', role: 'Research', model: 'inherit', promptPreview: 'Inspect files' }
  });
  agg.applyTranscriptDelta('conv-live', {
    ts: now - 2000,
    usage: { total: 0, input: 0, output: 0, system: 0, history: 0, tools: 0 },
    subagentCreated: { conversationId: 'sub-live', transcriptPath: '/tmp/sub.jsonl' }
  });
  agg.applyHookEvent({ ts: now - 1500, event: 'SessionStart', conversationId: 'sub-live', modelName: 'gemini-4-flash' });
  agg.applyTranscriptDelta('sub-live', {
    ts: now - 1000,
    modelName: 'gemini-4-flash',
    phaseHint: 'Research',
    tokPerSec: 120,
    toolNames: ['read_file'],
    usage: { total: 12000, input: 11000, output: 1000, system: 4000, history: 7000, tools: 0 }
  });
  agg.applyHookEvent({ ts: now - 500, event: 'Stop', conversationId: 'sub-live' });

  const settings = {
    auxTheme: 'follow',
    lang: 'zh-CN',
    chimeEnabled: true,
    tabOrder: ['sessions', 'subagents', 'telemetry', 'settings'],
    stripOrder: ['context', 'quota5h', 'quota7d', 'speed', 'model'],
    stripVisible: { context: true, quota5h: true, quota7d: true, speed: true, model: true },
    archiveThresholdDays: 7,
    pinProtect: true,
    budgetCap5hM: 25.0,
    budgetCap7dM: 120.0,
    contextMaxOverrideK: 0,
    hotUpdateEnabled: true
  };

  const { document, byId } = createMockDom();
  const consoleErrors = [];

  const fetchImpl = async (path, opts = {}) => {
    if (path === '/locales/en.json') return { json: async () => enDict };
    if (path === '/locales/zh-CN.json') return { json: async () => zhDict };
    if (path.startsWith('/api/settings')) {
      Object.assign(settings, JSON.parse(opts.body || '{}'));
      return { json: async () => ({ ok: true, settings: { ...settings } }) };
    }
    if (path.startsWith('/api/state')) {
      const conversations = agg.buildSummaryList(now);
      const activeConversation = conversations.find((c) => !c.isSubagent) || null;
      return {
        json: async () => ({
          etag: 'etag-' + settings.lang,
          activeConvId: activeConversation?.id || null,
          activeConversation,
          conversations,
          settings: { ...settings },
          lastBackupSummary: '',
          hooksLog: [{ ts: now - 500, event: 'Stop', conversationId: 'sub-live', modelName: 'gemini-4-flash' }],
          quotaForecast: forecaster.getSnapshot(now, settings),
          manifests: { 'plugin.json': { name: 'oh-my-agy', version: '1.0.1' } }
        })
      };
    }
    throw new Error('Unexpected fetch path: ' + path);
  };

  const sandbox = {
    document,
    navigator: { clipboard: { writeText: async () => {} } },
    URLSearchParams,
    console: {
      log: () => {},
      warn: () => {},
      error: (...args) => consoleErrors.push(args.map(String).join(' '))
    },
    fetch: fetchImpl
  };
  sandbox.window = {
    fetch: fetchImpl,
    setTimeout: () => 0,
    setInterval: () => 0,
    addEventListener: () => {},
    location: { reload: () => {} }
  };

  vm.runInNewContext(appSource, sandbox, { filename: 'app.js' });
  await new Promise((r) => setTimeout(r, 20));

  assert.deepEqual(consoleErrors, []);
  assert.equal(byId.get('langToggleBtn').textContent, '中文');
  assert.ok(byId.get('auxTelemetryStrip').children.length > 0);
  const stripText = byId.get('auxTelemetryStrip').textContent;
  assert.match(stripText, /5h 3\.0M · 4h \d{2}m/);
  assert.equal(byId.get('auxTelemetryStrip').children[2].textContent, '7d 3.0M');
  assert.equal(stripText.includes('6d 23h'), false);
  assert.equal(byId.get('auxTabBar').children.length, 4);
  assert.ok(byId.get('auxBody').children.length > 0);
  assert.match(byId.get('auxBody').textContent, /gemini-4-neon-medium/);
  assert.match(byId.get('auxBody').textContent, /74\.0k/);
  assert.match(byId.get('auxBody').textContent, /512\.0k/);

  // Telemetry tab (index 2): verify both main Orchestrator models, aligned stage total, and local 5h/7d usage without fake %/ETA
  await byId.get('auxTabBar').children[2].click();
  const telText = byId.get('auxBody').textContent;
  assert.match(telText, /gemini-4-neon-medium \(42\.0k\) \+ gemini-4-hydrogen-xhigh \(20\.0k\)/);
  assert.match(telText, /合计 74\.0k/);
  assert.match(telText, /各阶段 Token74\.0k/);
  assert.match(telText, /5 小时3\.0M/);
  assert.equal((telText.match(/重置倒计时:/g) || []).length, 1);
  assert.match(telText, /重置倒计时: 4h \d{2}m/);
  assert.equal(telText.includes('预计耗尽'), false);
  assert.equal(telText.includes('已达上限'), false);

  // Settings tab (index 3): verify Auto-Archive & Quota Caps cards are removed
  await byId.get('auxTabBar').children[3].click();
  const setText = byId.get('auxBody').textContent;
  assert.equal(setText.includes('自动归档与备份'), false);
  assert.equal(setText.includes('本地额度上限'), false);
  assert.match(setText, /顶部状态条/);
  assert.match(setText, /GitHub 一键热更新/);
  assert.match(setText, /官方配置文件/);

  // Drag Telemetry tab (index 2) onto Session tab (index 0) and verify reorder + persistence
  const storeTransfer = {};
  const dataTransfer = {
    effectAllowed: 'none',
    dropEffect: 'none',
    setData: (k, v) => { storeTransfer[k] = v; },
    getData: (k) => storeTransfer[k] || ''
  };
  await byId.get('auxTabBar').children[2].trigger('dragstart', { dataTransfer });
  await byId.get('auxTabBar').children[0].trigger('dragover', { dataTransfer });
  await byId.get('auxTabBar').children[0].trigger('drop', { dataTransfer });
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(settings.tabOrder, ['telemetry', 'sessions', 'subagents', 'settings']);
  assert.deepEqual(
    byId.get('auxTabBar').children.map((c) => c.dataset.tabId),
    ['telemetry', 'sessions', 'subagents', 'settings']
  );

  for (let i = 0; i < 4; i++) {
    await byId.get('auxTabBar').children[i].click();
    assert.ok(byId.get('auxBody').children.length > 0, `Tab ${i} rendered empty body`);
  }

  await byId.get('langToggleBtn').click();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(byId.get('langToggleBtn').textContent, 'EN');
  assert.deepEqual(
    byId.get('auxTabBar').children.map((c) => c.textContent),
    ['Telemetry', 'Session', 'Subagents1', 'Settings']
  );

  for (let i = 0; i < 4; i++) {
    await byId.get('auxTabBar').children[i].click();
    assert.ok(byId.get('auxBody').children.length > 0, `EN Tab ${i} rendered empty body`);
  }
  assert.deepEqual(consoleErrors, []);
});
