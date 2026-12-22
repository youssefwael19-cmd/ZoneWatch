#!/usr/bin/env node
/**
 * Round G: Asalya sharp-move order block with retest and confirmation.
 *
 * Pre-registered before running. A new idea family from the Asalya rule book
 * already coded in scripts/asalya-lab.js (Round 16/17): entries only after a
 * retest of the zone with a 15m close back out in the trade direction.
 *
 * Definitions (fixed before running):
 *   Sharp-move order block: leg of L = 2..6 consecutive 15m bars ending at e
 *   (s = e - L + 1), move from close[s-1] to close[e] >= 1.5 x ATR(14)[e],
 *   speed >= 0.40 x ATR(14)[e] per bar, net progress >= 0.60 of the leg range,
 *   and at least L - 1 bars closing with the move.
 *   Zone: body of the single turn candle s-1 (min/max of open and close).
 *   At least 3 earlier body touches in the 80 bars before the turn candle.
 *   A bull leg makes a demand zone (long only); a bear leg makes a supply zone
 *   (short only). A 15m close through the far edge kills the zone before any
 *   confirmation (demand: close < zoneLow; supply: close > zoneHigh).
 *   Retest/touch: a bar whose high/low range overlaps the zone. Touch bars are
 *   counted one per bar after formation.
 *   Confirmation: a 15m close back out of the zone on the trade side (demand:
 *   close > zoneHigh; supply: close < zoneLow). Entry is at that close.
 *     v1: at least one touch before/including the confirming close.
 *     v2: at least two touches before/including the confirming close.
 *   Stop: behind the zone and the retest extreme (lowest low / highest high
 *   from the first touch through confirmation), plus 20 pips (0.0001 for
 *   EURUSD/GBPUSD, 0.01 for USDJPY). Target: fixed 1R.
 *   Hold: max 7 days (672 15m bars), then expire at 0R. Stop first if both
 *   stop and target are touched in one bar.
 *   One trade per UTC date, one open trade at a time, thin stop refused below
 *   4 spreads. Costs: broker profile spread, slippage 0.25 x spread, zero
 *   commission.
 *
 * No EMA 50, New York session, liquidity sweep or engulfing body filter is
 * used here: the two versions test the simple retest + close-back-out
 * confirmation requested for this idea.
 */
const brokerProfiles = require("../server/brokerprofiles");

const SYMBOLS = ["EURUSD", "GBPUSD", "USDJPY"];
const PROFILES = ["exness-standard", "justmarkets-standard"];
const BLOCKS = 3;
const WARMUP = 60;
const HOLD_BARS = 7 * 24 * 4;
const MIN_STOP_SPREADS = 4;
const PIP_BY_SYMBOL = { XAUUSD: 0.1, EURUSD: 0.0001, GBPUSD: 0.0001, USDJPY: 0.01 };

const RULE_V1 = Object.freeze({
  id: "asalya-retest-v1",
  timeframe: "15m",
  atrPeriod: 14,
  emaPeriod: 50,
  legMinBars: 2,
  legMaxBars: 6,
  legMinAtr: 1.5,
  legMinSpeedAtr: 0.4,
  legMinProgress: 0.6,
  zoneCandles: 1,
  zoneTouchLookback: 80,
  zoneMinTouches: 3,
  stopBufferPips: 20,
  targetR: 1,
  minStopSpreads: MIN_STOP_SPREADS,
  holdBars: HOLD_BARS,
  breakEvenAtR: null,
  requiredTouches: 1,
});

const RULE_V2 = Object.freeze({
  ...RULE_V1,
  id: "asalya-retest-v2",
  requiredTouches: 2,
});

const RULES = { v1: RULE_V1, v2: RULE_V2 };

function mean(xs) {
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
}

function tStat(values) {
  const n = values.length;
  if (n < 2) return null;
  const m = mean(values);
  const variance = values.reduce((a, b) => a + (b - m) ** 2, 0) / (n - 1);
  const sd = Math.sqrt(variance);
  if (!sd) return null;
  return Number((m / (sd / Math.sqrt(n))).toFixed(2));
}

