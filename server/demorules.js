/**
 * Demo-only rules that are NOT live rules.
 *
 * These rules are kept apart from server/liverule.js on purpose. Nothing here
 * is read by the live watcher, the executor, the daily-rule engine or the
 * /api/rules live summary. A rule listed here runs only in shadow/grading mode:
 * it logs its signals and paper trades, and it never places an order, never
 * posts to Discord and never changes an existing live rule.
 *
 * The lab record below is the fixed result supplied for Round 11. It is shown
 * in the Lab panel as demo-only evidence, not as a live-rule promotion.
 */

const GOLD_STRONG_DAY_SAMEDAY_V1 = Object.freeze({
  id: "gold-strong-day-break-sameday-v1",
  name: "Gold strong-day break, same day",
  symbol: "XAUUSD",
  side: "long only",
  timeframe: "15m entries; daily signal bars",
  demoOnly: true,
  shadowOnly: true,
  liveRule: false,
  placesOrders: false,
  status: "demo shadow / grading mode — logs signals and trades, no orders",
  tradingDay: "starts 22:00 UTC; daily bars grouped 22:00 UTC to 21:45 UTC",
  rules: {
    signal:
      "completed daily bar: close above the 200-day SMA of daily closes, close above the highest high of the previous 50 days, and body (close minus open) greater than 0.6 x daily ATR(14)",
    entry: "next trading day's open = 22:00 UTC 15m bar open",
    stop: "0.45 x daily ATR(14) of the signal day",
    target: "0.6R",
    timeExit: "06:00 UTC 15m bar close if neither stop nor target is hit; never hold overnight",
    position: "0.01 lot (1 oz) on the Exness demo; risk percent logged, trades not refused",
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
    gate: "passes all gates; kept as demo-only shadow rule, not promoted to live",
  },
  note:
    "Separate from the live rules XAUUSD daily-ma-trend-v2, BTCUSD daily-breakout-trail-v1 and NASDAQ nasdaq-daily-momentum-300-v1. This rule logs only; live rules are unchanged.",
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
  ];
}

module.exports = {
  GOLD_STRONG_DAY_SAMEDAY_V1,
  list,
};
