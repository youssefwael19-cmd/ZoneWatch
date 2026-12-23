#!/usr/bin/env node
/**
 * Round M: robustness check of Round L v1 (floor 24 + 07:00-21:00 UTC window)
 * against the unfiltered floor 24 baseline. No rule change.
 *
 * Reads a pre-registered JSON file, writes an immutable registration record
 * before any test, then runs the live 15m gold zone rule on the 16-year
 * research/gold-long/xauusd-15m.json series for each version:
 *   v1 = floor 24, targetR 1, hours 07..20 (Round L v1)
 *   v2 = floor 24, targetR 1, no hour filter (unfiltered baseline)
 *
 * For each version:
 *   - baseline rerun,
 *   - year-by-year rows for 2010-2025: trades, net R/trade, t-stat, win rate,
 *   - cost stress: Exness Standard spread doubled (0.22 -> 0.44 USD; slippage
 *     stays 0.25 x spread = 0.11 USD, commission 0),
 *   - one-year drop: best year = year with highest total net R in that
 *     version's baseline; rerun with all bars from that calendar year removed,
 *   - 4-block chronological entry-cohort split of the baseline trades,
 *   - average trades per calendar year.
 *
 * The sealed hold-out cut is applied before any bar reaches the lab.
 *
 *   node scripts/gold-v1-robustness-lab.js --register scripts/rounds/roundM-gold-v1-robustness.json --out /tmp/roundM-gold.json
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zw-gold-m-robust-"));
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
const DIAG_BLOCKS = 4;
const WARMUP_BARS = Math.max(timeframes.plan("15m").zoneWindow + 1, 210);
const MIN_TRADES = 100;
const MIN_EXPECTANCY = 0.08;
const MIN_TSTAT = 2;
const MIN_POSITIVE_FOLDS = 2;
const HOURS_V1 = [7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20];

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
    type: "zonewatch-gold-robustness-preregistration",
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
    checks: ["baseline", "cost x2", "drop best year", "year by year 2010-2025", "4-block split", "avg trades/year"],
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
    throw new Error("Round M must use Exness Standard only");
  }
  const ideas = Array.isArray(def.ideas) ? def.ideas : [];
  if (ideas.length !== 1) throw new Error("Round M expects one idea with two versions");
  const idea = ideas[0];
  if (idea.family !== "live-rule") throw new Error("Round M must use family live-rule");
  if (JSON.stringify(idea.symbols) !== JSON.stringify(["XAUUSD"])) throw new Error("Round M is XAUUSD only");
  if (idea.dataFile !== "research/gold-long/xauusd-15m.json") {
    throw new Error("Round M must use research/gold-long/xauusd-15m.json");
  }
  const versions = idea.versions || {};
  if (Object.keys(versions).length !== 2) throw new Error("Round M allows exactly v1 and v2");
  const v1 = versions.v1;
  const v2 = versions.v2;
  if (
    !v1 ||
    v1.liveRule !== true ||
    Number(v1.minStopSpreads) !== 24 ||
    Number(v1.targetR) !== 1 ||
    JSON.stringify(v1.hours) !== JSON.stringify(HOURS_V1)
  ) {
    throw new Error("Round M v1 must be liveRule true, minStopSpreads 24, targetR 1, hours 07..20");
  }
  if (!v2 || v2.liveRule !== true || Number(v2.minStopSpreads) !== 24 || Number(v2.targetR) !== 1) {
    throw new Error("Round M v2 must be liveRule true, minStopSpreads 24, targetR 1, no hour filter");
  }
  if (Object.prototype.hasOwnProperty.call(v2, "hours")) {
    throw new Error("Round M v2 must have no hours field (unfiltered baseline)");
  }
  const allowed = new Set(["liveRule", "minStopSpreads", "targetR", "hours"]);
  for (const key of [...Object.keys(v1), ...Object.keys(v2)]) {
    if (!allowed.has(key)) throw new Error(`Round M version has an extra option: ${key}`);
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

function rowSummary(result) {
  const row = {
    n: result.oos.n,
    winrate: result.oos.winrate,
    totalR: result.oos.totalR,
    expectancy: result.oos.expectancy,
    tStat: result.tStat,
    blocks: result.blocks,
    positiveFolds: result.positiveFolds,
    grossExpectancy: result.gross ? result.gross.expectancy : null,
    avgCostR: result.cost ? result.cost.avgSpreadCommissionR : null,
    cost: result.cost,
    covered: result.covered,
    tradable: result.tradable,
  };
  row.reasons = gateReasons(row);
  row.pass = row.reasons.length === 0;
  return row;
}

/**
 * Entry-cohort blocks by the same bar boundaries the lab uses for its 3 folds,
 * with a chosen number of blocks. The last block runs to the end of the series.
 */
