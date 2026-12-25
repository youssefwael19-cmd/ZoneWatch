#!/usr/bin/env node
/**
 * Round 28 family 3: gold SMA(200) trend with a trailing exit (v1).
 *
 * Rule set daily-ma-trend-trail-v1 (daily bars, old data only):
 *   1. Regime (the gold rule, daily SMA(200) trend v2): BUY at the next daily
 *      open when close > SMA(200) and SMA(200) > SMA(200) 20 bars ago; SELL
 *      when close < SMA(200) and SMA(200) < SMA(200) 20 bars ago.
 *   2. Initial stop = 2.0 x ATR(14 at signal) from entry, floor 4 x spread.
 *      No profit target.
 *   3. Trailing exit: after each bar closes, the stop trails 2.0 x ATR(14 at
 *      signal) behind the best close since entry (highest close for BUY,
 *      lowest close for SELL). The new stop applies from the next bar.
 *   4. Safety time exit at the close of the 100th daily bar after entry if the
 *      trailing stop never hits. One open trade at a time, no pyramiding.
 *   5. Fills: half spread on entry and exit, adverse slippage 0.25 x spread
 *      on entry and on a stop (gaps fill at the open).
 *
 * Old cached daily bars only; the lab round runner refuses any bar at or after
 * 2026-12-10T00:00:00Z. No live rule or setting moves.
 */
const brokerProfiles = require("../server/brokerprofiles");

const SYMBOLS = ["NASDAQ", "BTCUSD"];
const WARMUP = 210;

const RULE_V1 = Object.freeze({
  id: "daily-ma-trend-trail-v1",
  maPeriod: 200,
  slopeLookback: 20,
  atrPeriod: 14,
  stopAtr: 2.0,
  trailAtr: 2.0,
  minStopSpreads: 4,
  maxHoldBars: 100,
});
// Version 2 (second and last version): one change only from v1 — the
// initial stop and the trailing distance move from 2.0x to 3.0x ATR(14).
const RULE_V2 = Object.freeze({
  ...RULE_V1,
  id: "daily-ma-trend-trail-v2",
  stopAtr: 3.0,
  trailAtr: 3.0,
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
  const sma = smaSeries(closes, rule.maPeriod);
  const n = bars.length;
  const trades = [];
  let nextAllowed = WARMUP;
  const stats = { signalsSeen: 0 };

  for (let i = Math.max(WARMUP, rule.maPeriod); i < n - rule.maxHoldBars - 2; i++) {
    if (i < nextAllowed) continue;
    const a = atr[i];
    const prevSma = sma[i - rule.slopeLookback];
    if (!(a > 0) || !Number.isFinite(sma[i]) || !Number.isFinite(prevSma)) continue;
    const cl = closes[i];
    const side =
      cl > sma[i] && sma[i] > prevSma
        ? "BUY"
        : cl < sma[i] && sma[i] < prevSma
          ? "SELL"
          : null;
    if (!side) continue;
    stats.signalsSeen += 1;

    const entryIdx = i + 1;
    const entry = Number(bars[entryIdx].o);
    if (!(entry > 0)) continue;
    const risk = Math.max(rule.stopAtr * a, rule.minStopSpreads * costModel.spread);
    if (!(risk > 0)) continue;
    const trailDist = rule.trailAtr * a;
    const buy = side === "BUY";
    const spread = costModel.spread;
    const half = spread / 2;
    const slip = Math.min(costModel.slippage, risk * 0.25);
    const entryFill = buy ? entry + half + slip : entry - half - slip;
    let stop = buy ? entry - risk : entry + risk;
    let bestClose = entry;
    const lastIdx = Math.min(n - 1, entryIdx + rule.maxHoldBars - 1);
    let exitIdx = lastIdx;
    let exitFill = null;
    let grossExit = null;
    let outcome = "time";

    for (let j = entryIdx; j <= lastIdx; j++) {
      const b = bars[j];
      if (buy ? Number(b.l) <= stop : Number(b.h) >= stop) {
        const gapped = buy ? Number(b.o) <= stop : Number(b.o) >= stop;
        const base = gapped ? Number(b.o) : stop;
        exitFill = buy ? base - half - slip : base + half + slip;
        grossExit = base;
        exitIdx = j;
        outcome = base > entry ? "trail-win" : "trail-loss";
        break;
      }
      const c = Number(b.c);
      bestClose = buy ? Math.max(bestClose, c) : Math.min(bestClose, c);
      stop = buy ? Math.max(stop, bestClose - trailDist) : Math.min(stop, bestClose + trailDist);
      if (j === lastIdx) {
        exitIdx = j;
        exitFill = buy ? c - half - slip : c + half + slip;
        grossExit = c;
        outcome = "time";
      }
    }
    if (exitFill == null) continue;

    const netR = buy ? (exitFill - entryFill) / risk : (entryFill - exitFill) / risk;
    const grossR = buy ? (grossExit - entry) / risk : (entry - grossExit) / risk;
    const r = Number(netR.toFixed(3));
    const g = Number(grossR.toFixed(3));
    trades.push({
      entryIndex: entryIdx,
      exitIndex: exitIdx,
      at: new Date(bars[entryIdx].t).toISOString(),
      side,
      entry: Number(entry.toFixed(8)),
      stop: Number((buy ? entry - risk : entry + risk).toFixed(8)),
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
  RULE_V2,
  SYMBOLS,
  WARMUP,
  atrSeries,
  smaSeries,
  costModelFor,
  walkMarket,
};
