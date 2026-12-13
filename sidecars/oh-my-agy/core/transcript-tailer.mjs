import { closeSync, existsSync, openSync, readSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath } from 'node:url';

const CHUNK_BYTES = 64 * 1024;

function stripQuotes(val) {
  return typeof val === 'string' ? val.trim().replace(/^["'](.*)["']$/, '$1') : '';
}

function hasFiniteField(obj, keys) {
  return keys.some((k) => {
    const v = obj[k];
    if (v === undefined || v === null || v === '') return false;
    return Number.isFinite(Number(v));
  });
}

function extractUsage(entry) {
  const raw =
    entry.usageMetadata ||
    entry.usage_metadata ||
    entry.usage ||
    entry.message?.usage ||
    entry.response?.usageMetadata ||
    entry.response?.usage_metadata ||
    null;

  if (raw && typeof raw === 'object') {
    const input = Number(raw.promptTokenCount ?? raw.prompt_tokens ?? raw.inputTokens ?? raw.input_tokens ?? 0) || 0;
    const output = Number(raw.candidatesTokenCount ?? raw.completion_tokens ?? raw.outputTokens ?? raw.output_tokens ?? 0) || 0;
    const system = Number(raw.systemTokenCount ?? raw.system_tokens ?? 0) || 0;
    const tools = Number(raw.toolTokenCount ?? raw.tool_tokens ?? 0) || 0;
    const cached = Number(
      raw.cachedContentTokenCount ??
      raw.cached_content_token_count ??
      raw.cacheReadInputTokens ??
      raw.cache_read_input_tokens ??
      raw.cache_read_tokens ??
      0
    ) || 0;
    const totalRaw = Number(raw.totalTokenCount ?? raw.total_tokens ?? raw.totalTokens ?? 0) || 0;
    const total = totalRaw > 0 ? totalRaw : input + output;
    const history = Math.max(0, input - system - tools);
    const quotaTokens = cached > 0 ? Math.max(0, Math.round(total - cached * 0.9)) : total;
    return { total, input, output, system, history, tools, quotaTokens };
  }

  if (hasFiniteField(entry, ['input_tokens', 'cache_read_tokens', 'output_tokens'])) {
    const freshInput = Math.max(0, Number(entry.input_tokens) || 0);
    const cacheRead = Math.max(0, Number(entry.cache_read_tokens) || 0);
    const output = Math.max(0, Number(entry.output_tokens) || 0);
    const input = freshInput + cacheRead;
    const total = input + output;
    const stepIdx = Number(entry.step_index ?? entry.stepIdx);
    const system = stepIdx === 1 ? freshInput : 0;
    const history = cacheRead;
    const tools = stepIdx === 1 ? 0 : freshInput;
    const quotaTokens = Math.round(freshInput + output + cacheRead * 0.1);
    return { total, input, output, system, history, tools, quotaTokens };
  }

  return { total: 0, input: 0, output: 0, system: 0, history: 0, tools: 0, quotaTokens: 0 };
}

function extractTitleHint(obj) {
  if (obj.type !== 'USER_INPUT' || typeof obj.content !== 'string') return null;
  const match = obj.content.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i);
  const raw = match ? match[1] : obj.content.replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, '');
  const clean = raw.replace(/\s+/g, ' ').trim();
  if (!clean) return null;
  return clean.slice(0, 48);
}

function inferPhaseHint(entry, toolCalls = []) {
  const names = toolCalls.map((tc) => String(tc?.name || '')).join(' ');
  const text = `${names} ${entry.stepType || ''} ${entry.type || ''} ${entry.toolName || ''}`.toLowerCase();
  if (text.includes('search') || text.includes('read_file') || text.includes('grep') || text.includes('rg')) return 'Research';
  if (text.includes('edit') || text.includes('write') || text.includes('replace')) return 'Coding';
  if (text.includes('test') || text.includes('check') || text.includes('run_command')) return 'Verification';
  if (text.includes('plan') || (typeof entry.thinking === 'string' && entry.thinking.trim())) return 'Planning';
  return null;
}

