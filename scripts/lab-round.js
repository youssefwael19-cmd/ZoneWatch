#!/usr/bin/env node
/**
 * Lab round: run one pre-registered batch of tests together, on cached old data.
 *
 * One round can hold several test ideas, each with both versions (v1 and v2)
 * of the idea, and both broker profiles (Exness Standard and JustMarkets
 * Standard only — never VCG Markets). Every rule Youssef set stays fixed:
 *
 *   - the batch is registered in a JSON file and its hash is written to an
 *     immutable registration record BEFORE any test runs;
 *   - gate: 100+ trades, net above +0.08R per trade, t-stat 2.0 or more,
 *     2 of 3 chronological blocks positive, on BOTH cost profiles;
 *   - the sealed hold-out 2026-12-10..2027-01-09 is cut at the candle layer
 *     before any bar reaches a test (CANDLE_HOLDOUT_CUT);
 *   - at most 2 versions (v1, v2) per idea, no other variant name;
 *   - nothing is written to lab.json, settings or the live rules.
 *
 * Speed comes from three things:
 *   1. a shared persistent candle cache (.candle-cache) — a repeat run reads
 *      old series from disk instead of asking Deriv/Yahoo again;
 *   2. one fetch per market per timeframe for the whole round, not one per
 *      test/version/profile;
 *   3. bounded parallelism (`--parallel`, default 2) for independent market
 *      jobs, while Deriv history pulls are serialized so they do not trip the
 *      rate limit. One market's bars are held in memory at a time, which keeps
 *      the footprint low enough for the 128 MB host.
 *
 *   node scripts/lab-round.js --register scripts/rounds/round18-timing.json \
 *     --out /tmp/round18.json [--history 3y] [--parallel 2] [--includeTrades]
 *
 * Registration file shape:
 * {
 *   "round": "Round 18 ...",
 *   "ideas": [
 *     { "id": "retest-sweep", "family": "retest-sweep", "versions": ["v1", "v2"],
 *       "symbols": ["XAUUSD", "EURUSD"], "timeframe": "15m" },
 *     { "id": "session-orb", "family": "session-orb", "versions": ["v1", "v2"],
 *       "timeframe": "15m" },
 *     { "id": "live-rule", "family": "live-rule",
 *       "versions": { "v1": { "session": "london-ny" }, "v2": { "session": "london-ny", "minConfluence": 3 } },
 *       "symbols": ["XAUUSD"], "timeframe": "15m" }
 *   ]
 * }
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zw-lab-round-"));
process.env.STATE_DIR = dir;
process.env.CANDLE_PROVIDER = "auto";
process.env.CANDLE_HOLDOUT_CUT = process.env.CANDLE_HOLDOUT_CUT || "2026-12-10T00:00:00Z";
process.env.CANDLE_DISK_CACHE = "1";
process.env.CANDLE_CACHE_DIR = process.env.CANDLE_CACHE_DIR || path.join(__dirname, "..", ".candle-cache");
require("../server/stateDir").prepare({ dir, root: dir });

const candles = require("../server/candles");
const candlecache = require("../server/candlecache");
const market = require("../server/market");
const lab = require("../server/lab");
const retest = require("./retest-sweep-lab");
const orb = require("./session-orb-lab");
const asalya = require("./asalya-lab");
const asalyaRetest = require("./asalya-retest-lab");
const asalyaRetestTargets = require("./asalya-retest-targets-lab");
const asalyaRetestGold = require("./asalya-retest-gold-lab");
const sweepRetest = require("./sweep-retest-lab");
const pullbackTrend = require("./pullback-trend-lab");
const sessionBreakout = require("./session-breakout-lab");
const sessionBreakout1r = require("./session-breakout-1r-lab");
const meanReversion = require("./mean-reversion-lab");
const dailyMomentum = require("./daily-momentum-lab");
const dailyTrendPullback = require("./daily-trend-pullback-lab");
const dailyPullbackConfirm = require("./daily-pullback-confirm-lab");
const dailyRsiReversion = require("./daily-rsi-reversion-lab");
const fourHourTrendPullback = require("./fourhour-trend-pullback-lab");
const dailyMaTrend = require("./daily-ma-trend-lab");
const dailyWeeklyTrend = require("./daily-weekly-trend-lab");
const dailyMaTrendVol = require("./daily-ma-trend-vol-lab");
const dailyMaTrendTrail = require("./daily-ma-trend-trail-lab");
const dailyMaTrendTrailBtc = require("./daily-ma-trend-trail-btc-lab");
const dailyTurtleChannel = require("./daily-turtle-channel-lab");
const dailyRangeExpansion = require("./daily-range-expansion-lab");
const dailyBreakout50 = require("./daily-breakout-50-lab");
const dailyBreakoutTrail = require("./daily-breakout-trail-lab");
const dailyTurtle70 = require("./daily-turtle-70-lab");
const dailyPullback3down = require("./daily-pullback-3down-lab");
const dailyGoldenCross = require("./daily-golden-cross-lab");
const dailyInsideBreakout = require("./daily-inside-breakout-lab");
const dailyTsMomentum = require("./daily-ts-momentum-lab");
const dailyTsMomentumLong = require("./daily-ts-momentum-long-lab");
const dailyMaTrendLong = require("./daily-ma-trend-long-lab");
const dailyBreakoutTrailLong = require("./daily-breakout-trail-long-lab");

const ALL_PROFILES = ["exness-standard", "justmarkets-standard"];
const PROFILES = ALL_PROFILES;
const MIN_TEST_TRADES = 100;
const MIN_EXPECTANCY = 0.08;
const MIN_TSTAT = 2;
const MIN_POSITIVE_FOLDS = 2;
const BLOCKS = 3;
const USD_PER_R = 2.5;
const MAX_VERSIONS = 2;
const FAMILIES = {
  "retest-sweep": { mod: retest, symbols: retest.SYMBOLS, defaultTimeframe: "15m" },
  "session-orb": { mod: orb, symbols: orb.SYMBOLS, defaultTimeframe: "15m" },
  asalya: { mod: asalya, symbols: [asalya.SYMBOL], defaultTimeframe: "15m" },
  "asalya-retest": { mod: asalyaRetest, symbols: asalyaRetest.SYMBOLS, defaultTimeframe: "15m" },
  "asalya-retest-targets": {
    mod: asalyaRetestTargets,
    symbols: asalyaRetestTargets.SYMBOLS,
    defaultTimeframe: "15m",
  },
  "asalya-retest-gold": {
    mod: asalyaRetestGold,
    symbols: asalyaRetestGold.SYMBOLS,
    defaultTimeframe: "15m",
  },
  "sweep-retest": { mod: sweepRetest, symbols: sweepRetest.SYMBOLS, defaultTimeframe: "15m" },
  "pullback-trend": { mod: pullbackTrend, symbols: pullbackTrend.SYMBOLS, defaultTimeframe: "15m" },
  "session-breakout": { mod: sessionBreakout, symbols: sessionBreakout.SYMBOLS, defaultTimeframe: "15m" },
  "session-breakout-1r": { mod: sessionBreakout1r, symbols: sessionBreakout1r.SYMBOLS, defaultTimeframe: "15m" },
  "mean-reversion": { mod: meanReversion, symbols: meanReversion.SYMBOLS, defaultTimeframe: "15m" },
  "daily-momentum-breakout": { mod: dailyMomentum, symbols: dailyMomentum.SYMBOLS, defaultTimeframe: "1d" },
  "daily-trend-pullback": { mod: dailyTrendPullback, symbols: dailyTrendPullback.SYMBOLS, defaultTimeframe: "1d" },
  "daily-pullback-confirm": { mod: dailyPullbackConfirm, symbols: dailyPullbackConfirm.SYMBOLS, defaultTimeframe: "1d" },
  "daily-rsi-reversion": { mod: dailyRsiReversion, symbols: dailyRsiReversion.SYMBOLS, defaultTimeframe: "1d" },
  "fourhour-trend-pullback": { mod: fourHourTrendPullback, symbols: fourHourTrendPullback.SYMBOLS, defaultTimeframe: "4h" },
  "daily-ma-trend": { mod: dailyMaTrend, symbols: dailyMaTrend.SYMBOLS, defaultTimeframe: "1d" },
  "daily-weekly-trend": { mod: dailyWeeklyTrend, symbols: dailyWeeklyTrend.SYMBOLS, defaultTimeframe: "1d" },
  "daily-ma-trend-vol": { mod: dailyMaTrendVol, symbols: dailyMaTrendVol.SYMBOLS, defaultTimeframe: "1d" },
  "daily-ma-trend-trail": { mod: dailyMaTrendTrail, symbols: dailyMaTrendTrail.SYMBOLS, defaultTimeframe: "1d" },
  "daily-ma-trend-trail-btc": { mod: dailyMaTrendTrailBtc, symbols: dailyMaTrendTrailBtc.SYMBOLS, defaultTimeframe: "1d" },
  "daily-turtle-channel": { mod: dailyTurtleChannel, symbols: dailyTurtleChannel.SYMBOLS, defaultTimeframe: "1d" },
  "daily-range-expansion": { mod: dailyRangeExpansion, symbols: dailyRangeExpansion.SYMBOLS, defaultTimeframe: "1d" },
  "daily-breakout-50": { mod: dailyBreakout50, symbols: dailyBreakout50.SYMBOLS, defaultTimeframe: "1d" },
  "daily-breakout-trail": { mod: dailyBreakoutTrail, symbols: dailyBreakoutTrail.SYMBOLS, defaultTimeframe: "1d" },
  "daily-turtle-70": { mod: dailyTurtle70, symbols: dailyTurtle70.SYMBOLS, defaultTimeframe: "1d" },
  "daily-pullback-3down": { mod: dailyPullback3down, symbols: dailyPullback3down.SYMBOLS, defaultTimeframe: "1d" },
  "daily-golden-cross": { mod: dailyGoldenCross, symbols: dailyGoldenCross.SYMBOLS, defaultTimeframe: "1d" },
  "daily-inside-breakout": { mod: dailyInsideBreakout, symbols: dailyInsideBreakout.SYMBOLS, defaultTimeframe: "1d" },
  "daily-ts-momentum": { mod: dailyTsMomentum, symbols: dailyTsMomentum.SYMBOLS, defaultTimeframe: "1d" },
  "daily-ts-momentum-long": { mod: dailyTsMomentumLong, symbols: dailyTsMomentumLong.SYMBOLS, defaultTimeframe: "1d" },
  "daily-ma-trend-long": { mod: dailyMaTrendLong, symbols: dailyMaTrendLong.SYMBOLS, defaultTimeframe: "1d" },
  "daily-breakout-trail-long": { mod: dailyBreakoutTrailLong, symbols: dailyBreakoutTrailLong.SYMBOLS, defaultTimeframe: "1d" },
  "live-rule": { mod: null, symbols: retest.SYMBOLS, defaultTimeframe: "15m" },
};

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("--")) continue;
    const key = arg.slice(2);
    const value = argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[++i] : "true";
    out[key] = value;
  }
  return out;
}

function log(...args) {
  console.log(new Date().toISOString(), ...args);
}

function hashOf(obj) {
  return crypto.createHash("sha256").update(JSON.stringify(obj)).digest("hex");
}

/* ------------------------- pre-registration ------------------------- */

