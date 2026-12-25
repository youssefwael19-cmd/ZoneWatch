#!/usr/bin/env node
/**
 * Round 31 NASDAQ family 2: volatility contraction breakout after an inside day
 * (v1, fixed before running).
 *
 * Rule set daily-inside-breakout-v1 (daily bars, old data only):
 *   1. Inside day at bar i: high[i] <= high[i-1] and low[i] >= low[i-1].
 *   2. Uptrend: close[i] > SMA(200). Breakout: the next day's close is above
 *      the inside day's high (close[i+1] > high[i]). BUY at the open of the
 *      bar after that (i+2).
 *      Mirror for shorts: downtrend close[i] < SMA(200), next day's close
 *      below the inside day's low (close[i+1] < low[i]) -> SELL at open i+2.
 *   3. Stop = 1.5 x ATR(14 at signal bar i+1) from entry with 4 x spread
 *      floor. Target 2R. Time exit at the close of the 15th daily bar after
 *      entry. One open trade at a time. Live resolver and stop ladder
 *      (break-even at +1R, trail above 1.5R). No pyramiding.
 *
 * Old cached daily bars only; the lab round runner refuses any bar at or after
 * 2026-12-10T00:00:00Z. No live rule or setting moves.
 */
const strategies = require("../server/strategies");
const brokerProfiles = require("../server/brokerprofiles");

const SYMBOLS = ["NASDAQ"];
const WARMUP = 210;

const RULE_V1 = Object.freeze({
  id: "daily-inside-breakout-v1",
  maPeriod: 200,
  atrPeriod: 14,
  stopAtr: 1.5,
  minStopSpreads: 4,
  targetR: 2,
  maxHoldBars: 15,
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

  for (let i = Math.max(WARMUP, rule.maPeriod, 1); i < n - rule.maxHoldBars - 4; i++) {
    if (i < nextAllowed) continue;
    if (!Number.isFinite(sma[i])) continue;
    const h = Number(bars[i].h);
    const l = Number(bars[i].l);
    const ph = Number(bars[i - 1].h);
    const pl = Number(bars[i - 1].l);
    const inside = h <= ph && l >= pl;
    if (!inside) continue;
    const signalIdx = i + 1;
    const a = atr[signalIdx];
    if (!(a > 0)) continue;
    const cl = Number(bars[signalIdx].c);
    const side =
      closes[i] > sma[i] && cl > h
        ? "BUY"
        : closes[i] < sma[i] && cl < l
          ? "SELL"
          : null;
    if (!side) continue;
    stats.signalsSeen += 1;

    const entryIdx = i + 2;
    const entry = Number(bars[entryIdx].o);
    if (!(entry > 0)) continue;
    const risk = Math.max(rule.stopAtr * a, rule.minStopSpreads * costModel.spread);
    if (!(risk > 0)) continue;
    const stop = side === "BUY" ? entry - risk : entry + risk;
    const target = side === "BUY" ? entry + risk * rule.targetR : entry - risk * rule.targetR;
    const result = strategies.resolve(
      bars,
      signalIdx,
      { side, entry, stop, target },
      n,
      costModel,
      { maxHoldBars: rule.maxHoldBars + 1, closeAtEnd: true }
    );
    const spreadR = Number((Number(result.costs && result.costs.spread) / risk).toFixed(4));
    const commissionR = Number(result.costs && result.costs.commissionR) || 0;
    const barsHeld = Math.max(1, Number(result.bars) || 1);
    const exitIdx = Math.min(n - 1, signalIdx + barsHeld);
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
        insideHigh: Number(h.toFixed(8)),
        insideLow: Number(l.toFixed(8)),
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
