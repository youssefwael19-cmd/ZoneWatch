/*
 * Scratch check, not part of the app: does the Twelve Data counter roll over to
 * a new day and reach the folder at once, and does an ordinary call inside the
 * five-minute write gap stay in memory instead?
 *
 * The rollover is the one save that cannot wait for the gap. A restart after
 * midnight would otherwise reload yesterday's exhausted count and refuse calls
 * the new day is allowed to make. The counter lives in a temp state folder here
 * so none of this touches the repo's own ledger.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

// Kept before stateIO patches fs: reading the budget off disk to see what was
// written must not be counted as an operation the app performed.
const rawRead = fs.readFileSync;

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "market-budget-"));
process.env.STATE_DIR = TMP;

const stateIO = require("../server/stateIO");
const stateDir = require("../server/stateDir");
stateDir.prepare();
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

function row() {
  return stateIO.summary().files.find((entry) => entry.file === "market-budget.json") || {};
}

const BUDGET = stateDir.file("market-budget.json");

function onDisk() {
  return JSON.parse(rawRead(BUDGET, "utf-8"));
}

/* Yesterday used almost all of the allowance, as a busy trading day would. */
writeJson(BUDGET, { day: "2020-01-01", twelve: 780 });

const market = require("../server/market");

// A readout loads the saved counter once, as the app's first call would. It is
// cached for the life of the process, so the counts below start after it.
market.providerInfo();
const seededWrites = row().writes;
const seededReads = row().reads;

/* The first call of a new day is a rollover: the saved count is reset and the
 * new day is written straight away, even though this process has not saved
 * anything yet (and so the gap would have allowed a write anyway). */
check("a call on a new day is allowed", market.spendTwelve("2026-12-05"), true);
check("the new day reaches the folder", onDisk().day, "2026-12-05");
check("the count restarts at one", onDisk().twelve, 1);
check("the rollover save wrote once", row().writes - seededWrites, 1);
check("the rollover save compares nothing", row().reads - seededReads, 0);

/* A second call inside the five-minute gap is counted in memory and does not
 * touch the folder: the whole point of holding the counter. */
const gapWrites = row().writes;
const gapReads = row().reads;
check("a second call the same day is allowed", market.spendTwelve("2026-12-05"), true);
check("a call inside the gap writes nothing", row().writes - gapWrites, 0);
check("a call inside the gap reads nothing", row().reads - gapReads, 0);

/* Now the day turns over while the gap is still closed. A plain save would be
 * throttled here; the rollover must not be. */
const afterGapWrites = row().writes;
const afterGapReads = row().reads;
check("the day turns over mid-gap", market.spendTwelve("2026-12-06"), true);
check("the rollover ignores the write gap", row().writes - afterGapWrites, 1);
check("the rollover skips the comparison read", row().reads - afterGapReads, 0);
check("the folder has the new day", onDisk().day, "2026-12-06");
check("the folder restarts the count", onDisk().twelve, 1);

/* The allowance is the full 780 calls on that day, and the last one past it is
 * refused without touching the folder. */
let allowed = 1;
let stillAllowed = true;
const beforeExhaustWrites = row().writes;
while (stillAllowed) {
  stillAllowed = market.spendTwelve("2026-12-06");
  if (stillAllowed) allowed++;
}
check("a day allows the full allowance", allowed, 780);
check("the call over the allowance is refused", market.spendTwelve("2026-12-06"), false);
check("exhausting the allowance writes nothing more", row().writes - beforeExhaustWrites, 0);

/* A restart continues from the saved count instead of handing the day a fresh
 * allowance: that is the bug the persisted counter exists to stop. */
delete require.cache[require.resolve("../server/market")];
const restarted = require("../server/market");
check("a restarted process allows the next day", restarted.spendTwelve("2026-12-07"), true);
check("the restart writes the new day", onDisk().day, "2026-12-07");
check("the restart starts the count at one", onDisk().twelve, 1);

/* And a restart the same day carries the saved number forward rather than
 * starting again at zero. */
writeJson(BUDGET, { day: "2026-12-08", twelve: 400 });
delete require.cache[require.resolve("../server/market")];
const again = require("../server/market");
again.spendTwelve("2026-12-08");
check("a same-day restart continues the count", onDisk().twelve, 401);

fs.rmSync(TMP, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
