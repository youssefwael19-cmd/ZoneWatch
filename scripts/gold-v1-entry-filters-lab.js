#!/usr/bin/env node
/**
 * Round U: simple entry filters on top of Round L gold v1.
 *
 * Reads a pre-registered JSON file, writes an immutable registration record
 * before any test, then runs plain Round L v1 on the registered series with
 * Exness Standard costs only. Each filter version is then applied to that
 * exact plain v1 trade list: no new entries are added and no dropped trade
 * frees a slot for a later one. Kept + dropped = plain v1 trade count.
 *
 *   v1f1 trend agreement: signal bar close > EMA50 for BUY, < EMA50 for SELL.
 *   v1f2 range break: signal bar close > prior 20-bar high for BUY,
 *                     < prior 20-bar low for SELL.
 *
 * If a version meets the pre-registered clear-win rule on the 16-year series,
 * the 2026 live-feed slice is read as a secondary check for that version only.
 * The sealed hold-out cut is applied before any bar reaches the lab.
 *
 *   node scripts/gold-v1-entry-filters-lab.js --register scripts/rounds/roundU-gold-v1-entry-filters.json --out /tmp/roundU-gold.json
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zw-gold-u-filters-"));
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
const brokerProfiles = require("../server/brokerprofiles");
const timeframes = require("../server/timeframes");

const PROJECT_ROOT = path.resolve(__dirname, "..");
const BLOCKS = 3;
const MIN_TRADES = 100;
const MIN_EXPECTANCY = 0.08;
const MIN_TSTAT = 2;
const MIN_POSITIVE_FOLDS = 2;
const HOURS_V1 = [7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20];
const ALLOWED_FILTERS = new Set([null, "ema50-agree", "prior20-break"]);
const ALLOWED_VERSION_KEYS = new Set([
  "liveRule",
  "minStopSpreads",
  "targetR",
  "hours",
  "filter",
  "note",
]);
const SERIES_16Y = "research/gold-long/xauusd-15m.json";
const SERIES_2026 = "research/gold-live-2026/xauusd-15m.json";

function log(...args) {
  console.log(new Date().toISOString(), ...args);
}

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

function hashOf(obj) {
  return crypto.createHash("sha256").update(JSON.stringify(obj)).digest("hex");
}

function preregister(def, outPath) {
  const recordPath = outPath.replace(/\.json$/i, "") + ".preregistration.json";
  const hash = hashOf(def);
  const record = {
    type: "zonewatch-gold-entry-filter-preregistration",
    round: def.round,
    registeredAt: new Date().toISOString(),
    definitionHash: hash,
    gate: {
      trades: MIN_TRADES,
      expectancy: MIN_EXPECTANCY,
      tStat: MIN_TSTAT,
      positiveFolds: MIN_POSITIVE_FOLDS,
      blocks: BLOCKS,
    },
    holdoutStart: new Date(candlecache.holdoutCutMs()).toISOString(),
    clearWinRule: def.clearWinRule || null,
    definition: def,
  };
  if (fs.existsSync(recordPath)) {
    const existing = JSON.parse(fs.readFileSync(recordPath, "utf-8"));
    if (existing.definitionHash !== hash) {
      throw new Error(`round definition changed after registration (${recordPath})`);
    }
    return existing;
  }
  fs.writeFileSync(recordPath, JSON.stringify(record, null, 2));
  return record;
}

function validateDefinition(def) {
  if (!def || typeof def !== "object") throw new Error("registration is not an object");
  if (!String(def.round || "").trim()) throw new Error("registration needs a round name");
  if (!Array.isArray(def.profiles) || def.profiles.length !== 1 || def.profiles[0] !== "exness-standard") {
    throw new Error("Round U must use Exness Standard only");
  }
  const ideas = Array.isArray(def.ideas) ? def.ideas : [];
  if (ideas.length !== 1) throw new Error("Round U expects one idea");
  const idea = ideas[0];
  if (idea.family !== "live-rule") throw new Error("Round U must use family live-rule");
  if (JSON.stringify(idea.symbols) !== JSON.stringify(["XAUUSD"])) throw new Error("Round U is XAUUSD only");
  const dataFile = String(idea.dataFile || "");
  if (dataFile !== SERIES_16Y && dataFile !== SERIES_2026) {
    throw new Error("Round U may use only the 16-year gold series or the 2026 live gold slice");
  }
  const versions = idea.versions || {};
  const names = Object.keys(versions);
  for (const required of ["baseline", "v1f1", "v1f2"]) {
    if (!names.includes(required)) throw new Error(`Round U needs version ${required}`);
  }
  if (names.length !== 3) throw new Error("Round U expects exactly baseline, v1f1 and v1f2");
  for (const name of names) {
    const v = versions[name];
    if (!v || typeof v !== "object") throw new Error(`version ${name} needs an options object`);
    for (const key of Object.keys(v)) {
      if (!ALLOWED_VERSION_KEYS.has(key)) throw new Error(`version ${name} has an extra option: ${key}`);
    }
    if (v.liveRule !== true) throw new Error(`version ${name} must keep liveRule true`);
    if (Number(v.minStopSpreads) !== 24) throw new Error(`version ${name} must keep minStopSpreads 24`);
    if (Number(v.targetR) !== 1) throw new Error(`version ${name} must keep targetR 1`);
    if (JSON.stringify(v.hours) !== JSON.stringify(HOURS_V1)) {
      throw new Error(`version ${name} must keep the 07:00-21:00 UTC window`);
    }
    if (!ALLOWED_FILTERS.has(v.filter === undefined ? null : v.filter)) {
      throw new Error(`version ${name} has an unknown filter`);
    }
    if (name === "baseline" && v.filter != null) throw new Error("baseline must have filter null");
    if (name === "v1f1" && v.filter !== "ema50-agree") throw new Error("v1f1 must use filter ema50-agree");
    if (name === "v1f2" && v.filter !== "prior20-break") throw new Error("v1f2 must use filter prior20-break");
  }
  return def;
}

function loadFileSeries(dataFile) {
  const resolved = path.resolve(PROJECT_ROOT, dataFile);
  const cutMs = candlecache.holdoutCutMs();
  const raw = JSON.parse(fs.readFileSync(resolved, "utf-8"));
  const list = Array.isArray(raw) ? raw : raw && Array.isArray(raw.bars) ? raw.bars : null;
  if (!list || !list.length) throw new Error(`dataFile ${dataFile} has no bars`);
  let prev = -Infinity;
  const bars = [];
  for (const b of list) {
    const t = Number(b && b.t);
    if (!Number.isFinite(t)) throw new Error("bad bar timestamp");
    if (t <= prev) throw new Error("bars are not sorted and unique");
    if (Number.isFinite(cutMs) && t >= cutMs) throw new Error("bar at or after hold-out cut");
    prev = t;
    bars.push(b);
  }
  const payload = Array.isArray(raw) ? {} : raw;
  const range = String(payload.range || payload.years || "2010-2025");
  return {
    bars,
    range,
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
}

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

function foldBounds(barsLength) {
  const plan = timeframes.plan("15m");
  const warmup = Math.max(plan.zoneWindow + 1, 210);
  return { from: warmup, to: barsLength };
}

function blockSummaries(trades, entryIndices, foldFrom, foldTo) {
  const blockSize = Math.floor((foldTo - foldFrom) / BLOCKS);
  const blocks = [];
  for (let k = 0; k < BLOCKS; k++) {
    const lo = foldFrom + k * blockSize;
    const hi = k === BLOCKS - 1 ? foldTo : lo + blockSize;
    const subset = trades.filter((t, idx) => {
      const ei = entryIndices[idx];
      return ei >= lo && ei < hi;
    });
    const net = subset.map((t) => t.r);
    const summary = summarise(net);
    blocks.push({
      fold: k + 1,
      n: summary.n,
      winrate: summary.winrate,
      totalR: summary.totalR,
      expectancy: summary.expectancy,
    });
  }
  return blocks;
}

function gateReasons(row) {
  const reasons = [];
  if (row.n < MIN_TRADES) reasons.push(`${row.n} trades (needs ${MIN_TRADES})`);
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

function rowSummary(trades, entryIndices, baselineCount, foldFrom, foldTo) {
  const net = trades.map((t) => t.r);
  const stats = summarise(net);
  const tStatValue = tStat(net);
  const blocks = blockSummaries(trades, entryIndices, foldFrom, foldTo);
  const positiveFolds = blocks.filter((b) => (b.expectancy || 0) > 0).length;
  const row = {
    n: stats.n,
    dropped: baselineCount - stats.n,
    winrate: stats.winrate,
    totalR: stats.totalR,
    expectancy: stats.expectancy,
    tStat: tStatValue,
    blocks,
    positiveFolds,
  };
  row.reasons = gateReasons(row);
  row.pass = row.reasons.length === 0;
  return row;
}

function filterTrades({ bars, ema50, signalIndexByAt, trades, filter }) {
  if (!filter) return { trades, entryIndices: trades.map((t) => t.entryIndex) };
  const kept = [];
  const entryIndices = [];
  for (const trade of trades) {
    const i = signalIndexByAt.get(trade.signalAt);
    if (i == null) throw new Error(`signal bar not found for trade ${trade.signalAt}`);
    if (trade.side !== "BUY" && trade.side !== "SELL") {
      throw new Error(`trade ${trade.signalAt} has no side`);
    }
    const bar = bars[i];
    let keep = false;
    if (filter === "ema50-agree") {
      if (i < 50) keep = false;
      else if (trade.side === "BUY") keep = Number(bar.c) > ema50[i];
      else keep = Number(bar.c) < ema50[i];
    } else if (filter === "prior20-break") {
      if (i < 20) {
        keep = false;
      } else {
        const prior = bars.slice(i - 20, i);
        const close = Number(bar.c);
        if (trade.side === "BUY") {
          const high = Math.max(...prior.map((b) => Number(b.h)));
          keep = close > high;
        } else {
          const low = Math.min(...prior.map((b) => Number(b.l)));
          keep = close < low;
        }
      }
    }
    if (keep) {
      kept.push(trade);
      entryIndices.push(trade.entryIndex);
    }
  }
  return { trades: kept, entryIndices };
}

async function runSeries({ label, dataFile, symbol, inst, versions, daily }) {
  const series = loadFileSeries(dataFile);
  log(
    `${label}: ${series.bars.length} bars, ${new Date(series.bars[0].t).toISOString()} -> ` +
      `${new Date(series.bars[series.bars.length - 1].t).toISOString()}, provider ${series.info.provider}`
  );
  const entry = {
    bars: series.bars,
    range: series.range,
    info: {
      ...series.info,
      bars: series.bars.length,
      firstBar: series.bars[0].t,
      lastBar: series.bars[series.bars.length - 1].t,
    },
  };
  const baseOpts = {
    liveRule: true,
    minStopSpreads: 24,
    targetR: 1,
    hours: HOURS_V1,
    cost: { broker: "exness-standard" },
    entry,
    includeTrades: true,
    ...(daily && daily.bars ? { dailyBars: daily.bars, dailyInfo: daily.info } : {}),
  };
  const started = Date.now();
  const baseline = await lab.evaluateMarket(symbol, inst.candleSymbol, "15m", baseOpts);
  const trades = baseline.trades || [];
  log(`${label} plain v1: n=${baseline.oos.n} net=${baseline.oos.expectancy}R t=${baseline.tStat} blocks=${baseline.positiveFolds}/3 [${Date.now() - started}ms]`);

  const { from: foldFrom, to: foldTo } = foldBounds(series.bars.length);
  const closes = series.bars.map((b) => Number(b.c));
  const ema50 = emaSeries(closes, 50);
  const signalIndexByAt = new Map(series.bars.map((b, i) => [new Date(Number(b.t)).toISOString(), i]));

  const baselineRow = rowSummary(trades, trades.map((t) => t.entryIndex), trades.length, foldFrom, foldTo);
  baselineRow.label = versions.baseline.note || "baseline";
  baselineRow.options = { liveRule: true, minStopSpreads: 24, targetR: 1, hours: HOURS_V1, filter: null };
  baselineRow.positiveFoldsFromLab = baseline.positiveFolds;
  baselineRow.labMatch =
    baselineRow.n === baseline.oos.n &&
    Math.abs(Number(baselineRow.totalR) - Number(baseline.oos.totalR)) < 0.02 &&
    Math.abs(Number(baselineRow.expectancy) - Number(baseline.oos.expectancy)) < 0.001 &&
    Math.abs(Number(baselineRow.tStat) - Number(baseline.tStat)) < 0.02 &&
    baselineRow.positiveFolds === baseline.positiveFolds;
  if (!baselineRow.labMatch) {
    throw new Error(`${label} baseline summary does not match lab baseline`);
  }

  // Internal check that baseline filters nothing and keeps the exact trade list.
  const baselineFiltered = filterTrades({
    bars: series.bars,
    ema50,
    signalIndexByAt,
    trades,
    filter: null,
  });
  if (baselineFiltered.trades.length !== trades.length) throw new Error("baseline filter changed trade count");

  const rows = { baseline: baselineRow };
  for (const name of ["v1f1", "v1f2"]) {
    const v = versions[name];
    const filtered = filterTrades({
      bars: series.bars,
      ema50,
      signalIndexByAt,
      trades,
      filter: v.filter,
    });
    const row = rowSummary(filtered.trades, filtered.entryIndices, trades.length, foldFrom, foldTo);
    row.label = v.note || name;
    row.options = { liveRule: true, minStopSpreads: 24, targetR: 1, hours: HOURS_V1, filter: v.filter };
    row.kept = row.n;
    row.droppedCount = trades.length - row.n;
    if (row.kept + row.droppedCount !== trades.length) throw new Error(`${name} kept + dropped mismatch`);
    const comparison = {
      vsBaseline: {
        n: row.n - baselineRow.n,
        dropped: row.droppedCount,
        expectancy: Number((row.expectancy - baselineRow.expectancy).toFixed(3)),
        totalR: Number((row.totalR - baselineRow.totalR).toFixed(2)),
        tStat: row.tStat == null || baselineRow.tStat == null ? null : Number((row.tStat - baselineRow.tStat).toFixed(2)),
        winrate: row.winrate == null || baselineRow.winrate == null ? null : Number((row.winrate - baselineRow.winrate).toFixed(1)),
        positiveFolds: row.positiveFolds - baselineRow.positiveFolds,
      },
    };
    comparison.improvesPerTrade = row.expectancy != null && row.expectancy > baselineRow.expectancy;
    comparison.tStatAtLeast2 = row.tStat != null && row.tStat >= MIN_TSTAT;
    comparison.clearWin = row.pass && comparison.improvesPerTrade && comparison.tStatAtLeast2;
    rows[name] = { ...row, comparison };
    log(
      `${label} ${name}: kept=${row.kept} dropped=${row.droppedCount} win=${row.winrate}% net=${row.expectancy}R ` +
        `total=${row.totalR}R t=${row.tStat} blocks=${row.positiveFolds}/3 ${row.pass ? "PASS" : "fail"}; ` +
        `improves/trade=${comparison.improvesPerTrade} t>=2=${comparison.tStatAtLeast2} clearWin=${comparison.clearWin}`
    );
  }

  return {
    label,
    dataFile,
    series: {
      bars: series.bars.length,
      firstBar: new Date(series.bars[0].t).toISOString(),
      lastBar: new Date(series.bars[series.bars.length - 1].t).toISOString(),
      provider: series.info.provider,
      dataFile,
    },
    fold: { from: foldFrom, to: foldTo },
    baselineTradeCount: trades.length,
    versions: rows,
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.register) {
    console.error("usage: node scripts/gold-v1-entry-filters-lab.js --register <round.json> --out <file>");
    process.exitCode = 1;
    return;
  }
  const def = validateDefinition(JSON.parse(fs.readFileSync(path.resolve(args.register), "utf-8")));
  const outPath = args.out || path.join(os.tmpdir(), `gold-u-filters-${Date.now()}.json`);
  const record = preregister(def, outPath);
  candlecache.resetStats();
  log(`Round "${def.round}" registered: hash ${record.definitionHash.slice(0, 12)} at ${record.registeredAt}`);
  log(
    `Gate fixed: ${MIN_TRADES}+ trades, >${MIN_EXPECTANCY}R net, t>=${MIN_TSTAT}, ` +
      `${MIN_POSITIVE_FOLDS}/${BLOCKS} blocks; hold-out cut ${record.holdoutStart}`
  );

  const idea = def.ideas[0];
  const versions = idea.versions;
  const symbol = "XAUUSD";
  const instruments = market.instrumentList();
  const inst = instruments.find((i) => i.symbol === symbol);
  if (!inst) throw new Error("XAUUSD not found in market list");

  const daily = await candles
    .getDeepSeries(inst.candleSymbol, "1d", { disk: true, range: "10y" })
    .catch(() => null);

  const spreadRow = brokerProfiles.spreadFor("exness-standard", symbol);
  const exnessSpread = Number(spreadRow && spreadRow.units);
  if (!(exnessSpread > 0)) throw new Error("no Exness Standard spread for XAUUSD");
  void exnessSpread;

  const startedAll = Date.now();
  const mainSeries = await runSeries({
    label: "16-year",
    dataFile: idea.dataFile,
    symbol,
    inst,
    versions,
    daily,
  });

  // Plain-v1 baseline check fixed before the round (Round L v1 on 16 years).
  if (idea.dataFile === SERIES_16Y) {
    const b = mainSeries.versions.baseline;
    if (
      b.n !== 276 ||
      Math.abs(b.expectancy - 0.19) > 0.001 ||
      Math.abs(b.tStat - 3.19) > 0.01 ||
      b.positiveFolds !== 3
    ) {
      throw new Error(
        `baseline does not match Round L v1 (n=${b.n}, net=${b.expectancy}, t=${b.tStat}, blocks=${b.positiveFolds}/3)`
      );
    }
  }

  const winners = ["v1f1", "v1f2"].filter((name) => mainSeries.versions[name].comparison.clearWin);
  let secondary = null;
  if (winners.length) {
    log(`Clear-win rule met by: ${winners.join(", ")}. Running 2026 live-feed secondary read.`);
    secondary = {
      reason: `clear-win rule met on 16-year series: ${winners.join(", ")}`,
      dataFile: SERIES_2026,
      versions: {},
    };
    const live = await runSeries({
      label: "2026-live",
      dataFile: SERIES_2026,
      symbol,
      inst,
      versions: Object.fromEntries(
        Object.entries(versions).filter(([name]) => name === "baseline" || winners.includes(name))
      ),
      daily,
    });
    const lb = live.versions.baseline;
    if (
      lb.n !== 86 ||
      Math.abs(lb.expectancy - 0.301) > 0.001 ||
      Math.abs(lb.tStat - 2.85) > 0.01 ||
      lb.positiveFolds !== 2
    ) {
      throw new Error(
        `2026 baseline does not match Round K/L v1 (n=${lb.n}, net=${lb.expectancy}, t=${lb.tStat}, blocks=${lb.positiveFolds}/3)`
      );
    }
    secondary.series = live.series;
    secondary.fold = live.fold;
    secondary.baselineTradeCount = live.baselineTradeCount;
    secondary.versions = live.versions;
  } else {
    log("No version met the clear-win rule; no 2026 secondary read is run.");
  }

  const finishedAt = new Date().toISOString();
  const output = {
    round: def.round,
    registration: record,
    startedAt: record.registeredAt,
    finishedAt,
    totalMs: Date.now() - startedAll,
    gate: record.gate,
    clearWinRule: def.clearWinRule || null,
    brokerProfiles: ["exness-standard"],
    main: mainSeries,
    secondary,
  };
  fs.writeFileSync(path.resolve(outPath), JSON.stringify(output, null, 2));
  console.log(`\n=== Round "${def.round}" — ${((Date.now() - startedAll) / 1000).toFixed(1)}s ===`);
  for (const name of ["baseline", "v1f1", "v1f2"]) {
    const r = mainSeries.versions[name];
    console.log(
      `${name.padEnd(8)} kept=${r.kept ?? r.n} dropped=${r.dropped ?? r.droppedCount ?? 0} win=${r.winrate}% ` +
        `net=${r.expectancy}R total=${r.totalR}R t=${r.tStat} blocks=${r.positiveFolds}/3 ${r.pass ? "PASS" : "fail"}`
    );
  }
  console.log(`wrote ${path.resolve(outPath)}`);
}

main().catch((err) => {
  console.error(err.stack || err.message);
  process.exitCode = 1;
});
