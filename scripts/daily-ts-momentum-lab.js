#!/usr/bin/env node
/**
 * Round 31 NASDAQ family 3: time-series momentum (v1, fixed before running).
 *
 * Rule set daily-ts-momentum-v1 (daily bars, old data only):
 *   1. Check once a day at the daily close: close above the close 126 days
 *      ago = long regime; close below it = short regime.
 *   2. While flat, enter at the next daily open in the direction of the
 *      regime (BUY in the long regime, SELL in the short regime).
 *   3. Exit at the next daily open when the close crosses to the other side
 *      of the close 126 days ago (long exits when close < close 126 days ago;
 *      short exits when close > close 126 days ago). The rule is checked once
 *      a day. If a position is stopped out, a trade can re-enter on a later
 *      day while the regime stays the same.
 *   4. Initial stop and trail distance = 2.0 x ATR(14 at signal) from entry
 *      with 4 x spread floor for the stop; trailing exit at 3.0 x ATR(14 at
 *      signal) behind the best close since entry (highest close for BUY,
 *      lowest for SELL) applied from the next bar. No fixed target and no
 *      time exit; an open position at the last bar closes at the last close.
 *   5. One open trade at a time. Gaps fill at the open. Fills: half spread on
 *      entry and exit, adverse slippage 0.25 x spread. No pyramiding.
 *
 * Old cached daily bars only; the lab round runner refuses any bar at or after
 * 2026-12-10T00:00:00Z. No live rule or setting moves.
 */
const brokerProfiles = require("../server/brokerprofiles");

const SYMBOLS = ["NASDAQ"];
const WARMUP = 210;

const RULE_V1 = Object.freeze({
  id: "daily-ts-momentum-v1",
  lookback: 126,
  atrPeriod: 14,
  stopAtr: 2.0,
  trailAtr: 3.0,
  minStopSpreads: 4,
});
// Version 2 (second and last version): one change only from v1 — the
// time-series lookback moves from 126 to 250 daily bars.
const RULE_V2 = Object.freeze({
  ...RULE_V1,
  id: "daily-ts-momentum-v2",
  lookback: 250,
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
  const n = bars.length;
  const trades = [];
  const stats = { signalsSeen: 0 };
  const spread = costModel.spread;
  const half = spread / 2;

  let pos = null;
  let exitPending = null;
  let entryPending = null;

  function record(p, exitIdx, base, outcome) {
    const buy = p.side === "BUY";
    const exitFill = buy ? base - half - p.exitSlip : base + half + p.exitSlip;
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
      setup: {
        refClose: Number(p.refClose.toFixed(8)),
        atr: Number(p.atr.toFixed(8)),
      },
    });
  }

  for (let b = WARMUP; b < n; b++) {
    // 1. Open: execute pending exit then pending entry.
    if (exitPending && pos) {
      record(pos, b, Number(bars[b].o), exitPending);
      pos = null;
    }
    exitPending = null;
    if (entryPending && !pos) {
      const base = Number(bars[b].o);
      const slip = Math.min(costModel.slippage, entryPending.risk * 0.25);
      const entryFill =
        entryPending.side === "BUY" ? base + half + slip : base - half - slip;
      pos = {
        side: entryPending.side,
        entryIdx: b,
        entry: base,
        entryFill,
        risk: entryPending.risk,
        exitSlip: slip,
        stop:
          entryPending.side === "BUY"
            ? base - entryPending.risk
            : base + entryPending.risk,
        bestClose: base,
        trailDist: entryPending.trailDist,
        atr: entryPending.atr,
        refClose: entryPending.refClose,
      };
      entryPending = null;
    }

    // 2. Intrabar stop check.
    if (pos) {
      const bar = bars[b];
      const buy = pos.side === "BUY";
      const hit = buy ? Number(bar.l) <= pos.stop : Number(bar.h) >= pos.stop;
      if (hit) {
        const gapped = buy ? Number(bar.o) <= pos.stop : Number(bar.o) >= pos.stop;
        const base = gapped ? Number(bar.o) : pos.stop;
        record(pos, b, base, base > pos.entry === buy ? "trail-win" : "trail-loss");
        pos = null;
      }
    }

    // 3. Close of bar: update trail; read the daily regime; exit crosses.
    const c = Number(closes[b]);
    let regimeSide = null;
    if (b >= rule.lookback) {
      const ref = Number(closes[b - rule.lookback]);
      if (c > ref) regimeSide = "BUY";
      else if (c < ref) regimeSide = "SELL";
    }
    if (pos) {
      pos.bestClose = pos.side === "BUY" ? Math.max(pos.bestClose, c) : Math.min(pos.bestClose, c);
      pos.stop =
        pos.side === "BUY"
          ? Math.max(pos.stop, pos.bestClose - pos.trailDist)
          : Math.min(pos.stop, pos.bestClose + pos.trailDist);
      const against =
        (pos.side === "BUY" && regimeSide === "SELL") ||
        (pos.side === "SELL" && regimeSide === "BUY");
      if (against) exitPending = "regime";
    } else if (regimeSide && b + 1 < n && atr[b] > 0) {
      // Fresh entry only if not exiting at this close.
      stats.signalsSeen += 1;
      const risk = Math.max(rule.stopAtr * atr[b], rule.minStopSpreads * spread);
      entryPending = {
        side: regimeSide,
        risk,
        trailDist: Math.max(rule.trailAtr * atr[b], rule.minStopSpreads * spread),
        atr: atr[b],
        refClose: Number(closes[b - rule.lookback]),
      };
    }
  }

  if (pos) {
    const last = n - 1;
    record(pos, last, Number(bars[last].c), "end");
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
