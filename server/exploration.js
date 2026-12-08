/**
 * The exploration budget.
 *
 * The proven-rule gate is strict on purpose, but strict and silent are not the
 * same thing: a market with no champion never trades, so it never produces the
 * evidence that could make it a champion. The app sat at three signals, all
 * held, for two days — the rigor had become the reason there was nothing to
 * measure.
 *
 * So a small, explicit budget: a few tiny trades a day, at a fraction of the
 * normal risk, tagged as exploration wherever they are recorded. They are not
 * proof and are never counted as proof. They exist so the market produces
 * outcomes at all, and those outcomes are what the live-evidence path reads.
 *
 * The budget is per market and condition per day, plus a daily ceiling, so a
 * wedged feed or a re-evaluated signal cannot churn the account.
 */

const fs = require("fs");
const { writeJson } = require("./atomicWrite");

const FILE = require("./stateDir").file("exploration.json");

const DEFAULTS = {
  enabled: true,
  perDay: 3,
  perSymbolPerDay: 1,
  sizeMultiplier: 0.25,
};

function dayKey(now = Date.now()) {
  return new Date(now).toISOString().slice(0, 10);
}

function read() {
  try {
    const raw = fs.readFileSync(FILE, "utf-8").trim();
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed.entries) ? parsed.entries : [];
  } catch {
    return [];
  }
}

function write(entries) {
  try {
    writeJson(FILE, { day: dayKey(), entries: entries.slice(-120) }, 2);
  } catch {
    // A failed budget write must not block a trade the gate already approved.
  }
}

function config(patch = {}) {
  const n = (value, fallback, min, max) => {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return fallback;
    return Math.min(max, Math.max(min, parsed));
  };
  return {
    enabled: patch.enabled === undefined ? DEFAULTS.enabled : Boolean(patch.enabled),
    perDay: Math.round(n(patch.perDay, DEFAULTS.perDay, 0, 12)),
    perSymbolPerDay: Math.round(n(patch.perSymbolPerDay, DEFAULTS.perSymbolPerDay, 0, 4)),
    sizeMultiplier: n(patch.sizeMultiplier, DEFAULTS.sizeMultiplier, 0.05, 0.5),
  };
}

/**
 * What is left of today's budget.
 * Pure given the entries, so the arithmetic can be tested without a clock.
 */
function remainingFor(entries, now, cfg) {
  const day = dayKey(now);
  const today = (entries || []).filter((e) => String(e.at || "").slice(0, 10) === day);
  return {
    day,
    used: today.length,
    limit: cfg.perDay,
    remaining: Math.max(0, cfg.perDay - today.length),
    today,
  };
}

function budget({ now = Date.now(), config: patch = {} } = {}) {
  const cfg = config(patch);
  const state = remainingFor(read(), now, cfg);
  return { ...cfg, ...state };
}

/**
 * May this symbol take an exploration trade, given a budget state that has
 * already been read? Pure, so the signal funnel can ask the same question the
 * gate will ask without re-reading the file for every instrument.
 */
function allowsSymbol(state, symbol, cfg) {
  if (!state || !cfg || !cfg.enabled || cfg.perDay <= 0) return false;
  if (state.remaining <= 0) return false;
  const onSymbol = (state.today || []).filter((e) => e.symbol === symbol).length;
  return onSymbol < cfg.perSymbolPerDay;
}

/** May this symbol take an exploration trade right now? */
function hasBudget({ symbol, now = Date.now(), config: patch = {} } = {}) {
  const cfg = config(patch);
  return allowsSymbol(remainingFor(read(), now, cfg), symbol, cfg);
}

/**
 * Spend one exploration trade. Called only when the signal is approved, so a
 * signal that is evaluated again next cycle cannot spend the budget twice.
 */
function take({ symbol, condition = null, now = Date.now(), config: patch = {} } = {}) {
  if (!hasBudget({ symbol, now, config: patch })) return { ok: false };
  const cfg = config(patch);
  const entries = read();
  entries.push({ at: new Date(now).toISOString(), symbol, condition });
  write(entries);
  const state = remainingFor(entries, now, cfg);
  return { ok: true, remaining: state.remaining };
}

