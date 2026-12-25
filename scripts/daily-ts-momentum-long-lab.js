#!/usr/bin/env node
/**
 * Round 32 NASDAQ long-only idea 1: time-series momentum 250-day, long only.
 *
 * Rule set daily-ts-momentum-long-v1 (daily bars, old data only):
 *   1. Check once a day at the daily close: close above the close 250 days
 *      ago = long regime. No short trades.
 *   2. While flat and in the long regime, BUY at the next daily open.
 *   3. Exit at the close of the daily bar where the close falls back below the
 *      close 250 days ago. The exit pays half spread and slippage like any
 *      other exit.
 *   4. Initial stop = 2.0 x ATR(14 at signal) with 4 x spread floor. Trail the
 *      stop 3.0 x ATR(14 at signal) behind the best close since entry; it
 *      applies from the next bar. No fixed target and no time exit. An open
 *      position at the last bar closes at the last close.
 *   5. One open trade at a time. Gaps fill at the open. Fills: half spread on
 *      entry and exit, adverse slippage 0.25 x spread. No pyramiding.
 *
 * Round 35 version 2 (daily-ts-momentum-long-v2): same 250-day long-only
 * momentum entry, plus a trend guard — a new long needs close above SMA(200)
 * and SMA(200) above its value 20 days ago. Exit stays on the momentum flip.
 * Disaster stop = 2.5 x ATR(14 at signal) below entry with 4 x spread floor.
 * The v1 3.0 x ATR trailing stop stays. Everything else stays v1.
 *
 * Old cached daily bars only; the lab round runner refuses any bar at or after
 * 2026-12-10T00:00:00Z. No live rule or setting moves.
 */
const brokerProfiles = require("../server/brokerprofiles");

const SYMBOLS = ["NASDAQ"];
const WARMUP = 210;

const RULE_V1 = Object.freeze({
  id: "daily-ts-momentum-long-v1",
  lookback: 250,
  atrPeriod: 14,
  stopAtr: 2.0,
  trailAtr: 3.0,
  minStopSpreads: 4,
});
const RULE_V2 = Object.freeze({
  id: "daily-ts-momentum-long-v2",
  lookback: 250,
  atrPeriod: 14,
  stopAtr: 2.5,
  trailAtr: 3.0,
  minStopSpreads: 4,
  trendGuard: Object.freeze({ maPeriod: 200, slopeLookback: 20 }),
});
const RULES = { v1: RULE_V1, v2: RULE_V2 };

function atrSeries(bars, period = 14) {
  const out = new Array(bars.length).fill(null);
  for (let i = 1; i < bars.length; i++) {
    const start = Math.max(1, i - period + 1);
    let sum = 0;
    let n = 0;
    for (let k = start; k <= i; k++) {
      const b = bars[k];
      const prev = bars[k - 1];
      if (!b || !prev) continue;
      const tr = Math.max(
        Number(b.h) - Number(b.l),
        Math.abs(Number(b.h) - Number(prev.c)),
        Math.abs(Number(b.l) - Number(prev.c))
      );
      if (Number.isFinite(tr)) {
        sum += tr;
        n += 1;
      }
    }
    out[i] = n ? sum / n : null;
  }
  return out;
}

