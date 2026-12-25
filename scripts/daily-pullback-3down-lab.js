#!/usr/bin/env node
/**
 * Round 30 NASDAQ family: pullback after three down days in an uptrend
 * (v1, fixed before running).
 *
 * Rule set daily-pullback-3down-v1 (daily bars, old data only):
 *   1. Uptrend: close > SMA(200) and SMA(200) rising (SMA(200)[i] >
 *      SMA(200)[i-1]). Pullback: three closes in a row lower
 *      (close[i] < close[i-1] < close[i-2] < close[i-3]).
 *      BUY at the next daily open.
 *      Mirror for shorts: close < SMA(200), SMA(200) falling
 *      (SMA(200)[i] < SMA(200)[i-1]) and three closes in a row higher
 *      (close[i] > close[i-1] > close[i-2] > close[i-3]); SELL at the next
 *      daily open.
 *   2. Stop = 2.0 x ATR(14 at signal) from entry with 4 x spread floor.
 *      Target 2R. Time exit at the close of the 20th daily bar after entry.
 *      One open trade at a time. Live resolver and stop ladder (break-even at
 *      +1R, trail above 1.5R). No pyramiding.
 *
 * Old cached daily bars only; the lab round runner refuses any bar at or after
 * 2026-12-10T00:00:00Z. No live rule or setting moves.
 */
const strategies = require("../server/strategies");
const brokerProfiles = require("../server/brokerprofiles");

const SYMBOLS = ["NASDAQ", "BTCUSD"];
const WARMUP = 210;

const RULE_V1 = Object.freeze({
  id: "daily-pullback-3down-v1",
  maPeriod: 200,
  atrPeriod: 14,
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
  const trades = [];
  let nextAllowed = WARMUP;
  const stats = { signalsSeen: 0 };

  for (let i = Math.max(WARMUP, rule.maPeriod, 4); i < n - rule.maxHoldBars - 2; i++) {
    if (i < nextAllowed) continue;
    const a = atr[i];
    if (!(a > 0) || !Number.isFinite(sma[i]) || !Number.isFinite(sma[i - 1])) continue;
    const cl = closes[i];
    const threeDown = closes[i] < closes[i - 1] && closes[i - 1] < closes[i - 2] && closes[i - 2] < closes[i - 3];
    const threeUp = closes[i] > closes[i - 1] && closes[i - 1] > closes[i - 2] && closes[i - 2] > closes[i - 3];
    const side =
      cl > sma[i] && sma[i] > sma[i - 1] && threeDown
        ? "BUY"
        : cl < sma[i] && sma[i] < sma[i - 1] && threeUp
          ? "SELL"
          : null;
    if (!side) continue;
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
        prevSma200: Number(sma[i - 1].toFixed(8)),
        close: Number(cl.toFixed(8)),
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
