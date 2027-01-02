/**
 * Strategy lab — the app tests the rules it actually trades.
 *
 * The first version of this lab tested a different strategy: hourly bars, a
 * close inside a zone, and a zone-width or ATR stop. The live watcher sends 15m
 * entries with a higher-timeframe filter, a last-bar confirmation and a sweep
 * stop, and the paper book pays spread, slippage and commission. A verdict from
 * the older study could not be evidence for the live rule, so this version
 * calls signals.evaluateSignal() directly and resolves every trade with the
 * same cost-aware resolver the brain uses.
 *
 * The rules are fixed, so there is nothing to tune. The year (or the deepest
 * history the feed allows) is split into three out-of-sample blocks, one trade
 * at a time, with the live 30-minute cooldown. That removes the overlapping
 * trades that made the old t-stat look stronger than it was. The app is still
 * allowed to conclude "no edge"; a market with no verdict is not allowed to
 * send signals at all.
 *
 * The entry timeframe is timeframes.entry(), normally 15m, and the lab records
 * it. Every verdict also carries the exact cost model and the entry/daily
 * series it was measured on. readLab() rebuilds those inputs from the current
 * settings and providers and drops any verdict that no longer matches, so a
 * spread, commission, feed or timeframe change makes old evidence untested
 * instead of letting it stand.
 *
 * Research families are measured in this file but are not live rules. Their
 * verdicts live under `research`, with their own evidence check; the live
 * `results` bucket and tradable() never read them. The first is the NASDAQ
 * opening-range breakout on 5m bars.
 */

const fs = require("fs");
const { writeJson } = require("./atomicWrite");
const cycleCache = require("./cycleCache");

const candlesMod = require("./candles");
const autozones = require("./autozones");
const signalsMod = require("./signals");
const strategies = require("./strategies");
const costsMod = require("./costs");
const brokerProfiles = require("./brokerprofiles");
const settings = require("./settings");
const market = require("./market");
const promotions = require("./promotions");
const marketscope = require("./marketscope");
const sessions = require("./sessions");
const timeframes = require("./timeframes");

const LAB_FILE = require("./stateDir").file("lab.json");

/**
 * How long the parsed verdict file may be served before the folder is asked
 * again.
 *
 * ~120 kB of measured verdicts, re-parsed several times a cycle by the gate,
 * the strategy readout, the research runner and the pending report — ~1 GB/day
 * of reading a file only a lab run changes, and a lab run goes through
 * writeJson, which drops the entry. So a verdict this process writes is what
 * the very next read sees; the window only bounds how long a change made
 * outside this process could go unseen. Usable-ness is still decided per read
 * from the verdict's own evidence and `at`, never from this cache.
 */
const LAB_REFRESH_MS = 5 * 60 * 1000;

// 2: verdicts carry the exact cost model and candle sources they used. A
// verdict stored without them cannot be checked, so the bump retires it.
// 3: the entry series got a feed with a year of 15m history. Verdicts from
// before it were measured on 60 days, which cannot reach the trade gate, so
// they are retired rather than left standing as if they were evidence.
const LAB_RULES_VERSION = "live-rules-v4";
const { LIVE_RULE, liveRuleFor } = require("./liverule");
const dailyRuleLab = require("./dailyRuleLab");
const demorules = require("./demorules");
const shadowGoldStrongMod = require("./shadowgoldstrong");
const BLOCKS = 3;
const MIN_TEST_TRADES = 100;
const MIN_EXPECTANCY = 0.08; // R per trade, net of modelled costs
const MIN_TSTAT = 2;
const MIN_POSITIVE_FOLDS = 2;
const RUN_GAP_MS = 45 * 60 * 1000;
const RESULT_TTL_MS = 24 * 60 * 60 * 1000;
const MIN_HISTORY = 600;
const DAILY_RANGE = "10y";
// A throttled broker needs a moment before it will answer a long pull again.
// The deep range is the only one that can clear the 100-trade gate — 60 days of
// 15m is about 20 trades — so it is worth a second ask before falling back.
const DEEP_RETRY_GAP_MS = 10000;

// A research family is measured by the same gate but is never read by the live
// watcher. It is stored under `research`, not `results`, so no unrelated
// verdict can make a market tradable. The first family is the NASDAQ opening
// range breakout: a 15-minute range from three 5m bars, the first completed 5m
// close outside it, the range midpoint as the stop, 1R as the target, and a
// flat exit at that session's last bar.
const ORB_SYMBOL = "NASDAQ";
const ORB_FAMILY = "orb";
const ORB_TIMEFRAME = "5m";
const ORB_RULES_VERSION = "orb-v1";
const ORB_OPENING_BARS = 3;
const ORB_TARGET_R = 1;
const ORB_RULE = Object.freeze({
  openingBars: ORB_OPENING_BARS,
  targetR: ORB_TARGET_R,
  stop: "opening_range_mid",
  exit: "flat_by_close",
  oneTradePerSession: true,
});
// Broker feeds carry years of 5m history. Yahoo caps 5m at 60 days, which is
// not enough sessions for the 100-trade gate; trying the broker ranges there
// only produces failed requests, so Yahoo starts at the range it can answer.
const ORB_RANGES = ["2y", "1y", "6mo", "3mo", "60d"];
const ORB_YAHOO_RANGES = ["60d", "3mo"];
const ORB_TTL_MS = 12 * 60 * 60 * 1000;

// Youssef's three extra checks, run for every future live-rule round on the
// three app markets. They are research only and never change a rule or a gate.
const RESEARCH_CHECKS = {
  version: "lab-checks-v1",
  coinFlipRuns: 1000,
  sensitivityRuns: 100,
  sensitivityStepPct: 20,
  drawdownMultiple: 1.5,
};

const state = {
  running: false,
  lastRunAt: 0,
  lastSymbol: null,
  error: null,
  researchError: null,
  burst: false,
  // The entry series every market would be measured on right now. When it
  // moves, verdicts this process already replaced measured the old one.
  signature: null,
  // Markets re-measured since this process started, so one broken feed cannot
  // make the backlog run forever.
  tried: new Set(),
  // Last failure per market, so a market with no verdict has a reason.
  errors: {},
};

function liveRuleState(symbol) {
  const t = settings.getTradingConfig();
  const rule = liveRuleFor(symbol || "");
  const out = {
    mtfFilter: t.mtfFilter === true,
    minConfluence: Number(t.minConfluence) || 0,
    rule: LIVE_RULE.id,
    limitEntry: LIVE_RULE.limitEntry,
    limitDepth: LIVE_RULE.limitDepth,
    wideStopAtr: LIVE_RULE.wideStopAtr,
    targetR: Number(rule.targetR),
    holdHours: LIVE_RULE.holdHours,
  };
  if (Number(rule.minStopSpreads) > 0) out.minStopSpreads = Number(rule.minStopSpreads);
  if (rule.entryWindowUtc) out.entryWindowUtc = rule.entryWindowUtc;
  if (Number(rule.targetAtr) > 0) out.targetAtr = Number(rule.targetAtr);
  return out;
}

/* -------------------------- evidence gate -------------------------- */

/** The cost fields a verdict is bound to. Every one must match exactly. */
const COST_KEYS = [
  "spread",
  "slippage",
  "commissionPerLot",
  "valuePerUnit",
  "spreadKnown",
  "spreadSource",
  "slippageSource",
];

function gateBar() {
  return {
    trades: MIN_TEST_TRADES,
    expectancy: MIN_EXPECTANCY,
    tStat: MIN_TSTAT,
    positiveFolds: MIN_POSITIVE_FOLDS,
    blocks: BLOCKS,
  };
}

/** The cost model the next trade would pay here, and where each number came from. */
function currentCost(symbol) {
  const exec = settings.getExecConfig();
  const cfg = market.DEFAULTS[symbol] || {};
  const spread = costsMod.spreadInfo(symbol, exec);
  const slippage = costsMod.slippageInfo(symbol, exec);
  const known = Number.isFinite(Number(spread.units));
  return {
    spread: known ? Number(spread.units) : 0,
    slippage: Number(slippage.units) || 0,
    commissionPerLot: costsMod.costConfig(exec).commissionPerLot,
    valuePerUnit: Number(cfg.valuePerPointPerLot) || 0,
    spreadKnown: known,
    spreadSource: spread.source,
    slippageSource: slippage.source,
  };
}

/**
 * Research-only Exness Raw Spread table, in price units per symbol plus the
 * round-turn commission in USD per lot.
 *
 * Spreads cover only the three app markets: gold, bitcoin and Nasdaq.
 * Commission is the Exness Raw Spread rate: USD 7.00 round turn for gold,
 * USD 4.00 round turn for BTCUSD and USD 0.63 for USTEC/NASDAQ.
 * Nothing here touches the live cost tables.
 */
const RAW_SPREAD_ACCOUNT = {
  key: "exness-raw",
  label: "Exness Raw Spread",
  checkedAt: "2026-12-16",
  symbols: {
    XAUUSD: { spread: 0.069, commissionPerLot: 7.0, note: "6.9 pips ($0.069/oz) + $7.00" },
    BTCUSD: { spread: 1.01, commissionPerLot: 4.0, note: "$1.01 + $4.00" },
    NASDAQ: { spread: 0.04, commissionPerLot: 0.63, note: "0.04 pts + $0.63" },
  },
};

function brokerCostFor(symbol, key) {
  const wanted = String(key || "").trim().toLowerCase();
  if (wanted === RAW_SPREAD_ACCOUNT.key) {
    const row = RAW_SPREAD_ACCOUNT.symbols[String(symbol || "").toUpperCase()];
    if (!row) return null;
    return { spread: row.spread, commissionPerLot: row.commissionPerLot, broker: wanted };
  }
  if (wanted === "exness-standard" || wanted === "justmarkets-standard") {
    const row = brokerProfiles.spreadFor(wanted, symbol);
    if (!row) return null;
    return { spread: Number(row.units), commissionPerLot: 0, broker: wanted };
  }
  return null;
}

/**
 * Research-only cost model: the same rule measured on a cheaper broker.
 *
 * A raw-spread account quotes a fraction of the standard table's spread and
 * charges a round-turn commission instead, so the two levers move together —
 * cutting only the spread would describe a broker that does not exist.
 * `spreadMultiple` scales the spread, and the modelled slippage with it, because
 * slippage is a fraction of the spread; `commissionPerLot` replaces the
 * commission. `broker` picks a named cost profile (Exness Standard,
 * JustMarkets Standard or Exness Raw Spread) and replaces both the spread and
 * the commission with that account's numbers. An omitted field leaves the live
 * model alone, which is what every verdict in `results` still pays.
 */
function researchCostModel(cost, override = {}, symbol = null) {
  const named = override && override.broker ? brokerCostFor(symbol, override.broker) : null;
  if (named) {
    const sourceSpread = Number(cost.spread) || 0;
    const multiple = sourceSpread > 0 ? named.spread / sourceSpread : 1;
    const slipRatio =
      cost.slippageSource === "model" && sourceSpread > 0
        ? Number(cost.slippage) / sourceSpread
        : costsMod.SLIPPAGE_SPREAD_MULTIPLE;
    return {
      spread: Number(named.spread.toFixed(8)),
      // Slippage stays the same fraction of the account's own spread.
      slippage: Number((named.spread * slipRatio).toFixed(8)),
      commissionPerLot: named.commissionPerLot,
      valuePerUnit: cost.valuePerUnit,
      spreadMultiple: Number(multiple.toFixed(8)),
      broker: named.broker,
    };
  }

  const multiple = Number(override && override.spreadMultiple);
  const spreadMultiple = Number.isFinite(multiple) && multiple >= 0 ? multiple : 1;
  const commission = Number(override && override.commissionPerLot);
  const absoluteSpread = Number(override && override.spread);
  const useAbsolute = Number.isFinite(absoluteSpread) && absoluteSpread >= 0;
  const spread = useAbsolute ? absoluteSpread : cost.spread * spreadMultiple;
  return {
    spread: Number(spread.toFixed(8)),
    // A slippage override is the caller's own number, not a fraction of the
    // spread, so it is left exactly as the live model has it.
    slippage:
      cost.slippageSource === "model"
        ? Number((useAbsolute ? spread * costsMod.SLIPPAGE_SPREAD_MULTIPLE : cost.slippage * spreadMultiple).toFixed(8))
        : cost.slippage,
    commissionPerLot:
      Number.isFinite(commission) && commission >= 0 ? commission : cost.commissionPerLot,
    valuePerUnit: cost.valuePerUnit,
    spreadMultiple: useAbsolute && cost.spread > 0 ? Number((spread / cost.spread).toFixed(8)) : spreadMultiple,
    broker: null,
  };
}

/** Simple average true range over the last `period` bars ending at `i`. */
function atrAt(bars, i, period = 14) {
  if (!Array.isArray(bars) || i < 1) return null;
  const start = Math.max(1, i - period + 1);
  let sum = 0;
  let n = 0;
  for (let k = start; k <= i; k++) {
    const b = bars[k];
    const prev = bars[k - 1];
    if (!b || !prev) continue;
    const tr = Math.max(
      Number(b.h) - Number(b.l),
      Math.abs(Number(b.h) - Number(prev.c)),
      Math.abs(Number(b.l) - Number(prev.c))
    );
    if (Number.isFinite(tr)) {
      sum += tr;
      n += 1;
    }
  }
  return n ? sum / n : null;
}

/**
 * One requested series as this process read it. `configured*` is what the
 * current settings pick; `provider*` is what actually answered, including a
 * feed fallback or the deliberate long-daily Yahoo fallback.
 */
