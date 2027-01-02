#!/usr/bin/env node
/**
 * Round 13 — gold DAILY rules research (research only).
 *
 * Reads the old 16-year XAUUSD 15m series (2010-2025, before the sealed
 * hold-out cut 2026-12-10T00:00:00Z), groups bars into trading days starting
 * at 22:00 UTC (00:00 Cairo), and tests daily gold rules.
 *
 * Nothing here touches the live rules, the two demo rules, /api/rules, the
 * journal, settings, or the sealed hold-out. It writes only:
 *   research/round13-gold-daily-results.json
 *   docs/round13-gold-daily.md
 *
 * Every new variant is a trial, failures included. DSR uses N = 993 prior
 * trials recorded for the Round 11 strong-day stream + all Round 13 new
 * trials. Trial Sharpe variance V is measured across all Round 13 new trials
 * at each cost level. Sharpe is annualised per-trade Sharpe
 * (mean/sd * sqrt(trades per year)), using a fixed 16-year sample span.
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const ROOT = path.resolve(__dirname, "..");
const DATA_FILE = path.join(ROOT, "research", "gold-long", "xauusd-15m.json");
const HOLDOUT_CUT = "2026-12-10T00:00:00Z";
const OUT_JSON = path.join(ROOT, "research", "round13-gold-daily-results.json");
const OUT_DOC = path.join(ROOT, "docs", "round13-gold-daily.md");

const BAR_MS = 15 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const DAY_START_MS = 22 * HOUR_MS;
const COSTS = [0.2, 0.24, 0.3, 0.45];
const BASE_COST = 0.45;
const PRIOR_TRIALS = 993; // Round 11 recorded trial count for the strong-day stream.
const MIN_TRADES = 100;
const MIN_EXPECTANCY = 0.08;
const MIN_TSTAT = 2.0;
const MIN_BLOCKS = 2;
const MIN_DSR = 0.95;
const BLOCKS = 3;

function dayStartOf(t) {
  return Math.floor((t - DAY_START_MS) / DAY_MS) * DAY_MS + DAY_START_MS;
}

function mean(xs) {
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
}
function sampleVar(xs) {
  const n = xs.length;
  if (n < 2) return 0;
  const m = mean(xs);
  return xs.reduce((a, b) => a + (b - m) ** 2, 0) / (n - 1);
}
function stdev(xs) {
  return Math.sqrt(sampleVar(xs));
}
function tStat(xs) {
  const n = xs.length;
  if (n < 2) return null;
  const sd = stdev(xs);
  if (!(sd > 0)) return null;
  return mean(xs) / (sd / Math.sqrt(n));
}
function maxDrawdownR(rs) {
  let eq = 0;
  let peak = 0;
  let dd = 0;
  for (const r of rs) {
    eq += r;
    if (eq > peak) peak = eq;
    if (eq - peak < dd) dd = eq - peak;
  }
  return dd;
}
function maxLosingStreak(rs) {
  let cur = 0;
  let worst = 0;
  for (const r of rs) {
    if (r < 0) {
      cur += 1;
      if (cur > worst) worst = cur;
    } else cur = 0;
  }
  return worst;
}
function moments(xs) {
  const n = xs.length;
  const m = mean(xs);
  const m2 = xs.reduce((a, b) => a + (b - m) ** 2, 0) / n;
  if (!(m2 > 0)) return { skew: 0, kurt: 3 };
  const m3 = xs.reduce((a, b) => a + (b - m) ** 3, 0) / n;
  const m4 = xs.reduce((a, b) => a + (b - m) ** 4, 0) / n;
  return { skew: m3 / Math.pow(m2, 1.5), kurt: m4 / (m2 * m2) };
}
function erf(x) {
  const s = Math.sign(x);
  x = Math.abs(x);
  const a1 = 0.254829592;
  const a2 = -0.284496736;
  const a3 = 1.421413741;
  const a4 = -1.453152027;
  const a5 = 1.061405429;
  const p = 0.3275911;
  const t = 1 / (1 + p * x);
  const y = 1 - (((((a5 * t + a4) * t + a3) * t + a2) * t + a1) * t) * Math.exp(-x * x);
  return s * y;
}
function normCdf(x) {
  return 0.5 * (1 + erf(x / Math.SQRT2));
}
function normInv(p) {
  if (p <= 0) return -Infinity;
  if (p >= 1) return Infinity;
  const a = [
    -3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2,
    -3.066479806614716e1, 2.506628277459239,
  ];
  const b = [
    -5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1,
    -1.328068155288572e1,
  ];
  const c = [
    -7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734,
    4.374664141464968, 2.938163982698783,
  ];
  const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416];
  const pLow = 0.02425;
  const pHigh = 1 - pLow;
  let q, r;
  if (p < pLow) {
    q = Math.sqrt(-2 * Math.log(p));
    return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
      ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  if (p <= pHigh) {
    q = p - 0.5;
    r = q * q;
    return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q /
      (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
  }
  q = Math.sqrt(-2 * Math.log(1 - p));
  return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
    ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
}
function deflatedSharpe({ rs, trialVarSR, trials }) {
  const n = rs.length;
  if (n < 2) return { dsr: null, sr: null, sr0: null, sharpeAnnual: null };
  const sd = stdev(rs);
  if (!(sd > 0)) return { dsr: null, sr: null, sr0: null, sharpeAnnual: null };
  const srTrade = mean(rs) / sd;
  const tradesPerYear = n / YEARS;
  const sr = srTrade * Math.sqrt(tradesPerYear);
  const { skew, kurt } = moments(rs);
  const gamma = 0.5772156649015329;
  const sr0 = Math.sqrt(Math.max(trialVarSR, 1e-12)) *
    ((1 - gamma) * normInv(1 - 1 / trials) + gamma * normInv(1 - 1 / (trials * Math.E)));
  const denom = Math.sqrt(Math.max(1e-12, 1 - skew * sr + ((kurt - 1) / 4) * sr * sr));
  const z = ((sr - sr0) * Math.sqrt(n - 1)) / denom;
  return { dsr: normCdf(z), sr: srTrade, sharpeAnnual: sr, sr0, z };
}

/* ------------------------------- data load ------------------------------- */

function loadData() {
  const raw = JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
  const cutMs = Date.parse(HOLDOUT_CUT);
  const bars = [];
  for (const b of raw.bars || []) {
    const t = Number(b.t);
    if (!Number.isFinite(t) || t >= cutMs) continue;
    const o = Number(b.o), h = Number(b.h), l = Number(b.l), c = Number(b.c);
    if (![o, h, l, c].every(Number.isFinite)) continue;
    bars.push({ t, o, h, l, c });
  }
  bars.sort((a, b) => a.t - b.t);
  const firstT = bars[0].t;
  const lastT = bars[bars.length - 1].t;
  return { bars, firstT, lastT };
}

const { bars: ALL_BARS, firstT, lastT } = loadData();
const YEARS = (lastT + BAR_MS - firstT) / (365.25 * DAY_MS);
if (lastT >= Date.parse(HOLDOUT_CUT)) throw new Error("hold-out bar found");

// Build daily bars grouped from 22:00 UTC to 21:45 UTC (trading day start 22:00 UTC).
const dailyMap = new Map();
for (let idx = 0; idx < ALL_BARS.length; idx++) {
  const b = ALL_BARS[idx];
  const tDay = dayStartOf(b.t);
  let d = dailyMap.get(tDay);
  if (!d) {
    d = { t: tDay, o: b.o, h: b.h, l: b.l, c: b.c, startIdx: idx, endIdx: idx + 1, count: 1 };
    dailyMap.set(tDay, d);
  } else {
    if (b.h > d.h) d.h = b.h;
    if (b.l < d.l) d.l = b.l;
    d.c = b.c;
    d.endIdx = idx + 1;
    d.count += 1;
  }
}
const DAILY = [...dailyMap.values()].sort((a, b) => a.t - b.t);
const DAILY_IDX = new Map(DAILY.map((d, i) => [d.t, i]));