function splitBlocks(trades, barsCount, blocks) {
  const blockSize = Math.floor((barsCount - WARMUP_BARS) / blocks);
  if (!(blockSize > 0)) throw new Error("series too short for block split");
  const rows = [];
  for (let k = 0; k < blocks; k++) {
    const from = WARMUP_BARS + k * blockSize;
    const to = k === blocks - 1 ? barsCount : from + blockSize;
    const list = trades.filter((t) => Number(t.entryIndex) >= from && Number(t.entryIndex) < to);
    const values = list.map((t) => t.r);
    const s = summarise(values);
    rows.push({
      fold: k + 1,
      fromBar: from,
      toBar: to,
      ...s,
      gross: summarise(list.map((t) => t.grossR)),
      tStat: tStat(values),
      expired: list.filter((t) => t.outcome === "expired").length,
    });
  }
  const positiveBlocks = rows.filter((b) => (b.expectancy || 0) > 0).length;
  return { blocks: rows, positiveBlocks };
}

async function runOnce({ symbol, inst, opts, entry, daily, label }) {
  const started = Date.now();
  const result = await lab.evaluateMarket(symbol, inst.candleSymbol, "15m", {
    ...opts,
    entry,
    includeTrades: true,
    ...(daily && daily.bars ? { dailyBars: daily.bars, dailyInfo: daily.info } : {}),
  });
  log(
    `${label}: n=${result.oos.n} net=${result.oos.expectancy}R t=${result.tStat} ` +
      `blocks=${result.positiveFolds}/${BLOCKS} ${result.tradable ? "PASS" : "fail"} [${Date.now() - started}ms]`
  );
  return result;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.register) {
    console.error("usage: node scripts/gold-v1-robustness-lab.js --register <round.json> [--out file]");
    process.exitCode = 1;
    return;
  }
  const def = validateDefinition(JSON.parse(fs.readFileSync(path.resolve(args.register), "utf-8")));
  const outPath = args.out || path.join(os.tmpdir(), `gold-m-robust-${Date.now()}.json`);
  const record = preregister(def, outPath);
  candlecache.resetStats();
  log(`Round "${def.round}" registered: hash ${record.definitionHash.slice(0, 12)} at ${record.registeredAt}`);
  log(
    `Gate fixed: ${MIN_TRADES}+ trades, >${MIN_EXPECTANCY}R net, t>=${MIN_TSTAT}, ` +
      `${MIN_POSITIVE_FOLDS}/${BLOCKS} blocks; hold-out cut ${record.holdoutStart}`
  );

  const idea = def.ideas[0];
  const symbol = "XAUUSD";
  const instruments = market.instrumentList();
  const inst = instruments.find((i) => i.symbol === symbol);
  if (!inst) throw new Error("XAUUSD not found in market list");

  const series = loadFileSeries(idea.dataFile);
  log(
    `entry series: ${series.bars.length} bars, ${new Date(series.bars[0].t).toISOString()} -> ` +
      `${new Date(series.bars[series.bars.length - 1].t).toISOString()}, provider ${series.info.provider}`
  );
  const daily = await candles
    .getDeepSeries(inst.candleSymbol, "1d", { disk: true, range: "10y" })
    .catch(() => null);

  const spreadRow = brokerProfiles.spreadFor("exness-standard", symbol);
  const exnessSpread = Number(spreadRow && spreadRow.units);
  if (!(exnessSpread > 0)) throw new Error("no Exness Standard spread for XAUUSD");
  const doubledSpread = Number((exnessSpread * 2).toFixed(8));

  const entryFor = (bars) => {
    const info = {
      ...series.info,
      bars: bars.length,
      firstBar: bars.length ? bars[0].t : null,
      lastBar: bars.length ? bars[bars.length - 1].t : null,
    };
    return { bars, range: series.range, info };
  };

  const startedAll = Date.now();
  const versionsOut = {};
  for (const version of ["v1", "v2"]) {
    const opts = idea.versions[version];
    const labelBase =
      version === "v1" ? "v1 floor24 + 07:00-21:00 UTC" : "v2 floor24 unfiltered baseline";
    log(`--- ${labelBase}, targetR ${opts.targetR}, Exness Standard ---`);

    // Normal Exness Standard run.
    const baselineResult = await runOnce({
      symbol,
      inst,
      opts: { ...opts, cost: { broker: "exness-standard" } },
      entry: entryFor(series.bars),
      daily,
      label: `${labelBase} baseline`,
    });
    const baseline = rowSummary(baselineResult);
    const trades = baselineResult.trades || [];

    // 3-block sanity check against the lab's own blocks.
    const check3 = splitBlocks(trades, series.bars.length, BLOCKS);
    const labCounts = (baselineResult.blocks || []).map((b) => b.n);
    const myCounts = check3.blocks.map((b) => b.n);
    if (JSON.stringify(labCounts) !== JSON.stringify(myCounts)) {
      throw new Error(`3-block split mismatch ${version}: lab ${labCounts} vs mine ${myCounts}`);
    }

    // Year by year by UTC entry year.
    const byYear = new Map();
    for (let y = 2010; y <= 2025; y++) byYear.set(y, []);
    for (const t of trades) {
      const y = new Date(t.at).getUTCFullYear();
      if (!byYear.has(y)) byYear.set(y, []);
      byYear.get(y).push(t);
    }
    const yearly = [];
    for (let y = 2010; y <= 2025; y++) {
      const list = byYear.get(y) || [];
      const values = list.map((t) => t.r);
      const s = summarise(values);
      const totalNetR = Number(values.reduce((a, b) => a + b, 0).toFixed(2));
      yearly.push({
        year: y,
        n: s.n,
        winrate: s.winrate,
        netR: s.expectancy,
        totalNetR,
        tStat: tStat(values),
      });
    }

    // Cost stress: spread doubled, slippage stays 0.25 x spread.
    const stressResult = await runOnce({
      symbol,
      inst,
      opts: { ...opts, cost: { spread: doubledSpread, commissionPerLot: 0 } },
      entry: entryFor(series.bars),
      daily,
      label: `${labelBase} cost x2`,
    });
    const costStress = rowSummary(stressResult);

    // One-year drop: best year = highest total net R in this version's baseline.
    const bestYearRow = yearly
      .slice()
      .sort((a, b) => b.totalNetR - a.totalNetR || a.year - b.year)[0];
    const bestYear = bestYearRow ? bestYearRow.year : null;
    const yearStart = Date.UTC(bestYear, 0, 1);
    const yearEnd = Date.UTC(bestYear + 1, 0, 1);
    const barsWithoutYear = series.bars.filter((b) => !(b.t >= yearStart && b.t < yearEnd));
    log(`${labelBase} best year by total net R: ${bestYear} (${bestYearRow ? bestYearRow.totalNetR : "n/a"}R); bars left ${barsWithoutYear.length}`);
    const dropResult = await runOnce({
      symbol,
      inst,
      opts: { ...opts, cost: { broker: "exness-standard" } },
      entry: entryFor(barsWithoutYear),
      daily,
      label: `${labelBase} drop ${bestYear}`,
    });
    const dropBestYear = {
      ...rowSummary(dropResult),
      removedYear: bestYear,
      removedYearTotalNetR: bestYearRow ? bestYearRow.totalNetR : null,
    };

    // 4-block split of the baseline trades, plus check 3-block counts.
    const blocks4 = splitBlocks(trades, series.bars.length, DIAG_BLOCKS);
    const activeYears = yearly.filter((y) => y.n > 0).length;
    const averageTradesPerYear = Number((baseline.n / 16).toFixed(2));
    const averageTradesPerActiveYear = activeYears
      ? Number((baseline.n / activeYears).toFixed(2))
      : null;

    versionsOut[version] = {
      version,
      label: labelBase,
      hourFilter: version === "v1" ? "07:00-21:00 UTC (hours 07..20)" : "none",
      floor: 24,
      targetR: 1,
      baseline,
      yearly,
      costStress: {
        spread: doubledSpread,
        exnessSpread,
        ...costStress,
      },
      dropBestYear,
      blocks4,
      averageTradesPerYear,
      averageTradesPerActiveYear,
      activeYears,
      tradeCountFromLab: trades.length,
    };
  }

  const finishedAt = new Date().toISOString();
  const output = {
    round: def.round,
    registration: record,
    startedAt: record.registeredAt,
    finishedAt,
    totalMs: Date.now() - startedAll,
    gate: record.gate,
    brokerProfiles: ["exness-standard"],
    series: {
      bars: series.bars.length,
      firstBar: new Date(series.bars[0].t).toISOString(),
      lastBar: new Date(series.bars[series.bars.length - 1].t).toISOString(),
      provider: series.info.provider,
      dataFile: idea.dataFile,
    },
    versions: versionsOut,
  };
  fs.writeFileSync(path.resolve(outPath), JSON.stringify(output, null, 2));
  console.log(`\n=== Round "${def.round}" — ${((Date.now() - startedAll) / 1000).toFixed(1)}s ===`);
  for (const v of Object.values(versionsOut)) {
    console.log(
      `${v.version}: base n=${v.baseline.n} net=${v.baseline.expectancy}R t=${v.baseline.tStat} ` +
        `blocks=${v.baseline.positiveFolds}/3 ${v.baseline.pass ? "PASS" : "fail"}; ` +
        `cost x2 net=${v.costStress.expectancy}R t=${v.costStress.tStat}; ` +
        `drop ${v.dropBestYear.removedYear} net=${v.dropBestYear.expectancy}R t=${v.dropBestYear.tStat}; ` +
        `4-blocks positive=${v.blocks4.positiveBlocks}/4; avg trades/year=${v.averageTradesPerYear}`
    );
  }
  console.log(`wrote ${path.resolve(outPath)}`);
}

main().catch((err) => {
  console.error(err.stack || err.message);
  process.exitCode = 1;
});
