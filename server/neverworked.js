/**
 * Why the quick stop-outs never worked.
 *
 * A replay can tell you whether a different stop or entry would have paid, but
 * it cannot tell you which rule is actually broken. This module measures the
 * population instead: how far the stop sat in ATR units, where the entry sat
 * relative to its own zone, how much of the level's own height the stop used,
 * how the trade drifted in its first five minutes, when the stop fired, and
 * whether price came back to the level afterwards.
 *
 * Each of those is a different diagnosis with a different fix:
 *
 *   stop < 1 ATR        the stop is inside ordinary noise — width or placement
 *   pay-up > 0.25R      the entry was chased — entry geometry
 *   stop < 0.5 zone     the stop sat inside the level's own band — placement
 *   retested after stop the level held — the stop was the problem, not the idea
 *
 * Every cut is a bucket with its sample size and a binomial standard error, and
 * nothing is reported as a conclusion. Buckets under `MIN_CELL` are shown but
 * marked thin, because a 3-trade bucket is an anecdote with a percentage sign.
 *
 * Read-only. No rule reads this.
 */

const replay = require("./replay");

const MIN_CELL = 8;
const NEVER_WORKED_MFE = replay.NEVER_WORKED_MFE;

const STOP_ATR_BUCKETS = [
  { label: "<1.0 ATR", test: (v) => v < 1 },
  { label: "1.0-1.5 ATR", test: (v) => v >= 1 && v < 1.5 },
  { label: "1.5-2.0 ATR", test: (v) => v >= 1.5 && v < 2 },
  { label: "2.0-3.0 ATR", test: (v) => v >= 2 && v < 3 },
  { label: "3.0+ ATR", test: (v) => v >= 3 },
];

const ZONE_HEIGHT_BUCKETS = [
  { label: "stop < 0.5x zone", test: (v) => v < 0.5 },
  { label: "0.5-1.0x zone", test: (v) => v >= 0.5 && v < 1 },
  { label: "1.0-2.0x zone", test: (v) => v >= 1 && v < 2 },
  { label: "2.0x+ zone", test: (v) => v >= 2 },
];

// How much of the original risk was paid up between the near zone edge and the
// fill. Negative means the fill was inside the zone (no pay-up at all).
const PAYUP_BUCKETS = [
  { label: "inside the zone", test: (v) => v < 0 },
  { label: "0-0.1R", test: (v) => v >= 0 && v < 0.1 },
  { label: "0.1-0.25R", test: (v) => v >= 0.1 && v < 0.25 },
  { label: "0.25R+ paid up", test: (v) => v >= 0.25 },
];

const DRIFT_BUCKETS = [
  { label: "chased (<=-0.1R at 5m)", test: (v) => v <= -0.1 },
  { label: "flat", test: (v) => v > -0.1 && v < 0.1 },
  { label: "with the trade (>=0.1R)", test: (v) => v >= 0.1 },
];

const HAZARD_BUCKETS = [
  { label: "0-2 min", test: (v) => v < 2 },
  { label: "2-5 min", test: (v) => v >= 2 && v < 5 },
  { label: "5-10 min", test: (v) => v >= 5 && v < 10 },
  { label: "10-20 min", test: (v) => v >= 10 && v < 20 },
  { label: "20-30 min", test: (v) => v >= 20 && v < 30 },
  { label: "30-60 min", test: (v) => v >= 30 && v < 60 },
  { label: "60 min+", test: (v) => v >= 60 },
];

function median(list) {
  const nums = (list || []).map(Number).filter((n) => Number.isFinite(n)).sort((a, b) => a - b);
  if (!nums.length) return null;
  const mid = Math.floor(nums.length / 2);
  return nums.length % 2 ? nums[mid] : Number(((nums[mid - 1] + nums[mid]) / 2).toFixed(3));
}