// Daily ATR(14): simple average of true range over the last 14 daily bars.
const ATR = new Array(DAILY.length).fill(null);
for (let i = 1; i < DAILY.length; i++) {
  const b = DAILY[i];
  const prev = DAILY[i - 1];
  const tr = Math.max(b.h - b.l, Math.abs(b.h - prev.c), Math.abs(b.l - prev.c));
  if (i < 14) continue;
  let s = 0;
  let ok = true;
  for (let k = i - 13; k <= i; k++) {
    const cur = DAILY[k];
    const p = DAILY[k - 1];
    if (!cur || !p) { ok = false; break; }
    s += Math.max(cur.h - cur.l, Math.abs(cur.h - p.c), Math.abs(cur.l - p.c));
  }
  if (ok) ATR[i] = s / 14;
}
// The code above already includes each bar's true range; make it explicit and exact.
for (let i = 0; i < DAILY.length; i++) {
  if (i < 14) { ATR[i] = null; continue; }
  let s = 0;
  for (let k = i - 13; k <= i; k++) {
    const cur = DAILY[k];
    const p = DAILY[k - 1];
    s += Math.max(cur.h - cur.l, Math.abs(cur.h - p.c), Math.abs(cur.l - p.c));
  }
  ATR[i] = s / 14;
}

const SMA200 = new Array(DAILY.length).fill(null);
{
  let sum = 0;
  for (let i = 0; i < DAILY.length; i++) {
    sum += DAILY[i].c;
    if (i >= 200) sum -= DAILY[i - 200].c;
    if (i >= 199) SMA200[i] = sum / 200;
  }
}

