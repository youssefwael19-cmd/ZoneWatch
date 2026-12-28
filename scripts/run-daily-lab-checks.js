#!/usr/bin/env node
/**
 * Re-run the lab's coin-flip, sensitivity and kill-switch checks for the three
 * live daily rules on their own daily engines and data, then print the stored
 * per-check evidence. Lab only: no live rule, size, risk or trading path moves.
 */
const path = require("path");
const root = path.resolve(__dirname, "..");
process.env.STATE_DIR = process.env.STATE_DIR || root;
require("../server/stateDir").prepare({ dir: process.env.STATE_DIR, root });

const lab = require("../server/lab");

const summary = lab.summary();
let failed = 0;
for (const symbol of ["XAUUSD", "BTCUSD", "NASDAQ"]) {
  const row = summary.results[symbol];
  if (!row || row.timeframe !== "1d" || !row.tests) {
    console.error(`FAIL ${symbol}: no daily result`);
    failed += 1;
    continue;
  }
  const checks = ["coinFlip", "sensitivity", "killSwitch"].map((k) => row.tests[k]);
  const good = checks.every(
    (c) =>
      c &&
      c.timeframe === "1d" &&
      c.ruleId === row.ruleId &&
      c.trades === row.oos.n &&
      c.dataStart &&
      c.dataEnd &&
      c.ranAt &&
      c.settings
  );
  console.log(
    JSON.stringify(
      {
        symbol,
        ruleId: row.ruleId,
        timeframe: row.timeframe,
        trades: row.oos.n,
        netR: row.oos.expectancy,
        tStat: row.tStat,
        dataStart: row.dataStart,
        dataEnd: row.dataEnd,
        coinFlip: {
          ruleId: row.tests.coinFlip.ruleId,
          trades: row.tests.coinFlip.trades,
          matchOrBeat: `${row.tests.coinFlip.matchOrBeatNetR}/${row.tests.coinFlip.runs}`,
          dataStart: row.tests.coinFlip.dataStart,
          dataEnd: row.tests.coinFlip.dataEnd,
          ranAt: row.tests.coinFlip.ranAt,
        },
        sensitivity: {
          ruleId: row.tests.sensitivity.ruleId,
          trades: row.tests.sensitivity.trades,
          worstNetR: row.tests.sensitivity.worstNetR,
          aboveGate: `${row.tests.sensitivity.aboveGate}/${row.tests.sensitivity.runs}`,
          dataStart: row.tests.sensitivity.dataStart,
          dataEnd: row.tests.sensitivity.dataEnd,
          ranAt: row.tests.sensitivity.ranAt,
        },
        killSwitch: {
          ruleId: row.tests.killSwitch.ruleId,
          trades: row.tests.killSwitch.trades,
          worstDrawdownR: row.tests.killSwitch.worstDrawdownR,
          thresholdPct: row.tests.killSwitch.thresholdPct,
          dataStart: row.tests.killSwitch.dataStart,
          dataEnd: row.tests.killSwitch.dataEnd,
          ranAt: row.tests.killSwitch.ranAt,
        },
        checksStored: good,
      },
      null,
      2
    )
  );
  if (!good) failed += 1;
}
process.exit(failed ? 1 : 0);