/**
 * Broker cost profiles for a round. The default is both allowed standard
 * accounts. A round may ask for one of them (for example Exness Standard only),
 * but never VCG and never an unknown profile.
 */
function profilesFor(def) {
  if (!def || def.profiles == null) return [...ALL_PROFILES];
  if (!Array.isArray(def.profiles) || !def.profiles.length) {
    throw new Error("profiles must be a non-empty list");
  }
  const out = def.profiles.map((p) => String(p).trim().toLowerCase());
  if (new Set(out).size !== out.length) throw new Error("profiles list has duplicates");
  for (const p of out) {
    if (!ALL_PROFILES.includes(p)) {
      throw new Error(`profile "${p}" is not allowed; use ${ALL_PROFILES.join(" or ")}`);
    }
  }
  return out;
}

function validateDefinition(def) {
  if (!def || typeof def !== "object") throw new Error("registration file is not an object");
  if (!String(def.round || "").trim()) throw new Error("registration file needs a round name");
  if (!Array.isArray(def.ideas) || !def.ideas.length) throw new Error("registration file needs at least one idea");
  profilesFor(def);
  const gateTouched = JSON.stringify(def.gate || {});
  if (def.gate && gateTouched !== "{}") {
    throw new Error("the gate is fixed and cannot be set in a round file");
  }
  for (const idea of def.ideas) {
    if (!idea || !String(idea.id || "").trim()) throw new Error("every idea needs an id");
    if (!FAMILIES[idea.family]) throw new Error(`${idea.id}: unknown family ${idea.family}`);
    // Broker profiles are fixed in the runner. Refuse any VCG choice in the
    // structured fields (symbols, version options, cost); note text is ignored.
    const versionList = Array.isArray(idea.versions)
      ? idea.versions
      : Object.values(idea.versions || {});
    const fields = [
      ...(Array.isArray(idea.symbols) ? idea.symbols : []),
      idea.broker,
      idea.profile,
      ...versionList.flatMap((v) =>
        v && typeof v === "object"
          ? [v.broker, v.profile, v.cost && v.cost.broker]
          : []
      ),
    ];
    if (fields.some((v) => String(v == null ? "" : v).toLowerCase().includes("vcg"))) {
      throw new Error("VCG Markets is not allowed in a round");
    }
    const isLive = idea.family === "live-rule";
    const names = isLive
      ? Object.keys(idea.versions || {})
      : Array.isArray(idea.versions)
        ? idea.versions
        : [];
    if (!names.length) throw new Error(`${idea.id}: at least one version is needed`);
    if (names.length > MAX_VERSIONS) {
      throw new Error(`${idea.id}: ${names.length} versions; at most ${MAX_VERSIONS} (v1 and v2) per idea`);
    }
    for (const name of names) {
      if (name !== "v1" && name !== "v2") {
        throw new Error(`${idea.id}: version "${name}" is not allowed; only v1 and v2`);
      }
      if (!isLive && !FAMILIES[idea.family].mod.RULES[name]) {
        throw new Error(`${idea.id}: family ${idea.family} has no rule ${name}`);
      }
      if (isLive && (!idea.versions[name] || typeof idea.versions[name] !== "object")) {
        throw new Error(`${idea.id}: live-rule version ${name} needs an options object`);
      }
    }
    if (idea.symbols != null && !Array.isArray(idea.symbols)) {
      throw new Error(`${idea.id}: symbols must be a list`);
    }
    if (idea.dataFile != null) {
      if (typeof idea.dataFile !== "string" || !idea.dataFile.trim()) {
        throw new Error(`${idea.id}: dataFile must be a file path`);
      }
      const root = path.resolve(__dirname, "..");
      const resolved = path.resolve(root, idea.dataFile);
      if (resolved !== root && !resolved.startsWith(root + path.sep)) {
        throw new Error(`${idea.id}: dataFile must stay inside the project folder`);
      }
      if (!fs.existsSync(resolved)) {
        throw new Error(`${idea.id}: dataFile not found: ${idea.dataFile}`);
      }
    }
    if (idea.family === "asalya" && idea.symbols) {
      const wrong = idea.symbols.filter((s) => String(s).toUpperCase() !== asalya.SYMBOL);
      if (wrong.length) throw new Error(`${idea.id}: the Asalya rule set is XAUUSD-only (${wrong.join(", ")})`);
    }
    if (
      idea.family === "asalya-retest" ||
      idea.family === "asalya-retest-targets" ||
      idea.family === "asalya-retest-gold"
    ) {
      const allowed = new Set(FAMILIES[idea.family].symbols.map((s) => String(s).toUpperCase()));
      const wrong = (idea.symbols || []).filter((s) => !allowed.has(String(s).toUpperCase()));
      if (wrong.length) {
        throw new Error(`${idea.id}: ${idea.family} allows ${[...allowed].join(", ")} (${wrong.join(", ")})`);
      }
    }
  }
  return def;
}