function extractBalancedJson(text, startIdx) {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = startIdx; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return text.slice(startIdx, i + 1);
    }
  }
  return null;
}

function resolveTranscriptFromUri(uriOrPath) {
  if (typeof uriOrPath !== 'string' || !uriOrPath.trim()) return null;
  let resolved = uriOrPath.trim();
  if (resolved.startsWith('file://')) {
    try {
      resolved = fileURLToPath(resolved);
    } catch {
      return null;
    }
  }
  if (resolved.endsWith('/transcript.jsonl') || resolved.endsWith('\\transcript.jsonl')) {
    const fullPath = join(dirname(resolved), 'transcript_full.jsonl');
    if (existsSync(fullPath)) return fullPath;
  }
  return resolved;
}

function extractSubagentCreated(obj) {
  if (obj.type !== 'GENERIC' || typeof obj.content !== 'string') return null;
  const marker = 'Created the following subagent:';
  const markerIdx = obj.content.indexOf(marker);
  if (markerIdx === -1) return null;
  const braceIdx = obj.content.indexOf('{', markerIdx + marker.length);
  if (braceIdx === -1) return null;
  const jsonText = extractBalancedJson(obj.content, braceIdx);
  if (!jsonText) return null;
  try {
    const parsed = JSON.parse(jsonText);
    if (!parsed || typeof parsed.conversationId !== 'string' || !parsed.conversationId) return null;
    return {
      conversationId: parsed.conversationId,
      transcriptPath: resolveTranscriptFromUri(parsed.logAbsoluteUri || parsed.transcriptPath || '')
    };
  } catch {
    return null;
  }
}

function extractSubagentMessageSender(obj) {
  if (obj.type !== 'SYSTEM_MESSAGE' || typeof obj.content !== 'string') return null;
  const match = obj.content.match(/\[Message\][^\n]*\bsender=([a-f0-9-]+)/i);
  return match ? match[1] : null;
}

/**
 * Parse one NDJSON transcript line into a normalized telemetry event.
 */
