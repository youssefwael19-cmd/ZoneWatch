#!/usr/bin/env node
/**
 * Round 34 calm / stormy regime test on old data.
 *
 * Test only: no live rule or setting moves, sealed hold-out bars refused.
 * Regime on the same timeframe the rule trades:
 *   - ATR(14) at the signal bar i, compared with the median of ATR(14) over
 *     the 60 prior bars (i-60 .. i-1, strictly past bars, no lookahead).
 *   - calm = ATR(14)[i] < median; stormy = ATR(14)[i] > median; a tie is
 *     excluded from both variants.
 * Variant A takes signals only in calm bars; variant B only in stormy bars.
 * Everything else stays the same.
 *
 *   node scripts/regime-lab.js --register scripts/rounds/round34-nasdaq-calm-v1.json \
 *     --out scripts/rounds/round34-nasdaq-calm-v1-results.json [--register-only true]
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zw-regime-"));
process.env.STATE_DIR = dir;
process.env.CANDLE_HOLDOUT_CUT = process.env.CANDLE_HOLDOUT_CUT || "2026-12-10T00:00:00Z";
require("../server/stateDir").prepare({ dir, root: dir });

const brokerProfiles = require("../server/brokerprofiles");
const autozones = require("../server/autozones");
const signalsMod = require("../server/signals");
const strategies = require("../server/strategies");
const costsMod = require("../server/costs");
const settings = require("../server/settings");
const timeframes = require("../server/timeframes");
const candlesMod = require("../server/candles");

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
  if (row.n < minTrades) reasons.push(`${row.n} trades (needs ${minTrades})`);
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
      trades: MIN_TRADES,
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

function atrSeries(bars, period = 14) {
  const out = new Array(bars.length).fill(null);
  for (let i = 1; i < bars.length; i++) {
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
    out[i] = n ? sum / n : null;
  }
  return out;
}

function median(values) {
  const list = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (!list.length) return null;
  const mid = Math.floor(list.length / 2);
  return list.length % 2 ? list[mid] : (list[mid - 1] + list[mid]) / 2;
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

const LIVE_FALLBACK_COST = { NASDAQ: { spread: 1.5, slippage: 0.375 } };

function costModelFor(symbol, profile) {
  const row = brokerProfiles.spreadFor(profile, symbol);
  if (row && Number(row.units) > 0) {
    const spread = Number(row.units);
    return {
      spread,
      slippage: Number((spread * 0.25).toFixed(8)),
      commissionPerLot: 0,
      valuePerUnit: 1,
      profile,
    };
  }
  const fallback = LIVE_FALLBACK_COST[symbol];
  if (!fallback) throw new Error(`no Exness Standard cost for ${symbol}`);
  return {
    spread: fallback.spread,
    slippage: fallback.slippage,
    commissionPerLot: 0,
    valuePerUnit: 1,
    profile,
  };
}

/** Calm / stormy state at signal bar i from ATR(14) vs its 60 prior bars. */
function regimeAt(atr, i, cfg) {
  const period = Number(cfg.atrPeriod) || 14;
  const span = Number(cfg.medianBars) || 60;
  if (i < span + 1) return null;
  const current = atr[i];
  if (!(current > 0)) return null;
  const prior = [];
  for (let k = i - span; k <= i - 1; k++) {
    if (atr[k] > 0) prior.push(atr[k]);
  }
  if (prior.length < span) return null;
  const med = median(prior);
  if (!(med > 0)) return null;
  if (current < med) return "calm";
  if (current > med) return "stormy";
  return "tie";
}

/* --------------------------- zone base runner --------------------------- */

