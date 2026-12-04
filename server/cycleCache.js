/**
 * Read a state file at most once per watch cycle.
 *
 * The counter at /api/state-io showed where the folder traffic really went: not
 * in the few bytes the app keeps, but in the same file being read and re-parsed
 * from disk dozens of times inside one cycle, because every caller asked for it
 * again. On a host that meters operations on a mounted folder that is the whole
 * bill, and none of those repeats could ever return anything new — nothing but
 * this process writes these files, and every write lands between cycles or is
 * followed by the cache being dropped for that file.
 *
 * So a cycle is the unit of freshness:
 *
 *   tick()          called once when a new watch cycle starts, clears everything
 *   get(name, load) parse the file on first ask in this cycle, hand back the
 *                   same value to every other caller
 *   drop(name)      a write has just replaced the file; the next ask re-reads
 *
 * The write path calls drop() itself (atomicWrite.js), so a reader that runs
 * after a save in the same cycle still sees the saved value rather than the one
 * it read before it.
 *
 * A cycle is the wrong unit for a file that only this process writes and only
 * when a long job finishes. brain.json is one: 700 kB of measured verdicts,
 * written a handful of times a day, and read by the gate for every market on
 * every cycle — ~6 GB/day of re-reading a file that had not changed. So is
 * signals.json (230 kB of tracked trades, read for every market's touch) and
 * promotions.json (2 kB, but asked for several times a cycle and about once a
 * second in total). Nobody can change them between two consecutive reads except
 * this process, and a write drops the entry, so the cycle boundary was only
 * ever buying a fresh parse of the same bytes.
 *
 * For those a caller may pass a `ttl`: the value then survives tick() and is
 * re-read from disk once that many milliseconds have passed. A save still drops
 * it immediately, so an in-process change is never older than the write. The
 * ttl is not a lock — it is the answer to "how stale could a hand edit of this
 * file be?", kept short enough that an edit at the host still lands inside the
 * window a live gate would consider current.
 *
 * This is a cache of parsed contents, never a second source of truth: the file
 * on disk stays the ledger, and a restart begins with a plain read.
 */

const cache = new Map();
let cycle = 0;

/** A new cycle: nothing read in the last one is assumed still current. */
function tick() {
  cycle += 1;
  for (const [name, entry] of cache) {
    // A file with its own ttl is not expired by the clock on the wall but by
    // its own window, which does not care how many cycles went by.
    if (!entry.ttl) cache.delete(name);
  }
}

/**
 * The value `load` returns, computed only on the first ask in this cycle (or,
 * with a ttl, the first ask after that window ran out). A failure is cached too
 * — a file that cannot be read will not read better a millisecond later in the
 * same cycle — and the loader decides what a failure looks like (null, {}, a
 * default).
 */
function get(name, load, opts = {}) {
  const ttl = Number(opts.ttl) > 0 ? Number(opts.ttl) : 0;
  const held = cache.get(name);
  if (held && (!held.ttl || Date.now() < held.expiresAt)) return held.value;
  const value = load();
  cache.set(name, { value, ttl, expiresAt: ttl ? Date.now() + ttl : 0 });
  return value;
}

/** Forget one file, after a write has changed it. */
function drop(name) {
  cache.delete(name);
}

/**
 * Record a value this process has just written, so the next reader gets it
 * without asking the folder for bytes it already has. The save path drops the
 * entry before calling this (atomicWrite.js), so the stored value is always the
 * one that landed on disk last; the ttl only ever controls when an edit made
 * outside this process is picked up.
 */
function set(name, value, opts = {}) {
  const ttl = Number(opts.ttl) > 0 ? Number(opts.ttl) : 0;
  cache.set(name, { value, ttl, expiresAt: ttl ? Date.now() + ttl : 0 });
}

/** What is held right now, for a test or a readout. */
function stats() {
  return {
    cycle,
    cached: [...cache.entries()].map(([name, entry]) => ({
      name,
      ttl: entry.ttl,
      expiresAt: entry.expiresAt ? new Date(entry.expiresAt).toISOString() : null,
    })),
  };
}

module.exports = { tick, get, drop, set, stats };
