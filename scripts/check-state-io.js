/*
 * Scratch check, not part of the app: does the state-folder counter count the
 * operations a save really performs, and does it see the unchanged-write skip?
 *
 * The files go to a temp directory and are named like state files, because the
 * counter recognises a state file by its name — the same rule it uses in
 * production, where the name is all it looks at. Nothing here touches the
 * repo's own ledger.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "state-io-"));

// Required first: it patches fs, and the writer must be loaded after the patch
// so the writer's own read/write/rename calls are the counted ones.
const stateIO = require("../server/stateIO");
const { writeJson } = require("../server/atomicWrite");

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

function row(name) {
  return stateIO.summary().files.find((entry) => entry.file === name) || {};
}

/* A first save: tmp write + rename, plus the comparison read that found nothing. */
check("first save wrote", writeJson(path.join(TMP, "alerts.json"), { a: 1 }), true);
check("alerts.json writes", row("alerts.json").writes, 1);
check("alerts.json renames", row("alerts.json").renames, 1);
check("alerts.json reads", row("alerts.json").reads, 1); // the read of a file not yet there

check("alerts.json skipped", row("alerts.json").skipped, 0);
check("alerts.json content", JSON.parse(fs.readFileSync(path.join(TMP, "alerts.json"), "utf-8")), { a: 1 });

/* The same value again: one read, no write, one skip. */
check("second save skipped", writeJson(path.join(TMP, "alerts.json"), { a: 1 }), false);
check("alerts.json writes after skip", row("alerts.json").writes, 1);
check("alerts.json renames after skip", row("alerts.json").renames, 1);
check("alerts.json reads after skip", row("alerts.json").reads, 3); // skip check + the content check above
check("alerts.json skipped after skip", row("alerts.json").skipped, 1);

/* A changed value is written again. */
check("third save wrote", writeJson(path.join(TMP, "alerts.json"), { a: 2 }), true);
check("alerts.json writes after change", row("alerts.json").writes, 2);
check("alerts.json renames after change", row("alerts.json").renames, 2);

/* A caller whose value always differs can skip the comparison read: a beat and
 * a bumped counter are the two in the app, and both were paying for a read that
 * could only ever say "different". */
check("stamped save wrote", writeJson(path.join(TMP, "heartbeat.json"), { at: 1 }, 0, { compare: false }), true);
check("stamped save skipped no read", row("heartbeat.json").reads, 0);
check("stamped save written once", row("heartbeat.json").writes, 1);
check("stamped save renamed once", row("heartbeat.json").renames, 1);
check("stamped save is on disk", JSON.parse(fs.readFileSync(path.join(TMP, "heartbeat.json"), "utf-8")), { at: 1 });

/* The same value again with the comparison still off: written, not skipped. The
 * caller is trusted to know its own value moved, and the cost of being wrong is
 * one redundant save, never a lost one. */
const stampedReads = row("heartbeat.json").reads;
check("unchanged stamped save still wrote", writeJson(path.join(TMP, "heartbeat.json"), { at: 1 }, 0, { compare: false }), true);
check("unchanged stamped save wrote twice", row("heartbeat.json").writes, 2);
check("unchanged stamped save read nothing", row("heartbeat.json").reads - stampedReads, 0);

/* A file that is not state is passed through and not counted. */
const other = path.join(TMP, "notes.txt");
fs.writeFileSync(other, "not state");
check("unrelated file counted", stateIO.summary().files.some((entry) => entry.file === "notes.txt"), false);

/* A per-file number and the totals agree. */
const summary = stateIO.summary();
const sumOfFiles = summary.files.reduce((sum, entry) => sum + entry.operations, 0);
check("totals match the files", summary.totals.operations, sumOfFiles);
check("since is ISO", /^\d{4}-\d{2}-\d{2}T/.test(summary.since), true);
check("window is stated", summary.countsAreSinceBoot, true);

/* Asking for the numbers does not change them. */
const before = stateIO.summary().totals.operations;
stateIO.summary();
check("summary is read-only", stateIO.summary().totals.operations, before);

fs.rmSync(TMP, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
