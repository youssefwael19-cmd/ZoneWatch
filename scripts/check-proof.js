/*
 * Fixed fixtures for the three statistics the page now reports:
 *   1. cost at close, gross against net, and "cost not recorded"
 *   2. the sample-size formula (n = 7.85 × (sd ÷ edge)²) and its edge cases
 *   3. the rule-freeze marker: a changed rule restarts the clean sample
 *   4. the false-discovery count of configurations tried
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "zw-proof-"));
process.env.STATE_DIR = tmp;
require("../server/stateDir").prepare();

const proof = require("../server/proof");
const journal = require("../server/journal");
const rulesample = require("../server/rulesample");
const experiments = require("../server/experiments");

let passed = 0;
let failed = 0;
function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(
    `${ok ? "PASS" : "FAIL"}  ${name} = ${JSON.stringify(actual)}${ok ? "" : "  expected " + JSON.stringify(expected)}`
  );
  if (ok) passed++;
  else failed++;
}
function near(name, actual, expected, tolerance) {
  const ok = Number.isFinite(Number(actual)) && Math.abs(Number(actual) - expected) <= tolerance;
  console.log(
    `${ok ? "PASS" : "FAIL"}  ${name} = ${actual}${ok ? "" : `  expected ${expected} ± ${tolerance}`}`
  );
  if (ok) passed++;
  else failed++;
}

/* ------------------------- 1. sample size ------------------------- */

check("standard deviation of two values", Number(proof.stdDev([1, -1]).toFixed(4)), 1.4142);
check("standard deviation of four values", Number(proof.stdDev([2, 2, -1, -1]).toFixed(4)), 1.7321);
// Edge cases: no sample, one value, identical values, a missing reading.
check("no values has no deviation", proof.stdDev([]), null);
check("one value has no deviation", proof.stdDev([1]), null);
check("identical values have zero deviation", proof.stdDev([1, 1, 1]), 0);
check("a missing reading is not zero", proof.stdDev([1, null, NaN, 1]), 0);

// The four worked examples from the brief: sd 1.5R.
near("+0.30R edge with 1.5R swings", proof.neededTrades({ edge: 0.3, sd: 1.5 }), 200, 0);
near("+0.20R edge with 1.5R swings", proof.neededTrades({ edge: 0.2, sd: 1.5 }), 440, 0);
near("+0.10R edge with 1.5R swings", proof.neededTrades({ edge: 0.1, sd: 1.5 }), 1770, 0);
near("+0.08R edge with 1.5R swings", proof.neededTrades({ edge: 0.08, sd: 1.5 }), 2760, 0);

// Edge cases of the formula itself.
check("a zero edge has no needed n", proof.neededTrades({ edge: 0, sd: 1.5 }), null);
check("a negative edge has no needed n", proof.neededTrades({ edge: -0.2, sd: 1.5 }), null);
check("no dispersion reading has no needed n", proof.neededTrades({ edge: 0.2, sd: null }), null);
check("zero dispersion needs no sample", proof.neededTrades({ edge: 0.2, sd: 0 }), 0);

const proofRow = proof.proofOf([{ r: 2 }, { r: -1 }], (x) => x.r);
check("proof block reads two results", proofRow.n, 2);
check("proof block mean", proofRow.meanR, 0.5);
check("proof block deviation", proofRow.sdR, 2.121);
check("proof block needed", proofRow.needed, 140);
check("proof block has enough", proofRow.enough, false);
check("one result has no proof", proof.proofOf([{ r: 1 }], (x) => x.r).needed, null);

/* ------------------------- 2. cost at close ------------------------- */

const recorded = (spreadR) => ({
  spreadR,
  spreadSource: "observed-at-entry",
  spreadRecorded: true,
  swapR: null,
  slippageR: null,
  swapRecorded: false,
  slippageRecorded: false,
  totalR: spreadR,
  recorded: true,
});
const modelled = () => ({
  spreadR: 0.1,
  spreadSource: "model-at-close",
  spreadRecorded: false,
  swapR: null,
  slippageR: null,
  swapRecorded: false,
  slippageRecorded: false,
  totalR: null,
  recorded: false,
});

const rows = [
  { id: "a", symbol: "EURUSD", side: "BUY", status: "sent", at: "2026-12-01T10:00:00Z", outcome: "win", rMultiple: 2, rNet: 1.9, costs: recorded(0.1) },
  { id: "b", symbol: "EURUSD", side: "SELL", status: "sent", at: "2026-12-01T11:00:00Z", outcome: "loss", rMultiple: -1, rNet: -1.1, costs: recorded(0.1) },
  { id: "c", symbol: "GBPUSD", side: "BUY", status: "sent", at: "2026-12-01T12:00:00Z", outcome: "win", rMultiple: 2, rNet: 1.8, costs: modelled() },
];
fs.writeFileSync(path.join(tmp, "journal.json"), JSON.stringify({ entries: rows }, null, 2));

