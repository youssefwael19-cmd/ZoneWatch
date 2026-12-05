/*
 * Scratch check, not part of the app: do the ten bundled ledgers cost one read
 * per refresh instead of ten, and does a save still show up without a read?
 *
 * The state files go to a temp directory: STATE_DIR is set and stateDir is
 * prepared before any module resolves a path, so this cannot touch the repo's
 * own ledger.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "state-files-"));
process.env.STATE_DIR = TMP;

// Before the modules: counts the fs calls the checks below make.
const stateIO = require("../server/stateIO");
const stateDir = require("../server/stateDir");
stateDir.prepare();
const stateFiles = require("../server/stateFiles");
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
  return stateIO.summary().files.find((entry) => entry.file === name) || { reads: 0, writes: 0, renames: 0 };
}
function reads(name) {
  return row(name).reads;
}
function memberReads() {
  return stateFiles.MEMBERS.reduce((sum, name) => sum + reads(name), 0);
}
function clockShift(ms) {
  const real = Date.now;
  Date.now = () => real() + ms;
  return () => {
    Date.now = real;
  };
}

/* ---------------- boot: the members are read once, the bundle written ---------------- */

const beforeSeed = memberReads();
check("an unwritten member reads as empty", stateFiles.text("recap.json"), "");
check("the first ask reads all ten members", memberReads() - beforeSeed, 10);
check("boot writes the bundle once", row(stateFiles.BUNDLE).writes, 1);
check(
  "boot reads the bundle it just wrote not at all",
  reads(stateFiles.BUNDLE),
  0
);

/* ---------------- a window: any number of asks, no reads ---------------- */

const busyMembers = memberReads();
const busyBundle = reads(stateFiles.BUNDLE);
for (let round = 0; round < 50; round++) {
  for (const name of stateFiles.MEMBERS) stateFiles.text(name);
}
check("50 asks per member read no member", memberReads() - busyMembers, 0);
check("50 asks per member read no bundle", reads(stateFiles.BUNDLE) - busyBundle, 0);
check("a member is not a bundled name", (() => {
  try {
    stateFiles.text("settings.json");
    return "no error";
  } catch {
    return "refused";
  }
})(), "refused");

/* ---------------- a refresh: one read for all ten ---------------- */

const refreshFrom = { members: memberReads(), bundle: reads(stateFiles.BUNDLE), writes: row(stateFiles.BUNDLE).writes };
const restore = clockShift(stateFiles.REFRESH_MS + 1000);
check("a refresh serves the member", stateFiles.text("shadow.json"), "");
check("a refresh reads one bundle, not ten members", {
  members: memberReads() - refreshFrom.members,
  bundle: reads(stateFiles.BUNDLE) - refreshFrom.bundle,
}, { members: 0, bundle: 1 });
check("a quiet refresh rewrites nothing", row(stateFiles.BUNDLE).writes - refreshFrom.writes, 0);
restore();

/* ---------------- a save: held at once, no read, folded in on refresh ---------------- */

const recapFile = stateDir.file("recap.json");
const saveFrom = { members: memberReads(), bundle: reads(stateFiles.BUNDLE), writes: row(stateFiles.BUNDLE).writes };
writeJson(recapFile, { lastSentWeek: "2026-11-30" }, 2, { compare: false });
check("a save is visible with no read", stateFiles.text("recap.json").includes("2026-11-30"), true);
check("a save costs no member read", memberReads() - saveFrom.members, 0);
check("a save costs no bundle read", reads(stateFiles.BUNDLE) - saveFrom.bundle, 0);

// Far enough past the window the quiet refresh just opened, whatever it was
// opened at.
const afterSave = clockShift(stateFiles.REFRESH_MS * 3);
check("the saved value survives its refresh", stateFiles.text("recap.json").includes("2026-11-30"), true);
check("a dirty refresh reads nothing", {
  members: memberReads() - saveFrom.members,
  bundle: reads(stateFiles.BUNDLE) - saveFrom.bundle,
}, { members: 0, bundle: 0 });
check("a dirty refresh writes the bundle once", row(stateFiles.BUNDLE).writes - saveFrom.writes, 1);
afterSave();

const bundle = JSON.parse(fs.readFileSync(stateDir.file(stateFiles.BUNDLE), "utf-8"));
check("the bundle holds every member", Object.keys(bundle.files).sort(), [...stateFiles.MEMBERS].sort());
check("the bundle holds the saved text", bundle.files["recap.json"].includes("2026-11-30"), true);

/* ---------------- an edit from outside: a reset reads it ---------------- */

const executorFile = stateDir.file("executor.json");
fs.writeFileSync(executorFile, JSON.stringify({ balance: 999, open: [], closed: [] }), "utf-8");
const beforeReset = memberReads();
stateFiles.reset();
check("a reset reads the members again", stateFiles.text("executor.json").includes("999"), true);
check("...all ten of them", memberReads() - beforeReset, 10);

console.log(`\n${passed} passed, ${failed} failed`);
fs.rmSync(TMP, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