function summarise(values) {
  const n = values.length;
  if (!n) return { n: 0, winrate: null, totalR: 0, expectancy: null };
  const wins = values.filter((r) => r > 0).length;
  const totalR = values.reduce((a, b) => a + b, 0);
  return {
    n,
    winrate: Number(((wins / n) * 100).toFixed(1)),
    totalR: Number(totalR.toFixed(2)),
    expectancy: Number((totalR / n).toFixed(3)),
  };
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

function emaSeries(closes, period) {
  const k = 2 / (period + 1);
  const out = new Array(closes.length).fill(null);
  if (!closes.length) return out;
  out[0] = Number(closes[0]);
  for (let i = 1; i < closes.length; i++) {
    out[i] = Number(closes[i]) * k + out[i - 1] * (1 - k);
  }
  return out;
}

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
  return null;
}

function pipSizeFor(symbol) {
  return PIP_BY_SYMBOL[String(symbol || "").toUpperCase()] || 0.0001;
}

function findLeg(bars, atr, e, rule) {
  const minL = rule.legMinBars;
  const maxL = Math.min(rule.legMaxBars, e - 2);
  const a = atr[e];
  if (!(a > 0)) return null;
  for (let L = minL; L <= maxL; L++) {
    const s = e - L + 1;
    if (s - 2 < 0) continue;
    const prevClose = Number(bars[s - 1].c);
    const closeE = Number(bars[e].c);
    const move = closeE - prevClose;
    if (!(Math.abs(move) >= rule.legMinAtr * a)) continue;
    if (Math.abs(move) / L < rule.legMinSpeedAtr * a) continue;
    let hi = -Infinity;
    let lo = Infinity;
    for (let k = s; k <= e; k++) {
      hi = Math.max(hi, Number(bars[k].h));
      lo = Math.min(lo, Number(bars[k].l));
    }
    const range = hi - lo;
    if (!(range > 0)) continue;
    if (Math.abs(move) < rule.legMinProgress * range) continue;
    const side = move > 0 ? "BUY" : "SELL";
    let withMove = 0;
    for (let k = s; k <= e; k++) {
      const b = bars[k];
      const op = Number(b.o);
      const cl = Number(b.c);
      if (side === "BUY" ? cl >= op : cl <= op) withMove += 1;
    }
    if (withMove < L - 1) continue;
    return { side, s, e, L, move, range };
  }
  return null;
}

function bodyBounds(bar) {
  const o = Number(bar.o);
  const c = Number(bar.c);
  return { low: Math.min(o, c), high: Math.max(o, c) };
}

