#!/usr/bin/env node
/**
 * Round 25 family 3: mean reversion in a quiet tape (v1, fixed before running).
 *
 * Rule set mean-reversion-v1:
 *   1. Quiet tape: 15m ATR(14) below its own 50-bar average
 *      (ATR[i] < mean of ATR[i-49..i]).
 *   2. Bollinger Bands (20, 2) on 15m closes: middle = 20-bar SMA,
 *      bands = middle +/- 2 x population standard deviation of the 20 closes.
 *   3. Entry: BUY at the close when close < lower band; SELL at the close
 *      when close > upper band. Only while the tape is quiet.
 *   4. Exit: at the middle band (intrabar touch, fixed at the entry bar's
 *      middle) or at the close of the 12th bar after entry, whichever is first.
 *      There is no stop in this rule.
 *   5. R unit: 1.0 x ATR(14) at entry, used only to measure net R per trade.
 *   One open trade at a time. Costs: half spread on entry and exit, adverse
 *   slippage on entry (capped at 0.25 R) and on a time exit.
 *
 * Old data only; the lab round runner cuts every bar at or after
 * 2026-12-10T00:00:00Z before any test sees it. No live rule or setting moves.
 */
const brokerProfiles = require("../server/brokerprofiles");

const SYMBOLS = ["XAUUSD", "NASDAQ", "BTCUSD"];
const WARMUP = 50;

const RULE_V1 = Object.freeze({
  id: "mean-reversion-v1",
  atrPeriod: 14,
  atrAvgBars: 50,
  bbPeriod: 20,
  bbSd: 2,
  maxHoldBars: 12,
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
  const n = bars.length;
  const sma = new Array(n).fill(null);
  const upper = new Array(n).fill(null);
  const lower = new Array(n).fill(null);
  for (let i = 0; i < n; i++) {
    const start = i - rule.bbPeriod + 1;
    if (start < 0) continue;
    let sum = 0;
    for (let k = start; k <= i; k++) sum += closes[k];
    const mean = sum / rule.bbPeriod;
    let sq = 0;
    for (let k = start; k <= i; k++) sq += (closes[k] - mean) ** 2;
    const sd = Math.sqrt(sq / rule.bbPeriod);
    sma[i] = mean;
    upper[i] = mean + rule.bbSd * sd;
    lower[i] = mean - rule.bbSd * sd;
  }
  const avgAtr = new Array(n).fill(null);
  for (let i = 0; i < n; i++) {
    const start = i - rule.atrAvgBars + 1;
    if (start < 0) continue;
    let sum = 0;
    let count = 0;
    for (let k = start; k <= i; k++) {
      if (Number.isFinite(atr[k])) {
        sum += atr[k];
        count += 1;
      }
    }
    if (count === rule.atrAvgBars) avgAtr[i] = sum / count;
  }

  const trades = [];
  let nextAllowed = WARMUP;
  const stats = { quietBars: 0, signalsSeen: 0, hitMiddle: 0, timeExit: 0 };

  for (let i = Math.max(WARMUP, rule.bbPeriod); i < n - 1; i++) {
    if (i < nextAllowed) continue;
    const a = atr[i];
    const avg = avgAtr[i];
    if (!(a > 0) || !(avg > 0)) continue;
    if (!(a < avg)) continue;
    if (!Number.isFinite(sma[i])) continue;
    stats.quietBars += 1;

    const close = closes[i];
    let side = null;
    if (close < lower[i]) side = "BUY";
    else if (close > upper[i]) side = "SELL";
    if (!side) continue;
    stats.signalsSeen += 1;

    const R = a;
    const spread = costModel.spread;
    const half = spread / 2;
    const slip = Math.min(costModel.slippage, R * 0.25);
    const buy = side === "BUY";
    const entry = close;
    const entryFill = buy ? entry + half + slip : entry - half - slip;
    const middle = sma[i];
    let exitIdx = -1;
    let exitPrice = null;
    let grossExit = null;
    let outcome = "time";
    for (let j = i + 1; j <= Math.min(i + rule.maxHoldBars, n - 1); j++) {
      if (buy ? Number(bars[j].h) >= middle : Number(bars[j].l) <= middle) {
        exitIdx = j;
        exitPrice = buy ? middle - half : middle + half;
        grossExit = middle;
        outcome = "middle";
        break;
      }
    }
    if (exitIdx < 0) {
      exitIdx = Math.min(i + rule.maxHoldBars, n - 1);
      const ex = closes[exitIdx];
      exitPrice = buy ? ex - half - slip : ex + half + slip;
      grossExit = ex;
      outcome = "time";
    }
    if (outcome === "middle") stats.hitMiddle += 1;
    else stats.timeExit += 1;

    const netR = ((buy ? exitPrice - entryFill : entryFill - exitPrice) / R);
    const grossR = ((buy ? grossExit - entry : entry - grossExit) / R);
    const r = Number(netR.toFixed(3));
    const g = Number(grossR.toFixed(3));
    trades.push({
      entryIndex: i,
      exitIndex: exitIdx,
      at: new Date(bars[i].t).toISOString(),
      side,
      entry: Number(entry.toFixed(8)),
      target: Number(middle.toFixed(8)),
      risk: Number(R.toFixed(8)),
      outcome,
      r,
      grossR: g,
      bars: exitIdx - i,
      spreadR: Number((spread / R).toFixed(4)),
      commissionR: 0,
      totalCostR: Number((g - r).toFixed(4)),
      setup: {
        atr: Number(a.toFixed(8)),
        atrAvg: Number(avg.toFixed(8)),
        lower: Number(lower[i].toFixed(8)),
        upper: Number(upper[i].toFixed(8)),
        middle: Number(middle.toFixed(8)),
      },
    });
    nextAllowed = exitIdx + 1;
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
