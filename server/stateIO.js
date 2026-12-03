/**
 * Count what the app actually asks of its state folder.
 *
 * The lease on a metered host is measured in operations on the mounted folder,
 * not in bytes the app means to keep, so the honest question is not "how big is
 * the ledger" but "how many reads and writes does the app issue, to which file".
 * Guessing that from the code is how a ten-second watcher looks cheap while the
 * host bill says otherwise.
 *
 * This module watches the four calls that touch a state file — read, write,
 * append, rename — and keeps a counter per file name. Nothing else changes:
 * every call is passed straight through to the real fs function, nothing is
 * cached, nothing is written to disk. A no-op save that atomicWrite.js decides
 * not to perform is recorded as `skipped`, which is the number that says whether
 * the unchanged-write skip is doing anything on the live host.
 *
 * Counted per file:
 *   reads     readFileSync calls   (atomicWrite's comparison read is one; a read
 *             of a file that is not there yet still counts, because the host is
 *             asked for it either way)
 *   writes    writeFileSync calls  (the tmp file of an atomic save)
 *   renames   renameSync calls     (tmp -> target, the second half of that save)
 *   appends   appendFileSync calls
 *   skipped   saves that found the file already correct and wrote nothing
 *   kbRead/kbWritten   bytes, for scale only
 *
 * Only names in stateDir.FILES count. Everything else — code, package.json, a
 * trade file the user uploaded — passes through unmeasured, so the numbers stay
 * about the ledger.
 */

const fs = require("fs");
const path = require("path");
const stateDir = require("./stateDir");

const NAMES = new Set(stateDir.FILES);

// Temp names a state save uses: `alerts.json.1234.tmp`, `alerts.json.1234.storetmp`.
const TEMP_RE = /^(.+\.json)\.[^/]*tmp$/;

/** The state file a path belongs to, or null when it is not one. */
function keyFor(file) {
  if (typeof file !== "string") {
    if (Buffer.isBuffer(file)) file = file.toString();
    else return null;
  }
  const base = path.basename(file);
  if (NAMES.has(base)) return base;
  const temp = TEMP_RE.exec(base);
  if (temp && NAMES.has(temp[1])) return temp[1];
  return null;
}

const entries = new Map();

function entryFor(name) {
  let entry = entries.get(name);
  if (!entry) {
    entry = {
      file: name,
      reads: 0,
      writes: 0,
      renames: 0,
      appends: 0,
      skipped: 0,
      bytesRead: 0,
      bytesWritten: 0,
      lastReadAt: null,
      lastWriteAt: null,
    };
    entries.set(name, entry);
  }
  return entry;
}

function bytesOf(data) {
  if (typeof data === "string") return Buffer.byteLength(data);
  if (Buffer.isBuffer(data)) return data.length;
  if (data && ArrayBuffer.isView(data)) return data.byteLength;
  return 0;
}

/* ------------------------------------------------------------------ *
 * The four instrumented calls
 *
 * Each wrapper resolves the state file, records, and then does exactly the
 * call it replaced — including throwing the same error at the same moment.
 * ------------------------------------------------------------------ */

const originals = {
  readFileSync: fs.readFileSync,
  writeFileSync: fs.writeFileSync,
  appendFileSync: fs.appendFileSync,
  renameSync: fs.renameSync,
};

function noteRead(name, bytes) {
  const entry = entryFor(name);
  entry.reads += 1;
  entry.bytesRead += bytes;
  entry.lastReadAt = Date.now();
}

fs.readFileSync = function readFileSync(file, ...rest) {
  const name = keyFor(file);
  let result;
  try {
    result = originals.readFileSync.call(fs, file, ...rest);
  } catch (err) {
    // A missing file is still a lookup on the folder, and a host metering
    // operations may well charge for it: count the attempt, then rethrow.
    if (name) noteRead(name, 0);
    throw err;
  }
  if (name) noteRead(name, bytesOf(result));
  return result;
};

