import test from 'node:test';
import assert from 'node:assert/strict';
import { TelemetryAggregator, aggregateConversationUsage, createConversationRecord, inferContextWindowMax } from '../core/telemetry-aggregator.mjs';
import { QuotaForecaster } from '../core/quota-forecaster.mjs';

test('aggregateConversationUsage splits Main/Subagent and computes token-weighted model speed', () => {
  const usage = aggregateConversationUsage({
    modelName: 'Gemini 4 Neon',
    totalTokens: 1_000_000,
    tokPerSec: 80,
    contextUsed: 120_000,
    contextMax: 200_000,
    subagents: [
      { id: 's1', model: 'Gemini 4 Neon', tokens: 200_000, tokPerSec: 120 },
      { id: 's2', model: 'Gemini 4 Flash', tokens: 200_000, tokPerSec: 150 }
    ]
  });

  // Main gets 1,000,000 - 400,000 = 600,000
  assert.equal(usage.mainAgentTokens, 600_000);
  assert.equal(usage.subTotalTokens, 400_000);
  assert.equal(usage.contextPct, 60.0);

  // Gemini 4 Neon total: 600k@80 + 200k@120 = 800k, weighted avg = (48M + 24M)/800k = 90 tok/s
  assert.equal(usage.modelUsage.length, 2);
  assert.equal(usage.modelUsage[0].model, 'Gemini 4 Neon');
  assert.equal(usage.modelUsage[0].tokens, 800_000);
  assert.equal(usage.modelUsage[0].avgSpeed, 90);
  assert.equal(usage.modelUsage[0].sharePct, 80.0);
  assert.equal(usage.modelUsage[0].agentCount, 2);

  assert.equal(usage.modelUsage[1].model, 'Gemini 4 Flash');
  assert.equal(usage.modelUsage[1].tokens, 200_000);
  assert.equal(usage.modelUsage[1].avgSpeed, 150);
  assert.equal(usage.modelUsage[1].sharePct, 20.0);
});

test('aggregateConversationUsage safely handles zero-token sessions without NaN', () => {
  const zero = aggregateConversationUsage({
    modelName: 'Gemini 4 Neon',
    totalTokens: 0,
    tokPerSec: 0,
    contextUsed: 0,
    contextMax: 200_000,
    subagents: []
  });
  assert.equal(zero.mainAgentTokens, 0);
  assert.equal(zero.modelUsage[0].avgSpeed, 0);
  assert.equal(zero.modelUsage[0].sharePct, 0);
});

test('TelemetryAggregator processes lifecycle hooks and transcript deltas', () => {
  const forecaster = new QuotaForecaster();
  const agg = new TelemetryAggregator({}, forecaster);
  const t0 = 1_765_000_000_000;

  agg.applyHookEvent({ ts: t0, event: 'SessionStart', conversationId: 'conv-a', modelName: 'Gemini 4 Neon' });
  assert.equal(agg.conversations['conv-a'].status, 'working');

  agg.applyHookEvent({ ts: t0 + 1000, event: 'PreToolUse', decision: 'ask', conversationId: 'conv-a' });
  assert.equal(agg.conversations['conv-a'].status, 'blocked');

  agg.applyTranscriptDelta('conv-a', {
    ts: t0 + 2000,
    modelName: 'Gemini 4 Neon',
    phaseHint: 'Coding',
    tokPerSec: 95,
    usage: { total: 50_000, input: 40_000, output: 10_000, system: 5_000, history: 30_000, tools: 5_000 },
    subagentSpawn: null
  });
  assert.equal(agg.conversations['conv-a'].totalTokens, 50_000);
  assert.equal(forecaster.getSnapshot(t0 + 2000).window5h.usedTokens, 50_000);

  agg.applyHookEvent({ ts: t0 + 12000, event: 'Stop', conversationId: 'conv-a' });
  assert.equal(agg.conversations['conv-a'].status, 'done');
  assert.equal(agg.conversations['conv-a'].elapsedSec, 12);
});

test('createConversationRecord starts with empty modelName and zero fake defaults', () => {
  const rec = createConversationRecord('conv-clean');
  assert.equal(rec.modelName, '');
  assert.equal(rec.phase, '');
  const emptyUsage = aggregateConversationUsage(rec);
  assert.equal(emptyUsage.grandTotal, 0);
  assert.equal(emptyUsage.mainSharePct, 0);
  assert.deepEqual(emptyUsage.modelUsage, []);
});

