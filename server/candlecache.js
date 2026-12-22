/**
 * Persistent candle cache for the research lab.
 *
 * The live watcher keeps its own 3-minute in-memory cache and never reads this
 * folder, so current quotes and live candles stay fresh. Research runs (the
 * edge lab and the study scripts) ask for years of old candles and the same
 * series over and over across tests and versions. Fetching them again for every
 * test is what made one test take minutes: Deriv rate-limits long pulls and
 * every retry waits. This cache stores each series once on disk under a key
 * that names the provider, symbol, interval, range and hold-out cut. A repeat
 * run reads the file instead of the feed.
 *
 * The sealed hold-out (2026-12-10 to 2027-01-09) is never stored: callers cut
 * bars before they are saved, and the key includes the cut time so a cut series
 * and an uncut series can never be mixed.
 *
 *   CANDLE_CACHE_DIR       folder to use (default: <project>/.candle-cache)
 *   CANDLE_CACHE_TTL_MS    how long a saved file is reused (default: 24 hours)
 */

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const ROOT = path.join(__dirname, "..");
const DEFAULT_DIR = path.join(ROOT, ".candle-cache");
const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;
const HOLDOUT_START_MS = Date.parse("2026-12-10T00:00:00Z");

const stats = { hits: 0, misses: 0, writes: 0, bytes: 0 };

function dir() {
  return path.resolve(process.env.CANDLE_CACHE_DIR || DEFAULT_DIR);
}

function ttlMs() {
  const n = Number(process.env.CANDLE_CACHE_TTL_MS);
  return Number.isFinite(n) && n >= 0 ? n : DEFAULT_TTL_MS;
}

/** The hold-out cut in force for this process, or null when none is set. */
function holdoutCutMs() {
  const raw = process.env.CANDLE_HOLDOUT_CUT;
  if (raw == null || String(raw).trim() === "") return null;
  const n = Number(raw);
  const ms = Number.isFinite(n) && n > 0 ? n : Date.parse(String(raw));
  if (!Number.isFinite(ms)) throw new Error(`CANDLE_HOLDOUT_CUT is not a date: ${raw}`);
  return ms;
}

/** Drop every bar at or after the cut. Never keeps a hold-out bar. */
function cutBars(bars, cutMs) {
  const list = Array.isArray(bars) ? bars : [];
  if (!Number.isFinite(cutMs)) return list;
  const kept = list.filter((b) => Number(b && b.t) < cutMs);
  if (kept.length && Number(kept[kept.length - 1].t) >= cutMs) {
    throw new Error("hold-out cut failed");
  }
  return kept;
}

function fileFor(key) {
  const hash = crypto.createHash("sha1").update(String(key)).digest("hex").slice(0, 12);
  const safe = String(key)
    .replace(/[^A-Za-z0-9._-]+/g, "_")
    .slice(0, 90);
  return path.join(dir(), `${safe}-${hash}.json`);
}

/**
 * Read one saved series. Returns null when missing, unreadable or older than
 * the TTL. The caller still checks the bars it gets back.
 */
function load(key, opts = {}) {
  const file = fileFor(key);
  try {
    const stat = fs.statSync(file);
    const ttl = opts.ttl != null ? opts.ttl : ttlMs();
    if (ttl >= 0 && Date.now() - stat.mtimeMs > ttl) {
      stats.misses += 1;
      return null;
    }
    const raw = fs.readFileSync(file, "utf-8");
    const entry = JSON.parse(raw);
    if (!entry || !Array.isArray(entry.bars) || !entry.bars.length) {
      stats.misses += 1;
      return null;
    }
    stats.hits += 1;
    stats.bytes += raw.length;
    return entry;
  } catch {
    stats.misses += 1;
    return null;
  }
}

/** Save one series atomically, so a killed run cannot leave half a file. */
function save(key, entry) {
  try {
    fs.mkdirSync(dir(), { recursive: true });
    const file = fileFor(key);
    const tmp = `${file}.${process.pid}.tmp`;
    const body = JSON.stringify({ ...entry, savedAt: new Date().toISOString() });
    fs.writeFileSync(tmp, body);
    fs.renameSync(tmp, file);
    stats.writes += 1;
    return true;
  } catch {
    return false;
  }
}

function cacheStats() {
  return { ...stats, dir: dir(), ttlMs: ttlMs() };
}

function resetStats() {
  stats.hits = 0;
  stats.misses = 0;
  stats.writes = 0;
  stats.bytes = 0;
}

module.exports = {
  dir,
  ttlMs,
  holdoutCutMs,
  cutBars,
  load,
  save,
  stats: cacheStats,
  resetStats,
  HOLDOUT_START_MS,
  DEFAULT_DIR,
};
