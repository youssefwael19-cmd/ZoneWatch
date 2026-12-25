#!/usr/bin/env node
/**
 * Round 29 family 1: Turtle-style channel trend (v1, fixed before running).
 *
 * Rule set daily-turtle-channel-v1 (daily bars, old data only):
 *   1. Signal on the daily close: BUY when close is above the highest high
 *      of the prior 55 daily bars (bars i-55..i-1) and above SMA(200); SELL
 *      when close is below the lowest low of the prior 55 daily bars and
 *      below SMA(200).
 *   2. Entry at the open of the next daily bar (no same-bar fill).
 *   3. Stop = 2.0 x ATR(14 at signal) from entry with 4 x spread floor.
 *      No fixed target.
 *   4. Channel exit: at each daily close, if the close is below the lowest
 *      low of the prior 20 daily bars (long), or above the highest high of
 *      the prior 20 daily bars (short), exit at the next daily open.
 *   5. Safety time exit at the close of the 60th daily bar after entry.
 *      One open trade at a time. Gaps fill at the open. Fills: half spread on
 *      entry and exit, adverse slippage 0.25 x spread. No pyramiding.
 *
 * Old cached daily bars only; the lab round runner refuses any bar at or after
 * 2026-12-10T00:00:00Z. No live rule or setting moves.
 */
const brokerProfiles = require("../server/brokerprofiles");

const SYMBOLS = ["NASDAQ", "BTCUSD"];
const WARMUP = 210;

const RULE_V1 = Object.freeze({
  id: "daily-turtle-channel-v1",
  entryLookback: 55,
  exitLookback: 20,
  maPeriod: 200,
  atrPeriod: 14,
  stopAtr: 2.0,
  minStopSpreads: 4,
  maxHoldBars: 60,
});
// Version 2 (second and last version): one change only from v1 — the entry
// channel lookback moves from 55 to 20 daily bars. Everything else stays v1.
const RULE_V2 = Object.freeze({
  ...RULE_V1,
  id: "daily-turtle-channel-v2",
  entryLookback: 20,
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

  for (let i = Math.max(WARMUP, rule.entryLookback + 1); i < n - 4; i++) {
    if (i < nextAllowed) continue;
    const a = atr[i];
    if (!(a > 0) || !Number.isFinite(sma[i])) continue;
    let hi = -Infinity;
    let lo = Infinity;
    for (let k = i - rule.entryLookback; k <= i - 1; k++) {
      hi = Math.max(hi, Number(bars[k].h));
      lo = Math.min(lo, Number(bars[k].l));
    }
    const cl = closes[i];
    const side =
      cl > hi && cl > sma[i] ? "BUY" : cl < lo && cl < sma[i] ? "SELL" : null;
    if (!side) continue;
    stats.signalsSeen += 1;

    const entryIdx = i + 1;
    const entry = Number(bars[entryIdx].o);
    if (!(entry > 0)) continue;
    const risk = Math.max(rule.stopAtr * a, rule.minStopSpreads * costModel.spread);
    if (!(risk > 0)) continue;
    const buy = side === "BUY";
    const spread = costModel.spread;
    const half = spread / 2;
    const slip = Math.min(costModel.slippage, risk * 0.25);
    const entryFill = buy ? entry + half + slip : entry - half - slip;
    const stop = buy ? entry - risk : entry + risk;
    const lastIdx = Math.min(n - 1, entryIdx + rule.maxHoldBars - 1);
    let exitIdx = lastIdx;
    let exitFill = null;
    let grossExit = null;
    let outcome = "time";

    for (let j = entryIdx; j <= lastIdx; j++) {
      const b = bars[j];
      // 1. Initial stop hit inside the bar (or gap through it at the open).
      if (buy ? Number(b.l) <= stop : Number(b.h) >= stop) {
        const gapped = buy ? Number(b.o) <= stop : Number(b.o) >= stop;
        const base = gapped ? Number(b.o) : stop;
        exitFill = buy ? base - half - slip : base + half + slip;
        grossExit = base;
        exitIdx = j;
        outcome = "stop";
        break;
      }
      // 2. Time exit at the close of the last allowed bar.
      if (j === lastIdx) {
        const c = Number(b.c);
        exitFill = buy ? c - half - slip : c + half + slip;
        grossExit = c;
        exitIdx = j;
        outcome = "time";
        break;
      }
      // 3. Channel exit on this close; fill at the next daily open.
      let chLo = Infinity;
      let chHi = -Infinity;
      for (let k = j - rule.exitLookback; k <= j - 1; k++) {
        if (k < 0) continue;
        chLo = Math.min(chLo, Number(bars[k].l));
        chHi = Math.max(chHi, Number(bars[k].h));
      }
      const c = Number(b.c);
      const channelExit = buy ? c < chLo : c > chHi;
      if (channelExit) {
        const nb = bars[j + 1];
        const base = Number(nb.o);
        exitFill = buy ? base - half - slip : base + half + slip;
        grossExit = base;
        exitIdx = j + 1;
        outcome = "channel";
        break;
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
      stop: Number(stop.toFixed(8)),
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
        high55: Number(hi.toFixed(8)),
        low55: Number(lo.toFixed(8)),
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
