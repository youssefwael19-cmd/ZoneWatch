/**
 * The watcher's own liveness stamp.
 *
 * /healthz is the one endpoint that answers 503 when the watcher is wedged, so
 * the stamp it reads has to describe the watcher at the moment it was taken,
 * not a cached copy of an older one. That is why the cache here is refreshed by
 * the writer: every beat this process stamps is put in the cache as it is
 * written, so a reader in this process always sees the newest beat without a
 * disk read, and the folder is only asked again when the window runs out (to
 * pick up an edit made on the host behind the app) or when a save drops the
 * entry.
 *
 * Beat frequency is the caller's to decide, because it is expressed in watch
 * cycles and the watch interval is set there. A beat is a write and a rename on
 * a metered folder, so it is stamped far less often than the cycle runs; the
 * staleness limits in index.js move with that interval so a quiet beat can
 * never be reported as a stale watcher.
 */

const fs = require("fs");
const { writeJson } = require("./atomicWrite");
const cycleCache = require("./cycleCache");

const FILE = require("./stateDir").file("heartbeat.json");
const NAME = "heartbeat.json";

// How long a beat may be served before the folder is asked again. Only a hand
// edit can make the file differ from the held copy: this process is its only
// writer, and every write refreshes the entry.
const REFRESH_MS = 5 * 60 * 1000;

let lastBeatAt = 0;

function parse() {
  try {
    const raw = fs.readFileSync(FILE, "utf-8").trim();
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

/** The last stamp, or null when there is none yet. Callers only read it. */
function read() {
  const beat = cycleCache.get(NAME, parse, { ttl: REFRESH_MS });
  if (!beat || typeof beat !== "object") return null;
  // A copy per caller: the stamp is read by the liveness check and by the crew
  // panel, and neither should be able to change what the other one sees.
  return { ...beat };
}

/**
 * Stamp the heartbeat, at most once every `everyMs` unless forced. Returns the
 * stamp that was written, or null when this call was throttled or failed.
 */
function write({ everyMs = 0, force = false } = {}) {
  const now = Date.now();
  if (!force && everyMs > 0 && now - lastBeatAt < everyMs) return null;
  lastBeatAt = now;
  const beat = { at: now, iso: new Date(now).toISOString() };
  try {
    // No comparison read: the stamp carries the current millisecond, so it can
    // never equal what is already on disk. The beat is then a write and a
    // rename — the two operations it has to be — and nothing else.
    writeJson(FILE, beat, 0, { compare: false });
  } catch {
    // A failed write leaves the old stamp in the cache, which is exactly what
    // the staleness check should see.
    return null;
  }
  // Newer than whatever the cache held, and we already have the bytes: put it
  // there instead of paying a read to fetch back what was just written.
  cycleCache.set(NAME, beat, { ttl: REFRESH_MS });
  return beat;
}

module.exports = { read, write, FILE, REFRESH_MS };