/** Average true range over the bars before `at`, in price units. */
function atrBefore(bars, at, period = 14) {
  if (!Array.isArray(bars) || !bars.length || at == null) return null;
  const before = [];
  for (const bar of bars) {
    const t = Number(bar.t) < 1e12 ? Number(bar.t) * 1000 : Number(bar.t);
    if (!Number.isFinite(t) || t > at) continue;
    before.push({ t, h: Number(bar.h), l: Number(bar.l), c: Number(bar.c) });
  }
  if (before.length < period + 1) return null;
  const slice = before.slice(-(period + 1));
  let sum = 0;
  let n = 0;
  for (let i = 1; i < slice.length; i++) {
    const prev = slice[i - 1];
    const bar = slice[i];
    if (![prev.c, bar.h, bar.l].every(Number.isFinite)) continue;
    const tr = Math.max(bar.h - bar.l, Math.abs(bar.h - prev.c), Math.abs(bar.l - prev.c));
    sum += tr;
    n++;
  }
  return n ? sum / n : null;
}

/** Everything one row can say about its own entry and stop geometry. */
function metricsOf(row, bars) {
  const entry = Number(row.entry ?? row.price);
  const stop = Number(row.stop);
  const risk = Math.abs(entry - stop);
  if (!(risk > 0) || !Number.isFinite(entry)) return null;
  const dir = row.side === "BUY" ? 1 : -1;
  const zone = row.zone || null;
  const low = zone ? Number(zone.low) : NaN;
  const high = zone ? Number(zone.high) : NaN;
  const hasZone = Number.isFinite(low) && Number.isFinite(high) && high > low;
  const edge = hasZone ? (dir > 0 ? high : low) : null;
  const openedAt = new Date(row.openedAt || row.at || 0).getTime();
  const atr = Number.isFinite(openedAt) ? atrBefore(bars, openedAt) : null;
  return {
    risk,
    zoneHeight: hasZone ? high - low : null,
    stopVsZone: hasZone ? risk / (high - low) : null,
    payUpR: hasZone ? (dir * (entry - edge)) / risk : null,
    stopAtr: atr > 0 ? risk / atr : null,
    drift5mR: Number.isFinite(Number(row.drift5mR)) ? Number(row.drift5mR) : null,
    mfeR: Number.isFinite(Number(row.mfeR)) ? Number(row.mfeR) : null,
    heldMinutes: Number.isFinite(Number(row.heldMinutes)) ? Number(row.heldMinutes) : null,
    neverWorked: Number.isFinite(Number(row.mfeR)) ? Number(row.mfeR) < NEVER_WORKED_MFE : null,
  };
}

/** Summarise one bucket: count, never-worked share, and a binomial SE on it. */
function summarise(rows) {
  const n = rows.length;
  const never = rows.filter((r) => r.neverWorked).length;
  const share = n ? (never / n) * 100 : null;
  const se = n ? Math.sqrt((share / 100) * (1 - share / 100) / n) * 100 : null;
  const r = rows.map((x) => Number(x.rMultiple)).filter((v) => Number.isFinite(v));
  return {
    n,
    neverWorked: never,
    share: share == null ? null : Number(share.toFixed(1)),
    sePp: se == null ? null : Number(se.toFixed(1)),
    thin: n < MIN_CELL,
    avgR: r.length ? Number((r.reduce((s, v) => s + v, 0) / r.length).toFixed(2)) : null,
  };
}

function buckets(entries, defs, valueOf) {
  return defs.map((def) => {
    const rows = entries.filter((e) => Number.isFinite(valueOf(e)) && def.test(valueOf(e)));
    const values = rows.map(valueOf).filter((v) => Number.isFinite(v));
    return {
      label: def.label,
      ...summarise(rows),
      median: median(values),
    };
  });
}

/**
 * @param {object} args
 * @param {Array} args.rows      selected closed tracker rows
 * @param {Function} args.barsFor (symbol) => bars
 * @param {number} [args.retestWindowMinutes]
 */