function smaSeries(values, period) {
  const out = new Array(values.length).fill(null);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

const LIVE_FALLBACK_COST = { NASDAQ: { spread: 1.5, slippage: 0.375 } };

function costModelFor(symbol, profile) {
  const row = brokerProfiles.spreadFor(profile, symbol);
  if (row && Number(row.units) > 0) {
    const spread = Number(row.units);
    return {
      spread,
      slippage: Number((spread * 0.25).toFixed(8)),
      commissionPerLot: 0,
      valuePerUnit: 1,
      profile,
      estimated: row.estimated === true,
      source: "broker-profile",
    };
  }
  const fallback = LIVE_FALLBACK_COST[symbol];
  if (!fallback) return null;
  return {
    spread: fallback.spread,
    slippage: fallback.slippage,
    commissionPerLot: 0,
    valuePerUnit: 1,
    profile,
    estimated: true,
    source: "live-cost-fallback",
  };
}

function walkMarket({ symbol, bars, atr, costModel, timeframe, rule }) {
  const closes = bars.map((b) => Number(b.c));
  const guard = rule.trendGuard || null;
  const guardSma = guard ? smaSeries(closes, guard.maPeriod) : null;
  const n = bars.length;
  const trades = [];
  const stats = { signalsSeen: 0, guardRemoved: 0 };
  const spread = costModel.spread;
  const half = spread / 2;

  let pos = null;
  let entryPending = null;

  function record(p, exitIdx, base, outcome) {
    const exitFill = base - half - p.exitSlip;
    const netR = (exitFill - p.entryFill) / p.risk;
    const grossR = (base - p.entry) / p.risk;
    const r = Number(netR.toFixed(3));
    const g = Number(grossR.toFixed(3));
    trades.push({
      entryIndex: p.entryIdx,
      exitIndex: exitIdx,
      at: new Date(bars[p.entryIdx].t).toISOString(),
      side: "BUY",
      entry: Number(p.entry.toFixed(8)),
      stop: Number((p.entry - p.risk).toFixed(8)),
      target: null,
      risk: Number(p.risk.toFixed(8)),
      outcome,
      r,
      grossR: g,
      bars: exitIdx - p.entryIdx + 1,
      spreadR: Number((spread / p.risk).toFixed(4)),
      commissionR: 0,
      totalCostR: Number((g - r).toFixed(4)),
      setup: {
        refClose: Number(p.refClose.toFixed(8)),
        atr: Number(p.atr.toFixed(8)),
      },
    });
  }

  for (let b = WARMUP; b < n; b++) {
    // 1. Open: execute a pending long entry.
    if (entryPending && !pos) {
      const base = Number(bars[b].o);
      const slip = Math.min(costModel.slippage, entryPending.risk * 0.25);
      const entryFill = base + half + slip;
      pos = {
        entryIdx: b,
        entry: base,
        entryFill,
        risk: entryPending.risk,
        exitSlip: slip,
        stop: base - entryPending.risk,
        bestClose: base,
        trailDist: entryPending.trailDist,
        atr: entryPending.atr,
        refClose: entryPending.refClose,
      };
    }
    entryPending = null;

    // 2. Intrabar stop check.
    if (pos) {
      const bar = bars[b];
      if (Number(bar.l) <= pos.stop) {
        const gapped = Number(bar.o) <= pos.stop;
        const base = gapped ? Number(bar.o) : pos.stop;
        record(pos, b, base, base > pos.entry ? "trail-win" : "trail-loss");
        pos = null;
      }
    }

    // 3. Close of bar: update the trail; read the daily regime.
    const c = Number(closes[b]);
    let regimeLong = false;
    if (b >= rule.lookback) {
      const ref = Number(closes[b - rule.lookback]);
      regimeLong = c > ref;
    }
    if (pos) {
      pos.bestClose = Math.max(pos.bestClose, c);
      if (pos.trailDist > 0) {
        pos.stop = Math.max(pos.stop, pos.bestClose - pos.trailDist);
      }
      if (!regimeLong) {
        record(pos, b, c, "regime");
        pos = null;
      }
    }
    if (!pos && regimeLong && b + 1 < n && atr[b] > 0) {
      let guardOk = true;
      if (guard) {
        const sma = guardSma[b];
        const prior = guardSma[b - guard.slopeLookback];
        guardOk =
          Number.isFinite(sma) &&
          Number.isFinite(prior) &&
          c > sma &&
          sma > prior;
      }
      if (!guardOk) {
        stats.guardRemoved += 1;
      } else {
        stats.signalsSeen += 1;
        const risk = Math.max(rule.stopAtr * atr[b], rule.minStopSpreads * spread);
        entryPending = {
          risk,
          trailDist:
            Number(rule.trailAtr) > 0
              ? Math.max(rule.trailAtr * atr[b], rule.minStopSpreads * spread)
              : 0,
          atr: atr[b],
          refClose: Number(closes[b - rule.lookback]),
        };
      }
    }
  }

  if (pos) {
    const last = n - 1;
    record(pos, last, Number(bars[last].c), "end");
  }

  return { trades, stats };
}

module.exports = {
  RULES,
  RULE_V1,
  SYMBOLS,
  WARMUP,
  atrSeries,
  costModelFor,
  walkMarket,
};
