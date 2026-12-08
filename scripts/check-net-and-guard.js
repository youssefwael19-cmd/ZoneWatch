/*
 * Scratch check, not part of the app: does the journal report net R, price an
 * expiry at the market, split the book by lane and by correlated overlap, and
 * does the spread guard only fire on a live wide quote?
 *
 * Everything is built in a temporary state folder through the app's own write
 * paths, so no live ledger is read or written.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zw-net-"));
process.env.STATE_DIR = dir;
require("../server/stateDir").prepare({ dir, root: dir });

const tracker = require("../server/signaltracker");
const journal = require("../server/journal");
const costs = require("../server/costs");

let passed = 0;
let failed = 0;
function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name} = ${JSON.stringify(actual)}${ok ? "" : "  expected " + JSON.stringify(expected)}`);
  if (ok) passed++;
  else failed++;
}

// ---- spread guard -------------------------------------------------------
const liveWide = { EURUSD: { price: 0.00048, at: new Date().toISOString() } };
const wide = costs.spreadGuard({ symbol: "EURUSD", config: {}, live: liveWide });
check("guard blocks a 4x live quote", [wide.blocked, wide.ratio, wide.maxMultiple], [true, 4, 3]);
const quiet = costs.spreadGuard({ symbol: "EURUSD", config: {}, live: { EURUSD: { price: 0.00013, at: new Date().toISOString() } } });
check("guard passes a normal live quote", [quiet.blocked, quiet.ratio], [false, 1.08]);
check("guard stays quiet with no live reading", costs.spreadGuard({ symbol: "EURUSD", config: {}, live: {} }).blocked, false);
check(
  "guard can be switched off",
  costs.spreadGuard({ symbol: "EURUSD", config: { spreadGuard: { enabled: false } }, live: liveWide }).blocked,
  false
);

// ---- expiry is priced at the market -------------------------------------
const t0 = Date.UTC(2026, 0, 5, 10, 0, 0);
tracker.add({
  symbol: "EURUSD",
  side: "BUY",
  price: 100,
  entry: 100,
  stop: 90,
  target: 120,
  confidence: "signal",
  riskReward: 2,
  at: new Date(t0).toISOString(),
  zone: { low: 99, high: 101, type: "demand" },
});
// Half an R of open profit, never touching stop or target, and a day later.
const expired = tracker.update(new Map([["EURUSD", 105]]), t0 + 25 * 60 * 60 * 1000, {});
const row = expired.resolved[0];
check("expiry resolves as expired", row && row.outcome, "expired");
check("expiry books the half R it was worth", row && row.rMultiple, 0.5);
check("expiry is marked to market", row && row.markedToMarket, true);
check("expiry pays the spread", row && row.rNet, 0.5 - row.costR);
check("expiry keeps its R across a reload", tracker.load().history.find((h) => h.id === row.id).rMultiple, 0.5);

// ---- journal: net headline, lanes, overlap -------------------------------
const at = (minutes) => new Date(t0 + minutes * 60000).toISOString();
function sig(symbol, side, minutes, zone, extra = {}) {
  return {
    symbol,
    side,
    entry: 100,
    stop: 90,
    target: 120,
    at: at(minutes),
    zone,
    confidence: "signal",
    ...extra,
  };
}
const eur = sig("EURUSD", "BUY", 0, { low: 99, high: 101 });
const gbp = sig("GBPUSD", "SELL", 30, { low: 101, high: 103 }, { proofSource: "live", riskMultiplier: 0.5 });
const xau = sig("XAUUSD", "BUY", 120, { low: 1999, high: 2001 }, { proofSource: "exploration", riskMultiplier: 0.25 });
journal.record(eur, { status: "sent", regime: "trending" });
journal.record(gbp, { status: "sent", regime: "trending" });
journal.record(xau, { status: "sent", regime: "ranging-quiet" });

journal.resolve([
  { id: [eur.symbol, eur.side, 99, 101, eur.at].join("|"), outcome: "win", rMultiple: 2, rNet: 1.8, costR: 0.2, closedAt: at(60), heldMinutes: 60 },
  { id: [gbp.symbol, gbp.side, 101, 103, gbp.at].join("|"), outcome: "loss", rMultiple: -1, rNet: -1.1, costR: 0.1, closedAt: at(90), heldMinutes: 60 },
  { id: [xau.symbol, xau.side, 1999, 2001, xau.at].join("|"), outcome: "breakeven", rMultiple: 0, rNet: -0.02, costR: 0.02, closedAt: at(180), heldMinutes: 60 },
]);

const s = journal.summary();
check("headline expectancy is net", s.expectancy, 0.23);
check("gross expectancy is kept beside it", s.expectancyGross, 0.33);
check("net total", s.netR, 0.68);
check("cost total", s.costR, 0.32);
const lane = (label) => (s.byLane.find((r) => r.label === label) || {});
check("live lane is a half-size lane", [lane("live evidence (half size)").n, lane("live evidence (half size)").expectancy], [1, -1.1]);
check("exploration lane is scored apart", lane("exploration (quarter size, not proof)").n, 1);
check("full-size lane holds the plain trade", lane("full size").n, 1);
const laneMarket = (label) => (s.byLaneMarket.find((r) => r.label === label) || {});
check(
  "the lane is attributed to its market",
  laneMarket("XAUUSD · exploration (quarter size, not proof)").n,
  1
);
check("a full-size trade keeps its lane in that table", laneMarket("EURUSD · full size").n, 1);
const stops = (label) => (s.byStopSpreads.find((r) => r.label === label) || {});
check(
  "a ten-point stop on a 1.2-pip spread is a 16+ spread stop",
  [stops("stop 16+ spreads").n, stops("stop under 6 spreads").n || 0],
  [3, 0]
);

const overlap = (label) => (s.byConcurrency.find((r) => r.label === label) || {});
check("both correlated trades are counted as overlap", overlap("overlapped a correlated slot").n, 2);
check("the gold trade stands alone", overlap("sole position").n, 1);

console.log(`\n${passed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