test('TelemetryAggregator tracks per-model usage and syncs real subagent transcripts', () => {
  const agg = new TelemetryAggregator({});
  const t0 = 1_765_000_000_000;

  agg.applyTranscriptDelta('parent-1', {
    ts: t0,
    modelName: 'model-alpha',
    phaseHint: 'Planning',
    tokPerSec: 60,
    usage: { total: 10_000, input: 8_000, output: 2_000, system: 4_000, history: 4_000, tools: 0 },
    toolNames: ['invoke_subagent'],
    subagentSpawn: {
      conversationId: null,
      name: 'Research Helper',
      role: 'Research Helper',
      model: 'inherit',
      promptPreview: 'Inspect files'
    }
  });

  agg.applyTranscriptDelta('parent-1', {
    ts: t0 + 1000,
    modelName: 'model-beta',
    phaseHint: 'Coding',
    tokPerSec: 120,
    usage: { total: 20_000, input: 15_000, output: 5_000, system: 0, history: 12_000, tools: 3_000 },
    subagentCreated: {
      conversationId: 'child-1',
      transcriptPath: '/tmp/child-1/transcript_full.jsonl'
    }
  });

  // Latest contextUsed reflects latest turn (15k + 5k = 20k) rather than monotonic max
  assert.equal(agg.conversations['parent-1'].contextUsed, 20_000);

  agg.applyHookEvent({ ts: t0 + 1500, event: 'SessionStart', conversationId: 'child-1', modelName: 'model-flash' });
  agg.applyTranscriptDelta('child-1', {
    ts: t0 + 2500,
    modelName: 'model-flash',
    phaseHint: 'Research',
    tokPerSec: 150,
    toolNames: ['read_file'],
    usage: { total: 15_000, input: 14_000, output: 1_000, system: 5_000, history: 9_000, tools: 0 }
  });
  agg.applyHookEvent({ ts: t0 + 4500, event: 'Stop', conversationId: 'child-1' });

  const list = agg.buildSummaryList(t0 + 5000);
  const parentSummary = list.find((c) => c.id === 'parent-1');
  assert.ok(parentSummary);
  assert.equal(parentSummary.subagents.length, 1);
  assert.equal(parentSummary.subagents[0].id, 'child-1');
  assert.equal(parentSummary.subagents[0].tokens, 15_000);
  assert.equal(parentSummary.subagents[0].status, 'done');
  assert.deepEqual(parentSummary.subagents[0].steps, ['read_file']);

  assert.equal(parentSummary.derived.mainAgentTokens, 30_000);
  assert.equal(parentSummary.derived.subTotalTokens, 15_000);
  assert.equal(parentSummary.derived.grandTotal, 45_000);
  assert.equal(parentSummary.derived.modelUsage.length, 3);
  assert.equal(parentSummary.derived.modelUsage[0].model, 'model-beta');
  assert.equal(parentSummary.derived.modelUsage[0].tokens, 20_000);
  assert.equal(parentSummary.derived.modelUsage[1].model, 'model-flash');
  assert.equal(parentSummary.derived.modelUsage[1].tokens, 15_000);
  assert.equal(parentSummary.derived.modelUsage[2].model, 'model-alpha');
  assert.equal(parentSummary.derived.modelUsage[2].tokens, 10_000);

  // Unrelated GENERIC output containing subagentCreated without invoke_subagent must be ignored
  agg.applyTranscriptDelta('unrelated-1', {
    ts: t0 + 6000,
    usage: { total: 0, input: 0, output: 0, system: 0, history: 0, tools: 0 },
    subagentCreated: { conversationId: 'child-1', transcriptPath: '/tmp/child-1/transcript_full.jsonl' }
  });
  assert.equal(agg.conversations['unrelated-1'].subagents.length, 0);
  assert.equal(agg.conversations['child-1'].parentConversationId, 'parent-1');

  // Stage totals include both main and subagent stages and equal grandTotal
  const stageTotal =
    parentSummary.derived.stages.planning +
    parentSummary.derived.stages.research +
    parentSummary.derived.stages.coding +
    parentSummary.derived.stages.verification;
  assert.equal(stageTotal, parentSummary.derived.grandTotal);
  assert.equal(parentSummary.derived.stages.research, 15_000);
  assert.deepEqual(parentSummary.derived.mainModels, [
    { model: 'model-beta', tokens: 20_000 },
    { model: 'model-alpha', tokens: 10_000 }
  ]);
});

test('inferContextWindowMax assigns accurate limits and avoids clamping Gemini >200k turns', () => {
  assert.equal(inferContextWindowMax('gemini-4-neon-medium'), 512_000);
  assert.equal(inferContextWindowMax('gemini-4-hydrogen-xhigh'), 512_000);
  assert.equal(inferContextWindowMax('claude-sonnet-5-5-medium'), 512_000);
  assert.equal(inferContextWindowMax('claude-sonnet-4-5'), 200_000);
  assert.equal(inferContextWindowMax('claude-sonnet-4-5-1m'), 1_000_000);
  assert.equal(inferContextWindowMax('gpt-5.2'), 400_000);

  const agg = new TelemetryAggregator({});
  agg.applyHookEvent({ ts: 1000, event: 'SessionStart', conversationId: 'gem-1', modelName: 'gemini-4-neon-medium' });
  agg.applyTranscriptDelta('gem-1', {
    ts: 2000,
    modelName: 'gemini-4-neon-medium',
    usage: { total: 256_000, input: 251_000, output: 5_000, system: 20_000, history: 231_000, tools: 0 }
  });

  const summary = agg.buildSummaryList(3000)[0];
  assert.equal(summary.contextMax, 512_000);
  assert.equal(summary.contextUsed, 256_000);
  assert.equal(summary.derived.contextPct, 50.0);
});
