#!/usr/bin/env node
/**
 * Round 25 family 1: pullback in a strong trend (v1, fixed before running).
 *
 * Rule set pullback-trend-v1:
 *   1. 1h trend from completed 1h candles only: up when the last completed 1h
 *      close is above its EMA(50), down when below.
 *   2. Pullback on the 15m chart: the prior 15m bar touches or closes beyond
 *      the 15m EMA(20) (low <= EMA20 in an up trend, high >= EMA20 in a down trend).
 *   3. Entry: the next 15m bar closes back on the trend side of EMA(20)
 *      (BUY: close > EMA20, SELL: close < EMA20). Entry at that close.
 *   4. Stop: 1.0 x ATR(14) from entry. Skip stops thinner than 4 x spread.
 *   5. Target: 2R. Hold 7 days. One open trade at a time, 30-minute cooldown,
 *      live resolver and stop ladder. No session filter.
 *
 * Old data only; the lab round runner cuts every bar at or after
 * 2026-12-10T00:00:00Z before any test sees it. No live rule or setting moves.
 */
const strategies = require("../server/strategies");
const brokerProfiles = require("../server/brokerprofiles");

const SYMBOLS = ["XAUUSD", "NASDAQ", "BTCUSD"];
const WARMUP = 30;

const RULE_V1 = Object.freeze({
  id: "pullback-trend-v1",
  trendEmaPeriod: 50, // on completed 1h candles
  pullbackEmaPeriod: 20, // on 15m closes
  stopAtr: 1.0,
  targetR: 2,
  holdHours: 168,
  minStopSpreads: 4,
  cooldownMinutes: 30,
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

/** 1h trend per 15m bar, using completed 1h candles only. */
function hourlyTrendFor(bars, period = 50) {
  const bucketStarts = [];
  const bucketCloses = [];
  for (const b of bars) {
    const t = Number(b.t);
    if (!Number.isFinite(t)) continue;
    const bs = Math.floor(t / 3600000) * 3600000;
    if (!bucketStarts.length || bucketStarts[bucketStarts.length - 1] !== bs) {
      bucketStarts.push(bs);
      bucketCloses.push(Number(b.c));
    } else {
      bucketCloses[bucketCloses.length - 1] = Number(b.c);
    }
  }
  const ema = emaSeries(bucketCloses, period);
  const starts = bucketStarts;
  const trend = new Array(bars.length).fill("flat");
  for (let i = 0; i < bars.length; i++) {
    const t = Number(bars[i].t);
    let lo = 0;
    let hi = starts.length - 1;
    let best = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (starts[mid] + 3600000 <= t) {
        best = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    if (best >= 0) {
      const close = bucketCloses[best];
      const avg = ema[best];
      trend[i] =
        Number.isFinite(close) && Number.isFinite(avg)
          ? close > avg
            ? "up"
            : close < avg
              ? "down"
              : "flat"
          : "flat";
    }
  }
  return trend;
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
  const minutes = timeframe === "1h" ? 60 : 15;
  const maxHoldBars = Math.ceil((rule.holdHours * 60) / minutes);
  const cooldownBars = Math.max(1, Math.ceil(rule.cooldownMinutes / minutes));
  const closes = bars.map((b) => Number(b.c));
  const ema = emaSeries(closes, rule.pullbackEmaPeriod);
  const trend = hourlyTrendFor(bars, rule.trendEmaPeriod);
  const trades = [];
  let nextAllowed = WARMUP;
  const stats = { pullbacksSeen: 0, droppedThin: 0 };

  for (let i = Math.max(WARMUP, 2); i < bars.length - 1; i++) {
    if (i < nextAllowed) continue;
    const a = atr[i];
    if (!(a > 0)) continue;
    const eNow = ema[i];
    const ePrev = ema[i - 1];
    if (!Number.isFinite(eNow) || !Number.isFinite(ePrev)) continue;
    const prev = bars[i - 1];
    const cur = bars[i];
    let side = null;
    if (trend[i] === "up" && Number(prev.l) <= ePrev && Number(cur.c) > eNow) side = "BUY";
    if (trend[i] === "down" && Number(prev.h) >= ePrev && Number(cur.c) < eNow) side = "SELL";
    if (!side) continue;
    stats.pullbacksSeen += 1;

    const entry = Number(cur.c);
    const stop = side === "BUY" ? entry - rule.stopAtr * a : entry + rule.stopAtr * a;
    const risk = Math.abs(entry - stop);
    if (!(risk > 0)) continue;
    if (risk < rule.minStopSpreads * costModel.spread) {
      stats.droppedThin += 1;
      continue;
    }
    const target = side === "BUY" ? entry + risk * rule.targetR : entry - risk * rule.targetR;
    const result = strategies.resolve(
      bars,
      i,
      { side, entry, stop, target },
      bars.length,
      costModel,
      { maxHoldBars }
    );
    const expired = result.outcome === "open";
    const spreadR = Number((Number(result.costs && result.costs.spread) / risk).toFixed(4));
    const commissionR = Number(result.costs && result.costs.commissionR) || 0;
    trades.push({
      entryIndex: i,
      at: new Date(cur.t).toISOString(),
      side,
      entry: Number(entry.toFixed(8)),
      stop: Number(stop.toFixed(8)),
      target: Number(target.toFixed(8)),
      risk: Number(risk.toFixed(8)),
      outcome: expired ? "expired" : result.outcome,
      r: expired ? 0 : result.r,
      grossR: expired ? 0 : result.grossR,
      bars: result.bars,
      spreadR,
      commissionR,
      totalCostR: Number((spreadR + commissionR).toFixed(4)),
      setup: {
        trend: trend[i],
        ema20: Number(eNow.toFixed(8)),
        atr: Number(a.toFixed(8)),
      },
    });
    const held = Math.max(1, Number(result.bars) || 1);
    const after = expired ? i + held : i + held + 1;
    nextAllowed = Math.max(after, i + cooldownBars);
  }

  return { trades, stats };
}

module.exports = {
  RULES,
  RULE_V1,
  SYMBOLS,
  WARMUP,
  atrSeries,
  emaSeries,
  hourlyTrendFor,
  costModelFor,
  walkMarket,
};
