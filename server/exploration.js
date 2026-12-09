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
  // The whole lane can stop, not only one market. Ten closes at the same
  // −0.4R per trade the market rule uses is the rolling reading; thirty closes
  // is the pre-registered stop, and it asks for the gate's own +0.08R bar.
  // Neither number is fitted to the live sample: the rate comes from the
  // market rule, and the bar comes from the gate.
  laneAfterTrades: 10,
  stopAfterTrades: 30,
  stopFloorR: 0.08,
  // A paused market can come back early on evidence: the brake's own shadow
  // trades are the counterfactual. Off by default (0), so nothing changes
  // until it is switched on deliberately.
  resumeAfter: 0,
  resumeFloorR: 0,
};

function brakeConfig(patch = {}) {
  const b = patch && typeof patch === "object" ? patch : {};
  const n = (value, fallback, min, max) => {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return fallback;
    return Math.min(max, Math.max(min, parsed));
  };
  const afterTrades = Math.round(n(b.afterTrades, BRAKE_DEFAULTS.afterTrades, 1, 12));
  const floorR = n(b.floorR, BRAKE_DEFAULTS.floorR, -10, 0);
  const laneAfterTrades = Math.round(
    n(b.laneAfterTrades, BRAKE_DEFAULTS.laneAfterTrades, 2, 50)
  );
  // The lane floor is the market rule's own rate, scaled to the lane window.
  // Derived, not chosen, so the two cannot drift apart.
  const derivedLaneFloor = Number(((floorR / afterTrades) * laneAfterTrades).toFixed(2));
  return {
    enabled: b.enabled === undefined ? BRAKE_DEFAULTS.enabled : Boolean(b.enabled),
    afterTrades,
    floorR,
    lossStreak: Math.round(n(b.lossStreak, BRAKE_DEFAULTS.lossStreak, 1, 12)),
    pauseDays: Math.round(n(b.pauseDays, BRAKE_DEFAULTS.pauseDays, 1, 90)),
    laneAfterTrades,
    laneFloorR:
      b.laneFloorR === undefined
        ? derivedLaneFloor
        : n(b.laneFloorR, derivedLaneFloor, -30, 0),
    stopAfterTrades: Math.round(
      n(b.stopAfterTrades, BRAKE_DEFAULTS.stopAfterTrades, 10, 500)
    ),
    stopFloorR: n(b.stopFloorR, BRAKE_DEFAULTS.stopFloorR, -1, 1),
    resumeAfter: Math.round(n(b.resumeAfter, BRAKE_DEFAULTS.resumeAfter, 0, 20)),
    resumeFloorR: n(b.resumeFloorR, BRAKE_DEFAULTS.resumeFloorR, -1, 1),
  };
}

function round2(value) {
  return Number(Number(value || 0).toFixed(2));
}

/** The gate's own bar, copied for arithmetic only. The gate is unchanged. */
const GATE = { trades: 100, netR: 0.08, tStat: 2 };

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
 * Every closed exploration row, newest first, with its gross and net R.
 * Gross and net are both kept because the difference is the broker's charge,
 * and at quarter size that charge is four times larger in R than at full size.
 */
function laneRowList(rows = []) {
  return (rows || [])
    .filter((row) => row && isLaneRow(row) && laneR(row) != null)
    .map((row) => {
      const net = laneR(row);
      const gross = Number(row.rMultiple);
      const at = row.closedAt || row.at || null;
      return {
        symbol: row.symbol,
        side: row.side || null,
        at,
        closedAt: at,
        outcome: row.outcome,
        rNet: net,
        rMultiple: Number.isFinite(gross) ? gross : null,
        costR: Number.isFinite(gross) ? round2(gross - net) : null,
        riskMultiplier:
          Number.isFinite(Number(row.features && row.features.riskMultiplier))
            ? Number(row.features.riskMultiplier)
            : null,
        proofSource: (row.features && row.features.proofSource) || null,
        regime: (row.features && row.features.regime) || null,
        condition: row.provenCondition || null,
      };
    })
    .sort((a, b) => new Date(b.closedAt || 0).getTime() - new Date(a.closedAt || 0).getTime());
}

/** A shadow book row's result in R, off the risk it actually reserved. */
function shadowR(row) {
  const risk = Number(row && row.riskMoney);
  const pnl = Number(row && row.pnl);
  if (!(risk > 0) || !Number.isFinite(pnl)) return null;
  return pnl / risk;
}

