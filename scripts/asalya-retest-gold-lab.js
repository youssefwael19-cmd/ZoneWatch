#!/usr/bin/env node
/**
 * Round I: Asalya retest entry on gold (XAUUSD), targets 1R and 2R.
 *
 * Exact Round G v1 setup (sharp-move leg, single turn-candle body zone, 3
 * earlier body touches, one touch then a 15m close back out of the zone in the
 * trade direction, stop behind the zone and retest extreme plus 20 pips,
 * 4-spread thin-stop refusal, one trade per UTC date, 7-day hold), on the
 * 16-year XAUUSD 15m HistData series with Exness Standard costs only.
 * Gold pip = 0.10 USD, so 20 pips = 2.00 USD.
 *   v1: targetR 1
 *   v2: targetR 2
 */
const base = require("./asalya-retest-lab");

const RULE_V1 = Object.freeze({
  ...base.RULE_V1,
  id: "asalya-retest-gold-v1",
  targetR: 1,
  requiredTouches: 1,
});

const RULE_V2 = Object.freeze({
  ...base.RULE_V1,
  id: "asalya-retest-gold-v2",
  targetR: 2,
  requiredTouches: 1,
});

module.exports = {
  ...base,
  SYMBOLS: ["XAUUSD"],
  RULES: { v1: RULE_V1, v2: RULE_V2 },
  RULE_V1,
  RULE_V2,
};