function runZone({ symbol, setup, bars, dailyBars, costModel, variant, regimeCfg }) {
  const plan = timeframes.plan("15m");
  plan.maxHoldBars = Math.ceil((168 * 60) / plan.minutes);
  const trading = settings.getTradingConfig();
  const exec = settings.getExecConfig();
  const decimals = 1;
  const htfBars = candlesMod.aggregateBars(bars, plan.htfMinutes * 60 * 1000);
  const htfTrendAt = trendLookup(htfBars, plan.htfMinutes * 60 * 1000);
  const dayBiasAt = biasLookup(dailyBars);
  const atr = atrSeries(bars, 14);
  const warmup = Math.max(plan.zoneWindow + 1, 210);
  const trades = [];
  const removed = { total: 0, byState: { calm: 0, stormy: 0, tie: 0 } };
  const n = bars.length;
  let i = warmup;
  while (i < n) {
    const bar = bars[i];
    if (!bar || !Number.isFinite(bar.c)) {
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
      requireHtf: trading.mtfFilter === true,
      minConfluence: 0,
      targetR: 1,
      at,
      barMs: plan.minutes * 60 * 1000,
    });
    if (!signal || !signal.confirmation || signal.confirmation.ok !== true) {
      i += 1;
      continue;
    }
    const thin = costsMod.thinStop({
      symbol,
      entry: signal.entry,
      stop: signal.stop,
      config: exec,
      multiple: costsMod.MIN_STOP_SPREAD_MULTIPLE,
    });
    if (thin.thin) {
      i += 1;
      continue;
    }
    const zoneLow = Number(signal.zone.low);
    const zoneHigh = Number(signal.zone.high);
    const limitPrice = signal.side === "BUY" ? zoneLow : zoneHigh;
    const pullback =
      signal.side === "BUY" ? limitPrice < Number(signal.price) : limitPrice > Number(signal.price);
    if (!(limitPrice > 0) || !pullback) {
      i += 1;
      continue;
    }
    if (variant) {
      const state = regimeAt(atr, i, regimeCfg);
      if (state !== variant) {
        removed.total += 1;
        if (state === "calm" || state === "stormy" || state === "tie") removed.byState[state] += 1;
        i = Math.max(i + plan.cooldownBars, i + 1);
        continue;
      }
    }
    const a = atrAt(bars, i, 14);
    if (!(a > 0)) {
      i += 1;
      continue;
    }
    const fillStop =
      signal.side === "BUY" ? zoneLow - a * 1.5 : zoneHigh + a * 1.5;
    const fillRisk = Math.abs(limitPrice - fillStop);
    if (!(fillRisk > 0)) {
      i += 1;
      continue;
    }
    const fillTarget =
      signal.side === "BUY"
        ? limitPrice + fillRisk
        : limitPrice - fillRisk;
    const horizon = Math.min(i + plan.maxHoldBars, n - 1);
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
    const result = strategies.resolve(
      bars,
      i,
      { side: signal.side, entry: limitPrice, stop: fillStop, target: fillTarget },
      n,
      costModel,
      { maxHoldBars: plan.maxHoldBars, limitEntry: true, entryBar: fill }
    );
    const expired = result.outcome === "open";
    trades.push({
      entryIndex: fill,
      signalIndex: i,
      at: new Date(bars[fill].t).toISOString(),
      side: signal.side,
      outcome: expired ? "expired" : result.outcome,
      r: expired ? 0 : result.r,
      grossR: expired ? 0 : result.grossR,
      risk: Number(fillRisk.toFixed(8)),
    });
    const held = Math.max(1, Number(result.bars) || 1);
    const after = expired ? fill + held : fill + held + 1;
    i = Math.max(after, i + plan.cooldownBars);
  }
  return { trades, removed };
}

/* ------------------------------ metrics ----------------------------- */

function blocksOf(trades, bars, warmup) {
  const foldFrom = warmup;
  const foldTo = bars.length;
  const blockSize = Math.max(1, Math.floor((foldTo - foldFrom) / BLOCKS));
  const buckets = Array.from({ length: BLOCKS }, () => []);
  for (const t of trades) {
    const k = Math.max(0, Math.min(BLOCKS - 1, Math.floor((t.entryIndex - foldFrom) / blockSize)));
    buckets[k].push(t.r);
  }
  const rows = buckets.map((vals, idx) => ({ fold: idx + 1, ...summarise(vals) }));
  return { rows, positiveFolds: rows.filter((b) => (b.expectancy || 0) > 0).length };
}

function metricsFor(trades, bars, warmup, minTrades = MIN_TRADES) {
  const values = trades.map((t) => t.r);
  const summary = summarise(values);
  const blocks = blocksOf(trades, bars, warmup);
  const row = { ...summary, blocks: blocks.rows, positiveFolds: blocks.positiveFolds };
  row.reasons = gateReasons(row, minTrades);
  row.pass = row.reasons.length === 0;
  return row;
}

function maxDrawdownR(trades) {
  let equity = 0;
  let peak = 0;
  let dd = 0;
  for (const t of trades) {
    equity += t.r;
    if (equity > peak) peak = equity;
    dd = Math.max(dd, peak - equity);
  }
  return Number(dd.toFixed(2));
}