/*
 * The brake.
 *
 * The budget limits how fast the lane spends, not whether it is working. Over
 * 19 exploration trades the lane netted −4.79R at a 21.1% win rate, and six of
 * those markets never produced a positive row. A lane that keeps buying the
 * same losing setup is not gathering evidence, it is repeating one answer.
 *
 * So a market's own lane record can pause that market: after its last
 * `afterTrades` exploration closes, if they net `floorR` or less, it stops
 * exploring until `pauseDays` after the last one. The default is on — this is
 * the one change the numbers already asked for — and every number is a
 * setting, so the pause is visible instead of buried.
 *
 * Pure: the rows are passed in, so the rule can be tested without a clock, a
 * ledger or the rest of the app. It changes no other setting.
 */
const BRAKE_DEFAULTS = { enabled: true, afterTrades: 5, floorR: -1.5, pauseDays: 14 };

function brakeConfig(patch = {}) {
  const b = patch && typeof patch === "object" ? patch : {};
  const n = (value, fallback, min, max) => {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return fallback;
    return Math.min(max, Math.max(min, parsed));
  };
  return {
    enabled: b.enabled === undefined ? BRAKE_DEFAULTS.enabled : Boolean(b.enabled),
    afterTrades: Math.round(n(b.afterTrades, BRAKE_DEFAULTS.afterTrades, 1, 12)),
    floorR: n(b.floorR, BRAKE_DEFAULTS.floorR, -10, 0),
    pauseDays: Math.round(n(b.pauseDays, BRAKE_DEFAULTS.pauseDays, 1, 90)),
  };
}

/** A closed journal row that belongs to the exploration lane. */
function isLaneRow(row) {
  if (!row || !row.features || row.features.proofSource !== "exploration") return false;
  return row.outcome === "win" || row.outcome === "loss" || row.outcome === "breakeven";
}

function laneR(row) {
  const value = Number(row && (row.rNet != null ? row.rNet : row.rMultiple));
  return Number.isFinite(value) ? value : null;
}

/**
 * Is this market paused in the exploration lane?
 * @param {string} symbol
 * @param {object[]} rows  closed journal rows (any lane; only exploration counts)
 * @param {number} now
 * @param {object} [config]  brakeConfig output, or a raw patch
 */
function laneBrakeFor(symbol, rows = [], now = Date.now(), config = {}) {
  const cfg = config && config.afterTrades !== undefined ? config : brakeConfig(config);
  if (!cfg.enabled) return { paused: false, n: 0, totalR: 0, until: null, reason: null };

  const mine = (rows || [])
    .filter((row) => row && row.symbol === symbol && isLaneRow(row) && laneR(row) != null)
    .map((row) => ({ r: laneR(row), at: new Date(row.closedAt || row.at || 0).getTime() }))
    .filter((row) => Number.isFinite(row.at))
    .sort((a, b) => b.at - a.at)
    .slice(0, cfg.afterTrades);

  const totalR = Number(mine.reduce((a, row) => a + row.r, 0).toFixed(2));
  if (mine.length < cfg.afterTrades) {
    return { paused: false, n: mine.length, totalR, until: null, reason: null, need: cfg.afterTrades };
  }
  // Not bad enough to stop: a lane near its floor is evidence, not a leak.
  if (totalR > cfg.floorR) {
    return { paused: false, n: mine.length, totalR, until: null, reason: null };
  }

  const untilMs = mine[0].at + cfg.pauseDays * 24 * 60 * 60 * 1000;
  const paused = now < untilMs;
  return {
    paused,
    n: mine.length,
    totalR,
    until: paused ? new Date(untilMs).toISOString() : null,
    reason: paused
      ? `exploration brake: the last ${mine.length} exploration trades in ${symbol} netted ${totalR}R ` +
        `(floor ${cfg.floorR}R) — paused until ${new Date(untilMs).toISOString().slice(0, 10)}`
      : null,
  };
}

module.exports = {
  budget,
  hasBudget,
  allowsSymbol,
  take,
  config,
  remainingFor,
  DEFAULTS,
  BRAKE_DEFAULTS,
  brakeConfig,
  laneBrakeFor,
};