function generateSetups(bars, atr, ema, rule, symbol) {
  const setups = [];
  const pip = pipSizeFor(symbol);
  const stopBuffer = rule.stopBufferPips * pip;
  const stats = {
    legs: 0,
    droppedTouches: 0,
    droppedKilledBeforeConfirm: 0,
    droppedNoTouch: 0,
    droppedNoConfirm: 0,
    touchedZones: 0,
    candidates: 0,
  };

  for (let e = WARMUP; e < bars.length - 3; e++) {
    const leg = findLeg(bars, atr, e, rule);
    if (!leg) continue;
    stats.legs += 1;
    const { side, s } = leg;
    const origin = bars[s - 1];
    const body = bodyBounds(origin);
    const zoneLow = body.low;
    const zoneHigh = body.high;
    if (!(zoneHigh >= zoneLow)) continue;

    // At least 3 earlier body touches in the 80 bars before the origin bar.
    let touchesBefore = 0;
    const lookStart = Math.max(0, s - 1 - rule.zoneTouchLookback);
    for (let k = lookStart; k <= s - 2; k++) {
      const bb = bodyBounds(bars[k]);
      if (bb.high >= zoneLow && bb.low <= zoneHigh) touchesBefore += 1;
    }
    if (touchesBefore < rule.zoneMinTouches) {
      stats.droppedTouches += 1;
      continue;
    }

    let touchCount = 0;
    let firstTouch = -1;
    let secondTouch = -1;
    let confirmed = -1;
    let killed = false;
    let extremeLow = Infinity;
    let extremeHigh = -Infinity;

    for (let j = e + 1; j < bars.length; j++) {
      const b = bars[j];
      const hi = Number(b.h);
      const lo = Number(b.l);
      const cl = Number(b.c);
      const through = side === "BUY" ? cl < zoneLow : cl > zoneHigh;
      if (through) {
        killed = true;
        break;
      }
      const touched = hi >= zoneLow && lo <= zoneHigh;
      if (touched) {
        touchCount += 1;
        if (touchCount === 1) firstTouch = j;
        if (touchCount === 2) secondTouch = j;
        stats.touchedZones += 1;
      }
      if (touchCount > 0) {
        if (lo < extremeLow) extremeLow = lo;
        if (hi > extremeHigh) extremeHigh = hi;
      }
      const closeOut = side === "BUY" ? cl > zoneHigh : cl < zoneLow;
      if (closeOut && touchCount >= rule.requiredTouches) {
        confirmed = j;
        break;
      }
    }
    if (killed) {
      stats.droppedKilledBeforeConfirm += 1;
      continue;
    }
    if (confirmed < 0) {
      if (touchCount === 0) stats.droppedNoTouch += 1;
      else stats.droppedNoConfirm += 1;
      continue;
    }

    const c = confirmed;
    const entry = Number(bars[c].c);
    const lowExtreme = Math.min(zoneLow, Number.isFinite(extremeLow) ? extremeLow : zoneLow);
    const highExtreme = Math.max(zoneHigh, Number.isFinite(extremeHigh) ? extremeHigh : zoneHigh);
    const stop = side === "BUY" ? lowExtreme - stopBuffer : highExtreme + stopBuffer;
    const risk = Math.abs(entry - stop);
    if (!(risk > 0)) continue;
    const target = side === "BUY" ? entry + risk * rule.targetR : entry - risk * rule.targetR;

    setups.push({
      symbol,
      entryIndex: c,
      zoneEnd: e,
      at: new Date(bars[c].t).toISOString(),
      date: new Date(bars[c].t).toISOString().slice(0, 10),
      side,
      entry: Number(entry.toFixed(8)),
      stop: Number(stop.toFixed(8)),
      target: Number(target.toFixed(8)),
      risk: Number(risk.toFixed(8)),
      setup: {
        legStart: s,
        legEnd: e,
        legBars: leg.L,
        legMove: Number(leg.move.toFixed(8)),
        legRange: Number(leg.range.toFixed(8)),
        zoneLow: Number(zoneLow.toFixed(8)),
        zoneHigh: Number(zoneHigh.toFixed(8)),
        touchesBefore,
        touchCount,
        firstTouch,
        firstTouchAt: firstTouch >= 0 ? new Date(bars[firstTouch].t).toISOString() : null,
        secondTouch,
        secondTouchAt: secondTouch >= 0 ? new Date(bars[secondTouch].t).toISOString() : null,
        confirm: c,
        confirmAt: new Date(bars[c].t).toISOString(),
        originAt: new Date(origin.t).toISOString(),
        originO: Number(origin.o),
        originC: Number(origin.c),
      },
    });
    stats.candidates += 1;
  }
  return { setups, stats };
}

