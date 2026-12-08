/*
 * Scratch check, not part of the app: exercise the twelve follow-ups that come
 * after the refusal table, with the app's own modules in a temporary state
 * folder. Nothing reads or writes the live ledger.
 *
 * Covers: dollar exposure and its cap, the news join, bar replay (both
 * directions), the break-even pair, the hold curve, drift expectancency, cost
 * model validation, gate power, the pre-registered ledger, the edge guard, the
 * new settings clamps, the new refusal categories, and legacy expiries.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zw-followups2-"));
process.env.STATE_DIR = dir;
fs.writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ exec: { mode: "bridge" } }));
require("../server/stateDir").prepare({ dir, root: dir });

// Written before anything reads the state: stateFiles bundles its members into
// coldstate.json on first read, so a file dropped in afterwards is invisible
// until the bundle refreshes. This is the test's copy, not the live ledger.
// Both of these live outside the bundled state members, so they are read from
// disk directly. Written before the first read: the bundle would otherwise
// remember the empty version for five minutes.
const jt0 = Date.UTC(2026, 0, 6, 9, 0, 0);
fs.writeFileSync(
  path.join(dir, "newscalendar.json"),
  JSON.stringify({
    at: new Date(jt0).toISOString(),
    events: [
      { title: "NFP", country: "USD", impact: "high", date: new Date(jt0).toISOString() },
      { title: "CPI", country: "USD", impact: "high", date: new Date(jt0 + 86400000).toISOString() },
    ],
  })
);
fs.writeFileSync(
  path.join(dir, "spreadsamples.json"),
  JSON.stringify({
    symbols: { EURUSD: { hours: { 10: { n: 9, samples: [0.0001, 0.0002, 0.00015, 0.0001, 0.00012, 0.00011, 0.00013, 0.00012, 0.0001], lastAt: new Date(jt0).toISOString() } } } },
  })
);
fs.writeFileSync(
  path.join(dir, "journal.json"),
  JSON.stringify({
    entries: [
      { id: "j1", symbol: "EURUSD", side: "SELL", status: "sent", outcome: "win", at: new Date(jt0).toISOString(), closedAt: new Date(jt0 + 3600000).toISOString(), heldMinutes: 60, rMultiple: 1, rNet: 0.9 },
      { id: "j2", symbol: "GBPUSD", side: "SELL", status: "sent", outcome: "loss", at: new Date(jt0 + 600000).toISOString(), closedAt: new Date(jt0 + 4200000).toISOString(), heldMinutes: 60, rMultiple: -1, rNet: -1.1 },
      { id: "j3", symbol: "NZDJPY", side: "BUY", status: "sent", outcome: "expired", at: new Date(jt0 + 2 * 3600000).toISOString(), closedAt: new Date(jt0 + 26 * 3600000).toISOString(), heldMinutes: 1440, rMultiple: 0 },
      { id: "j4", symbol: "USDJPY", side: "BUY", status: "sent", outcome: "expired", markedToMarket: true, at: new Date(jt0 + 3 * 3600000).toISOString(), closedAt: new Date(jt0 + 27 * 3600000).toISOString(), heldMinutes: 1440, rMultiple: 0.4, rNet: 0.3 },
    ],
  })
);

const tracker = require("../server/signaltracker");
const journal = require("../server/journal");
const costs = require("../server/costs");
const exposure = require("../server/exposure");
const newsjoin = require("../server/newsjoin");
const replay = require("../server/replay");
const neverworked = require("../server/neverworked");
const ledger = require("../server/shadowledger");
const settings = require("../server/settings");
const refusals = require("../server/refusals");

let passed = 0;
let failed = 0;
function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name} = ${JSON.stringify(actual)}${ok ? "" : "  expected " + JSON.stringify(expected)}`);
  if (ok) passed++;
  else failed++;
}
function near(name, actual, expected, tol = 1e-6) {
  const ok = Number.isFinite(Number(actual)) && Math.abs(Number(actual) - expected) <= tol;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name} = ${actual}${ok ? "" : "  expected ~" + expected}`);
  if (ok) passed++;
  else failed++;
}

// ---- 9. dollar exposure --------------------------------------------------
check("buying EURUSD sells dollars", exposure.usdSign("EURUSD", "BUY"), -1);
check("selling EURUSD buys dollars", exposure.usdSign("EURUSD", "SELL"), 1);
check("buying USDJPY buys dollars", exposure.usdSign("USDJPY", "BUY"), 1);
check("a cross has no dollar leg", exposure.usdSign("NZDJPY", "BUY"), 0);
check("selling gold buys dollars", exposure.usdSign("XAUUSD", "SELL"), 1);
check("the index is a dollar-risk proxy", exposure.usdSign("NASDAQ", "BUY"), 1);

const capOpen = [
  { symbol: "EURUSD", side: "SELL", riskMoney: 8 },
  { symbol: "USDJPY", side: "SELL", riskMoney: 4 },
];
const capOff = exposure.capBreach({ open: capOpen, symbol: "XAUUSD", side: "SELL", riskMoney: 5, equity: 1000, config: {} });
check("cap is off at zero", [capOff.active, capOff.blocked], [false, false]);
// long-USD risk already: USDJPY SELL is short USD, so the long side holds 8+5.
const capOn = exposure.capBreach({
  open: capOpen,
  symbol: "GBPUSD",
  side: "SELL",
  riskMoney: 5,
  equity: 1000,
  config: { maxCorrelatedRiskPct: 1 },
});
check("same-dollar side breaches a 1% cap", [capOn.active, capOn.blocked], [true, true]);
const capOther = exposure.capBreach({
  open: [{ symbol: "EURUSD", side: "SELL", riskMoney: 9 }],
  symbol: "EURUSD",
  side: "BUY",
  riskMoney: 5,
  equity: 1000,
  config: { maxCorrelatedRiskPct: 1 },
});
check("the other side of the dollar is not the same bet", capOther.blocked, false);

// ---- 11. news join -------------------------------------------------------
const t0 = Date.UTC(2026, 0, 6, 10, 0, 0);
const events = [
  { title: "NFP", country: "USD", impact: "high", date: new Date(t0).toISOString(), at: t0 },
  { title: "PMI", country: "EUR", impact: "low", date: new Date(t0).toISOString(), at: t0 },
];
const newsTrades = [
  { symbol: "EURUSD", side: "SELL", outcome: "loss", rNet: -1, at: new Date(t0 - 5 * 60000).toISOString(), closedAt: new Date(t0 + 4 * 60000).toISOString() },
  { symbol: "NZDJPY", side: "BUY", outcome: "win", rNet: 2, at: new Date(t0 + 600 * 60000).toISOString(), closedAt: new Date(t0 + 700 * 60000).toISOString() },
];
const joined = newsjoin.correlate({ trades: newsTrades, events, windowMinutes: 15 });
check("the EURUSD trade is near the USD release", joined.near.n, 1);
check("the cross is not", joined.far.n, 1);
check("near-vs-far R difference", joined.deltaR, -3);

// ---- the calendar and spread samples survive a cold read ------------------
const onDisk = newsjoin.loadEvents();
check("the calendar is read from disk, not the bundle", onDisk.length, 2);
const spreadstats = require("../server/spreadstats");
check("spread samples written by an earlier run are loaded", spreadstats.summary().markets, 1);
check("and the hour baseline uses them", spreadstats.hourBaseline("EURUSD", 10).n, 9);

// ---- 2. bar replay, both directions -------------------------------------
const at = (m) => t0 + m * 60000;
const bar = (m, h, l, c = l) => ({ t: at(m), h, l, c });
const rescued = {
  symbol: "TESTA",
  side: "BUY",
  entry: 100,
  stop: 90,
  target: 120,
  openedAt: new Date(t0).toISOString(),
};
const destroyed = { ...rescued, symbol: "TESTB", target: 110 };

const baseA = replay.geometry(rescued, [bar(5, 101, 89)], { multiple: 1 });
const altA = replay.geometry(rescued, [bar(5, 101, 89)], { multiple: 0.5 });
near("a full stop loses 1R", baseA.r, -1);
near("a half-width stop loses 0.5R", altA.r, -0.5);

// A volatility floor widens the stop, so the replay has to price that too: the
// same bar that stopped the trade at the original width must not stop it at
// double, and the target it then reaches is still measured in original R.
const wideA = replay.geometry(rescued, [bar(5, 101, 89), bar(15, 121, 99)], { multiple: 2 });
check("a double-width stop survives the bar that stopped the original", [wideA.outcome, wideA.r], ["win", 2]);
check(
  "the replay accepts wider stops and keeps the tight ones",
  [replay.widthOf(2), replay.widthOf(0.5), replay.widthOf(99), replay.widthOf(0), replay.widthOf(undefined)],
  [2, 0.5, 4, 1, 1],
);

// ---- filters on which rows a replay prices -------------------------------
const quick0 = {
  symbol: "XAUUSD",
  side: "BUY",
  entry: 100,
  stop: 90,
  target: 120,
  openedAt: new Date(t0).toISOString(),
  outcome: "loss",
};
const screened = [
  { ...quick0, mfeR: 0.05, symbol: "XAUUSD" },
  { ...quick0, mfeR: 0.9, symbol: "XAUUSD" },
  { ...quick0, symbol: "XAUUSD" }, // pre-audit row: no excursion recorded
  { ...quick0, mfeR: 0.1, symbol: "EURUSD" },
  { ...quick0, outcome: null, mfeR: 0.01 }, // still open
];
const selSymbol = replay.selectRows(screened, { symbol: "xauusd", limit: 40 });
check(
  "the symbol filter is case-insensitive and applies before the limit",
  [selSymbol.symbol, selSymbol.rows.length, selSymbol.counts.afterSymbol, selSymbol.counts.closed],
  ["XAUUSD", 3, 3, 4],
);
const selNever = replay.selectRows(screened, { symbol: "XAUUSD", neverWorked: true, limit: 40 });
check(
  "never-worked keeps only the rows that never reached 0.2R",
  [selNever.rows.length, selNever.counts.missingMfe, selNever.counts.worked],
  [1, 1, 1],
);
const selLimited = replay.selectRows(screened, { neverWorked: true, limit: 1 });
check("a limit counts rows after the filter, not before it", [selLimited.counts.matched, selLimited.rows.length], [2, 1]);
check("a row with no excursion is never counted as never-worked", selLimited.counts.missingMfe, 1);

// ---- the counterfactual's own R geometry ---------------------------------
const fxStop = replay.geometry(rescued, [bar(5, 101, 79)], { multiple: 2, fixedRisk: true });
check("fixed risk: a double-width stop that is hit still costs 1R", [fxStop.outcome, fxStop.r], ["loss", -1]);
const fxRun = replay.geometry(rescued, [bar(5, 101, 89), bar(15, 121, 99)], { multiple: 2, fixedRisk: true });
check("fixed risk: the same target pays 1R at double width", [fxRun.outcome, fxRun.r], ["win", 1]);
const fxRetarget = replay.geometry(rescued, [bar(15, 141, 99)], {
  multiple: 2,
  fixedRisk: true,
  targetMultiple: 2,
});
check("retargeting at 2x the new width keeps the payoff", [fxRetarget.outcome, fxRetarget.r], ["win", 2]);

const costRow = { ...rescued, symbol: "TESTC", outcome: "loss", spreadUnits: 2 };
const costStudy = replay.study({
  rows: [costRow],
  barsFor: () => [bar(5, 101, 79)],
  multiple: 2,
  fixedRisk: true,
});
check(
  "each arm pays the spread against its own R",
  [costStudy.deltaGrossR, costStudy.deltaNetR, costStudy.costR.base, costStudy.costR.alt],
  [0, 0.1, 0.2, 0.1],
);

// ---- a better entry: fill at the near zone edge ---------------------------
const zoneRow = {
  ...rescued,
  symbol: "TESTZ",
  zone: { low: 90, high: 96, type: "demand" },
};
const zf = replay.geometry(zoneRow, [bar(5, 100, 95), bar(10, 99, 96), bar(20, 121, 100)], { fill: "zone-edge" });
check("the zone-edge arm fills at the edge, not the signal price", [zf.filled, zf.arm.entry], [true, 96]);
near("and pays 2.4R for the same target from that better fill", zf.r, 2.4);
const zStop = replay.geometry(zoneRow, [bar(5, 100, 89)], { fill: "zone-edge" });
near("a stop-out from the better fill costs less than 1R", zStop.r, -0.6);
const zNone = replay.geometry(zoneRow, [bar(10, 101, 97)], { fill: "zone-edge", fillWindowMinutes: 1 });
check("a limit the market never reached is a trade that was never taken", zNone.outcome, "no-fill");
const zStudy = replay.study({
  rows: [{ ...zoneRow, outcome: "loss" }],
  barsFor: () => [bar(10, 101, 97)],
  fill: "zone-edge",
  fillWindowMinutes: 1,
});
check("and the study counts it as a no-fill, not a zero", [zStudy.paired, zStudy.skippedReasons.noFill], [0, 1]);

const noZoneRow = { ...rescued, symbol: "TESTN", outcome: "loss" };
const noZoneStudy = replay.study({
  rows: [noZoneRow],
  barsFor: () => [bar(5, 101, 99)],
  fill: "zone-edge",
});
check(
  "a row with no better edge to fill at is a missing arm, not an unresolved path",
  [noZoneStudy.paired, noZoneStudy.skippedReasons.noArm, noZoneStudy.skippedReasons.unresolved],
  [0, 1, 0],
);

const slipped = replay.geometry(rescued, [bar(5, 101, 89)], { multiple: 1, slipR: 0.2 });
near("slippage is charged to the alternative's stop exit", slipped.r, -1.2);

// ---- the census: which part of the entry is broken -----------------------
const censusBars = [];
for (let i = 20; i >= 1; i--) censusBars.push(bar(-i, 102, 100, 101));
censusBars.push(bar(5, 100, 89, 90), bar(30, 101, 99, 100));
const censusA = {
  ...zoneRow,
  symbol: "CNSA",
  outcome: "loss",
  rMultiple: -1,
  mfeR: 0.05,
  drift5mR: -0.2,
  heldMinutes: 5,
  zone: { low: 98, high: 101 },
};
const censusB = {
  ...censusA,
  outcome: "win",
  rMultiple: 2,
  mfeR: 0.9,
  drift5mR: 0.2,
  heldMinutes: 40,
};
const census = neverworked.census({
  rows: [censusA, censusB],
  barsFor: () => censusBars,
  retestWindowMinutes: 60,
});
check("the census counts the never-worked cut", [census.n, census.measured, census.neverWorked], [2, 2, 1]);
check("stop width lands in an ATR bucket", census.byStopAtr.map((b) => b.n), [0, 0, 0, 0, 2]);
check("the level was retested after the stop", [census.afterStop.n, census.afterStop.retested, census.afterStop.medianMinutes], [1, 1, 25]);
check(
  "the drift bucket splits chased from with-the-trade",
  census.byDrift5m.map((b) => b.n),
  [1, 0, 1],
);
check(
  "each market carries its own share and error",
  [census.markets[0].symbol, census.markets[0].share, typeof census.markets[0].sePp],
  ["CNSA", 50, "number"],
);
check("coverage says the bars start before the oldest trade", census.coverage[0].coversOldest, true);
const strata = ledger.strataReport({ census });
check("the entry strata are registered before their data", strata.rows.length, 4);
check("and none may promote on this sample", strata.rows.filter((r) => r.verdict === "promote").length, 0);

const baseB = replay.geometry(destroyed, [bar(5, 106, 94), bar(10, 111, 105)], { multiple: 1 });
const altB = replay.geometry(destroyed, [bar(5, 106, 94), bar(10, 111, 105)], { multiple: 0.5 });
check("the winner runs to target on the original stop", [baseB.outcome, baseB.r], ["win", 1]);
check("the tighter stop kills the same winner", [altB.outcome, altB.r], ["loss", -0.5]);

const study = replay.study({
  rows: [
    { ...rescued, outcome: "loss", spreadUnits: 1 },
    { ...destroyed, outcome: "win", spreadUnits: 1 },
  ],
  barsFor: (s) => (s === "TESTA" ? [bar(5, 101, 89)] : [bar(5, 106, 94), bar(10, 111, 105)]),
  multiple: 0.5,
});
check("replay counts both directions", [study.paired, study.improved, study.worsened], [2, 1, 1]);
check("replay reports flipped winners and rescued losses", [study.flippedWins, study.rescuedLosses], [1, 1]);
near("net delta is the gross delta at the same position size", study.deltaNetR, -1, 0.001);
near("gross delta matches", study.deltaGrossR, -1, 0.001);

// ---- 12. zone retest after a stop ---------------------------------------
const retestRow = { ...rescued, zone: { low: 99, high: 101 } };
const retested = replay.retest(retestRow, [bar(5, 101, 89, 90), bar(30, 102, 99.5, 100)], { windowMinutes: 60 });
check("price returned to the zone after the stop", [retested.retested, retested.minutes], [true, 25]);
const notRetested = replay.retest(retestRow, [bar(5, 101, 89, 90), bar(30, 98, 95, 96)], { windowMinutes: 60 });
check("and says so when it did not", notRetested.retested, false);

// ---- the partial level follows the direction -----------------------------
const stopsMod = require("../server/stops");
check("a buy banks half above the entry", stopsMod.partialLevel({ entry: 100, initialStop: 90, side: "BUY" }), 110);
check("a sell banks half below it", stopsMod.partialLevel({ entry: 100, initialStop: 110, side: "SELL" }), 90);

// ---- 5. break-even pair through the tracker ------------------------------
tracker.add({
  symbol: "TESTBE",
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
const resolvedBE = tracker.update(new Map([["TESTBE", 89]]), at(120), {
  barsFor: () => [bar(0, 111, 99, 110), bar(60, 101, 89, 90)],
}).resolved[0];
check("break-even stop closed it flat", [resolvedBE.outcome, resolvedBE.rMultiple], ["breakeven", 0]);
check("the same path without the break-even step loses 1R", resolvedBE.noBreakevenR, -1);
check("the row records that the break-even step engaged", resolvedBE.breakevenUsed, true);

// ---- 8. hold curve, drift buckets, cost validation -----------------------
const audit = tracker.exitAudit();
check("the break-even pair is counted", audit.breakeven.pairs, 1);
check("and priced", audit.breakeven.deltaR, 1);
check("the hold curve has one bucket per band", audit.holdCurve.length, 6);
check(
  "drift buckets add up to the measured rows",
  audit.lateness.expectancy.reduce((a, b) => a + b.n, 0),
  audit.lateness.n
);
check("cost check says it has no observed spread yet", audit.cost.observedVsModel.n, 0);
check("a live quote is an observation", tracker.isObservedSpread("broker"), true);
check("an hour baseline is an observation", tracker.isObservedSpread("observed-hour"), true);
check("a model spread is not one", tracker.isObservedSpread("model"), false);
check("nor is a hand-set override", tracker.isObservedSpread("override"), false);
check("no model-priced row is counted as observed", audit.cost.observedSpreadRows, 0);

// ---- 1, 3. pre-registered ledger ----------------------------------------
check("a candidate below its sample is pending", ledger.verdictOf({ n: 10, minN: 40, totalR: 5, promoteAtR: 0.5 }).verdict, "pending");
check("a candidate at its bar promotes", ledger.verdictOf({ n: 40, minN: 40, totalR: 0.6, promoteAtR: 0.5 }).verdict, "promote");
check("a candidate that missed retires", ledger.verdictOf({ n: 40, minN: 40, totalR: -0.1, promoteAtR: 0.5 }).verdict, "retire");
check("a positive but under-bar total retires", ledger.verdictOf({ n: 40, minN: 40, totalR: 0.2, promoteAtR: 0.5 }).verdict, "retire");

const tableRows = refusals.table({
  journal: [{ status: "held", heldReason: "scalp setup refused in a ranging-volatile market" }],
  shadow: [
    { outcome: "win", heldReason: "scalp setup refused in a ranging-volatile market", riskMoney: 10, pnl: 20 },
  ],
});
const report = ledger.report({
  table: tableRows.rows,
  audit,
  extra: { halfRStopReplay: { paired: 0, deltaNetR: 0, deltaGrossR: 0, improved: 0, worsened: 0 } },
});
check("every registered candidate appears", report.rows.length, ledger.CANDIDATES.length);
check("the chop candidate reads the shadow row", report.rows.find((r) => r.id === "chop-refusal").n, 1);
check("pending candidates cannot promote", report.promote, 0);

// ---- 7. edge guard -------------------------------------------------------
const edgeOff = costs.edgeGuard({
  symbol: "EURUSD",
  entry: 1.1,
  stop: 1.0995,
  target: 1.101,
  config: { minEdgeCostMultiple: 0 },
});
check("edge guard is off at zero", [edgeOff.active, edgeOff.blocked], [false, false]);
const edgeOn = costs.edgeGuard({
  symbol: "EURUSD",
  entry: 1.1,
  stop: 1.0995,
  target: 1.101,
  config: { minEdgeCostMultiple: 10 },
});
check("a target inside ten times the cost is refused", [edgeOn.active, edgeOn.blocked], [true, true]);

// ---- new settings are clamped --------------------------------------------
settings.setExecConfig({ maxChaseR: 99, maxHoldMinutes: 5000, maxOpenExploration: 9, maxCorrelatedRiskPct: 50, minEdgeCostMultiple: 500 });
const cfg = settings.getExecConfig();
check("chase limit clamps", cfg.maxChaseR, 3);
check("hold cap clamps", cfg.maxHoldMinutes, 1440);
check("exploration cap clamps", cfg.maxOpenExploration, 5);
check("dollar cap clamps", cfg.maxCorrelatedRiskPct, 20);
check("edge multiple clamps", cfg.minEdgeCostMultiple, 100);

// ---- new refusal categories ---------------------------------------------
const cat = (reason) => refusals.table({ journal: [{ status: "held", heldReason: reason }] }).rows[0].rule;
check("a chase is its own category", cat("chased the entry: price is already 0.40R past the zone (limit 0.2R)"), "chased entry");
check("a thin edge is its own category", cat("edge too small: target 2.00R is inside 10× the round-trip cost (0.240R)"), "thin edge");

// ---- 10, 12. journal summaries: power, dollar overlap, news, expiries ----
const summary = journal.summary();
check("gate power is estimated on the closed sample", summary.gatePower.n, 2);
check("the gate itself is untouched", summary.gatePower.gateUnchanged, true);
check("sigma is positive", summary.gatePower.sigmaR > 0, true);
check("only a marked-to-market expiry is priced", [summary.expired, summary.expiredLegacy, summary.expiredR], [2, 1, 0.3]);
const usdRow = summary.byUsdExposure.find((r) => r.label === "held a same-dollar-direction partner");
check("two short-dollar trades overlapped", usdRow ? usdRow.n : 0, 2);
check("the journal's news join finds both trades on the release", summary.news.near.n, 2);

// A resolved expiry has to carry its own marked-to-market flag across from the
// tracker, or the journal books every expiry as an unmeasured legacy 0R.
const expirySignal = {
  symbol: "AUDUSD",
  side: "BUY",
  confidence: "signal",
  entry: 1,
  stop: 0.9,
  target: 1.2,
  at: new Date(jt0 + 5 * 3600000).toISOString(),
  zone: { low: 0.99, high: 1.01, type: "demand" },
  confluence: { checks: [], score: 3, total: 4 },
};
journal.record(expirySignal, { status: "sent" });
const expiryId = journal.readJournal().entries.find((e) => e.symbol === "AUDUSD").id;
journal.resolve([
  {
    id: expiryId,
    outcome: "expired",
    markedToMarket: true,
    rMultiple: 0.4,
    rNet: 0.3,
    closedAt: new Date(jt0 + 29 * 3600000).toISOString(),
    heldMinutes: 1440,
  },
]);
check(
  "resolve carries the marked-to-market flag onto the journal row",
  journal.readJournal().entries.find((e) => e.id === expiryId).markedToMarket,
  true
);

// ---- the spread the trade was looking at, when a live quote supplied it ---
tracker.add(
  {
    symbol: "EURUSD",
    side: "BUY",
    price: 1.1,
    entry: 1.1,
    stop: 1.09,
    target: 1.12,
    confidence: "signal",
    riskReward: 2,
    at: new Date(t0 + 124 * 60000).toISOString(),
    zone: { low: 1.095, high: 1.105, type: "demand" },
  },
  { live: { EURUSD: { price: 0.0002, at: new Date().toISOString() } } }
);
const resolvedLive = tracker
  .update(new Map([["EURUSD", 1.089]]), at(180), {
    barsFor: () => [bar(0, 1.101, 1.089, 1.09)],
  })
  .resolved.find((r) => r.symbol === "EURUSD");
check(
  "a live spread at entry is recorded as observed",
  [resolvedLive.spreadSource, resolvedLive.spreadUnits],
  ["broker", 0.0002]
);
const liveAudit = tracker.exitAudit();
check("the audit counts that row as observed", liveAudit.cost.observedSpreadRows, 1);
check("and the cost check now has a real pair", liveAudit.cost.observedVsModel.n, 1);
check(
  "with the model spread it would otherwise have charged",
  liveAudit.cost.observedVsModel.avgModel > 0 && liveAudit.cost.observedVsModel.avgObserved === 0.0002,
  true
);

console.log(`\n${passed}/${passed + failed} passed`);
process.exit(failed ? 1 : 0);
