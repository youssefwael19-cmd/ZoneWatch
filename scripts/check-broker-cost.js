/*
 * Fixed fixtures for the broker cost model.
 *
 * The trades in this app are simulated, so a cost comes from each broker's
 * published average spread. These checks answer the five questions the feature
 * promises: does the table look up the right number, is a market without a
 * published figure marked estimated, does a new trade get the model's cost, does
 * None leave it not recorded, and does the modelled net match hand arithmetic?
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zw-brokercost-"));
process.env.STATE_DIR = dir;
require("../server/stateDir").prepare({ dir, root: dir });

const broker = require("../server/brokerprofiles");
const tracker = require("../server/signaltracker");
const journal = require("../server/journal");
const settings = require("../server/settings");
const stateFiles = require("../server/stateFiles");

let passed = 0;
let failed = 0;
function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name} = ${JSON.stringify(actual)}${ok ? "" : "  expected " + JSON.stringify(expected)}`);
  if (ok) passed++;
  else failed++;
}
function checkThat(name, condition, detail) {
  console.log(`${condition ? "PASS" : "FAIL"}  ${name}${condition ? "" : "  " + JSON.stringify(detail)}`);
  if (condition) passed++;
  else failed++;
}

// ---- 1. the published table, looked up by broker and market --------------
check("Exness EURUSD published average", broker.spreadFor("exness-standard", "EURUSD").units, 0.00008);
check("Exness gold published average", broker.spreadFor("exness-standard", "XAUUSD").units, 0.22);
check("Exness silver published average", broker.spreadFor("exness-standard", "XAGUSD").units, 0.017);
check("Exness bitcoin published average", broker.spreadFor("exness-standard", "BTCUSD").units, 6.4);
check("Exness yen pair uses a 0.01 pip", broker.spreadFor("exness-standard", "USDJPY").units, 0.011);
check("JustMarkets gold published average", broker.spreadFor("justmarkets-standard", "XAUUSD").units, 0.3);
check("JustMarkets EURUSD published average", broker.spreadFor("justmarkets-standard", "EURUSD").units, 0.00008);
check("every row names its source", broker.spreadFor("exness-standard", "EURUSD").source.includes("Exness"), true);
check("every row names the date checked", broker.spreadFor("exness-standard", "EURUSD").checkedAt, "2026-12-12");
check("a published row is not estimated", broker.spreadFor("exness-standard", "EURUSD").estimated, false);
check("no model returns no spread", broker.spreadFor("none", "EURUSD"), null);
check("a market with no published figure is unknown", broker.spreadFor("exness-standard", "NASDAQ"), null);

// ---- 2. no published figure falls back to the worst, marked estimated ----
const aud = broker.spreadFor("justmarkets-standard", "AUDUSD");
check("JustMarkets AUDUSD falls back to the worst published figure", aud.units, 0.00009);
check("and that fallback is marked estimated", aud.estimated, true);
checkThat("and says why it is an estimate", /no average/.test(aud.note || ""), aud);
const jpy = broker.spreadFor("justmarkets-standard", "GBPJPY");
check("JustMarkets GBPJPY fallback", [jpy.units, jpy.estimated], [0.02, true]);
// The removed broker must be gone, and an old saved choice must read as Exness.
check("only the two brokers and None are offered", broker.KEYS, ["exness-standard", "justmarkets-standard", "none"]);
check("a removed broker has no table", broker.spreadFor("vcg-standard", "XAUUSD").profile, "exness-standard");
check("a removed broker reads as the default", broker.normalise("vcg-standard"), "exness-standard");
const removed = broker.info("vcg-standard");
check("and is shown as Exness, not by name", [removed.key, removed.label], ["exness-standard", "Exness Standard"]);
const jmInfo = broker.info("justmarkets-standard");
check("JustMarkets marks exactly the six unpublished markets", jmInfo.estimated, [
  "AUDUSD",
  "NZDJPY",
  "AUDJPY",
  "EURJPY",
  "GBPJPY",
  "BTCUSD",
]);
check("the settings line names the model and the date", broker.info("exness-standard").line, "Cost model: Exness Standard · spreads from published averages, checked 2026-12-12");

// ---- 3. a new trade with the model on records the model's cost ----------
const t0 = Date.UTC(2026, 11, 12, 10, 0, 0);
settings.setExecConfig({ costModel: "exness-standard" });
tracker.add({
  symbol: "EURUSD",
  side: "BUY",
  price: 1.1,
  entry: 1.10012,
  stop: 1.09812,
  target: 1.10412,
  confidence: "signal",
  riskReward: 2,
  at: new Date(t0).toISOString(),
  zone: { low: 1.0999, high: 1.1001, type: "demand" },
});
const open = tracker.load().open.find((s) => s.symbol === "EURUSD");
check("the row carries the model's spread", [open.spreadSource, open.spreadUnits], ["broker-published-average", 0.00008]);
check("the row says it is a model, not a quote", open.costLabel, "modelled from broker published average");
const withModel = tracker.update(new Map([["EURUSD", 1.1042]]), t0 + 5 * 60 * 1000, {}).resolved.find((r) => r.symbol === "EURUSD");
check("the close records that cost", [withModel.costDetail.recorded, withModel.costDetail.spreadR], [true, 0.04]);
check("the close labels it as modelled", withModel.costDetail.label, "modelled from broker published average");
check("the close never calls it a live quote", withModel.costDetail.observed, false);

// ---- 4. with the model off, a trade stays cost not recorded --------------
settings.setExecConfig({ costModel: "none" });
tracker.add({
  symbol: "GBPUSD",
  side: "BUY",
  price: 1.25,
  entry: 1.25,
  stop: 1.2475,
  target: 1.255,
  confidence: "signal",
  riskReward: 2,
  at: new Date(t0 + 60 * 60 * 1000).toISOString(),
  zone: { low: 1.249, high: 1.251, type: "demand" },
});
const offOpen = tracker.load().open.find((s) => s.symbol === "GBPUSD");
check("with the model off the row keeps the plain table", offOpen.spreadSource, "model");
const noModel = tracker.update(new Map([["GBPUSD", 1.245]]), t0 + 65 * 60 * 1000, {}).resolved.find((r) => r.symbol === "GBPUSD");
check("and the close is marked cost not recorded", [noModel.costDetail.recorded, noModel.costDetail.totalR, noModel.costDetail.label], [false, null, "cost not recorded"]);

// ---- 5. the modelled net column, worked by hand -------------------------
// EURUSD: risk 0.0020 at an 0.00008 spread = 0.04R. Gross +2R → +1.96R.
// GBPUSD: risk 0.0025 at an 0.00010 spread = 0.04R. Gross −1R → −1.04R.
// One close at the recorded cost, so the two columns stay separate.
const rows = [
  {
    id: "m1",
    symbol: "EURUSD",
    side: "BUY",
    status: "sent",
    entry: 1.1,
    stop: 1.098,
    at: "2026-12-01T10:00:00Z",
    outcome: "win",
    rMultiple: 2,
    rNet: 1.96,
    costs: null,
  },
  {
    id: "m2",
    symbol: "GBPUSD",
    side: "BUY",
    status: "sent",
    entry: 1.25,
    stop: 1.2475,
    at: "2026-12-01T11:00:00Z",
    outcome: "loss",
    rMultiple: -1,
    rNet: -1.04,
    costs: null,
  },
  {
    id: "m3",
    symbol: "XAUUSD",
    side: "BUY",
    status: "sent",
    entry: 2000,
    stop: 1980,
    at: "2026-12-01T12:00:00Z",
    outcome: "win",
    rMultiple: 2,
    rNet: null,
    costs: {
      spreadR: 0.011,
      spreadSource: "observed-at-entry",
      spreadRecorded: true,
      swapR: null,
      slippageR: null,
      swapRecorded: false,
      slippageRecorded: false,
      totalR: 0.011,
      recorded: true,
    },
  },
];
fs.writeFileSync(path.join(dir, "journal.json"), JSON.stringify({ entries: rows }, null, 2));
// The state files are served from a short cache. Drop it so the fixture above
// is what the summary reads, not the empty file from before the write.
stateFiles.reset();
check("the fixture journal was written", journal.readJournal().entries.length, 3);

const summary = journal.summary({ costModel: "exness-standard" });
// Hand total: (2 − 0.04) + (−1 − 0.04) + (2 − 0.22/20) = 1.96 − 1.04 + 1.989 = 2.909.
check("modelled net matches the hand-worked example", summary.modelled.netR, 2.91);
check("modelled gross matches", summary.modelled.grossR, 3);
check("modelled cost in R matches", summary.modelled.costR, 0.09);
check("modelled column counts every priced close", [summary.modelled.n, summary.modelled.closed], [3, 3]);
check("the modelled column does not change the gross total", summary.grossR, 3);
check("the modelled column does not touch the stored cost book", [summary.costs.recordedN, summary.costs.netR], [1, 1.99]);
check("the model is named on the summary", [summary.modelled.model, summary.modelled.label], ["exness-standard", "Exness Standard"]);
check("a split carries the modelled net too", (summary.byMarket.find((r) => r.label === "EURUSD") || {}).netModelledR, 1.96);
const gbpSplit = summary.byMarket.find((r) => r.label === "GBPUSD") || {};
check("a second split carries its own modelled net", [gbpSplit.netModelledR, gbpSplit.modelledN], [-1.04, 1]);

// A close with no entry or stop cannot be priced: counted, not guessed.
const missing = journal.modelledBook([{ id: "x", symbol: "EURUSD", outcome: "win", rMultiple: 2 }], "exness-standard");
check("an unpriced close is counted, not guessed", [missing.n, missing.notPricedN, missing.netR], [0, 1, 0]);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
