export const BUCKET_MS = 5 * 60 * 1000;
export const ONE_HOUR_MS = 3600 * 1000;
export const FIVE_HOURS_MS = 5 * ONE_HOUR_MS;
export const ONE_DAY_MS = 24 * ONE_HOUR_MS;
export const SEVEN_DAYS_MS = 7 * ONE_DAY_MS;
export const MIN_ACTIVE_RATE_PER_HOUR = 1000;

/**
 * Format exhaustion ETA milliseconds into concise human-readable duration.
 */
export function formatEta(etaMs) {
  if (etaMs === null || etaMs === undefined || !Number.isFinite(etaMs)) return '--';
  if (etaMs <= 0) return '0m';
  if (etaMs < ONE_HOUR_MS) {
    return `${Math.max(1, Math.ceil(etaMs / 60000))}m`;
  }
  if (etaMs < 48 * ONE_HOUR_MS) {
    const totalMinutes = Math.round(etaMs / 60000);
    const hours = Math.floor(totalMinutes / 60);
    const mins = totalMinutes % 60;
    return `${hours}h ${String(mins).padStart(2, '0')}m`;
  }
  return `${(etaMs / ONE_DAY_MS).toFixed(1)}d`;
}

/**
 * Format rolling window reset countdown milliseconds into compact duration (e.g. 1h 48m, 6d 22h).
 */
export function formatResetDuration(ms) {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return '--';
  if (ms <= 0) return '0m';
  if (ms < ONE_HOUR_MS) {
    return `${Math.max(1, Math.ceil(ms / 60000))}m`;
  }
  if (ms < ONE_DAY_MS) {
    const totalMinutes = Math.round(ms / 60000);
    const hours = Math.floor(totalMinutes / 60);
    const mins = totalMinutes % 60;
    return `${hours}h ${String(mins).padStart(2, '0')}m`;
  }
  const totalHours = Math.floor(ms / ONE_HOUR_MS);
  const days = Math.floor(totalHours / 24);
  const hours = totalHours % 24;
  return `${days}d ${hours}h`;
}

/**
 * Compute exhaustion forecast metrics for a single rolling quota window.
 */
export function forecastWindow({
  windowMs,
  capTokens,
  usedTokens,
  burnRatePerHour,
  minActiveRate = MIN_ACTIVE_RATE_PER_HOUR
}) {
  const safeCap = Math.max(0, Number(capTokens) || 0);
  const safeUsed = Math.max(0, Number(usedTokens) || 0);
  const remainingTokens = Math.max(0, safeCap - safeUsed);
  const usedPct = safeCap > 0 ? Math.min(100, (safeUsed / safeCap) * 100) : 0;
  const safeRate = Math.max(0, Number(burnRatePerHour) || 0);

  if (safeCap > 0 && remainingTokens <= 0) {
    return {
      capTokens: safeCap,
      usedTokens: safeUsed,
      remainingTokens: 0,
      usedPct: 100,
      burnRatePerHour: Math.round(safeRate),
      etaMs: 0,
      etaFormatted: '0m',
      willExhaustBeforeReset: true,
      severity: 'exhausted'
    };
  }

  if (safeRate < minActiveRate || safeCap <= 0) {
    return {
      capTokens: safeCap,
      usedTokens: safeUsed,
      remainingTokens,
      usedPct: Number(usedPct.toFixed(1)),
      burnRatePerHour: Math.round(safeRate),
      etaMs: null,
      etaFormatted: '--',
      willExhaustBeforeReset: false,
      severity: usedPct >= 90 ? 'critical' : usedPct >= 75 ? 'warn' : 'idle'
    };
  }

  const etaMs = Math.round((remainingTokens / safeRate) * ONE_HOUR_MS);
  const willExhaustBeforeReset = etaMs <= windowMs;
  let severity = 'ok';
  if (etaMs <= 45 * 60 * 1000 || usedPct >= 90) severity = 'critical';
  else if (willExhaustBeforeReset || usedPct >= 75) severity = 'warn';

  return {
    capTokens: safeCap,
    usedTokens: safeUsed,
    remainingTokens,
    usedPct: Number(usedPct.toFixed(1)),
    burnRatePerHour: Math.round(safeRate),
    etaMs,
    etaFormatted: formatEta(etaMs),
    willExhaustBeforeReset,
    severity
  };
}

/**
 * Pure local rolling-bucket quota forecaster (zero undisclosed cloud RPCs).
 */
