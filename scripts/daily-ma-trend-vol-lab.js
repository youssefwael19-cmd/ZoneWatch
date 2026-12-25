#!/usr/bin/env node
/**
 * Round 28 family 2: SMA(200) trend with an ATR volatility filter (v1).
 *
 * Rule set daily-ma-trend-vol-v1 (daily bars, old data only):
 *   1. Regime: close above SMA(200) is up; close below SMA(200) is down.
 *   2. Volatility filter: take a trade only when daily ATR(14) is below its
 *      own 100-day average (ATR[i] < mean of ATR[i-99..i]).
 *   3. At each daily close while no trade is open and the filter is true:
 *      BUY at the next daily open in an up regime; SELL at the next daily open
 *      in a down regime.
 *   4. Stop = 2.0 x ATR(14) from entry, floor 4 x spread. Target = 2R.
 *      Time exit at the close of the 20th daily bar after entry. One open
 *      trade at a time, live resolver and stop ladder, no pyramiding.
 *
 * Old cached daily bars only; the lab round runner refuses any bar at or after
 * 2026-12-10T00:00:00Z. No live rule or setting moves.
 */
const strategies = require("../server/strategies");
const brokerProfiles = require("../server/brokerprofiles");

const SYMBOLS = ["NASDAQ", "BTCUSD"];
const WARMUP = 210;

const RULE_V1 = Object.freeze({
  id: "daily-ma-trend-vol-v1",
  maPeriod: 200,
  atrPeriod: 14,
  atrAvgBars: 100,
  stopAtr: 2.0,
  minStopSpreads: 4,
  targetR: 2,
  maxHoldBars: 20,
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
  const stats = { signalsSeen: 0, filterBlocked: 0 };

  for (let i = Math.max(WARMUP, rule.maPeriod, rule.atrAvgBars); i < n - rule.maxHoldBars - 2; i++) {
    if (i < nextAllowed) continue;
    const a = atr[i];
    if (!(a > 0) || !Number.isFinite(sma[i]) || !(avgAtr[i] > 0)) continue;
    let side = closes[i] > sma[i] ? "BUY" : closes[i] < sma[i] ? "SELL" : null;
    if (!side) continue;
    if (!(a < avgAtr[i])) {
      stats.filterBlocked += 1;
      continue;
    }
    stats.signalsSeen += 1;

    const entryIdx = i + 1;
    const entry = Number(bars[entryIdx].o);
    if (!(entry > 0)) continue;
    const risk = Math.max(rule.stopAtr * a, rule.minStopSpreads * costModel.spread);
    if (!(risk > 0)) continue;
    const stop = side === "BUY" ? entry - risk : entry + risk;
    const target = side === "BUY" ? entry + risk * rule.targetR : entry - risk * rule.targetR;
    const result = strategies.resolve(
      bars,
      i,
      { side, entry, stop, target },
      n,
      costModel,
      { maxHoldBars: rule.maxHoldBars + 1, closeAtEnd: true }
    );
    const spreadR = Number((Number(result.costs && result.costs.spread) / risk).toFixed(4));
    const commissionR = Number(result.costs && result.costs.commissionR) || 0;
    const barsHeld = Math.max(1, Number(result.bars) || 1);
    const exitIdx = Math.min(n - 1, i + barsHeld);
    trades.push({
      entryIndex: entryIdx,
      exitIndex: exitIdx,
      at: new Date(bars[entryIdx].t).toISOString(),
      side,
      entry: Number(entry.toFixed(8)),
      stop: Number(stop.toFixed(8)),
      target: Number(target.toFixed(8)),
      risk: Number(risk.toFixed(8)),
      outcome: result.outcome === "open" ? "expired" : result.outcome,
      r: result.outcome === "open" ? 0 : result.r,
      grossR: result.outcome === "open" ? 0 : result.grossR,
      bars: barsHeld,
      spreadR,
      commissionR,
      totalCostR: Number((spreadR + commissionR).toFixed(4)),
      setup: {
        sma200: Number(sma[i].toFixed(8)),
        atr: Number(a.toFixed(8)),
        atrAvg100: Number(avgAtr[i].toFixed(8)),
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
