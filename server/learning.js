/**
 * The learner — the part of the app that judges its own past calls.
 *
 * Every signal that was posted is tracked to a win, a loss or an expiry by
 * signaltracker.js. This module reads those closed results, groups them by
 * market / direction / setup type, and asks a plain question: has this kind of
 * trade actually made money, or has it lost money, by enough of a margin that
 * the app should stop doing it?
 *
 * The thresholds are deliberately conservative. With fewer than 10 closed
 * trades the app says "still learning" and changes nothing, because a 4-trade
 * sample is noise and acting on it is how systems thrash. Only once a group has
 * 15+ closed trades AND a t-statistic past -1.5 AND an average worse than
 * -0.15R does the learner mute that specific setup.
 *
 * Nothing here looks at the future, and nothing is fitted to a curve: the
 * learner only ever reads outcomes that have already happened.
 */

const fs = require("fs");
const path = require("path");
const { writeJson } = require("./atomicWrite");
const cycleCache = require("./cycleCache");

const tracker = require("./signaltracker");

const FILE = require("./stateDir").file("learning.json");

/*
 * This file is asked for far more often than it changes: every gate rejection
 * notes a suppressed signal, and each note used to cost a read, a write and a
 * rename on a folder that is billed per operation — a hundred odd writes an
 * hour for a list the dashboard shows as the last ten entries.
 *
 * So two things here are deliberately cheap. The parsed file is held for five
 * minutes (a save still drops it, so nothing this process writes is ever
 * hidden). And a note that arrives between saves is kept in memory, where the
 * dashboard reads it, until the next five-minute write carries it to disk. The
 * cost of that is a note made in the last five minutes before a restart being
 * lost; the file itself is only ever a display log, and the verdicts that
 * actually mute a setup are recomputed from signals.json on every call.
 */
const LEARNING_REFRESH_MS = 5 * 60 * 1000;

const MIN_JUDGE = 10; // below this, no verdict is offered
const MIN_SUPPRESS = 15; // below this, the app will not mute anything
const SUPPRESS_EXPECTANCY = -0.15; // R per trade
const SUPPRESS_TSTAT = -1.5;
const GOOD_EXPECTANCY = 0.1;
const GOOD_TSTAT = 1.5;
// What it takes for the app's own results to earn a half-size trade when the
// backtest has no champion for the market. Deliberately below the proof bar: a
// live sample is weaker evidence than 30 unseen backtest trades, so it buys half
// the risk, never the whole trade. Above the muting bar, because a market has to
// have done something right to be worth trying at all.
const LIVE_MIN = 20;
const LIVE_MIN_EXPECTANCY = 0.05;
const LIVE_MIN_TSTAT = 1.5;

/* ------------------------------ maths ------------------------------ */

function tStat(values) {
  const n = values.length;
  if (n < 2) return null;
  const mean = values.reduce((a, b) => a + b, 0) / n;
  const variance = values.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1);
  const sd = Math.sqrt(variance);
  // Identical results have no spread, and subtracting the mean leaves floating
  // point noise rather than an exact zero. Dividing by that noise produced a
  // t-statistic around 1e16, which clears every threshold in the app and would
  // call twenty identical trades proof of anything. No spread, no verdict.
  if (!Number.isFinite(sd) || sd <= 1e-9 * Math.max(1, Math.abs(mean))) return null;
  return Number((mean / (sd / Math.sqrt(n))).toFixed(2));
}

function groupKey(trade) {
  return [trade.symbol, trade.side, trade.confidence || "standard"].join("|");
}

/**
 * Turn closed trades into per-setup verdicts.
 * Exported so the logic can be tested without touching live data.
 */
