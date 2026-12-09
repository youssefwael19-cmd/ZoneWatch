/*
 * Scratch check, not part of the app: does the ledger tie journal rows to
 * tracked signals by identity instead of subtraction?
 *
 * The old version compared "tracker closes" with "journal resolves" and called
 * the difference untracked. It counted held rows as missing results and ignored
 * the tracker's 200-row retention. These cases pin the new behaviour.
 */
const ledger = require("../server/ledger");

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

function signal(over) {
  return {
    id: `${over.symbol}|${over.side}|1|2|${over.at}`,
    symbol: "EURUSD",
    side: "BUY",
    at: "2026-12-09T10:00:00.000Z",
    openedAt: "2026-12-09T10:00:00.000Z",
    outcome: "win",
    rMultiple: 1,
    ...over,
  };
}

// ---- 1. Every resolved row has its tracked signal -----------------------
let tracked = [signal({ id: "a", openedAt: "2026-12-09T10:00:00.000Z" })];
let journal = [
  { id: "a", symbol: "EURUSD", side: "BUY", status: "sent", at: "2026-12-09T10:00:00.000Z", outcome: "win" },
];
let r = ledger.reconcile({ tracker: { open: [], history: tracked }, journal });
check("clean book is consistent", r.consistent, true);
check("clean book tracked", r.bookCheck.tracked, 1);
check("clean book untracked", r.bookCheck.untracked, 0);
check("clean book has no gaps", r.gaps, []);

// ---- 2. Held rows are priced, not missing -------------------------------
tracked = [signal({ id: "a", openedAt: "2026-12-09T10:00:00.000Z" })];
journal = [
  { id: "a", symbol: "EURUSD", side: "BUY", status: "sent", at: "2026-12-09T10:00:00.000Z", outcome: "win" },
  { id: "h1", symbol: "GBPUSD", side: "BUY", status: "held", at: "2026-12-09T11:00:00.000Z", outcome: "loss", rNet: -1 },
  { id: "h2", symbol: "USDJPY", side: "SELL", status: "held", at: "2026-12-09T12:00:00.000Z", outcome: "win", rNet: 2 },
];
r = ledger.reconcile({ tracker: { open: [], history: tracked }, journal });
check("held rows are not a gap", r.consistent, true);
check("held rows are counted apart", r.bookCheck.untrackedHeld, 2);
check("held rows are listed with a reason", r.bookCheck.untrackedRows.map((x) => x.status), ["held", "held"]);
check("held reason names the shadow book", /shadow book/.test(r.bookCheck.untrackedRows[0].reason), true);

// ---- 3. A delivered row whose tracker record was trimmed ----------------
tracked = [signal({ id: "a", openedAt: "2026-12-09T10:00:00.000Z", outcome: "expired" })];
journal = [
  { id: "a", symbol: "EURUSD", side: "BUY", status: "sent", at: "2026-12-09T10:00:00.000Z", outcome: "expired" },
  { id: "old", symbol: "AUDUSD", side: "SELL", status: "sent", at: "2026-11-01T10:00:00.000Z", outcome: "loss", rNet: -1 },
];
r = ledger.reconcile({ tracker: { open: [], history: tracked }, journal });
check("trimmed delivered row is a gap", r.consistent, false);
check("trimmed delivered row counted", r.bookCheck.untrackedDelivered, 1);
check("trimmed row reason names retention", /latest 200/.test(r.bookCheck.untrackedRows[0].reason), true);
check("gap says its results were measured", /measured when the trade closed/.test(r.gaps[0]), true);

// ---- 4. The other direction: a tracked close with no journal row --------
tracked = [
  signal({ id: "a", openedAt: "2026-12-09T10:00:00.000Z" }),
  signal({ id: "b", symbol: "GBPUSD", openedAt: "2026-12-09T13:00:00.000Z" }),
];
journal = [
  { id: "a", symbol: "EURUSD", side: "BUY", status: "sent", at: "2026-12-09T10:00:00.000Z", outcome: "win" },
];
r = ledger.reconcile({ tracker: { open: [], history: tracked }, journal });
check("missing journal row is a gap", r.gaps[0].startsWith("1 tracked result closed without a journal entry"), true);

// ---- 5. The fallback match uses a 15-minute window ----------------------
tracked = [signal({ id: "other", openedAt: "2026-12-09T10:10:00.000Z" })];
journal = [
  { id: "a", symbol: "EURUSD", side: "BUY", status: "sent", at: "2026-12-09T10:00:00.000Z", outcome: "win" },
];
r = ledger.reconcile({ tracker: { open: [], history: tracked }, journal });
check("10 minutes apart matches", r.bookCheck.untracked, 0);

tracked = [signal({ id: "other", openedAt: "2026-12-09T10:20:00.000Z" })];
r = ledger.reconcile({ tracker: { open: [], history: tracked }, journal });
check("20 minutes apart does not match", r.bookCheck.untracked, 1);

// ---- 6. One tracker row cannot back two journal rows -------------------
tracked = [signal({ id: "a", openedAt: "2026-12-09T10:00:00.000Z" })];
journal = [
  { id: "a", symbol: "EURUSD", side: "BUY", status: "sent", at: "2026-12-09T10:00:00.000Z", outcome: "win" },
  { id: "a2", symbol: "EURUSD", side: "BUY", status: "held", at: "2026-12-09T09:55:00.000Z", outcome: "loss" },
];
r = ledger.reconcile({ tracker: { open: [], history: tracked }, journal });
check("a row is matched once", r.bookCheck.tracked, 1);
check("the second row is listed", r.bookCheck.untracked, 1);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
