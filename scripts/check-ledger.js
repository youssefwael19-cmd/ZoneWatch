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

// ---- 3. A delivered row with no record anywhere is still a gap ----------
tracked = [signal({ id: "a", openedAt: "2026-12-09T10:00:00.000Z", outcome: "expired" })];
journal = [
  { id: "a", symbol: "EURUSD", side: "BUY", status: "sent", at: "2026-12-09T10:00:00.000Z", outcome: "expired" },
  { id: "old", symbol: "AUDUSD", side: "SELL", status: "sent", at: "2026-11-01T10:00:00.000Z", outcome: "loss", rNet: -1 },
];
r = ledger.reconcile({ tracker: { open: [], history: tracked }, journal });
check("row with no record anywhere is a gap", r.consistent, false);
check("row with no record anywhere counted", r.bookCheck.untrackedDelivered, 1);
check("its reason names the archive", /no archived row/.test(r.bookCheck.untrackedRows[0].reason), true);
check("gap says its results were measured", /measured when the trade closed/.test(r.gaps[0]), true);

// ---- 3b. The closed record outside the 200-row cap closes that gap ------
tracked = [signal({ id: "a", openedAt: "2026-12-09T10:00:00.000Z", outcome: "expired" })];
const archive = [
  { id: "old", symbol: "AUDUSD", side: "SELL", openedAt: "2026-11-01T10:00:00.000Z", outcome: "loss" },
];
r = ledger.reconcile({ tracker: { open: [], history: tracked, archive }, journal });
check("archived row closes the gap", r.consistent, true);
check("archived row is matched, not missing", r.bookCheck.untrackedDelivered, 0);
check("archived row counted as tracked", r.bookCheck.tracked, 2);
check("archive size reported", r.bookCheck.archiveRows, 1);

// ---- 3c. A row dropped from the archive is named, not hidden -----------
r = ledger.reconcile({ tracker: { open: [], history: tracked, archive, archiveDropped: 3 }, journal });
check("dropped archive rows are reported", r.bookCheck.archiveDropped, 3);
r = ledger.reconcile({ tracker: { open: [], history: tracked, archive: [], archiveDropped: 3 }, journal });
check("dropped row reason names the drop", /dropped 3 of its oldest rows/.test(r.bookCheck.untrackedRows[0].reason), true);

// ---- 3d. How a row was matched is counted apart -------------------------
tracked = [
  signal({ id: "a", symbol: "EURUSD", openedAt: "2026-12-09T10:00:00.000Z" }),
  signal({ id: "moved", symbol: "GBPUSD", side: "SELL", openedAt: "2026-12-09T10:10:00.000Z" }),
];
journal = [
  { id: "a", symbol: "EURUSD", side: "BUY", status: "sent", at: "2026-12-09T10:00:00.000Z", outcome: "win" },
  { id: "drifted", symbol: "GBPUSD", side: "SELL", status: "sent", at: "2026-12-09T10:00:00.000Z", outcome: "loss" },
];
r = ledger.reconcile({ tracker: { open: [], history: tracked }, journal });
check("one row matched by id", r.bookCheck.matchedById, 1);
check("one row matched by window", r.bookCheck.matchedByWindow, 1);
check("both rows are tied", r.bookCheck.tracked, 2);
check("nothing left untracked", r.bookCheck.untracked, 0);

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

// ---- 7. The closed record survives the tracker's 200-row cap ------------
// A real signals.json in a temp folder: 205 closed rows and one open trade
// that resolves on this update. The save trims history to 200 and the six
// rows it pushes out must still be there when the ledger asks.
const fs = require("fs");
const os = require("os");
const path = require("path");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zw-archive-"));
process.env.STATE_DIR = dir;
require("../server/stateDir").prepare();
const tracker = require("../server/signaltracker");

const history = [];
for (let i = 0; i < 205; i++) {
  history.push({
    id: `old${i}`,
    symbol: "GBPUSD",
    side: "BUY",
    openedAt: new Date(Date.UTC(2026, 10, 1, 0, i)).toISOString(),
    outcome: "win",
    rMultiple: 2,
    rNet: 1.9,
  });
}
const fresh = {
  id: "new",
  symbol: "EURUSD",
  side: "BUY",
  entry: 1.1,
  stop: 1.09,
  target: 1.13,
  openedAt: "2026-12-09T10:00:00.000Z",
};
fs.writeFileSync(path.join(dir, "signals.json"), JSON.stringify({ open: [fresh], history }, null, 2));

const out = tracker.update({ EURUSD: 1.08 });
check("the open row resolves on update", out.resolved.length, 1);
let state = tracker.load();
check("history stops at the cap", state.history.length, 200);
check("the pushed-out rows are archived", state.archive.length, 6);
const saved = JSON.parse(fs.readFileSync(path.join(dir, "signals.json"), "utf8"));
check("the archive is in the saved file", saved.archive.length, 6);

// The journal holds one row per result, as the real one does. The six rows the
// cap pushed out are the ones that used to come back as untracked.
const archiveJournal = [
  ...history.map((h) => ({
    id: h.id,
    symbol: h.symbol,
    side: h.side,
    status: "sent",
    at: h.openedAt,
    outcome: h.outcome,
  })),
  { id: "new", symbol: "EURUSD", side: "BUY", status: "sent", at: fresh.openedAt, outcome: "loss" },
];
let book = ledger.reconcile({ tracker: state, journal: archiveJournal });
check("a trimmed row is no longer a gap", book.consistent, true);
check("a trimmed row is not untracked", book.bookCheck.untrackedDelivered, 0);
check("every row matched by id", book.bookCheck.matchedById, 206);
check("no row needed the window", book.bookCheck.matchedByWindow, 0);
check("the archive size is reported", book.bookCheck.archiveRows, 6);

// The same rows after a reload: the closed record is read from the file.
state = tracker.load();
check("the archive survives a reload", state.archive.length, 6);
fs.rmSync(dir, { recursive: true, force: true });

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
