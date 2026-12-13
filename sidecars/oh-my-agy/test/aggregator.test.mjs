import test from 'node:test';
import assert from 'node:assert/strict';
import { TelemetryAggregator, aggregateConversationUsage } from '../core/telemetry-aggregator.mjs';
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