/**
 * Write the registration record once, before any test runs. A later change to
 * the same round file is refused: that would be changing the test after seeing
 * data. Start a new round file for a changed test.
 */
function preregister(def, outPath) {
  const recordPath = outPath.replace(/\.json$/i, "") + ".preregistration.json";
  const hash = hashOf(def);
  const record = {
    type: "zonewatch-lab-preregistration",
    round: def.round,
    registeredAt: new Date().toISOString(),
    definitionHash: hash,
    gate: {
      trades: MIN_TEST_TRADES,
      expectancy: MIN_EXPECTANCY,
      tStat: MIN_TSTAT,
      positiveFolds: MIN_POSITIVE_FOLDS,
      blocks: BLOCKS,
    },
    brokerProfiles: profilesFor(def),
    holdoutStart: new Date(candlecache.HOLDOUT_START_MS).toISOString(),
    versions: "v1 and v2 only, at most 2 per idea",
    definition: def,
  };
  if (fs.existsSync(recordPath)) {
    let existing = null;
    try {
      existing = JSON.parse(fs.readFileSync(recordPath, "utf-8"));
    } catch {}
    if (!existing || existing.definitionHash !== hash) {
      throw new Error(
        `round definition changed after it was registered (${recordPath}). Start a new round file instead.`
      );
    }
    return existing;
  }
  fs.mkdirSync(path.dirname(path.resolve(recordPath)), { recursive: true });
  fs.writeFileSync(recordPath, JSON.stringify(record, null, 2));
  return record;
}

