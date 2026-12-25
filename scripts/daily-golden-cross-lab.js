#!/usr/bin/env node
/**
 * Round 31 NASDAQ family 1: golden cross trend (v1, fixed before running).
 *
 * Rule set daily-golden-cross-v1 (daily bars, old data only):
 *   1. Signal on the daily close: SMA(50) above SMA(200) after being at or
 *      below it on the prior bar is an upward cross; SMA(50) below SMA(200)
 *      after being at or above it is a downward cross.
 *   2. Entry at the next daily open: BUY on an upward cross, SELL on a
 *      downward cross (mirror for shorts). If a position is open and the
 *      opposite cross happens, exit at the next open and enter the opposite
 *      side at that same open.
 *   3. Initial stop and trail distance = 2.0 x ATR(14 at cross signal) from
 *      entry with 4 x spread floor. No fixed target and no time exit.
 *   4. After each bar close the stop trails behind the best close since entry
 *      (highest close for BUY, lowest for SELL) and applies from the next bar.
 *      Gaps fill at the open. If a position survives to the last bar it is
 *      closed at the last close. One open trade at a time; fills carry half
 *      spread on entry and exit and adverse slippage 0.25 x spread.
 *
 * Old cached daily bars only; the lab round runner refuses any bar at or after
 * 2026-12-10T00:00:00Z. No live rule or setting moves.
 */
const brokerProfiles = require("../server/brokerprofiles");

const SYMBOLS = ["NASDAQ"];
const WARMUP = 210;

const RULE_V1 = Object.freeze({
  id: "daily-golden-cross-v1",
  fastSma: 50,
  slowSma: 200,
  atrPeriod: 14,
  stopAtr: 2.0,
  trailAtr: 2.0,
  minStopSpreads: 4,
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
  const smaFast = smaSeries(closes, rule.fastSma);
  const smaSlow = smaSeries(closes, rule.slowSma);
  const n = bars.length;
  const trades = [];
  const stats = { signalsSeen: 0 };
  const spread = costModel.spread;
  const half = spread / 2;

  let pos = null; // { side, entryIdx, entry, entryFill, risk, stop, bestClose, atr }
  let exitPending = null; // { reason } to execute at next open
  let entryPending = null; // { side, signalIdx, atr } to execute at next open

  function fillAdverse(side, base, slip) {
    return side === "BUY" ? base + half + slip : base - half - slip;
  }
  function fillExit(side, base, slip) {
    return side === "BUY" ? base - half - slip : base + half + slip;
  }
  function closeTrade(p, exitIdx, base, outcome) {
    const slip = Math.min(costModel.slippage, p.risk * 0.25);
    const exitFill = fillExit(p.side, base, slip);
    const buy = p.side === "BUY";
    const netR = buy ? (exitFill - p.entryFill) / p.risk : (p.entryFill - exitFill) / p.risk;
    const grossR = buy ? (base - p.entry) / p.risk : (p.entry - base) / p.risk;
    const r = Number(netR.toFixed(3));
    const g = Number(grossR.toFixed(3));
    trades.push({
      entryIndex: p.entryIdx,
      exitIndex: exitIdx,
      at: new Date(bars[p.entryIdx].t).toISOString(),
      side: p.side,
      entry: Number(p.entry.toFixed(8)),
      stop: Number((buy ? p.entry - p.risk : p.entry + p.risk).toFixed(8)),
      target: null,
      risk: Number(p.risk.toFixed(8)),
      outcome,
      r,
      grossR: g,
      bars: exitIdx - p.entryIdx + 1,
      spreadR: Number((spread / p.risk).toFixed(4)),
      commissionR: 0,
      totalCostR: Number((g - r).toFixed(4)),
      setup: p.setup,
    });
  }

  for (let b = WARMUP; b < n; b++) {
    // 1. Execute pending actions at this bar's open.
    if (exitPending && pos) {
      closeTrade(pos, b, Number(bars[b].o), exitPending.reason);
      pos = null;
    }
    exitPending = null;
    if (entryPending && !pos) {
      const base = Number(bars[b].o);
      const risk = Math.max(rule.stopAtr * entryPending.atr, rule.minStopSpreads * spread);
      const slip = Math.min(costModel.slippage, risk * 0.25);
      const entryFill = fillAdverse(entryPending.side, base, slip);
      pos = {
        side: entryPending.side,
        entryIdx: b,
        entry: base,
        entryFill,
        risk,
        stop: entryPending.side === "BUY" ? base - risk : base + risk,
        bestClose: base,
        trailDist: Math.max(rule.trailAtr * entryPending.atr, rule.minStopSpreads * spread),
        setup: {
          crossBar: entryPending.signalIdx,
          atr: Number(entryPending.atr.toFixed(8)),
        },
      };
    }
    entryPending = null;

    // 2. Intrabar stop check at this bar.
    if (pos) {
      const bar = bars[b];
      const hit = pos.side === "BUY" ? Number(bar.l) <= pos.stop : Number(bar.h) >= pos.stop;
      if (hit) {
        const gapped = pos.side === "BUY" ? Number(bar.o) <= pos.stop : Number(bar.o) >= pos.stop;
        const base = gapped ? Number(bar.o) : pos.stop;
        const buy = pos.side === "BUY";
        closeTrade(pos, b, base, base > pos.entry === buy ? "trail-win" : "trail-loss");
        pos = null;
      }
    }

    // 3. Close of bar: update trail and read cross signals.
    const fastOk = Number.isFinite(smaFast[b]) && Number.isFinite(smaSlow[b]);
    const prevOk = b > 0 && Number.isFinite(smaFast[b - 1]) && Number.isFinite(smaSlow[b - 1]);
    const crossUp = fastOk && prevOk && smaFast[b] > smaSlow[b] && smaFast[b - 1] <= smaSlow[b - 1];
    const crossDown = fastOk && prevOk && smaFast[b] < smaSlow[b] && smaFast[b - 1] >= smaSlow[b - 1];
    const crossSide = crossUp ? "BUY" : crossDown ? "SELL" : null;

    if (pos) {
      const c = Number(bars[b].c);
      pos.bestClose = pos.side === "BUY" ? Math.max(pos.bestClose, c) : Math.min(pos.bestClose, c);
      pos.stop =
        pos.side === "BUY"
          ? Math.max(pos.stop, pos.bestClose - pos.trailDist)
          : Math.min(pos.stop, pos.bestClose + pos.trailDist);
      if (crossSide && crossSide !== pos.side) {
        stats.signalsSeen += 1;
        exitPending = { reason: "cross" };
        // Mirror: also enter the opposite side at the same next open.
        if (b + 1 < n && atr[b] > 0) {
          entryPending = { side: crossSide, signalIdx: b, atr: atr[b], risk: rule.stopAtr * atr[b] };
        }
      }
    } else if (b + 1 < n && crossSide && atr[b] > 0) {
      stats.signalsSeen += 1;
      entryPending = { side: crossSide, signalIdx: b, atr: atr[b], risk: rule.stopAtr * atr[b] };
    }
  }

  // Close any position still open at the last bar close.
  if (pos) {
    const last = n - 1;
    closeTrade(pos, last, Number(bars[last].c), "end");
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
