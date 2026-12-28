/**
 * Daily-rule lab measurements.
 *
 * Each live daily rule is measured by its own research module and its own old
 * daily series. Nothing here uses the 15-minute zone plan, and nothing here
 * changes a live rule, size, risk setting or trading path.
 *
 * Families:
 *   XAUUSD  daily-ma-trend-v2          scripts/daily-ma-trend-lab.js helpers
 *   BTCUSD  daily-breakout-trail-v1    scripts/daily-breakout-trail-lab.js
 *   NASDAQ  nasdaq-daily-momentum-300-v1
 *                                      scripts/daily-ts-momentum-long-lab.js
 */
const fs = require("fs");
const path = require("path");

const liverule = require("./liverule");
const goldMod = require("../scripts/daily-ma-trend-lab");
const btcMod = require("../scripts/daily-breakout-trail-lab");
const nasdaqMod = require("../scripts/daily-ts-momentum-long-lab");

const ROOT = path.resolve(__dirname, "..");
const CUT_MS = Date.parse("2026-12-10T00:00:00Z");
const PROFILE = "exness-standard";
const CHECKS = Object.freeze({
  version: "lab-checks-v1",
  coinFlipRuns: 1000,
  sensitivityRuns: 100,
  sensitivityStepPct: 20,
  drawdownMultiple: 1.5,
});
const MIN_TRADES = 100;
const MIN_EXPECTANCY = 0.08;
const MIN_TSTAT = 2;
const MIN_POSITIVE_FOLDS = 2;
const BLOCKS = 3;
// Seeds are fixed so a re-run of the same rule and data gives the same checks.
const SEEDS = Object.freeze({
  XAUUSD: { coin: 20261231, sensitivity: 20261232 },
  BTCUSD: { coin: 20261233, sensitivity: 20261234 },
  NASDAQ: { coin: 20261228, sensitivity: 20261229 },
});

const DATA_FILES = Object.freeze({
  XAUUSD: "research/gold-long/xauusd-1d-2000-2026.json",
  BTCUSD: "research/btc-long/btcusd-1d-2011-2026.json",
  NASDAQ: "research/nasdaq-long/ndx-1d-1985-2026.json",
});
const FAMILIES = Object.freeze({
  XAUUSD: "daily-ma-trend",
  BTCUSD: "daily-breakout-trail",
  NASDAQ: "daily-ts-momentum",
});
const PARAMETERS = Object.freeze({
  XAUUSD: [
    "maPeriod",
    "slopeLookback",
    "atrPeriod",
    "stopAtr",
    "minStopSpreads",
    "targetR",
    "maxHoldBars",
    "breakEvenAtR",
  ],
  BTCUSD: [
    "lookback",
    "maPeriod",
    "atrPeriod",
    "stopAtr",
    "trailAtr",
    "minStopSpreads",
    "maxHoldBars",
  ],
  NASDAQ: ["lookback", "atrPeriod", "stopAtr", "trailAtr", "minStopSpreads"],
});

const infoCache = new Map();
const barsCache = new Map();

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

