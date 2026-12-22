#!/usr/bin/env node
/**
 * Round H: Asalya retest entry with larger targets (2R and 3R).
 *
 * This keeps the exact Round G v1 setup (sharp-move leg, single turn-candle
 * body zone, 3 earlier body touches, one touch then a 15m close back out of the
 * zone in the trade direction, stop behind the zone and retest extreme plus
 * 20 pips, 4-spread thin-stop refusal, one trade per UTC date, 7-day hold).
 * Only targetR changes:
 *   v1: targetR 2
 *   v2: targetR 3
 * The Asalya rule book requires at least 2:1 reward to risk.
 */
const base = require("./asalya-retest-lab");

const RULE_V1 = Object.freeze({
  ...base.RULE_V1,
  id: "asalya-retest-target-v1",
  targetR: 2,
  requiredTouches: 1,
});

const RULE_V2 = Object.freeze({
  ...base.RULE_V1,
  id: "asalya-retest-target-v2",
  targetR: 3,
  requiredTouches: 1,
});

module.exports = {
  ...base,
  RULES: { v1: RULE_V1, v2: RULE_V2 },
  RULE_V1,
  RULE_V2,
};
