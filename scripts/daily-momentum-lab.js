#!/usr/bin/env node
/**
 * Round 25 new family: daily momentum breakout (v1, fixed before running).
 *
 * Rule set daily-momentum-breakout-v1 (daily bars, old data only):
 *   1. Signal on the daily close: BUY when the close is above the highest high
 *      of the prior 10 daily bars and above the daily EMA(50); SELL when the
 *      close is below the lowest low of the prior 10 daily bars and below the
 *      daily EMA(50).
 *   2. Entry at the open of the next daily bar (no same-bar fill).
 *   3. Stop = 2.0 x ATR(14) from entry; skip stops thinner than 4 x spread.
 *   4. Target = 2R. Time exit at the close of the 20th daily bar after entry.
 *      One open trade at a time. Live resolver and stop ladder (break-even at
 *      +1R, trail above 1.5R). No pyramiding.
 *
 * Data: old cached daily bars only; the lab round runner refuses any bar at or
 * after 2026-12-10T00:00:00Z. No live rule or setting moves.
 */
const strategies = require("../server/strategies");
const brokerProfiles = require("../server/brokerprofiles");

const SYMBOLS = ["XAUUSD", "NASDAQ", "BTCUSD"];
const WARMUP = 60;

const RULE_V1 = Object.freeze({
  id: "daily-momentum-breakout-v1",
  lookback: 10,
  trendEmaPeriod: 50,
  atrPeriod: 14,
  stopAtr: 2.0,
  targetR: 2,
  maxHoldBars: 20,
  minStopSpreads: 4,
});
// v2 (pre-registered for Round 26 before running, after seeing v1 only):
// one change — the breakout lookback is 20 daily bars instead of 10. Stop,
// target, time exit, trend filter and costs are unchanged.
const RULE_V2 = Object.freeze({
  ...RULE_V1,
  id: "daily-momentum-breakout-v2",
  lookback: 20,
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

function emaSeries(values, period) {
  const out = new Array(values.length).fill(null);
  if (!values.length) return out;
  const k = 2 / (period + 1);
  let ema = values[0];
  out[0] = ema;
  for (let i = 1; i < values.length; i++) {
    ema = values[i] * k + ema * (1 - k);
    out[i] = ema;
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
  const ema = emaSeries(closes, rule.trendEmaPeriod);
  const n = bars.length;
  const trades = [];
  let nextAllowed = WARMUP;
  const stats = { signalsSeen: 0, droppedThin: 0 };

  for (let i = Math.max(WARMUP, rule.lookback + 1); i < n - rule.maxHoldBars - 2; i++) {
    if (i < nextAllowed) continue;
    const a = atr[i];
    if (!(a > 0) || !Number.isFinite(ema[i])) continue;
    let hi = -Infinity;
    let lo = Infinity;
    for (let k = i - rule.lookback; k <= i - 1; k++) {
      hi = Math.max(hi, Number(bars[k].h));
      lo = Math.min(lo, Number(bars[k].l));
    }
    const cl = closes[i];
    let side = null;
    if (cl > hi && cl > ema[i]) side = "BUY";
    else if (cl < lo && cl < ema[i]) side = "SELL";
    if (!side) continue;
    stats.signalsSeen += 1;

    const entryIdx = i + 1;
    const entry = Number(bars[entryIdx].o);
    if (!(entry > 0)) continue;
    const risk = rule.stopAtr * a;
    if (!(risk > 0)) continue;
    if (risk < rule.minStopSpreads * costModel.spread) {
      stats.droppedThin += 1;
      continue;
    }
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
        lookbackHigh: Number(hi.toFixed(8)),
        lookbackLow: Number(lo.toFixed(8)),
        ema50: Number(ema[i].toFixed(8)),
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
  emaSeries,
  costModelFor,
  walkMarket,
};
