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
 * So a market's own lane record can pause that market. Two rules, either one
 * pauses it until `pauseDays` after its last exploration close:
 *
 *   1. the last `afterTrades` exploration trades net `floorR` or worse;
 *   2. the last `lossStreak` exploration trades in a row all lost.
 *
 * Five trades at a −1.5R floor needed a market to lose that much before it
 * stopped, and no market had five closes, so the brake never fired. Three
 * trades at a −1.2R floor (−0.4R per trade, the same rate) needs fewer rows,
 * and a run of three losses stops a market whose losses are small but steady.
 * The defaults are on and every number is a setting, so the pause is visible
 * instead of buried.
 *
 * Pure: the rows are passed in, so the rule can be tested without a clock, a
 * ledger or the rest of the app. It changes no other setting.
 */
const BRAKE_DEFAULTS = {
  enabled: true,
  afterTrades: 3,
  floorR: -1.2,
  lossStreak: 3,
  pauseDays: 14,
};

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
    lossStreak: Math.round(n(b.lossStreak, BRAKE_DEFAULTS.lossStreak, 1, 12)),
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
  const quiet = { paused: false, n: 0, totalR: 0, streak: 0, until: null, reason: null, rule: null };
  if (!cfg.enabled) return quiet;

  const mine = (rows || [])
    .filter((row) => row && row.symbol === symbol && isLaneRow(row) && laneR(row) != null)
    .map((row) => ({
      r: laneR(row),
      lost: row.outcome === "loss",
      at: new Date(row.closedAt || row.at || 0).getTime(),
    }))
    .filter((row) => Number.isFinite(row.at))
    .sort((a, b) => b.at - a.at);

  // A run of losses, counted backwards from the newest close. A breakeven or a
  // win ends the run, so an old bad patch cannot hold a market forever.
  let streak = 0;
  for (const row of mine) {
    if (!row.lost) break;
    streak += 1;
  }

  const sample = mine.slice(0, cfg.afterTrades);
  const totalR = Number(sample.reduce((a, row) => a + row.r, 0).toFixed(2));
  const sampleBad = sample.length >= cfg.afterTrades && totalR <= cfg.floorR;
  const streakBad = streak >= cfg.lossStreak;
  if (!sampleBad && !streakBad) {
    return { ...quiet, n: sample.length, totalR, streak, need: cfg.afterTrades, needStreak: cfg.lossStreak };
  }

  const untilMs = mine[0].at + cfg.pauseDays * 24 * 60 * 60 * 1000;
  const paused = now < untilMs;
  const until = paused ? new Date(untilMs).toISOString().slice(0, 10) : null;
  const why = sampleBad
    ? `the last ${sample.length} exploration trades netted ${totalR}R (floor ${cfg.floorR}R)`
    : `${streak} exploration losses in a row`;
  return {
    paused,
    n: sample.length,
    totalR,
    streak,
    rule: sampleBad ? "sample" : "streak",
    until,
    reason: paused ? `exploration brake: ${why} in ${symbol} — paused until ${until}` : null,
  };
}

/**
 * Every market the lane has closed rows in, with its brake reading. Read-only:
 * the card shows the pause, and this is the same reading as a list, so a pause
 * can be checked against the rows that caused it instead of being taken on
 * trust.
 */
function brakeReport(rows = [], now = Date.now(), config = {}) {
  const cfg = brakeConfig(config);
  const symbols = [...new Set((rows || []).filter(isLaneRow).map((row) => row.symbol))].sort();
  const markets = symbols.map((symbol) => ({
    symbol,
    ...laneBrakeFor(symbol, rows, now, cfg),
  }));
  return { config: cfg, markets, paused: markets.filter((m) => m.paused).map((m) => m.symbol) };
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
  brakeReport,
};