/* ------------------------------- main ------------------------------- */

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.register) {
    console.error(
      "usage: node scripts/regime-lab.js --register <def.json> --out <out.json> [--register-only true]"
    );
    process.exitCode = 1;
    return;
  }
  const def = JSON.parse(fs.readFileSync(path.resolve(args.register), "utf-8"));
  const out = path.resolve(args.out || path.join(__dirname, "rounds", "round34-results.json"));
  const record = preRegister(def, out);
  if (args["register-only"] === "true") {
    console.log(JSON.stringify({ registeredAt: record.registeredAt, definitionHash: record.definitionHash }));
    return;
  }
  console.log(`Regime test registered: hash ${record.definitionHash.slice(0, 12)} at ${record.registeredAt}`);
  if (def.family !== "zone") throw new Error(`unsupported family ${def.family}`);
  const symbol = def.market;
  const barsAll = loadBars(def.dataFile);
  const dailyBars = loadBars(def.dailyFile);
  const costModel = costModelFor(symbol, "exness-standard");
  const variant = def.variant;
  const regimeCfg = def.regime;
  const warmup = Math.max(timeframes.plan("15m").zoneWindow + 1, 210);

  const result = {
    round: def.round,
    registration: record,
    market: symbol,
    variant,
    dataFile: def.dataFile,
    holdoutCut: new Date(CUT_MS).toISOString(),
    brokerProfile: "exness-standard",
    regime: regimeCfg,
    finishedAt: null,
  };

  function runOne(bars, warmupLocal) {
    const filtered = runZone({
      symbol,
      setup: def.setup,
      bars,
      dailyBars,
      costModel,
      variant,
      regimeCfg,
    });
    const baseline = runZone({
      symbol,
      setup: def.setup,
      bars,
      dailyBars,
      costModel,
      variant: null,
      regimeCfg,
    });
    const filteredRow = metricsFor(filtered.trades, bars, warmupLocal);
    filteredRow.removedSignals = filtered.removed.total;
    filteredRow.removedByState = filtered.removed.byState;
    filteredRow.maxDrawdownR = maxDrawdownR(filtered.trades);
    const baselineRow = metricsFor(baseline.trades, bars, warmupLocal);
    baselineRow.maxDrawdownR = maxDrawdownR(baseline.trades);
    return { filtered: filteredRow, baseline: baselineRow };
  }

  if (def.kind === "full") {
    const total = runOne(barsAll, warmup);
    result.baselineUnfiltered = total.baseline;
    result.variantResult = total.filtered;
    console.log(
      `${symbol} unfiltered n=${total.baseline.n} net=${total.baseline.expectancy}R t=${total.baseline.tStat} blocks=${total.baseline.positiveFolds}/3`
    );
    console.log(
      `${symbol} ${variant} n=${total.filtered.n} net=${total.filtered.expectancy}R t=${total.filtered.tStat} blocks=${total.filtered.positiveFolds}/3 removed=${total.filtered.removedSignals} ${total.filtered.pass ? "PASS" : "fail"} (${total.filtered.reasons.join("; ") || "pass"})`
    );
  } else if (def.kind === "halves") {
    const mid = (barsAll[0].t + barsAll[barsAll.length - 1].t) / 2;
    const earlyBars = barsAll.filter((b) => b.t < mid);
    const lateBars = barsAll.filter((b) => b.t >= mid);
    const early = runOne(earlyBars, warmup);
    const late = runOne(lateBars, warmup);
    result.splitAt = new Date(mid).toISOString();
    result.early = early;
    result.late = late;
    for (const [label, run] of [["early", early], ["late", late]]) {
      console.log(
        `${symbol} ${variant} ${label} unfiltered n=${run.baseline.n} net=${run.baseline.expectancy}R t=${run.baseline.tStat} | filtered n=${run.filtered.n} net=${run.filtered.expectancy}R t=${run.filtered.tStat} blocks=${run.filtered.positiveFolds}/3 removed=${run.filtered.removedSignals} ${run.filtered.pass ? "PASS" : "fail"} (${run.filtered.reasons.join("; ") || "pass"})`
      );
    }
  } else {
    throw new Error(`unknown kind ${def.kind}`);
  }
  result.finishedAt = new Date().toISOString();
  fs.writeFileSync(out, JSON.stringify(result, null, 2));
  console.log(`wrote ${out}`);
}

main();
