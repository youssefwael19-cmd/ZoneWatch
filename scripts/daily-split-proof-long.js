#!/usr/bin/env node
/**
 * Round 27 half-split proof check on longer daily history.
 * Runs the pre-registered daily trend pullback v2 rule on an early and a late
 * time half for each market separately. Old data only; every bar at or after
 * the hold-out cut is refused.
 *
 *   node scripts/daily-split-proof-long.js --register scripts/rounds/round27-daily-trend-pullback-v2-halves.json \
 *     --out scripts/rounds/round27-daily-trend-pullback-v2-halves-results.json [--register-only true]
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const MODULES = {
  "daily-trend-pullback": require("./daily-trend-pullback-lab"),
  "daily-rsi-reversion": require("./daily-rsi-reversion-lab"),
  "daily-momentum-breakout": require("./daily-momentum-lab"),
  "daily-pullback-confirm": require("./daily-pullback-confirm-lab"),
  "daily-ma-trend": require("./daily-ma-trend-lab"),
  "daily-weekly-trend": require("./daily-weekly-trend-lab"),
  "daily-ma-trend-vol": require("./daily-ma-trend-vol-lab"),
  "daily-ma-trend-trail": require("./daily-ma-trend-trail-lab"),
  "daily-ma-trend-trail-btc": require("./daily-ma-trend-trail-btc-lab"),
  "daily-turtle-channel": require("./daily-turtle-channel-lab"),
  "daily-range-expansion": require("./daily-range-expansion-lab"),
  "daily-breakout-50": require("./daily-breakout-50-lab"),
  "daily-breakout-trail": require("./daily-breakout-trail-lab"),
  "daily-turtle-70": require("./daily-turtle-70-lab"),
  "daily-pullback-3down": require("./daily-pullback-3down-lab"),
  "daily-golden-cross": require("./daily-golden-cross-lab"),
  "daily-inside-breakout": require("./daily-inside-breakout-lab"),
  "daily-ts-momentum": require("./daily-ts-momentum-lab"),
  "daily-ts-momentum-long": require("./daily-ts-momentum-long-lab"),
  "daily-ma-trend-long": require("./daily-ma-trend-long-lab"),
  "daily-breakout-trail-long": require("./daily-breakout-trail-long-lab"),
};
const defaultModule = MODULES["daily-trend-pullback"];

const ROOT = path.resolve(__dirname, "..");
const CUT_MS = Date.parse("2026-12-10T00:00:00Z");
const BLOCKS = 3;
const MIN_TRADES = 100;
const MIN_EXPECTANCY = 0.08;
const MIN_TSTAT = 2;
const MIN_POSITIVE_FOLDS = 2;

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
  if (!n) return { n: 0, winrate: null, totalR: 0, expectancy: null, tStat: null };
  const wins = values.filter((r) => r > 0).length;
  const totalR = values.reduce((a, b) => a + b, 0);
  return {
    n,
    winrate: Number(((wins / n) * 100).toFixed(1)),
    totalR: Number(totalR.toFixed(2)),
    expectancy: Number((totalR / n).toFixed(3)),
    tStat: tStat(values),
  };
}

function gateReasons(row, minTrades = MIN_TRADES) {
  const reasons = [];
  if (minTrades > 0 && row.n < minTrades) reasons.push(`${row.n} trades (needs ${minTrades})`);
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

function preRegister(def, outPath) {
  const recordPath = outPath.replace(/\.json$/i, "") + ".preregistration.json";
  const hash = hashOf(def);
  const record = {
    type: "zonewatch-lab-preregistration",
    round: def.round,
    registeredAt: new Date().toISOString(),
    definitionHash: hash,
    gate: {
      trades: Number.isFinite(def.halvesMinTrades) ? def.halvesMinTrades : MIN_TRADES,
      fullTrades: MIN_TRADES,
      expectancy: MIN_EXPECTANCY,
      tStat: MIN_TSTAT,
      positiveFolds: MIN_POSITIVE_FOLDS,
      blocks: BLOCKS,
    },
    brokerProfiles: ["exness-standard"],
    holdoutStart: new Date(CUT_MS).toISOString(),
    definition: def,
  };
  if (fs.existsSync(recordPath)) {
    let existing = null;
    try {
      existing = JSON.parse(fs.readFileSync(recordPath, "utf-8"));
    } catch {}
    if (!existing || existing.definitionHash !== hash) {
      throw new Error(`definition changed after registration (${recordPath})`);
    }
    return existing;
  }
  fs.mkdirSync(path.dirname(path.resolve(recordPath)), { recursive: true });
  fs.writeFileSync(recordPath, JSON.stringify(record, null, 2));
  return record;
}

function loadBars(dataFile) {
  const raw = JSON.parse(fs.readFileSync(path.resolve(ROOT, dataFile), "utf-8"));
  const list = Array.isArray(raw) ? raw : raw.bars;
  if (!Array.isArray(list) || !list.length) throw new Error(`${dataFile} has no bars`);
  let prev = -Infinity;
  const bars = [];
  for (const b of list) {
    const t = Number(b && b.t);
    if (!Number.isFinite(t)) throw new Error(`${dataFile}: bad bar timestamp`);
    if (t <= prev) throw new Error(`${dataFile}: bars are not strictly sorted and unique`);
    if (t >= CUT_MS) throw new Error(`${dataFile}: bar at or after the hold-out cut`);
    prev = t;
    bars.push({ t, o: Number(b.o), h: Number(b.h), l: Number(b.l), c: Number(b.c) });
  }
  return bars;
}

function runHalf(mod, symbol, bars, rule, costModel, label, minTrades = MIN_TRADES) {
  const atr = mod.atrSeries(bars, rule.atrPeriod);
  const sim = mod.walkMarket({ symbol, bars, atr, costModel, timeframe: "1d", rule });
  const trades = sim.trades.map((t) => ({ ...t, symbol }));
  const values = trades.map((t) => t.r);
  const foldFrom = mod.WARMUP;
  const blockSize = Math.max(1, Math.floor((bars.length - foldFrom) / BLOCKS));
  const blocks = Array.from({ length: BLOCKS }, () => []);
  for (const t of trades) {
    const k = Math.max(0, Math.min(BLOCKS - 1, Math.floor((t.entryIndex - foldFrom) / blockSize)));
    blocks[k].push(t.r);
  }
  const blockRows = blocks.map((vals, idx) => ({ fold: idx + 1, ...summarise(vals) }));
  const positiveFolds = blockRows.filter((b) => (b.expectancy || 0) > 0).length;
  const summary = summarise(values);
  const gross = summarise(trades.map((t) => t.grossR));
  const avgCostR = trades.length
    ? Number((trades.reduce((a, t) => a + (Number(t.totalCostR) || 0), 0) / trades.length).toFixed(4))
    : null;
  const row = {
    label,
    symbol,
    timeframe: "1d",
    ...summary,
    grossExpectancy: gross.expectancy,
    avgCostR,
    blocks: blockRows,
    positiveFolds,
    stats: sim.stats,
    from: new Date(bars[0].t).toISOString(),
    to: new Date(bars[bars.length - 1].t).toISOString(),
    bars: bars.length,
  };
  row.reasons = gateReasons(row, minTrades);
  row.pass = row.reasons.length === 0;
  return row;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.register) {
    console.error("usage: node scripts/daily-split-proof-long.js --register <def.json> --out <out.json>");
    process.exitCode = 1;
    return;
  }
  const def = JSON.parse(fs.readFileSync(path.resolve(args.register), "utf-8"));
  const out = path.resolve(
    args.out || path.join(__dirname, "rounds", "round27-daily-trend-pullback-v2-halves-results.json")
  );
  const record = preRegister(def, out);
  if (args["register-only"] === "true") {
    console.log(JSON.stringify({ registeredAt: record.registeredAt, definitionHash: record.definitionHash }));
    return;
  }
  console.log(`Half-split proof registered: hash ${record.definitionHash.slice(0, 12)} at ${record.registeredAt}`);
  const mod = MODULES[def.family] || defaultModule;
  const rule = mod.RULES[def.ruleVersion || "v2"];
  if (!rule) throw new Error(`unknown rule version ${def.ruleVersion}`);
  const halvesMinTrades = Number.isFinite(def.halvesMinTrades) ? def.halvesMinTrades : MIN_TRADES;
  const markets = {};
  for (const [symbol, cfg] of Object.entries(def.markets)) {
    const bars = loadBars(cfg.dataFile);
    const mid = (bars[0].t + bars[bars.length - 1].t) / 2;
    const early = bars.filter((b) => b.t < mid);
    const late = bars.filter((b) => b.t >= mid);
    const costModel = mod.costModelFor(symbol, "exness-standard");
    if (!costModel) throw new Error(`no Exness Standard cost for ${symbol}`);
    const earlyRow = runHalf(mod, symbol, early, rule, costModel, "early", halvesMinTrades);
    const lateRow = runHalf(mod, symbol, late, rule, costModel, "late", halvesMinTrades);
    markets[symbol] = {
      dataFile: cfg.dataFile,
      splitAt: new Date(mid).toISOString(),
      early: earlyRow,
      late: lateRow,
      costModel,
    };
    for (const row of [earlyRow, lateRow]) {
      console.log(
        `${symbol} ${row.label.padEnd(5)} ${row.from.slice(0, 10)}..${row.to.slice(0, 10)} n=${row.n} ` +
          `net=${row.expectancy}R t=${row.tStat} blocks=${row.positiveFolds}/3 ` +
          `${row.pass ? "PASS" : "fail"} (${row.reasons.join("; ") || "pass"})`
      );
    }
  }
  const result = {
    round: def.round,
    registration: record,
    family: def.family || "daily-trend-pullback",
    rule: def.rule,
    timeframe: "1d",
    holdoutCut: new Date(CUT_MS).toISOString(),
    split: def.split,
    halvesMinTrades,
    gate: record.gate,
    brokerProfiles: ["exness-standard"],
    markets,
    finishedAt: new Date().toISOString(),
  };
  fs.writeFileSync(out, JSON.stringify(result, null, 2));
  console.log(`wrote ${out}`);
}

main();
