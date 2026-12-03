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
 * This is a cache of parsed contents, never a second source of truth: the file
 * on disk stays the ledger, and a restart begins with a plain read.
 */

const cache = new Map();
let cycle = 0;

/** A new cycle: nothing read in the last one is assumed still current. */
function tick() {
  cycle += 1;
  cache.clear();
}

/**
 * The value `load` returns, computed only on the first ask in this cycle. A
 * failure is cached too — a file that cannot be read will not read better a
 * millisecond later in the same cycle — and the loader decides what a failure
 * looks like (null, {}, a default).
 */
function get(name, load) {
  if (cache.has(name)) return cache.get(name);
  const value = load();
  cache.set(name, value);
  return value;
}

/** Forget one file, after a write has changed it. */
function drop(name) {
  cache.delete(name);
}

/** What is held right now, for a test or a readout. */
function stats() {
  return { cycle, cached: [...cache.keys()] };
}

module.exports = { tick, get, drop, stats };