function seriesIdentity(ticker, interval, range) {
  const configured = candlesMod.sourceFor(ticker, interval);
  const seen = candlesMod.seriesInfo(ticker, interval, range);
  const known = Boolean(seen && seen.actualKnown);
  return {
    ticker,
    interval,
    range,
    configuredProvider: configured.source,
    configuredSymbol: configured.symbol || ticker,
    provider: known ? seen.provider : null,
    providerSymbol: known ? seen.providerSymbol : null,
    fallback: known ? Boolean(seen.fallback) : null,
    depthFallback: known ? Boolean(seen.depthFallback) : null,
    actualKnown: known,
    bars: seen ? seen.bars : null,
  };
}

/** The candle ticker a market's series are fetched under, not the app symbol. */
function candleTicker(symbol) {
  const cfg = market.DEFAULTS[symbol] || {};
  return cfg.yahoo || symbol;
}

/** Everything a verdict for this market/timeframe must still match to be reused. */
function evidenceFor(symbol, plan, entryRange = plan.labRange) {
  const ticker = candleTicker(symbol);
  return {
    rulesVersion: LAB_RULES_VERSION,
    timeframe: plan.timeframe,
    rules: liveRuleState(symbol),
    gate: gateBar(),
    checks: { ...RESEARCH_CHECKS },
    cost: currentCost(symbol),
    entry: seriesIdentity(ticker, plan.timeframe, entryRange),
    daily: seriesIdentity(ticker, "1d", DAILY_RANGE),
  };
}

/** What a research-family verdict for this range must still match. */
function researchEvidenceFor(range) {
  const ticker = candleTicker(ORB_SYMBOL);
  return {
    kind: "research",
    family: ORB_FAMILY,
    familyVersion: ORB_RULES_VERSION,
    timeframe: ORB_TIMEFRAME,
    rule: { ...ORB_RULE },
    gate: gateBar(),
    cost: currentCost(ORB_SYMBOL),
    entry: seriesIdentity(ticker, ORB_TIMEFRAME, range),
  };
}

function sameFlat(stored, expected, keys) {
  if (!stored || !expected) return false;
  return keys.every((key) => stored[key] === expected[key]);
}

function sameSeries(stored, expected, kind) {
  if (!stored || !expected) return false;
  const identity = ["ticker", "interval", "range", "configuredProvider", "configuredSymbol"];
  if (!sameFlat(stored, expected, identity)) return false;
  // A source that was never recorded, or that silently fell back, is not the
  // series the settings name. Both are untested, never assumed.
  if (stored.actualKnown !== true || stored.fallback !== false) return false;
  if (!(Number(stored.bars) > 0)) return false;

  if (kind === "entry") {
    return stored.depthFallback !== true && Number(stored.bars) >= MIN_HISTORY;
  }

  // The daily series may use the deliberate Yahoo depth fallback, but only as
  // that explicit record. A feed fallback was already refused above.
  if (stored.configuredProvider !== "yahoo") {
    if (stored.provider === "yahoo" && stored.depthFallback !== true) return false;
    if (stored.provider !== "yahoo" && stored.depthFallback === true) return false;
  }
  return true;
}

/**
 * Does a stored verdict still describe the rule, costs and series this process
 * would use now? Missing, changed or merely assumed inputs are all untested.
 */
function sameEvidence(stored, expected) {
  if (!stored || !expected) return false;
  if (stored.rulesVersion !== LAB_RULES_VERSION) return false;
  if (stored.timeframe !== expected.timeframe) return false;
  if (!stored.rules || !expected.rules) return false;
  const ruleKeys = new Set([...Object.keys(stored.rules), ...Object.keys(expected.rules)]);
  for (const key of ruleKeys) {
    if (stored.rules[key] !== expected.rules[key]) return false;
  }
  if (!sameFlat(stored.gate, expected.gate, Object.keys(expected.gate))) return false;
  if (!sameFlat(stored.checks, expected.checks, Object.keys(expected.checks))) return false;
  if (!sameFlat(stored.cost, expected.cost, COST_KEYS)) return false;
  return (
    sameSeries(stored.entry, expected.entry, "entry") &&
    sameSeries(stored.daily, expected.daily, "daily")
  );
}

/** The same fail-closed test for a research family, with no daily series. */
function sameResearchEvidence(stored, expected) {
  if (!stored || !expected) return false;
  if (stored.kind !== expected.kind) return false;
  if (stored.family !== expected.family) return false;
  if (stored.familyVersion !== expected.familyVersion) return false;
  if (stored.timeframe !== expected.timeframe) return false;
  if (!sameFlat(stored.rule, expected.rule, Object.keys(expected.rule))) return false;
  if (!sameFlat(stored.gate, expected.gate, Object.keys(expected.gate))) return false;
  if (!sameFlat(stored.cost, expected.cost, COST_KEYS)) return false;
  return sameSeries(stored.entry, expected.entry, "entry");
}

/**
 * The file as written, including verdicts this build no longer trusts.
 *
 * Parsed at most once per LAB_REFRESH_MS, and copied out on every call: the
 * research runner folds a new verdict into the document it is handed and then
 * saves it (`lab.research[key] = result`), so handing out the cached object
 * itself would mean a failed save leaves a verdict in memory that is not on the
 * disk. The copy keeps that write-then-save pairing honest across a cache that
 * now outlives the cycle. A save drops the entry, so a verdict written by this
 * process is what the next read sees.
 */
function readLabRaw() {
  const parsed = cycleCache.get(
    "lab.json",
    () => {
      try {
        const raw = fs.readFileSync(LAB_FILE, "utf-8").trim();
        return raw ? JSON.parse(raw) : null;
      } catch {
        return null;
      }
    },
    { ttl: LAB_REFRESH_MS }
  );
  return parsed ? structuredClone(parsed) : null;
}

/**
 * Read only verdicts that this process can still stand behind: same rule
 * version, timeframe, live filters, cost model and candle sources. Anything
 * else is treated as untested, which is what makes the gate fail closed instead
 * of quoting yesterday's study.
 */
function readLab() {
  try {
    const parsed = readLabRaw();
    if (!parsed) return { results: {}, research: {}, updatedAt: null };
    const versionMatches = parsed.rulesVersion === LAB_RULES_VERSION;

    const plan = timeframes.plan(timeframes.entry());
    const results = {};
    for (const [symbol, r] of Object.entries(parsed.results || {})) {
      // Old FX verdicts are kept as read-only historical rows. They cannot be
      // re-verified after the FX definitions left the app, and they never feed
      // the live gate, which only reads the three app markets. They stay read
      // even if the top-level rules version moved on, because later app lab
      // runs must not hide restored history.
      if (isHistoricalLabRow(symbol, r)) {
        results[symbol] = { ...r, historical: true, readOnly: true };
        continue;
      }
      if (!versionMatches) continue;
      const range = r && r.evidence && r.evidence.entry ? r.evidence.entry.range : null;
      const expected =
        range === plan.labRange || range === plan.fallbackRange
          ? evidenceFor(symbol, plan, range)
          : null;
      if (r && sameEvidence(r.evidence, expected)) {
        results[symbol] = r;
      }
    }

    const research = {};
    if (versionMatches) {
      for (const [key, r] of Object.entries(parsed.research || {})) {
        const symbol = r && r.symbol;
        const range = r && r.evidence && r.evidence.entry ? r.evidence.entry.range : null;
        const expected =
          key === researchKey(ORB_SYMBOL) &&
          symbol === ORB_SYMBOL &&
          ORB_RANGES.includes(range)
            ? researchEvidenceFor(range)
            : null;
        if (r && sameResearchEvidence(r.evidence, expected)) {
          research[key] = r;
        }
      }
    }
    return { results, research, updatedAt: parsed.updatedAt || null };
  } catch {
    return { results: {}, research: {}, updatedAt: null };
  }
}

/**
 * Restored FX verdicts are read-only history. They have no evidence record
 * this build can rebuild, so they are kept by symbol, never re-measured and
 * never sent to the live gate.
 */
function isHistoricalLabRow(symbol, row) {
  return Boolean(row) && typeof row === "object" && !marketscope.isAppMarket(symbol);
}

function historicalLabRows(raw) {
  const out = {};
  for (const [symbol, row] of Object.entries((raw && raw.results) || {})) {
    if (!isHistoricalLabRow(symbol, row)) continue;
    out[symbol] = { ...row, historical: true, readOnly: true };
  }
  return out;
}

/**
 * Build the lab document for a write without letting a rule-version change or
 * a new app verdict delete the read-only historical FX rows.
 */
function labForWrite(raw) {
  const keepRaw = raw && raw.rulesVersion === LAB_RULES_VERSION;
  const lab = keepRaw ? { ...raw } : { updatedAt: (raw && raw.updatedAt) || null };
  const rawResults = keepRaw && raw.results && typeof raw.results === "object" ? raw.results : {};
  lab.results = { ...rawResults, ...historicalLabRows(raw), ...historicalLabRows(lab) };
  if (!lab.research || typeof lab.research !== "object") lab.research = {};
  return lab;
}

function writeLab(lab) {
  try {
    // Even a caller that built its own document cannot drop rows the file
    // already holds as read-only history.
    const rawHistorical = historicalLabRows(readLabRaw());
    lab.results = { ...rawHistorical, ...(lab.results || {}), ...historicalLabRows(lab) };
    lab.rulesVersion = LAB_RULES_VERSION;
    lab.timeframe = timeframes.entry();
    lab.rules = liveRuleState();
    writeJson(LAB_FILE, lab, 2);
  } catch (err) {
    state.error = err.message;
  }
}

/**
 * Register a test before it runs. The registration is written to lab.json with
 * the test name, rule, gate, parameters and random seed, so no result can be
 * shown for a test that was not declared before its data was looked at.
 */
function preregisterTest({ symbol, test, timeframe, params = {}, seed, ruleId, settings = null, rules = null, engine = null }) {
  const at = new Date().toISOString();
  const registration = {
    id: `${symbol}:${test}:${Date.now().toString(36)}:${Math.floor(Math.random() * 1e6)
      .toString(36)
      .padStart(4, "0")}`,
    symbol,
    test,
    at,
    timeframe,
    ruleId: ruleId || liveRuleState(symbol).rule,
    rules: rules || liveRuleState(symbol),
    ...(settings ? { settings: { ...settings } } : {}),
    ...(engine ? { engine } : {}),
    gate: gateBar(),
    checks: { ...RESEARCH_CHECKS },
    params,
    seed,
  };
  const raw = labForWrite(readLabRaw());
  const kept = Array.isArray(raw.testRegistrations) ? raw.testRegistrations.slice(-599) : [];
  raw.testRegistrations = [...kept, registration];
  raw.updatedAt = at;
  writeLab(raw);
  return registration;
}

function newTestSeed() {
  return Math.floor(Math.random() * 0xffffffff) >>> 0;
}

function mulberry32(seed) {
  let a = Number(seed) >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Worst peak-to-trough drawdown of cumulative closed-trade R. */
function worstDrawdownR(trades) {
  let cum = 0;
  let peak = 0;
  let worst = 0;
  for (const trade of trades || []) {
    cum += Number(trade && trade.r) || 0;
    if (cum > peak) peak = cum;
    const dd = peak - cum;
    if (dd > worst) worst = dd;
  }
  return Number(worst.toFixed(3));
}

/* ---------------------------- maths ---------------------------- */

/** Entry-hour buckets: where a rule's trades are actually opened, in UTC. */
function hourlyBreakdown(trades) {
  const out = [];
  for (let hour = 0; hour < 24; hour++) {
    const slice = trades.filter((t) => new Date(t.at).getUTCHours() === hour);
    if (!slice.length) continue;
    out.push({
      hour,
      ...summarise(slice.map((t) => t.r)),
      gross: summarise(slice.map((t) => t.grossR)),
      tStat: tStat(slice.map((t) => t.r)),
      avgCostR: Number(
        (slice.reduce((a, t) => a + (Number(t.totalCostR) || 0), 0) / slice.length).toFixed(4)
      ),
    });
  }
  return out;
}

function tStat(values) {
  const n = values.length;
  if (n < 2) return null;
  const mean = values.reduce((a, b) => a + b, 0) / n;
  const variance = values.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1);
  const sd = Math.sqrt(variance);
  if (!sd) return null;
  return Number((mean / (sd / Math.sqrt(n))).toFixed(2));
}

/**
 * UTC entry hours, as a sorted list, from a list/CSV of 0-23. `null` means no
 * filter at all, which is the live rule.
 */
function hourList(value) {
  const raw = Array.isArray(value) ? value : String(value == null ? "" : value).split(",");
  const seen = new Set();
  for (const item of raw) {
    // A blank entry is absent, not hour zero — Number("") is 0.
    if (String(item).trim() === "") continue;
    const n = Number(item);
    if (Number.isInteger(n) && n >= 0 && n <= 23) seen.add(n);
  }
  return seen.size ? [...seen].sort((a, b) => a - b) : null;
}

/**
 * The entry hours a research variant is allowed to use: `hours` keeps only
 * those, `skipHours` drops those, and both together intersect. `null` keeps the
 * live rule, which enters whenever the setup fires.
 */
function researchHours(hours, skipHours) {
  const keep = hourList(hours);
  const skip = hourList(skipHours);
  if (!keep && !skip) return null;
  if (!skip) return keep;
  const kept = keep || [...Array(24).keys()];
  // An empty result is kept as an empty list: a variant that excludes every
  // hour trades nothing, rather than quietly becoming the live rule.
  return kept.filter((h) => !skip.includes(h));
}

/**
 * Research-only entry window: only entries whose bar starts inside it count.
 * `from` and `to` are dates (anything `Date.parse` reads) or epoch ms, and
 * either side may be left out. `null` means the whole history, which is the
 * live rule. A split-half study uses this so the second half is a walk of its
 * own, with no entry carried in from the first.
 */
