#!/usr/bin/env node
/**
 * Round 28 family 1: weekly trend filter (v1, fixed before running).
 *
 * Rule set daily-weekly-trend-v1 (daily entries, old data only):
 *   1. Weekly candles are built from the daily bars grouped by UTC week
 *      (Monday 00:00 UTC start). At each daily close, only completed prior
 *      weeks are used (no look-ahead into the current week).
 *   2. Regime: last completed weekly close above its weekly SMA(30) is up;
 *      below is down.
 *   3. At each daily close while no trade is open: BUY at the next daily open
 *      in an up regime; SELL at the next daily open in a down regime.
 *   4. Stop = 2.0 x daily ATR(14) from entry, floor 4 x spread. Target = 2R.
 *      Time exit at the close of the 20th daily bar after entry. One open
 *      trade at a time, live resolver and stop ladder, no pyramiding.
 *
 * Old cached daily bars only; the lab round runner refuses any bar at or after
 * 2026-12-10T00:00:00Z. No live rule or setting moves.
 */
const strategies = require("../server/strategies");
const brokerProfiles = require("../server/brokerprofiles");

const SYMBOLS = ["NASDAQ", "BTCUSD"];
const WARMUP = 160;

const RULE_V1 = Object.freeze({
  id: "daily-weekly-trend-v1",
  weeklySmaPeriod: 30,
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

function weekStartMs(t) {
  const d = new Date(t);
  const day = (d.getUTCDay() + 6) % 7; // Monday = 0
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day);
}

/** Completed weekly closes keyed by week start; close = last daily close in the week. */
function weeklyCloses(bars) {
  const out = [];
  for (const b of bars) {
    const ws = weekStartMs(Number(b.t));
    if (!out.length || out[out.length - 1].weekStart !== ws) {
      out.push({ weekStart: ws, close: Number(b.c) });
    } else {
      out[out.length - 1].close = Number(b.c);
    }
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
  const weeks = weeklyCloses(bars);
  const n = bars.length;
  const trades = [];
  let nextAllowed = WARMUP;
  const stats = { signalsSeen: 0 };
  let weekPtr = 0;
  const closes = [];
  let smaSum = 0;

  for (let i = Math.max(WARMUP, rule.weeklySmaPeriod * 5); i < n - rule.maxHoldBars - 2; i++) {
    if (i < nextAllowed) continue;
    const a = atr[i];
    if (!(a > 0)) continue;
    const curWeek = weekStartMs(Number(bars[i].t));
    // Add only weeks that finished strictly before the current week.
    while (weekPtr < weeks.length && weeks[weekPtr].weekStart < curWeek) {
      const c = weeks[weekPtr].close;
      closes.push(c);
      smaSum += c;
      if (closes.length > rule.weeklySmaPeriod) smaSum -= closes[closes.length - rule.weeklySmaPeriod - 1];
      weekPtr += 1;
    }
    if (closes.length < rule.weeklySmaPeriod) continue;
    const sma = smaSum / rule.weeklySmaPeriod;
    const wClose = closes[closes.length - 1];
    const side = wClose > sma ? "BUY" : wClose < sma ? "SELL" : null;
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
        weeklyClose: Number(wClose.toFixed(8)),
        weeklySma30: Number(sma.toFixed(8)),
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
  costModelFor,
  walkMarket,
};