function mulberry32(seed) {
  let a = Number(seed) >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function loadBars(symbol) {
  if (barsCache.has(symbol)) return barsCache.get(symbol);
  const rel = DATA_FILES[symbol];
  if (!rel) throw new Error(`${symbol}: no daily-rule data file`);
  const file = path.resolve(ROOT, rel);
  const raw = JSON.parse(fs.readFileSync(file, "utf-8"));
  const list = Array.isArray(raw) ? raw : raw && Array.isArray(raw.bars) ? raw.bars : null;
  if (!list || !list.length) throw new Error(`${rel} has no bars`);
  let prev = -Infinity;
  const bars = [];
  for (const b of list) {
    const t = Number(b && b.t);
    if (!Number.isFinite(t)) throw new Error(`${rel}: bad bar timestamp`);
    if (t <= prev) throw new Error(`${rel}: bars are not strictly sorted and unique`);
    if (t >= CUT_MS) throw new Error(`${rel}: bar at or after the hold-out cut`);
    prev = t;
    bars.push({ t, o: Number(b.o), h: Number(b.h), l: Number(b.l), c: Number(b.c) });
  }
  barsCache.set(symbol, bars);
  return bars;
}

function settingsFor(symbol) {
  const live = liverule.liveRuleFor(symbol);
  if (!live || !live.daily) throw new Error(`${symbol}: no live daily rule`);
  const d = live.daily;
  const out = {
    id: d.id,
    maPeriod: d.maPeriod,
    slopeLookback: d.slopeLookback,
    atrPeriod: d.atrPeriod,
    stopAtr: d.stopAtr,
    minStopSpreads: d.minStopSpreads,
    targetR: d.targetR,
    maxHoldBars: d.maxHoldBars,
    lookback: d.lookback,
    trailAtr: d.trailAtr,
    trailMinSpreads: d.trailMinSpreads,
    longOnly: d.longOnly,
    breakEvenAtR: d.breakEvenAtR,
    breakEvenSpread: d.breakEvenSpread,
    breakEvenSlippage: d.breakEvenSlippage,
  };
  for (const key of Object.keys(out)) {
    if (out[key] === undefined) delete out[key];
  }
  return out;
}

function costFor(symbol) {
  if (symbol === "XAUUSD") return goldMod.costModelFor(symbol, PROFILE);
  if (symbol === "BTCUSD") return btcMod.costModelFor(symbol, PROFILE);
  if (symbol === "NASDAQ") return nasdaqMod.costModelFor(symbol, PROFILE);
  return null;
}

/** Quick identity for persistence: live daily settings and the daily data file. */
function infoFor(symbol) {
  if (infoCache.has(symbol)) return infoCache.get(symbol);
  const settings = settingsFor(symbol);
  const rel = DATA_FILES[symbol];
  if (!rel) throw new Error(`${symbol}: no daily-rule data file`);
  const file = path.resolve(ROOT, rel);
  const stat = fs.statSync(file);
  const bars = loadBars(symbol);
  const info = {
    symbol,
    family: FAMILIES[symbol],
    ruleId: settings.id,
    settings,
    timeframe: "1d",
    dataFile: rel,
    dataStart: new Date(bars[0].t).toISOString(),
    dataEnd: new Date(bars[bars.length - 1].t).toISOString(),
    bars: bars.length,
    costModel: costFor(symbol),
    signature: JSON.stringify({
      ruleId: settings.id,
      settings,
      family: FAMILIES[symbol],
      dataFile: rel,
      dataSize: stat.size,
      dataStart: bars[0].t,
      dataEnd: bars[bars.length - 1].t,
      bars: bars.length,
    }),
  };
  infoCache.set(symbol, info);
  return info;
}

function blocksOf(trades, bars) {
  const warmup = 210;
  const blockSize = Math.max(1, Math.floor((bars.length - warmup) / BLOCKS));
  const buckets = Array.from({ length: BLOCKS }, () => []);
  for (const t of trades) {
    const k = Math.max(0, Math.min(BLOCKS - 1, Math.floor((t.entryIndex - warmup) / blockSize)));
    buckets[k].push(t.r);
  }
  return buckets.map((values, idx) => ({ fold: idx + 1, ...summarise(values), tStat: tStat(values) }));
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

/** Resolve one gold entry for a chosen side (used by real walk and coin flip). */
function resolveGoldEntry({ bars, entryIdx, side, risk, rule, costModel, maxHoldBars }) {
  const entry = Number(bars[entryIdx].o);
  if (!(entry > 0) || !(risk > 0)) return null;
  const buy = side === "BUY";
  const spread = Number(costModel.spread) || 0;
  const half = spread / 2;
  const slip = Math.min(Number(costModel.slippage) || 0, risk * 0.25);
  const entryFill = buy ? entry + half + slip : entry - half - slip;
  const stop0 = buy ? entry - risk : entry + risk;
  const targetR = Number(rule.targetR) > 0 ? Number(rule.targetR) : 2;
  const target = buy ? entry + risk * targetR : entry - risk * targetR;
  const beAtR = Number(rule.breakEvenAtR) || 0;
  const beSpread =
    Number.isFinite(Number(rule.breakEvenSpread)) && Number(rule.breakEvenSpread) >= 0
      ? Number(rule.breakEvenSpread)
      : spread;
  const beSlip =
    Number.isFinite(Number(rule.breakEvenSlippage)) && Number(rule.breakEvenSlippage) >= 0
      ? Number(rule.breakEvenSlippage)
      : Number(costModel.slippage) || 0;
  const beBuffer = beSpread + 2 * beSlip;
  const beLevel = buy ? entry + beBuffer : entry - beBuffer;
  const maxHold = Math.max(1, Number(maxHoldBars) || Number(rule.maxHoldBars) || 20);
  const lastIdx = Math.min(bars.length - 1, entryIdx + maxHold - 1);
  let stop = stop0;
  let beMoved = false;
  let exitIdx = lastIdx;
  let exitFill = null;
  let grossExit = null;
  let outcome = "time";
  for (let j = entryIdx; j <= lastIdx; j++) {
    const b = bars[j];
    const hitStop = buy ? Number(b.l) <= stop : Number(b.h) >= stop;
    const hitTarget = buy ? Number(b.h) >= target : Number(b.l) <= target;
    if (hitStop) {
      const gapped = buy ? Number(b.o) <= stop : Number(b.o) >= stop;
      const base = gapped ? Number(b.o) : stop;
      exitFill = buy
        ? gapped
          ? base - half
          : base - half - slip
        : gapped
          ? base + half
          : base + half + slip;
      grossExit = base;
      exitIdx = j;
      outcome = base > entry === buy ? "trail-win" : "trail-loss";
      break;
    }
    if (hitTarget) {
      exitFill = buy ? target - half : target + half;
      grossExit = target;
      exitIdx = j;
      outcome = "win";
      break;
    }
    if (j === lastIdx) {
      exitFill = buy ? Number(b.c) - half : Number(b.c) + half;
      grossExit = Number(b.c);
      exitIdx = j;
      outcome = "time";
      if (beAtR > 0 && !beMoved) {
        const trig = buy
          ? Number(b.c) >= entry + risk * beAtR
          : Number(b.c) <= entry - risk * beAtR;
        if (trig) {
          // Counted as a break-even move even though the time exit closes the
          // trade; this is the same count the Round 31 test reported.
          beMoved = true;
        }
      }
      break;
    }
    if (beAtR > 0 && !beMoved) {
      const trig = buy
        ? Number(b.c) >= entry + risk * beAtR
        : Number(b.c) <= entry - risk * beAtR;
      if (trig) {
        beMoved = true;
        stop = buy ? Math.max(stop, beLevel) : Math.min(stop, beLevel);
      }
    }
  }
  if (exitFill == null) return null;
  const r = Number((((buy ? exitFill - entryFill : entryFill - exitFill) / risk)).toFixed(3));
  const grossR = Number((((buy ? grossExit - entry : entry - grossExit) / risk)).toFixed(3));
  return {
    entry,
    entryFill,
    stop0,
    target,
    risk,
    exitFill,
    grossExit,
    exitIdx,
    outcome,
    r,
    grossR,
    beMoved,
  };
}

function walkGold({ bars, atr, costModel, rule }) {
  const closes = bars.map((b) => Number(b.c));
  const sma = goldMod.smaSeries(closes, Number(rule.maPeriod) || 200);
  const n = bars.length;
  const trades = [];
  let nextAllowed = goldMod.WARMUP;
  const stats = { signalsSeen: 0, movedToBreakEven: 0 };
  const maxHoldBars = Number(rule.maxHoldBars) || 20;
  for (let i = Math.max(goldMod.WARMUP, Number(rule.maPeriod) || 200); i < n - maxHoldBars - 2; i++) {
    if (i < nextAllowed) continue;
    const a = atr[i];
    if (!(a > 0) || !Number.isFinite(sma[i])) continue;
    const cl = closes[i];
    const slopeOk =
      !rule.slopeLookback ||
      (Number.isFinite(sma[i - rule.slopeLookback]) &&
        (cl > sma[i]
          ? sma[i] > sma[i - rule.slopeLookback]
          : sma[i] < sma[i - rule.slopeLookback]));
    const side = slopeOk ? (cl > sma[i] ? "BUY" : cl < sma[i] ? "SELL" : null) : null;
    if (!side) continue;
    stats.signalsSeen += 1;
    const entryIdx = i + 1;
    const entry = Number(bars[entryIdx].o);
    if (!(entry > 0)) continue;
    const risk = Math.max(
      (Number(rule.stopAtr) || 2) * a,
      (Number(rule.minStopSpreads) || 4) * costModel.spread
    );
    if (!(risk > 0)) continue;
    const resolved = resolveGoldEntry({
      bars,
      entryIdx,
      side,
      risk,
      rule,
      costModel,
      maxHoldBars,
    });
    if (!resolved) continue;
    if (resolved.beMoved) stats.movedToBreakEven += 1;
    const barsHeld = Math.max(1, resolved.exitIdx - entryIdx + 1);
    trades.push({
      entryIndex: entryIdx,
      exitIndex: resolved.exitIdx,
      at: new Date(bars[entryIdx].t).toISOString(),
      side,
      entry: Number(resolved.entry.toFixed(8)),
      stop: Number(resolved.stop0.toFixed(8)),
      target: Number(resolved.target.toFixed(8)),
      risk: Number(resolved.risk.toFixed(8)),
      outcome: resolved.outcome,
      r: resolved.r,
      grossR: resolved.grossR,
      bars: barsHeld,
      spreadR: Number((costModel.spread / risk).toFixed(4)),
      commissionR: 0,
      totalCostR: Number((resolved.grossR - resolved.r).toFixed(4)),
      setup: {
        sma200: Number(sma[i].toFixed(8)),
        atr: Number(a.toFixed(8)),
      },
    });
    nextAllowed = Math.max(resolved.exitIdx + 1, entryIdx + 1);
  }
  return { trades, stats };
}

function runRule(symbol, settings, bars, costModel) {
  if (symbol === "XAUUSD") {
    const atr = goldMod.atrSeries(bars, Number(settings.atrPeriod) || 14);
    return walkGold({ bars, atr, costModel, rule: settings });
  }
  if (symbol === "BTCUSD") {
    const atr = btcMod.atrSeries(bars, Number(settings.atrPeriod) || 14);
    return btcMod.walkMarket({
      symbol,
      bars,
      atr,
      costModel,
      timeframe: "1d",
      rule: settings,
    });
  }
  if (symbol === "NASDAQ") {
    const atr = nasdaqMod.atrSeries(bars, Number(settings.atrPeriod) || 14);
    return nasdaqMod.walkMarket({
      symbol,
      bars,
      atr,
      costModel,
      timeframe: "1d",
      rule: settings,
    });
  }
  throw new Error(`${symbol}: no daily-rule engine`);
}

function rowFor(symbol, settings, bars, costModel) {
  const sim = runRule(symbol, settings, bars, costModel);
  const trades = sim.trades || [];
  const values = trades.map((t) => t.r);
  const oos = summarise(values);
  const blocks = blocksOf(trades, bars);
  const positiveFolds = blocks.filter((b) => (b.expectancy || 0) > 0).length;
  const grossValues = trades.map((t) => Number(t.grossR) || 0);
  const row = {
    n: oos.n,
    winrate: oos.winrate,
    totalR: oos.totalR,
    expectancy: oos.expectancy,
    tStat: tStat(values),
    positiveFolds,
    blocks,
    stats: sim.stats || {},
    gross: summarise(grossValues),
    avgCostR: trades.length
      ? Number(
          (trades.reduce((a, t) => a + (Number(t.totalCostR) || 0), 0) / trades.length).toFixed(4)
        )
      : null,
    worstDrawdownR: worstDrawdownR(trades),
  };
  row.reasons = gateReasons(row);
  row.pass = row.reasons.length === 0;
  return { row, trades };
}

function checkMeta({ ruleId, settings, bars, trades, ranAt }) {
  return {
    engine: "daily-rule-backtest",
    ruleId,
    timeframe: "1d",
    settings: { ...settings },
    trades: trades.length,
    tradeCount: trades.length,
    dataStart: new Date(bars[0].t).toISOString(),
    dataEnd: new Date(bars[bars.length - 1].t).toISOString(),
    bars: bars.length,
    ranAt,
  };
}

/** Random side at the same entry time, same stop distance, target and costs. */
function coinFlipOutcome({ symbol, bars, trade, side, rule, costModel }) {
  if (symbol === "XAUUSD") {
    const resolved = resolveGoldEntry({
      bars,
      entryIdx: trade.entryIndex,
      side,
      risk: trade.risk,
      rule,
      costModel,
      maxHoldBars: Number(rule.maxHoldBars) || 20,
    });
    return resolved ? resolved.r : 0;
  }
  // BTCUSD and NASDAQ: same trail mechanics, same risk and same holding window.
  const entryIdx = Number(trade.entryIndex);
  const exitIdx = Number(trade.exitIndex);
  const risk = Number(trade.risk);
  const atr = Number(trade.setup && trade.setup.atr);
  const spread = Number(costModel.spread) || 0;
  const half = spread / 2;
  const trailDist =
    Number(rule.trailAtr) > 0
      ? Math.max(
          Number(rule.trailAtr) * atr,
          symbol === "NASDAQ" ? Number(rule.minStopSpreads) * spread : 0
        )
      : 0;
  const buy = side === "BUY";
  const base = Number(bars[entryIdx].o);
  const slip = Math.min(Number(costModel.slippage) || 0, risk * 0.25);
  const entryFill = buy ? base + half + slip : base - half - slip;
  let stop = buy ? base - risk : base + risk;
  let bestClose = base;
  let exitBase = Number(bars[exitIdx].c);
  let outcome = "hold";
  for (let b = entryIdx; b <= exitIdx; b++) {
    const bar = bars[b];
    const hit = buy ? Number(bar.l) <= stop : Number(bar.h) >= stop;
    if (hit) {
      const gapped = buy ? Number(bar.o) <= stop : Number(bar.o) >= stop;
      exitBase = gapped ? Number(bar.o) : stop;
      outcome = (exitBase > base) === buy ? "trail-win" : "trail-loss";
      break;
    }
    if (b === exitIdx) {
      exitBase = Number(bar.c);
      outcome = "regime";
      break;
    }
    const c = Number(bar.c);
    bestClose = buy ? Math.max(bestClose, c) : Math.min(bestClose, c);
    stop = buy
      ? Math.max(stop, bestClose - trailDist)
      : Math.min(stop, bestClose + trailDist);
  }
  const exitFill = buy ? exitBase - half - slip : exitBase + half + slip;
  const netR = buy ? (exitFill - entryFill) / risk : (entryFill - exitFill) / risk;
  return { r: Number(netR.toFixed(3)), outcome };
}

function coinFlipCheck({ symbol, bars, trades, rule, costModel, realRow, seed, registrationId, registeredAt, settings, ranAt }) {
  const outcomes = [];
  for (const trade of trades || []) {
    const entryIdx = Number(trade.entryIndex);
    if (!(entryIdx >= 0) || !bars[entryIdx]) continue;
    const buy = coinFlipOutcome({ symbol, bars, trade, side: "BUY", rule, costModel });
    const sell = coinFlipOutcome({ symbol, bars, trade, side: "SELL", rule, costModel });
    outcomes.push({
      buy: typeof buy === "number" ? buy : Number(buy && buy.r) || 0,
      sell: typeof sell === "number" ? sell : Number(sell && sell.r) || 0,
    });
  }
  const realNetR = realRow.expectancy == null ? null : Number(realRow.expectancy);
  const realT = realRow.tStat == null ? null : Number(realRow.tStat);
  const meta = checkMeta({ ruleId: settings.id, settings, bars, trades: trades || [], ranAt });
  if (!outcomes.length) {
    return {
      registrationId,
      registeredAt,
      ...meta,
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
  for (let run = 0; run < CHECKS.coinFlipRuns; run++) {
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
    registeredAt,
    ...meta,
    runs: CHECKS.coinFlipRuns,
    tradesPerRun: outcomes.length,
    seed,
    realNetR,
    realTStat: realT,
    randomMeanNetR: Number((sumNet / CHECKS.coinFlipRuns).toFixed(4)),
    randomMeanTStat: tCount ? Number((sumT / tCount).toFixed(2)) : null,
    matchOrBeatNetR: matchR,
    matchOrBeatTStat: realT == null ? null : matchT,
    matchOrBeatBoth: realT == null ? null : matchBoth,
  };
}

function perturbRule(symbol, rule, rng, stepPct) {
  const out = { ...rule };
  const low = 1 - stepPct / 100;
  const high = 1 + stepPct / 100;
  const moved = {};
  for (const key of PARAMETERS[symbol] || []) {
    const original = Number(rule[key]);
    if (!Number.isFinite(original) || original === 0) continue;
    const factor = low + rng() * (high - low);
    let value = original * factor;
    if (["lookback", "atrPeriod", "maPeriod", "slopeLookback", "maxHoldBars"].includes(key)) {
      const floor = key === "atrPeriod" ? 2 : 1;
      value = Math.max(floor, Math.round(value));
    } else {
      value = Number(Math.max(0.1, value).toFixed(4));
    }
    out[key] = value;
    moved[key] = { from: original, to: value };
  }
  return { rule: out, moved };
}

function sensitivityCheck({ symbol, bars, baseline, trades, rule, costModel, seed, registrationId, registeredAt, settings, ranAt }) {
  const rng = mulberry32(seed);
  const nets = [];
  const tstats = [];
  let aboveGate = 0;
  let aboveGateAndT = 0;
  let noTrades = 0;
  let worstNetR = null;
  let worstTStat = null;
  let worstRun = null;
  let movedKeys = [];
  const stepPct = CHECKS.sensitivityStepPct;
  for (let run = 0; run < CHECKS.sensitivityRuns; run++) {
    const p = perturbRule(symbol, rule, rng, stepPct);
    if (!movedKeys.length) movedKeys = Object.keys(p.moved);
    const result = rowFor(symbol, p.rule, bars, costModel);
    if (!result.row.n) {
      noTrades += 1;
      continue;
    }
    const net = result.row.expectancy;
    const ts = result.row.tStat;
    nets.push(net);
    if (ts != null) tstats.push(ts);
    if (net > MIN_EXPECTANCY) aboveGate += 1;
    if (net > MIN_EXPECTANCY && ts != null && ts >= MIN_TSTAT) aboveGateAndT += 1;
    if (worstNetR == null || net < worstNetR) {
      worstNetR = net;
      worstRun = {
        run: run + 1,
        expectancy: net,
        tStat: ts,
        positiveFolds: result.row.positiveFolds,
        trades: result.row.n,
        rule: p.rule,
      };
    }
    if (worstTStat == null || (ts != null && ts < worstTStat)) worstTStat = ts;
  }
  const meta = checkMeta({ ruleId: settings.id, settings, bars, trades: trades || [], ranAt });
  return {
    registrationId,
    registeredAt,
    ...meta,
    runs: CHECKS.sensitivityRuns,
    rangePct: stepPct,
    seed,
    parameters: movedKeys,
    baselineNetR: baseline.expectancy,
    baselineTStat: baseline.tStat,
    worstNetR,
    worstTStat,
    meanNetR: nets.length ? Number(mean(nets).toFixed(4)) : null,
    aboveGate,
    aboveGateAndTStat: aboveGateAndT,
    runsWithNoTrades: noTrades,
    worstRun,
  };
}

function killSwitchCheck({ symbol, bars, trades, rule, settings, seed, registrationId, registeredAt, ranAt, riskPct }) {
  const dd = worstDrawdownR(trades || []);
  const multiple = CHECKS.drawdownMultiple;
  const meta = checkMeta({ ruleId: settings.id, settings, bars, trades: trades || [], ranAt });
  return {
    registrationId,
    registeredAt,
    ...meta,
    seed,
    worstDrawdownR: dd,
    riskPct,
    thresholdMultiple: multiple,
    worstDrawdownPct: Number((dd * riskPct).toFixed(3)),
    thresholdPct: Number((dd * riskPct * multiple).toFixed(3)),
  };
}

/** Run the rule's own backtest and all three checks with current live settings. */
function evaluate(symbol, { riskPct = 0.5, preregister = null } = {}) {
  const info = infoFor(symbol);
  const settings = info.settings;
  const bars = loadBars(symbol);
  const costModel = info.costModel;
  if (!costModel) throw new Error(`${symbol}: no ${PROFILE} cost model`);
  const base = rowFor(symbol, settings, bars, costModel);
  const trades = base.trades;
  const row = base.row;
  const seeds = SEEDS[symbol] || { coin: 20261231, sensitivity: 20261232 };
  const reg = (test, seed, params) =>
    preregister
      ? preregister({
          symbol,
          test,
          timeframe: "1d",
          ruleId: settings.id,
          seed,
          params,
          settings: { ...settings },
          engine: "daily-rule-backtest",
        })
      : { id: null, at: new Date().toISOString() };

  const coinReg = reg("coin-flip", seeds.coin, {
    runs: CHECKS.coinFlipRuns,
    randomEntries:
      "random BUY/SELL at the same entry time, same stop distance, same target and same costs",
    engine: "daily-rule-backtest",
    family: info.family,
    dataFile: info.dataFile,
    settings: { ...settings },
  });
  const coinFlip = coinFlipCheck({
    symbol,
    bars,
    trades,
    rule: settings,
    costModel,
    realRow: row,
    seed: seeds.coin,
    registrationId: coinReg.id,
    registeredAt: coinReg.at,
    settings,
    ranAt: new Date().toISOString(),
  });

  const sensReg = reg("sensitivity", seeds.sensitivity, {
    runs: CHECKS.sensitivityRuns,
    stepPct: CHECKS.sensitivityStepPct,
    targetGateR: MIN_EXPECTANCY,
    engine: "daily-rule-backtest",
    family: info.family,
    dataFile: info.dataFile,
    settings: { ...settings },
  });
  const sensitivity = sensitivityCheck({
    symbol,
    bars,
    baseline: row,
    trades,
    rule: settings,
    costModel,
    seed: seeds.sensitivity,
    registrationId: sensReg.id,
    registeredAt: sensReg.at,
    settings,
    ranAt: new Date().toISOString(),
  });

  const ksReg = reg("kill-switch", seeds.sensitivity + 1000, {
    multiple: CHECKS.drawdownMultiple,
    riskPct,
    engine: "daily-rule-backtest",
    family: info.family,
    dataFile: info.dataFile,
    settings: { ...settings },
  });
  const killSwitch = killSwitchCheck({
    symbol,
    bars,
    trades,
    rule: settings,
    settings,
    seed: seeds.sensitivity + 1000,
    registrationId: ksReg.id,
    registeredAt: ksReg.at,
    ranAt: new Date().toISOString(),
    riskPct,
  });

  const at = new Date().toISOString();
  const verdict = row.pass
    ? `gate passed: ${row.winrate}% win, ${row.expectancy}R net over ${row.n} trades (t=${row.tStat}), ${row.positiveFolds}/${BLOCKS} blocks positive — daily rule measured on its own daily backtest`
    : `no edge — ${row.reasons.join("; ")} (${settings.id}, daily bars, net of modelled costs)`;
  return {
    symbol,
    family: info.family,
    timeframe: "1d",
    ruleId: settings.id,
    rule: { ...settings },
    settings: { ...settings },
    engine: "daily-rule-backtest",
    dataFile: info.dataFile,
    dataStart: info.dataStart,
    dataEnd: info.dataEnd,
    at,
    covered: {
      from: info.dataStart,
      to: info.dataEnd,
      bars: bars.length,
    },
    cost: {
      profile: costModel.profile || PROFILE,
      spreadUnits: costModel.spread,
      slippageUnits: costModel.slippage,
      commissionPerLot: costModel.commissionPerLot,
      source: costModel.source,
      estimated: costModel.estimated === true,
    },
    oos: {
      n: row.n,
      winrate: row.winrate,
      totalR: row.totalR,
      expectancy: row.expectancy,
    },
    gross: row.gross,
    tStat: row.tStat,
    positiveFolds: row.positiveFolds,
    blocks: row.blocks,
    stats: row.stats,
    worstDrawdownR: row.worstDrawdownR,
    tradable: row.pass,
    verdict,
    tests: {
      version: CHECKS.version,
      engine: "daily-rule-backtest",
      timeframe: "1d",
      ruleId: settings.id,
      settings: { ...settings },
      trades: row.n,
      dataStart: info.dataStart,
      dataEnd: info.dataEnd,
      ranAt: at,
      coinFlip,
      sensitivity,
      killSwitch,
    },
  };
}

module.exports = {
  CUT_MS,
  PROFILE,
  CHECKS,
  DATA_FILES,
  FAMILIES,
  PARAMETERS,
  settingsFor,
  infoFor,
  loadBars,
  costFor,
  runRule,
  rowFor,
  evaluate,
  worstDrawdownR,
  summarise,
  tStat,
  blocksOf,
  gateReasons,
};