/* ------------------------------ maths ------------------------------ */

function mean(xs) {
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
}

function tStat(values) {
  const n = values.length;
  if (n < 2) return null;
  const m = mean(values);
  const variance = values.reduce((a, b) => a + (b - m) ** 2, 0) / (n - 1);
  const sd = Math.sqrt(variance);
  if (!sd) return null;
  return Number((m / (sd / Math.sqrt(n))).toFixed(2));
}

function summarise(values) {
  const n = values.length;
  if (!n) return { n: 0, winrate: null, totalR: 0, expectancy: null, usdTotal: 0, usdPerTrade: null };
  const wins = values.filter((r) => r > 0).length;
  const totalR = values.reduce((a, b) => a + b, 0);
  const exp = totalR / n;
  return {
    n,
    winrate: Number(((wins / n) * 100).toFixed(1)),
    totalR: Number(totalR.toFixed(2)),
    expectancy: Number(exp.toFixed(3)),
    usdTotal: Number((totalR * USD_PER_R).toFixed(2)),
    usdPerTrade: Number((exp * USD_PER_R).toFixed(2)),
  };
}

function gateReasons(row) {
  const reasons = [];
  if (row.n < MIN_TEST_TRADES) reasons.push(`${row.n} trades (needs ${MIN_TEST_TRADES})`);
  if (row.expectancy == null || row.expectancy <= MIN_EXPECTANCY) {
    reasons.push(`${row.expectancy}R per trade net (needs above ${MIN_EXPECTANCY}R)`);
  }
  if (row.tStat == null || row.tStat < MIN_TSTAT) {
    reasons.push(`t-stat ${row.tStat ?? "n/a"} (needs ${MIN_TSTAT})`);
  }
  if (row.positiveFolds < MIN_POSITIVE_FOLDS) {
    reasons.push(`${row.positiveFolds}/${BLOCKS} blocks positive (needs ${MIN_POSITIVE_FOLDS})`);
  }
  return reasons;
}

function rowsFromTrades({ symbol, timeframe, trades, stats, series, info, costModel, warmup, includeTrades }) {
  const foldFrom = warmup;
  const foldTo = series.length;
  const blockSize = Math.floor((foldTo - foldFrom) / BLOCKS);
  if (!(blockSize > 0)) throw new Error(`too few ${timeframe} bars (${series.length})`);
  const withBlocks = trades.map((t) => ({
    ...t,
    symbol,
    block: Math.max(0, Math.min(BLOCKS - 1, Math.floor((t.entryIndex - foldFrom) / blockSize))),
  }));
  const values = withBlocks.map((t) => t.r);
  const summary = summarise(values);
  const blockRows = [];
  for (let k = 0; k < BLOCKS; k++) {
    const slice = withBlocks.filter((t) => t.block === k).map((t) => t.r);
    blockRows.push({ fold: k + 1, ...summarise(slice) });
  }
  const positiveFolds = blockRows.filter((b) => (b.expectancy || 0) > 0).length;
  const row = {
    symbol,
    timeframe,
    ...summary,
    tStat: tStat(values),
    blocks: blockRows,
    positiveFolds,
    grossExpectancy: summarise(withBlocks.map((t) => t.grossR)).expectancy,
    avgCostR: withBlocks.length
      ? Number(
          (withBlocks.reduce((a, t) => a + (Number(t.totalCostR) || 0), 0) / withBlocks.length).toFixed(4)
        )
      : null,
    stats,
    covered: candles.coverageOf(series),
    provider: info && info.provider,
    providerSymbol: info && info.providerSymbol,
    range: info && info.range,
    costModel: {
      spread: costModel.spread,
      slippage: costModel.slippage,
      commissionPerLot: costModel.commissionPerLot,
      estimated: costModel.estimated,
      source: costModel.source,
    },
    blocksR: blockRows.map((_, k) => withBlocks.filter((t) => t.block === k).map((t) => t.r)),
    rValues: values,
    ...(includeTrades ? { trades: withBlocks } : {}),
  };
  row.reasons = gateReasons(row);
  row.pass = row.reasons.length === 0;
  return row;
}

