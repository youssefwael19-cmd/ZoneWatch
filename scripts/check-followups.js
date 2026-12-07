/*
 * Scratch check, not part of the app: exercise the twelve follow-ups with the
 * app's own modules in a temporary state folder.
 *
 * Covers: session scoring, path order and lateness, partial projection, loss
 * buckets, delivered-vs-unsent book, capacity, risk-adjusted R, shrunk market
 * ranking, spread sampling and the guard's observed baseline, and the refusal
 * table. Nothing reads or writes the live ledger.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zw-followups-"));
process.env.STATE_DIR = dir;
// Bridge mode: the partial is paper-only, so a row scored here is a legacy row
// and the projection has something to price.
fs.writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ exec: { mode: "bridge" } }));
require("../server/stateDir").prepare({ dir, root: dir });

const signals = require("../server/signals");
const tracker = require("../server/signaltracker");
const journal = require("../server/journal");
const costs = require("../server/costs");
const spreadstats = require("../server/spreadstats");
const refusals = require("../server/refusals");

let passed = 0;
let failed = 0;
function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name} = ${JSON.stringify(actual)}${ok ? "" : "  expected " + JSON.stringify(expected)}`);
  if (ok) passed++;
  else failed++;
}

// ---- 1. session is reported but does not score ---------------------------
const conf = signals.confluence({
  side: "BUY",
  htfTrend: null,
  dayBias: null,
  volExpanded: false,
  inSession: true,
  touches: 5,
});
check("session alone scores nothing", [conf.score, conf.total], [0, 4]);
check("session check is still reported", conf.checks.find((c) => c.name === "session"), {
  name: "session",
  ok: true,
  scored: false,
});

// ---- 3 & 9. path order, adverse-first, lateness --------------------------
const t0 = Date.UTC(2026, 0, 6, 10, 0, 0);
const at = (minutes) => t0 + minutes * 60000;
const bar = (m, o, h, l, c = o) => ({ t: at(m), o, h, l, c });
tracker.add({
  symbol: "NZDJPY",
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
const resolved = tracker.update(new Map([["NZDJPY", 120]]), at(180), {
  barsFor: () => [bar(0, 100, 101, 94, 98), bar(5, 100, 105, 99, 104), bar(60, 103, 121, 103, 103)],
});
const row = resolved.resolved[0];
check("adverse half came before +1R", row.adverseHalfBeforeOneR, true);
check("adverse half came before the first +0.5R", row.adverseHalfBeforeFavourableHalf, true);
check("drift five minutes after the signal", row.drift5mR, 0.4);
check("drift fifteen minutes after the signal", row.drift15mR, 0.3);

// A long that dips straight through half an R and dies at the stop: the only
// kind a 0.5R stop can price, and it should read as +0.5R, not −0.5R.
tracker.add({
  symbol: "USDCHF",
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
tracker.update(new Map([["USDCHF", 89]]), at(30), {
  barsFor: () => [bar(0, 100, 100, 88, 89)],
});

const audit = tracker.exitAudit(tracker.load());
check("loss path bucketing is present", typeof audit.lossPath.neverWorked, "number");
check("MAE percentiles are measured", audit.stops.maeP50, -0.6);
check(
  "a 0.5R stop projection is priced, and saves R on a loser",
  [audit.stops.halfRStop.affected, audit.stops.halfRStop.deltaR],
  [1, 0.5]
);
check(
  "partial projection prices the legacy path",
  [audit.partial.projected.n, audit.partial.projected.deltaR],
  [1, -0.5]
);
check("lateness is aggregated", audit.lateness.n, 1);

// ---- 8. the guard prefers an observed hour baseline ----------------------
// The model quotes USDCHF at 0.00018, so 0.00054 is exactly 3x.
const live = { USDCHF: { price: 0.00054, at: new Date().toISOString() } };
check(
  "a 3x quote is blocked against the model baseline",
  costs.spreadGuard({ symbol: "USDCHF", config: {}, live }).blocked,
  true
);
check(
  "the same quote passes when this hour normally quotes wide",
  costs.spreadGuard({ symbol: "USDCHF", config: {}, live, baseline: 0.0003 }).blocked,
  false
);

// ---- 4. spread sampling --------------------------------------------------
const now = new Date(Date.UTC(2026, 0, 6, 14, 0, 0));
for (let i = 0; i < 8; i++) {
  spreadstats.record(
    [{ symbol: "USDCHF", bid: 0.9, ask: 0.9 + 0.00012 }],
    now
  );
}
const hour = spreadstats.hourBaseline("USDCHF", 14, 8);
check("an eight-sample hour has a baseline", [hour && hour.n, hour && Number(hour.units.toFixed(6))], [8, 0.00012]);
check("a thin hour has none", spreadstats.hourBaseline("USDCHF", 14, 20), null);

// ---- 5, 6, 10, 12. journal books ----------------------------------------
function sig(symbol, side, minutes, zone, extra = {}) {
  return {
    symbol,
    side,
    entry: 100,
    stop: 90,
    target: 120,
    at: new Date(at(minutes)).toISOString(),
    zone,
    confidence: "signal",
    sizing: { riskPercentActual: 0.5 },
    ...extra,
  };
}
const a = sig("EURUSD", "BUY", 0, { low: 99, high: 101 });
const b = sig("GBPUSD", "SELL", 30, { low: 101, high: 103 });
const c = sig("XAUUSD", "BUY", 240, { low: 1999, high: 2001 });
const d = sig("AUDJPY", "BUY", 400, { low: 99, high: 101 });
journal.record(a, { status: "sent" });
// Approved but never delivered: still a scored row, and not in the delivered book.
journal.record(b, { status: "approved" });
journal.record(c, { status: "sent" });
// Held by a guard: never a trade, and the ledger for the refusal table.
journal.record(d, { status: "held", heldReason: "spread guard — spread is 4× its normal quote" });

journal.resolve([
  { id: [a.symbol, a.side, 99, 101, a.at].join("|"), outcome: "win", rMultiple: 2, rNet: 1.8, costR: 0.2, mfeR: 2.2, maeR: -0.3, closedAt: new Date(at(60)).toISOString(), heldMinutes: 60 },
  { id: [b.symbol, b.side, 101, 103, b.at].join("|"), outcome: "loss", rMultiple: -1, rNet: -1.1, costR: 0.1, mfeR: 0.1, maeR: -1, closedAt: new Date(at(60)).toISOString(), heldMinutes: 30 },
  { id: [c.symbol, c.side, 1999, 2001, c.at].join("|"), outcome: "breakeven", rMultiple: 0, rNet: -0.02, costR: 0.02, mfeR: 1.2, maeR: -0.6, closedAt: new Date(at(330)).toISOString(), heldMinutes: 90 },
]);

const s = journal.summary();
check("delivered book excludes the held row", [s.deliveredBook.count, s.deliveredBook.avgR], [2, 0.89]);
check("unsent count", s.unsentClosed, 1);
check("the held row is counted separately", s.held, 1);
check("R per percent of risk", s.rPerRiskPercent, 0.453);
check("R per position-hour", s.rPerPositionHour, 0.227);
check(
  "markets are ranked by shrunk net R",
  s.marketRanking.map((m) => m.label),
  ["EURUSD", "XAUUSD", "GBPUSD"]
);
check("loss path bucket", (s.byLossPath.find((r) => r.label === "never worked (<0.2R)") || {}).n, 1);

// ---- 7. refusal league table --------------------------------------------
const table = refusals.table({
  journal: journal.readJournal().entries,
  shadow: [
    { outcome: "loss", riskMoney: 10, pnl: -10, heldReason: "spread guard — spread is 4× its normal quote" },
    { outcome: "win", riskMoney: 10, pnl: 20, heldReason: "against the daily bias (down): a hard filter" },
  ],
});
const byRule = (id) => table.rows.find((r) => r.rule === id) || {};
check("spread guard refusals are priced", [byRule("spread guard").held, byRule("spread guard").avgR], [1, -1]);
check("daily-bias refusals are priced", [byRule("daily bias").shadowClosed, byRule("daily bias").avgR], [1, 2]);

console.log(`\n${passed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