fs.writeFileSync = function writeFileSync(file, data, ...rest) {
  originals.writeFileSync.call(fs, file, data, ...rest);
  const name = keyFor(file);
  if (name) {
    const entry = entryFor(name);
    entry.writes += 1;
    entry.bytesWritten += bytesOf(data);
    entry.lastWriteAt = Date.now();
  }
};

fs.appendFileSync = function appendFileSync(file, data, ...rest) {
  originals.appendFileSync.call(fs, file, data, ...rest);
  const name = keyFor(file);
  if (name) {
    const entry = entryFor(name);
    entry.appends += 1;
    entry.bytesWritten += bytesOf(data);
    entry.lastWriteAt = Date.now();
  }
};

fs.renameSync = function renameSync(from, to, ...rest) {
  originals.renameSync.call(fs, from, to, ...rest);
  // The rename completes the save started by the tmp write, so it is attributed
  // to the destination and counted as its own operation.
  const name = keyFor(to);
  if (name) {
    const entry = entryFor(name);
    entry.renames += 1;
    entry.lastWriteAt = Date.now();
  }
};

/** A save atomicWrite.js looked at and deliberately did not perform. */
function noteSkip(file) {
  const name = keyFor(file);
  if (!name) return;
  entryFor(name).skipped += 1;
}

/* ------------------------------------------------------------------ *
 * Reading the counters
 * ------------------------------------------------------------------ */

const STARTED_AT = Date.now();

/**
 * The current numbers. Read-only: this never touches the folder, so asking for
 * the counters cannot itself show up in them.
 */
function summary() {
  const files = [...entries.values()]
    .map((entry) => ({
      file: entry.file,
      reads: entry.reads,
      writes: entry.writes,
      renames: entry.renames,
      appends: entry.appends,
      skipped: entry.skipped,
      operations: entry.reads + entry.writes + entry.renames + entry.appends,
      kbRead: Math.round(entry.bytesRead / 102.4) / 10,
      kbWritten: Math.round(entry.bytesWritten / 102.4) / 10,
      lastReadAt: entry.lastReadAt ? new Date(entry.lastReadAt).toISOString() : null,
      lastWriteAt: entry.lastWriteAt ? new Date(entry.lastWriteAt).toISOString() : null,
    }))
    .sort((a, b) => b.operations - a.operations);

  const totals = files.reduce(
    (sum, row) => {
      sum.reads += row.reads;
      sum.writes += row.writes;
      sum.renames += row.renames;
      sum.appends += row.appends;
      sum.skipped += row.skipped;
      sum.operations += row.operations;
      sum.kbRead += row.kbRead;
      sum.kbWritten += row.kbWritten;
      return sum;
    },
    { reads: 0, writes: 0, renames: 0, appends: 0, skipped: 0, operations: 0, kbRead: 0, kbWritten: 0 }
  );

  // Per hour since this process started. A redeploy resets it, which is the
  // honest window: the counters only ever describe this run.
  const hours = Math.max((Date.now() - STARTED_AT) / 3600000, 1 / 3600);
  totals.kbWritten = Math.round(totals.kbWritten * 10) / 10;
  totals.kbRead = Math.round(totals.kbRead * 10) / 10;
  const perHour = {
    operations: Math.round(totals.operations / hours),
    writes: Math.round((totals.writes + totals.renames + totals.appends) / hours),
    skipped: Math.round(totals.skipped / hours),
    kbWritten: Math.round((totals.kbWritten / hours) * 10) / 10,
  };

  return {
    since: new Date(STARTED_AT).toISOString(),
    uptimeSeconds: Math.round((Date.now() - STARTED_AT) / 1000),
    dir: stateDir.status().dir,
    countsAreSinceBoot: true,
    totals,
    perHour,
    files,
  };
}

module.exports = { summary, noteSkip, keyFor };
