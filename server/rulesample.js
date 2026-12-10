/**
 * When did this sample start, and were the rules the same throughout?
 *
 * Mixing two rule sets in one sample is the quiet way a losing change looks
 * like a winning book: the trades before an edit and the trades after it are
 * scored as if one rule produced both. So the entry, stop, target and sizing
 * settings are folded into one fingerprint. When that fingerprint changes, the
 * clean sample restarts at the next close — the old trades stay in the ledger
 * (nothing is rewritten), but they no longer count toward the current sample.
 *
 * The marker says three things on the page: the date the current sample began,
 * how many closes it holds, and when a rule last changed.
 */

const { writeJson } = require("./atomicWrite");
const stateDir = require("./stateDir");
const settings = require("./settings");
const stops = require("./stops");
const timeframes = require("./timeframes");
const { holdoutStatus } = require("./proof");

const FILE_NAME = "rulesample.json";

function file() {
  return stateDir.file(FILE_NAME);
}

/**
 * The settings that define a trade. Read defensively: a marker that throws is
 * worse than a marker that says "unchanged", because it would reset the sample
 * on every request.
 */
function currentRules() {
  try {
    const trading = settings.getTradingConfig();
    const exec = settings.getExecConfig();
    const exploration = exec.exploration || {};
    const live = exec.liveEvidence || {};
    return {
      entry: {
        timeframe: timeframes.entry(),
        htfFilter: trading.mtfFilter !== false,
        minConfluence: Number(trading.minConfluence) || 0,
        // These are the path's own constants: the stop is set beyond the
        // 20-bar sweep with half an ATR of clearance, and the target is 2R.
        stopBufferAtr: 0.5,
        sweepBars: 20,
      },
      target: { r: 2 },
      stop: {
        breakevenAtR: stops.BREAKEVEN_AT_R,
        lockFromR: stops.LOCK_FROM_R,
        keepR: stops.KEEP_R,
        partialAtR: stops.PARTIAL_AT_R,
        partialFraction: stops.PARTIAL_FRACTION,
      },
      sizing: {
        riskPercent: Number(trading.riskPercent) || 0,
        mode: exec.mode || null,
        explorationMultiplier: Number(exploration.sizeMultiplier) || 0,
        liveEvidenceMultiplier: Number(live.sizeMultiplier) || 0,
      },
    };
  } catch {
    return { unavailable: true };
  }
}

/** A short stable hash, so the fingerprint can be printed and compared. */
function fingerprintOf(rules) {
  const text = JSON.stringify(rules);
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h * 33) ^ text.charCodeAt(i)) >>> 0;
  return h.toString(36).padStart(7, "0");
}

function read() {
  try {
    const raw = require("fs").readFileSync(file(), "utf8").trim();
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function write(state) {
  try {
    writeJson(file(), state, 2);
  } catch {
    // A marker that cannot be saved must not stop a close or a page.
  }
}

function describe(state, closed, now) {
  const holdout = holdoutStatus(now);
  if (!state || !state.fingerprint) {
    return {
      established: false,
      fingerprint: null,
      sampleStartAt: null,
      tradesSince: null,
      lastRuleChangeAt: null,
      holdout,
      note: "the sample marker has not been written yet; it starts on the next close or page read",
    };
  }
  const since = Math.max(0, Number(closed) - Number(state.tradesAtStart || 0));
  return {
    established: true,
    fingerprint: state.fingerprint,
    sampleStartAt: state.sampleStartAt || null,
    tradesSince: since,
    lastRuleChangeAt: state.lastRuleChangeAt || null,
    rules: state.rules || null,
    holdout,
    note: state.lastRuleChangeAt
      ? "a rule changed on this date, so the sample restarts from it; trades before it belong to the old rules"
      : "no rule has changed since the sample started",
  };
}

/** Read-only: what the marker says now, without writing anything. */
function status({ closed = 0, now = Date.now() } = {}) {
  return describe(read(), closed, now);
}

/**
 * Compare the current rules with the stored ones and move the marker when they
 * differ. Called on a page read and on the audit; it writes only on a change.
 */
function track({ closed = 0, now = Date.now(), rules = null } = {}) {
  const current = rules || currentRules();
  const fingerprint = fingerprintOf(current);
  const state = read();
  const at = new Date(now).toISOString();

  if (!state || !state.fingerprint) {
    const fresh = {
      fingerprint,
      sampleStartAt: at,
      lastRuleChangeAt: null,
      tradesAtStart: Number(closed) || 0,
      rules: current,
    };
    write(fresh);
    return { ...describe(fresh, closed, now), changed: true };
  }

  if (state.fingerprint !== fingerprint) {
    const changed = {
      fingerprint,
      sampleStartAt: at,
      lastRuleChangeAt: at,
      tradesAtStart: Number(closed) || 0,
      rules: current,
    };
    write(changed);
    return { ...describe(changed, closed, now), changed: true };
  }

  return { ...describe(state, closed, now), changed: false };
}

module.exports = { FILE_NAME, currentRules, fingerprintOf, status, track };