function pooledOf(rows) {
  const all = [];
  const blocks = Array.from({ length: BLOCKS }, () => []);
  const gross = [];
  for (const row of rows) {
    if (!row) continue;
    all.push(...row.rValues);
    row.blocksR.forEach((vals, k) => blocks[k].push(...vals));
    // Gross per-trade is reconstructed for the pooled expectation only.
  }
  const summary = summarise(all);
  const blockRows = blocks.map((vals, idx) => ({ fold: idx + 1, ...summarise(vals) }));
  const positiveFolds = blockRows.filter((b) => (b.expectancy || 0) > 0).length;
  const row = {
    ...summary,
    tStat: tStat(all),
    blocks: blockRows,
    positiveFolds,
    avgCostR: rows.length
      ? Number(
          (rows.reduce((a, r) => a + (Number(r.avgCostR) || 0) * (r.n || 0), 0) /
            Math.max(1, rows.reduce((a, r) => a + (r.n || 0), 0))).toFixed(4)
        )
      : null,
  };
  row.reasons = gateReasons(row);
  row.pass = row.reasons.length === 0;
  return row;
}

/* --------------------------- series cache -------------------------- */

// One fetch per market and timeframe for the whole round. The promise is kept
// only while any task still needs it; the bars object is released per symbol to
// keep memory low on the 128 MB host.
const seriesPromises = new Map();
const fileSeriesCache = new Map();

/** Read a prebuilt research series from the project, with a strict hold-out cut. */
function loadFileSeries(dataFile) {
  const root = path.resolve(__dirname, "..");
  const resolved = path.resolve(root, dataFile);
  if (fileSeriesCache.has(resolved)) return fileSeriesCache.get(resolved);
  const cutMs = candlecache.holdoutCutMs();
  const raw = JSON.parse(fs.readFileSync(resolved, "utf-8"));
  const list = Array.isArray(raw) ? raw : raw && Array.isArray(raw.bars) ? raw.bars : null;
  if (!list || !list.length) throw new Error(`dataFile ${dataFile} has no bars`);
  let prev = -Infinity;
  const bars = [];
  for (const b of list) {
    const t = Number(b && b.t);
    if (!Number.isFinite(t)) throw new Error(`dataFile ${dataFile} has a bad bar timestamp`);
    if (t <= prev) throw new Error(`dataFile ${dataFile} bars are not strictly sorted and unique`);
    if (Number.isFinite(cutMs) && t >= cutMs) {
      throw new Error(`dataFile ${dataFile} has a bar at or after the hold-out cut`);
    }
    prev = t;
    bars.push(b);
  }
  const payload = Array.isArray(raw) ? {} : raw;
  const range = String(payload.range || payload.years || "file-series");
  const series = {
    bars,
    range,
    cached: true,
    info: {
      provider: String(payload.source || "data-file"),
      providerSymbol: String(payload.symbol || "XAUUSD"),
      actualKnown: true,
      fallback: false,
      depthFallback: false,
      bars: bars.length,
      firstBar: bars[0].t,
      lastBar: bars[bars.length - 1].t,
      range,
      dataFile,
    },
  };
  fileSeriesCache.set(resolved, series);
  return series;
}

function seriesFor(inst, timeframe, history, dataFile) {
  const key = `${inst.candleSymbol}|${timeframe}|${history || "default"}|${dataFile || ""}`;
  if (!seriesPromises.has(key)) {
    const promise = dataFile
      ? Promise.resolve().then(() => loadFileSeries(dataFile))
      : candles
          .getDeepSeries(inst.candleSymbol, timeframe, {
            disk: true,
            ...(history ? { range: history } : {}),
          })
          .then((s) => s);
    seriesPromises.set(key, promise);
  }
  return seriesPromises.get(key);
}