/**
 * A 95% range around a win rate. A five-trade "40% wins" is a range, not a
 * number, and the card should not let one be read as the other.
 */
function wilson(wins, n, z = 1.96) {
  if (!n) return null;
  const p = wins / n;
  const denom = 1 + (z * z) / n;
  const centre = p + (z * z) / (2 * n);
  const spread = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  const low = Math.max(0, (centre - spread) / denom);
  const high = Math.min(1, (centre + spread) / denom);
  return [Number((low * 100).toFixed(1)), Number((high * 100).toFixed(1))];
}

/**
 * What the lane's closed rows say: win rate, payoff, net and gross R, what the
 * broker took, and how fast the sample is arriving.
 *
 * The gross figure is the one that answers whether the setups lose or only the
 * spread does. Exploration trades risk a quarter of a position, so a fixed
 * cost in price is four times larger in R than it is at full size — a lane can
 * lose money while every setup in it was fine.
 */
function laneStats(list = []) {
  const n = list.length;
  const wins = list.filter((r) => r.outcome === "win").length;
  const losses = list.filter((r) => r.outcome === "loss").length;
  const breakeven = list.filter((r) => r.outcome === "breakeven").length;
  const netR = round2(list.reduce((a, r) => a + r.rNet, 0));
  const grossR = round2(list.reduce((a, r) => a + (r.rMultiple == null ? r.rNet : r.rMultiple), 0));
  const costR = round2(grossR - netR);
  const avgWinR = wins ? round2(list.filter((r) => r.outcome === "win").reduce((a, r) => a + r.rNet, 0) / wins) : null;
  const avgLossR = losses
    ? round2(list.filter((r) => r.outcome === "loss").reduce((a, r) => a + r.rNet, 0) / losses)
    : null;
  const payoff = avgWinR != null && avgLossR != null && avgLossR < 0
    ? round2(avgWinR / Math.abs(avgLossR))
    : null;

  const times = list
    .map((r) => new Date(r.closedAt || 0).getTime())
    .filter((t) => Number.isFinite(t));
  const spanDays = times.length >= 2
    ? Math.max(1, Math.round((Math.max(...times) - Math.min(...times)) / 86400000))
    : null;
  const perDay = spanDays ? Number((n / spanDays).toFixed(2)) : null;

  return {
    n,
    wins,
    losses,
    breakeven,
    winrate: n ? Number(((wins / n) * 100).toFixed(1)) : null,
    winrateRange: wilson(wins, n),
    breakevenRate: n ? Number(((breakeven / n) * 100).toFixed(1)) : null,
    netR,
    grossR,
    costR,
    costPerTrade: n ? Number((costR / n).toFixed(3)) : null,
    avgWinR,
    avgLossR,
    payoff,
    expectancyNet: n ? Number((netR / n).toFixed(3)) : null,
    expectancyGross: n ? Number((grossR / n).toFixed(3)) : null,
    // The same rows if the broker charged twice as much, and half as much.
    netAtDoubleCost: round2(netR - costR),
    netAtHalfCost: round2(netR + costR / 2),
    unpriced: list.filter((r) => r.costR == null).length,
    spanDays,
    perDay,
    daysTo100: perDay ? Math.ceil(GATE.trades / perDay) : null,
    clearsBar: n ? netR / n >= GATE.netR : null,
  };
}

/**
 * Is this market paused in the exploration lane?
 * @param {string} symbol
 * @param {object[]} rows  closed journal rows (any lane; only exploration counts)
 * @param {number} now
 * @param {object} [config]  brakeConfig output, or a raw patch
 * @param {object[]} [evidence]  shadow rows the brake priced, for an early resume
 */
