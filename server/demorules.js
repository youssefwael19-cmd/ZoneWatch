/**
 * Demo-only rules that place real orders on the Exness demo account but are
 * NOT live rules.
 *
 * These rules are kept apart from server/liverule.js on purpose. Nothing here
 * is read by the live watcher, the live daily-rule engine or the /api/rules
 * live summary. The two entries below are executed by server/demotraders.js
 * through the same executor / TickerAll direct order path as the live rules,
 * with fixed 0.01-lot positions and no Discord posts.
 *
 * The test records are the fixed Round 11 and Round 12 results supplied for
 * these demo rules. They are shown in the Lab panel as demo-only evidence, not
 * as live-rule promotions.
 */

const GOLD_STRONG_DAY_SAMEDAY_V1 = Object.freeze({
  id: "gold-strong-day-break-sameday-v1",
  name: "Gold strong-day break, same day",
  symbol: "XAUUSD",
  side: "long only",
  timeframe: "15m entries; daily signal bars",
  demoOnly: true,
  shadowOnly: false,
  liveRule: false,
  placesOrders: true,
  status: "demo live-order rule — places real 0.01-lot orders on the Exness demo account, not live",
  tradingDay: "starts 22:00 UTC; daily bars grouped 22:00 UTC to 21:45 UTC",
  rules: {
    signal:
      "completed daily bar: close above the 200-day SMA of daily closes, close above the highest high of the previous 50 days, and body (close minus open) greater than 0.6 x daily ATR(14)",
    entry:
      "next trading day's open at 00:00 Cairo (22:00 UTC), or the first open minute when Exness gold is closed; the first bar of the new trading day is used when the 22:00 UTC bar is missing",
    stop: "0.45 x daily ATR(14) of the signal day",
    target: "0.6R",
    timeExit: "06:00 UTC 15m bar close if neither stop nor target is hit; never hold overnight",
    position: "fixed 0.01 lot (1 oz) on the Exness demo account via TickerAll direct orders",
    costs: "0.45 USD/oz round trip",
  },
  testRecord: {
    testedOn: "XAUUSD 15m, 2010-2025",
    costRoundTripUsdPerOz: 0.45,
    trades: 142,
    tradesPerYear: 8.9,
    expectancyR: 0.2595,
    winRatePct: 73.2,
    tStat: 6.96,
    blocks: [
      { block: 1, expectancyR: 0.11, tStat: 1.73, positive: true },
      { block: 2, expectancyR: 0.29, tStat: 4.68, positive: true },
      { block: 3, expectancyR: 0.38, tStat: 6.29, positive: true },
    ],
    positiveBlocks: 3,
    maxDrawdownR: -3.2,
    totalR: 36.8,
    deflatedSharpe: 0.9962,
    trials: 993,
    dsrGate: 0.95,
    exits: { target: 90, time: 48, stop: 4 },
    gate: "passes all gates; kept as a demo-only order rule, not promoted to live",
  },
  note:
    "Separate from the live rules XAUUSD daily-ma-trend-v2, BTCUSD daily-breakout-trail-v1 and NASDAQ nasdaq-daily-momentum-300-v1. Demo orders only; live rules are unchanged.",
});

const GOLD_EVERYDAY_DRIFT_V1 = Object.freeze({
  id: "gold-everyday-drift-v1",
  name: "Gold everyday drift",
  symbol: "XAUUSD",
  side: "long only",
  timeframe: "daily schedule; 15m bars for the optional filter",
  demoOnly: true,
  shadowOnly: false,
  liveRule: false,
  placesOrders: true,
  status: "demo live-order rule — places real 0.01-lot orders on the Exness demo account, not live",
  tradingDay: "starts 22:00 UTC (00:00 Cairo)",
  rules: {
    signal: "none — every trading day, no indicators",
    entry:
      "market buy at 00:00 Cairo (22:00 UTC) every trading day; wait for the first open minute when Exness gold is closed",
    exit:
      "normal exit: close at 05:00 Cairo (03:00 UTC) the same day; no overnight hold; if the close fails, the force-close guard retries on the next cycle",
    stop:
      "no price stop; disaster cap closes the position early only before 03:00 UTC if the loss reaches 12% of the $1,000 tested account ($120 at 0.01 lot)",
    target: "none",
    position: "fixed 0.01 lot (1 oz) on the Exness demo account via TickerAll direct orders",
    costs: "0.22 USD/oz round trip",
    filter:
      "optional setting, off by default: skip a day when the prior 40 days' average 22:00 to 03:00 move is negative",
  },
  testRecord: {
    testedOn: "XAUUSD 2010-2025",
    costRoundTripUsdPerOz: 0.22,
    plain: {
      trades: 3814,
      usdPerOz: 0.542,
      tStat: 5.01,
    },
    filtered: {
      trades: 2837,
      usdPerOz: 0.738,
      tStat: 5.54,
      winRatePct: 55.0,
      maxDrawdownUsd: -184,
      deflatedSharpe: 0.991,
    },
    // Flat aliases so existing panel code can show the headline record too.
    trades: 3814,
    usdPerOz: 0.542,
    tStat: 5.01,
    winRatePct: 55.0,
    maxDrawdownUsd: -184,
    deflatedSharpe: 0.991,
    gate: "kept as a demo-only order rule, not promoted to live",
  },
  note:
    "Separate from the live rules XAUUSD daily-ma-trend-v2, BTCUSD daily-breakout-trail-v1 and NASDAQ nasdaq-daily-momentum-300-v1. Has no price stop; a disaster cap closes it early only if the loss reaches $120 (12% of $1,000) before the normal 03:00 UTC force close. Live rules are unchanged.",
});

function list() {
  return [
    {
      ...GOLD_STRONG_DAY_SAMEDAY_V1,
      rules: { ...GOLD_STRONG_DAY_SAMEDAY_V1.rules },
      testRecord: {
        ...GOLD_STRONG_DAY_SAMEDAY_V1.testRecord,
        blocks: GOLD_STRONG_DAY_SAMEDAY_V1.testRecord.blocks.map((b) => ({ ...b })),
        exits: { ...GOLD_STRONG_DAY_SAMEDAY_V1.testRecord.exits },
      },
    },
    {
      ...GOLD_EVERYDAY_DRIFT_V1,
      rules: { ...GOLD_EVERYDAY_DRIFT_V1.rules },
      testRecord: {
        ...GOLD_EVERYDAY_DRIFT_V1.testRecord,
        plain: { ...GOLD_EVERYDAY_DRIFT_V1.testRecord.plain },
        filtered: { ...GOLD_EVERYDAY_DRIFT_V1.testRecord.filtered },
      },
    },
  ];
}

module.exports = {
  GOLD_STRONG_DAY_SAMEDAY_V1,
  GOLD_EVERYDAY_DRIFT_V1,
  list,
};
