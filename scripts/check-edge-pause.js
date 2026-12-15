#!/usr/bin/env node
/**
 * Checks for the edge pause.
 *
 * One rule decides whether a market takes new signals: paused when the fresh
 * Lab verdict says "no edge" and the net expectancy is negative; open again by
 * itself when a fresh test clears the unchanged gate. No stored list.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zw-edgepause-"));
process.env.STATE_DIR = dir;
require("../server/stateDir").prepare({ dir, root: dir });

const lab = require("../server/lab");
const locks = require("../server/locks");

let passed = 0;
let failed = 0;
function check(name, condition, detail) {
  const ok = Boolean(condition);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  " + JSON.stringify(detail)}`);
  if (ok) passed++;
  else failed++;
}

const noEdge = (expectancy, extra = {}) => ({
  symbol: "EURUSD",
  timeframe: "15m",
  at: "2026-12-15T10:16:16.000Z",
  oos: { n: 112, winrate: 32.1, expectancy },
  tStat: -1.18,
  positiveFolds: 1,
  tradable: false,
  verdict: `no edge — ${expectancy}R per trade net (needs above 0.08R); t-stat -1.18 (needs 2) (15m, net of modelled costs)`,
  ...extra,
});

// ---- the pause rule ------------------------------------------------------
const negative = lab.edgePauseOf(noEdge(-0.131));
check("no edge with negative expectancy pauses the market", negative.paused === true, negative);
check("the figure that paused it is kept", negative.expectancy === -0.131, negative);
check("the sample size is kept", negative.n === 112, negative);
check(
  "the reason names the figure and the reopen bar",
  /-0\.131R per trade net over 112 trades/.test(negative.reason) &&
    /0\.08R/.test(negative.reason) &&
    /t-stat 2/.test(negative.reason) &&
    /2 of 3 blocks/.test(negative.reason),
  negative.reason
);

check("no edge with positive expectancy is not paused", lab.edgePauseOf(noEdge(0.049)).paused === false);
check("no edge with zero expectancy is not paused", lab.edgePauseOf(noEdge(0)).paused === false);
check(
  "a passing fresh verdict is not paused (opens by itself)",
  lab.edgePauseOf({
    oos: { n: 140, winrate: 45, expectancy: 0.12 },
    tStat: 2.4,
    positiveFolds: 2,
    tradable: true,
    verdict: "edge: 45% win, 0.12R net",
  }).paused === false
);
check("a missing verdict is not paused by this rule", lab.edgePauseOf(null).paused === false);
check("a non-no-edge verdict is not paused", lab.edgePauseOf(noEdge(-0.2, { verdict: "pending" })).paused === false);

// ---- the lock card shows it plainly -------------------------------------
const row = locks.diagnoseMarket({
  symbol: "EURUSD",
  label: "EUR/USD",
  marketOpen: true,
  feedStale: false,
  newsActive: false,
  guardStop: false,
  labTradable: false,
  labVerdict: noEdge(-0.131).verdict,
  edgePause: negative,
  exploreAvailable: true,
});
const labLock = row.locks.find((l) => l.id === "lab");
check("the lab lock is held", labLock.state === "held", labLock);
check("the headline is the edge pause figure", /-0\.131R per trade net over 112 trades/.test(row.headline), row.headline);
check("the paused market is held overall", row.state === "held" && row.stoppedBy === "Strategy lab", row);
check("exploration cannot reopen a paused market", labLock.detail.indexOf("exploration") === -1, labLock.detail);

const openRow = locks.diagnoseMarket({
  symbol: "XAUUSD",
  label: "Gold",
  marketOpen: true,
  labTradable: false,
  labVerdict: noEdge(0.049).verdict,
  edgePause: lab.edgePauseOf(noEdge(0.049)),
  exploreAvailable: true,
});
check(
  "a positive no-edge market is still partly open for exploration",
  openRow.locks.find((l) => l.id === "lab").state === "partial",
  openRow.locks.find((l) => l.id === "lab")
);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
