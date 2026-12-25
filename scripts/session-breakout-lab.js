#!/usr/bin/env node
/**
 * Round 25 family 2: session breakout (v1, fixed before running).
 *
 * Rule set session-breakout-v1:
 *   1. Each market's own session in UTC:
 *      XAUUSD 07:00-21:00, NASDAQ 13:30-20:00, BTCUSD 13:00-21:00.
 *   2. Opening range = high and low of the first two hours of the session
 *      (bars whose open time is inside [start, start + 120 minutes)); a day
 *      needs at least 6 of the 8 expected 15m range bars.
 *   3. Entry: first 15m close after the range window that is above the range
 *      high (BUY) or below the range low (SELL). One breakout attempt per
 *      session day. If that bar falls while a trade is open, the day is skipped.
 *   4. Stop: the other side of the range (BUY: range low, SELL: range high).
 *      Skip stops thinner than 4 x spread.
 *   5. Target: 2R. Hold 7 days. One open trade at a time, live resolver and
 *      stop ladder.
 *
 * Old data only; the lab round runner cuts every bar at or after
 * 2026-12-10T00:00:00Z before any test sees it. No live rule or setting moves.
 */
const strategies = require("../server/strategies");
const brokerProfiles = require("../server/brokerprofiles");

const SYMBOLS = ["XAUUSD", "NASDAQ", "BTCUSD"];
const WARMUP = 30;

const RULE_V1 = Object.freeze({
  id: "session-breakout-v1",
  windowsBySymbol: {
    XAUUSD: { start: 7 * 60, end: 21 * 60, text: "07:00-21:00 UTC" },
    NASDAQ: { start: 13 * 60 + 30, end: 20 * 60, text: "13:30-20:00 UTC" },
    BTCUSD: { start: 13 * 60, end: 21 * 60, text: "13:00-21:00 UTC" },
  },
  rangeMinutes: 120,
  minRangeBars: 6,
  targetR: 2,
  holdHours: 168,
  minStopSpreads: 4,
});
// v2 (pre-registered for Round 25 after seeing v1 only): one change — the
// breakout direction must agree with the 1h EMA(50) trend from completed 1h
// candles. The first breakout of the day is still the only signal; if it goes
// against the 1h trend, the day is skipped.
const RULE_V2 = Object.freeze({
  ...RULE_V1,
  id: "session-breakout-v2",
  trendEmaPeriod: 50,
});
const RULES = { v1: RULE_V1, v2: RULE_V2 };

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
  const trend = new Array(bars.length).fill("flat");
  for (let i = 0; i < bars.length; i++) {
    const t = Number(bars[i].t);
    let lo = 0;
    let hi = bucketStarts.length - 1;
    let best = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (bucketStarts[mid] + 3600000 <= t) {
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

function minuteOfDay(t) {
  const d = new Date(t);
  return d.getUTCHours() * 60 + d.getUTCMinutes();
}

function utcDate(t) {
  return new Date(t).toISOString().slice(0, 10);
}

function walkMarket({ symbol, bars, atr, costModel, timeframe, rule }) {
  const minutes = timeframe === "1h" ? 60 : 15;
  const maxHoldBars = Math.ceil((rule.holdHours * 60) / minutes);
  const win = rule.windowsBySymbol[symbol];
  const trades = [];
  let nextAllowed = WARMUP;
  const stats = { sessionsSeen: 0, rangeSkipped: 0, breakoutsSeen: 0, skippedOpen: 0, skippedTrend: 0, droppedThin: 0 };
  const trend = rule.trendEmaPeriod ? hourlyTrendFor(bars, rule.trendEmaPeriod) : null;
  if (!win) return { trades, stats };

  // Group bar indices by UTC date.
  const byDay = new Map();
  for (let i = 0; i < bars.length; i++) {
    const key = utcDate(Number(bars[i].t));
    const list = byDay.get(key) || [];
    list.push(i);
    byDay.set(key, list);
  }

  const rangeEndMin = win.start + rule.rangeMinutes;
  for (const [, idxs] of [...byDay.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    const sessionIdx = idxs.filter((i) => {
      const m = minuteOfDay(Number(bars[i].t));
      return m >= win.start && m < win.end;
    });
    if (sessionIdx.length < 10) continue;
    stats.sessionsSeen += 1;
    const rangeIdx = sessionIdx.filter((i) => {
      const m = minuteOfDay(Number(bars[i].t));
      return m >= win.start && m < rangeEndMin;
    });
    if (rangeIdx.length < rule.minRangeBars) {
      stats.rangeSkipped += 1;
      continue;
    }
    let rangeHigh = -Infinity;
    let rangeLow = Infinity;
    for (const i of rangeIdx) {
      rangeHigh = Math.max(rangeHigh, Number(bars[i].h));
      rangeLow = Math.min(rangeLow, Number(bars[i].l));
    }
    if (!(rangeHigh > rangeLow)) {
      stats.rangeSkipped += 1;
      continue;
    }

    const afterRange = sessionIdx.filter((i) => minuteOfDay(Number(bars[i].t)) >= rangeEndMin);
    let c = -1;
    let side = null;
    for (const i of afterRange) {
      const cl = Number(bars[i].c);
      if (cl > rangeHigh) {
        c = i;
        side = "BUY";
        break;
      }
      if (cl < rangeLow) {
        c = i;
        side = "SELL";
        break;
      }
    }
    if (c < 0) continue;
    stats.breakoutsSeen += 1;
    if (c < nextAllowed || c < WARMUP) {
      stats.skippedOpen += 1;
      continue;
    }
    if (trend && (side === "BUY" ? trend[c] !== "up" : trend[c] !== "down")) {
      stats.skippedTrend += 1;
      continue;
    }

    const entry = Number(bars[c].c);
    const stop = side === "BUY" ? rangeLow : rangeHigh;
    const risk = Math.abs(entry - stop);
    if (!(risk > 0)) continue;
    if (risk < rule.minStopSpreads * costModel.spread) {
      stats.droppedThin += 1;
      continue;
    }
    const target = side === "BUY" ? entry + risk * rule.targetR : entry - risk * rule.targetR;
    const result = strategies.resolve(
      bars,
      c,
      { side, entry, stop, target },
      bars.length,
      costModel,
      { maxHoldBars }
    );
    const expired = result.outcome === "open";
    const spreadR = Number((Number(result.costs && result.costs.spread) / risk).toFixed(4));
    const commissionR = Number(result.costs && result.costs.commissionR) || 0;
    trades.push({
      entryIndex: c,
      at: new Date(bars[c].t).toISOString(),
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
        rangeHigh: Number(rangeHigh.toFixed(8)),
        rangeLow: Number(rangeLow.toFixed(8)),
        rangeBars: rangeIdx.length,
        sessionDate: utcDate(Number(bars[c].t)),
      },
    });
    const held = Math.max(1, Number(result.bars) || 1);
    const after = expired ? c + held : c + held + 1;
    nextAllowed = Math.max(after, c + 1);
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
  costModelFor,
  walkMarket,
};