function evaluate(history) {
  // Break-even trades stay in the sample. Dropping them would bias the
  // expectancy in whichever direction the missing 0R trades came from, and a
  // stop trailed to entry is exactly the outcome this count is full of.
  const closed = (history || []).filter(
    (h) => h.outcome === "win" || h.outcome === "loss" || h.outcome === "breakeven"
  );

  const groups = new Map();
  for (const t of closed) {
    const key = groupKey(t);
    if (!groups.has(key)) {
      groups.set(key, { symbol: t.symbol, side: t.side, setup: t.confidence || "standard", rs: [] });
    }
    // Net of the broker where the row has it. A setup that only pays the spread
    // has not paid the trader.
    groups.get(key).rs.push(Number(t.rNet != null ? t.rNet : t.rMultiple) || 0);
  }

  const rows = [];
  for (const g of groups.values()) {
    const n = g.rs.length;
    const wins = g.rs.filter((r) => r > 0).length;
    const expectancy = Number((g.rs.reduce((a, b) => a + b, 0) / n).toFixed(3));
    const t = tStat(g.rs);

    let status = "learning";
    let note = "";

    if (n >= MIN_SUPPRESS && expectancy <= SUPPRESS_EXPECTANCY && t != null && t <= SUPPRESS_TSTAT) {
      status = "muted";
      note = `losing on ${n} closed trades (${expectancy}R each, t=${t}) — muted`;
    } else if (n >= MIN_JUDGE && expectancy >= GOOD_EXPECTANCY && t != null && t >= GOOD_TSTAT) {
      status = "working";
      note = `positive on ${n} closed trades (${expectancy}R each, t=${t}) — left alone`;
    } else if (n < MIN_JUDGE) {
      note = `only ${n} closed — too few to judge, still learning`;
    } else {
      note = `around break-even on ${n} closed trades (${expectancy}R each) — no change`;
    }

    rows.push({
      key: groupKey(g),
      symbol: g.symbol,
      side: g.side,
      setup: g.setup,
      n,
      wins,
      winrate: Number(((wins / n) * 100).toFixed(1)),
      expectancy,
      tStat: t,
      status,
      note,
    });
  }

  rows.sort((a, b) => b.n - a.n);
  return rows;
}

/* --------------------------- live evidence --------------------------- */

/**
 * Is this market's own live book positive enough to be worth half size?
 *
 * Pooled across direction and setup on purpose: the question here is "is this
 * market worth trading at all", not "is one particular setup working". The
 * pooling is the weakness — a long-only edge can carry a losing short — which is
 * exactly why passing this test buys half the risk and not a full position.
 *
 * Exported so the threshold arithmetic can be tested without live data.
 */
function liveEvidence(history, symbol, thresholds = {}) {
  const min = Number(thresholds.minTrades) > 0 ? Number(thresholds.minTrades) : LIVE_MIN;
  const minExpectancy =
    Number.isFinite(Number(thresholds.minExpectancy)) && thresholds.minExpectancy !== undefined
      ? Number(thresholds.minExpectancy)
      : LIVE_MIN_EXPECTANCY;
  const minT = Number(thresholds.minTStat) > 0 ? Number(thresholds.minTStat) : LIVE_MIN_TSTAT;

  const rs = (history || [])
    .filter((h) => h && h.symbol === symbol && (h.outcome === "win" || h.outcome === "loss" || h.outcome === "breakeven"))
    .map((h) => Number(h.rNet != null ? h.rNet : h.rMultiple) || 0);
  const n = rs.length;
  const expectancy = n ? Number((rs.reduce((a, b) => a + b, 0) / n).toFixed(3)) : null;
  const t = tStat(rs);
  const positive =
    n >= min && expectancy != null && expectancy >= minExpectancy && t != null && t >= minT;
  return {
    symbol,
    n,
    expectancy,
    tStat: t,
    positive,
    threshold: { min, expectancy: minExpectancy, tStat: minT },
  };
}

/** Every market with a closed trade, as a lookup for the gate. */
function liveEvidenceAll(history, thresholds = {}) {
  const symbols = [...new Set((history || []).map((h) => h && h.symbol).filter(Boolean))];
  const map = {};
  for (const symbol of symbols) map[symbol] = liveEvidence(history, symbol, thresholds);
  return map;
}

/* --------------------------- live state --------------------------- */

function loadState() {
  try {
    const raw = fs.readFileSync(FILE, "utf-8").trim();
    if (!raw) return { lastRunAt: null, muted: {}, mutedCount: 0 };
    const parsed = JSON.parse(raw);
    return {
      lastRunAt: parsed.lastRunAt || null,
      muted: parsed.muted || {},
      mutedCount: parsed.mutedCount || 0,
      suppressed: Array.isArray(parsed.suppressed) ? parsed.suppressed : [],
    };
  } catch {
    return { lastRunAt: null, muted: {}, mutedCount: 0, suppressed: [] };
  }
}

/* Callers annotate and append before saving, so each one gets its own copy. */
function readState() {
  return structuredClone(cycleCache.get("learning.json", loadState, { ttl: LEARNING_REFRESH_MS }));
}

/* Notes made since the last save: on disk the moment a save happens, in the
 * dashboard immediately. */
