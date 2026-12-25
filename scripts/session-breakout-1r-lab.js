#!/usr/bin/env node
/**
 * Round 25 new family: session breakout with a 1R target (v1, fixed before running).
 * Same session range, entry, stop and windows as the Round 25 session-breakout v1
 * rule; the only change is the profit target: 1R instead of 2R.
 */
const base = require("./session-breakout-lab");

const RULE_V1 = Object.freeze({
  ...base.RULE_V1,
  id: "session-breakout-1r-v1",
  targetR: 1,
});
const RULES = { v1: RULE_V1 };

module.exports = {
  RULES,
  RULE_V1,
  SYMBOLS: base.SYMBOLS,
  WARMUP: base.WARMUP,
  atrSeries: base.atrSeries,
  costModelFor: base.costModelFor,
  walkMarket: base.walkMarket,
};
