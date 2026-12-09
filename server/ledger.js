/**
 * One place that says how many trades each book has.
 *
 * The dashboard had three honest panels that disagreed: performance said four
 * closed, the journal said none, the shadow book said two. Each was right about
 * its own book and none of them said which book it was counting, so the screen
 * read as broken arithmetic.
 *
 * This module does not merge the books — a refused signal and a placed order are
 * not the same event, and pretending otherwise is the dishonesty the rest of the
 * app avoids. It counts them side by side, names them, and reports the one thing
 * that would be a genuine loss: a result the journal holds that cannot be tied
 * to a tracked signal.
 *
 * The tie is by identity, not by subtraction. An earlier version compared
 * "tracker closes" with "journal resolves" and called the difference untracked.
 * That number was wrong in both directions: the tracker keeps its latest 200
 * signals, so an old result is trimmed out of signals.json while its journal row
 * stays (the journal keeps 3000), and the two lists do not even count the same
 * states. Every matched row is now matched by id, or by the same market and
 * direction inside the same 15-minute window the journal uses, and each
 * unmatched row is named with the reason it has no partner.
 */

const CLOSED = new Set(["win", "loss", "breakeven"]);
const MATCH_WINDOW_MS = 15 * 60 * 1000;
// How many unmatched rows travel in the report. The count is always complete;
// only the list is capped, because this is read by a browser.
const MAX_LISTED = 60;

function isClosed(row) {
  return CLOSED.has(row && row.outcome);
}

function count(rows, predicate) {
  return (rows || []).filter(predicate).length;
}

/** When a journal entry or tracker row opened, as milliseconds. */
function openedAt(row) {
  return new Date((row && (row.openedAt || row.at || row.closedAt)) || 0).getTime();
}

/**
 * Every row the tracker still holds, by id, plus a time index for the fallback.
 * The fallback exists because a zone's prices can round differently between the
 * moment the alert was written and the moment the tracker scored it, so the ids
 * of two records of one trade can differ by a fraction of a pip.
 */
function indexTracker(tracker) {
  const rows = [...((tracker && tracker.open) || []), ...((tracker && tracker.history) || [])];
  const byId = new Map();
  for (const r of rows) {
    if (r && r.id) byId.set(r.id, r);
  }
  return { rows, byId };
}

/** The tracker row behind a journal entry, or null. A row is used at most once. */
function matchTracked(entry, index, used) {
  const exact = index.byId.get(entry.id);
  if (exact && !used.has(exact)) return exact;
  const at = openedAt(entry);
  let best = null;
  let bestGap = Infinity;
  for (const r of index.rows) {
    if (used.has(r) || r.symbol !== entry.symbol || r.side !== entry.side) continue;
    const gap = Math.abs(openedAt(r) - at);
    if (gap <= MATCH_WINDOW_MS && gap < bestGap) {
      best = r;
      bestGap = gap;
    }
  }
  return best;
}

/** A resolved journal row: a closed trade or a measured time stop. */
function isResolved(row) {
  return isClosed(row) || (row && row.outcome === "expired");
}

/**
 * @param {object} input
 * @param {{open: Array, history: Array}} input.tracker   signaltracker.load()
 * @param {Array} input.journal                            journal.readJournal().entries
 * @param {object} [input.executor]                        executor.status()
 * @param {object} [input.shadow]                          shadow.status()
 */
function reconcile({ tracker, journal, executor, shadow } = {}) {
  const open = (tracker && tracker.open) || [];
  const history = (tracker && tracker.history) || [];
  const entries = journal || [];

  const trackedClosed = count(history, isClosed);
  const trackedOther = history.length - trackedClosed; // expiries

  const sent = entries.filter((e) => e.status !== "held");
  const held = entries.filter((e) => e.status === "held");
  const journalClosed = count(sent, isClosed);
  const heldResolved = count(held, isClosed);
  const journalResolved = journalClosed + heldResolved;

  // Match every resolved journal row to the tracker row behind it.
  const index = indexTracker(tracker);
  const used = new Set();
  const unmatched = [];
  for (const e of entries.filter(isResolved)) {
    const hit = matchTracked(e, index, used);
    if (hit) used.add(hit);
    else unmatched.push(e);
  }
  const unmatchedSent = unmatched.filter((e) => e.status !== "held");
  const unmatchedHeld = unmatched.filter((e) => e.status === "held");

  // The other direction: a tracked result with no journal row at all.
  const missingRows = history.filter((h) => isClosed(h) && !used.has(h));

  const live = {
    open: (executor && executor.openCount) || 0,
    closed: (executor && executor.closedCount) || 0,
  };
  const shadowBook = {
    open: (shadow && shadow.openCount) || 0,
    closed: (shadow && shadow.closedCount) || 0,
    refusedToday: (shadow && shadow.refusedToday) || 0,
  };

  // Gaps in both directions, because both are real things to know about.
  // A held row with no tracker partner is not a gap: refusals are priced by the
  // journal and the shadow book, and the tracker was never asked to hold them.
  const gaps = [];
  if (missingRows.length) {
    gaps.push(
      `${missingRows.length} tracked result${missingRows.length === 1 ? "" : "s"} closed without a journal entry — the journal back-fills those on the next start`
    );
  }
  if (unmatchedSent.length) {
    gaps.push(
      `${unmatchedSent.length} delivered result${unmatchedSent.length === 1 ? "" : "s"} closed with no tracker record left — the result was measured when the trade closed, but the tracker keeps only its latest 200 signals`
    );
  }

  return {
    books: {
      // Signals: what the app decided, delivered or not.
      signals: { open: open.length, closed: trackedClosed, expired: trackedOther },
      // The live/paper account: what was actually ordered.
      live,
      // The shadow book: what the gate's refusals would have been worth.
      shadow: shadowBook,
    },
    journal: {
      logged: entries.length,
      sent: sent.length,
      held: held.length,
      closedDelivered: journalClosed,
      heldResolved,
      open: count(sent, (e) => e.outcome == null),
    },
    // Which rows can be tied to a tracked signal, counted by identity. The
    // headline R is built from resolved rows, so this is the label that says
    // whether the book behind it is still complete.
    bookCheck: {
      resolved: journalResolved + count(sent, (e) => e.outcome === "expired"),
      tracked: used.size,
      untracked: unmatched.length,
      untrackedDelivered: unmatchedSent.length,
      untrackedHeld: unmatchedHeld.length,
      untrackedRows: unmatched.slice(0, MAX_LISTED).map((e) => ({
        id: e.id || null,
        at: e.at || null,
        symbol: e.symbol || null,
        side: e.side || null,
        status: e.status || null,
        outcome: e.outcome || null,
        rNet: e.rNet != null ? e.rNet : e.rMultiple != null ? e.rMultiple : null,
        reason:
          e.status === "held"
            ? "held back by a gate; priced in the journal and the shadow book, never held by the tracker"
            : "measured at close, but the tracker now keeps only its latest 200 signals",
      })),
    },
    consistent: gaps.length === 0,
    gaps,
    note:
      "Signals are what the app decided (delivered or held back); live is what was ordered; shadow is what the refusals would have paid. They are different books and are counted apart on purpose.",
  };
}

module.exports = { reconcile, isClosed, indexTracker, matchTracked };
