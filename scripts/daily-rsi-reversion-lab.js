#!/usr/bin/env node
/**
 * Round 26 next family: daily short-term RSI reversion in a broad trend (v1).
 *
 * Rule set daily-rsi-reversion-v1 (daily bars, old data only):
 *   1. Broad trend: close > EMA(100) is an uptrend; close < EMA(100) is a downtrend.
 *   2. RSI(2) on daily closes (simple average of the last 2 gains and losses):
 *      BUY at the next daily open when RSI(2) < 10 in an uptrend; SELL when
 *      RSI(2) > 90 in a downtrend.
 *   3. Stop = 2.0 x ATR(14) from entry, floor 4 x spread. Target = 2R.
 *      Time exit at the close of the 10th daily bar after entry. One open
 *      trade at a time, live resolver and stop ladder, no pyramiding.
 *
 * Old cached daily bars only; the lab round runner refuses any bar at or after
 * 2026-12-10T00:00:00Z. No live rule or setting moves.
 */
const strategies = require("../server/strategies");
const brokerProfiles = require("../server/brokerprofiles");

const SYMBOLS = ["XAUUSD", "NASDAQ", "BTCUSD"];
const WARMUP = 110;

const RULE_V1 = Object.freeze({
  id: "daily-rsi-reversion-v1",
  trendEmaPeriod: 100,
  rsiPeriod: 2,
  buyBelow: 10,
  sellAbove: 90,
  atrPeriod: 14,
  stopAtr: 2.0,
  minStopSpreads: 4,
  targetR: 2,
  maxHoldBars: 10,
});
// v2 (pre-registered for Round 26 before running, after seeing v1 only):
// one change — the profit target is 1R instead of 2R. Entry, stop, trend
// filter, RSI thresholds and 10-bar time exit are unchanged.
const RULE_V2 = Object.freeze({
  ...RULE_V1,
  id: "daily-rsi-reversion-v2",
  targetR: 1,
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

/** Cutler RSI: simple average of gains and losses over the last `period` changes. */
function rsiSeries(closes, period = 2) {
  const out = new Array(closes.length).fill(null);
  for (let i = period; i < closes.length; i++) {
    let gain = 0;
    let loss = 0;
    for (let k = i - period + 1; k <= i; k++) {
      const ch = closes[k] - closes[k - 1];
      if (ch > 0) gain += ch;
      else loss -= ch;
    }
    const avgGain = gain / period;
    const avgLoss = loss / period;
    out[i] =
      avgLoss === 0 ? (avgGain === 0 ? 50 : 100) : 100 - 100 / (1 + avgGain / avgLoss);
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
  const rsi = rsiSeries(closes, rule.rsiPeriod);
  const n = bars.length;
  const trades = [];
  let nextAllowed = WARMUP;
  const stats = { signalsSeen: 0, droppedThin: 0 };

  for (let i = Math.max(WARMUP, rule.trendEmaPeriod + 1); i < n - rule.maxHoldBars - 2; i++) {
    if (i < nextAllowed) continue;
    const a = atr[i];
    if (!(a > 0) || !Number.isFinite(ema[i]) || !Number.isFinite(rsi[i])) continue;
    const side =
      closes[i] > ema[i] && rsi[i] < rule.buyBelow
        ? "BUY"
        : closes[i] < ema[i] && rsi[i] > rule.sellAbove
          ? "SELL"
          : null;
    if (!side) continue;
    stats.signalsSeen += 1;

    const entryIdx = i + 1;
    const entry = Number(bars[entryIdx].o);
    if (!(entry > 0)) continue;
    const risk = Math.max(rule.stopAtr * a, rule.minStopSpreads * costModel.spread);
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
        ema100: Number(ema[i].toFixed(8)),
        rsi2: Number(rsi[i].toFixed(2)),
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
  rsiSeries,
  costModelFor,
  walkMarket,
};