export function parseTranscriptLine(line) {
  const trimmed = line.trim();
  if (!trimmed) return null;
  let obj;
  try {
    obj = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (!obj || typeof obj !== 'object') return null;

  const rawTs = obj.timestamp ?? obj.ts ?? obj.created_at;
  const tsParsed = typeof rawTs === 'number'
    ? rawTs
    : typeof rawTs === 'string'
      ? Date.parse(rawTs)
      : NaN;

  const toolCalls = Array.isArray(obj.tool_calls)
    ? obj.tool_calls
    : (obj.toolCall || obj.tool_call ? [obj.toolCall || obj.tool_call] : []);
  const toolNames = toolCalls.map((tc) => String(tc?.name || '')).filter(Boolean);
  if (toolNames.length === 0 && typeof obj.toolName === 'string' && obj.toolName) {
    toolNames.push(obj.toolName);
  }
  const toolName = toolNames[0] || null;
  const spawnCall = toolCalls.find((tc) => tc?.name === 'invoke_subagent') || null;
  const subagentSpawn = spawnCall
    ? {
        conversationId: obj.subagentConversationId || obj.result?.conversationId || null,
        name: stripQuotes(spawnCall.args?.Role) || stripQuotes(spawnCall.args?.TypeName) || 'subagent',
        role: stripQuotes(spawnCall.args?.Role) || stripQuotes(spawnCall.args?.TypeName) || 'Subagent',
        model: stripQuotes(spawnCall.args?.Model) || obj.modelName || obj.model || 'inherit',
        promptPreview: stripQuotes(spawnCall.args?.Prompt).slice(0, 100)
      }
    : null;
  const subagentCreated = extractSubagentCreated(obj);
  const subagentMessageSender = extractSubagentMessageSender(obj);

  const usage = extractUsage(obj);
  const durationMs = Number(obj.durationMs ?? obj.duration_ms ?? 0) || 0;
  const tokPerSec = durationMs > 0 && usage.output > 0
    ? Math.round((usage.output * 1000) / durationMs)
    : Number(obj.tokPerSec || 0) || 0;

  const rawCtxMax =
    obj.contextMax ??
    obj.context_max ??
    obj.contextWindow ??
    obj.context_window ??
    obj.maxContextTokens ??
    obj.max_context_tokens ??
    obj.maxInputTokens;
  const contextMax =
    rawCtxMax !== undefined &&
    rawCtxMax !== null &&
    Number.isFinite(Number(rawCtxMax)) &&
    Number(rawCtxMax) > 0
      ? Number(rawCtxMax)
      : null;

  const rawStepIdx = obj.stepIdx ?? obj.step_index;
  return {
    ts: Number.isFinite(tsParsed) ? tsParsed : Date.now(),
    stepIdx: rawStepIdx !== undefined && rawStepIdx !== null && Number.isFinite(Number(rawStepIdx)) ? Number(rawStepIdx) : null,
    role: obj.role || obj.type || null,
    modelName: obj.modelName || obj.model || null,
    contextMax,
    titleHint: extractTitleHint(obj),
    usage,
    tokPerSec,
    toolName,
    toolNames,
    subagentSpawn,
    subagentCreated,
    subagentMessageSender,
    phaseHint: inferPhaseHint(obj, toolCalls)
  };
}

/**
 * Incremental byte-offset reader for append-only NDJSON transcript and hook logs.
 */
export class TranscriptTailer {
  constructor(initialCursors = {}) {
    this.cursors = new Map();
    for (const [p, c] of Object.entries(initialCursors)) {
      if (c && Number.isFinite(c.byteOffset)) {
        this.cursors.set(p, {
          byteOffset: c.byteOffset,
          ino: c.ino ?? null,
          partialLine: typeof c.partialLine === 'string' ? c.partialLine : ''
        });
      }
    }
  }

  exportCursors() {
    return Object.fromEntries(this.cursors.entries());
  }

  /**
   * Read newly appended bytes from filePath and return parsed events.
   */
  tailFile(filePath, parser = parseTranscriptLine) {
    if (!filePath || !existsSync(filePath)) {
      return { reset: false, entries: [] };
    }

    let stat;
    try {
      stat = statSync(filePath);
    } catch {
      return { reset: false, entries: [] };
    }
    if (!stat.isFile()) return { reset: false, entries: [] };

    let cursor = this.cursors.get(filePath) || { byteOffset: 0, ino: stat.ino, partialLine: '' };
    let reset = false;

    if (stat.size < cursor.byteOffset || (cursor.ino !== null && stat.ino !== cursor.ino)) {
      cursor = { byteOffset: 0, ino: stat.ino, partialLine: '' };
      reset = true;
    }

    if (stat.size === cursor.byteOffset) {
      this.cursors.set(filePath, cursor);
      return { reset, entries: [] };
    }

    const decoder = new StringDecoder('utf8');
    let text = cursor.partialLine;
    const fd = openSync(filePath, 'r');
    try {
      let pos = cursor.byteOffset;
      const buf = Buffer.allocUnsafe(Math.min(CHUNK_BYTES, Math.max(1, stat.size - pos)));
      while (pos < stat.size) {
        const toRead = Math.min(buf.length, stat.size - pos);
        const bytesRead = readSync(fd, buf, 0, toRead, pos);
        if (bytesRead <= 0) break;
        pos += bytesRead;
        text += decoder.write(buf.subarray(0, bytesRead));
      }
      cursor.byteOffset = pos;
      cursor.ino = stat.ino;
    } finally {
      closeSync(fd);
    }

    const lines = text.split('\n');
    const partialLine = lines.pop() ?? '';
    cursor.partialLine = partialLine;
    this.cursors.set(filePath, cursor);

    const entries = [];
    for (const line of lines) {
      const parsed = parser(line);
      if (parsed !== null) entries.push(parsed);
    }
    return { reset, entries };
  }
}
