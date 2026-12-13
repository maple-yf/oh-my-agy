import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { TranscriptTailer, parseTranscriptLine } from '../core/transcript-tailer.mjs';

test('parseTranscriptLine extracts usageMetadata, snake_case usage, and subagent spawns', () => {
  const camel = parseTranscriptLine(JSON.stringify({
    stepIdx: 3,
    modelName: 'Gemini 4 Neon',
    durationMs: 2000,
    usageMetadata: { promptTokenCount: 1200, candidatesTokenCount: 400, systemTokenCount: 200, toolTokenCount: 300 }
  }));
  assert.equal(camel.modelName, 'Gemini 4 Neon');
  assert.equal(camel.usage.total, 1600);
  assert.equal(camel.usage.history, 700);
  assert.equal(camel.tokPerSec, 200);

  const sub = parseTranscriptLine(JSON.stringify({
    toolCall: { name: 'invoke_subagent', args: { Role: 'Code Reviewer', Model: 'Gemini 4 Flash' } },
    subagentConversationId: 'sub-99'
  }));
  assert.equal(sub.subagentSpawn.conversationId, 'sub-99');
  assert.equal(sub.subagentSpawn.name, 'Code Reviewer');
  assert.equal(sub.subagentSpawn.model, 'Gemini 4 Flash');
  assert.equal(parseTranscriptLine('not json'), null);

  const agyStep1 = parseTranscriptLine(JSON.stringify({
    step_index: 1,
    type: 'PLANNER_RESPONSE',
    created_at: '2026-12-13T11:11:28Z',
    model: 'gemini-4-hydrogen-tiered-high',
    input_tokens: 23846,
    cache_read_tokens: 2000,
    output_tokens: 147,
    tool_calls: [{ name: 'invoke_subagent', args: { Role: '"Workspace Inspector"', TypeName: 'research' } }]
  }));
  assert.equal(agyStep1.stepIdx, 1);
  assert.equal(agyStep1.modelName, 'gemini-4-hydrogen-tiered-high');
  assert.equal(agyStep1.usage.system, 23846);
  assert.equal(agyStep1.usage.history, 2000);
  assert.equal(agyStep1.usage.tools, 0);
  assert.equal(agyStep1.usage.output, 147);
  assert.equal(agyStep1.usage.total, 25993);
  assert.equal(agyStep1.usage.quotaTokens, 24193);
  assert.equal(agyStep1.ts, Date.parse('2026-12-13T11:11:28Z'));
  assert.equal(agyStep1.subagentSpawn.name, 'Workspace Inspector');

  const withWindow = parseTranscriptLine(JSON.stringify({
    model: 'gemini-4-neon-medium',
    contextWindow: 1_048_576,
    input_tokens: 1000,
    cache_read_tokens: 10000,
    output_tokens: 500
  }));
  assert.equal(withWindow.contextMax, 1_048_576);
  assert.equal(withWindow.usage.quotaTokens, 2500);

  const userStep = parseTranscriptLine(JSON.stringify({
    step_index: 0,
    type: 'USER_INPUT',
    created_at: '2026-12-13T11:11:28Z',
    content: '<USER_REQUEST>\n  Check plugin status\n</USER_REQUEST>\n<ADDITIONAL_METADATA>ignored</ADDITIONAL_METADATA>'
  }));
  assert.equal(userStep.titleHint, 'Check plugin status');

  const createdLine = parseTranscriptLine(JSON.stringify({
    step_index: 2,
    type: 'GENERIC',
    created_at: '2026-12-13T11:14:54Z',
    content: 'Created At: 2026-12-13T19:14:54+08:00\nCreated the following subagent:\n{\n  "conversationId": "6526c3a7-4e0d-4d0c-83f5-63c297c3578e",\n  "logAbsoluteUri": "file:///tmp/nonexistent-subagent/transcript.jsonl"\n}\nThe subagent will send you a message.'
  }));
  assert.equal(createdLine.subagentCreated.conversationId, '6526c3a7-4e0d-4d0c-83f5-63c297c3578e');
  assert.equal(createdLine.subagentCreated.transcriptPath, '/tmp/nonexistent-subagent/transcript.jsonl');

  const sysMsgLine = parseTranscriptLine(JSON.stringify({
    step_index: 4,
    type: 'SYSTEM_MESSAGE',
    content: '<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-13T11:15:01Z sender=6526c3a7-4e0d-4d0c-83f5-63c297c3578e priority=MESSAGE_PRIORITY_HIGH content=Done\n</SYSTEM_MESSAGE>'
  }));
  assert.equal(sysMsgLine.subagentMessageSender, '6526c3a7-4e0d-4d0c-83f5-63c297c3578e');
});

test('TranscriptTailer reads incrementally, buffers partial lines, and resets on truncation', () => {
  const dir = mkdtempSync(join(tmpdir(), 'oma-tailer-'));
  const file = join(dir, 'transcript.jsonl');
  try {
    writeFileSync(file, JSON.stringify({ modelName: 'Gemini 4 Neon', usage: { input_tokens: 100, output_tokens: 50 } }) + '\n', 'utf8');
    const tailer = new TranscriptTailer();

    const batch1 = tailer.tailFile(file);
    assert.equal(batch1.reset, false);
    assert.equal(batch1.entries.length, 1);
    assert.equal(batch1.entries[0].usage.total, 150);

    // Partial line without newline should stay buffered
    const partialObj = JSON.stringify({ modelName: 'Claude Opus', note: '中文分割测试', usage: { input_tokens: 200, output_tokens: 100 } });
    const half = Math.floor(partialObj.length / 2);
    appendFileSync(file, partialObj.slice(0, half), 'utf8');
    const batch2 = tailer.tailFile(file);
    assert.equal(batch2.entries.length, 0);

    appendFileSync(file, partialObj.slice(half) + '\n', 'utf8');
    const batch3 = tailer.tailFile(file);
    assert.equal(batch3.entries.length, 1);
    assert.equal(batch3.entries[0].usage.total, 300);

    // File truncation resets cursor and re-reads from byte 0
    writeFileSync(file, JSON.stringify({ modelName: 'Gemini 4 Flash', usage: { input_tokens: 40, output_tokens: 20 } }) + '\n', 'utf8');
    const batch4 = tailer.tailFile(file);
    assert.equal(batch4.reset, true);
    assert.equal(batch4.entries.length, 1);
    assert.equal(batch4.entries[0].usage.total, 60);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