function laneBrakeFor(symbol, rows = [], now = Date.now(), config = {}, evidence = []) {
  // Always normalise: stored settings carry the rule's own keys only, and the
  // derived lane floor is computed here, not persisted.
  const cfg = brakeConfig(config);
  const quiet = {
    paused: false,
    n: 0,
    totalR: 0,
    streak: 0,
    until: null,
    reason: null,
    rule: null,
    resumed: false,
    resumeReason: null,
  };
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
  const reading = {
    paused,
    n: sample.length,
    totalR,
    streak,
    rule: sampleBad ? "sample" : "streak",
    until,
    reason: paused ? `exploration brake: ${why} in ${symbol} — paused until ${until}` : null,
    resumed: false,
    resumeReason: null,
  };

  // The pause can end early on evidence, but only on the brake's own shadow
  // trades: the setups it refused, priced by the shadow book after the pause
  // started. A pause nobody prices is a pause nobody can lift honestly.
  if (paused && cfg.resumeAfter > 0) {
    const since = mine[0].at;
    const priced = (evidence || [])
      .filter(
        (row) =>
          row &&
          row.symbol === symbol &&
          /exploration (brake|stopped)/i.test(String(row.heldReason || "")) &&
          (row.outcome === "win" || row.outcome === "loss" || row.outcome === "breakeven")
      )
      .filter((row) => new Date(row.closedAt || 0).getTime() > since);
    const values = priced.map(shadowR).filter((v) => v != null);
    const total = round2(values.reduce((a, v) => a + v, 0));
    if (values.length >= cfg.resumeAfter && total >= cfg.resumeFloorR) {
      return {
        ...reading,
        paused: false,
        until: null,
        reason: null,
        resumed: true,
        resumeReason:
          `exploration resumed: ${values.length} shadow trades since the pause netted ${total}R ` +
          `(needs ${cfg.resumeAfter} at ${cfg.resumeFloorR}R or better)`,
      };
    }
  }

  return reading;
}

/**
 * The whole lane, not one market.
 *
 * The market brake walks the bleed around the eight markets; it never asks
 * whether the lane as a whole earns. Two rules, both declared before their
 * data:
 *
 *   1. the last `laneAfterTrades` closes net `laneFloorR` or worse — the same
 *      per-trade rate as the market rule, over a wider window;
 *   2. `stopAfterTrades` closes that still fall short of the gate's own
 *      +0.08R bar stop the lane outright, with no resume date, until a person
 *      changes the rule.
 *
 * Rule 2 is a stop, not a pause: the lane exists to reach a verdict, and a
 * lane that cannot reach the bar in thirty closes has answered the question.
 */
function laneStopFor(rows = [], now = Date.now(), config = {}) {
  const cfg = brakeConfig(config);
  const quiet = {
    paused: false,
    n: 0,
    // `totalR` is the window the rule reads; `allR` is every lane close. They
    // are different numbers and were once reported as one.
    totalR: 0,
    allR: 0,
    rule: null,
    until: null,
    reason: null,
    need: cfg.laneAfterTrades,
    needR: cfg.laneFloorR,
    stopAfter: cfg.stopAfterTrades,
    stopFloor: cfg.stopFloorR,
  };
  if (!cfg.enabled) return quiet;

  const mine = laneRowList(rows);
  if (!mine.length) return quiet;

  const sample = mine.slice(0, cfg.laneAfterTrades);
  const totalR = round2(sample.reduce((a, r) => a + r.rNet, 0));
  const allR = round2(mine.reduce((a, r) => a + r.rNet, 0));
  const sampleBad = sample.length >= cfg.laneAfterTrades && totalR <= cfg.laneFloorR;
  const stopBad = mine.length >= cfg.stopAfterTrades && allR < cfg.stopFloorR;
  if (!sampleBad && !stopBad) {
    return { ...quiet, n: sample.length, totalR, allR };
  }

  if (stopBad) {
    return {
      ...quiet,
      paused: true,
      n: mine.length,
      totalR,
      allR,
      rule: "stop",
      until: null,
      reason:
        `exploration stopped: the whole lane has netted ${allR}R over ${mine.length} closes, ` +
        `short of the ${cfg.stopFloorR}R bar — off until you change this rule`,
    };
  }

  const untilMs = new Date(mine[0].closedAt || 0).getTime() + cfg.pauseDays * 86400000;
  const paused = now < untilMs;
  const until = paused ? new Date(untilMs).toISOString().slice(0, 10) : null;
  return {
    ...quiet,
    paused,
    n: sample.length,
    totalR,
    allR,
    rule: "sample",
    until,
    reason: paused
      ? `exploration brake (whole lane): the last ${sample.length} closes netted ${totalR}R ` +
        `(floor ${cfg.laneFloorR}R) — paused until ${until}`
      : null,
  };
}

/**
 * Least-evidence markets first. A market with three closes has more to learn
 * from the next trade than one with ten, so when the day's budget is scarce
 * the question is which market is worth the slot, not which came first.
 */
