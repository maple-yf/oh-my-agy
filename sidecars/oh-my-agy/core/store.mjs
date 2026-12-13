import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';

export const DEFAULT_TAB_ORDER = Object.freeze(['sessions', 'subagents', 'telemetry', 'settings']);

/**
 * Normalize a tab order array into a complete deduplicated permutation of all 4 tab IDs.
 */
export function normalizeTabOrder(order) {
  const valid = new Set(DEFAULT_TAB_ORDER);
  const result = [];
  if (Array.isArray(order)) {
    for (const id of order) {
      if (valid.has(id) && !result.includes(id)) {
        result.push(id);
      }
    }
  }
  for (const id of DEFAULT_TAB_ORDER) {
    if (!result.includes(id)) result.push(id);
  }
  return result;
}

export const DEFAULT_SETTINGS = Object.freeze({
  auxTheme: 'follow',
  lang: 'en',
  chimeEnabled: true,
  tabOrder: DEFAULT_TAB_ORDER,
  stripOrder: ['context', 'quota5h', 'quota7d', 'speed', 'model'],
  stripVisible: {
    context: true,
    quota5h: true,
    quota7d: true,
    speed: true,
    model: true
  },
  archiveThresholdDays: 7,
  pinProtect: true,
  budgetCap5hM: 25.0,
  budgetCap7dM: 120.0,
  contextMaxOverrideK: 0,
  hotUpdateEnabled: true
});

/**
 * Resolve plugin private writable directory ($PLUGIN_DATA), never touching host config.json.
 */
export function resolvePluginDataDir(env = process.env) {
  const fromEnv = typeof env.PLUGIN_DATA === 'string' ? env.PLUGIN_DATA.trim() : '';
  if (fromEnv) return resolve(fromEnv);
  return join(homedir(), '.gemini', 'config', 'plugin-data', 'oh-my-agy');
}

/**
 * Resolve a relative path strictly within baseDir, blocking path traversal escapes.
 */
export function resolveWithin(baseDir, relPath) {
  if (typeof relPath !== 'string' || !relPath.trim() || relPath.includes('\0')) {
    throw new Error('Invalid relative path');
  }
  if (isAbsolute(relPath)) {
    throw new Error('Absolute path is not allowed inside confined root');
  }
  const base = resolve(baseDir);
  const target = resolve(base, relPath);
  const prefix = base.endsWith('/') || base.endsWith('\\') ? base : base + (process.platform === 'win32' ? '\\' : '/');
  if (target !== base && !target.startsWith(prefix)) {
    throw new Error(`Path escapes confined directory: ${relPath}`);
  }
  return target;
}

/**
 * Atomically write JSON data to disk via temp file + rename.
 */
export function atomicWriteJson(filePath, data) {
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  renameSync(tmpPath, filePath);
}

/**
 * Safely read and parse a JSON file, returning fallback when missing or corrupt.
 */
