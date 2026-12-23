#!/usr/bin/env node
/**
 * Round O: trade management changes on top of Round L gold v1.
 *
 * Reads a pre-registered JSON file, writes an immutable registration record
 * before any test, then runs each registered version on the registered series
 * (gold-long 16-year HistData or the 2026 live-feed slice) with Exness Standard
 * costs only. Entry, stop floor 24 and the 07:00-21:00 UTC window stay fixed.
 * Only management changes: v1a moves the stop to break-even at +0.5R; v1b
 * banks half at +1R and lets the rest run to +2R.
 *
 * The sealed hold-out cut is applied before any bar reaches the lab.
 *
 *   node scripts/gold-v1-management-lab.js --register scripts/rounds/roundO-gold-v1-management.json --out /tmp/roundO-gold.json
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zw-gold-o-mgmt-"));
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
const ALLOWED_VERSION_KEYS = new Set([
  "liveRule",
  "minStopSpreads",
  "targetR",
  "hours",
  "breakevenAtR",
  "partialAtR",
  "limitEntry",
  "limitDepth",
  "wideStopAtr",
  "maxHoldHours",
  "note",
]);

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
    type: "zonewatch-gold-management-preregistration",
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
    throw new Error("Round O must use Exness Standard only");
  }
  const ideas = Array.isArray(def.ideas) ? def.ideas : [];
  if (ideas.length !== 1) throw new Error("Round O expects one idea");
  const idea = ideas[0];
  if (idea.family !== "live-rule") throw new Error("Round O must use family live-rule");
  if (JSON.stringify(idea.symbols) !== JSON.stringify(["XAUUSD"])) throw new Error("Round O is XAUUSD only");
  const dataFile = String(idea.dataFile || "");
  if (
    dataFile !== "research/gold-long/xauusd-15m.json" &&
    dataFile !== "research/gold-live-2026/xauusd-15m.json"
  ) {
    throw new Error("Round O may use only the 16-year gold series or the 2026 live gold slice");
  }
  const versions = idea.versions || {};
  const names = Object.keys(versions);
  if (!names.length) throw new Error("Round O needs at least one version");
  for (const name of names) {
    const v = versions[name];
    if (!v || typeof v !== "object") throw new Error(`version ${name} needs an options object`);
    for (const key of Object.keys(v)) {
      if (!ALLOWED_VERSION_KEYS.has(key)) throw new Error(`version ${name} has an extra option: ${key}`);
    }
    if (Number(v.minStopSpreads) !== 24) throw new Error(`version ${name} must keep minStopSpreads 24`);
    if (JSON.stringify(v.hours) !== JSON.stringify(HOURS_V1)) {
      throw new Error(`version ${name} must keep the 07:00-21:00 UTC window`);
    }
    if (v.liveRule === true && Number(v.targetR) !== 1 && !v.partialAtR) {
      throw new Error(`version ${name} keeps targetR 1 unless it sets a partial exit`);
    }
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
  const outcomeCounts = {};
  for (const t of result.trades || []) {
    outcomeCounts[t.outcome] = (outcomeCounts[t.outcome] || 0) + 1;
  }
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
    outcomeCounts,
  };
  row.reasons = gateReasons(row);
  row.pass = row.reasons.length === 0;
  return row;
}

function optionsFor(v) {
  const opts = {};
  for (const key of [
    "liveRule",
    "minStopSpreads",
    "targetR",
    "hours",
    "breakevenAtR",
    "partialAtR",
    "limitEntry",
    "limitDepth",
    "wideStopAtr",
    "maxHoldHours",
  ]) {
    if (v[key] !== undefined && v[key] !== null) opts[key] = v[key];
  }
  return opts;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.register) {
    console.error("usage: node scripts/gold-v1-management-lab.js --register <round.json> --out <file>");
    process.exitCode = 1;
    return;
  }
  const def = validateDefinition(JSON.parse(fs.readFileSync(path.resolve(args.register), "utf-8")));
  const outPath = args.out || path.join(os.tmpdir(), `gold-o-mgmt-${Date.now()}.json`);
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
  void exnessSpread;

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

  const startedAll = Date.now();
  const versionsOut = {};
  const names = Object.keys(idea.versions);
  for (const name of names) {
    const v = idea.versions[name];
    const started = Date.now();
    const result = await lab.evaluateMarket(symbol, inst.candleSymbol, "15m", {
      ...optionsFor(v),
      cost: { broker: "exness-standard" },
      entry,
      includeTrades: true,
      ...(daily && daily.bars ? { dailyBars: daily.bars, dailyInfo: daily.info } : {}),
    });
    const row = rowSummary(result);
    row.label = v.note || name;
    row.options = optionsFor(v);
    row.elapsedMs = Date.now() - started;
    versionsOut[name] = row;
    log(
      `${name}: n=${row.n} win=${row.winrate}% net=${row.expectancy}R total=${row.totalR}R ` +
        `t=${row.tStat} blocks=${row.positiveFolds}/${BLOCKS} ${row.pass ? "PASS" : "fail"} [${row.elapsedMs}ms]`
    );
  }

  // Internal consistency: the explicit live options (no liveRule shortcut) must
  // reproduce the plain live baseline trade for trade, so v1b starts from the
  // same entries as v1.
  if (versionsOut.baseline) {
    const explicit = await lab.evaluateMarket(symbol, inst.candleSymbol, "15m", {
      limitEntry: true,
      limitDepth: 0,
      wideStopAtr: 1.5,
      maxHoldHours: 168,
      minStopSpreads: 24,
      targetR: 1,
      hours: HOURS_V1,
      cost: { broker: "exness-standard" },
      entry,
      includeTrades: true,
      ...(daily && daily.bars ? { dailyBars: daily.bars, dailyInfo: daily.info } : {}),
    });
    const a = (await lab.evaluateMarket(symbol, inst.candleSymbol, "15m", {
      ...optionsFor(idea.versions.baseline),
      cost: { broker: "exness-standard" },
      entry,
      includeTrades: true,
      ...(daily && daily.bars ? { dailyBars: daily.bars, dailyInfo: daily.info } : {}),
    })).trades || [];
    const b = explicit.trades || [];
    if (a.length !== b.length || a.some((t, i) => t.at !== b[i].at || t.r !== b[i].r || t.outcome !== b[i].outcome)) {
      throw new Error("explicit baseline options do not match liveRule baseline trades");
    }
  }

  // Plain-baseline expected numbers from Round L v1, checked on the 16-year series.
  if (idea.dataFile === "research/gold-long/xauusd-15m.json" && versionsOut.baseline) {
    const b = versionsOut.baseline;
    if (b.n !== 276 || Math.abs(b.expectancy - 0.19) > 0.001 || Math.abs(b.tStat - 3.19) > 0.01 || b.positiveFolds !== 3) {
      throw new Error(`baseline does not match Round L v1 (n=${b.n}, net=${b.expectancy}, t=${b.tStat}, blocks=${b.positiveFolds}/3)`);
    }
  }

  const comparison = {};
  if (versionsOut.baseline) {
    for (const name of names) {
      if (name === "baseline") continue;
      const row = versionsOut[name];
      const b = versionsOut.baseline;
      const diff = {
        n: row.n - b.n,
        expectancy: Number((row.expectancy - b.expectancy).toFixed(3)),
        totalR: Number((row.totalR - b.totalR).toFixed(2)),
        tStat: Number((row.tStat - b.tStat).toFixed(2)),
        winrate: Number((row.winrate - b.winrate).toFixed(1)),
        positiveFolds: row.positiveFolds - b.positiveFolds,
      };
      const beatsBaseline =
        row.pass &&
        row.expectancy > b.expectancy &&
        row.tStat > b.tStat &&
        row.totalR > b.totalR &&
        row.positiveFolds >= b.positiveFolds;
      comparison[name] = { vsBaseline: diff, beatsBaseline };
      log(
        `${name} vs baseline: dNet=${diff.expectancy}R dTotal=${diff.totalR}R dT=${diff.tStat} ` +
          `dWin=${diff.winrate}% dBlocks=${diff.positiveFolds}; clear win=${beatsBaseline}`
      );
    }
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
    series: {
      bars: series.bars.length,
      firstBar: new Date(series.bars[0].t).toISOString(),
      lastBar: new Date(series.bars[series.bars.length - 1].t).toISOString(),
      provider: series.info.provider,
      dataFile: idea.dataFile,
    },
    versions: versionsOut,
    comparison,
  };
  fs.writeFileSync(path.resolve(outPath), JSON.stringify(output, null, 2));
  console.log(`\n=== Round "${def.round}" — ${((Date.now() - startedAll) / 1000).toFixed(1)}s ===`);
  for (const name of names) {
    const r = versionsOut[name];
    console.log(
      `${name.padEnd(9)} n=${r.n} win=${r.winrate}% net=${r.expectancy}R total=${r.totalR}R ` +
        `t=${r.tStat} blocks=${r.positiveFolds}/3 ${r.pass ? "PASS" : "fail"}`
    );
  }
  console.log(`wrote ${path.resolve(outPath)}`);
}

main().catch((err) => {
  console.error(err.stack || err.message);
  process.exitCode = 1;
});
