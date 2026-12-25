#!/usr/bin/env node
/**
 * Round 23: liquidity sweep, retest of the sweep zone, confirmation candle.
 * Rule taken from Youssef's hand trading, fixed as v1 before any test runs.
 *
 * Rule set v1 (sweep-retest-v1):
 *   1. Liquidity sweep: a 15m bar takes out the high or low of the 10 bars
 *      before it, then closes back inside the old range.
 *      BUY: bar low < swing low (lowest low of w-10..w-1) and close > swing low.
 *      SELL: bar high > swing high (highest high of w-10..w-1) and close < swing high.
 *   2. Zone: the swept level and the sweep wick.
 *      BUY: zone top = swing low, zone bottom = sweep bar low.
 *      SELL: zone bottom = swing high, zone top = sweep bar high.
 *   3. Retest: first bar r in w+1 .. w+20 whose range touches the zone.
 *   4. Confirmation: first bar c in r .. r+3 that closes in the trade direction
 *      and beyond the zone on the trade side.
 *      BUY: close > open and close > zone top. SELL: close < open and close < zone bottom.
 *      Entry at the confirmation bar close.
 *   5. Stop: behind the sweep extreme plus a 0.25 x ATR(14) buffer.
 *      BUY: sweep low - 0.25 ATR. SELL: sweep high + 0.25 ATR.
 *      Skip when the stop is thinner than 4 x spread.
 *   6. Target: 2R (two times the entry-to-stop risk). Hold 7 days (168 hours).
 *      One open trade at a time, 30-minute cooldown, live resolver and stop ladder.
 *
 * Data: old data only, every bar at or after 2026-12-10T00:00:00Z is cut by the
 * lab round runner before any test sees it. Nothing is written to the app ledger
 * and no live rule or setting moves.
 */
const strategies = require("../server/strategies");
const brokerProfiles = require("../server/brokerprofiles");

const SYMBOLS = ["XAUUSD", "NASDAQ", "BTCUSD"];
const WARMUP = 30;

// Rule set v1, fixed before running.
const RULE_V1 = Object.freeze({
  id: "sweep-retest-v1",
  swingLookback: 10,
  retestMaxBars: 20,
  confirmWindowBars: 4, // r .. r+3
  stopBufferAtr: 0.25,
  targetR: 2,
  holdHours: 168,
  minStopSpreads: 4,
  cooldownMinutes: 30,
});
const RULES = { v1: RULE_V1 };

/** Simple ATR(14) series, same definition as lab.atrAt. */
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

// NASDAQ has no broker table row; the lab measures it with the live cost model
// (spread 1.5, slippage 0.375, commission 0), same as the earlier rounds.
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

/**
 * Walk one market's 15m bars with rule set v1 and return the trades it takes.
 * One position at a time; a dropped setup does not take the slot.
 */
function walkMarket({ symbol, bars, atr, costModel, timeframe, rule }) {
  const minutes = timeframe === "1h" ? 60 : 15;
  const maxHoldBars = Math.ceil((rule.holdHours * 60) / minutes);
  const cooldownBars = Math.max(1, Math.ceil(rule.cooldownMinutes / minutes));
  const trades = [];
  let nextAllowed = WARMUP;
  const stats = { sweepsSeen: 0, droppedRetest: 0, droppedConfirm: 0, droppedThin: 0 };

  for (let w = WARMUP; w < bars.length - 1; w++) {
    if (w < nextAllowed) continue;
    const aW = atr[w];
    if (!(aW > 0)) continue;

    // 1. Liquidity sweep of the 10-bar swing extreme, close back inside.
    let swingLow = Infinity;
    let swingHigh = -Infinity;
    for (let k = w - rule.swingLookback; k <= w - 1; k++) {
      swingLow = Math.min(swingLow, Number(bars[k].l));
      swingHigh = Math.max(swingHigh, Number(bars[k].h));
    }
    if (!Number.isFinite(swingLow) || !Number.isFinite(swingHigh)) continue;
    const sb = bars[w];
    const sLow = Number(sb.l);
    const sHigh = Number(sb.h);
    const sClose = Number(sb.c);
    const buySweep = sLow < swingLow && sClose > swingLow;
    const sellSweep = sHigh > swingHigh && sClose < swingHigh;
    if (!buySweep && !sellSweep) continue;
    // A bar that sweeps both sides is ambiguous; skip it.
    if (buySweep && sellSweep) continue;
    stats.sweepsSeen += 1;

    const side = buySweep ? "BUY" : "SELL";
    // 2. Zone = swept level to sweep wick extreme.
    const zoneTop = buySweep ? swingLow : sHigh;
    const zoneBottom = buySweep ? sLow : swingHigh;

    // 3. Retest: first touch of the zone in w+1 .. w+20.
    let r = -1;
    const retestEnd = Math.min(w + rule.retestMaxBars, bars.length - 1);
    for (let j = w + 1; j <= retestEnd; j++) {
      const b = bars[j];
      const touched = Number(b.l) <= zoneTop && Number(b.h) >= zoneBottom;
      if (touched) {
        r = j;
        break;
      }
    }
    if (r < 0) {
      stats.droppedRetest += 1;
      continue;
    }

    // 4. Confirmation: first bar in r .. r+3 that closes with the trade side
    // beyond the zone.
    let c = -1;
    const confirmEnd = Math.min(r + rule.confirmWindowBars - 1, bars.length - 1);
    for (let j = r; j <= confirmEnd; j++) {
      const b = bars[j];
      const op = Number(b.o);
      const cl = Number(b.c);
      if (side === "BUY") {
        if (cl > op && cl > zoneTop) {
          c = j;
          break;
        }
      } else if (cl < op && cl < zoneBottom) {
        c = j;
        break;
      }
    }
    if (c < 0) {
      stats.droppedConfirm += 1;
      continue;
    }

    // 5. Stop behind the sweep, target at 2R.
    const aC = atr[c];
    if (!(aC > 0)) continue;
    const entry = Number(bars[c].c);
    const stop =
      side === "BUY" ? sLow - rule.stopBufferAtr * aC : sHigh + rule.stopBufferAtr * aC;
    const risk = Math.abs(entry - stop);
    if (!(risk > 0)) continue;
    if (risk < rule.minStopSpreads * costModel.spread) {
      stats.droppedThin += 1;
      continue;
    }
    const target =
      side === "BUY" ? entry + risk * rule.targetR : entry - risk * rule.targetR;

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
        sweep: w,
        swingLow: Number(swingLow.toFixed(8)),
        swingHigh: Number(swingHigh.toFixed(8)),
        zoneTop: Number(zoneTop.toFixed(8)),
        zoneBottom: Number(zoneBottom.toFixed(8)),
        retest: r,
        confirm: c,
        atr: Number(aC.toFixed(8)),
        retestBars: r - w,
        confirmOffset: c - r,
      },
    });

    const held = Math.max(1, Number(result.bars) || 1);
    const after = expired ? c + held : c + held + 1;
    nextAllowed = Math.max(after, w + cooldownBars);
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
