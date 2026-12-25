#!/usr/bin/env node
/**
 * Round 28 BTC trailing-exit follow-up family (daily bars, old data only).
 *
 * Same rule as daily-ma-trend-trail:
 *   1. Regime (the gold rule, daily SMA(200) trend v2): BUY at the next daily
 *      open when close > SMA(200) and SMA(200) > SMA(200) 20 bars ago; SELL
 *      when close < SMA(200) and SMA(200) < SMA(200) 20 bars ago.
 *   2. Initial stop and trail distance: v1 = 2.0x ATR(14 at signal),
 *      v2 = 1.5x ATR(14 at signal), floor 4 x spread for both. No target.
 *   3. Stop trails behind the best close since entry and applies from the
 *      next bar. Gaps fill at the open. Safety time exit at the close of the
 *      100th daily bar after entry. One open trade at a time.
 *   4. Fills: half spread on entry and exit, adverse slippage 0.25 x spread.
 *
 * v1 is the test already run as Round 28 BTC trailing exit v1 (2.0x ATR,
 * 195 trades, +0.439R net, t 3.20, 3/3 blocks; both halves strong and positive
 * but 93 and 82 trades, under the 100-trade gate). v2 is the single change:
 * tighter 1.5x ATR stop and trail to take more trades per half.
 */
const base = require("./daily-ma-trend-trail-lab");

const SYMBOLS = ["BTCUSD"];
const WARMUP = base.WARMUP;
const RULE_V1 = base.RULE_V1;
const RULE_V2 = Object.freeze({
  ...base.RULE_V1,
  id: "daily-ma-trend-trail-btc-v2",
  stopAtr: 1.5,
  trailAtr: 1.5,
});
const RULES = { v1: RULE_V1, v2: RULE_V2 };

module.exports = {
  RULES,
  RULE_V1,
  RULE_V2,
  SYMBOLS,
  WARMUP,
  atrSeries: base.atrSeries,
  smaSeries: base.smaSeries,
  costModelFor: base.costModelFor,
  walkMarket: base.walkMarket,
};