export function readJsonSafe(filePath, fallback) {
  try {
    if (!existsSync(filePath)) return fallback;
    const raw = readFileSync(filePath, 'utf8');
    if (!raw.trim()) return fallback;
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

/**
 * Create a clean default persisted state object.
 */
export function createDefaultState() {
  return {
    schemaVersion: 5,
    settings: {
      ...DEFAULT_SETTINGS,
      tabOrder: DEFAULT_TAB_ORDER.slice(),
      stripOrder: DEFAULT_SETTINGS.stripOrder.slice(),
      stripVisible: { ...DEFAULT_SETTINGS.stripVisible }
    },
    activeConvId: null,
    lastBackupSummary: '',
    conversations: {},
    hooksLog: [],
    quotaBuckets: [],
    tailerCursors: {}
  };
}

/**
 * Atomic JSON store confined to $PLUGIN_DATA.
 */
export class PluginStore {
  constructor(dataDir = resolvePluginDataDir()) {
    this.dataDir = resolve(dataDir);
    this.statePath = resolveWithin(this.dataDir, 'state.json');
    this.state = createDefaultState();
  }

  load() {
    const raw = readJsonSafe(this.statePath, null);
    if (!raw || typeof raw !== 'object') {
      this.state = createDefaultState();
      return this.state;
    }
    const base = createDefaultState();
    const s = raw.settings && typeof raw.settings === 'object' ? raw.settings : {};
    const isCurrentSchema = Number(raw.schemaVersion) >= 5;
    const mergedSettings = {
      ...base.settings,
      ...s,
      tabOrder: normalizeTabOrder(s.tabOrder),
      stripOrder: Array.isArray(s.stripOrder) && s.stripOrder.length ? s.stripOrder : base.settings.stripOrder,
      stripVisible: {
        ...base.settings.stripVisible,
        ...(s.stripVisible && typeof s.stripVisible === 'object' ? s.stripVisible : {})
      }
    };
    if (!isCurrentSchema && Number(s.budgetCap5hM) === 4.5 && Number(s.budgetCap7dM) === 18) {
      mergedSettings.budgetCap5hM = base.settings.budgetCap5hM;
      mergedSettings.budgetCap7dM = base.settings.budgetCap7dM;
    }
    this.state = {
      schemaVersion: 5,
      settings: mergedSettings,
      activeConvId: typeof raw.activeConvId === 'string' ? raw.activeConvId : null,
      lastBackupSummary: typeof raw.lastBackupSummary === 'string' ? raw.lastBackupSummary : '',
      conversations: isCurrentSchema && raw.conversations && typeof raw.conversations === 'object' ? raw.conversations : {},
      hooksLog: isCurrentSchema && Array.isArray(raw.hooksLog) ? raw.hooksLog.slice(0, 50) : [],
      quotaBuckets: isCurrentSchema && Array.isArray(raw.quotaBuckets) ? raw.quotaBuckets : [],
      tailerCursors: isCurrentSchema && raw.tailerCursors && typeof raw.tailerCursors === 'object' ? raw.tailerCursors : {}
    };
    return this.state;
  }

  save() {
    atomicWriteJson(this.statePath, this.state);
  }

  updateSettings(patch) {
    if (!patch || typeof patch !== 'object') return this.state.settings;
    const next = { ...this.state.settings };
    if (typeof patch.auxTheme === 'string') next.auxTheme = patch.auxTheme;
    if (typeof patch.lang === 'string') next.lang = patch.lang;
    if (typeof patch.chimeEnabled === 'boolean') next.chimeEnabled = patch.chimeEnabled;
    if (Array.isArray(patch.tabOrder)) next.tabOrder = normalizeTabOrder(patch.tabOrder);
    if (Array.isArray(patch.stripOrder)) next.stripOrder = patch.stripOrder.slice();
    if (patch.stripVisible && typeof patch.stripVisible === 'object') {
      next.stripVisible = { ...next.stripVisible, ...patch.stripVisible };
    }
    if (Number.isFinite(Number(patch.archiveThresholdDays)) && Number(patch.archiveThresholdDays) > 0) {
      next.archiveThresholdDays = Number(patch.archiveThresholdDays);
    }
    if (typeof patch.pinProtect === 'boolean') next.pinProtect = patch.pinProtect;
    if (Number.isFinite(Number(patch.budgetCap5hM)) && Number(patch.budgetCap5hM) > 0) {
      next.budgetCap5hM = Number(patch.budgetCap5hM);
    }
    if (Number.isFinite(Number(patch.budgetCap7dM)) && Number(patch.budgetCap7dM) > 0) {
      next.budgetCap7dM = Number(patch.budgetCap7dM);
    }
    if (Number.isFinite(Number(patch.contextMaxOverrideK)) && Number(patch.contextMaxOverrideK) >= 0) {
      next.contextMaxOverrideK = Math.round(Number(patch.contextMaxOverrideK));
    }
    if (typeof patch.hotUpdateEnabled === 'boolean') {
      next.hotUpdateEnabled = patch.hotUpdateEnabled;
    }
    this.state.settings = next;
    this.save();
    return this.state.settings;
  }
}
