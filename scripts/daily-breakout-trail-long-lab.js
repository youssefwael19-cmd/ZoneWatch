#!/usr/bin/env node
/**
 * Round 32 NASDAQ long-only idea 3: 20-day closing breakout with a trailing
 * exit (BTC v1 shape), long only.
 *
 * Rule set daily-breakout-trail-long-v1 (daily bars, old data only):
 *   1. Signal on the daily close: BUY when close is above the highest high of
 *      the prior 20 daily bars (bars i-20..i-1) and above SMA(200). No short
 *      trades.
 *   2. Entry at the open of the next daily bar (no same-bar fill).
 *   3. Initial stop and trail distance = 2.0 x ATR(14 at signal) from entry
 *      with 4 x spread floor. No profit target.
 *   4. After each bar close the stop trails 2.0 x ATR(14 at signal) behind the
 *      best close since entry (highest close for BUY) and applies from the
 *      next bar. Gaps fill at the open.
 *   5. Safety time exit at the close of the 100th daily bar after entry.
 *      One open trade at a time. Fills: half spread on entry and exit,
 *      adverse slippage 0.25 x spread. No pyramiding.
 *
 * Old cached daily bars only; the lab round runner refuses any bar at or after
 * 2026-12-10T00:00:00Z. No live rule or setting moves.
 */
const brokerProfiles = require("../server/brokerprofiles");

const SYMBOLS = ["NASDAQ"];
const WARMUP = 210;

const RULE_V1 = Object.freeze({
  id: "daily-breakout-trail-long-v1",
  lookback: 20,
  maPeriod: 200,
  atrPeriod: 14,
  stopAtr: 2.0,
  trailAtr: 2.0,
  minStopSpreads: 4,
  maxHoldBars: 100,
});
const RULES = { v1: RULE_V1 };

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
  const sma = smaSeries(closes, rule.maPeriod);
  const n = bars.length;
  const trades = [];
  let nextAllowed = WARMUP;
  const stats = { signalsSeen: 0 };

  for (let i = Math.max(WARMUP, rule.lookback + 1); i < n - rule.maxHoldBars - 2; i++) {
    if (i < nextAllowed) continue;
    const a = atr[i];
    if (!(a > 0) || !Number.isFinite(sma[i])) continue;
    let hi = -Infinity;
    for (let k = i - rule.lookback; k <= i - 1; k++) {
      hi = Math.max(hi, Number(bars[k].h));
    }
    const cl = closes[i];
    if (!(cl > hi && cl > sma[i])) continue;
    const side = "BUY";
    stats.signalsSeen += 1;

    const entryIdx = i + 1;
    const entry = Number(bars[entryIdx].o);
    if (!(entry > 0)) continue;
    const risk = Math.max(rule.stopAtr * a, rule.minStopSpreads * costModel.spread);
    if (!(risk > 0)) continue;
    const trailDist = rule.trailAtr * a;
    const spread = costModel.spread;
    const half = spread / 2;
    const slip = Math.min(costModel.slippage, risk * 0.25);
    const entryFill = entry + half + slip;
    let stop = entry - risk;
    let bestClose = entry;
    const lastIdx = Math.min(n - 1, entryIdx + rule.maxHoldBars - 1);
    let exitIdx = lastIdx;
    let exitFill = null;
    let grossExit = null;
    let outcome = "time";

    for (let j = entryIdx; j <= lastIdx; j++) {
      const b = bars[j];
      if (Number(b.l) <= stop) {
        const gapped = Number(b.o) <= stop;
        const base = gapped ? Number(b.o) : stop;
        exitFill = base - half - slip;
        grossExit = base;
        exitIdx = j;
        outcome = base > entry ? "trail-win" : "trail-loss";
        break;
      }
      const c = Number(b.c);
      bestClose = Math.max(bestClose, c);
      stop = Math.max(stop, bestClose - trailDist);
      if (j === lastIdx) {
        exitIdx = j;
        exitFill = c - half - slip;
        grossExit = c;
        outcome = "time";
      }
    }
    if (exitFill == null) continue;

    const netR = (exitFill - entryFill) / risk;
    const grossR = (grossExit - entry) / risk;
    const r = Number(netR.toFixed(3));
    const g = Number(grossR.toFixed(3));
    trades.push({
      entryIndex: entryIdx,
      exitIndex: exitIdx,
      at: new Date(bars[entryIdx].t).toISOString(),
      side,
      entry: Number(entry.toFixed(8)),
      stop: Number((entry - risk).toFixed(8)),
      target: null,
      risk: Number(risk.toFixed(8)),
      outcome,
      r,
      grossR: g,
      bars: exitIdx - entryIdx + 1,
      spreadR: Number((spread / risk).toFixed(4)),
      commissionR: 0,
      totalCostR: Number((g - r).toFixed(4)),
      setup: {
        high20: Number(hi.toFixed(8)),
        sma200: Number(sma[i].toFixed(8)),
        atr: Number(a.toFixed(8)),
      },
    });
    nextAllowed = Math.max(exitIdx + 1, entryIdx + 1);
  }

  return { trades, stats };
}

module.exports = {
  RULES,
  RULE_V1,
  SYMBOLS,
  WARMUP,
  atrSeries,
  smaSeries,
  costModelFor,
  walkMarket,
};