function entryWindow(from, to) {
  const edge = (value, name) => {
    if (value == null || String(value).trim() === "") return null;
    const ms = typeof value === "number" ? value : Date.parse(String(value));
    if (!Number.isFinite(ms)) throw new Error(`${name} is not a date: ${value}`);
    return ms;
  };
  const fromMs = edge(from, "--from");
  const toMs = edge(to, "--to");
  if (fromMs == null && toMs == null) return null;
  if (fromMs != null && toMs != null && toMs <= fromMs) {
    throw new Error("an entry window has to end after it starts");
  }
  return { fromMs, toMs };
}

/** First bar at or after `ms`, by binary search; bars are oldest first. */
function firstIndexAt(bars, ms) {
  if (!Number.isFinite(ms)) return 0;
  let lo = 0;
  let hi = bars.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (Number(bars[mid].t) < ms) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function summarise(values) {
  const n = values.length;
  if (!n) return { n: 0, winrate: null, totalR: 0, expectancy: null };
  const wins = values.filter((r) => r > 0).length;
  const totalR = values.reduce((a, b) => a + b, 0);
  return {
    n,
    winrate: Number(((wins / n) * 100).toFixed(1)),
    totalR: Number(totalR.toFixed(2)),
    expectancy: Number((totalR / n).toFixed(3)),
  };
}

/** The one gate. Both the live rule and research families read it. */
function gateReasons(oos, t, positiveFolds) {
  const reasons = [];
  if (oos.n < MIN_TEST_TRADES) reasons.push(`${oos.n} trades (needs ${MIN_TEST_TRADES})`);
  if (oos.expectancy == null || oos.expectancy <= MIN_EXPECTANCY) {
    reasons.push(`${oos.expectancy}R per trade net (needs above ${MIN_EXPECTANCY}R)`);
  }
  if (t == null || t < MIN_TSTAT) reasons.push(`t-stat ${t ?? "n/a"} (needs ${MIN_TSTAT})`);
  if (positiveFolds < MIN_POSITIVE_FOLDS) {
    reasons.push(`${positiveFolds}/${BLOCKS} blocks positive (needs ${MIN_POSITIVE_FOLDS})`);
  }
  return reasons;
}

function emaSeries(values, period) {
  const k = 2 / (period + 1);
  let prev = values[0];
  const out = [prev];
  for (let i = 1; i < values.length; i++) {
    prev = values[i] * k + prev * (1 - k);
    out.push(prev);
  }
  return out;
}

/**
 * Latest bar that had closed by `at`. The live watcher sees the forming candle;
 * a backtest must not, so a bar counts only once its whole span has passed.
 */
function latestClosedIndex(bars, at, span) {
  let lo = 0;
  let hi = bars.length - 1;
  let best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (bars[mid].t + span <= at) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best;
}

function trendLookup(bars, span) {
  if (!Array.isArray(bars) || bars.length < 55) return () => null;
  const closes = bars.map((b) => b.c);
  const fast = emaSeries(closes, 20);
  const slow = emaSeries(closes, 50);
  return (at) => {
    const j = latestClosedIndex(bars, at, span);
    if (j < 50) return null;
    return fast[j] > slow[j] ? "up" : fast[j] < slow[j] ? "down" : "flat";
  };
}

function biasLookup(bars) {
  if (!Array.isArray(bars) || bars.length < 210) return () => null;
  const closes = bars.map((b) => b.c);
  const fast = emaSeries(closes, 50);
  const slow = emaSeries(closes, 200);
  return (at) => {
    const j = latestClosedIndex(bars, at, 24 * 60 * 60 * 1000);
    if (j < 200) return null;
    return fast[j] > slow[j] ? "up" : fast[j] < slow[j] ? "down" : "flat";
  };
}

/* ------------------------- market data ------------------------- */

/** Entry bars plus the exact range and source that answered for them. */
async function labBars(candleSymbol, plan) {
  // The deep range is asked for twice. A long history pull is many broker
  // requests, and one throttled answer threw away a whole year of gold while a
  // quiet market pulled a year without complaint.
  const attempts = [plan.labRange, plan.labRange, plan.fallbackRange];
  for (let i = 0; i < attempts.length; i++) {
    const range = attempts[i];
    if (i > 0 && range === attempts[i - 1]) {
      await new Promise((resolve) => setTimeout(resolve, DEEP_RETRY_GAP_MS));
    }
    let bars = [];
    try {
      bars = await candlesMod.getCandles(candleSymbol, plan.timeframe, range);
    } catch {}
    if (Array.isArray(bars) && bars.length >= MIN_HISTORY) {
      return {
        bars,
        range,
        info: candlesMod.seriesInfo(candleSymbol, plan.timeframe, range),
      };
    }
  }
  return { bars: [], range: plan.labRange, info: null };
}

async function safeCandles(candleSymbol, interval, range) {
  try {
    const bars = await candlesMod.getCandles(candleSymbol, interval, range);
    return Array.isArray(bars) ? bars : [];
  } catch {
    return [];
  }
}

/* --------------------- research: NASDAQ ORB ---------------------- */

function researchKey(symbol = ORB_SYMBOL) {
  return `${symbol}:${ORB_FAMILY}`;
}

/** Group 5m bars by the cash session that was open when each bar started. */
function orbSessionGroups(bars) {
  const groups = new Map();
  (Array.isArray(bars) ? bars : []).forEach((bar, idx) => {
    const t = Number(bar && bar.t);
    if (!Number.isFinite(t)) return;
    const openedAt = sessions.sessionOpenedAt(ORB_SYMBOL, new Date(t));
    if (!openedAt) return;
    let group = groups.get(openedAt);
    if (!group) {
      group = { openedAt, bars: [] };
      groups.set(openedAt, group);
    }
    group.bars.push({ bar, idx });
  });
  for (const group of groups.values()) {
    group.bars.sort((a, b) => a.bar.t - b.bar.t);
  }
  return [...groups.values()].sort((a, b) => a.openedAt - b.openedAt);
}

/**
 * The ORB rule, applied to bars that are already in hand.
 *
 * A session is skipped unless it has every opening-range bar and its true last
 * bar, so a partial current session cannot be booked as a flat-at-close trade
 * and a holiday or a truncated feed cannot invent one. One trade per session:
 * the first completed 5m close outside the 15-minute range wins, the midpoint
 * is the stop, 1R is the target, and anything still open exits at the session's
 * last close. `strategies.resolve` supplies the same spread, slippage,
 * commission and pessimism as the live lab.
 */
function orbTradesFromBars(bars, costModel = null) {
  const groups = orbSessionGroups(bars);
  const trades = [];
  let incomplete = 0;
  let noBreakout = 0;
  let unresolved = 0;
  const span = 5 * 60 * 1000;

  for (const group of groups) {
    const date = new Date(group.openedAt);
    const def = sessions.sessionDefs(date).find((d) => d.name === ORB_SYMBOL);
    if (!def) {
      incomplete += 1;
      continue;
    }
    const closeMinutes = sessions.sessionCloseMinutes(def, date);
    if (closeMinutes == null) {
      incomplete += 1;
      continue;
    }
    const openMinutes = date.getUTCHours() * 60 + date.getUTCMinutes();
    const expectedLastSlot = Math.round((closeMinutes - openMinutes) / 5) - 1;
    if (!(expectedLastSlot >= 3)) {
      incomplete += 1;
      continue;
    }

    const slots = new Map();
    for (const item of group.bars) {
      const offset = Number(item.bar.t) - group.openedAt;
      const slot = Math.round(offset / span);
      if (slot < 0 || slot > expectedLastSlot) continue;
      if (Math.abs(offset - slot * span) > 1000) continue;
      if (!slots.has(slot)) slots.set(slot, item);
    }

    const lastSlot = Math.max(...slots.keys());
    if (lastSlot !== expectedLastSlot) {
      incomplete += 1;
      continue;
    }
    const first = slots.get(0);
    const second = slots.get(1);
    const third = slots.get(2);
    if (!first || !second || !third) {
      incomplete += 1;
      continue;
    }

    const high = Math.max(first.bar.h, second.bar.h, third.bar.h);
    const low = Math.min(first.bar.l, second.bar.l, third.bar.l);
    const stop = (high + low) / 2;

    let entryItem = null;
    let side = null;
    for (let slot = 3; slot < lastSlot; slot++) {
      const item = slots.get(slot);
      if (!item) continue;
      if (Number(item.bar.c) > high) {
        entryItem = item;
        side = "BUY";
        break;
      }
      if (Number(item.bar.c) < low) {
        entryItem = item;
        side = "SELL";
        break;
      }
    }
    if (!entryItem) {
      noBreakout += 1;
      continue;
    }

    const entry = Number(entryItem.bar.c);
    const risk = side === "BUY" ? entry - stop : stop - entry;
    if (!(risk > 0)) {
      noBreakout += 1;
      continue;
    }
    const target =
      side === "BUY" ? entry + risk * ORB_TARGET_R : entry - risk * ORB_TARGET_R;
    const sessionEndIdx = slots.get(lastSlot).idx;
    const result = strategies.resolve(
      bars,
      entryItem.idx,
      { side, entry, stop, target },
      sessionEndIdx + 1,
      costModel,
      {
        maxHoldBars: sessionEndIdx - entryItem.idx + 1,
        closeAtEnd: true,
      }
    );
    if (result.outcome === "open") {
      unresolved += 1;
      continue;
    }

    trades.push({
      entryIndex: entryItem.idx,
      session: date.toISOString(),
      at: new Date(entryItem.bar.t).toISOString(),
      side,
      entry: Number(entry.toFixed(8)),
      stop: Number(stop.toFixed(8)),
      target: Number(target.toFixed(8)),
      risk: Number(risk.toFixed(8)),
      outcome: result.outcome,
      r: result.r,
      grossR: result.grossR,
      bars: result.bars,
      totalCostR: Number((result.grossR - result.r).toFixed(3)),
      spreadR: Number(((Number(result.costs && result.costs.spread) || 0) / risk).toFixed(4)),
      commissionR: Number(result.costs && result.costs.commissionR) || 0,
    });
  }

  return { groups, trades, incomplete, noBreakout, unresolved };
}

function orbBlocks(trades) {
  const size = Math.ceil(trades.length / BLOCKS);
  const blocks = [];
  for (let k = 0; k < BLOCKS; k++) {
    const slice = size ? trades.slice(k * size, (k + 1) * size) : [];
    const net = slice.map((t) => t.r);
    const gross = slice.map((t) => t.grossR);
    blocks.push({
      fold: k + 1,
      ...summarise(net),
      gross: summarise(gross),
      flat: slice.filter((t) => t.outcome === "close").length,
    });
  }
  return blocks;
}

/** London or New York session open at this UTC time (research filter only). */
function inLondonOrNy(ms) {
  const date = new Date(ms);
  return sessions
    .sessionDefs(date)
    .some((def) => (def.name === "London" || def.name === "New York") && sessions.isOpen(def, date));
}

/**
 * Walk one block with the live entry rule. One position at a time, because that
 * is what the watcher and the executor do; overlapping trades would make the
 * sample look bigger and the t-stat stronger than the live record can be.
 */
function simulateBlock({ symbol, bars, from, to, plan, decimals, trading, exec, costModel, htfTrendAt, dayBiasAt, entryFromMs, entryToMs }) {
  const trades = [];
  const fourHourZones = new Map();
  let i = from;

  while (i < to) {
    const bar = bars[i];
    if (!bar || !Number.isFinite(bar.c)) {
      i += 1;
      continue;
    }

    // Research window: entries outside it are not taken, and they do not hold
    // the market's slot. The trade a bar inside the window opens is then
    // resolved exactly as the live rule resolves it.
    const barMs = Number(bar.t);
    if (Number.isFinite(entryFromMs) && barMs < entryFromMs) {
      i += 1;
      continue;
    }
    if (Number.isFinite(entryToMs) && barMs >= entryToMs) break;

    // Research-only session filter: the entry bar's UTC hour. A skipped hour
    // does not take the slot, so the next qualifying bar can still trade —
    // which is why an "exclude these hours" cell has to be walked again, and
    // cannot be learned by subtracting the per-hour buckets from the total.
    if (plan.hours && !plan.hours.includes(new Date(Number(bar.t)).getUTCHours())) {
      i += 1;
      continue;
    }

    const zoneStart = Math.max(0, i - plan.zoneWindow + 1);
    const zones = autozones.detectZones(bars.slice(zoneStart, i + 1), { maxPerSide: 3 });
    if (!zones.length) {
      i += 1;
      continue;
    }

    const at = Number(bar.t) + plan.minutes * 60 * 1000;
    // Research-only session filter: trade only while London or New York is
    // open at the moment the bar closes and the entry is taken.
    if (plan.session === "london-ny" && !inLondonOrNy(at)) {
      i += 1;
      continue;
    }
    const candles = bars.slice(Math.max(0, i - 119), i + 1);
    const signal = signalsMod.evaluateSignal({
      symbol,
      price: bar.c,
      zones,
      candles,
      decimals,
      htfBars: null,
      dailyBars: null,
      htfTrend: htfTrendAt(at),
      dayBias: dayBiasAt(at),
      requireHtf: trading.mtfFilter,
      // Read from the plan, so a research override is the checklist the walk
      // actually applies.
      minConfluence: plan.minConfluence,
      // Research override only: the live config leaves plan.targetR undefined
      // so the signal's own 2R default stands.
      targetR: plan.targetR,
      at,
      barMs: plan.minutes * 60 * 1000,
    });

    // The watcher holds a setup whose last closed bar finished against it; it
    // is not sent. The lab does not enter it either.
    if (!signal || !signal.confirmation || signal.confirmation.ok !== true) {
      i += 1;
      continue;
    }

    // Research-only strict trend agreement: the higher-timeframe trend must
    // point the same way as the signal side. Flat, missing or against is no
    // trade. The live rule only blocks a trend that points against.
    if (plan.requireTrend) {
      const agrees =
        signal.side === "BUY" ? signal.htfTrend === "up" : signal.htfTrend === "down";
      if (!agrees) {
        i += 1;
        continue;
      }
    }

    // Research-only sweep / failed-break confirmation: the zone must have
    // been pierced on the stop side within the last N bars (1 or 2), and price
    // must close back inside it on this bar. The signal already requires the
    // close to sit inside the zone and finish with the trade.
    if (plan.sweepBars) {
      const buySide = signal.side === "BUY";
      const edge = buySide ? Number(signal.zone.low) : Number(signal.zone.high);
      let swept = false;
      const firstSweep = Math.max(0, i - plan.sweepBars + 1);
      for (let k = firstSweep; k <= i; k++) {
        const bb = bars[k];
        if (buySide ? Number(bb.l) < edge : Number(bb.h) > edge) {
          swept = true;
          break;
        }
      }
      if (!swept) {
        i += 1;
        continue;
      }
    }

    // Research-only: a 15m setup must sit inside a closed 4h zone of the same
    // kind (demand for BUY, supply for SELL). Zones are detected on the last
    // 450 four-hour bars up to the last 4h bar closed by entry time, and each
    // 4h bar is computed once so the walk stays one pass.
    if (plan.require4hZone) {
      const fh = plan.fourHourBars;
      const fhSpan = 240 * 60 * 1000;
      if (!Array.isArray(fh) || fh.length < 60) {
        i += 1;
        continue;
      }
      const k = latestClosedIndex(fh, at, fhSpan);
      if (k < 0) {
        i += 1;
        continue;
      }
      if (!fourHourZones.has(k)) {
        fourHourZones.set(
          k,
          autozones.detectZones(fh.slice(Math.max(0, k - 449), k + 1), { maxPerSide: 3 })
        );
      }
      const wantType = signal.side === "BUY" ? "demand" : "supply";
      const price = Number(signal.price);
      const fits = (fourHourZones.get(k) || []).some(
        (z) => z.type === wantType && price >= z.low && price <= z.high
      );
      if (!fits) {
        i += 1;
        continue;
      }
    }

    // Thin stops are refused by the watcher before an order exists. A research
    // floor can raise the refusal multiple — the stop is not moved, a setup
    // whose stop is too close to the spread is simply not taken — which lowers
    // what each remaining trade pays in R terms.
    const thin = costsMod.thinStop({
      symbol,
      entry: signal.entry,
      stop: signal.stop,
      config: exec,
      multiple: plan.minStopSpreads || costsMod.MIN_STOP_SPREAD_MULTIPLE,
    });
    if (thin.thin) {
      i += 1;
      continue;
    }

    let entryForTrade = signal.entry;
    let stopForTrade = signal.stop;
    let targetForTrade = signal.target;
    let risk = Math.abs(Number(entryForTrade) - Number(stopForTrade));
    let fillIndex = i;
    const resolveOpts = {
      maxHoldBars: plan.maxHoldBars,
      ...(plan.partialAtR ? { partialAtR: plan.partialAtR } : {}),
      ...(plan.breakeven === false ? { breakeven: false } : {}),
      ...(plan.breakevenAtR ? { breakevenAtR: plan.breakevenAtR } : {}),
    };

    // Research-only limit entry: a resting limit at the zone's far edge
    // (zone.low for a demand buy, zone.high for a supply sell). `limitDepth`
    // moves the limit into the zone from that far edge: 0 is the far edge,
    // 0.25 is a quarter of the way across, 0.5 is the midpoint. A limit only
    // counts as a pullback when it sits below the signal price for a BUY (or
    // above it for a SELL). The trade is taken only if a later bar trades at
    // that price. `wideStopAtr` replaces the live stop with the zone's far
    // side plus an ATR(14) buffer: zone.low - k*ATR for a BUY, zone.high +
    // k*ATR for a SELL. The target is 2R from the actual fill, and the resolver
    // charges no entry spread and no entry slippage — the exit still pays the
    // same cost table.
    if (plan.limitEntry) {
      const depthWanted = Number(plan.limitDepth);
      const depth = Number.isFinite(depthWanted) ? Math.min(1, Math.max(0, depthWanted)) : 0;
      const zoneLow = Number(signal.zone.low);
      const zoneHigh = Number(signal.zone.high);
      const zoneSpan = zoneHigh - zoneLow;
      const limitPrice =
        signal.side === "BUY" ? zoneLow + zoneSpan * depth : zoneHigh - zoneSpan * depth;
      // A limit on the wrong side of the signal price is not a pullback fill.
      const pullback =
        signal.side === "BUY" ? limitPrice < Number(signal.price) : limitPrice > Number(signal.price);
      if (!(limitPrice > 0) || !pullback) {
        i += 1;
        continue;
      }
      let fillStop = Number(signal.stop);
      if (plan.wideStopAtr) {
        const atr = atrAt(bars, i, 14);
        if (!(atr > 0)) {
          i += 1;
          continue;
        }
        fillStop =
          signal.side === "BUY"
            ? zoneLow - atr * plan.wideStopAtr
            : zoneHigh + atr * plan.wideStopAtr;
      }
      const fillRisk = Math.abs(limitPrice - fillStop);
      if (!(fillRisk > 0)) {
        i += 1;
        continue;
      }
      const targetR = Number(plan.targetR) > 0 ? Number(plan.targetR) : 2;
      let fillTarget;
      if (plan.targetAtr) {
        const atrTarget = atrAt(bars, i, 14);
        if (!(atrTarget > 0)) {
          i += 1;
          continue;
        }
        fillTarget =
          signal.side === "BUY"
            ? limitPrice + atrTarget * plan.targetAtr
            : limitPrice - atrTarget * plan.targetAtr;
      } else {
        fillTarget =
          signal.side === "BUY"
            ? limitPrice + fillRisk * targetR
            : limitPrice - fillRisk * targetR;
      }
      const horizon = Math.min(i + plan.maxHoldBars, to - 1);
      let fill = -1;
      for (let j = i + 1; j <= horizon; j++) {
        const bb = bars[j];
        if (!bb) break;
        const touched =
          signal.side === "BUY" ? Number(bb.l) <= limitPrice : Number(bb.h) >= limitPrice;
        if (touched) {
          fill = j;
          break;
        }
      }
      if (fill < 0) {
        i = Math.max(i + plan.cooldownBars, i + 1);
        continue;
      }
      fillIndex = fill;
      entryForTrade = limitPrice;
      stopForTrade = fillStop;
      targetForTrade = fillTarget;
      risk = fillRisk;
      resolveOpts.limitEntry = true;
      resolveOpts.entryBar = fill;
    }

    if (!(risk > 0)) {
      i += 1;
      continue;
    }

    if (!plan.limitEntry && plan.targetAtr) {
      const atrTarget = atrAt(bars, i, 14);
      if (!(atrTarget > 0)) {
        i += 1;
        continue;
      }
      targetForTrade =
        signal.side === "BUY"
          ? entryForTrade + atrTarget * plan.targetAtr
          : entryForTrade - atrTarget * plan.targetAtr;
    }

    // The same resolver the brain uses: entry half-spread and adverse
    // slippage, exit half-spread, round-turn commission, gap fills, and the
    // live stop ladder.
    const result = strategies.resolve(
      bars,
      i,
      { side: signal.side, entry: entryForTrade, stop: stopForTrade, target: targetForTrade },
      to,
      costModel,
      resolveOpts
    );

    const expired = result.outcome === "open";
    const spreadR = Number((Number(result.costs && result.costs.spread) / risk).toFixed(4));
    const commissionR = Number(result.costs && result.costs.commissionR) || 0;
    const rrMultiple =
      risk > 0 && Number.isFinite(Number(targetForTrade))
        ? Math.abs(Number(targetForTrade) - Number(entryForTrade)) / risk
        : Number(plan.targetR) > 0
          ? Number(plan.targetR)
          : 2;
    trades.push({
      entryIndex: fillIndex,
      outcome: expired ? "expired" : result.outcome,
      r: expired ? 0 : result.r,
      grossR: expired ? 0 : result.grossR,
      bars: result.bars,
      at: new Date((bars[fillIndex] || bar).t).toISOString(),
      // The signal bar's time, kept for research-only entry-hour studies. The
      // live rule does not read it.
      signalAt: new Date(bar.t).toISOString(),
      side: signal.side,
      risk: Number(risk.toFixed(8)),
      spreadR,
      commissionR,
      totalCostR: Number((spreadR + commissionR).toFixed(4)),
      // Kept in memory for the coin-flip and sensitivity checks. The stored
      // verdict only keeps the small fields selected in includeTrades.
      signalIndex: i,
      signalEntry: Number(signal.entry),
      signalStop: Number(signal.stop),
      signalPrice: Number(signal.price),
      zoneLow: Number(signal.zone && signal.zone.low),
      zoneHigh: Number(signal.zone && signal.zone.high),
      fillEntry: Number(entryForTrade),
      fillStop: Number(stopForTrade),
      fillTarget: Number(targetForTrade),
      rrMultiple: Number(rrMultiple.toFixed(4)),
      confluenceScore: signal.confluence && signal.confluence.score != null ? signal.confluence.score : null,
    });

    const held = Math.max(1, Number(result.bars) || 1);
    // A closed trade frees the market on the next bar. An expiry frees it at
    // the end of the 24-hour window. The live 30-minute cooldown applies to
    // both, so the lab cannot enter more often than the watcher could.
    const after = expired ? fillIndex + held : fillIndex + held + 1;
    i = Math.max(after, i + plan.cooldownBars);
  }

  return trades;
}

/* ---------------------- research checks (Youssef) ---------------------- */

function testResolveOpts(plan) {
  return {
    maxHoldBars: plan.maxHoldBars,
    ...(plan.partialAtR ? { partialAtR: plan.partialAtR } : {}),
    ...(plan.breakeven === false ? { breakeven: false } : {}),
    ...(plan.breakevenAtR ? { breakevenAtR: plan.breakevenAtR } : {}),
  };
}

/**
 * Coin-flip check: replace every real entry with a random side at the same
 * entry time, keeping the same stop distance, the same target multiple and the
 * same cost model. BUY and SELL outcomes are resolved once per real entry, so
 * 1,000 random runs are cheap and reproducible from the registered seed.
 */
function coinFlipCheck({ symbol, bars, trades, plan, costModel, realOos, realTStat, seed, registrationId }) {
  const opts = testResolveOpts(plan);
  const outcomes = [];
  for (const trade of trades || []) {
    const idx = Number(trade.entryIndex);
    const bar = bars[idx];
    const entry = Number(bar && bar.c);
    const risk = Number(trade.risk);
    if (!(entry > 0) || !(risk > 0)) continue;
    const rr = Number(trade.rrMultiple) > 0 ? Number(trade.rrMultiple) : 2;
    const runSide = (side) => {
      const stop = side === "BUY" ? entry - risk : entry + risk;
      const target = side === "BUY" ? entry + risk * rr : entry - risk * rr;
      const result = strategies.resolve(
        bars,
        idx,
        { side, entry, stop, target },
        bars.length,
        costModel,
        opts
      );
      return result.outcome === "open" ? 0 : Number(result.r) || 0;
    };
    outcomes.push({ buy: runSide("BUY"), sell: runSide("SELL") });
  }
  const realNetR = realOos && Number.isFinite(Number(realOos.expectancy)) ? Number(realOos.expectancy) : null;
  const realT = realTStat == null || !Number.isFinite(Number(realTStat)) ? null : Number(realTStat);
  if (!outcomes.length) {
    return {
      registrationId,
      runs: 0,
      tradesPerRun: 0,
      seed,
      realNetR,
      realTStat: realT,
      matchOrBeatNetR: 0,
      matchOrBeatTStat: realT == null ? null : 0,
      matchOrBeatBoth: realT == null ? null : 0,
      randomMeanNetR: null,
      randomMeanTStat: null,
      error: "no trades to resample",
    };
  }
  const rng = mulberry32(seed);
  let matchR = 0;
  let matchT = 0;
  let matchBoth = 0;
  let sumNet = 0;
  let sumT = 0;
  let tCount = 0;
  for (let run = 0; run < RESEARCH_CHECKS.coinFlipRuns; run++) {
    const values = [];
    let total = 0;
    for (const o of outcomes) {
      const r = rng() < 0.5 ? o.buy : o.sell;
      values.push(r);
      total += r;
    }
    const expectancy = total / values.length;
    const ts = tStat(values);
    const beatR = realNetR == null || expectancy >= realNetR - 1e-9;
    const beatT = realT == null || (ts != null && ts >= realT);
    if (beatR) matchR += 1;
    if (realT != null && beatT) matchT += 1;
    if (beatR && beatT) matchBoth += 1;
    sumNet += expectancy;
    if (ts != null) {
      sumT += ts;
      tCount += 1;
    }
  }
  return {
    registrationId,
    runs: RESEARCH_CHECKS.coinFlipRuns,
    tradesPerRun: outcomes.length,
    seed,
    realNetR,
    realTStat: realT,
    matchOrBeatNetR: matchR,
    matchOrBeatTStat: realT == null ? null : matchT,
    matchOrBeatBoth: realT == null ? null : matchBoth,
    randomMeanNetR: Number((sumNet / RESEARCH_CHECKS.coinFlipRuns).toFixed(4)),
    randomMeanTStat: tCount ? Number((sumT / tCount).toFixed(2)) : null,
  };
}

/** Resolve one real entry again under a perturbed plan. */
function resolvePerturbedTrade({ symbol, bars, trade, plan, exec, costModel }) {
  const i = Number(trade.signalIndex);
  const bar = bars[i];
  if (!bar || !Number.isFinite(i)) return null;
  if (Number(plan.minConfluence) > 0 && trade.confluenceScore != null) {
    if (Number(trade.confluenceScore) < Number(plan.minConfluence)) return null;
  }
  const thin = costsMod.thinStop({
    symbol,
    entry: trade.signalEntry,
    stop: trade.signalStop,
    config: exec,
    multiple: plan.minStopSpreads || costsMod.MIN_STOP_SPREAD_MULTIPLE,
  });
  if (thin.thin) return null;

  const side = trade.side;
  const resolveOpts = testResolveOpts(plan);
  let entryForTrade;
  let stopForTrade;
  let targetForTrade;
  let risk;
  let fillIndex = -1;

  if (plan.limitEntry) {
    const depthWanted = Number(plan.limitDepth);
    const depth = Number.isFinite(depthWanted) ? Math.min(1, Math.max(0, depthWanted)) : 0;
    const zoneLow = Number(trade.zoneLow);
    const zoneHigh = Number(trade.zoneHigh);
    if (!(zoneLow > 0) || !(zoneHigh > 0)) return null;
    const zoneSpan = zoneHigh - zoneLow;
    const limitPrice = side === "BUY" ? zoneLow + zoneSpan * depth : zoneHigh - zoneSpan * depth;
    const pullback =
      side === "BUY" ? limitPrice < Number(trade.signalPrice) : limitPrice > Number(trade.signalPrice);
    if (!(limitPrice > 0) || !pullback) return null;
    let fillStop = Number(trade.signalStop);
    if (plan.wideStopAtr) {
      const atr = atrAt(bars, i, 14);
      if (!(atr > 0)) return null;
      fillStop = side === "BUY" ? zoneLow - atr * plan.wideStopAtr : zoneHigh + atr * plan.wideStopAtr;
    }
    const fillRisk = Math.abs(limitPrice - fillStop);
    if (!(fillRisk > 0)) return null;
    const targetR = Number(plan.targetR) > 0 ? Number(plan.targetR) : 2;
    let fillTarget;
    if (plan.targetAtr) {
      const atr = atrAt(bars, i, 14);
      if (!(atr > 0)) return null;
      fillTarget =
        side === "BUY" ? limitPrice + atr * plan.targetAtr : limitPrice - atr * plan.targetAtr;
    } else {
      fillTarget =
        side === "BUY" ? limitPrice + fillRisk * targetR : limitPrice - fillRisk * targetR;
    }
    const horizon = Math.min(i + plan.maxHoldBars, bars.length - 1);
    for (let j = i + 1; j <= horizon; j++) {
      const bb = bars[j];
      if (!bb) break;
      const touched = side === "BUY" ? Number(bb.l) <= limitPrice : Number(bb.h) >= limitPrice;
      if (touched) {
        fillIndex = j;
        break;
      }
    }
    if (fillIndex < 0) return null;
    entryForTrade = limitPrice;
    stopForTrade = fillStop;
    targetForTrade = fillTarget;
    risk = fillRisk;
    resolveOpts.limitEntry = true;
    resolveOpts.entryBar = fillIndex;
  } else {
    entryForTrade = Number(trade.signalEntry);
    stopForTrade = Number(trade.signalStop);
    targetForTrade = Number(trade.signalTarget);
    risk = Math.abs(entryForTrade - stopForTrade);
    if (!(risk > 0)) return null;
    if (plan.targetAtr) {
      const atr = atrAt(bars, i, 14);
      if (!(atr > 0)) return null;
      targetForTrade =
        side === "BUY" ? entryForTrade + atr * plan.targetAtr : entryForTrade - atr * plan.targetAtr;
    } else {
      const targetR = Number(plan.targetR) > 0 ? Number(plan.targetR) : 2;
      targetForTrade =
        side === "BUY" ? entryForTrade + risk * targetR : entryForTrade - risk * targetR;
    }
    fillIndex = i;
  }

  const result = strategies.resolve(
    bars,
    i,
    { side, entry: entryForTrade, stop: stopForTrade, target: targetForTrade },
    bars.length,
    costModel,
    resolveOpts
  );
  return result.outcome === "open" ? 0 : Number(result.r) || 0;
}

/** Perturb every numeric rule setting by up to 20% at random. */
function perturbPlan(plan, rng) {
  const out = { ...plan };
  const moved = [];
  const bump = (key) => {
    const original = Number(out[key]);
    if (!Number.isFinite(original)) return;
    if (original === 0) return;
    const factor = 1 - RESEARCH_CHECKS.sensitivityStepPct / 100 + rng() * (RESEARCH_CHECKS.sensitivityStepPct / 50);
    let value = original * factor;
    if (key === "maxHoldBars") value = Math.max(1, Math.round(value));
    else if (key === "minConfluence") value = Math.max(0, Math.min(5, Math.round(value)));
    else if (key === "limitDepth") value = Math.min(1, Math.max(0, value));
    else value = Math.max(0.1, value);
    value = Number(value.toFixed(4));
    out[key] = value;
    moved.push({ key, from: original, to: value });
  };
  bump("targetR");
  const originalHold = Number(out.holdHours);
  if (Number.isFinite(originalHold) && originalHold > 0) {
    const factor =
      1 - RESEARCH_CHECKS.sensitivityStepPct / 100 +
      rng() * (RESEARCH_CHECKS.sensitivityStepPct / 50);
    const holdHours = Number(Math.max(1, originalHold * factor).toFixed(2));
    out.holdHours = holdHours;
    out.maxHoldBars = Math.max(1, Math.round((holdHours * 60) / Number(plan.minutes || 15)));
    moved.push({ key: "holdHours", from: originalHold, to: holdHours });
  } else {
    bump("maxHoldBars");
  }
  bump("minStopSpreads");
  if (plan.limitEntry) bump("limitDepth");
  bump("wideStopAtr");
  bump("targetAtr");
  bump("minConfluence");
  bump("partialAtR");
  bump("breakevenAtR");
  return { plan: out, moved };
}

function sensitivityCheck({ symbol, bars, trades, plan, exec, costModel, seed, registrationId }) {
  const rng = mulberry32(seed);
  const nets = [];
  const tstats = [];
  let aboveGate = 0;
  let aboveGateAndT = 0;
  let noTrades = 0;
  let movedKeys = [];
  for (let run = 0; run < RESEARCH_CHECKS.sensitivityRuns; run++) {
    const perturbed = perturbPlan(plan, rng);
    if (!movedKeys.length) movedKeys = perturbed.moved.map((m) => m.key);
    const values = [];
    for (const trade of trades || []) {
      const r = resolvePerturbedTrade({
        symbol,
        bars,
        trade,
        plan: perturbed.plan,
        exec,
        costModel,
      });
      if (r == null) continue;
      values.push(r);
    }
    if (!values.length) {
      noTrades += 1;
      continue;
    }
    const total = values.reduce((a, b) => a + b, 0);
    const expectancy = Number((total / values.length).toFixed(4));
    const ts = tStat(values);
    nets.push(expectancy);
    if (ts != null) tstats.push(ts);
    if (expectancy > MIN_EXPECTANCY) aboveGate += 1;
    if (expectancy > MIN_EXPECTANCY && ts != null && ts >= MIN_TSTAT) aboveGateAndT += 1;
  }
  return {
    registrationId,
    runs: RESEARCH_CHECKS.sensitivityRuns,
    rangePct: RESEARCH_CHECKS.sensitivityStepPct,
    seed,
    parameters: movedKeys,
    worstNetR: nets.length ? Math.min(...nets) : null,
    worstTStat: tstats.length ? Math.min(...tstats) : null,
    aboveGate,
    aboveGateAndTStat: aboveGateAndT,
    runsWithNoTrades: noTrades,
  };
}

/* ------------------------- one market -------------------------- */

async function evaluateMarket(symbol, candleSymbol, timeframe = timeframes.entry(), opts = {}) {
  // The live rule is the variant promoted after Round 4. Only `runFor` asks
  // for it; research scripts pass their own options and keep the basic rule.
  if (opts.liveRule === true) {
    opts = {
      ...opts,
      limitEntry: LIVE_RULE.limitEntry,
      limitDepth: LIVE_RULE.limitDepth,
      wideStopAtr: LIVE_RULE.wideStopAtr,
      targetR: LIVE_RULE.targetR,
      maxHoldHours: LIVE_RULE.holdHours,
    };
  }
  const plan = timeframes.plan(timeframe);
  // A hold-length variant exists so the same rule can be measured as a swing
  // trade (a trade that may stay open for days) without touching the live rule.
  // A variant result is research only: no caller may store it as a live verdict,
  // because the watcher still expires its trades on the 24-hour clock.
  const holdHours = Number(opts.maxHoldHours);
  if (Number.isFinite(holdHours) && holdHours > 0) {
    plan.maxHoldBars = Math.max(1, Math.ceil((holdHours * 60) / plan.minutes));
    plan.holdHours = holdHours;
  } else {
    plan.holdHours = 24;
  }
  // Payoff variants are research too. The live rule takes profit at 2R, so a
  // different multiple is a hypothesis about another rule, not a verdict on
  // this one, and the caller may not store it as the market's live result.
  const targetR = Number(opts.targetR);
  const researchTarget = Number.isFinite(targetR) && targetR > 0 ? targetR : 2;
  // Research-only volatility-scaled target, in ATR(14) multiples from the fill.
  const targetAtrWanted = Number(opts.targetAtr);
  const targetAtr =
    Number.isFinite(targetAtrWanted) && targetAtrWanted > 0 ? targetAtrWanted : null;
  // A batch runner may hand in bars it already fetched and cut once, so every
  // test and version in the round measures the same series without re-fetching.
  const entry = opts.entry
    ? { bars: opts.entry.bars, range: opts.entry.range, info: opts.entry.info }
    : await labBars(candleSymbol, plan);
  const bars = entry.bars;
  if (bars.length < MIN_HISTORY) {
    throw new Error(`not enough ${plan.timeframe} history (${bars.length} bars)`);
  }
  // A fallback feed is a different market under the same ticker. The verdict
  // would not describe the series this app actually trades, so it is refused
  // rather than stored with a footnote nobody re-checks.
  if (!entry.info || entry.info.actualKnown !== true) {
    throw new Error(`entry series source unknown for ${candleSymbol} ${plan.timeframe} ${entry.range}`);
  }
  if (entry.info.fallback || entry.info.depthFallback) {
    const why = entry.info.reason ? `: ${entry.info.reason}` : "";
    throw new Error(`entry series came from a fallback feed (${entry.info.provider})${why}`);
  }

  // The lab needs the daily series to cover the entry history plus the 200-day
  // bias warmup, and the higher timeframe to cover the whole entry history.
  // Fetching the live watcher's one-month HTF / one-year daily ranges would
  // leave most of the study with no filter at all, which is not the live rule.
  let dailyBars = opts.dailyBars || (await safeCandles(candleSymbol, "1d", DAILY_RANGE));
  let dailyInfo = opts.dailyInfo || candlesMod.seriesInfo(candleSymbol, "1d", DAILY_RANGE);
  if (!dailyInfo || dailyInfo.actualKnown !== true) {
    throw new Error(`daily series source unknown for ${candleSymbol} ${DAILY_RANGE}`);
  }
  if (dailyInfo.fallback) {
    throw new Error(`daily series came from a fallback feed (${dailyInfo.provider})`);
  }
  // Some broker daily histories are only a year deep, which leaves the 50/200
  // daily bias with almost no warmup inside the study. Yahoo keeps the long
  // daily series for these tickers; use it only for the bias, never for
  // entries, and record it as the explicit depth fallback it is.
  if (dailyBars.length < 250) {
    const reason = `broker daily history shorter than 250 bars (${dailyBars.length})`;
    let yahooDaily = [];
    try {
      yahooDaily = await candlesMod.getYahooCandles(candleSymbol, "1d", DAILY_RANGE, {
        depthFallback: true,
        record: false,
        reason,
      });
    } catch {}
    if (yahooDaily.length > dailyBars.length) {
      dailyBars = yahooDaily;
      dailyInfo = {
        ...dailyInfo,
        provider: "yahoo",
        providerSymbol: candleSymbol,
        fallback: false,
        depthFallback: true,
        reason,
        actualKnown: true,
        bars: yahooDaily.length,
      };
    }
  }
  // Research-only rule variants. None of these is written to the live
  // results: the watcher and `runFor` call this without them, so the stored
  // verdict always describes the live rule.
  const requireTrend = opts.requireTrend === "1h" || opts.requireTrend === "4h" ? opts.requireTrend : null;
  const session = String(opts.session || "").toLowerCase() === "london-ny" ? "london-ny" : null;
  const partialWanted = Number(opts.partialAtR);
  const partialAtR = Number.isFinite(partialWanted) && partialWanted > 0 ? partialWanted : null;
  const breakevenOff = opts.breakeven === false;
  const breakevenAtRWanted = Number(opts.breakevenAtR);
  const breakevenAtR =
    Number.isFinite(breakevenAtRWanted) && breakevenAtRWanted > 0 ? breakevenAtRWanted : null;
  // Research-only entry variants. Each changes the entry, not the gate, and
  // none is written to the live results: `runFor` never passes them.
  const sweepWanted = Number(opts.sweepBars);
  const sweepBars = sweepWanted === 1 || sweepWanted === 2 ? sweepWanted : null;
  const require4hZone = opts.require4hZone === true;
  const limitEntry = opts.limitEntry === true;
  const depthWanted = Number(opts.limitDepth);
  const limitDepth =
    limitEntry && Number.isFinite(depthWanted) ? Math.min(1, Math.max(0, depthWanted)) : 0;
  const wideWanted = Number(opts.wideStopAtr);
  const wideStopAtr =
    limitEntry && Number.isFinite(wideWanted) && wideWanted > 0 ? wideWanted : null;
  const trendMinutes = requireTrend === "4h" ? 240 : requireTrend === "1h" ? 60 : plan.htfMinutes;
  const htfBars =
    plan.htf === "1d" && !requireTrend
      ? dailyBars
      : candlesMod.aggregateBars(bars, trendMinutes * 60 * 1000);

  const cfg = market.DEFAULTS[symbol] || {};
  const decimals = Number.isFinite(Number(cfg.decimals)) ? Number(cfg.decimals) : 2;
  const exec = settings.getExecConfig();
  const trading = settings.getTradingConfig();
  const liveConfluence = Number(trading.minConfluence) || 0;
  // A confluence variant is measured against the same checklist, just with a
  // harder entry bar. It is never written back to settings.
  const wantedConfluence = Number(opts.minConfluence);
  const rules = {
    mtfFilter: trading.mtfFilter === true,
    minConfluence: Number.isFinite(wantedConfluence)
      ? Math.min(5, Math.max(0, Math.trunc(wantedConfluence)))
      : liveConfluence,
  };
  if (opts.liveRule === true) {
    rules.rule = LIVE_RULE.id;
    rules.limitEntry = LIVE_RULE.limitEntry;
    rules.limitDepth = LIVE_RULE.limitDepth;
    rules.wideStopAtr = LIVE_RULE.wideStopAtr;
    rules.targetR = LIVE_RULE.targetR;
    rules.holdHours = LIVE_RULE.holdHours;
    if (Number(opts.targetAtr) > 0) rules.targetAtr = Number(opts.targetAtr);
  }
  // Entry-hour variants are research only: the live watcher enters whenever the
  // setup fires, at whatever hour that is. A filter here is a hypothesis about
  // a different rule, so it never reaches the stored verdict.
  const hours = researchHours(opts.hours, opts.skipHours);
  // A window is research only too: the live walk has no start or end date.
  const window = entryWindow(opts.from, opts.to);
  // A minimum stop distance in spreads is research only too. The live watcher
  // already refuses a stop closer than 4 spreads; this only raises that floor,
  // so it removes trades instead of placing different ones.
  const wantedStopSpreads = Number(opts.minStopSpreads);
  const minStopSpreads =
    Number.isFinite(wantedStopSpreads) && wantedStopSpreads > 0
      ? wantedStopSpreads
      : costsMod.MIN_STOP_SPREAD_MULTIPLE;
  plan.targetR = researchTarget;
  plan.targetAtr = targetAtr;
  plan.minConfluence = rules.minConfluence;
  plan.hours = hours;
  plan.minStopSpreads = minStopSpreads;
  plan.requireTrend = requireTrend;
  plan.session = session;
  plan.partialAtR = partialAtR;
  plan.breakeven = !breakevenOff;
  plan.breakevenAtR = breakevenAtR;
  plan.sweepBars = sweepBars;
  plan.require4hZone = require4hZone;
  plan.limitEntry = limitEntry;
  plan.limitDepth = limitDepth;
  plan.wideStopAtr = wideStopAtr;
  plan.fourHourBars = require4hZone
    ? candlesMod.aggregateBars(bars, 240 * 60 * 1000)
    : null;
  const variant = {};
  if (plan.holdHours !== 24) variant.maxHoldHours = plan.holdHours;
  if (researchTarget !== 2) variant.targetR = researchTarget;
  if (targetAtr) variant.targetAtr = targetAtr;
  if (rules.minConfluence !== liveConfluence) variant.minConfluence = rules.minConfluence;
  if (hours) variant.hours = hours;
  if (minStopSpreads !== costsMod.MIN_STOP_SPREAD_MULTIPLE) {
    variant.minStopSpreads = minStopSpreads;
  }
  if (requireTrend) variant.requireTrend = requireTrend;
  if (session) variant.session = session;
  if (partialAtR) variant.partialAtR = partialAtR;
  if (breakevenOff) variant.breakeven = false;
  if (breakevenAtR) variant.breakevenAtR = breakevenAtR;
  if (sweepBars) variant.sweepBars = sweepBars;
  if (require4hZone) variant.require4hZone = true;
  if (limitEntry) variant.limitEntry = true;
  if (limitDepth !== 0) variant.limitDepth = limitDepth;
  if (wideStopAtr) variant.wideStopAtr = wideStopAtr;
  if (window) {
    variant.entryFrom = window.fromMs == null ? null : new Date(window.fromMs).toISOString();
    variant.entryTo = window.toMs == null ? null : new Date(window.toMs).toISOString();
  }

  // One cost model for the whole study, captured now. If a setting moves while
  // the walk is running, the verdict must name what it actually paid.
  const cost = currentCost(symbol);
  const cheaper = researchCostModel(cost, opts.cost, symbol);
  const costModel = {
    spread: cheaper.spread,
    slippage: cheaper.slippage,
    commissionPerLot: cheaper.commissionPerLot,
    valuePerUnit: cheaper.valuePerUnit,
  };
  // A cheaper broker is a hypothesis about another account, so the variant
  // names it. The live rule still pays `cost`.
  if (cheaper.broker) {
    variant.costModel = {
      broker: cheaper.broker,
      spreadUnits: cheaper.spread,
      commissionPerLot: cheaper.commissionPerLot,
    };
  } else if (cheaper.spreadMultiple !== 1 || cheaper.commissionPerLot !== cost.commissionPerLot) {
    variant.costModel = {
      spreadMultiple: cheaper.spreadMultiple,
      commissionPerLot: cheaper.commissionPerLot,
    };
  }

  const htfTrendAt = trendLookup(htfBars, trendMinutes * 60 * 1000);
  const dayBiasAt = biasLookup(dailyBars);

  // Leave enough bars for the zone window and the 120-bar volatility/confirmation
  // slice. Every block is out of sample by construction: the live rules are fixed.
  const warmup = Math.max(plan.zoneWindow + 1, 210);
  if (bars.length <= warmup + BLOCKS * 20) {
    throw new Error(`not enough ${plan.timeframe} bars after warmup (${bars.length})`);
  }

  // Folds are entry cohorts of the window actually measured. A split-half study
  // is therefore judged on its own three thirds, not on folds left empty by the
  // first half being skipped.
  const foldFrom = Math.max(warmup, firstIndexAt(bars, window ? window.fromMs : null));
  const foldTo = Math.min(bars.length, window && window.toMs != null ? firstIndexAt(bars, window.toMs) : bars.length);
  if (foldTo - foldFrom <= BLOCKS * 20) {
    throw new Error(`entry window holds too few ${plan.timeframe} bars (${foldTo - foldFrom})`);
  }
  const blockSize = Math.floor((foldTo - foldFrom) / BLOCKS);
  const blocks = [];

  // Walk the whole series once, one trade at a time. Splitting the walk into
  // three separate simulations would cut positions off at a fold boundary and
  // let the next fold enter while the truncated trade was still open. The
  // folds below are entry cohorts: a trade belongs to the third of history in
  // which it was entered, however long it then runs.
  const all = simulateBlock({
    symbol,
    bars,
    from: warmup,
    to: bars.length,
    plan,
    decimals,
    trading,
    exec,
    costModel,
    htfTrendAt,
    dayBiasAt,
    entryFromMs: window ? window.fromMs : null,
    entryToMs: window ? window.toMs : null,
  });

  for (let k = 0; k < BLOCKS; k++) {
    const from = foldFrom + k * blockSize;
    const to = k === BLOCKS - 1 ? foldTo : from + blockSize;
    const trades = all.filter((t) => t.entryIndex >= from && t.entryIndex < to);
    const net = trades.map((t) => t.r);
    const gross = trades.map((t) => t.grossR);
    blocks.push({
      fold: k + 1,
      ...summarise(net),
      gross: summarise(gross),
      expired: trades.filter((t) => t.outcome === "expired").length,
    });
  }

  const net = all.map((t) => t.r);
  const gross = all.map((t) => t.grossR);
  const oos = summarise(net);
  const grossStats = summarise(gross);
  const t = tStat(net);
  const positiveFolds = blocks.filter((b) => (b.expectancy || 0) > 0).length;
  const avgCost = all.length
    ? Number((all.reduce((a, t) => a + (Number(t.totalCostR) || 0), 0) / all.length).toFixed(4))
    : null;

  const reasons = gateReasons(oos, t, positiveFolds);

  const tradable = reasons.length === 0;
  const verdict = tradable
    ? `edge: ${oos.winrate}% win, ${oos.expectancy}R net over ${oos.n} ${plan.timeframe} trades (t=${t}), ${positiveFolds}/${BLOCKS} blocks positive`
    : `no edge — ${reasons.join("; ")} (${plan.timeframe}, net of modelled costs)`;

  const evidence = {
    rulesVersion: LAB_RULES_VERSION,
    timeframe: plan.timeframe,
    rules,
    gate: gateBar(),
    checks: { ...RESEARCH_CHECKS },
    cost,
    entry: { ...entry.info, actualKnown: true },
    daily: dailyInfo,
  };

  // Youssef's three extra checks, for live-rule rounds on the app markets.
  // Preregistered in lab.json before each one runs; research only, never read
  // by the gates that decide tradable().
  let tests = null;
  if (opts.liveRule === true && marketscope.isAppMarket(symbol)) {
    try {
      const ruleId = (liveRuleFor(symbol).daily && liveRuleFor(symbol).daily.id) || LIVE_RULE.id;
      const coinSeed = newTestSeed();
      const coinReg = preregisterTest({
        symbol,
        test: "coin-flip",
        timeframe: plan.timeframe,
        ruleId,
        seed: coinSeed,
        params: {
          runs: RESEARCH_CHECKS.coinFlipRuns,
          randomEntries: "direction at the same entry times, same stop distance, same target multiple, same costs",
        },
      });
      const coinFlip = coinFlipCheck({
        symbol,
        bars,
        trades: all,
        plan,
        costModel,
        realOos: oos,
        realTStat: t,
        seed: coinSeed,
        registrationId: coinReg.id,
      });

      const sensSeed = newTestSeed();
      const sensReg = preregisterTest({
        symbol,
        test: "sensitivity",
        timeframe: plan.timeframe,
        ruleId,
        seed: sensSeed,
        params: {
          runs: RESEARCH_CHECKS.sensitivityRuns,
          stepPct: RESEARCH_CHECKS.sensitivityStepPct,
          targetGateR: MIN_EXPECTANCY,
        },
      });
      const sensitivity = sensitivityCheck({
        symbol,
        bars,
        trades: all,
        plan,
        exec,
        costModel,
        seed: sensSeed,
        registrationId: sensReg.id,
      });

      const riskPct = Number(settings.getExecConfig().riskPct ?? 0.5) || 0.5;
      const ksReg = preregisterTest({
        symbol,
        test: "kill-switch",
        timeframe: plan.timeframe,
        ruleId,
        seed: newTestSeed(),
        params: { multiple: RESEARCH_CHECKS.drawdownMultiple, riskPct },
      });
      const dd = worstDrawdownR(all);
      const killSwitch = {
        registrationId: ksReg.id,
        registeredAt: ksReg.at,
        at: new Date().toISOString(),
        worstDrawdownR: dd,
        riskPct,
        thresholdMultiple: RESEARCH_CHECKS.drawdownMultiple,
        worstDrawdownPct: Number((dd * riskPct).toFixed(3)),
        thresholdPct: Number((dd * riskPct * RESEARCH_CHECKS.drawdownMultiple).toFixed(3)),
      };
      tests = { version: RESEARCH_CHECKS.version, coinFlip, sensitivity, killSwitch };
    } catch (err) {
      tests = { version: RESEARCH_CHECKS.version, error: err.message };
    }
  }

  return {
    symbol,
    timeframe: plan.timeframe,
    // The clock a trade was allowed. 24 is the live rule; anything else is a
    // research variant and must not be written to the live results bucket.
    holdHours: plan.holdHours,
    targetR: researchTarget,
    targetAtr,
    minConfluence: rules.minConfluence,
    // Allowed UTC entry hours, or null for the live rule (any hour).
    hours,
    // Minimum stop distance in spreads. 4 is the live refusal; anything higher
    // is a research filter and must not be written to the live results bucket.
    minStopSpreads,
    // Research-only rule variants, or null/false for the live rule.
    requireTrend,
    session,
    partialAtR,
    breakeven: !breakevenOff,
    sweepBars,
    require4hZone,
    limitEntry,
    limitDepth,
    wideStopAtr,
    // Entries counted, by date, or null for the whole history.
    window: window
      ? {
          from: window.fromMs == null ? null : new Date(window.fromMs).toISOString(),
          to: window.toMs == null ? null : new Date(window.toMs).toISOString(),
        }
      : null,
    variant: Object.keys(variant).length ? variant : null,
    at: new Date().toISOString(),
    // The window actually measured, which can be shorter than the range asked
    // for. "1y" on a provider that serves eight months is not a year.
    covered: candlesMod.coverageOf(bars),
    rules,
    evidence,
    oos,
    gross: grossStats,
    tStat: t,
    positiveFolds,
    blocks,
    // Which UTC hours the trades were entered in, with the same net/gross and
    // cost split as the whole sample. Research only; nothing reads it live.
    hourly: hourlyBreakdown(all),
    // Per-trade records, only on request. A null test needs the individual R
    // values to draw subsets from, and the summary cannot reconstruct them.
    // Opt-in so the stored live verdict stays the small object it is.
    ...(opts.includeTrades
      ? {
          trades: all.map((t) => ({
            entryIndex: t.entryIndex,
            at: t.at,
            signalAt: t.signalAt,
            side: t.side,
            outcome: t.outcome,
            r: t.r,
            grossR: t.grossR,
            risk: t.risk,
            spreadR: t.spreadR,
            totalCostR: t.totalCostR,
          })),
        }
      : {}),
    expired: all.filter((t) => t.outcome === "expired").length,
    tradable,
    bar: {
      trades: MIN_TEST_TRADES,
      expectancy: MIN_EXPECTANCY,
      tStat: MIN_TSTAT,
      positiveFolds: MIN_POSITIVE_FOLDS,
    },
    cost: {
      spreadUnits: costModel.spread,
      slippageUnits: costModel.slippage,
      commissionPerLot: costModel.commissionPerLot,
      spreadMultiple: cheaper.spreadMultiple,
      broker: cheaper.broker,
      avgSpreadCommissionR: avgCost,
      known: cost.spreadKnown,
    },
    verdict,
    tests,
  };
}

/* ------------------------ research: NASDAQ ORB ------------------------ */

async function orbBars(candleSymbol) {
  const chosen = candlesMod.sourceFor(candleSymbol, ORB_TIMEFRAME);
  const ranges = chosen.source === "yahoo" ? ORB_YAHOO_RANGES : ORB_RANGES;
  let lastError = null;
  for (const range of ranges) {
    let bars = [];
    try {
      bars = await candlesMod.getCandles(candleSymbol, ORB_TIMEFRAME, range);
    } catch (err) {
      lastError = err;
    }
    if (Array.isArray(bars) && bars.length >= MIN_HISTORY) {
      return {
        bars,
        range,
        info: candlesMod.seriesInfo(candleSymbol, ORB_TIMEFRAME, range),
      };
    }
    if (!lastError) lastError = new Error(`only ${bars.length} 5m bars for ${range}`);
  }
  return { bars: [], range: ranges[0], info: null, error: lastError };
}

async function evaluateOrb(symbol, candleSymbol) {
  if (symbol !== ORB_SYMBOL) throw new Error(`ORB is NASDAQ-only, not ${symbol}`);
  const series = await orbBars(candleSymbol);
  const bars = series.bars;
  if (bars.length < MIN_HISTORY) {
    const why = series.error ? `: ${series.error.message}` : "";
    throw new Error(`not enough 5m history (${bars.length} bars)${why}`);
  }
  if (!series.info || series.info.actualKnown !== true) {
    throw new Error(`entry series source unknown for ${candleSymbol} 5m ${series.range}`);
  }
  if (series.info.fallback || series.info.depthFallback) {
    const why = series.info.reason ? `: ${series.info.reason}` : "";
    throw new Error(`5m series came from a fallback feed (${series.info.provider})${why}`);
  }

  const cost = currentCost(symbol);
  const costModel = {
    spread: cost.spread,
    slippage: cost.slippage,
    commissionPerLot: cost.commissionPerLot,
    valuePerUnit: cost.valuePerUnit,
  };
  const sim = orbTradesFromBars(bars, costModel);
  const all = sim.trades;
  const blocks = orbBlocks(all);
  const net = all.map((t) => t.r);
  const gross = all.map((t) => t.grossR);
  const oos = summarise(net);
  const grossStats = summarise(gross);
  const t = tStat(net);
  const positiveFolds = blocks.filter((b) => (b.expectancy || 0) > 0).length;
  const avgCost = all.length
    ? Number(
        (all.reduce((a, tr) => a + (Number(tr.totalCostR) || 0), 0) / all.length).toFixed(4)
      )
    : null;
  const reasons = gateReasons(oos, t, positiveFolds);
  const tradable = reasons.length === 0;
  const ruleLabel = "5m ORB, 15m range, 1R, flat by close";
  const verdict = tradable
    ? `gate passed: ${oos.winrate}% win, ${oos.expectancy}R net over ${oos.n} trades (t=${t}), ${positiveFolds}/${BLOCKS} blocks positive — research only, not live`
    : `no edge — ${reasons.join("; ")} (${ruleLabel}, net of modelled costs)`;

  return {
    symbol,
    family: ORB_FAMILY,
    label: "NASDAQ opening-range breakout",
    timeframe: ORB_TIMEFRAME,
    researchOnly: true,
    live: false,
    at: new Date().toISOString(),
    range: series.range,
    // What the provider actually served for that range request.
    covered: candlesMod.coverageOf(bars),
    rule: { ...ORB_RULE },
    evidence: {
      kind: "research",
      family: ORB_FAMILY,
      familyVersion: ORB_RULES_VERSION,
      timeframe: ORB_TIMEFRAME,
      rule: { ...ORB_RULE },
      gate: gateBar(),
      cost,
      entry: { ...series.info, actualKnown: true },
    },
    oos,
    gross: grossStats,
    tStat: t,
    positiveFolds,
    blocks,
    sessions: sim.groups.length,
    tradedSessions: all.length,
    incompleteSessions: sim.incomplete,
    noBreakoutSessions: sim.noBreakout,
    unresolvedTrades: sim.unresolved,
    flat: all.filter((tr) => tr.outcome === "close").length,
    tradable,
    bar: gateBar(),
    cost: {
      spreadUnits: costModel.spread,
      slippageUnits: costModel.slippage,
      commissionPerLot: costModel.commissionPerLot,
      avgCostR: avgCost,
      known: cost.spreadKnown,
    },
    verdict,
  };
}

/* ------------------------ what is missing ----------------------- */

/** Does this market need measuring under the inputs this process holds? */
function isStale(lab, inst, tf, now = Date.now()) {
  const r = lab.results[inst.symbol];
  if (!r || r.timeframe !== tf) return true;
  const at = new Date(r.at).getTime();
  return !Number.isFinite(at) || now - at > RESULT_TTL_MS;
}

/** The cost inputs that change a verdict's numbers, as one compact string. */
function costFingerprint(symbol) {
  const cost = currentCost(symbol);
  return [cost.spread, cost.slippage, cost.commissionPerLot, cost.valuePerUnit].join(",");
}

/**
 * Every input a verdict depends on, as one string: the rule set, the live
 * filters, the gate bar, the cost model and each market's feed. When any of it
 * changes — a rules bump, a filter toggled in settings, a cost or provider
 * change, a different range — anything this process already re-measured
 * measured the old inputs and has to queue again.
 *
 * `input` exists so the signature can be checked without writing settings;
 * omitted fields come from the running configuration.
 */
function seriesSignature(instruments, input = {}) {
  const plan = timeframes.plan(timeframes.entry());
  const rules = input.rules || liveRuleState();
  const gate = input.gate || gateBar();
  const costs = input.costs || null;
  return [
    LAB_RULES_VERSION,
    plan.timeframe,
    plan.labRange,
    plan.fallbackRange,
    rules.mtfFilter ? "mtf" : "nomtf",
    rules.minConfluence,
    gate.trades,
    gate.expectancy,
    gate.tStat,
    gate.positiveFolds,
    gate.blocks,
    ...instruments.map(
      (i) =>
        `${i.symbol}:${i.provider}:${i.providerSymbol}:${
          costs && costs[i.symbol] != null ? costs[i.symbol] : costFingerprint(i.symbol)
        }`
    ),
  ].join("|");
}

/**
 * Why a market has no verdict this build will use, naming the input that moved
 * rather than saying "not measured". `kept` is the verdict readLab() accepted,
 * `stored` is whatever the file holds for that market, and `expected` is what
 * the next run would record now.
 */
function whyUnmeasured({ stored, kept, expected, rulesVersion, timeframe, now = Date.now() }) {
  if (kept) {
    const age = now - new Date(kept.at).getTime();
    return Number.isFinite(age) && age > RESULT_TTL_MS
      ? `verdict is ${Math.round(age / 3600000)}h old`
      : null;
  }
  if (rulesVersion && rulesVersion !== LAB_RULES_VERSION) {
    return `rules changed (${rulesVersion} → ${LAB_RULES_VERSION})`;
  }
  if (!stored) return "never measured";
  if (stored.timeframe !== timeframe) {
    return `measured on ${stored.timeframe || "an unknown timeframe"}, not ${timeframe}`;
  }
  // A stored verdict keeps its evidence under `.evidence`; the expected record
  // from evidenceFor() is itself that evidence. Accept either shape.
  const ev = stored.evidence || stored;
  if (!expected) return "evidence changed";

  const was = ev.entry || {};
  const want = expected.entry || {};
  if (was.range !== want.range || was.configuredProvider !== want.configuredProvider) {
    return `entry series changed (${was.range}/${was.configuredProvider} → ${want.range}/${want.configuredProvider})`;
  }
  if (was.provider !== want.provider || was.fallback !== want.fallback) {
    return `entry feed changed (${was.provider} → ${want.provider}${want.fallback ? " fallback" : ""})`;
  }
  if (!sameFlat(ev.cost, expected.cost, COST_KEYS)) return "cost model changed";
  if (!sameFlat(ev.rules, expected.rules, ["mtfFilter", "minConfluence"])) {
    return "live filters changed";
  }
  if (!sameFlat(ev.gate, expected.gate, Object.keys(expected.gate))) {
    return "gate thresholds changed";
  }
  if (!sameFlat(ev.checks, expected.checks, Object.keys(expected.checks))) {
    return "research checks changed";
  }
  if (!sameSeries(ev.daily, expected.daily, "daily")) return "daily series changed";
  return "evidence changed";
}

/**
 * Every market with nothing usable behind it, and why. The lab fails closed, so
 * an unmeasured market sends no signals; this answers "is that a holiday, a
 * feed, or just the queue?" — `reason` names the input that retired the last
 * verdict, `open` says whether the market is trading now, and `error` is the
 * last failure this process hit while measuring it.
 */
function pendingReport(instruments = market.instrumentList()) {
  const raw = readLabRaw();
  const lab = readLab();
  const tf = timeframes.entry();
  const plan = timeframes.plan(tf);
  const now = Date.now();
  const rows = [];

  for (const inst of instruments) {
    try {
      const kept = lab.results[inst.symbol];
      const stored = raw && raw.results ? raw.results[inst.symbol] || null : null;
      const range = stored && stored.evidence && stored.evidence.entry ? stored.evidence.entry.range : null;
      const expected =
        range === plan.labRange || range === plan.fallbackRange
          ? evidenceFor(inst.symbol, plan, range)
          : evidenceFor(inst.symbol, plan);
      const reason = whyUnmeasured({
        stored,
        kept,
        expected,
        rulesVersion: raw ? raw.rulesVersion : null,
        timeframe: tf,
        now,
      });
      if (!reason) continue;
      // The calendar knows the session; only the broker knows its own breaks
      // and holidays. A market it says is closed is closed, whatever the
      // calendar believes.
      const openness = market.openState(inst.symbol, sessions.instrumentMarketOpen(inst.symbol));
      rows.push({
        symbol: inst.symbol,
        reason,
        open: openness.open,
        closedBy: openness.closedBy,
        storedAt: stored ? stored.at || null : null,
        error: state.errors[inst.symbol] || null,
      });
    } catch (err) {
      // A display report must not take the endpoint down with it, and a market
      // that could not be checked is unmeasured rather than silently omitted.
      rows.push({
        symbol: inst.symbol,
        reason: `could not check: ${err.message}`,
        open: null,
        closedBy: null,
        storedAt: null,
        error: state.errors[inst.symbol] || null,
      });
    }
  }

  return rows;
}

/* --------------------------- scheduling ------------------------- */

async function runFor(symbol, candleSymbol, timeframe = timeframes.entry()) {
  state.running = true;
  state.lastSymbol = symbol;
  try {
    const rule = liveRuleFor(symbol);
    const opts = { liveRule: true };
    if (Number(rule.minStopSpreads) > 0) opts.minStopSpreads = Number(rule.minStopSpreads);
    if (Array.isArray(rule.hours) && rule.hours.length) opts.hours = [...rule.hours];
    if (Number(rule.targetAtr) > 0) opts.targetAtr = Number(rule.targetAtr);
    const result = await evaluateMarket(symbol, candleSymbol, timeframe, opts);
    // Store the exact per-market live rule in the verdict evidence so it can
    // only be reused while the same market rule is active.
    const liveRules = liveRuleState(symbol);
    result.rules = liveRules;
    if (result.evidence) result.evidence.rules = liveRules;
    // Preserve raw results, including read-only FX history, so one market's
    // run cannot delete rows this build no longer measures.
    const lab = labForWrite(readLabRaw());
    lab.results[symbol] = result;
    lab.updatedAt = new Date().toISOString();
    writeLab(lab);
    state.error = null;
    delete state.errors[symbol];
    return result;
  } catch (err) {
    state.error = `${symbol}: ${err.message}`;
    state.errors[symbol] = err.message;
    return null;
  } finally {
    state.running = false;
    state.lastRunAt = Date.now();
  }
}

async function runOrbFor(candleSymbol) {
  state.running = true;
  state.lastSymbol = ORB_SYMBOL;
  try {
    const result = await evaluateOrb(
      ORB_SYMBOL,
      candleSymbol || candleTicker(ORB_SYMBOL)
    );
    // A research run must not delete live verdicts just because this process
    // has not fetched their series yet. Preserve the raw live bucket and let
    // readLab() decide what is usable at read time. An older rules version is
    // different: app verdicts belong to a rule this build no longer runs, but
    // read-only FX history is kept.
    const lab = labForWrite(readLabRaw());
    lab.research[researchKey(ORB_SYMBOL)] = result;
    lab.updatedAt = new Date().toISOString();
    writeLab(lab);
    state.researchError = null;
    return result;
  } catch (err) {
    state.researchError = `${ORB_FAMILY}: ${err.message}`;
    return null;
  } finally {
    state.running = false;
    state.lastRunAt = Date.now();
  }
}

/** Called every watch cycle. One stale market per 45 minutes, or a burst after a rule change. */
async function maybeRun(instruments) {
  if (state.running) return;

  const signature = seriesSignature(instruments);
  if (signature !== state.signature) {
    // A fresh process, a rule change or a provider switch: markets this process
    // already re-measured did so on different inputs, so they queue again.
    state.signature = signature;
    state.tried.clear();
  }

  const tf = timeframes.entry();
  const lab = readLab();
  const now = Date.now();
  const stale = instruments.filter((inst) => isStale(lab, inst, tf, now));

  // Every market with nothing this build can stand behind is measured back to
  // back, once each, instead of one per 45 minutes. A redeploy that retires
  // several verdicts therefore refills in a few minutes, not a few hours. A
  // market that fails is recorded in state.errors and not retried until the
  // inputs change again, so a broken feed cannot spin the lab.
  const fresh = stale.filter((inst) => !state.tried.has(inst.symbol));
  state.burst = fresh.length > 0;
  if (fresh.length) {
    const target = fresh[0];
    state.tried.add(target.symbol);
    await runFor(target.symbol, target.candleSymbol, tf);
    // A flag left true until the next cycle would claim work is still queued
    // after the backlog has just been cleared.
    state.burst = fresh.length > 1;
  } else if (stale.length && now - state.lastRunAt >= RUN_GAP_MS) {
    await runFor(stale[0].symbol, stale[0].candleSymbol, tf);
  }

  const after = Date.now();
  const orb = readLab().research[researchKey(ORB_SYMBOL)];
  const orbAge = orb ? after - new Date(orb.at).getTime() : Infinity;
  const orbStale = !orb || !Number.isFinite(orbAge) || orbAge > ORB_TTL_MS;
  if (orbStale) {
    const nasdaq = instruments.find((inst) => inst.symbol === ORB_SYMBOL);
    if (nasdaq) await runOrbFor(nasdaq.candleSymbol);
  }
}

/**
 * Existing promotions are kept as brain families. The lab itself no longer
 * nominates grid configs: it measures one fixed rule now, so there is nothing
 * to promote from it. Standing promotions still have to clear the brain's own
 * proof bar.
 */
function families() {
  return promotions.standings([]).map((entry) => ({
    ...strategies.labFamily(entry.cfg),
    promotedAt: entry.firstPromotedAt || null,
  }));
}

function standingPromotions() {
  return promotions.standingSummary(new Set());
}

/** No verdict means no signals. Fail closed. */
function tradable(symbol) {
  const r = readLab().results[symbol];
  return Boolean(r && r.tradable === true);
}

/**
 * Is this market paused by its own edge test?
 *
 * One rule, read from the fresh verdict, never from a list: a market is paused
 * when the lab says "no edge" and its net expectancy is negative on a full
 * sample (at least 100 trades, the same rule the lab gate uses). The same
 * verdict reopens it by itself: `tradable` is true only when a fresh test
 * clears the unchanged gate — more than 0.08R per trade net, t-stat 2 or more,
 * and at least 2 of 3 blocks positive (and the 100-trade sample). No stored
 * value and no hand-written list can hold a market open or shut. A market that
 * runs a daily rule is not paused by the old zone test at all.
 *
 * A verdict that is not usable (old rules, cost model or feed changed) is not a
 * verdict, so it does not pause; the existing fail-closed gates hold it.
 */
function edgePauseOf(r, symbol) {
  const quiet = {
    paused: false,
    expectancy: null,
    n: null,
    winrate: null,
    tStat: null,
    positiveFolds: null,
    verdict: null,
    at: null,
    reason: null,
  };
  if (!r) return quiet;
  const oos = r.oos || {};
  const expectancy = oos.expectancy == null ? null : Number(oos.expectancy);
  const n = oos.n == null ? null : Number(oos.n);
  const noEdge =
    r.tradable !== true && /^no edge\b/i.test(String(r.verdict || ""));
  const negative = Number.isFinite(expectancy) && expectancy < 0;
  const base = {
    ...quiet,
    expectancy: Number.isFinite(expectancy) ? expectancy : null,
    n: Number.isFinite(n) ? n : null,
    winrate: oos.winrate == null ? null : oos.winrate,
    tStat: r.tStat == null ? null : r.tStat,
    positiveFolds: r.positiveFolds == null ? null : r.positiveFolds,
    verdict: r.verdict || null,
    at: r.at || null,
  };
  const sym = String(symbol || (r && r.symbol) || "").toUpperCase();
  if (sym && liveRuleFor(sym).daily) return base;
  if (!Number.isFinite(n) || n < MIN_TEST_TRADES) return base;
  if (!noEdge || !negative) return base;
  const reason =
    `paused by the edge test: ${expectancy}R per trade net over ${Number.isFinite(n) ? n : "?"} trades` +
    (r.tStat != null ? `, t=${r.tStat}` : "") +
    ` — reopens by itself when a fresh test clears the gate (above ${MIN_EXPECTANCY}R, ` +
    `t-stat ${MIN_TSTAT} or more, ${MIN_POSITIVE_FOLDS} of ${BLOCKS} blocks positive)`;
  return { ...base, paused: true, reason };
}

/** The pause reading for one market from the verdict the app can stand behind now. */
function edgePause(symbol) {
  return edgePauseOf(readLab().results[symbol], symbol);
}

/**
 * The goal test per market feeds one demo-account guard. The tightest threshold
 * among the live markets is used, so every rule's 1.5x worst tested drawdown is
 * respected before the account opens another trade.
 */
function drawdownThreshold() {
  const lab = readLab();
  const markets = [];
  for (const symbol of ["XAUUSD", "NASDAQ", "BTCUSD"]) {
    const ks = lab.results[symbol] && lab.results[symbol].tests && lab.results[symbol].tests.killSwitch;
    if (!ks || !Number.isFinite(Number(ks.thresholdPct)) || !(Number(ks.thresholdPct) > 0)) continue;
    markets.push({
      symbol,
      worstDrawdownR: Number(ks.worstDrawdownR),
      riskPct: Number(ks.riskPct),
      thresholdMultiple: Number(ks.thresholdMultiple) || RESEARCH_CHECKS.drawdownMultiple,
      worstDrawdownPct: Number(ks.worstDrawdownPct),
      thresholdPct: Number(ks.thresholdPct),
      at: ks.at || null,
    });
  }
  if (!markets.length) return null;
  markets.sort((a, b) => a.thresholdPct - b.thresholdPct);
  const tight = markets[0];
  return {
    thresholdPct: tight.thresholdPct,
    controllingSymbol: tight.symbol,
    worstDrawdownR: tight.worstDrawdownR,
    riskPct: tight.riskPct,
    thresholdMultiple: tight.thresholdMultiple,
    markets,
  };
}

const dailyResultCache = new Map();

/**
 * The corrected daily-rule verdict for a live daily market. It is measured on
 * that rule's own daily series and engine, stored with its three checks, and
 * cached until the live settings or daily data identity changes. The raw
 * 15-minute `results` bucket stays untouched so no live risk or trading path
 * moves with this lab-only fix.
 */
function dailyResultFor(symbol) {
  const live = liveRuleFor(symbol);
  if (!live || !live.daily) return null;
  const info = dailyRuleLab.infoFor(symbol);
  const key = `${symbol}|${info.signature}`;
  if (dailyResultCache.has(key)) return dailyResultCache.get(key);
  const raw = readLabRaw();
  const stored = raw && raw.dailyResults && raw.dailyResults[symbol];
  if (
    stored &&
    stored.signature === info.signature &&
    stored.tests &&
    !stored.tests.error &&
    stored.timeframe === "1d"
  ) {
    dailyResultCache.set(key, stored);
    return stored;
  }
  const riskPct = Number(settings.getExecConfig().riskPct ?? 0.5) || 0.5;
  const result = dailyRuleLab.evaluate(symbol, {
    riskPct,
    preregister: (args) =>
      preregisterTest({
        ...args,
        timeframe: "1d",
        rules: {
          rule: args.ruleId,
          timeframe: "1d",
          daily: true,
          settings: { ...args.settings },
        },
      }),
  });
  result.signature = info.signature;
  const doc = labForWrite(readLabRaw());
  if (!doc.dailyResults || typeof doc.dailyResults !== "object") doc.dailyResults = {};
  doc.dailyResults[symbol] = result;
  doc.updatedAt = new Date().toISOString();
  writeLab(doc);
  dailyResultCache.set(key, result);
  return result;
}

/** Old rows measured on the 15m zone plan under a daily rule id. */
function legacyDailyRows(raw) {
  const rows = [];
  for (const [symbol, row] of Object.entries((raw && raw.results) || {})) {
    const live = liveRuleFor(symbol);
    if (!live || !live.daily || !row) continue;
    const tf = row.timeframe || (row.evidence && row.evidence.timeframe) || null;
    if (tf === "1d") continue;
    rows.push({
      symbol,
      timeframe: tf,
      ruleId:
        row.ruleId ||
        (row.rules && row.rules.daily && row.rules.daily.id) ||
        row.rules && row.rules.rule ||
        null,
      expectedRuleId: live.daily.id,
      trades: row.oos && row.oos.n != null ? row.oos.n : null,
      at: row.at || null,
      invalidReason: "old 15m zone-plan backtest under a daily rule — removed from the current lab verdict",
    });
  }
  return rows;
}

function annotateRegistration(registration) {
  if (!registration || typeof registration !== "object") return registration;
  const live = liveRuleFor(registration.symbol);
  if (live && live.daily && registration.timeframe !== "1d") {
    return {
      ...registration,
      legacyInvalid: true,
      invalidReason: "15m backtest under a daily rule id — replaced by the daily measurement",
    };
  }
  return registration;
}

function summary() {
  const lab = readLab();
  const results = {};
  const paused = [];
  for (const [symbol, r] of Object.entries(lab.results)) {
    // Removed FX markets are no longer shown in any app view.
    if (!marketscope.isAppMarket(symbol)) continue;
    // A live daily-rule market uses its own daily measurement below. Never
    // expose the old 15m row (for example a 2-trade test) as its verdict or
    // let that old row pause it.
    const liveRule = liveRuleFor(symbol);
    if (liveRule && liveRule.daily) continue;
    const pause = edgePauseOf(r, symbol);
    results[symbol] = {
      ...r,
      edgePaused: pause.paused,
      edgePause: pause,
    };
    if (pause.paused) paused.push({ symbol, ...pause });
  }
  // The three live daily rules get their own daily measurements and checks.
  for (const symbol of ["XAUUSD", "BTCUSD", "NASDAQ"]) {
    const live = liveRuleFor(symbol);
    if (!live || !live.daily) continue;
    try {
      const corrected = dailyResultFor(symbol);
      if (!corrected) continue;
      const pause = edgePauseOf(corrected, symbol);
      results[symbol] = { ...corrected, edgePaused: pause.paused, edgePause: pause };
    } catch (err) {
      state.errors[symbol] = `daily lab: ${err.message}`;
    }
  }
  const visiblePaused = paused.filter((p) => {
    const live = liveRuleFor(p.symbol);
    return !(live && live.daily) && Number.isFinite(Number(p.n)) && Number(p.n) >= MIN_TEST_TRADES;
  });
  const raw = readLabRaw() || {};
  return {
    updatedAt: lab.updatedAt,
    timeframe: timeframes.entry(),
    rules: liveRuleState(),
    running: state.running,
    lastRunAt: state.lastRunAt ? new Date(state.lastRunAt).toISOString() : null,
    lastSymbol: state.lastSymbol,
    error: state.error,
    researchError: state.researchError,
    bursting: state.burst,
    results,
    research: Object.fromEntries(
      Object.entries(lab.research || {}).filter(([key]) => marketscope.isAppMarket(String(key).split(":")[0]))
    ),
    // Demo-only shadow rules. Never read by live signals, sizing or orders;
    // shown here only so the lab keeps their fixed test record and progress.
    demoRules: demorules.list().map((rule) => ({
      ...rule,
      shadow: {
        startedAt: shadowGoldStrongMod.status().startedAt,
        summary: shadowGoldStrongMod.summary(),
      },
    })),
    // Markets paused by the edge test: "no edge" with negative net expectancy.
    // A fresh verdict that clears the gate removes the row on its own.
    paused: visiblePaused,
    // Tests declared before they ran, newest last, so the lab record keeps its
    // own pre-registration trail. Old 15m rows under daily rule ids stay as
    // history but are labelled invalid so they cannot be read as daily tests.
    testRegistrations: (raw.testRegistrations || []).slice(-60).map(annotateRegistration),
    legacyInvalidRows: legacyDailyRows(raw),
    drawdownThreshold: drawdownThreshold(),
    // Markets with no verdict this build will use, each with the reason. An
    // empty list means every market is measured; `open:false` says a closure,
    // not a broken feed, is in play.
    pending: pendingReport(),
    gate: Object.fromEntries(
      Object.entries(lab.results)
        .filter(([symbol]) => marketscope.isAppMarket(symbol))
        .map(([symbol, r]) => [symbol, r.tradable === true])
    ),
  };
}

module.exports = {
  maybeRun,
  runFor,
  readLabRaw,
  families,
  standingPromotions,
  tradable,
  edgePause,
  edgePauseOf,
  drawdownThreshold,
  dailyResultFor,
  legacyDailyRows,
  worstDrawdownR,
  coinFlipCheck,
  sensitivityCheck,
  summary,
  evaluateMarket,
  runOrbFor,
  sameEvidence,
  sameResearchEvidence,
  gateReasons,
  orbSessionGroups,
  orbTradesFromBars,
  researchKey,
  gateBar,
  isStale,
  seriesSignature,
  whyUnmeasured,
  pendingReport,
  researchHours,
  researchCostModel,
  RAW_SPREAD_ACCOUNT,
  atrAt,
  entryWindow,
  hourlyBreakdown,
  LAB_RULES_VERSION,
  RESULT_TTL_MS,
  ORB_SYMBOL,
  ORB_FAMILY,
  ORB_TIMEFRAME,
  ORB_RULES_VERSION,
  ORB_RULE,
  ORB_RANGES,
  MIN_EXPECTANCY,
  MIN_TEST_TRADES,
  MIN_TSTAT,
  MIN_POSITIVE_FOLDS,
};