const book = journal.costBook(rows);
check("cost book counts recorded rows", book.recordedN, 2);
check("cost book counts unrecorded rows", book.notRecordedN, 1);
check("cost book gross of recorded rows", book.grossR, 1);
check("cost book net of recorded rows", book.netR, 0.8);
check("cost book cost of recorded rows", book.costR, 0.2);
check("cost book does not charge the modelled row", book.parts.spread, 2);
check("cost book names missing swap rows", book.parts.swap, 0);
check("a modelled row has no recorded cost", journal.netRecordedOf(rows[2]), null);
check("a recorded row uses its own spread", journal.netRecordedOf(rows[1]), -1.1);

const s = journal.summary();
check("headline net R is unchanged", s.netR, 2.6);
check("headline gross R is unchanged", s.grossR, 3);
check("headline cost book travels with the summary", s.costs.recordedN, 2);
check("headline proof block exists", s.proof.n, 3);
check("headline proof has a needed n", Number.isFinite(s.proof.needed), true);
const market = (s.byMarket || []).find((r) => r.label === "EURUSD");
check("split keeps its own trades", market.n, 2);
check("split keeps existing net total", market.totalR, 0.8);
check("split keeps existing gross total", market.grossR, 1);
check("split carries recorded-cost net", market.netRecordedR, 0.8);
check("split counts recorded rows", market.recordedN, 2);
check("split counts unrecorded rows", market.notRecordedN, 0);
check("split carries its own needed n", Number.isFinite(market.needed), true);
check("split carries its own deviation", Number.isFinite(market.sdR), true);
const gbp = (s.byMarket || []).find((r) => r.label === "GBPUSD");
check("a split with no record says so", gbp.netRecordedR, null);
check("a split with no record is counted", gbp.notRecordedN, 1);

/* ---------------------- 3. rule-freeze marker ---------------------- */

fs.rmSync(path.join(tmp, "rulesample.json"), { force: true });
const t0 = Date.parse("2026-12-01T00:00:00Z");
const t1 = Date.parse("2026-12-02T00:00:00Z");
const t2 = Date.parse("2026-12-03T00:00:00Z");

let m1 = rulesample.track({ closed: 10, rules: { entry: 1, stop: 1, target: 2, sizing: 1 }, now: t0 });
check("first marker is a new sample", m1.changed, true);
check("first marker starts today", m1.sampleStartAt, new Date(t0).toISOString());
check("first marker has no rule change yet", m1.lastRuleChangeAt, null);
check("first marker holds no closes yet", m1.tradesSince, 0);

let m2 = rulesample.track({ closed: 14, rules: { entry: 1, stop: 1, target: 2, sizing: 1 }, now: t1 });
check("same rules keep the sample", m2.changed, false);
check("same rules count the new closes", m2.tradesSince, 4);
check("same rules keep the start date", m2.sampleStartAt, new Date(t0).toISOString());

let m3 = rulesample.track({ closed: 15, rules: { entry: 1, stop: 1.2, target: 2, sizing: 1 }, now: t2 });
check("a stop change restarts the sample", m3.changed, true);
check("a stop change resets the count", m3.tradesSince, 0);
check("a stop change sets the change date", m3.lastRuleChangeAt, new Date(t2).toISOString());
check("a stop change moves the start", m3.sampleStartAt, new Date(t2).toISOString());

let m4 = rulesample.track({ closed: 18, rules: { entry: 1, stop: 1.2, target: 2, sizing: 1 }, now: t2 + 1000 });
check("the new sample then accumulates", m4.tradesSince, 3);
check("the marker is on disk", fs.existsSync(path.join(tmp, "rulesample.json")), true);
const readOnly = rulesample.status({ closed: 18 });
check("status reads without writing", readOnly.tradesSince, 3);
check("the sealed hold-out is reported", readOnly.holdout.state, "open");

/* -------------------- 4. false discovery count -------------------- */

const d = experiments.report({ splits: 15, labCells: 9, labPassing: 1, promote: 1 });
check("every family is counted", d.configurations, 3388);
check("passing counts live proof only", d.passing, 2);
check("luck baseline is one in twenty", d.expectedByLuck, 169);
check("families are listed with a source", d.families.every((f) => f.source && f.count >= 0), true);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
