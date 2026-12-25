#!/usr/bin/env node
/**
 * Round 30 NASDAQ family: Turtle-style channel trend with a slower 70-day
 * entry channel (v1, fixed before running).
 *
 * Rule set daily-turtle-70-v1 (daily bars, old data only):
 *   1. Signal on the daily close: BUY when close is above the highest high
 *      of the prior 70 daily bars (bars i-70..i-1) and above SMA(200); SELL
 *      when close is below the lowest low of the prior 70 daily bars and
 *      below SMA(200).
 *   2. Entry at the open of the next daily bar (no same-bar fill).
 *   3. Stop = 2.0 x ATR(14 at signal) from entry with 4 x spread floor.
 *      No fixed target.
 *   4. Channel exit: at each daily close, if the close is below the lowest
 *      low of the prior 20 daily bars (long), or above the highest high of
 *      the prior 20 daily bars (short), exit at the next daily open.
 *   5. Safety time exit at the close of the 60th daily bar after entry.
 *      One open trade at a time. Gaps fill at the open. Fills: half spread on
 *      entry and exit, adverse slippage 0.25 x spread. No pyramiding.
 *
 * Same engine as the Round 29 Turtle channel rule; v1 here changes only the
 * entry channel length from 55 to 70 days.
 */
const base = require("./daily-turtle-channel-lab");

const SYMBOLS = base.SYMBOLS;
const WARMUP = base.WARMUP;
const RULE_V1 = Object.freeze({
  ...base.RULE_V1,
  id: "daily-turtle-70-v1",
  entryLookback: 70,
});
// Version 2 (second and last version): one change only from v1 — the entry
// channel moves from 70 to 40 daily bars. Everything else stays v1.
const RULE_V2 = Object.freeze({
  ...RULE_V1,
  id: "daily-turtle-70-v2",
  entryLookback: 40,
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
