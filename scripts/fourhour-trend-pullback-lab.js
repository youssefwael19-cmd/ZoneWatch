#!/usr/bin/env node
/**
 * Round 26 next family: 4-hour EMA20/50 pullback continuation (v1).
 *
 * 15m old bars are grouped into 4-hour UTC buckets (00, 04, 08, 12, 16, 20 UTC).
 * Rule set fourhour-trend-pullback-v1 on the 4h bars:
 *   1. Uptrend: close > EMA50 and EMA20 > EMA50. Pullback bar: low <= EMA20
 *      and close > EMA20. BUY at the next 4h bar open. Mirror for SELL.
 *   2. Stop = 1.5 x ATR(14) from entry, floor 4 x spread. Target 2R.
 *      Time exit at the close of the 20th 4h bar after entry. One open trade
 *      at a time, live resolver and stop ladder, no pyramiding.
 *
 * Old data only; the lab round runner cuts every bar at or after
 * 2026-12-10T00:00:00Z before any test sees it. No live rule or setting moves.
 */
const strategies = require("../server/strategies");
const brokerProfiles = require("../server/brokerprofiles");

const SYMBOLS = ["XAUUSD", "NASDAQ", "BTCUSD"];
const WARMUP = 30;
const FOUR_HOURS_MS = 4 * 3600000;
const WARMUP_4H = 60;

const RULE_V1 = Object.freeze({
  id: "fourhour-trend-pullback-v1",
  fastEmaPeriod: 20,
  slowEmaPeriod: 50,
  atrPeriod: 14,
  stopAtr: 1.5,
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

/** Group 15m bars into 4-hour UTC buckets; keeps the first 15m index of each. */
function to4h(bars) {
  const out = [];
  const origIndex = [];
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    const bs = Math.floor(Number(b.t) / FOUR_HOURS_MS) * FOUR_HOURS_MS;
    if (!out.length || out[out.length - 1].t !== bs) {
      out.push({ t: bs, o: Number(b.o), h: Number(b.h), l: Number(b.l), c: Number(b.c) });
      origIndex.push(i);
    } else {
      const cur = out[out.length - 1];
      cur.h = Math.max(cur.h, Number(b.h));
      cur.l = Math.min(cur.l, Number(b.l));
      cur.c = Number(b.c);
    }
  }
  return { bars: out, origIndex };
}

function walkMarket({ symbol, bars, costModel, timeframe, rule }) {
  const { bars: b4, origIndex } = to4h(bars);
  const atr = atrSeries(b4, rule.atrPeriod);
  const closes = b4.map((b) => Number(b.c));
  const emaFast = emaSeries(closes, rule.fastEmaPeriod);
  const emaSlow = emaSeries(closes, rule.slowEmaPeriod);
  const n = b4.length;
  const trades = [];
  let nextAllowed = WARMUP_4H;
  const stats = { signalsSeen: 0, droppedThin: 0 };

  for (let i = Math.max(WARMUP_4H, rule.slowEmaPeriod + 1); i < n - rule.maxHoldBars - 2; i++) {
    if (i < nextAllowed) continue;
    const a = atr[i];
    if (!(a > 0)) continue;
    const ef = emaFast[i];
    const es = emaSlow[i];
    if (!Number.isFinite(ef) || !Number.isFinite(es)) continue;
    const b = b4[i];
    const cl = closes[i];
    let side = null;
    if (cl > es && ef > es && Number(b.l) <= ef && cl > ef) side = "BUY";
    else if (cl < es && ef < es && Number(b.h) >= ef && cl < ef) side = "SELL";
    if (!side) continue;
    stats.signalsSeen += 1;

    const entryIdx = i + 1;
    const entry = Number(b4[entryIdx].o);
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
      b4,
      i,
      { side, entry, stop, target },
      n,
      costModel,
      { maxHoldBars: rule.maxHoldBars + 1, closeAtEnd: true }
    );
    const spreadR = Number((Number(result.costs && result.costs.spread) / risk).toFixed(4));
    const commissionR = Number(result.costs && result.costs.commissionR) || 0;
    const held = Math.max(1, Number(result.bars) || 1);
    const exitIdx = Math.min(n - 1, i + held);
    trades.push({
      entryIndex: origIndex[entryIdx],
      exitIndex: origIndex[exitIdx],
      at: new Date(b4[entryIdx].t).toISOString(),
      side,
      entry: Number(entry.toFixed(8)),
      stop: Number(stop.toFixed(8)),
      target: Number(target.toFixed(8)),
      risk: Number(risk.toFixed(8)),
      outcome: result.outcome === "open" ? "expired" : result.outcome,
      r: result.outcome === "open" ? 0 : result.r,
      grossR: result.outcome === "open" ? 0 : result.grossR,
      bars: held,
      spreadR,
      commissionR,
      totalCostR: Number((spreadR + commissionR).toFixed(4)),
      setup: {
        ema20: Number(ef.toFixed(8)),
        ema50: Number(es.toFixed(8)),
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
  emaSeries,
  costModelFor,
  walkMarket,
};