function census({ rows = [], barsFor = null, retestWindowMinutes = 60 } = {}) {
  const list = Array.isArray(rows) ? rows : [];
  const barsOk = typeof barsFor === "function";
  const withBarsFor = (symbol) => (barsOk ? barsFor(symbol) : null);

  const enriched = [];
  for (const row of list) {
    const bars = withBarsFor(row.symbol);
    const m = metricsOf(row, bars);
    if (!m) continue;
    enriched.push({ row, bars, m });
  }

  const measured = enriched.filter((e) => e.m.neverWorked != null);
  const never = enriched.filter((e) => e.m.neverWorked === true);

  // Did price come back to the level after the stop? Only rows that lost and
  // carry a zone can answer, and a row whose path never resolved cannot.
  const stopped = enriched.filter(
    (e) => e.row.outcome === "loss" && e.bars && e.row.zone && Number.isFinite(Number(e.row.zone.low))
  );
  let retested = 0;
  const retestMinutes = [];
  for (const e of stopped) {
    const r = replay.retest(e.row, e.bars, { windowMinutes: retestWindowMinutes });
    if (r && r.retested) {
      retested++;
      if (Number.isFinite(r.minutes)) retestMinutes.push(r.minutes);
    }
  }

  const byMarket = new Map();
  for (const e of enriched) {
    const key = String(e.row.symbol || "?");
    if (!byMarket.has(key)) byMarket.set(key, []);
    byMarket.get(key).push(e);
  }
  const markets = [...byMarket.entries()]
    .map(([symbol, entries]) => ({ symbol, ...summarise(entries.map((e) => ({ ...e.m, rMultiple: e.row.rMultiple }))) }))
    .sort((a, b) => b.n - a.n);

  // Coverage: whether the bars a verdict was measured on actually start before
  // the oldest trade. A gap here is not a zero, it is a missing measurement.
  const coverage = [];
  if (barsOk) {
    for (const [symbol, entries] of byMarket.entries()) {
      const bars = withBarsFor(symbol);
      const opened = entries
        .map((e) => new Date(e.row.openedAt || e.row.at || 0).getTime())
        .filter(Number.isFinite);
      const first = Array.isArray(bars) && bars.length ? Number(bars[0].t) : null;
      const oldest = opened.length ? Math.min(...opened) : null;
      coverage.push({
        symbol,
        rows: entries.length,
        bars: Array.isArray(bars) ? bars.length : 0,
        firstBar: first == null ? null : new Date(first).toISOString(),
        oldestTrade: oldest == null ? null : new Date(oldest).toISOString(),
        coversOldest: first != null && oldest != null ? first <= oldest + 60000 : false,
      });
    }
  }

  const withR = enriched.map((e) => ({ ...e.m, rMultiple: e.row.rMultiple }));

  return {
    neverWorkedCut: NEVER_WORKED_MFE,
    retestWindowMinutes,
    n: enriched.length,
    measured: measured.length,
    neverWorked: never.length,
    share: measured.length ? Number(((never.length / measured.length) * 100).toFixed(1)) : null,
    medians: {
      stopAtr: median(enriched.map((e) => e.m.stopAtr)),
      stopVsZone: median(enriched.map((e) => e.m.stopVsZone)),
      payUpR: median(enriched.map((e) => e.m.payUpR)),
      heldMinutes: median(enriched.map((e) => e.m.heldMinutes)),
    },
    byStopAtr: buckets(withR, STOP_ATR_BUCKETS, (e) => e.stopAtr),
    byZoneHeight: buckets(withR, ZONE_HEIGHT_BUCKETS, (e) => e.stopVsZone),
    byPayUp: buckets(withR, PAYUP_BUCKETS, (e) => e.payUpR),
    byDrift5m: buckets(withR, DRIFT_BUCKETS, (e) => e.drift5mR),
    hazard: buckets(
      withR.filter((e) => Number.isFinite(Number(e.rMultiple)) && Number(e.rMultiple) < 0),
      HAZARD_BUCKETS,
      (e) => (Number.isFinite(Number(e.heldMinutes)) ? Number(e.heldMinutes) : null)
    ).map((b) => ({ ...b, label: `${b.label}`, lossesOnly: true })),
    markets,
    afterStop: {
      n: stopped.length,
      retested,
      share: stopped.length ? Number(((retested / stopped.length) * 100).toFixed(1)) : null,
      sePp:
        stopped.length && retested >= 0
          ? Number(
              (
                Math.sqrt((retested / stopped.length) * (1 - retested / stopped.length) / stopped.length) * 100
              ).toFixed(1)
            )
          : null,
      medianMinutes: median(retestMinutes),
      windowMinutes: retestWindowMinutes,
    },
    coverage,
    thin: MIN_CELL,
    note:
      "Buckets, not conclusions. Each cut is a different diagnosis: stop-in-noise (ATR units), chased entry (pay-up), structural placement (zone height), timing (drift), and whether the level held after the stop. A bucket under " +
      MIN_CELL +
      " is marked thin.",
  };
}

module.exports = { census, metricsOf, atrBefore, summarise, MIN_CELL, NEVER_WORKED_MFE };