let pendingSuppressed = null;

function suppressedNow(state) {
  return pendingSuppressed || state.suppressed || [];
}

function writeState(state) {
  try {
    writeJson(FILE, state, 2);
  } catch {}
}

/**
 * Recompute verdicts and remember which setups are currently muted.
 * Throttled to one write every five minutes so a 10-second watch cycle does
 * not hammer the volume; the verdicts themselves are recomputed from scratch
 * on every call, so nothing here can go stale in a way that matters.
 */
const WRITE_GAP_MS = 5 * 60 * 1000;
let lastWrite = 0;

/** Write the file, carrying any note held in memory onto disk with it. */
function save(state) {
  writeState({
    lastRunAt: state.lastRunAt,
    muted: state.muted || {},
    mutedCount: state.mutedCount || 0,
    suppressed: suppressedNow(state),
  });
  pendingSuppressed = null;
  lastWrite = Date.now();
}

function refresh(force = false) {
  const { history } = tracker.load();
  const rows = evaluate(history);
  if (!force && Date.now() - lastWrite < WRITE_GAP_MS) return rows;

  const muted = {};
  for (const row of rows) if (row.status === "muted") muted[row.key] = row.note;
  save({
    lastRunAt: new Date().toISOString(),
    muted,
    mutedCount: Object.keys(muted).length,
  });
  return rows;
}

/**
 * Should this signal be posted?
 * A mute is always specific: one market, one direction, one setup type.
 */
function verdictFor(signal) {
  const rows = evaluate(tracker.load().history);
  const key = [signal.symbol, signal.side, signal.confidence || "standard"].join("|");
  const row = rows.find((r) => r.key === key || r.key === [signal.symbol, signal.side, "standard"].join("|"));
  if (row && row.status === "muted") {
    return { allowed: false, reason: row.note, row };
  }
  return { allowed: true, reason: row ? row.note : "no history for this setup yet", row: row || null };
}

/** Record that a signal was held back, so the UI can show it was deliberate. */
function noteSuppressed(signal, verdict) {
  const state = readState();
  const list = suppressedNow(state).slice(-30);
  list.push({
    at: new Date().toISOString(),
    symbol: signal.symbol,
    side: signal.side,
    setup: signal.confidence || "standard",
    reason: verdict.reason,
  });
  pendingSuppressed = list;
  // One save per five minutes, not one per rejected signal: the next refresh()
  // would write this list anyway, and the dashboard already sees it in memory.
  if (Date.now() - lastWrite >= WRITE_GAP_MS) save(state);
}

function summary(historyRows) {
  const { history } = Array.isArray(historyRows) ? { history: historyRows } : tracker.load();
  const rows = evaluate(history);
  const state = readState();
  const closed = rows.reduce((a, r) => a + r.n, 0);
  // Sum the raw net R of every closed row, not the rounded per-row expectancy,
  // so this total matches the equity curve and the performance book exactly.
  const netSum = history
    .filter((h) => h && (h.outcome === "win" || h.outcome === "loss" || h.outcome === "breakeven"))
    .reduce((a, h) => a + (Number(h.rNet != null ? h.rNet : h.rMultiple) || 0), 0);

  const lessons = [];
  for (const row of rows) {
    lessons.push({
      tone: row.status === "muted" ? "bad" : row.status === "working" ? "good" : "flat",
      text: `${row.symbol} ${row.side} · ${row.setup}: ${row.wins}/${row.n} won, ${row.expectancy}R each. ${row.note}`,
    });
  }
  if (!lessons.length) {
    lessons.push({
      tone: "flat",
      text: "Nothing has closed yet, so I have no evidence to learn from. Verdicts start once trades resolve.",
    });
  }

  return {
    lastRunAt: state.lastRunAt,
    closedTrades: closed,
    totalR: Number(netSum.toFixed(2)),
    rows,
    lessons,
    muted: state.muted || {},
    mutedCount: state.mutedCount || 0,
    suppressed: suppressedNow(state).slice(-10).reverse(),
    thresholds: {
      judge: MIN_JUDGE,
      suppress: MIN_SUPPRESS,
      suppressExpectancy: SUPPRESS_EXPECTANCY,
      suppressTStat: SUPPRESS_TSTAT,
    },
  };
}

module.exports = {
  evaluate,
  verdictFor,
  noteSuppressed,
  refresh,
  summary,
  tStat,
  liveEvidence,
  liveEvidenceAll,
};
