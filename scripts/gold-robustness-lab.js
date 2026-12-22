#!/usr/bin/env node
/**
 * Round J: robustness check of the Round C gold result. No rule change.
 *
 * Reads a pre-registered JSON file, writes an immutable registration record
 * before any test, then runs the live 15m gold zone rule on the 16-year
 * research/gold-long/xauusd-15m.json series for each stop floor (v1 = 16
 * spreads, v2 = 24 spreads), targetR 1, Exness Standard costs only.
 *
 * For each floor:
 *   - baseline rerun (must match Round C),
 *   - year-by-year rows for 2010-2025: trades, net R/trade, t-stat, win rate,
 *   - cost stress: rerun with Exness Standard spread doubled (0.22 -> 0.44 USD;
 *     slippage stays 0.25 x spread = 0.11 USD),
 *   - one-year drop: best year = year with highest total net R in the baseline;
 *     rerun with all bars from that calendar year removed.
 *
 * The sealed hold-out cut is applied before any bar reaches the lab.
 *
 *   node scripts/gold-robustness-lab.js --register scripts/rounds/roundJ-gold-robustness.json --out /tmp/roundJ-gold.json
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zw-gold-robust-"));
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

const PROJECT_ROOT = path.resolve(__dirname, "..");
const BLOCKS = 3;
const MIN_TRADES = 100;
const MIN_EXPECTANCY = 0.08;
const MIN_TSTAT = 2;
const MIN_POSITIVE_FOLDS = 2;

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
    throw new Error("Round J must use Exness Standard only");
  }
  const ideas = Array.isArray(def.ideas) ? def.ideas : [];
  if (ideas.length !== 1) throw new Error("Round J expects one idea with two floors");
  const idea = ideas[0];
  if (idea.family !== "live-rule") throw new Error("Round J must use family live-rule");
  if (JSON.stringify(idea.symbols) !== JSON.stringify(["XAUUSD"])) throw new Error("Round J is XAUUSD only");
  const versions = idea.versions || {};
  const wanted = { v1: 16, v2: 24 };
  for (const key of Object.keys(wanted)) {
    const v = versions[key];
    if (!v || v.liveRule !== true || Number(v.minStopSpreads) !== wanted[key] || Number(v.targetR) !== 1) {
      throw new Error(`version ${key} must be liveRule true, minStopSpreads ${wanted[key]}, targetR 1`);
    }
  }
  if (Object.keys(versions).length !== 2) throw new Error("Round J allows exactly v1 and v2");
  if (idea.dataFile !== "research/gold-long/xauusd-15m.json") {
    throw new Error("Round J must use research/gold-long/xauusd-15m.json");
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
    console.error(
      "usage: node scripts/gold-robustness-lab.js --register <round.json> [--out file]"
    );
    process.exitCode = 1;
    return;
  }
  const def = validateDefinition(JSON.parse(fs.readFileSync(path.resolve(args.register), "utf-8")));
  const outPath = args.out || path.join(os.tmpdir(), `gold-robust-${Date.now()}.json`);
  const record = preregister(def, outPath);
  candlecache.resetStats();
  log(`Round "${def.round}" registered: hash ${record.definitionHash.slice(0, 12)} at ${record.registeredAt}`);
  log(`Gate fixed: ${MIN_TRADES}+ trades, >${MIN_EXPECTANCY}R net, t>=${MIN_TSTAT}, ${MIN_POSITIVE_FOLDS}/${BLOCKS} blocks; hold-out cut ${record.holdoutStart}`);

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
  const floors = {};
  for (const version of ["v1", "v2"]) {
    const opts = idea.versions[version];
    const floor = Number(opts.minStopSpreads);
    log(`--- floor ${floor} (${version}), targetR ${opts.targetR}, Exness Standard ---`);

    // Normal Exness Standard run.
    const baselineResult = await runOnce({
      symbol,
      inst,
      opts: { ...opts, cost: { broker: "exness-standard" } },
      entry: entryFor(series.bars),
      daily,
      label: `floor ${floor} baseline`,
    });
    const baseline = rowSummary(baselineResult);
    const trades = baselineResult.trades || [];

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
      label: `floor ${floor} cost x2`,
    });
    const costStress = rowSummary(stressResult);

    // One-year drop: best year = highest total net R in baseline.
    const bestYearRow = yearly
      .slice()
      .sort((a, b) => b.totalNetR - a.totalNetR || a.year - b.year)[0];
    const bestYear = bestYearRow && bestYearRow.totalNetR > -Infinity ? bestYearRow.year : null;
    const yearStart = Date.UTC(bestYear, 0, 1);
    const yearEnd = Date.UTC(bestYear + 1, 0, 1);
    const barsWithoutYear = series.bars.filter((b) => !(b.t >= yearStart && b.t < yearEnd));
    log(`floor ${floor} best year by total net R: ${bestYear} (${bestYearRow ? bestYearRow.totalNetR : "n/a"}R); bars left ${barsWithoutYear.length}`);
    const dropResult = await runOnce({
      symbol,
      inst,
      opts: { ...opts, cost: { broker: "exness-standard" } },
      entry: entryFor(barsWithoutYear),
      daily,
      label: `floor ${floor} drop ${bestYear}`,
    });
    const dropBestYear = {
      ...rowSummary(dropResult),
      removedYear: bestYear,
      removedYearTotalNetR: bestYearRow ? bestYearRow.totalNetR : null,
    };

    floors[`floor${floor}`] = {
      version,
      floor,
      targetR: opts.targetR,
      baseline,
      yearly,
      costStress: {
        spread: doubledSpread,
        exnessSpread,
        ...costStress,
      },
      dropBestYear,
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
    floors,
  };
  fs.writeFileSync(path.resolve(outPath), JSON.stringify(output, null, 2));
  console.log(`\n=== Round "${def.round}" — ${((Date.now() - startedAll) / 1000).toFixed(1)}s ===`);
  for (const f of Object.values(floors)) {
    console.log(
      `floor ${f.floor}: base n=${f.baseline.n} net=${f.baseline.expectancy}R t=${f.baseline.tStat} ` +
        `blocks=${f.baseline.positiveFolds}/3 ${f.baseline.pass ? "PASS" : "fail"}; ` +
        `cost x2 net=${f.costStress.expectancy}R t=${f.costStress.tStat}; ` +
        `drop ${f.dropBestYear.removedYear} net=${f.dropBestYear.expectancy}R t=${f.dropBestYear.tStat}`
    );
  }
  console.log(`wrote ${path.resolve(outPath)}`);
}

main().catch((err) => {
  console.error(err.stack || err.message);
  process.exitCode = 1;
});
