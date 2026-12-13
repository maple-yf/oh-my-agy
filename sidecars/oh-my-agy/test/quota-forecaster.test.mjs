import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BUCKET_MS,
  FIVE_HOURS_MS,
  ONE_HOUR_MS,
  QuotaForecaster,
  SEVEN_DAYS_MS,
  forecastWindow,
  formatEta,
  formatResetDuration
} from '../core/quota-forecaster.mjs';

test('formatEta formats boundary durations accurately', () => {
  assert.equal(formatEta(null), '--');
  assert.equal(formatEta(0), '0m');
  assert.equal(formatEta(18 * 60 * 1000), '18m');
  assert.equal(formatEta(102 * 60 * 1000), '1h 42m');
  assert.equal(formatEta(60 * ONE_HOUR_MS), '2.5d');
});

test('formatResetDuration formats 5h and 7d window reset countdowns', () => {
  assert.equal(formatResetDuration(null), '--');
  assert.equal(formatResetDuration(0), '0m');
  assert.equal(formatResetDuration(42 * 60 * 1000), '42m');
  assert.equal(formatResetDuration((1 * 60 + 48) * 60 * 1000), '1h 48m');
  assert.equal(formatResetDuration((6 * 24 + 22) * ONE_HOUR_MS), '6d 22h');
});

test('forecastWindow classifies exhausted, idle, ok, warn, and critical', () => {
  const exhausted = forecastWindow({
    windowMs: FIVE_HOURS_MS,
    capTokens: 1_000_000,
    usedTokens: 1_000_000,
    burnRatePerHour: 200_000
  });
  assert.equal(exhausted.severity, 'exhausted');
  assert.equal(exhausted.etaMs, 0);
  assert.equal(exhausted.etaFormatted, '0m');
  assert.equal(exhausted.willExhaustBeforeReset, true);

  const idle = forecastWindow({
    windowMs: FIVE_HOURS_MS,
    capTokens: 1_000_000,
    usedTokens: 100_000,
    burnRatePerHour: 200
  });
  assert.equal(idle.severity, 'idle');
  assert.equal(idle.etaMs, null);
  assert.equal(idle.etaFormatted, '--');

  const warn = forecastWindow({
    windowMs: FIVE_HOURS_MS,
    capTokens: 1_000_000,
    usedTokens: 400_000,
    burnRatePerHour: 300_000
  });
  assert.equal(warn.severity, 'warn');
  assert.equal(warn.willExhaustBeforeReset, true);
  assert.equal(warn.etaFormatted, '2h 00m');

  const critical = forecastWindow({
    windowMs: FIVE_HOURS_MS,
    capTokens: 1_000_000,
    usedTokens: 900_000,
    burnRatePerHour: 400_000
  });
  assert.equal(critical.severity, 'critical');
  assert.equal(critical.etaFormatted, '15m');

  const ok = forecastWindow({
    windowMs: FIVE_HOURS_MS,
    capTokens: 4_500_000,
    usedTokens: 500_000,
    burnRatePerHour: 200_000
  });
  assert.equal(ok.severity, 'ok');
  assert.equal(ok.willExhaustBeforeReset, false);
});

test('QuotaForecaster aggregates rolling buckets, prunes expired entries, and estimates ETA', () => {
  const forecaster = new QuotaForecaster();
  const now = 1_765_000_000_000;

  // Expired > 7d entry should be pruned
  forecaster.recordUsage(now - SEVEN_DAYS_MS - 10 * BUCKET_MS, 500_000, 'old-model');
  // 2d ago usage affects 7d only
  forecaster.recordUsage(now - 2 * 24 * ONE_HOUR_MS, 2_000_000, 'Gemini 4 Neon');
  // Recent 30m burst affects both 5h and 7d burn rates
  forecaster.recordUsage(now - 30 * 60 * 1000, 600_000, 'Gemini 4 Neon');
  forecaster.recordUsage(now - 5 * 60 * 1000, 600_000, 'Claude Sonnet 4.5');

  const snap = forecaster.getSnapshot(now, { budgetCap5hM: 4.5, budgetCap7dM: 18.0 });
  assert.equal(snap.source, 'local-estimate');
  assert.equal(snap.window5h.usedTokens, 1_200_000);
  assert.equal(snap.window5h.remainingTokens, 3_300_000);
  assert.ok(snap.window5h.burnRatePerHour > 1_000_000);
  assert.equal(snap.window5h.willExhaustBeforeReset, true);
  assert.equal(snap.window7d.usedTokens, 3_200_000);
  assert.ok(snap.window7d.etaMs > 0);
  assert.equal(forecaster.exportBuckets().some((b) => b.ts < now - SEVEN_DAYS_MS - BUCKET_MS), false);
});

test('QuotaForecaster merges external buckets and computes realistic 25M/120M exhaustion ETA', () => {
  const f1 = new QuotaForecaster();
  const f2 = new QuotaForecaster();
  const now = 1_765_000_000_000;

  f1.recordUsage(now - 20 * 60 * 1000, 1_500_000, 'gemini-4-neon-medium');
  f2.recordUsage(now - 40 * 60 * 1000, 2_500_000, 'gemini-4-hydrogen-xhigh');
  f2.recordUsage(now - 2 * 24 * ONE_HOUR_MS, 10_000_000, 'gemini-4-hydrogen-xhigh');

  const merged = new QuotaForecaster(f1.exportBuckets());
  merged.mergeBuckets(f2.exportBuckets());
  const snap = merged.getSnapshot(now, { budgetCap5hM: 25, budgetCap7dM: 120 });

  assert.equal(snap.window5h.usedTokens, 4_000_000);
  assert.equal(snap.window5h.remainingTokens, 21_000_000);
  assert.equal(snap.window5h.severity, 'warn');
  assert.match(snap.window5h.etaFormatted, /^\d+h \d{2}m$/);
  assert.match(snap.window5h.resetFormatted, /^4h \d{2}m$/);

  assert.equal(snap.window7d.usedTokens, 14_000_000);
  assert.equal(snap.window7d.remainingTokens, 106_000_000);
  assert.match(snap.window7d.etaFormatted, /^\d+\.\dd$/);
  assert.equal(snap.window7d.resetInMs, null);
  assert.equal(snap.window7d.resetFormatted, '--');
});