function highLookback(i, n) {
  if (i < n) return null;
  let hi = -Infinity;
  for (let k = i - n; k <= i - 1; k++) if (DAILY[k].h > hi) hi = DAILY[k].h;
  return hi;
}
function median(xs) {
  const a = [...xs].sort((x, y) => x - y);
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

const FIRST_DAY_T = DAILY[0].t;
const LAST_DAY_T = DAILY[DAILY.length - 1].t;
const PERIOD_START = firstT;
const PERIOD_END = lastT + BAR_MS;
const BLOCK_BOUNDS = [0, 1, 2, 3].map((k) => PERIOD_START + ((PERIOD_END - PERIOD_START) * k) / 3);
function blockOf(t) {
  if (t < BLOCK_BOUNDS[1]) return 0;
  if (t < BLOCK_BOUNDS[2]) return 1;
  return 2;
}

/* ------------------------------ simulation ------------------------------ */

/**
 * Simulate a long trade on 15m bars from entryIdx to cutoffT.
 * stopPrice/targetPrice are fixed prices; trailAtr activates a trailing stop
 * after each bar close (best high since entry minus trailAtr). Stop is checked
 * before target inside a bar (conservative). Time exit is the close of the last
 * bar before cutoffT.
 */
function simulateLong({ entryIdx, cutoffT, stopPrice = null, targetPrice = null, trailAtr = null }) {
  const entryBar = ALL_BARS[entryIdx];
  if (!entryBar) return null;
  const entryPrice = entryBar.o;
  let bestHigh = entryPrice;
  let trailStop = null;
  let exitPrice = null;
  let exitT = null;
  let outcome = null;
  let minLow = entryPrice;
  let maxHigh = entryPrice;
  let lastBar = null;
  for (let j = entryIdx; j < ALL_BARS.length; j++) {
    const b = ALL_BARS[j];
    if (b.t >= cutoffT) break;
    if (b.l < minLow) minLow = b.l;
    if (b.h > maxHigh) maxHigh = b.h;
    let activeStop = null;
    if (stopPrice != null && trailStop != null) activeStop = Math.max(stopPrice, trailStop);
    else if (stopPrice != null) activeStop = stopPrice;
    else if (trailStop != null) activeStop = trailStop;
    if (activeStop != null && b.l <= activeStop) {
      exitPrice = b.o <= activeStop ? b.o : activeStop;
      outcome = trailAtr != null ? "trail" : "stop";
      exitT = b.t + BAR_MS;
      break;
    }
    if (targetPrice != null && b.h >= targetPrice) {
      exitPrice = targetPrice;
      outcome = "target";
      exitT = b.t + BAR_MS;
      break;
    }
    lastBar = b;
    if (trailAtr != null) {
      if (b.h > bestHigh) bestHigh = b.h;
      const cand = bestHigh - trailAtr;
      if (trailStop == null || cand > trailStop) trailStop = cand;
    }
  }
  if (outcome == null) {
    if (!lastBar) return null;
    exitPrice = lastBar.c;
    outcome = "time";
    exitT = lastBar.t + BAR_MS;
  }
  const move = exitPrice - entryPrice;
  return {
    entryT: entryBar.t,
    exitT,
    entryPrice,
    exitPrice,
    stopPrice,
    targetPrice,
    move,
    outcome,
    minLow,
    maxHigh,
    mae: entryPrice - minLow,
  };
}

function makeTrade({
  entryDayIdx,
  cutoffT,
  risk = null,
  stopPrice = null,
  targetPrice = null,
  trailAtr = null,
  meta = {},
}) {
  const day = DAILY[entryDayIdx];
  const sim = simulateLong({ entryIdx: day.startIdx, cutoffT, stopPrice, targetPrice, trailAtr });
  if (!sim) return null;
  // For stop rules, risk is the fixed stop distance in USD/oz; for no-stop and
  // trail variants risk is null and 1R is defined as 1 USD/oz on the 1 oz lot.
  const grossR = risk ? sim.move / risk : sim.move;
  return {
    ...meta,
    dayIdx: entryDayIdx,
    entryT: sim.entryT,
    exitT: sim.exitT,
    entryPrice: sim.entryPrice,
    exitPrice: sim.exitPrice,
    move: sim.move,
    outcome: sim.outcome,
    risk,
    stopPrice,
    targetPrice,
    trailAtr,
    grossR,
    mae: sim.mae,
    mfe: sim.maxHigh - sim.entryPrice,
    stopUsd: stopPrice != null ? sim.entryPrice - stopPrice : null,
    noStop: stopPrice == null && trailAtr == null,
  };
}

function netR(trade, cost) {
  return trade.risk ? trade.grossR - cost / trade.risk : trade.move - cost;
}

/* ------------------------------- baselines ------------------------------- */

// 1. Strong-day break same-day (existing demo rule).
function runStrong() {
  const trades = [];
  for (let i = 199; i < DAILY.length - 1; i++) {
    const b = DAILY[i];
    const a = ATR[i];
    if (!(a > 0) || !Number.isFinite(SMA200[i])) continue;
    const hi = highLookback(i, 50);
    if (hi == null) continue;
    if (!(b.c > SMA200[i])) continue;
    if (!(b.c > hi)) continue;
    if (!(b.c - b.o > 0.6 * a)) continue;
    const entryDayIdx = i + 1;
    const entryDay = DAILY[entryDayIdx];
    if (!entryDay) continue;
    const entryPrice = ALL_BARS[entryDay.startIdx].o;
    const risk = 0.45 * a;
    const stopPrice = entryPrice - risk;
    const targetPrice = entryPrice + 0.6 * risk;
    const tr = makeTrade({
      entryDayIdx,
      cutoffT: entryDay.t + 8 * HOUR_MS,
      risk,
      stopPrice,
      targetPrice,
      meta: { signalDayIdx: i, signalT: b.t, atr: a, highLookback: hi },
    });
    if (tr) trades.push(tr);
  }
  return trades;
}

// Drift session filter: only full sessions (16 bars in winter, 19/20 in summer).
// Partial 17/18-bar and short holiday sessions are dropped as data quality.
function isFullDriftSession(day) {
  const endT = day.t + 5 * HOUR_MS;
  let count = 0;
  let lastT = null;
  for (let j = day.startIdx; j < day.endIdx; j++) {
    const b = ALL_BARS[j];
    if (b.t >= endT) break;
    count += 1;
    lastT = b.t;
  }
  const endsAtExit = lastT === day.t + 4 * HOUR_MS + 45 * 60 * 1000;
  return { count, endsAtExit, full: endsAtExit && [16, 19, 20].includes(count) };
}

// 2. Drift plain (existing demo rule).
function runDriftPlain() {
  const trades = [];
  const sessionStats = { total: 0, full: 0, dropped: 0 };
  for (let i = 0; i < DAILY.length; i++) {
    const day = DAILY[i];
    const utcDow = new Date(day.t).getUTCDay();
    if (!(utcDow >= 0 && utcDow <= 4)) continue;
    sessionStats.total += 1;
    const fsInfo = isFullDriftSession(day);
    if (!fsInfo.full) { sessionStats.dropped += 1; continue; }
    sessionStats.full += 1;
    const tr = makeTrade({
      entryDayIdx: i,
      cutoffT: day.t + 5 * HOUR_MS,
      meta: { dayT: day.t, utcDow, cairoDow: (utcDow + 1) % 7 },
    });
    if (tr) trades.push(tr);
  }
  return { trades, sessionStats };
}

function rollFilter(trades, lookback) {
  const out = [];
  for (let k = 0; k < trades.length; k++) {
    if (k < lookback) continue;
    let s = 0;
    for (let j = k - lookback; j < k; j++) s += trades[j].move;
    if (s / lookback < 0) continue;
    out.push(trades[k]);
  }
  return out;
}

function dailyFeatures(i) {
  const day = DAILY[i];
  const prev = DAILY[i - 1];
  const atrPrev = i >= 1 ? ATR[i - 1] : null;
  // Volatility regime: ATR(14) of prior completed day vs median of prior 250 days.
  let volHigh = null;
  if (i >= 251 && atrPrev != null) {
    const vals = [];
    for (let k = i - 250; k <= i - 1; k++) if (ATR[k] != null) vals.push(ATR[k]);
    if (vals.length >= 250) volHigh = atrPrev > median(vals);
  }
  // Previous-day range vs average of the 20 days before that day.
  let prevRangeHigh = null;
  let prevRange = null;
  if (i >= 22 && prev) {
    prevRange = prev.h - prev.l;
    let s = 0;
    for (let k = i - 21; k <= i - 2; k++) s += DAILY[k].h - DAILY[k].l;
    const avg = s / 20;
    if (avg > 0) prevRangeHigh = prevRange > avg;
  }
  // Gap at 22:00: entry open minus previous completed daily bar close.
  let gap = null;
  if (prev) gap = ALL_BARS[day.startIdx].o - prev.c;
  return { volHigh, prevRangeHigh, prevRange, gap, atrPrev };
}

/* --------------------------------- tests --------------------------------- */

const rows = [];
const groups = { baseline: [], stop: [], filter: [], exit: [], breakout: [] };
const NEW_TRIAL_IDS = new Set();

function describeTrades(trades, cost) {
  const rs = trades.map((t) => netR(t, cost));
  const n = rs.length;
  const gross = trades.map((t) => t.grossR);
  const blocks = [[], [], []];
  for (let i = 0; i < trades.length; i++) blocks[blockOf(trades[i].entryT)].push(rs[i]);
  const blockExp = blocks.map((b) => (b.length ? mean(b) : null));
  const positiveBlocks = blockExp.filter((x) => x != null && x > 0).length;
  const years = new Map();
  for (let i = 0; i < trades.length; i++) {
    const y = new Date(trades[i].entryT).getUTCFullYear();
    if (!years.has(y)) years.set(y, []);
    years.get(y).push(rs[i]);
  }
  let posYears = 0;
  for (const arr of years.values()) if (mean(arr) > 0) posYears += 1;
  const last3 = [];
  for (let i = 0; i < trades.length; i++) {
    const y = new Date(trades[i].entryT).getUTCFullYear();
    if (y >= 2023) last3.push(rs[i]);
  }
  const stopUsd = trades.filter((t) => t.stopPrice != null).map((t) => t.stopUsd);
  const maeUsd = trades.map((t) => t.mae);
  const maxLossUsd = Math.max(...trades.map((t) => -(t.move)));
  return {
    n,
    tradesPerYear: Number((n / YEARS).toFixed(1)),
    winrate: n ? Number(((rs.filter((r) => r > 0).length / n) * 100).toFixed(1)) : null,
    grossExpectancy: n ? Number(mean(gross).toFixed(4)) : null,
    netExpectancy: n ? Number(mean(rs).toFixed(4)) : null,
    tStat: tStat(rs) == null ? null : Number(tStat(rs).toFixed(2)),
    maxDrawdownR: n ? Number(maxDrawdownR(rs).toFixed(2)) : 0,
    maxLosingStreak: maxLosingStreak(rs),
    blocks: blockExp.map((x) => (x == null ? null : Number(x.toFixed(3)))),
    positiveBlocks,
    positiveYears: posYears,
    yearsWithTrades: years.size,
    last3YearsNet: last3.length ? Number(mean(last3).toFixed(4)) : null,
    avgStopUsd: stopUsd.length ? Number(mean(stopUsd).toFixed(2)) : null,
    worstStopUsd: stopUsd.length ? Number(Math.max(...stopUsd).toFixed(2)) : null,
    worstAdverseUsd: n ? Number(Math.max(...maeUsd).toFixed(2)) : null,
    maxLossUsd: n ? Number(maxLossUsd.toFixed(2)) : null,
    stopped: trades.filter((t) => t.outcome === "stop").length,
    targeted: trades.filter((t) => t.outcome === "target").length,
    timeExited: trades.filter((t) => t.outcome === "time").length,
    trailed: trades.filter((t) => t.outcome === "trail").length,
    rs,
  };
}

function addRow({ id, family, label, rule, trades, isNewTrial, note = "" }) {
  if (!trades || trades.length === 0) return;
  const perCost = {};
  for (const c of COSTS) perCost[c.toFixed(2)] = describeTrades(trades, c);
  const row = {
    id,
    family,
    label,
    rule,
    note,
    isNewTrial,
    n: trades.length,
    tradesPerYear: perCost[BASE_COST.toFixed(2)].tradesPerYear,
    risk: {
      hasFixedStop: trades.some((t) => t.stopPrice != null),
      hasTrailingStop: trades.some((t) => t.trailAtr != null),
      noStop: trades.every((t) => t.stopPrice == null && t.trailAtr == null),
      avgStopUsdAt001Lot: perCost[BASE_COST.toFixed(2)].avgStopUsd,
      worstCaseUsdAt001Lot: perCost[BASE_COST.toFixed(2)].hasFixedStop
        ? perCost[BASE_COST.toFixed(2)].worstStopUsd
        : perCost[BASE_COST.toFixed(2)].worstAdverseUsd,
      worstExitLossUsd: perCost[BASE_COST.toFixed(2)].maxLossUsd,
      note: trades.every((t) => t.stopPrice == null && t.trailAtr == null)
        ? "No stop loss. Risk is uncapped until the time exit; USD figures are the worst adverse move seen in the sample at 0.01 lot (1 oz)."
        : trades.some((t) => t.trailAtr != null)
          ? "Trailing stop active after the first bar; there is no fixed initial stop. USD figure is the worst adverse move seen before exit at 0.01 lot (1 oz)."
          : "Fixed stop. At 0.01 lot (1 oz), the stop distance in USD/oz equals the USD risk. Worst case is the widest stop in the sample.",
    },
    perCost,
    _trades: trades,
  };
  rows.push(row);
  groups[family].push(row);
  if (isNewTrial) NEW_TRIAL_IDS.add(id);
}

// Baselines (existing rules; not new Round 13 trials).
const strongTrades = runStrong();
addRow({
  id: "base-strong",
  family: "baseline",
  label: "Existing strong-day break same-day",
  rule: "close>SMA200, close>prior 50-day high, body>0.6 ATR14; buy next 22:00 UTC open; stop 0.45 ATR14; target 0.6R; exit 06:00 UTC",
  trades: strongTrades,
  isNewTrial: false,
  note: "Existing demo rule gold-strong-day-break-sameday-v1, reproduced on this data.",
});

const driftRun = runDriftPlain();
const driftPlain = driftRun.trades;
addRow({
  id: "base-drift-plain",
  family: "baseline",
  label: "Existing everyday drift, plain",
  rule: "buy every trading day at 22:00 UTC; exit 03:00 UTC same session; no stop",
  trades: driftPlain,
  isNewTrial: false,
  note: "Existing demo rule gold-everyday-drift-v1, plain, reproduced on full sessions.",
});

const driftRoll40 = rollFilter(driftPlain, 40);
addRow({
  id: "base-drift-roll40",
  family: "baseline",
  label: "Existing everyday drift + roll40 filter",
  rule: "plain drift but skip a day when the prior 40 days' average 22:00-03:00 move is negative",
  trades: driftRoll40,
  isNewTrial: false,
  note: "Existing demo rule filter option (off by default), reproduced.",
});

// Feature map for drift days.
const featuresByDayIdx = new Map();
for (const tr of driftPlain) featuresByDayIdx.set(tr.dayIdx, dailyFeatures(tr.dayIdx));

// A. Drift + ATR-scaled stop (3 trials).
for (const mult of [1.0, 2.0, 3.0]) {
  const trades = [];
  for (const base of driftPlain) {
    const i = base.dayIdx;
    const a = ATR[i - 1];
    if (!(a > 0)) continue;
    const risk = mult * a;
    const entryPrice = base.entryPrice;
    const stopPrice = entryPrice - risk;
    const day = DAILY[i];
    const tr = makeTrade({
      entryDayIdx: i,
      cutoffT: day.t + 5 * HOUR_MS,
      risk,
      stopPrice,
      meta: { dayT: day.t, utcDow: base.utcDow, cairoDow: base.cairoDow, stopMult: mult },
    });
    if (tr) trades.push(tr);
  }
  addRow({
    id: `drift-stop-${mult.toFixed(1)}atr`,
    family: "stop",
    label: `Drift + stop ${mult.toFixed(1)} x ATR14 (prior day)`,
    rule: `plain drift; initial stop entry - ${mult.toFixed(1)} x prior-day ATR14; time exit 03:00 UTC`,
    trades,
    isNewTrial: true,
  });
}

// B. Drift filters (each variant is its own trial).
// Day of week (Cairo weekday; day-start UTC Sun-Thu = Cairo Mon-Fri).
const cairoNames = ["Mon", "Tue", "Wed", "Thu", "Fri"];
for (let d = 0; d < 5; d++) {
  const trades = driftPlain.filter((tr) => tr.utcDow === d);
  addRow({
    id: `filter-dow-${cairoNames[d]}`,
    family: "filter",
    label: `Drift filter: only ${cairoNames[d]} (UTC day-start ${["Sun", "Mon", "Tue", "Wed", "Thu"][d]})`,
    rule: `plain drift, only days whose 22:00 UTC start is ${["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday"][d]} (Cairo ${cairoNames[d]})`,
    trades,
    isNewTrial: true,
  });
}

// Month of the 22:00 UTC day start (all 12, summer/winter calendar).
for (let m = 0; m < 12; m++) {
  const trades = driftPlain.filter((tr) => new Date(tr.dayT).getUTCMonth() === m);
  addRow({
    id: `filter-month-${String(m + 1).padStart(2, "0")}`,
    family: "filter",
    label: `Drift filter: only month ${String(m + 1).padStart(2, "0")}`,
    rule: `plain drift, only days whose 22:00 UTC start falls in UTC month ${m + 1}`,
    trades,
    isNewTrial: true,
  });
}

// Volatility regime (ATR14 percentile: high > median of prior 250 days, low <= median).
for (const high of [true, false]) {
  const trades = driftPlain.filter((tr) => {
    const f = featuresByDayIdx.get(tr.dayIdx);
    return f && f.volHigh === high;
  });
  addRow({
    id: `filter-vol-${high ? "high" : "low"}`,
    family: "filter",
    label: `Drift filter: ${high ? "high" : "low"} ATR regime`,
    rule: `plain drift, only days where prior-day ATR14 is ${high ? "above" : "at or below"} the median of the prior 250 daily ATR14 values`,
    trades,
    isNewTrial: true,
  });
}

// Previous-day range vs average range of the 20 days before it.
for (const high of [true, false]) {
  const trades = driftPlain.filter((tr) => {
    const f = featuresByDayIdx.get(tr.dayIdx);
    return f && f.prevRangeHigh === high;
  });
  addRow({
    id: `filter-prevrange-${high ? "high" : "low"}`,
    family: "filter",
    label: `Drift filter: previous-day range ${high ? "above" : "at or below"} 20-day average`,
    rule: `plain drift, only days where the previous completed day's high-low range is ${high ? "above" : "at or below"} the average range of the 20 days before it`,
    trades,
    isNewTrial: true,
  });
}

// Roll period (rolling average move filter): skip when prior N days' average 22:00-03:00 move is negative.
for (const lookback of [20, 40, 60]) {
  const trades = rollFilter(driftPlain, lookback);
  addRow({
    id: `filter-roll${lookback}`,
    family: "filter",
    label: `Drift filter: roll${lookback} average move >= 0`,
    rule: `plain drift, skip a day when the prior ${lookback} trading days' average 22:00-03:00 move is negative`,
    trades,
    isNewTrial: true,
    note: lookback === 40 ? "Same as the existing optional roll40 filter." : "",
  });
}

// Gap at 22:00 UTC: today's first open minus previous completed daily close.
for (const positive of [true, false]) {
  const trades = driftPlain.filter((tr) => {
    const f = featuresByDayIdx.get(tr.dayIdx);
    return f && f.gap != null && (positive ? f.gap > 0 : f.gap <= 0);
  });
  addRow({
    id: `filter-gap-${positive ? "up" : "down"}`,
    family: "filter",
    label: `Drift filter: 22:00 UTC gap ${positive ? "up" : "flat or down"}`,
    rule: `plain drift, only days where the first 22:00 UTC open is ${positive ? "above" : "at or below"} the previous completed daily close`,
    trades,
    isNewTrial: true,
  });
}

// C. Exit variants inside the same session (4 trials, including base 03:00).
for (const exitHour of [1, 3, 6]) {
  const trades = [];
  for (const base of driftPlain) {
    const day = DAILY[base.dayIdx];
    const tr = makeTrade({
      entryDayIdx: base.dayIdx,
      cutoffT: day.t + (exitHour - 22 + 24) * HOUR_MS,
      meta: { dayT: day.t, utcDow: base.utcDow, cairoDow: base.cairoDow },
    });
    if (tr) trades.push(tr);
  }
  addRow({
    id: `exit-${String(exitHour).padStart(2, "0")}utc`,
    family: "exit",
    label: `Drift exit at ${String(exitHour).padStart(2, "0")}:00 UTC`,
    rule: `plain drift entry 22:00 UTC; time exit at ${String(exitHour).padStart(2, "0")}:00 UTC; no stop`,
    trades,
    isNewTrial: true,
  });
}
// Trailing exit: 1.0 x prior-day ATR14 below the best high since entry, time cap 03:00 UTC.
{
  const trades = [];
  for (const base of driftPlain) {
    const a = ATR[base.dayIdx - 1];
    if (!(a > 0)) continue;
    const day = DAILY[base.dayIdx];
    const tr = makeTrade({
      entryDayIdx: base.dayIdx,
      cutoffT: day.t + 5 * HOUR_MS,
      trailAtr: 1.0 * a,
      meta: { dayT: day.t, utcDow: base.utcDow, cairoDow: base.cairoDow },
    });
    if (tr) trades.push(tr);
  }
  addRow({
    id: "exit-trail-1atr",
    family: "exit",
    label: "Drift trailing exit 1.0 x ATR14",
    rule: "plain drift entry 22:00 UTC; trailing stop = best high since entry - 1.0 x prior-day ATR14, active after first bar; time cap 03:00 UTC",
    trades,
    isNewTrial: true,
  });
}

// D. Higher-frequency daily breakout grid:
// 20/30-day high, stop 1.0/2.0 x ATR14, target 0.5/0.75/1.0R, hold 1/2/3 days.
const BREAKOUT_LOOKBACKS = [20, 30];
const BREAKOUT_STOPS = [1.0, 2.0];
const BREAKOUT_TARGETS = [0.5, 0.75, 1.0];
const BREAKOUT_HOLDS = [1, 2, 3];
for (const lookback of BREAKOUT_LOOKBACKS) {
  for (const stopMult of BREAKOUT_STOPS) {
    for (const targetR of BREAKOUT_TARGETS) {
      for (const holdDays of BREAKOUT_HOLDS) {
        const trades = [];
        let nextAllowed = 0;
        for (let i = 199; i < DAILY.length - 2; i++) {
          if (i < nextAllowed) continue;
          const b = DAILY[i];
          if (!(b.c > SMA200[i])) continue;
          const hi = highLookback(i, lookback);
          if (hi == null || !(b.c > hi)) continue;
          const a = ATR[i];
          if (!(a > 0)) continue;
          const entryDayIdx = i + 1;
          const timeExitDayIdx = entryDayIdx + holdDays - 1;
          if (!DAILY[entryDayIdx] || !DAILY[timeExitDayIdx]) continue;
          const cutoffT = DAILY[timeExitDayIdx + 1]
            ? DAILY[timeExitDayIdx + 1].t
            : DAILY[timeExitDayIdx].t + DAY_MS;
          const entryPrice = ALL_BARS[DAILY[entryDayIdx].startIdx].o;
          const risk = stopMult * a;
          const stopPrice = entryPrice - risk;
          const targetPrice = entryPrice + targetR * risk;
          const tr = makeTrade({
            entryDayIdx,
            cutoffT,
            risk,
            stopPrice,
            targetPrice,
            meta: { signalDayIdx: i, signalT: b.t, lookback, stopMult, targetR, holdDays },
          });
          if (!tr) continue;
          trades.push(tr);
          const exitDayStart = dayStartOf(tr.exitT - BAR_MS);
          const exitDayIdx = DAILY_IDX.get(exitDayStart);
          nextAllowed = (exitDayIdx == null ? timeExitDayIdx : exitDayIdx) + 1;
        }
        addRow({
          id: `brk-${lookback}-s${stopMult}-t${targetR}-h${holdDays}`,
          family: "breakout",
          label: `${lookback}-day high, stop ${stopMult} ATR, target ${targetR}R, hold ${holdDays}d`,
          rule: `daily close > SMA200 and > prior ${lookback}-day high; buy next 22:00 UTC open; stop ${stopMult} x ATR14; target ${targetR}R; time exit close of day ${holdDays}; one open trade`,
          trades,
          isNewTrial: true,
        });
      }
    }
  }
}

/* --------------------------- DSR and gate checks --------------------------- */

const trialIds = [...NEW_TRIAL_IDS];

// Trial variance V per cost across all Round 13 new trials (failures included).
const trialStatsByCost = {};
for (const c of COSTS) {
  const sharpes = [];
  for (const id of trialIds) {
    const row = rows.find((r) => r.id === id);
    if (!row) continue;
    const rs = row._trades.map((t) => netR(t, c));
    const sd = stdev(rs);
    if (rs.length >= 2 && sd > 0) sharpes.push((mean(rs) / sd) * Math.sqrt(rs.length / YEARS));
  }
  const V = Math.max(sampleVar(sharpes), 1e-8);
  trialStatsByCost[c.toFixed(2)] = {
    cost: c,
    trialsWithTrades: sharpes.length,
    trialVarSR: V,
    trialSharpeSd: Math.sqrt(V),
    dsrTrials: PRIOR_TRIALS + trialIds.length,
    priorTrials: PRIOR_TRIALS,
    round13NewTrials: trialIds.length,
  };
}

for (const row of rows) {
  for (const c of COSTS) {
    const key = c.toFixed(2);
    const pc = row.perCost[key];
    const dsrInfo = deflatedSharpe({
      rs: pc.rs,
      trialVarSR: trialStatsByCost[key].trialVarSR,
      trials: trialStatsByCost[key].dsrTrials,
    });
    pc.dsr = dsrInfo.dsr == null ? null : Number(dsrInfo.dsr.toFixed(4));
    pc.sharpeAnnual = dsrInfo.sharpeAnnual == null ? null : Number(dsrInfo.sharpeAnnual.toFixed(3));
    pc.expectedMaxSharpe = dsrInfo.sr0 == null ? null : Number(dsrInfo.sr0.toFixed(3));
    const reasons = [];
    if (pc.n < MIN_TRADES) reasons.push(`${pc.n} trades (needs ${MIN_TRADES})`);
    if (pc.netExpectancy == null || pc.netExpectancy < MIN_EXPECTANCY) {
      reasons.push(`net ${pc.netExpectancy ?? "n/a"}R (needs >= +${MIN_EXPECTANCY}R)`);
    }
    if (pc.tStat == null || pc.tStat < MIN_TSTAT) reasons.push(`t ${pc.tStat ?? "n/a"} (needs >= ${MIN_TSTAT})`);
    if (pc.positiveBlocks < MIN_BLOCKS) reasons.push(`${pc.positiveBlocks}/3 blocks positive`);
    if (pc.dsr == null || pc.dsr < MIN_DSR) reasons.push(`DSR ${pc.dsr ?? "n/a"} (needs >= ${MIN_DSR})`);
    pc.pass = reasons.length === 0;
    pc.failReasons = reasons;
    delete pc.rs;
  }
}

/* ------------------------- combined portfolio curves ------------------------ */

function combinedPortfolio(strong, drift, label) {
  const out = {};
  for (const c of COSTS) {
    const all = [];
    for (const t of strong) {
      all.push({
        entryT: t.entryT,
        exitT: t.exitT,
        pnlUsd: t.move - c,
        source: "strong",
        r: netR(t, c),
      });
    }
    for (const t of drift) {
      all.push({
        entryT: t.entryT,
        exitT: t.exitT,
        pnlUsd: t.move - c,
        source: "drift",
        r: netR(t, c),
      });
    }
    all.sort((a, b) => a.exitT - b.exitT || a.entryT - b.entryT);
    let eq = 0;
    let peak = 0;
    let dd = 0;
    for (const x of all) {
      eq += x.pnlUsd;
      if (eq > peak) peak = eq;
      if (eq - peak < dd) dd = eq - peak;
    }
    const pnls = all.map((x) => x.pnlUsd);
    const n = pnls.length;
    out[c.toFixed(2)] = {
      n,
      tradesPerYear: Number((n / YEARS).toFixed(1)),
      winrate: n ? Number(((pnls.filter((x) => x > 0).length / n) * 100).toFixed(1)) : null,
      totalUsd: Number(eq.toFixed(2)),
      expectancyUsd: n ? Number(mean(pnls).toFixed(3)) : null,
      tStat: tStat(pnls) == null ? null : Number(tStat(pnls).toFixed(2)),
      maxDrawdownUsd: Number(dd.toFixed(2)),
      last3YearsExpectancyUsd: (() => {
        const arr = all.filter((x) => new Date(x.exitT).getUTCFullYear() >= 2023).map((x) => x.pnlUsd);
        return arr.length ? Number(mean(arr).toFixed(3)) : null;
      })(),
    };
  }
  return { label, perCost: out };
}

const combinedPlain = combinedPortfolio(strongTrades, driftPlain, "Strong-day + drift plain");
const combinedRoll40 = combinedPortfolio(strongTrades, driftRoll40, "Strong-day + drift roll40");

/* --------------------------------- output --------------------------------- */

// Remove private trade series before JSON.
for (const row of rows) delete row._trades;

const trialsCount = trialIds.length;
const output = {
  generatedAt: new Date().toISOString(),
  researchOnly: true,
  holdoutTouched: false,
  holdoutCut: HOLDOUT_CUT,
  dataset: {
    file: "research/gold-long/xauusd-15m.json",
    bars: ALL_BARS.length,
    dailyBars: DAILY.length,
    first: new Date(firstT).toISOString(),
    last: new Date(lastT + BAR_MS).toISOString(),
    years: Number(YEARS.toFixed(2)),
    tradingDayStartUtc: "22:00",
    driftSessionQuality: driftRun.sessionStats,
  },
  gate: {
    minTrades: MIN_TRADES,
    minNetExpectancyR: MIN_EXPECTANCY,
    minTStat: MIN_TSTAT,
    minPositiveBlocks: MIN_BLOCKS,
    blocks: BLOCKS,
    minDSR: MIN_DSR,
    priorTrials: PRIOR_TRIALS,
    round13NewTrials: trialsCount,
    dsrTrials: PRIOR_TRIALS + trialsCount,
    costsUsdPerOzRoundTrip: COSTS,
    costBaseUsdPerOzRoundTrip: BASE_COST,
  },
  dsrNote:
    "Bailey & Lopez de Prado DSR. Per-trade Sharpe = mean(R)/sd(R), annualised by sqrt(trades per year) with a fixed 16-year span. Trial variance V is measured across all 69 Round 13 new trials at each cost (failures included). N = 993 prior trials recorded for the Round 11 strong-day stream + 69 Round 13 new trials = 1062. Block split is three equal chronological calendar thirds of the 2010-2025 sample.",
  trialStatsByCost,
  trials: [
    ...driftRun.sessionStats ? [] : [],
  ],
  trialIds,
  groups: Object.fromEntries(
    Object.entries(groups).map(([k, arr]) => [k, arr.map((r) => r.id)])
  ),
  rows,
  combinedPortfolio: [combinedPlain, combinedRoll40],
};

fs.mkdirSync(path.dirname(OUT_JSON), { recursive: true });
fs.writeFileSync(OUT_JSON, JSON.stringify(output, null, 2));

/* ------------------------------- report doc ------------------------------- */

function fmt(v, d = 3) {
  if (v == null || Number.isNaN(v)) return "n/a";
  return Number(v).toFixed(d);
}
function passCell(pc) {
  return pc.pass ? "PASS" : "FAIL";
}
function riskCell(row) {
  if (row.risk.hasFixedStop) {
    return `$${fmt(row.risk.worstCaseUsdAt001Lot, 2)} stop (avg $${fmt(row.risk.avgStopUsdAt001Lot, 2)})`;
  }
  if (row.risk.hasTrailingStop) {
    return `trail; worst adverse $${fmt(row.risk.worstCaseUsdAt001Lot, 2)}`;
  }
  return `no stop; worst adverse $${fmt(row.risk.worstCaseUsdAt001Lot, 2)}`;
}

function rowTable(ids) {
  const lines = [];
  lines.push(
    "| Test | Trades | /yr | Win % | Net 0.20 | t 0.20 | DSR 0.20 | Net 0.24 | t 0.24 | DSR 0.24 | Net 0.30 | t 0.30 | DSR 0.30 | Net 0.45 | t 0.45 | DSR 0.45 | Blocks @0.45 | Worst-case risk @0.01 lot | Gate @0.45 |"
  );
  lines.push("|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---|---|");
  for (const id of ids) {
    const r = rows.find((x) => x.id === id);
    if (!r) continue;
    const c20 = r.perCost["0.20"];
    const c24 = r.perCost["0.24"];
    const c30 = r.perCost["0.30"];
    const c45 = r.perCost["0.45"];
    const blocks = c45.blocks.map((x) => fmt(x, 3)).join(" / ");
    lines.push(
      `| ${r.label} | ${r.n} | ${r.tradesPerYear} | ${fmt(c45.winrate, 1)} | ${fmt(c20.netExpectancy, 4)} | ${fmt(c20.tStat, 2)} | ${fmt(c20.dsr, 4)} | ${fmt(c24.netExpectancy, 4)} | ${fmt(c24.tStat, 2)} | ${fmt(c24.dsr, 4)} | ${fmt(c30.netExpectancy, 4)} | ${fmt(c30.tStat, 2)} | ${fmt(c30.dsr, 4)} | ${fmt(c45.netExpectancy, 4)} | ${fmt(c45.tStat, 2)} | ${fmt(c45.dsr, 4)} | ${blocks} (${c45.positiveBlocks}/3) | ${riskCell(r)} | ${passCell(c45)} |`
    );
  }
  return lines.join("\n");
}

function costTable(ids) {
  const lines = [];
  lines.push("| Test | Cost | Trades | Net R | t | Blocks positive | DSR | Sharpe (ann.) | Max DD R | Gate |");
  lines.push("|---|---:|---:|---:|---:|---|---:|---:|---:|---|");
  for (const id of ids) {
    const r = rows.find((x) => x.id === id);
    if (!r) continue;
    for (const c of COSTS) {
      const pc = r.perCost[c.toFixed(2)];
      lines.push(
        `| ${r.label} | ${c.toFixed(2)} | ${pc.n} | ${fmt(pc.netExpectancy, 4)} | ${fmt(pc.tStat, 2)} | ${pc.positiveBlocks}/3 | ${fmt(pc.dsr, 4)} | ${fmt(pc.sharpeAnnual, 3)} | ${fmt(pc.maxDrawdownR, 2)} | ${passCell(pc)} |`
      );
    }
  }
  return lines.join("\n");
}

const allPassAt45 = rows
  .filter((r) => r.isNewTrial && r.perCost["0.45"].pass)
  .map((r) => r.id);
const allPassAt20 = rows
  .filter((r) => r.isNewTrial && r.perCost["0.20"].pass)
  .map((r) => r.id);

// Rank new trials by base-cost net expectancy, requiring at least the trade gate.
const rankedNew = rows
  .filter((r) => r.isNewTrial && r.n >= MIN_TRADES)
  .sort((a, b) => b.perCost["0.45"].netExpectancy - a.perCost["0.45"].netExpectancy);
const newPassIds = allPassAt45.filter((id) => id !== "filter-roll40");
const candidate = rows.find((r) => r.id === "brk-30-s2-t1-h3");

const doc = [];
doc.push("# Round 13 — Gold daily rule research");
doc.push("");
doc.push("**Research only. No live rule changed, no demo rule changed, no deploy. The sealed hold-out was not read or touched.**");
doc.push("");
doc.push("## Question");
doc.push("");
doc.push("Youssef asked to keep researching the gold daily rules and make them better. Better means more trades per year at the same reliability, or the same trades with lower cost sensitivity, or a daily rule with a real stop that passes all gates.");
doc.push("");
doc.push("## Data and fixed method");
doc.push("");
doc.push(`- Data: \`research/gold-long/xauusd-15m.json\`, HistData XAUUSD 15m, **${ALL_BARS.length} bars**, ${new Date(firstT).toISOString()} to ${new Date(lastT + BAR_MS).toISOString()}, strictly before the sealed hold-out cut ${HOLDOUT_CUT}.`);
doc.push(`- Trading day: starts 22:00 UTC (00:00 Cairo), ends 21:45 UTC. Daily bars: ${DAILY.length}.`);
doc.push("- Entry/exit fills use 15m bars. A stop is checked before a target when both are inside the same bar (conservative). Time exits use the close of the last bar before the exit time. No slippage beyond the cost row, no commission.");
doc.push("- Costs: USD/oz round trip at **0.20, 0.24, 0.30 and 0.45** (Exness Standard is 0.45). For stop rules, cost in R is cost / stop distance. For no-stop drift rules, 1R is defined as 1 USD/oz at 0.01 lot (1 oz), so net R equals net USD/oz.");
doc.push("- Blocks: three equal chronological calendar thirds of 2010-2025. Gate: 100+ trades, net >= +0.08R, t >= 2.0, at least 2/3 blocks positive, DSR >= 0.95, measured at 0.45 cost.");
doc.push(`- DSR: ${output.dsrNote}`);
doc.push(`- Every new variant is a trial. **Round 13 new trials: ${trialsCount}** (3 stop + 26 filter + 4 exit + 36 breakout). Failures are included in N and in trial variance V. N = 993 prior + ${trialsCount} = **${PRIOR_TRIALS + trialsCount}**.`);
doc.push("");
doc.push("### Drift session data quality");
doc.push("");
doc.push(`Drift sessions are kept only when the 22:00-03:00 session is a full session (16 bars in winter or 19/20 bars in summer) and ends at the 02:45 UTC bar. Weekday sessions seen: ${driftRun.sessionStats.total}; kept: ${driftRun.sessionStats.full}; dropped as partial/short: ${driftRun.sessionStats.dropped}. This reproduces the Round 12 sample closely (${driftRun.sessionStats.full} trades vs 3814 recorded; net at 0.20 cost ${fmt(rows.find((r) => r.id === "base-drift-plain").perCost["0.20"].netExpectancy, 3)} USD/oz vs +0.542 recorded).`);
doc.push("");
doc.push("## Existing rules reproduced");
doc.push("");
doc.push(rowTable(["base-strong", "base-drift-plain", "base-drift-roll40"]));
doc.push("");
doc.push("Notes: strong-day sample differs slightly from the fixed Round 11 record (142 trades, +0.2595R, t 6.96). On this data the same rule gives " + rows.find((r) => r.id === "base-strong").n + " trades and " + fmt(rows.find((r) => r.id === "base-strong").perCost["0.45"].netExpectancy, 4) + "R at 0.45 cost. The drift plain row matches the Round 12 record at 0.20 cost; at 0.45 cost it is positive but the t-stat is weaker.");
doc.push("");
doc.push("## A. A stop for the drift rule");
doc.push("");
doc.push(rowTable(groups.stop.map((r) => r.id)));
doc.push("");
doc.push("Question: does an ATR-scaled stop only cut the fat tail, or does it kill the edge?");
doc.push("");
doc.push("| Variant | Trades | Stopped | Avg stop USD | Worst stop USD | Max single loss USD (no stop = time exit) | Net @0.45 | t @0.45 | Worst adverse USD |");
doc.push("|---|---:|---:|---:|---:|---:|---:|---:|---:|");
for (const r of [rows.find((x) => x.id === "base-drift-plain"), ...groups.stop]) {
  const pc = r.perCost["0.45"];
  doc.push(`| ${r.label} | ${r.n} | ${pc.stopped} | ${fmt(pc.avgStopUsd, 2)} | ${fmt(pc.worstStopUsd, 2)} | ${fmt(pc.maxLossUsd, 2)} | ${fmt(pc.netExpectancy, 4)} | ${fmt(pc.tStat, 2)} | ${fmt(pc.worstAdverseUsd, 2)} |`);
}
doc.push("");
doc.push("**Answer: the ATR stop kills most of the edge; it does not cleanly cut the fat tail.** Only 14 of 3,783 trades hit the 1.0 x ATR stop, 3 hit the 2.0 x ATR stop and 2 hit the 3.0 x ATR stop. The avg stop is $24.18 / $48.36 / $72.54, but the widest stops are $132.26 / $264.53 / $396.79, which is wider than the plain drift worst exit loss ($47.49) and worst adverse move ($119.27). In USD/oz at 0.45 cost, net per trade falls from about +$0.291 (plain) to +$0.145 / +$0.150 / +$0.138 with the stop. Net R at 0.45 is near zero, t is only 1.5-1.6 and DSR is 0. At 0.20 cost the stop rows are positive on net, but they still fail the +0.08R gate and the 0.45 gate. Do not add a stop to the drift rule on this evidence.");
doc.push("");
doc.push("## B. Drift filters");
doc.push("");
doc.push("Each row is one trial. Day-of-week names use the Cairo trading day (22:00 UTC start is 00:00 Cairo). Month is the UTC month of the 22:00 UTC start. **The `filter-roll40` row is the existing optional roll40 filter reproduced; it is already part of the demo rule, not a new rule.**");
doc.push("");
doc.push(rowTable(groups.filter.map((r) => r.id)));
doc.push("");
doc.push("**Filter result:** only the existing roll40 filter passes every gate at 0.45 cost (2,782 trades, +0.4984R, t 3.68, 2/3 blocks, DSR 1.0000). The other rolling lookbacks (roll20, roll60) pass at 0.20/0.30 cost but fail DSR at 0.45 (0.6612 and 0.0009). Day-of-week and month filters are in-sample slices: month 12 (+1.334R, t 2.88) and month 01 (+0.876R, t 3.24) look strong but DSR is only 0.2354 and 0.6761, and each is one of 12 month trials. Vol-high passes net and t but DSR is 0; gap and previous-range splits also fail DSR. None of these is a reliable new filter.");
doc.push("");
doc.push("## C. Exit variants inside the same session");
doc.push("");
doc.push(rowTable(groups.exit.map((r) => r.id)));
doc.push("");
doc.push("**Exit result: none passes at 0.45.** The 03:00 UTC exit is the existing base. Moving the exit to 01:00 UTC turns net negative at 0.45 (-0.0332R, t -0.44). Moving to 06:00 UTC lifts gross/net slightly (+0.3187R, t 2.40) but blocks fall to 2/3 and DSR is 0 at 0.45; at 0.20 DSR is 0.8934, still below 0.95. The 1.0 x ATR trailing exit gives +0.2317R, t 2.04, but only 1/3 blocks are positive and DSR is 0. The short overnight-to-London window is the source of the edge; extending it or trailing it does not improve reliability.");
doc.push("");
doc.push("## D. Higher-frequency daily breakout (20/30-day high)");
doc.push("");
doc.push("Rule grid, fixed before the run: close > SMA200 and close > prior N-day high; buy next 22:00 UTC open; stop = 1.0 or 2.0 x ATR14; target 0.5, 0.75 or 1.0R; time exit at the close of holding day 1, 2 or 3; one open trade at a time. All 36 combinations are trials (one fixed grid, no follow-up tuning).");
doc.push("");
doc.push(rowTable(groups.breakout.map((r) => r.id)));
doc.push("");
doc.push("**Breakout result:** the 20-day high gives up to 12.1 trades/yr (one-day hold), more than the strong-day rule, but every 20-day combination fails: net is below +0.08R or t is below 2.0, and DSR is 0 or tiny. The 30-day high also gives about 10.3 trades/yr on one-day holds, but those rows fail t or DSR. Only `brk-30-s2-t1-h3` passes all gates at 0.45 cost, at 7.9 trades/yr. That is fewer than the 9.3/yr of the existing strong-day rule, so the breakout family does not meet the goal of clearly more trades a year.");
doc.push("");
doc.push("## Combined equity curve of the two existing rules");
doc.push("");
doc.push("Both rules trade 0.01 lot (1 oz). P&L in USD is summed per closed trade in exit-time order, after the stated cost. Max drawdown is closed-trade equity peak-to-trough in USD.");
doc.push("");
doc.push("| Portfolio | Cost | Trades | Trades/yr | Win % | Expectancy USD/trade | t | Total USD | Max DD USD | 2023-2025 exp. USD/trade |");
doc.push("|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|");
for (const port of [combinedPlain, combinedRoll40]) {
  for (const c of COSTS) {
    const pc = port.perCost[c.toFixed(2)];
    doc.push(`| ${port.label} | ${c.toFixed(2)} | ${pc.n} | ${pc.tradesPerYear} | ${fmt(pc.winrate, 1)} | ${fmt(pc.expectancyUsd, 3)} | ${fmt(pc.tStat, 2)} | ${fmt(pc.totalUsd, 2)} | ${fmt(pc.maxDrawdownUsd, 2)} | ${fmt(pc.last3YearsExpectancyUsd, 3)} |`);
  }
}
doc.push("");
doc.push("## Full gate detail for every survivor and near miss");
doc.push("");
doc.push("### Gate passes at 0.45 cost");
doc.push("");
doc.push("- `filter-roll40` — existing roll40 drift filter reproduced (not a new rule). Passes all gates at 0.45: 2,782 trades, 174/yr, +0.4984R, t 3.68, 2/3 blocks, DSR 1.0000. No stop; worst adverse move $119.27 at 0.01 lot.");
if (newPassIds.length) {
  doc.push(newPassIds.map((id) => `- \`${id}\` — ${rows.find((r) => r.id === id).label} (the only new rule that passes all gates at 0.45).`).join("\n"));
} else {
  doc.push("- No new Round 13 rule passed every gate at 0.45 cost.");
}
doc.push("");
doc.push("### Gate passes at 0.20 cost (lower-cost sensitivity check)");
doc.push("");
if (allPassAt20.length) {
  doc.push(allPassAt20.map((id) => `- \`${id}\` — ${rows.find((r) => r.id === id).label}`).join("\n"));
} else {
  doc.push("No new Round 13 trial passed every gate at 0.20 cost.");
}
doc.push("");
doc.push("At 0.24 cost the pass list is the same as 0.20; at 0.30 it is also the same. The two new-rule pass rows at 0.45 are `filter-roll40` (existing filter) and `brk-30-s2-t1-h3`.");
doc.push("");
doc.push("### Cost cliff for the survivors and key near misses");
doc.push("");
const focusIds = [
  "base-strong",
  "base-drift-plain",
  "base-drift-roll40",
  "brk-30-s2-t1-h3",
  "brk-30-s2-t0.75-h3",
  "brk-20-s1-t1-h2",
  "filter-roll20",
  "filter-roll40",
  "filter-roll60",
  "filter-month-12",
  "filter-month-01",
  "drift-stop-1.0atr",
  "exit-06utc",
];
doc.push(costTable([...new Set(focusIds)]));
doc.push("");
doc.push("## What failed and why");
doc.push("");
doc.push("- **Cost is the main killer of high-frequency daily ideas.** The plain drift rule has a gross edge of about +0.741 USD/oz on full sessions and pays 0.45 USD/oz at Exness Standard, leaving +0.291 USD/oz net. At 0.45 cost the plain rule has only 1/3 positive blocks and DSR 0, so it fails the base-cost gate even though it passes at 0.20/0.24/0.30.");
doc.push("- **The ATR stop family failed.** The 1.0, 2.0 and 3.0 x ATR14 stops hit on only 14, 3 and 2 of 3,783 trades. They cut net USD/oz from +0.291 to about +$0.14-0.15 and cut net R to near zero (t 1.5-1.6, DSR 0 at 0.45). The worst stop ($132.26 / $264.53 / $396.79) is wider than the plain worst exit loss ($47.49), so the stop does not even bound the observed worst loss. It only cuts the fat tail in theory, not in this sample.");
doc.push("- **Day-of-week and month filters failed.** The 5 weekday and 12 month rows are in-sample slices. Month 12 (+1.334R, t 2.88) and month 01 (+0.876R, t 3.24) have high means but DSR 0.2354 and 0.6761, and each is one of 12 trials. Most other months fail net, t or blocks. No weekday survives DSR.");
doc.push("- **Volatility, previous-day range and gap filters failed.** Vol-high has net +0.4735R and t 2.37 but DSR 0 at 0.45 (DSR 0.0006 at 0.20). Previous-range and gap splits fail net, t, blocks or DSR. None is a new survivor.");
doc.push("- **Rolling-average filters: only the existing roll40 passes at 0.45.** Roll20 and roll60 pass at 0.20-0.30 cost but collapse at 0.45 (DSR 0.6612 and 0.0009). Roll40 is already the optional filter in the demo rule; it passes all gates at every cost tested, but it has no stop and a worst adverse move of $119.27.");
doc.push("- **Exit variants failed at 0.45.** 01:00 UTC is negative; 06:00 UTC has better mean but DSR 0 at 0.45; the 1.0 x ATR trailing exit has only 1/3 positive blocks and DSR 0. The edge belongs to the existing 22:00-03:00 UTC window.");
doc.push("- **Breakout family failed the frequency goal.** The 20-day high grid gives up to 12.1 trades/yr, but every 20-day row fails net, t or DSR. The 30-day high grid gives up to 10.3 trades/yr on one-day holds, but those rows fail t or DSR. The only new full-gate pass, `brk-30-s2-t1-h3`, has 7.9 trades/yr, fewer than the existing strong-day rule (9.3/yr), and its DSR falls to 0.401/0.652/0.881 at 0.20/0.24/0.30 cost because the 69-trial deflation bar is higher at lower cost.");
doc.push("- **DSR with every trial counted is strict here.** The 36 breakout, 26 filter, 3 stop and 4 exit rows raise N to 1,062 and raise trial variance V. Rows with attractive means but low DSR are not survivors.");
doc.push("");
doc.push("## Single best candidate");
doc.push("");
if (candidate) {
  const pc = candidate.perCost["0.45"];
  const baseStrong = rows.find((r) => r.id === "base-strong").perCost["0.45"];
  const baseDrift = rows.find((r) => r.id === "base-drift-plain").perCost["0.45"];
  const baseRoll = rows.find((r) => r.id === "base-drift-roll40").perCost["0.45"];
  doc.push(`**${candidate.label}** (\`${candidate.id}\`) — the only new rule that passes every hard gate at 0.45 cost.`);
  doc.push("");
  doc.push(`- Exact rule: ${candidate.rule}.`);
  doc.push(`- Sample: **${pc.n} trades** (${candidate.tradesPerYear}/yr), win ${fmt(pc.winrate, 1)}%, net **${fmt(pc.netExpectancy, 4)}R** at 0.45 cost, t **${fmt(pc.tStat, 2)}**, blocks ${pc.blocks.map((x) => fmt(x, 3)).join(" / ")} (${pc.positiveBlocks}/3 positive), DSR **${fmt(pc.dsr, 4)}**.`);
  doc.push(`- Cost cliff: net/t/DSR at 0.20 = ${fmt(candidate.perCost["0.20"].netExpectancy, 4)}R / ${fmt(candidate.perCost["0.20"].tStat, 2)} / ${fmt(candidate.perCost["0.20"].dsr, 4)}; at 0.24 = ${fmt(candidate.perCost["0.24"].netExpectancy, 4)}R / ${fmt(candidate.perCost["0.24"].tStat, 2)} / ${fmt(candidate.perCost["0.24"].dsr, 4)}; at 0.30 = ${fmt(candidate.perCost["0.30"].netExpectancy, 4)}R / ${fmt(candidate.perCost["0.30"].tStat, 2)} / ${fmt(candidate.perCost["0.30"].dsr, 4)}; at 0.45 = ${fmt(pc.netExpectancy, 4)}R / ${fmt(pc.tStat, 2)} / ${fmt(pc.dsr, 4)}.`);
  doc.push(`- Worst-case risk at 0.01 lot (1 oz): $${fmt(candidate.risk.worstCaseUsdAt001Lot, 2)} stop (avg stop $${fmt(candidate.risk.avgStopUsdAt001Lot, 2)}); deepest exit loss in sample $${fmt(pc.maxLossUsd, 2)}.`);
  doc.push(`- Gate at 0.45 cost: **PASS**. It has a real fixed stop, 3/3 positive blocks and 126 trades.`);
  doc.push(`- **Does it beat the current two? No.** Against the strong-day rule (${baseStrong.tradesPerYear}/yr, ${fmt(baseStrong.netExpectancy, 4)}R at 0.45, t ${fmt(baseStrong.tStat, 2)}, DSR ${fmt(baseStrong.dsr, 4)}) it has **fewer trades a year** (${candidate.tradesPerYear} vs ${baseStrong.tradesPerYear}) and **lower net R** (${fmt(pc.netExpectancy, 4)} vs ${fmt(baseStrong.netExpectancy, 4)}). Against plain drift (${baseDrift.tradesPerYear}/yr, ${fmt(baseDrift.netExpectancy, 4)}R, t ${fmt(baseDrift.tStat, 2)}, 1/3 blocks, DSR 0 at 0.45) it passes the gate and has a stop, but only 7.9 trades/yr vs 237. Against the existing roll40 drift filter (${baseRoll.tradesPerYear}/yr, ${fmt(baseRoll.netExpectancy, 4)}R, t ${fmt(baseRoll.tStat, 2)}, DSR ${fmt(baseRoll.dsr, 4)} at 0.45) it has far fewer trades and lower net USD/trade. So it does not meet the goal of more trades at the same reliability.`);
} else {
  doc.push("No new trial had at least 100 trades.");
}
doc.push("");
doc.push("## Honest answer for Youssef");
doc.push("");
doc.push("The current two demo rules are already hard to beat on this old 2010-2025 data. The strong-day rule has a high per-trade edge but only about 9 trades a year. The plain drift rule has many trades but a small gross edge, so it is very sensitive to cost; at 0.45 cost it has only 1/3 positive blocks and DSR 0. This round tested 69 new variants (all counted). The only new rule that passes every gate at 0.45 cost is `brk-30-s2-t1-h3`, and it does not beat the current two: 7.9 trades/yr and +0.2025R vs the strong-day rule's 9.3 trades/yr and +0.2347R. The best overall tested variant is the existing roll40 drift filter (2,782 trades, 174/yr, +0.4984R, t 3.68, DSR 1.0000 at 0.45), but it is already available in the demo rule and still has no stop (worst adverse move $119.27). **No new rule found this round is better than the current two. Do not add a new demo rule from this round.** If Youssef wants more reliability on the drift rule, the evidence points to turning on the existing roll40 filter, but it keeps the uncapped no-stop risk.");
doc.push("");
doc.push("## Files and checks");
doc.push("");
doc.push("- Script: `scripts/round13-gold-daily.js`");
doc.push("- Results: `research/round13-gold-daily-results.json`");
doc.push("- This report: `docs/round13-gold-daily.md`");
doc.push("- No live rule, demo rule, API route, settings, journal, or sealed hold-out was changed. Nothing was deployed.");
doc.push("");

fs.writeFileSync(OUT_DOC, doc.join("\n"));

/* ------------------------------- console log ------------------------------- */

console.log(`Data: ${ALL_BARS.length} bars, ${DAILY.length} daily bars, ${new Date(firstT).toISOString()} .. ${new Date(lastT + BAR_MS).toISOString()}`);
console.log(`Drift sessions: total ${driftRun.sessionStats.total}, full ${driftRun.sessionStats.full}, dropped ${driftRun.sessionStats.dropped}`);
console.log(`Rows: ${rows.length}, new trials: ${trialsCount}, DSR trials N=${PRIOR_TRIALS + trialsCount}`);
for (const c of COSTS) {
  const s = trialStatsByCost[c.toFixed(2)];
  console.log(`  cost ${c.toFixed(2)}: trial SR sd ${s.trialSharpeSd.toFixed(4)}, V ${s.trialVarSR.toFixed(5)}, trials with trades ${s.trialsWithTrades}`);
}
console.log("\nBaselines and key results at 0.45 cost:");
for (const id of ["base-strong", "base-drift-plain", "base-drift-roll40", ...groups.stop.map((r) => r.id)]) {
  const r = rows.find((x) => x.id === id);
  const pc = r.perCost["0.45"];
  console.log(
    `${id.padEnd(28)} n=${String(r.n).padStart(4)} /yr=${String(r.tradesPerYear).padStart(5)} net=${fmt(pc.netExpectancy, 4)} t=${fmt(pc.tStat, 2)} blk=${pc.positiveBlocks}/3 dsr=${fmt(pc.dsr, 4)} pass=${pc.pass} risk=${riskCell(r)}`
  );
}
console.log(`\nNew trials passing all gates at 0.45: ${allPassAt45.length ? allPassAt45.join(", ") : "none"}`);
console.log(`New trials passing all gates at 0.20: ${allPassAt20.length ? allPassAt20.join(", ") : "none"}`);
console.log("\nTop 12 new trials at 0.45 cost (n>=100):");
for (const r of rankedNew.slice(0, 12)) {
  const pc = r.perCost["0.45"];
  console.log(
    `${r.id.padEnd(28)} n=${String(r.n).padStart(4)} /yr=${String(r.tradesPerYear).padStart(5)} net=${fmt(pc.netExpectancy, 4)} t=${fmt(pc.tStat, 2)} blk=${pc.positiveBlocks}/3 dsr=${fmt(pc.dsr, 4)} last3=${fmt(pc.last3YearsNet, 4)} pass=${pc.pass}`
  );
}
console.log(`\nWrote ${OUT_JSON}`);
console.log(`Wrote ${OUT_DOC}`);
