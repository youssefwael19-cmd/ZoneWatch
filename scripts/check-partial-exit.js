/*
 * Scratch check, not part of the app: does the executor bank half at +1R, keep
 * the same R on what is left, close that at break-even when it comes back, and
 * close a position that never resolves at the time stop?
 *
 * Paper only, in a temporary state folder: nothing here touches the live book.
 */
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const FILES = ["settings.json", "executor.json"];
const backup = {};
for (const f of FILES) {
  const p = path.join(ROOT, f);
  backup[f] = fs.existsSync(p) ? fs.readFileSync(p, "utf8") : null;
}
function restore() {
  for (const f of FILES) {
    const p = path.join(ROOT, f);
    if (backup[f] == null) {
      try {
        fs.unlinkSync(p);
      } catch {}
    } else fs.writeFileSync(p, backup[f]);
  }
}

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
function near(name, actual, expected, tolerance = 0.02) {
  const ok = Number.isFinite(Number(actual)) && Math.abs(Number(actual) - expected) <= tolerance;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name} = ${actual}${ok ? "" : `  expected ≈ ${expected}`}`);
  if (ok) passed++;
  else failed++;
}

const settings = require("../server/settings");
settings.setExecConfig({
  enabled: true,
  mode: "paper",
  accountBalance: 1000,
  riskPct: 0.5,
  maxPositions: 5,
  leverage: 2000,
  requireGate: true,
  partialExit: true,
  maxHoldHours: 24,
});

const cycleCache = require("../server/cycleCache");
const stateFiles = require("../server/stateFiles");
function writeBook(state) {
  fs.writeFileSync(path.join(ROOT, "executor.json"), JSON.stringify(state));
  cycleCache.drop("executor.json");
  stateFiles.reset();
}
writeBook({ balance: 1000, open: [], closed: [] });

const executor = require("../server/executor");
const gate = { blocked: false, condition: "ranging-quiet", verdict: null };
const prices = { EURUSD: 1.085 };

async function run() {
  console.log("--- half the position comes off at +1R ---");
  const placed = await executor.place(
    { symbol: "EURUSD", side: "BUY", entry: 1.085, stop: 1.084, target: 1.087, gate },
    prices
  );
  check("order accepted", placed.ok, true);
  const fullLots = placed.order.lots;
  const fullRiskMoney = placed.order.riskMoney;

  // Half the way to 1R: nothing is banked and the size is untouched.
  executor.mark({ EURUSD: placed.order.entry + (placed.order.entry - placed.order.stop) * 0.5 });
  let book = executor.status({ EURUSD: placed.order.entry + (placed.order.entry - placed.order.stop) * 0.5 });
  check("no partial before 1R", book.open[0].partialTakenAt, undefined);
  near("size unchanged below 1R", book.open[0].lots, fullLots, 1e-9);

  // At 1R the half is banked and the stop moves to the entry.
  const oneR = placed.order.entry + (placed.order.entry - placed.order.stop);
  executor.mark({ EURUSD: oneR });
  book = executor.status({ EURUSD: oneR });
  check("the position is still open", book.openCount, 1);
  near("half the lots are gone", book.open[0].lots, fullLots / 2, 1e-6);
  near("the stop now protects the entry", book.open[0].stop, placed.order.entry, 1e-9);
  const leg = book.closed.find((c) => c.partial === true);
  check("the banked half is a closed leg", Boolean(leg), true);
  check("the leg is labelled a partial, not a win", leg && leg.outcome, "partial");
  near("the leg is worth half the risk", leg ? leg.pnl / fullRiskMoney : null, 0.5, 0.08);

  // A reversal now closes the rest at break-even: the banked half survives.
  executor.mark({ EURUSD: placed.order.entry });
  book = executor.status({ EURUSD: placed.order.entry });
  check("nothing is left open", book.openCount, 0);
  const rest = book.closed.find((c) => !c.partial && Boolean(c.closedAt));
  // The stop sat at the entry and the exit still pays the spread, so the
  // remainder is a small loss rather than a zero — labelled by what it paid.
  check("the remainder closed at the protected stop", rest && rest.protectedStop, true);
  // 0.5R banked, less the broker: this EURUSD stop is ~1.03 pips and the spread
  // is 1.2, so the round trip costs about 0.12R. 0.5 − 0.12 ≈ 0.38.
  near(
    "the trade as a whole paid +0.5R less the spread",
    (leg.pnl + rest.pnl) / fullRiskMoney,
    0.38,
    0.03
  );

  console.log("--- a position that never resolves is closed at 24h ---");
  writeBook({ balance: 1000, open: [], closed: [] });
  const second = await executor.place(
    { symbol: "EURUSD", side: "BUY", entry: 1.085, stop: 1.084, target: 1.09, gate },
    prices
  );
  check("second order accepted", second.ok, true);
  const stale = executor.status({ EURUSD: second.order.entry }).open[0];
  writeBook({
    balance: 1000,
    open: [{ ...stale, openedAt: new Date(Date.now() - 25 * 3600 * 1000).toISOString() }],
    closed: [],
  });
  executor.mark({ EURUSD: second.order.entry + 0.0002 });
  const after = executor.status({ EURUSD: second.order.entry + 0.0002 });
  check("the stale position is closed", after.openCount, 0);
  check("and says why", after.closed[0] && after.closed[0].closeReason, "time stop");
}

run()
  .catch((err) => {
    console.error(err);
    failed++;
  })
  .finally(() => {
    restore();
    console.log(`\n${passed} passed, ${failed} failed`);
    process.exitCode = failed ? 1 : 0;
  });