/* ------------------------------ runner ----------------------------- */

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.register) {
    console.error(
      "usage: node scripts/lab-round.js --register <round.json> [--out file] [--history 3y] [--parallel 2]"
    );
    process.exitCode = 1;
    return;
  }
  const def = validateDefinition(JSON.parse(fs.readFileSync(path.resolve(args.register), "utf-8")));
  const out = args.out || path.join(os.tmpdir(), `lab-round-${Date.now()}.json`);
  const record = preregister(def, out);
  if (args["register-only"] === "true") {
    log(`Registered only: hash ${record.definitionHash} at ${record.registeredAt} (no test run)`);
    return;
  }
  const profiles = profilesFor(def);
  const history = args.history ? String(args.history) : null;
  const parallel = Math.max(1, Math.min(4, Number(args.parallel) || 2));
  const includeTrades = args.includeTrades === "true";
  const instruments = market.instrumentList();
  candlecache.resetStats();

  log(`Round "${def.round}" registered: hash ${record.definitionHash.slice(0, 12)} at ${record.registeredAt}`);
  log(
    `Gate fixed: ${MIN_TEST_TRADES}+ trades, >${MIN_EXPECTANCY}R net, t>=${MIN_TSTAT}, ` +
      `${MIN_POSITIVE_FOLDS}/${BLOCKS} blocks; profiles ${profiles.join(", ")}; hold-out cut ${record.holdoutStart}`
  );

  // Build the task list: one entry per (idea, version, profile, symbol).
  const ideasOut = {};
  const tasksBySymbol = new Map();
  for (const idea of def.ideas) {
    const fam = FAMILIES[idea.family];
    const versionNames =
      idea.family === "live-rule" ? Object.keys(idea.versions || {}) : idea.versions;
    const symbols = (idea.symbols || fam.symbols).map((s) => String(s).toUpperCase());
    const timeframe = idea.timeframe || fam.defaultTimeframe;
    const perSymbol = new Set(symbols.map((s) => s.toUpperCase()));
    ideasOut[idea.id] = {
      id: idea.id,
      family: idea.family,
      timeframe,
      versions: Object.fromEntries(
        versionNames.map((v) => [
          v,
          { profiles: Object.fromEntries(profiles.map((p) => [p, { symbols: {}, pooled: null }])), ms: 0 },
        ])
      ),
      timing: { cells: 0, ms: 0 },
    };
    for (const symbol of perSymbol) {
      const inst = instruments.find((i) => i.symbol === symbol);
      if (!inst) {
        for (const v of versionNames) {
          for (const p of profiles) {
            ideasOut[idea.id].versions[v].profiles[p].symbols[symbol] = {
              error: "unknown symbol",
            };
          }
        }
        continue;
      }
      for (const version of versionNames) {
        for (const profile of profiles) {
          const list = tasksBySymbol.get(symbol) || [];
          list.push({ idea, version, profile, inst, timeframe, dataFile: idea.dataFile || null });
          tasksBySymbol.set(symbol, list);
        }
      }
    }
  }

  const startedAll = Date.now();
  const errors = [];
  const seriesTiming = [];

  // Bounded parallelism across markets. Deriv pulls are serialized inside
  // getDeepSeries via the cache miss path only when needed; cached runs fly.
  const symbols = [...tasksBySymbol.keys()];
  let nextIndex = 0;
  async function worker() {
    while (nextIndex < symbols.length) {
      const symbol = symbols[nextIndex++];
      const tasks = tasksBySymbol.get(symbol);
      // Group tasks by timeframe and series file so a symbol's series is fetched once.
      const byTf = new Map();
      for (const task of tasks) {
        const groupKey = `${task.timeframe}|${task.dataFile || ""}`;
        const list = byTf.get(groupKey) || [];
        list.push(task);
        byTf.set(groupKey, list);
      }
      for (const [, tfTasks] of byTf) {
        const { timeframe, dataFile } = tfTasks[0];
        const inst = tfTasks[0].inst;
        let series;
        try {
          const fetchStarted = Date.now();
          series = await seriesFor(inst, timeframe, history, dataFile);
          seriesTiming.push({
            symbol,
            timeframe,
            range: series.range,
            bars: series.bars.length,
            cached: series.cached === true,
            fetchMs: Date.now() - fetchStarted,
            provider: series.info && series.info.provider,
          });
        } catch (err) {
          for (const t of tfTasks) {
            const cell = ideasOut[t.idea.id].versions[t.version].profiles[t.profile].symbols;
            cell[symbol] = { error: err.message };
          }
          errors.push(`${symbol} ${timeframe}: ${err.message}`);
          continue;
        }
        if (!series.info || series.info.actualKnown !== true) {
          for (const t of tfTasks) {
            const cell = ideasOut[t.idea.id].versions[t.version].profiles[t.profile].symbols;
            cell[symbol] = { error: "series source unknown" };
          }
          errors.push(`${symbol} ${timeframe}: series source unknown`);
          continue;
        }
        if (series.info.fallback || series.info.depthFallback) {
          const msg = `series came from a fallback feed (${series.info.provider})`;
          for (const t of tfTasks) {
            const cell = ideasOut[t.idea.id].versions[t.version].profiles[t.profile].symbols;
            cell[symbol] = { error: msg };
          }
          errors.push(`${symbol} ${timeframe}: ${msg}`);
          continue;
        }

        for (const t of tfTasks) {
          const started = Date.now();
          const outIdea = ideasOut[t.idea.id];
          const outProfile = outIdea.versions[t.version].profiles[t.profile];
          try {
            let row;
            const fam = FAMILIES[t.idea.family];
            if (t.idea.family === "live-rule") {
              const opts = t.idea.versions[t.version];
              const daily = await candles
                .getDeepSeries(inst.candleSymbol, "1d", { disk: true, range: "10y" })
                .catch(() => null);
              const result = await lab.evaluateMarket(symbol, inst.candleSymbol, timeframe, {
                ...opts,
                // Every live-rule idea is measured on both broker profiles.
                // The profile's cost is applied here, not in the round file.
                cost: { ...((opts && opts.cost) || {}), broker: t.profile },
                entry: { bars: series.bars, range: series.range, info: series.info },
                includeTrades: true,
                ...(daily && daily.bars
                  ? { dailyBars: daily.bars, dailyInfo: daily.info }
                  : {}),
              });
              const trades = (result.trades || []).map((x) => ({ ...x, symbol }));
              const blocksR = [[], [], []];
              const blockCounts = (result.blocks || []).map((b) => Number(b.n) || 0);
              let cursor = 0;
              for (let k = 0; k < BLOCKS; k++) {
                const count = blockCounts[k] == null ? 0 : blockCounts[k];
                for (let i = 0; i < count && cursor < trades.length; i++) {
                  blocksR[k].push(trades[cursor].r);
                  cursor += 1;
                }
              }
              while (cursor < trades.length) {
                blocksR[BLOCKS - 1].push(trades[cursor].r);
                cursor += 1;
              }
              row = {
                symbol,
                timeframe,
                n: result.oos.n,
                winrate: result.oos.winrate,
                totalR: result.oos.totalR,
                expectancy: result.oos.expectancy,
                usdTotal: Number((result.oos.totalR * USD_PER_R).toFixed(2)),
                usdPerTrade:
                  result.oos.expectancy == null
                    ? null
                    : Number((result.oos.expectancy * USD_PER_R).toFixed(2)),
                tStat: result.tStat,
                blocks: result.blocks,
                positiveFolds: result.positiveFolds,
                grossExpectancy: result.gross ? result.gross.expectancy : null,
                avgCostR: result.cost ? result.cost.avgSpreadCommissionR : null,
                stats: result.expired != null ? { expired: result.expired } : null,
                covered: result.covered,
                provider: result.evidence && result.evidence.entry ? result.evidence.entry.provider : null,
                providerSymbol:
                  result.evidence && result.evidence.entry ? result.evidence.entry.providerSymbol : null,
                range: result.evidence && result.evidence.entry ? result.evidence.entry.range : null,
                costModel: result.cost || null,
                blocksR,
                rValues: trades.map((x) => x.r),
                ...(includeTrades ? { trades } : {}),
                verdict: result.verdict,
              };
              row.reasons = gateReasons(row);
              row.pass = result.tradable === true;
            } else {
              const rule = fam.mod.RULES[t.version];
              const costModel = fam.mod.costModelFor(symbol, t.profile);
              if (!costModel) throw new Error(`no ${t.profile} spread for ${symbol}`);
              if (
                t.idea.family === "asalya" ||
                t.idea.family === "asalya-retest" ||
                t.idea.family === "asalya-retest-targets" ||
                t.idea.family === "asalya-retest-gold"
              ) {
                const atr = fam.mod.atrSeries(series.bars, rule.atrPeriod);
                const ema = fam.mod.emaSeries(series.bars.map((b) => b.c), rule.emaPeriod);
                const generated = fam.mod.generateSetups(series.bars, atr, ema, rule, symbol);
                const selected = fam.mod.selectAndResolve(generated.setups, series.bars, costModel, rule, symbol);
                row = rowsFromTrades({
                  symbol,
                  timeframe: rule.timeframe || timeframe,
                  trades: selected.trades,
                  stats: { ...generated.stats, ...selected.stats },
                  series: series.bars,
                  info: { ...series.info, range: series.range },
                  costModel,
                  warmup: fam.mod.WARMUP,
                  includeTrades,
                });
              } else if (t.idea.family === "session-orb") {
                const atr = fam.mod.atrSeries(series.bars, rule.atrPeriod);
                const ema = fam.mod.emaSeries(series.bars.map((b) => b.c), rule.emaPeriod);
                const sim = fam.mod.walkMarket({
                  symbol,
                  bars: series.bars,
                  atr,
                  ema,
                  costModel,
                  rule,
                });
                row = rowsFromTrades({
                  symbol,
                  timeframe: rule.timeframe || timeframe,
                  trades: sim.trades,
                  stats: sim.stats,
                  series: series.bars,
                  info: { ...series.info, range: series.range },
                  costModel,
                  warmup: fam.mod.WARMUP,
                  includeTrades,
                });
              } else {
                const atr = fam.mod.atrSeries(series.bars, 14);
                const sim = fam.mod.walkMarket({
                  symbol,
                  bars: series.bars,
                  atr,
                  costModel,
                  timeframe,
                  rule,
                });
                row = rowsFromTrades({
                  symbol,
                  timeframe,
                  trades: sim.trades,
                  stats: sim.stats,
                  series: series.bars,
                  info: { ...series.info, range: series.range },
                  costModel,
                  warmup: fam.mod.WARMUP,
                  includeTrades,
                });
              }
            }
            const { rValues, blocksR, ...cleanRow } = row;
            outProfile.symbols[symbol] = cleanRow;
            // Keep only the small pooled accumulators, not every trade list.
            outProfile._pool = outProfile._pool || { r: [], blocks: [[], [], []] };
            outProfile._pool.r.push(...rValues);
            blocksR.forEach((vals, k) => outProfile._pool.blocks[k].push(...vals));
            const elapsed = Date.now() - started;
            outIdea.versions[t.version].ms += elapsed;
            outIdea.timing.ms += elapsed;
            outIdea.timing.cells += 1;
            log(
              `${t.idea.id.padEnd(14)} ${t.version} ${t.profile.padEnd(20)} ${symbol.padEnd(7)} ` +
                `n=${String(row.n).padStart(4)} net=${row.expectancy == null ? "n/a" : row.expectancy + "R"} ` +
                `t=${row.tStat} blocks=${row.positiveFolds}/3 ${row.pass ? "PASS" : "fail"} [${elapsed}ms]`
            );
          } catch (err) {
            outProfile.symbols[symbol] = { error: err.message };
            errors.push(`${t.idea.id} ${t.version} ${t.profile} ${symbol}: ${err.message}`);
            log(`${t.idea.id} ${t.version} ${t.profile} ${symbol}: not measured — ${err.message}`);
          }
        }
        // Release this symbol's bars before the next fetch/transform.
        const key = `${inst.candleSymbol}|${timeframe}|${history || "default"}|${dataFile || ""}`;
        seriesPromises.delete(key);
        if (dataFile) {
          const root = path.resolve(__dirname, "..");
          fileSeriesCache.delete(path.resolve(root, dataFile));
        }
        series = null;
      }
      if (typeof global.gc === "function") global.gc();
    }
  }
  await Promise.all(Array.from({ length: Math.min(parallel, symbols.length || 1) }, () => worker()));

  // Pooled gate per version and profile.
  for (const ideaOut of Object.values(ideasOut)) {
    for (const v of Object.values(ideaOut.versions)) {
      for (const profile of profiles) {
        const p = v.profiles[profile];
        const { _pool, ...rest } = p;
        const rows = Object.values(rest.symbols).filter((r) => r && r.n != null);
        if (!_pool || !_pool.r.length) {
          v.profiles[profile] = { ...rest, pooled: { reasons: ["no trades"], pass: false } };
          continue;
        }
        const values = _pool.r;
        const summary = summarise(values);
        const blockRows = _pool.blocks.map((vals, idx) => ({ fold: idx + 1, ...summarise(vals) }));
        const positiveFolds = blockRows.filter((b) => (b.expectancy || 0) > 0).length;
        const pooled = {
          ...summary,
          tStat: tStat(values),
          blocks: blockRows,
          positiveFolds,
          grossExpectancy: null,
          avgCostR: rows.length
            ? Number(
                (
                  rows.reduce((a, r) => a + (Number(r.avgCostR) || 0) * (r.n || 0), 0) /
                  Math.max(1, rows.reduce((a, r) => a + (r.n || 0), 0))
                ).toFixed(4)
              )
            : null,
        };
        pooled.reasons = gateReasons(pooled);
        pooled.pass = pooled.reasons.length === 0;
        v.profiles[profile] = { ...rest, pooled };
      }
      v.passesBothProfiles = profiles.every((p) => v.profiles[p].pooled && v.profiles[p].pooled.pass);
    }
  }

  const finishedAt = new Date().toISOString();
  const totalMs = Date.now() - startedAll;
  const output = {
    round: def.round,
    registration: record,
    startedAt: record.registeredAt,
    finishedAt,
    totalMs,
    history: history || "deepest default (3y intraday, 10y daily)",
    parallel,
    gate: record.gate,
    brokerProfiles: profiles,
    ideas: ideasOut,
    series: seriesTiming,
    cache: candlecache.stats(),
    errors,
  };
  fs.writeFileSync(path.resolve(out), JSON.stringify(output, null, 2));

  const cells = Object.values(ideasOut).reduce((a, i) => a + i.timing.cells, 0);
  console.log(`\n=== Round "${def.round}" — ${cells} cells in ${(totalMs / 1000).toFixed(1)}s ===`);
  for (const [id, idea] of Object.entries(ideasOut)) {
    console.log(`${id} (${idea.family}, ${idea.timeframe}):`);
    for (const [vname, v] of Object.entries(idea.versions)) {
      for (const profile of profiles) {
        const p = v.profiles[profile].pooled;
        if (!p) continue;
        console.log(
          `  ${vname} ${profile.padEnd(20)} n=${p.n} net=${p.expectancy}R t=${p.tStat} ` +
            `blocks=${p.positiveFolds}/3 ${p.pass ? "PASS" : "fail"}`
        );
      }
      console.log(
        `  ${vname} ${profiles.length > 1 ? "both profiles" : profiles[0]}: ${v.passesBothProfiles ? "PASS" : "fail"}`
      );
    }
  }
  const netFetch = output.series.filter((s) => !s.cached);
  const cached = output.series.filter((s) => s.cached);
  console.log(
    `Series: ${output.series.length} read, ${cached.length} from disk cache, ${netFetch.length} fetched ` +
      `(${netFetch.reduce((a, s) => a + s.fetchMs, 0)} ms network). ` +
      `Cache dir: ${output.cache.dir} (hits ${output.cache.hits}, misses ${output.cache.misses}).`
  );
  if (errors.length) {
    console.log(`Errors (${errors.length}):`);
    for (const e of errors) console.log(`  ${e}`);
  }
  console.log(`wrote ${path.resolve(out)}`);
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err.stack || err.message);
    process.exitCode = 1;
  });
}