function priorityList(rows = [], config = {}) {
  brakeConfig(config);
  const counts = new Map();
  for (const row of laneRowList(rows)) counts.set(row.symbol, (counts.get(row.symbol) || 0) + 1);
  return [...counts.entries()]
    .map(([symbol, n]) => ({ symbol, n, uncertainty: Number((1 / Math.sqrt(n + 1)).toFixed(3)) }))
    .sort((a, b) => b.uncertainty - a.uncertainty || a.n - b.n || a.symbol.localeCompare(b.symbol));
}

/**
 * What the brake's own refusals would have paid. Positive `savedR` means the
 * paused setups lost money, so the silence earned its keep; negative means it
 * cost. Read `priced` first: three trades are not a verdict.
 */
function brakePrice(shadowRows = []) {
  const rows = (shadowRows || []).filter(
    (row) =>
      row &&
      /exploration (brake|stopped)/i.test(String(row.heldReason || "")) &&
      (row.outcome === "win" || row.outcome === "loss" || row.outcome === "breakeven")
  );
  const values = rows.map(shadowR).filter((v) => v != null);
  const totalR = round2(values.reduce((a, v) => a + v, 0));
  const wins = rows.filter((row) => row.outcome === "win").length;
  return {
    priced: rows.length,
    wins,
    losses: rows.filter((row) => row.outcome === "loss").length,
    winrate: rows.length ? Number(((wins / rows.length) * 100).toFixed(1)) : null,
    totalR,
    avgR: rows.length ? Number((totalR / rows.length).toFixed(3)) : null,
    savedR: round2(-totalR),
    note:
      "the shadow book priced the setups the exploration brake held; a positive savedR means those setups lost money, so the pause helped",
  };
}

/**
 * One reading of the lane: pooled arithmetic, one row per market, the whole-lane
 * stop, what the brake has cost or saved, and the rows themselves. Read-only.
 */
function laneReport(rows = [], now = Date.now(), config = {}, opts = {}) {
  const cfg = brakeConfig(config);
  const list = laneRowList(rows);
  const symbols = [...new Set(list.map((row) => row.symbol))].sort();
  const laneStop = laneStopFor(rows, now, cfg);
  const pooled = laneStats(list);
  const verdict = !pooled.n
    ? "no closed exploration trades yet"
    : pooled.grossR >= 0 && pooled.netR < 0
      ? "positive before cost and negative after it: at quarter size the spread is the loss"
      : pooled.grossR < 0
        ? "negative before cost too: the setups lose, not only the spread"
        : "positive before and after cost";

  return {
    config: cfg,
    lane: laneStop,
    pooled: {
      ...pooled,
      verdict,
      gate: {
        trades: GATE.trades,
        netR: GATE.netR,
        tStat: GATE.tStat,
        note: "the proof gate itself is unchanged; this is the bar the arithmetic is read against",
      },
    },
    markets: symbols.map((symbol) => {
      const mine = list.filter((row) => row.symbol === symbol);
      return { symbol, ...laneStats(mine) };
    }),
    priority: priorityList(rows, cfg),
    price: brakePrice(opts.shadowRows || []),
    rows: list.slice(0, 60),
    at: new Date(now).toISOString(),
  };
}

/**
 * Every market the lane has closed rows in, with its brake reading. Read-only:
 * the card shows the pause, and this is the same reading as a list, so a pause
 * can be checked against the rows that caused it instead of being taken on
 * trust.
 */
function brakeReport(rows = [], now = Date.now(), config = {}, shadowRows = []) {
  const cfg = brakeConfig(config);
  const symbols = [...new Set((rows || []).filter(isLaneRow).map((row) => row.symbol))].sort();
  const laneStop = laneStopFor(rows, now, cfg);
  const markets = symbols.map((symbol) => {
    const own = laneBrakeFor(symbol, rows, now, cfg, shadowRows);
    if (!laneStop.paused || own.paused) return { symbol, ...own, laneStopped: laneStop.paused };
    // Nothing is allowed to explore while the whole lane is stopped, so every
    // market reports it, with the lane's reason rather than its own.
    return {
      symbol,
      ...own,
      paused: true,
      until: laneStop.until,
      rule: laneStop.rule,
      reason: laneStop.reason,
      laneStopped: true,
    };
  });
  return {
    config: cfg,
    lane: laneStop,
    markets,
    paused: markets.filter((m) => m.paused).map((m) => m.symbol),
    price: brakePrice(shadowRows),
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
  brakeReport,
  laneStopFor,
  laneRowList,
  laneStats,
  laneReport,
  priorityList,
  brakePrice,
  wilson,
  GATE,
};