export class QuotaForecaster {
  constructor(initialBuckets = []) {
    this.buckets = new Map();
    for (const b of initialBuckets) {
      if (b && Number.isFinite(b.ts) && Number.isFinite(b.tokens) && b.tokens > 0) {
        this.buckets.set(b.ts, {
          ts: b.ts,
          tokens: b.tokens,
          byModel: b.byModel && typeof b.byModel === 'object' ? { ...b.byModel } : {}
        });
      }
    }
  }

  recordUsage(tsMs, tokens, model = 'unknown') {
    const safeTokens = Number(tokens);
    if (!Number.isFinite(tsMs) || !Number.isFinite(safeTokens) || safeTokens <= 0) return;
    const bucketTs = Math.floor(tsMs / BUCKET_MS) * BUCKET_MS;
    const cur = this.buckets.get(bucketTs) || { ts: bucketTs, tokens: 0, byModel: {} };
    cur.tokens += safeTokens;
    cur.byModel[model] = (cur.byModel[model] || 0) + safeTokens;
    this.buckets.set(bucketTs, cur);
    this.prune(tsMs);
  }

  prune(nowMs) {
    const cutoff = nowMs - SEVEN_DAYS_MS - BUCKET_MS;
    for (const ts of this.buckets.keys()) {
      if (ts < cutoff) this.buckets.delete(ts);
    }
  }

  exportBuckets() {
    return Array.from(this.buckets.values()).sort((a, b) => a.ts - b.ts);
  }

  mergeBuckets(buckets = []) {
    for (const b of buckets) {
      if (!b || !Number.isFinite(b.ts) || !Number.isFinite(b.tokens) || b.tokens <= 0) continue;
      const cur = this.buckets.get(b.ts) || { ts: b.ts, tokens: 0, byModel: {} };
      cur.tokens += b.tokens;
      if (b.byModel && typeof b.byModel === 'object') {
        for (const [m, t] of Object.entries(b.byModel)) {
          cur.byModel[m] = (cur.byModel[m] || 0) + (Number(t) || 0);
        }
      }
      this.buckets.set(b.ts, cur);
    }
  }

  sumSince(cutoffMs, nowMs) {
    let total = 0;
    let earliest = Infinity;
    for (const b of this.buckets.values()) {
      if (b.ts >= cutoffMs && b.ts <= nowMs) {
        total += b.tokens;
        if (b.ts < earliest) earliest = b.ts;
      }
    }
    return { total, earliest };
  }

  getSnapshot(nowMs, caps = {}) {
    this.prune(nowMs);
    const cap5h = Math.max(0.1, Number(caps.budgetCap5hM) || 25.0) * 1_000_000;
    const cap7d = Math.max(0.1, Number(caps.budgetCap7dM) || 120.0) * 1_000_000;

    const w5h = this.sumSince(nowMs - FIVE_HOURS_MS, nowMs);
    const recent1h = this.sumSince(nowMs - ONE_HOUR_MS, nowMs);
    const span1hHours = recent1h.earliest < Infinity
      ? Math.min(1, Math.max(0.25, (nowMs - recent1h.earliest + BUCKET_MS) / ONE_HOUR_MS))
      : 1;
    const rate5hPerHour = recent1h.total / span1hHours;

    const w24h = this.sumSince(nowMs - ONE_DAY_MS, nowMs);
    const w7d = this.sumSince(nowMs - SEVEN_DAYS_MS, nowMs);
    const span24hHours = w24h.earliest < Infinity
      ? Math.min(24, Math.max(6, (nowMs - w24h.earliest + BUCKET_MS) / ONE_HOUR_MS))
      : 24;
    const rate24h = w24h.total / span24hHours;
    const rate7d = w7d.total / (7 * 24);
    const rate7dPerHour = 0.65 * rate24h + 0.35 * rate7d;

    const resetInMs5h = w5h.earliest < Infinity ? Math.max(0, w5h.earliest + FIVE_HOURS_MS - nowMs) : null;
    const resetInMs7d = w7d.earliest < Infinity ? Math.max(0, w7d.earliest + SEVEN_DAYS_MS - nowMs) : null;

    return {
      source: 'local-estimate',
      updatedAt: nowMs,
      window5h: {
        ...forecastWindow({
          windowMs: FIVE_HOURS_MS,
          capTokens: cap5h,
          usedTokens: w5h.total,
          burnRatePerHour: rate5hPerHour
        }),
        resetInMs: resetInMs5h,
        resetFormatted: formatResetDuration(resetInMs5h)
      },
      window7d: {
        ...forecastWindow({
          windowMs: SEVEN_DAYS_MS,
          capTokens: cap7d,
          usedTokens: w7d.total,
          burnRatePerHour: rate7dPerHour,
          minActiveRate: 200
        }),
        resetInMs: resetInMs7d,
        resetFormatted: formatResetDuration(resetInMs7d)
      }
    };
  }
}