function resolveFixed(bars, entryIndex, trade, endIndex, costs, rule) {
  const entry = Number(trade.entry);
  const stop = Number(trade.stop);
  const target = Number(trade.target);
  const risk = Math.abs(entry - stop);
  if (!(risk > 0)) return { outcome: "open", r: 0, grossR: 0, bars: 0 };
  const buy = trade.side === "BUY";
  const spread = costs ? Math.max(0, Number(costs.spread) || 0) : 0;
  const half = spread / 2;
  const slippage = Math.min(costs ? Math.max(0, Number(costs.slippage) || 0) : 0, risk * 0.25);
  const perUnit = costs ? Number(costs.valuePerUnit) : 0;
  const commission = costs ? Number(costs.commissionPerLot) : 0;
  const commissionR = commission > 0 && perUnit > 0 ? commission / (risk * perUnit) : 0;
  const entryFill = buy ? entry + half + slippage : entry - half - slippage;

  const settled = (outcome, exit, priceR, j) => ({
    outcome,
    r: Number((((buy ? exit - entryFill : entryFill - exit) / risk) - commissionR).toFixed(3)),
    grossR: Number(priceR.toFixed(3)),
    bars: j - entryIndex,
  });

  let stopNow = stop;
  let moved = false;
  const beR = rule.breakEvenAtR == null ? null : Number(rule.breakEvenAtR);
  for (let j = entryIndex + 1; j <= endIndex; j++) {
    const b = bars[j];
    if (!b) break;
    if (beR != null && !moved) {
      const level = buy ? entry + risk * beR : entry - risk * beR;
      const hit = buy ? Number(b.h) >= level : Number(b.l) <= level;
      if (hit) {
        stopNow = entry;
        moved = true;
      }
    }
    if (buy) {
      if (Number(b.l) <= stopNow) {
        const gapped = Number(b.o) <= stopNow;
        const base = gapped ? Number(b.o) : stopNow;
        const exit = gapped ? base - half : base - half - slippage;
        return settled("loss", exit, (base - entry) / risk, j);
      }
      if (Number(b.h) >= target) {
        return settled("win", target - half, (target - entry) / risk, j);
      }
    } else {
      if (Number(b.h) >= stopNow) {
        const gapped = Number(b.o) >= stopNow;
        const base = gapped ? Number(b.o) : stopNow;
        const exit = gapped ? base + half : base + half + slippage;
        return settled("loss", exit, (entry - base) / risk, j);
      }
      if (Number(b.l) <= target) {
        return settled("win", target + half, (entry - target) / risk, j);
      }
    }
  }
  return { outcome: "open", r: 0, grossR: 0, bars: endIndex - entryIndex };
}

function selectAndResolve(setups, bars, costModel, rule) {
  const sorted = setups.slice().sort((a, b) => a.entryIndex - b.entryIndex || a.zoneEnd - b.zoneEnd);
  const trades = [];
  const usedDates = new Set();
  let openUntil = -1;
  let skippedOpen = 0;
  let skippedDate = 0;
  let skippedThin = 0;

  for (const s of sorted) {
    if (s.entryIndex <= openUntil) {
      skippedOpen += 1;
      continue;
    }
    if (usedDates.has(s.date)) {
      skippedDate += 1;
      continue;
    }
    if (s.risk < rule.minStopSpreads * costModel.spread) {
      skippedThin += 1;
      continue;
    }
    const endIndex = Math.min(s.entryIndex + rule.holdBars, bars.length - 1);
    const result = resolveFixed(bars, s.entryIndex, s, endIndex, costModel, rule);
    const expired = result.outcome === "open";
    const spreadR = Number((Number(costModel.spread) / s.risk).toFixed(4));
    const trade = {
      ...s,
      outcome: expired ? "expired" : result.outcome,
      r: expired ? 0 : result.r,
      grossR: expired ? 0 : result.grossR,
      barsHeld: result.bars,
      spreadR,
      commissionR: 0,
      totalCostR: spreadR,
    };
    trades.push(trade);
    usedDates.add(s.date);
    openUntil = expired ? s.entryIndex + rule.holdBars : s.entryIndex + result.bars;
  }
  return { trades, stats: { skippedOpen, skippedDate, skippedThin } };
}

module.exports = {
  RULES,
  RULE_V1,
  RULE_V2,
  SYMBOLS,
  PROFILES,
  BLOCKS,
  WARMUP,
  HOLD_BARS,
  MIN_STOP_SPREADS,
  PIP_BY_SYMBOL,
  atrSeries,
  emaSeries,
  costModelFor,
  tStat,
  summarise,
  generateSetups,
  selectAndResolve,
  resolveFixed,
};
