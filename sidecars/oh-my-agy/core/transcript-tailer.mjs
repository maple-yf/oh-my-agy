import { closeSync, existsSync, openSync, readSync, statSync } from 'node:fs';
import { StringDecoder } from 'node:string_decoder';

const CHUNK_BYTES = 64 * 1024;

function extractUsage(entry) {
  const raw =
    entry.usageMetadata ||
    entry.usage_metadata ||
    entry.usage ||
    entry.message?.usage ||
    entry.response?.usageMetadata ||
    entry.response?.usage_metadata ||
    null;

  if (!raw || typeof raw !== 'object') {
    return { total: 0, input: 0, output: 0, system: 0, history: 0, tools: 0 };
  }

  const input = Number(raw.promptTokenCount ?? raw.prompt_tokens ?? raw.inputTokens ?? raw.input_tokens ?? 0) || 0;
  const output = Number(raw.candidatesTokenCount ?? raw.completion_tokens ?? raw.outputTokens ?? raw.output_tokens ?? 0) || 0;
  const system = Number(raw.systemTokenCount ?? raw.system_tokens ?? 0) || 0;
  const tools = Number(raw.toolTokenCount ?? raw.tool_tokens ?? 0) || 0;
  const totalRaw = Number(raw.totalTokenCount ?? raw.total_tokens ?? raw.totalTokens ?? 0) || 0;
  const total = totalRaw > 0 ? totalRaw : input + output;
  const history = Math.max(0, input - system - tools);

  return { total, input, output, system, history, tools };
}

function inferPhaseHint(entry) {
  const text = String(entry.stepType || entry.type || entry.toolName || entry.toolCall?.name || '').toLowerCase();
  if (text.includes('plan')) return 'Planning';
  if (text.includes('search') || text.includes('read_file') || text.includes('grep')) return 'Research';
  if (text.includes('test') || text.includes('check') || text.includes('run_command')) return 'Verification';
  if (text.includes('edit') || text.includes('write') || text.includes('replace')) return 'Coding';
  return null;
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

  const tsParsed = typeof obj.timestamp === 'number'
    ? obj.timestamp
    : typeof obj.ts === 'number'
      ? obj.ts
      : typeof obj.timestamp === 'string'
        ? Date.parse(obj.timestamp)
        : NaN;

  const toolCall = obj.toolCall || obj.tool_call || null;
  const toolName = toolCall?.name || obj.toolName || null;
  const subagentSpawn = toolName === 'invoke_subagent'
    ? {
        conversationId: obj.subagentConversationId || obj.result?.conversationId || null,
        name: toolCall?.args?.Role || toolCall?.args?.TypeName || 'subagent',
        role: toolCall?.args?.Role || toolCall?.args?.TypeName || 'Subagent',
        model: toolCall?.args?.Model || obj.modelName || 'inherit'
      }
    : null;

  const usage = extractUsage(obj);
  const durationMs = Number(obj.durationMs ?? obj.duration_ms ?? 0) || 0;
  const tokPerSec = durationMs > 0 && usage.output > 0
    ? Math.round((usage.output * 1000) / durationMs)
    : Number(obj.tokPerSec || 0) || 0;

  return {
    ts: Number.isFinite(tsParsed) ? tsParsed : Date.now(),
    stepIdx: Number.isFinite(Number(obj.stepIdx)) ? Number(obj.stepIdx) : null,
    role: obj.role || obj.type || null,
    modelName: obj.modelName || obj.model || null,
    usage,
    tokPerSec,
    toolName,
    subagentSpawn,
    phaseHint: inferPhaseHint(obj)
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
