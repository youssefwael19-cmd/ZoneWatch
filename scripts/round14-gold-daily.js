#!/usr/bin/env node
/**
 * Round 14 — gold daily stress test and untested families (research only).
 *
 * Reads the old 16-year XAUUSD 15m series before the sealed hold-out cut,
 * verifies the pre-registered Round 14 grid, runs every pre-registered row,
 * counts every new row as a trial in N and in trial variance V, and writes:
 *   research/round14-gold-daily-results.json
 *   docs/round14-gold-daily.md
 *
 * Nothing here touches live rules, demo rules, APIs, settings, journal, or the
 * sealed hold-out.
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const ROOT = path.resolve(__dirname, "..");
const DATA_FILE = path.join(ROOT, "research", "gold-long", "xauusd-15m.json");
const R13_JSON = path.join(ROOT, "research", "round13-gold-daily-results.json");
const PREREG_DEF = path.join(ROOT, "scripts", "rounds", "round14-gold-daily.json");
const PREREG_REC = path.join(ROOT, "scripts", "rounds", "round14-gold-daily.preregistration.json");
const HOLDOUT_CUT = "2026-12-10T00:00:00Z";
const OUT_JSON = path.join(ROOT, "research", "round14-gold-daily-results.json");
const OUT_DOC = path.join(ROOT, "docs", "round14-gold-daily.md");

const BAR_MS = 15 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const DAY_START_MS = 22 * HOUR_MS;
const COSTS = [0.2, 0.24, 0.3, 0.45];
const BASE_COST = 0.45;
const MIN_TRADES = 100;
const MIN_EXPECTANCY = 0.08;
const MIN_TSTAT = 2.0;
const MIN_BLOCKS = 2;
const MIN_DSR = 0.95;
const BLOCKS = 3;

/* ------------------------ verify pre-registration ------------------------ */

function verifyPreregistration() {
  const def = JSON.parse(fs.readFileSync(PREREG_DEF, "utf8"));
  const rec = JSON.parse(fs.readFileSync(PREREG_REC, "utf8"));
  const hash = crypto.createHash("sha256").update(JSON.stringify(def)).digest("hex");
  if (hash !== rec.definitionHash) {
    throw new Error("Round 14 definition changed after pre-registration");
  }
  return { def, rec, hash };
}
const { def: PREREG_DEF_OBJ, rec: PREREG_REC_OBJ } = verifyPreregistration();
const PREREG_TRIAL_IDS = PREREG_DEF_OBJ.newTrials.map((t) => t.id);
if (PREREG_TRIAL_IDS.length !== PREREG_DEF_OBJ.totalNewTrials) {
  throw new Error("pre-registered trial count mismatch");
}

/* --------------------------------- maths --------------------------------- */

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
function pearson(xs, ys) {
  const n = Math.min(xs.length, ys.length);
  if (n < 2) return null;
  const mx = mean(xs);
  const my = mean(ys);
  let cov = 0;
  let vx = 0;
  let vy = 0;
  for (let i = 0; i < n; i++) {
    cov += (xs[i] - mx) * (ys[i] - my);
    vx += (xs[i] - mx) ** 2;
    vy += (ys[i] - my) ** 2;
  }
  if (!(vx > 0) || !(vy > 0)) return null;
  return cov / Math.sqrt(vx * vy);
}
function maxDrawdown(values) {
  let eq = 0;
  let peak = 0;
  let dd = 0;
  for (const v of values) {
    eq += v;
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
  const sr = srTrade * Math.sqrt(n / YEARS);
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
  return { bars, firstT: bars[0].t, lastT: bars[bars.length - 1].t };
}
const { bars: ALL_BARS, firstT, lastT } = loadData();
const YEARS = (lastT + BAR_MS - firstT) / (365.25 * DAY_MS);
if (lastT >= Date.parse(HOLDOUT_CUT)) throw new Error("hold-out bar found");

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

const ATR = new Array(DAILY.length).fill(null);
for (let i = 14; i < DAILY.length; i++) {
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
function lowLookback(i, n) {
  if (i < n) return null;
  let lo = Infinity;
  for (let k = i - n; k <= i - 1; k++) if (DAILY[k].l < lo) lo = DAILY[k].l;
  return lo;
}
const PERIOD_START = firstT;
const PERIOD_END = lastT + BAR_MS;
const BLOCK_BOUNDS = [0, 1, 2, 3].map((k) => PERIOD_START + ((PERIOD_END - PERIOD_START) * k) / 3);
function blockOf(t) {
  if (t < BLOCK_BOUNDS[1]) return 0;
  if (t < BLOCK_BOUNDS[2]) return 1;
  return 2;
}

/* ------------------------------ simulation ------------------------------ */

function simulateLong({
  entryIdx,
  startIdx = null,
  entryPriceOverride = null,
  cutoffT,
  stopPrice = null,
  targetPrice = null,
  trailAtr = null,
}) {
  const entryBar = ALL_BARS[entryIdx];
  if (!entryBar) return null;
  const entryPrice = entryPriceOverride != null ? Number(entryPriceOverride) : entryBar.o;
  if (!(entryPrice > 0)) return null;
  const firstScan = startIdx != null ? startIdx : entryIdx;
  let bestHigh = entryPrice;
  let trailStop = null;
  let exitPrice = null;
  let exitT = null;
  let outcome = null;
  let minLow = entryPrice;
  let maxHigh = entryPrice;
  let lastBar = null;
  for (let j = firstScan; j < ALL_BARS.length; j++) {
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
  return {
    entryT: entryBar.t,
    exitT,
    entryPrice,
    exitPrice,
    stopPrice,
    targetPrice,
    move: exitPrice - entryPrice,
    outcome,
    minLow,
    maxHigh,
    mae: Math.max(0, entryPrice - minLow),
  };
}

function makeTrade({
  entryDayIdx,
  entryIdx = null,
  startIdx = null,
  entryPriceOverride = null,
  cutoffT,
  risk = null,
  stopPrice = null,
  targetPrice = null,
  trailAtr = null,
  meta = {},
}) {
  const day = DAILY[entryDayIdx];
  const eIdx = entryIdx != null ? entryIdx : day.startIdx;
  const sim = simulateLong({
    entryIdx: eIdx,
    startIdx,
    entryPriceOverride,
    cutoffT,
    stopPrice,
    targetPrice,
    trailAtr,
  });
  if (!sim) return null;
  // risk != null: R = stop distance. risk == null: 1R = 1 USD/oz on the 1 oz lot.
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

/* ------------------------------ base rules ------------------------------ */

function runStrong() {
  const trades = [];
  for (let i = 199; i < DAILY.length - 1; i++) {
    const b = DAILY[i];
    const a = ATR[i];
    if (!(a > 0) || !Number.isFinite(SMA200[i])) continue;
    const hi = highLookback(i, 50);
    if (hi == null || !(b.c > SMA200[i]) || !(b.c > hi) || !(b.c - b.o > 0.6 * a)) continue;
    const entryDayIdx = i + 1;
    const entryDay = DAILY[entryDayIdx];
    if (!entryDay) continue;
    const entryPrice = ALL_BARS[entryDay.startIdx].o;
    const risk = 0.45 * a;
    const tr = makeTrade({
      entryDayIdx,
      cutoffT: entryDay.t + 8 * HOUR_MS,
      risk,
      stopPrice: entryPrice - risk,
      targetPrice: entryPrice + 0.6 * risk,
      meta: { signalDayIdx: i, signalT: b.t, atr: a },
    });
    if (tr) trades.push(tr);
  }
  return trades;
}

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
function runDriftPlain() {
  const trades = [];
  const sessionStats = { total: 0, full: 0, dropped: 0 };
  for (let i = 0; i < DAILY.length; i++) {
    const day = DAILY[i];
    const utcDow = new Date(day.t).getUTCDay();
    if (!(utcDow >= 0 && utcDow <= 4)) continue;
    sessionStats.total += 1;
    const fsInfo = isFullDriftSession(day);
    if (!fsInfo.full) {
      sessionStats.dropped += 1;
      continue;
    }
    sessionStats.full += 1;
    const tr = makeTrade({
      entryDayIdx: i,
      cutoffT: day.t + 5 * HOUR_MS,
      meta: { dayT: day.t, utcDow },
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
function walkForwardRoll40(trades, priorLookback = 50) {
  const m40 = new Array(trades.length).fill(null);
  for (let k = 40; k < trades.length; k++) {
    let s = 0;
    for (let j = k - 40; j < k; j++) s += trades[j].move;
    m40[k] = s / 40;
  }
  const out = [];
  for (let k = 0; k < trades.length; k++) {
    if (k < 40 + priorLookback) continue;
    let s = 0;
    let ok = true;
    for (let j = k - priorLookback; j < k; j++) {
      if (m40[j] == null) { ok = false; break; }
      s += m40[j];
    }
    if (!ok) continue;
    if (s / priorLookback < 0) continue;
    out.push(trades[k]);
  }
  return out;
}

/* ------------------------------- summaries ------------------------------- */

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
  const maxLossUsd = n ? Math.max(...trades.map((t) => -(t.move))) : null;
  return {
    n,
    tradesPerYear: Number((n / YEARS).toFixed(1)),
    winrate: n ? Number(((rs.filter((r) => r > 0).length / n) * 100).toFixed(1)) : null,
    grossExpectancy: n ? Number(mean(gross).toFixed(4)) : null,
    netExpectancy: n ? Number(mean(rs).toFixed(4)) : null,
    tStat: tStat(rs) == null ? null : Number(tStat(rs).toFixed(2)),
    maxDrawdownR: n ? Number(maxDrawdown(rs).toFixed(2)) : 0,
    maxLosingStreak: maxLosingStreak(rs),
    blocks: blockExp.map((x) => (x == null ? null : Number(x.toFixed(3)))),
    positiveBlocks,
    positiveYears: posYears,
    yearsWithTrades: years.size,
    last3YearsNet: last3.length ? Number(mean(last3).toFixed(4)) : null,
    avgStopUsd: stopUsd.length ? Number(mean(stopUsd).toFixed(2)) : null,
    worstStopUsd: stopUsd.length ? Number(Math.max(...stopUsd).toFixed(2)) : null,
    worstAdverseUsd: n ? Number(Math.max(...maeUsd).toFixed(2)) : null,
    maxLossUsd: maxLossUsd == null ? null : Number(maxLossUsd.toFixed(2)),
    stopped: trades.filter((t) => t.outcome === "stop").length,
    targeted: trades.filter((t) => t.outcome === "target").length,
    timeExited: trades.filter((t) => t.outcome === "time").length,
    trailed: trades.filter((t) => t.outcome === "trail").length,
    rs,
  };
}

const rows = [];
const groups = { baseline: [], stability: [], tailcut: [], meanrev: [], weekly: [], dip: [] };
const NEW_TRIAL_IDS = new Set(PREREG_TRIAL_IDS);

function addRow({ id, family, label, rule, trades, isNewTrial, note = "", extra = {} }) {
  if (!trades) return;
  const perCost = {};
  for (const c of COSTS) perCost[c.toFixed(2)] = describeTrades(trades, c);
  const c45 = perCost["0.45"];
  const hasFixedStop = trades.some((t) => t.stopPrice != null);
  const hasTrailingStop = trades.some((t) => t.trailAtr != null);
  const noStop = trades.every((t) => t.stopPrice == null && t.trailAtr == null);
  const row = {
    id,
    family,
    label,
    rule,
    note,
    extra,
    isNewTrial,
    n: trades.length,
    tradesPerYear: c45.tradesPerYear,
    risk: {
      hasFixedStop,
      hasTrailingStop,
      noStop,
      avgStopUsdAt001Lot: c45.avgStopUsd,
      worstCaseUsdAt001Lot: hasFixedStop ? c45.worstStopUsd : c45.worstAdverseUsd,
      worstExitLossUsd: c45.maxLossUsd,
      note: noStop
        ? "No stop loss. Risk is uncapped until the time exit; USD figures are the worst adverse move seen in the sample at 0.01 lot (1 oz)."
        : hasTrailingStop
          ? "Trailing stop after the first bar; USD figure is the worst adverse move seen before exit at 0.01 lot (1 oz)."
          : "Fixed stop/cut. At 0.01 lot (1 oz), the stop distance in USD/oz equals the USD risk. Worst case is the widest stop in the sample.",
    },
    perCost,
    _trades: trades,
  };
  rows.push(row);
  groups[family].push(row);
}

// Baselines (already counted in earlier rounds; reference rows only).
const strongTrades = runStrong();
addRow({
  id: "base-strong",
  family: "baseline",
  label: "Existing strong-day break same-day",
  rule: "close>SMA200, close>prior 50-day high, body>0.6 ATR14; buy next 22:00 UTC open; stop 0.45 ATR14; target 0.6R; exit 06:00 UTC",
  trades: strongTrades,
  isNewTrial: false,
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
});
const driftRoll40 = rollFilter(driftPlain, 40);
addRow({
  id: "base-drift-roll40",
  family: "baseline",
  label: "Existing everyday drift + roll40 filter",
  rule: "plain drift but skip a day when the prior 40 days' average 22:00-03:00 move is negative",
  trades: driftRoll40,
  isNewTrial: false,
});

// Part 1: walk-forward filter (new trial).
const wfRoll40 = walkForwardRoll40(driftPlain, 50);
addRow({
  id: "wf-roll40-50ma",
  family: "stability",
  label: "Walk-forward roll40 filter (50-day MA of rolling-40 quantity)",
  rule: "plain drift; trade only when the 50-day moving average of the rolling-40-day average 22:00-03:00 move is >= 0; only days strictly before the trade day are used",
  trades: wfRoll40,
  isNewTrial: true,
  note: "New trial; walk-forward version of the existing roll40 filter.",
});

// Part 2: fixed USD/oz tail cuts (3 new trials).
for (const cut of [40, 60, 80]) {
  const trades = [];
  for (const base of driftPlain) {
    const day = DAILY[base.dayIdx];
    const entryPrice = base.entryPrice;
    const tr = makeTrade({
      entryDayIdx: base.dayIdx,
      cutoffT: day.t + 5 * HOUR_MS,
      risk: null, // 1R = 1 USD/oz, same as plain drift
      stopPrice: entryPrice - cut,
      meta: { dayT: day.t, utcDow: base.utcDow, cutUsd: cut },
    });
    if (tr) trades.push(tr);
  }
  addRow({
    id: `tail-${cut}`,
    family: "tailcut",
    label: `Drift fixed cut ${cut} USD/oz`,
    rule: `plain drift; exit early only when the adverse move from entry reaches ${cut} USD/oz; otherwise exit 03:00 UTC`,
    trades,
    isNewTrial: true,
  });
}

// Part 3a: mean reversion (2 entries x 3 exits = 6 new trials).
for (const entryType of ["prevlow", "low5"]) {
  for (const holdDays of [1, 2, 3]) {
    const trades = [];
    let nextAllowed = 0;
    for (let i = 199; i < DAILY.length - 2; i++) {
      if (i < nextAllowed) continue;
      let signal = false;
      if (entryType === "prevlow") {
        signal = i >= 1 && DAILY[i].c < DAILY[i - 1].l;
      } else {
        const lo = lowLookback(i, 5);
        signal = lo != null && DAILY[i].c < lo;
      }
      if (!signal) continue;
      const a = ATR[i];
      if (!(a > 0)) continue;
      const entryDayIdx = i + 1;
      if (!DAILY[entryDayIdx] || !DAILY[entryDayIdx + holdDays]) continue;
      const entryPrice = ALL_BARS[DAILY[entryDayIdx].startIdx].o;
      const cutoffT = DAILY[entryDayIdx + holdDays].t;
      const tr = makeTrade({
        entryDayIdx,
        cutoffT,
        risk: a,
        stopPrice: entryPrice - a,
        meta: { signalDayIdx: i, signalT: DAILY[i].t, entryType, holdDays, atr: a },
      });
      if (!tr) continue;
      trades.push(tr);
      const exitDayStart = dayStartOf(tr.exitT - BAR_MS);
      const exitDayIdx = DAILY_IDX.get(exitDayStart);
      nextAllowed = (exitDayIdx == null ? entryDayIdx + holdDays - 1 : exitDayIdx) + 1;
    }
    const entryLabel = entryType === "prevlow" ? "close below prior day low" : "close below prior 5-day low";
    addRow({
      id: `mr-${entryType}-h${holdDays}`,
      family: "meanrev",
      label: `Mean reversion: ${entryLabel}, hold ${holdDays}d`,
      rule: `daily ${entryLabel}; buy next 22:00 UTC open; stop 1 x ATR14; time exit at close of holding day ${holdDays}; one open trade at a time`,
      trades,
      isNewTrial: true,
    });
  }
}

// Part 3b: weekly rule (2 new trials: no filter and SMA200).
for (const useSma of [false, true]) {
  const trades = [];
  for (let i = 1; i < DAILY.length; i++) {
    const day = DAILY[i];
    if (new Date(day.t).getUTCDay() !== 1) continue; // Monday 22:00 UTC
    if (useSma) {
      if (i < 1 || SMA200[i - 1] == null || !(DAILY[i - 1].c > SMA200[i - 1])) continue;
    }
    const tr = makeTrade({
      entryDayIdx: i,
      cutoffT: day.t + 4 * DAY_MS - 2 * HOUR_MS, // Monday 22:00 -> Friday 20:00
      meta: { weekT: day.t, useSma },
    });
    if (tr) trades.push(tr);
  }
  addRow({
    id: useSma ? "weekly-sma200" : "weekly-no-filter",
    family: "weekly",
    label: useSma ? "Weekly: Monday 22:00 -> Friday 20:00, SMA200 filter" : "Weekly: Monday 22:00 -> Friday 20:00, no filter",
    rule: `buy first bar at/after Monday 22:00 UTC open; exit last bar before Friday 20:00 UTC close; no stop${useSma ? "; only if last completed daily close before entry > SMA200" : ""}`,
    trades,
    isNewTrial: true,
  });
}

// Part 3c: intraday dip entry inside the drift window (1 new trial).
{
  const trades = [];
  let dipEligible = 0;
  let dipMaxDrop = 0;
  for (const base of driftPlain) {
    const i = base.dayIdx;
    const day = DAILY[i];
    const firstBar = ALL_BARS[day.startIdx];
    if (firstBar.t !== day.t) continue; // requires the 22:00 UTC bar
    dipEligible += 1;
    const drop = firstBar.o - firstBar.c;
    if (drop > dipMaxDrop) dipMaxDrop = drop;
    const a = i >= 1 ? ATR[i - 1] : null;
    if (!(a > 0)) continue;
    if (!(firstBar.c < firstBar.o - 0.5 * a)) continue;
    const tr = makeTrade({
      entryDayIdx: i,
      entryIdx: day.startIdx,
      startIdx: day.startIdx + 1,
      entryPriceOverride: firstBar.c,
      cutoffT: day.t + 5 * HOUR_MS,
      risk: null,
      meta: { dayT: day.t, utcDow: base.utcDow, atr: a, dip: firstBar.o - firstBar.c },
    });
    if (tr) trades.push(tr);
  }
  addRow({
    id: "dip-22-close-0.5atr",
    family: "dip",
    label: "Intraday dip: 22:00 bar closes >0.5 ATR below open",
    rule: "if the 22:00 UTC 15m bar closes more than 0.5 x prior-day ATR14 below its open, buy at that close; exit 03:00 UTC; no stop",
    trades,
    isNewTrial: true,
    extra: {
      eligibleDays: dipEligible,
      maxDropUsd: Number(dipMaxDrop.toFixed(2)),
      atrDefinition: "prior completed daily ATR14",
    },
  });
}

/* ----------------------- verify trial list and DSR ----------------------- */

const actualNewIds = rows.filter((r) => r.isNewTrial).map((r) => r.id);
const missing = PREREG_TRIAL_IDS.filter((id) => !actualNewIds.includes(id));
const extra = actualNewIds.filter((id) => !PREREG_TRIAL_IDS.includes(id));
if (missing.length || extra.length) {
  throw new Error(`trial list mismatch: missing=${missing.join(",")} extra=${extra.join(",")}`);
}

// Prior trial Sharpes from Round 13 (69 new trials at each cost).
const r13 = JSON.parse(fs.readFileSync(R13_JSON, "utf8"));
const r13TrialIds = r13.trialIds || [];
const priorSharpes = {};
for (const c of COSTS) {
  const key = c.toFixed(2);
  const arr = [];
  for (const id of r13TrialIds) {
    const r = r13.rows.find((x) => x.id === id);
    const s = r && r.perCost && r.perCost[key] && r.perCost[key].sharpeAnnual;
    if (Number.isFinite(s)) arr.push(s);
  }
  priorSharpes[key] = arr;
}

const PRIOR_TRIALS = (r13.gate && r13.gate.dsrTrials) || 1062; // 993 Round 11 + 69 Round 13
const DSR_TRIALS = PRIOR_TRIALS + actualNewIds.length;
const trialStatsByCost = {};
for (const c of COSTS) {
  const key = c.toFixed(2);
  const sharpes = [...priorSharpes[key]];
  for (const id of actualNewIds) {
    const row = rows.find((r) => r.id === id);
    const rs = row._trades.map((t) => netR(t, c));
    const sd = stdev(rs);
    if (rs.length >= 2 && sd > 0) sharpes.push((mean(rs) / sd) * Math.sqrt(rs.length / YEARS));
    else sharpes.push(0); // zero/one-trade row: counted as a trial with Sharpe 0
  }
  const V = Math.max(sampleVar(sharpes), 1e-8);
  trialStatsByCost[key] = {
    cost: c,
    round13PriorSharpes: priorSharpes[key].length,
    round14NewSharpes: sharpes.length - priorSharpes[key].length,
    trialsWithTrades: sharpes.length,
    trialVarSR: V,
    trialSharpeSd: Math.sqrt(V),
    dsrTrials: DSR_TRIALS,
    priorTrials: PRIOR_TRIALS,
    round14NewTrials: actualNewIds.length,
  };
}

for (const row of rows) {
  for (const c of COSTS) {
    const key = c.toFixed(2);
    const pc = row.perCost[key];
    const dsrInfo = deflatedSharpe({
      rs: pc.rs,
      trialVarSR: trialStatsByCost[key].trialVarSR,
      trials: DSR_TRIALS,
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
function dsrSr0(info) {
  return info.sr0 == null ? null : Number(info.sr0.toFixed(3));
}

/* ------------------------- Part 1 stability stats ------------------------- */

const roll40Net45 = driftRoll40.map((t) => netR(t, 0.45));
function yearOf(trade) {
  return new Date(trade.entryT).getUTCFullYear();
}
function periodStats(trades, fromYear, toYear, cost = 0.45) {
  const arr = trades.filter((t) => {
    const y = yearOf(t);
    return y >= fromYear && y <= toYear;
  });
  const rs = arr.map((t) => netR(t, cost));
  return {
    fromYear,
    toYear,
    n: arr.length,
    tradesPerYear: Number((arr.length / (toYear - fromYear + 1)).toFixed(1)),
    winrate: arr.length ? Number(((rs.filter((r) => r > 0).length / arr.length) * 100).toFixed(1)) : null,
    netExpectancy: arr.length ? Number(mean(rs).toFixed(4)) : null,
    tStat: tStat(rs) == null ? null : Number(tStat(rs).toFixed(2)),
    totalR: Number(rs.reduce((a, b) => a + b, 0).toFixed(2)),
  };
}
const subPeriods = [
  periodStats(driftRoll40, 2010, 2013),
  periodStats(driftRoll40, 2014, 2017),
  periodStats(driftRoll40, 2018, 2021),
  periodStats(driftRoll40, 2022, 2025),
];
const yearsList = [];
for (let y = 2010; y <= 2025; y++) yearsList.push({ year: y, ...periodStats(driftRoll40, y, y) });
const positiveYears = yearsList.filter((y) => y.netExpectancy != null && y.netExpectancy > 0).length;
const positiveYearsShare = Number((positiveYears / yearsList.length * 100).toFixed(1));
const rolling3y = [];
for (let end = 2012; end <= 2025; end++) {
  const s = periodStats(driftRoll40, end - 2, end);
  rolling3y.push({ window: `${end - 2}-${end}`, startYear: end - 2, endYear: end, ...s });
}

/* ------------------------- Part 4 portfolio stats ------------------------- */

function portfolioView(strong, drift, label) {
  const perCost = {};
  for (const c of COSTS) {
    const key = c.toFixed(2);
    const dayMap = new Map();
    function add(dayT, side, pnl) {
      let row = dayMap.get(dayT);
      if (!row) {
        row = { dayT, strong: 0, drift: 0, hasStrong: false, hasDrift: false };
        dayMap.set(dayT, row);
      }
      row[side] += pnl;
      row[`has${side === "strong" ? "Strong" : "Drift"}`] = true;
    }
    for (const t of strong) add(dayStartOf(t.entryT), "strong", t.move - c);
    for (const t of drift) add(dayStartOf(t.entryT), "drift", t.move - c);
    const days = [...dayMap.values()].sort((a, b) => a.dayT - b.dayT);
    const strongSeries = days.map((d) => d.strong);
    const driftSeries = days.map((d) => d.drift);
    const combinedSeries = days.map((d) => d.strong + d.drift);
    const overlap = days.filter((d) => d.hasStrong && d.hasDrift);
    let worstDay = null;
    for (const d of days) {
      const pnl = d.strong + d.drift;
      if (!worstDay || pnl < worstDay.pnlUsd) {
        worstDay = { day: new Date(d.dayT).toISOString(), pnlUsd: Number(pnl.toFixed(3)), strong: Number(d.strong.toFixed(3)), drift: Number(d.drift.toFixed(3)) };
      }
    }
    const allTrades = [];
    for (const t of strong) allTrades.push({ exitT: t.exitT, pnlUsd: t.move - c });
    for (const t of drift) allTrades.push({ exitT: t.exitT, pnlUsd: t.move - c });
    allTrades.sort((a, b) => a.exitT - b.exitT);
    const tradePnlSeries = allTrades.map((x) => x.pnlUsd);
    const totalUsd = combinedSeries.reduce((a, b) => a + b, 0);
    const nTrades = allTrades.length;
    perCost[key] = {
      cost: c,
      trades: nTrades,
      tradesPerYear: Number((nTrades / YEARS).toFixed(1)),
      totalUsd: Number(totalUsd.toFixed(2)),
      perYearUsd: Number((totalUsd / YEARS).toFixed(2)),
      expectancyUsdPerTrade: nTrades ? Number((totalUsd / nTrades).toFixed(3)) : null,
      winrate: nTrades ? Number(((tradePnlSeries.filter((x) => x > 0).length / nTrades) * 100).toFixed(1)) : null,
      tStat: tStat(tradePnlSeries) == null ? null : Number(tStat(tradePnlSeries).toFixed(2)),
      maxDrawdownDailyUsd: Number(maxDrawdown(combinedSeries).toFixed(2)),
      maxDrawdownTradeUsd: Number(maxDrawdown(tradePnlSeries).toFixed(2)),
      worstSingleDayUsd: worstDay ? worstDay.pnlUsd : null,
      worstSingleDay: worstDay ? worstDay.day : null,
      correlationDailyPnl: (() => {
        const r = pearson(strongSeries, driftSeries);
        return r == null ? null : Number(r.toFixed(3));
      })(),
      correlationOverlapDays: (() => {
        const r = pearson(overlap.map((d) => d.strong), overlap.map((d) => d.drift));
        return r == null ? null : Number(r.toFixed(3));
      })(),
      daysBothOpen: overlap.length,
      daysBothOpenPerYear: Number((overlap.length / YEARS).toFixed(1)),
      tradingDaysWithEitherRule: days.length,
    };
  }
  return { label, perCost };
}
const combinedRoll40 = portfolioView(strongTrades, driftRoll40, "Strong-day + drift roll40");
const combinedPlain = portfolioView(strongTrades, driftPlain, "Strong-day + drift plain");

/* --------------------------------- output --------------------------------- */

for (const row of rows) delete row._trades;

const output = {
  generatedAt: new Date().toISOString(),
  researchOnly: true,
  holdoutTouched: false,
  holdoutCut: HOLDOUT_CUT,
  preregistration: {
    definitionFile: "scripts/rounds/round14-gold-daily.json",
    recordFile: "scripts/rounds/round14-gold-daily.preregistration.json",
    registeredAt: PREREG_REC_OBJ.registeredAt,
    definitionHash: PREREG_REC_OBJ.definitionHash,
    newTrialIds: PREREG_TRIAL_IDS,
  },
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
    round14NewTrials: actualNewIds.length,
    dsrTrials: DSR_TRIALS,
    costsUsdPerOzRoundTrip: COSTS,
    costBaseUsdPerOzRoundTrip: BASE_COST,
  },
  dsrNote:
    "Bailey & Lopez de Prado DSR. Per-trade Sharpe = mean(R)/sd(R), annualised by sqrt(trades per year) with a fixed 16-year span. Trial variance V is measured across all 82 counted trial rows at each cost (69 Round 13 new trials + 13 Round 14 new trials; failures included). N = 993 prior Round 11 trials + 69 Round 13 trials + 13 Round 14 trials = 1075. Blocks are three equal chronological calendar thirds of 2010-2025. Subperiod and rolling-year rows are diagnostics of the existing roll40 filter, not new trials.",
  trialStatsByCost,
  part1Stability: {
    rule: "Existing roll40 drift filter (in-sample: prior 40 days' average 22:00-03:00 move >= 0)",
    subPeriods,
    years: yearsList,
    positiveYears,
    yearsWithTrades: yearsList.length,
    positiveYearsShare,
    rolling3y,
    walkForwardTrades: rows.find((r) => r.id === "wf-roll40-50ma") ? rows.find((r) => r.id === "wf-roll40-50ma").n : 0,
  },
  trialIds: actualNewIds,
  groups: Object.fromEntries(Object.entries(groups).map(([k, arr]) => [k, arr.map((r) => r.id)])),
  rows,
  portfolio: {
    baseCost: BASE_COST,
    combinedRoll40,
    combinedPlain,
  },
};
fs.mkdirSync(path.dirname(OUT_JSON), { recursive: true });
fs.writeFileSync(OUT_JSON, JSON.stringify(output, null, 2));

/* ------------------------------- report doc ------------------------------- */

function fmt(v, d = 3) {
  if (v == null || Number.isNaN(v)) return "n/a";
  return Number(v).toFixed(d);
}
function riskCell(row) {
  if (row.risk.hasFixedStop) {
    return `$${fmt(row.risk.worstCaseUsdAt001Lot, 2)} stop/cut (avg $${fmt(row.risk.avgStopUsdAt001Lot, 2)})`;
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
      `| ${r.label} | ${r.n} | ${r.tradesPerYear} | ${fmt(c45.winrate, 1)} | ${fmt(c20.netExpectancy, 4)} | ${fmt(c20.tStat, 2)} | ${fmt(c20.dsr, 4)} | ${fmt(c24.netExpectancy, 4)} | ${fmt(c24.tStat, 2)} | ${fmt(c24.dsr, 4)} | ${fmt(c30.netExpectancy, 4)} | ${fmt(c30.tStat, 2)} | ${fmt(c30.dsr, 4)} | ${fmt(c45.netExpectancy, 4)} | ${fmt(c45.tStat, 2)} | ${fmt(c45.dsr, 4)} | ${blocks} (${c45.positiveBlocks}/3) | ${riskCell(r)} | ${c45.pass ? "PASS" : "FAIL"} |`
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
        `| ${r.label} | ${c.toFixed(2)} | ${pc.n} | ${fmt(pc.netExpectancy, 4)} | ${fmt(pc.tStat, 2)} | ${pc.positiveBlocks}/3 | ${fmt(pc.dsr, 4)} | ${fmt(pc.sharpeAnnual, 3)} | ${fmt(pc.maxDrawdownR, 2)} | ${pc.pass ? "PASS" : "FAIL"} |`
      );
    }
  }
  return lines.join("\n");
}

const allPassAt45 = rows.filter((r) => r.isNewTrial && r.perCost["0.45"].pass).map((r) => r.id);
const allPassAt20 = rows.filter((r) => r.isNewTrial && r.perCost["0.20"].pass).map((r) => r.id);
const baseRoll = rows.find((r) => r.id === "base-drift-roll40");
const wfRow = rows.find((r) => r.id === "wf-roll40-50ma");
const tailRows = groups.tailcut.map((r) => r.id);
const mrRows = groups.meanrev.map((r) => r.id);
const weeklyRows = groups.weekly.map((r) => r.id);
const dipRows = groups.dip.map((r) => r.id);
const port45 = combinedRoll40.perCost["0.45"];
const portPlain45 = combinedPlain.perCost["0.45"];

const doc = [];
doc.push("# Round 14 — Gold daily stress test and untested families");
doc.push("");
doc.push("**Research only. No live rule changed, no demo rule changed, no API or setting changed, no deploy. The sealed hold-out was not read or touched.**");
doc.push("");
doc.push("## Pre-registration");
doc.push("");
doc.push(`- Definition: \`${output.preregistration.definitionFile}\`; record: \`${output.preregistration.recordFile}\`.`);
doc.push(`- Registered before any test ran: **${PREREG_REC_OBJ.registeredAt}**, hash **${PREREG_REC_OBJ.definitionHash}**.`);
doc.push(`- New trials in this grid: **${actualNewIds.length}** (1 walk-forward filter + 3 tail cuts + 6 mean-reversion rows + 2 weekly rows + 1 intraday dip row). Every new row is counted as a trial.`);
doc.push(`- Prior trial count: ${PRIOR_TRIALS} (993 Round 11 + 69 Round 13). Total N for DSR: **${DSR_TRIALS}**.`);
doc.push(`- DSR: ${output.dsrNote}`);
doc.push("");
doc.push("## Data and fixed method");
doc.push("");
doc.push(`- Data: \`research/gold-long/xauusd-15m.json\`, HistData XAUUSD 15m, **${ALL_BARS.length} bars**, ${new Date(firstT).toISOString()} to ${new Date(lastT + BAR_MS).toISOString()}, strictly before the sealed hold-out cut ${HOLDOUT_CUT}.`);
doc.push(`- Trading day: starts 22:00 UTC (00:00 Cairo), ends 21:45 UTC. Daily bars: ${DAILY.length}.`);
doc.push("- Entry/exit fills use 15m bars. A stop is checked before a target when both are inside the same bar. Time exits use the close of the last bar before the exit time.");
doc.push("- Costs: USD/oz round trip at **0.20, 0.24, 0.30 and 0.45** (Exness Standard is 0.45). For stop rules, cost in R is cost / stop distance. For drift, tail-cut, weekly and dip rows, 1R is defined as 1 USD/oz at 0.01 lot (1 oz), so net R equals net USD/oz.");
doc.push(`- Drift sessions kept: ${driftRun.sessionStats.full} of ${driftRun.sessionStats.total} weekday sessions (full 16-bar winter or 19/20-bar summer session ending at 02:45 UTC).`);
doc.push("- Gate at 0.45 cost: 100+ trades, net >= +0.08R, t >= 2.0, at least 2/3 blocks positive, DSR >= 0.95.");
doc.push("");
doc.push("### Trial variance and DSR count");
doc.push("");
doc.push("| Cost | Round 13 prior Sharpes | Round 14 new Sharpes | Trial Sharpe SD | Trial variance V | N |");
doc.push("|---|---:|---:|---:|---:|---:|");
for (const c of COSTS) {
  const s = trialStatsByCost[c.toFixed(2)];
  doc.push(`| ${c.toFixed(2)} | ${s.round13PriorSharpes} | ${s.round14NewSharpes} | ${fmt(s.trialSharpeSd, 4)} | ${fmt(s.trialVarSR, 5)} | ${s.dsrTrials} |`);
}
doc.push("");
doc.push("Every pre-registered new row is counted in N. The intraday dip row had 0 trades, so it has no Sharpe; it is counted as a trial with Sharpe 0 in V and still counts in N. All 13 new rows are in V and N.");
doc.push("");
doc.push("## 1. Stability of the existing roll40 drift filter");
doc.push("");
doc.push("All numbers below are net after 0.45 USD/oz cost, on the existing roll40 filter rule (not a new trial).");
doc.push("");
doc.push("### Four-year subperiods");
doc.push("");
doc.push("| Period | Trades | Trades/yr | Win % | Net expectancy | t | Total R |");
doc.push("|---|---:|---:|---:|---:|---:|---:|");
for (const p of subPeriods) {
  doc.push(`| ${p.fromYear}-${p.toYear} | ${p.n} | ${p.tradesPerYear} | ${fmt(p.winrate, 1)} | ${fmt(p.netExpectancy, 4)} | ${fmt(p.tStat, 2)} | ${fmt(p.totalR, 2)} |`);
}
doc.push("");
doc.push("### Year by year");
doc.push("");
doc.push("| Year | Trades | Net expectancy | t | Positive? |");
doc.push("|---|---:|---:|---:|---|");
for (const y of yearsList) {
  doc.push(`| ${y.year} | ${y.n} | ${fmt(y.netExpectancy, 4)} | ${fmt(y.tStat, 2)} | ${y.netExpectancy != null && y.netExpectancy > 0 ? "Yes" : "No"} |`);
}
doc.push("");
doc.push(`Positive years: **${positiveYears} of ${yearsList.length} (${fmt(positiveYearsShare, 1)}%)**.`);
doc.push("");
doc.push("### Rolling 3-year expectancy curve (trailing 3 calendar years)");
doc.push("");
doc.push("| Window | Trades | Net expectancy | t | Positive? |");
doc.push("|---|---:|---:|---:|---|");
for (const w of rolling3y) {
  doc.push(`| ${w.window} | ${w.n} | ${fmt(w.netExpectancy, 4)} | ${fmt(w.tStat, 2)} | ${w.netExpectancy != null && w.netExpectancy > 0 ? "Yes" : "No"} |`);
}
doc.push("");
{
  const totalR = subPeriods.reduce((a, p) => a + p.totalR, 0);
  const recentShare = totalR !== 0 ? (subPeriods[3].totalR / totalR) * 100 : null;
  doc.push(`**Stability answer:** the roll40 edge is not stable across the full 16 years. 2010-2013 is ${fmt(subPeriods[0].netExpectancy, 4)}R (t ${fmt(subPeriods[0].tStat, 2)}) and 2014-2017 is ${fmt(subPeriods[1].netExpectancy, 4)}R (t ${fmt(subPeriods[1].tStat, 2)}). 2018-2021 is ${fmt(subPeriods[2].netExpectancy, 4)}R (t ${fmt(subPeriods[2].tStat, 2)}), and 2022-2025 is ${fmt(subPeriods[3].netExpectancy, 4)}R (t ${fmt(subPeriods[3].tStat, 2)}). The 2022-2025 period holds **${fmt(recentShare, 1)}%** of the total R (${fmt(subPeriods[3].totalR, 2)} of ${fmt(totalR, 2)}R). Only **${positiveYears}/${yearsList.length} years (${fmt(positiveYearsShare, 1)}%)** are positive. The rolling 3-year curve is near zero or negative before 2018 and positive in every window from 2018 onward, with 2023-2025 the strongest at ${fmt(rolling3y[rolling3y.length - 1].netExpectancy, 4)}R (t ${fmt(rolling3y[rolling3y.length - 1].tStat, 2)}).`);
}
doc.push("");
doc.push("### Walk-forward version vs in-sample roll40");
doc.push("");
doc.push("The walk-forward filter uses only trading days strictly before the current trade day. It computes the rolling-40-day average 22:00-03:00 move from past days, takes the 50-day moving average of that rolling quantity, and trades only when this average is >= 0. The existing roll40 filter already uses only prior 40 days; this version adds a 50-day smoother.");
doc.push("");
doc.push(rowTable(["base-drift-roll40", "wf-roll40-50ma"]));
doc.push("");
if (wfRow && baseRoll) {
  const wf45 = wfRow.perCost["0.45"];
  const br45 = baseRoll.perCost["0.45"];
  doc.push(`**Walk-forward answer:** the walk-forward version gives **${wfRow.n} trades** (${wfRow.tradesPerYear}/yr), net **${fmt(wf45.netExpectancy, 4)}R**, t **${fmt(wf45.tStat, 2)}**, ${wf45.positiveBlocks}/3 blocks positive and DSR **${fmt(wf45.dsr, 4)}** at 0.45 cost. The in-sample roll40 gives ${baseRoll.n} trades (${baseRoll.tradesPerYear}/yr), net ${fmt(br45.netExpectancy, 4)}R, t ${fmt(br45.tStat, 2)}, ${br45.positiveBlocks}/3 blocks and DSR ${fmt(br45.dsr, 4)}. ${wf45.pass ? "The walk-forward version **keeps the edge and passes all gates** at 0.45 cost." : "The walk-forward version **does not keep the full edge** at 0.45 cost: " + wf45.failReasons.join("; ") + "."}`);
}
doc.push("");
doc.push("## 2. Cheap fixed USD/oz tail cuts for the drift rule");
doc.push("");
doc.push("Plain drift with an early exit only when the adverse move from entry reaches the fixed USD/oz level. 1R = 1 USD/oz, same scale as the plain drift row. Net at 0.45 and full cost rows:");
doc.push("");
doc.push(rowTable(["base-drift-plain", ...tailRows]));
doc.push("");
doc.push("| Variant | Trades | Trades cut | Net @0.45 | t @0.45 | Blocks @0.45 | DSR @0.45 | Worst exit loss USD | Worst adverse USD before exit | Worst stop USD |");
doc.push("|---|---:|---:|---:|---:|---|---:|---:|---:|---:|");
for (const id of ["base-drift-plain", ...tailRows]) {
  const r = rows.find((x) => x.id === id);
  const pc = r.perCost["0.45"];
  doc.push(`| ${r.label} | ${r.n} | ${pc.stopped} | ${fmt(pc.netExpectancy, 4)} | ${fmt(pc.tStat, 2)} | ${pc.blocks.map((x) => fmt(x, 3)).join(" / ")} (${pc.positiveBlocks}/3) | ${fmt(pc.dsr, 4)} | ${fmt(pc.maxLossUsd, 2)} | ${fmt(pc.worstAdverseUsd, 2)} | ${fmt(pc.worstStopUsd, 2)} |`);
}
doc.push("");
{
  const plain45 = rows.find((r) => r.id === "base-drift-plain").perCost["0.45"];
  const t40 = rows.find((r) => r.id === "tail-40").perCost["0.45"];
  const t60 = rows.find((r) => r.id === "tail-60").perCost["0.45"];
  const t80 = rows.find((r) => r.id === "tail-80").perCost["0.45"];
  const t40_20 = rows.find((r) => r.id === "tail-40").perCost["0.20"];
  const t60_20 = rows.find((r) => r.id === "tail-60").perCost["0.20"];
  const t80_20 = rows.find((r) => r.id === "tail-80").perCost["0.20"];
  doc.push(`**Tail-cut answer:** the 40 / 60 / 80 USD/oz cuts hit only **${t40.stopped} / ${t60.stopped} / ${t80.stopped}** of ${plain45.n} trades. They cap the modelled exit loss at $40 / $60 / $80, but they lower net at 0.45 from ${fmt(plain45.netExpectancy, 4)}R (t ${fmt(plain45.tStat, 2)}) to ${fmt(t40.netExpectancy, 4)}R (t ${fmt(t40.tStat, 2)}) / ${fmt(t60.netExpectancy, 4)}R (t ${fmt(t60.tStat, 2)}) / ${fmt(t80.netExpectancy, 4)}R (t ${fmt(t80.tStat, 2)}). Blocks stay at 1/3 and DSR is 0 at 0.45 for all three; at 0.20 DSR is ${fmt(t40_20.dsr, 4)} / ${fmt(t60_20.dsr, 4)} / ${fmt(t80_20.dsr, 4)} (all below 0.95). The worst intrabar low seen before exit is still $${fmt(plain45.worstAdverseUsd, 2)} in one 15m bar where the cut filled; the modelled exit loss is capped at the cut level, but a fast bar can still trade far below it. The cuts fail the gate at every cost and do not improve the rule.`);
}
doc.push("");
doc.push("## 3. Families Round 13 did not test");
doc.push("");
doc.push("### 3a. Mean reversion (daily close below prior day low / prior 5-day low)");
doc.push("");
doc.push("Buy next 22:00 UTC open, stop 1 x ATR14, time exit at the close of holding day 1, 2 or 3; one open trade at a time. All 6 rows are trials.");
doc.push("");
doc.push(rowTable(mrRows));
doc.push("");
{
  const mrBest = rows.find((r) => r.id === "mr-prevlow-h3");
  const mrBest45 = mrBest.perCost["0.45"];
  const mrBest20 = mrBest.perCost["0.20"];
  doc.push(`**Mean-reversion answer:** none of the 6 rows passes. The best at 0.45 is \`${mrBest.id}\` with ${mrBest.n} trades (${mrBest.tradesPerYear}/yr), net **${fmt(mrBest45.netExpectancy, 4)}R**, t **${fmt(mrBest45.tStat, 2)}**, ${mrBest45.positiveBlocks}/3 blocks and DSR **${fmt(mrBest45.dsr, 4)}**. At 0.20 it is ${fmt(mrBest20.netExpectancy, 4)}R, t ${fmt(mrBest20.tStat, 2)}, DSR ${fmt(mrBest20.dsr, 4)}. All 6 rows have DSR 0 at 0.20 and 0.45. The bounce after a weak close is too small to pay the cost and pass the 1 x ATR stop risk.`);
}
doc.push("");
doc.push("### 3b. Weekly rule (Monday 22:00 UTC to Friday 20:00 UTC)");
doc.push("");
doc.push("Buy first bar at/after Monday 22:00 UTC, exit last bar before Friday 20:00 UTC; with and without the SMA200 daily trend filter. Both rows are trials.");
doc.push("");
doc.push(rowTable(weeklyRows));
doc.push("");
{
  const w0 = rows.find((r) => r.id === "weekly-no-filter").perCost["0.45"];
  const w1 = rows.find((r) => r.id === "weekly-sma200").perCost["0.45"];
  const r0 = rows.find((r) => r.id === "weekly-no-filter");
  const r1 = rows.find((r) => r.id === "weekly-sma200");
  doc.push(`**Weekly answer:** both weekly rows fail DSR. No filter: ${r0.n} trades (${r0.tradesPerYear}/yr), net **${fmt(w0.netExpectancy, 4)}R** (USD/oz), t ${fmt(w0.tStat, 2)}, ${w0.positiveBlocks}/3 blocks, DSR **${fmt(w0.dsr, 4)}**. With SMA200: ${r1.n} trades (${r1.tradesPerYear}/yr), net **${fmt(w1.netExpectancy, 4)}R**, t ${fmt(w1.tStat, 2)}, ${w1.positiveBlocks}/3 blocks, DSR **${fmt(w1.dsr, 4)}**. The mean looks large in USD/oz, but the weekly return is very volatile: the annualised Sharpe is only about ${fmt(w0.sharpeAnnual, 2)} / ${fmt(w1.sharpeAnnual, 2)} against a deflation bar near 0.8, and the worst adverse move is $${fmt(w0.worstAdverseUsd, 2)} with no stop. DSR is 0 at 0.20, 0.24 and 0.30 for both.`);
}
doc.push("");
doc.push("### 3c. Intraday dip inside the drift window");
doc.push("");
doc.push("If the 22:00 UTC 15m bar closes more than 0.5 x prior-day ATR14 below its open, buy at that close; exit 03:00 UTC; no stop. Only days with an exact 22:00 UTC bar are eligible (winter days starting at 23:00 UTC do not have that bar). This is one trial.");
doc.push("");
doc.push(rowTable(dipRows));
doc.push("");
{
  const dip = rows.find((r) => r.id === "dip-22-close-0.5atr");
  const ex = dip.extra || {};
  doc.push(`**Intraday dip answer:** this trial produced **${dip.n} trades** and fails the 100-trade gate. Of ${fmt(ex.eligibleDays, 0)} full drift days with an exact 22:00 UTC bar, the largest 22:00 bar drop from open to close was **$${fmt(ex.maxDropUsd, 2)}/oz**, below the 0.5 x prior-day daily ATR14 threshold on every day. The condition never triggers with daily ATR14. A 15m ATR14 version would trigger, but that is a different rule and is not tested this round.`);
}
doc.push("");
doc.push("## 4. Portfolio view: strong-day + drift with roll40 on");
doc.push("");
doc.push("Both rules trade 0.01 lot (1 oz). P&L is in USD per closed trade at each cost. Daily P&L is grouped by trading day (22:00 UTC start), with missing days set to 0 for the correlation. Max drawdown is shown on daily equity and on trade-by-trade closed equity. 'Both open' counts days when both rules have a trade in the same session; both are long at the same time from 22:00 to 03:00 UTC.");
doc.push("");
doc.push("| Portfolio | Cost | Trades | Trades/yr | Expectancy USD/trade | t | Total USD | USD/yr | Max DD daily USD | Max DD trade USD | Correlation daily P&L | Days both open/yr | Worst single day USD |");
doc.push("|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|");
for (const port of [combinedRoll40, combinedPlain]) {
  for (const c of COSTS) {
    const p = port.perCost[c.toFixed(2)];
    doc.push(`| ${port.label} | ${c.toFixed(2)} | ${p.trades} | ${p.tradesPerYear} | ${fmt(p.expectancyUsdPerTrade, 3)} | ${fmt(p.tStat, 2)} | ${fmt(p.totalUsd, 2)} | ${fmt(p.perYearUsd, 2)} | ${fmt(p.maxDrawdownDailyUsd, 2)} | ${fmt(p.maxDrawdownTradeUsd, 2)} | ${fmt(p.correlationDailyPnl, 3)} | ${p.daysBothOpenPerYear} | ${fmt(p.worstSingleDayUsd, 2)} |`);
  }
}
doc.push("");
doc.push("### Portfolio at 0.45 cost (the base question)");
doc.push("");
doc.push(`- Strong-day + drift roll40: **${port45.tradesPerYear} trades/yr**, expectancy **$${fmt(port45.expectancyUsdPerTrade, 3)}/trade**, t **${fmt(port45.tStat, 2)}**, total **$${fmt(port45.totalUsd, 2)}**, **$${fmt(port45.perYearUsd, 2)}/yr**, daily-equity deepest drawdown **$${fmt(port45.maxDrawdownDailyUsd, 2)}**, trade-by-trade max drawdown **$${fmt(port45.maxDrawdownTradeUsd, 2)}**.`);
doc.push(`- Daily P&L correlation: **${fmt(port45.correlationDailyPnl, 3)}** across trading days with either rule; correlation on overlap days only is ${fmt(port45.correlationOverlapDays, 3)} (${port45.daysBothOpen} overlap days, **${port45.daysBothOpenPerYear} days/yr** when both are open).`);
doc.push(`- Worst single combined day: **$${fmt(port45.worstSingleDayUsd, 2)}** on ${port45.worstSingleDay}.`);
doc.push(`- For comparison, strong-day + plain drift at 0.45: ${portPlain45.tradesPerYear} trades/yr, $${fmt(portPlain45.expectancyUsdPerTrade, 3)}/trade, t ${fmt(portPlain45.tStat, 2)}, $${fmt(portPlain45.perYearUsd, 2)}/yr, daily-equity max drawdown $${fmt(portPlain45.maxDrawdownDailyUsd, 2)}.`);
doc.push("");
doc.push("## Gate passes and cost cliffs");
doc.push("");
doc.push("### New trials passing all gates at 0.45 cost");
if (allPassAt45.length) {
  doc.push(allPassAt45.map((id) => `- \`${id}\` — ${rows.find((r) => r.id === id).label}`).join("\n"));
} else {
  doc.push("No new Round 14 trial passed every gate at 0.45 cost.");
}
doc.push("");
doc.push("### New trials passing all gates at 0.20 cost (cost-sensitivity check)");
if (allPassAt20.length) {
  doc.push(allPassAt20.map((id) => `- \`${id}\` — ${rows.find((r) => r.id === id).label}`).join("\n"));
} else {
  doc.push("No new Round 14 trial passed every gate at 0.20 cost.");
}
doc.push("");
doc.push("### Cost cliff for the new trials and key reference rows");
doc.push("");
const focusIds = [
  "base-strong",
  "base-drift-plain",
  "base-drift-roll40",
  "wf-roll40-50ma",
  ...tailRows,
  ...mrRows,
  ...weeklyRows,
  ...dipRows,
];
doc.push(costTable([...new Set(focusIds)]));
doc.push("");
doc.push("## What failed and why");
doc.push("");
{
  const totalR = subPeriods.reduce((a, p) => a + p.totalR, 0);
  const recentShare = totalR !== 0 ? (subPeriods[3].totalR / totalR) * 100 : null;
  const t40 = rows.find((r) => r.id === "tail-40").perCost["0.45"];
  const t60 = rows.find((r) => r.id === "tail-60").perCost["0.45"];
  const t80 = rows.find((r) => r.id === "tail-80").perCost["0.45"];
  const t40_20 = rows.find((r) => r.id === "tail-40").perCost["0.20"];
  const t60_20 = rows.find((r) => r.id === "tail-60").perCost["0.20"];
  const t80_20 = rows.find((r) => r.id === "tail-80").perCost["0.20"];
  const wf45 = wfRow.perCost["0.45"];
  const br45 = baseRoll.perCost["0.45"];
  const mrBest = rows.find((r) => r.id === "mr-prevlow-h3").perCost["0.45"];
  const w0 = rows.find((r) => r.id === "weekly-no-filter").perCost["0.45"];
  const w1 = rows.find((r) => r.id === "weekly-sma200").perCost["0.45"];
  doc.push(`- **Roll40 stability failed the broad-sample test.** 2010-2013 is ${fmt(subPeriods[0].netExpectancy, 4)}R (t ${fmt(subPeriods[0].tStat, 2)}) and 2014-2017 is ${fmt(subPeriods[1].netExpectancy, 4)}R (t ${fmt(subPeriods[1].tStat, 2)}). 2018-2021 is ${fmt(subPeriods[2].netExpectancy, 4)}R (t ${fmt(subPeriods[2].tStat, 2)}) and 2022-2025 is ${fmt(subPeriods[3].netExpectancy, 4)}R (t ${fmt(subPeriods[3].tStat, 2)}). The last four years hold ${fmt(recentShare, 1)}% of all R, and only ${positiveYears}/${yearsList.length} years are positive. The edge lives mostly in recent years.`);
  doc.push(`- **Walk-forward roll40 failed.** It gives ${wfRow.n} trades (${wfRow.tradesPerYear}/yr), net ${fmt(wf45.netExpectancy, 4)}R, t ${fmt(wf45.tStat, 2)}, ${wf45.positiveBlocks}/3 blocks and DSR ${fmt(wf45.dsr, 4)} at 0.45. It lowers net from ${fmt(br45.netExpectancy, 4)}R and loses 2/3 blocks and DSR. The extra 50-day smoothing and 90-day warmup add weaker trades; the walk-forward version does not keep the full edge.`);
  doc.push(`- **Fixed tail cuts failed.** The 40 / 60 / 80 cuts hit only ${t40.stopped} / ${t60.stopped} / ${t80.stopped} trades. Net at 0.45 falls from the plain drift's ${fmt(rows.find((r) => r.id === "base-drift-plain").perCost["0.45"].netExpectancy, 4)}R to ${fmt(t40.netExpectancy, 4)} / ${fmt(t60.netExpectancy, 4)} / ${fmt(t80.netExpectancy, 4)}R, t falls to ${fmt(t40.tStat, 2)} / ${fmt(t60.tStat, 2)} / ${fmt(t80.tStat, 2)}, blocks stay 1/3 and DSR is 0 at 0.45 (${fmt(t40_20.dsr, 4)} / ${fmt(t60_20.dsr, 4)} / ${fmt(t80_20.dsr, 4)} at 0.20, still below 0.95). They cap the modelled exit loss at $40 / $60 / $80, but one 15m bar still shows a $${fmt(t40.worstAdverseUsd, 2)} intrabar low, and the cuts remove bounce-back days that carry the mean.`);
  doc.push(`- **Mean reversion failed.** All 6 rows have DSR 0 at every cost. Best at 0.45 is \`mr-prevlow-h3\`: ${fmt(mrBest.netExpectancy, 4)}R, t ${fmt(mrBest.tStat, 2)}, ${mrBest.positiveBlocks}/3 blocks. It just clears +0.08R but misses t 2.0 and DSR 0.95. The 5-day-low rows are weaker. The bounce after a weak close is too small to pay 0.45 cost and the 1 x ATR stop risk.`);
  doc.push(`- **Weekly rule failed DSR.** No filter: ${fmt(w0.netExpectancy, 4)}R (USD/oz), t ${fmt(w0.tStat, 2)}, ${w0.positiveBlocks}/3 blocks, DSR ${fmt(w0.dsr, 4)}. SMA200 filter: ${fmt(w1.netExpectancy, 4)}R, t ${fmt(w1.tStat, 2)}, ${w1.positiveBlocks}/3 blocks, DSR ${fmt(w1.dsr, 4)}. The mean looks high, but the annualised Sharpe is only about ${fmt(w0.sharpeAnnual, 2)} / ${fmt(w1.sharpeAnnual, 2)} against a deflation bar near 0.8, and the worst adverse move is $${fmt(w0.worstAdverseUsd, 2)} with no stop. Both fail at 0.20, 0.24 and 0.30 too.`);
  doc.push("- **Intraday dip failed by sample size.** With daily ATR14 the condition never triggers: 0 trades out of 2,700 eligible days with a 22:00 UTC bar; the largest 22:00 bar drop from open to close was $25.60/oz. It fails the 100-trade gate. A 15m ATR14 threshold is a different rule and was not tested.");
  doc.push("- **DSR with every row counted:** V and N include all 13 new rows and the 69 Round 13 rows. N = 1,075. One zero-trade row is counted with Sharpe 0. Attractive means with low DSR are not survivors.");
}
doc.push("");
doc.push("## Plain-language answer: is anything here better than the two demo rules?");
doc.push("");
const newPassCount = allPassAt45.length;
if (newPassCount > 0) {
  doc.push(`**Yes, at least on this old data:** ${allPassAt45.length} new Round 14 row(s) pass every gate at 0.45 cost: ${allPassAt45.join(", ")}. Check the cost cliff and risk above before calling it better than the two demo rules.`);
} else {
  doc.push(`**No.** No new Round 14 row passes every gate at 0.45 cost; none passes at 0.20 either. The strong-day rule is still the only high-reliability daily rule, at 148 trades (9.3/yr), +0.2347R, t 6.16 and DSR 1.0000 at 0.45. The roll40 drift filter is the strongest variant, but its edge is concentrated in 2022-2025 (${fmt(subPeriods[3].netExpectancy, 4)}R there vs ${fmt(subPeriods[0].netExpectancy, 4)}R in 2010-2013), it has no stop, and the walk-forward version fails the gate. The combined strong-day + roll40 setup makes $${fmt(port45.perYearUsd, 2)}/yr at 0.45 cost, has a deepest drawdown of $${fmt(port45.maxDrawdownDailyUsd, 2)}, a worst single day of $${fmt(port45.worstSingleDayUsd, 2)}, daily P&L correlation ${fmt(port45.correlationDailyPnl, 3)}, and both rules are open together ${port45.daysBothOpenPerYear} days a year. Nothing from this round should replace or be added to the two demo rules.`);
}
doc.push("");
doc.push("## Files and checks");
doc.push("");
doc.push("- Pre-registration: `scripts/rounds/round14-gold-daily.json`, `scripts/rounds/round14-gold-daily.preregistration.json`");
doc.push("- Script: `scripts/round14-gold-daily.js`");
doc.push("- Results: `research/round14-gold-daily-results.json`");
doc.push("- This report: `docs/round14-gold-daily.md`");
doc.push("- No live rule, demo rule, API route, setting, journal, or sealed hold-out was changed. Nothing was deployed.");
doc.push("");
fs.writeFileSync(OUT_DOC, doc.join("\n"));

/* ------------------------------- console log ------------------------------- */

console.log(`Data: ${ALL_BARS.length} bars, ${DAILY.length} daily bars, ${new Date(firstT).toISOString()} .. ${new Date(lastT + BAR_MS).toISOString()}`);
console.log(`Preregistered: ${PREREG_REC_OBJ.registeredAt} hash ${PREREG_REC_OBJ.definitionHash}`);
console.log(`Drift sessions: total ${driftRun.sessionStats.total}, full ${driftRun.sessionStats.full}, dropped ${driftRun.sessionStats.dropped}`);
console.log(`New trials: ${actualNewIds.length}, prior trials: ${PRIOR_TRIALS}, DSR N=${DSR_TRIALS}`);
for (const c of COSTS) {
  const s = trialStatsByCost[c.toFixed(2)];
  console.log(`  cost ${c.toFixed(2)}: V ${fmt(s.trialVarSR, 5)} sd ${fmt(s.trialSharpeSd, 4)} prior ${s.round13PriorSharpes} new ${s.round14NewSharpes}`);
}
console.log("\nRoll40 stability at 0.45:");
for (const p of subPeriods) console.log(`  ${p.fromYear}-${p.toYear}: n=${p.n} net=${fmt(p.netExpectancy, 4)} t=${fmt(p.tStat, 2)}`);
console.log(`  positive years ${positiveYears}/${yearsList.length} (${fmt(positiveYearsShare, 1)}%)`);
console.log("\nKey rows at 0.45:");
for (const id of ["base-strong", "base-drift-plain", "base-drift-roll40", "wf-roll40-50ma", ...tailRows, ...mrRows, ...weeklyRows, ...dipRows]) {
  const r = rows.find((x) => x.id === id);
  if (!r) continue;
  const pc = r.perCost["0.45"];
  console.log(`${id.padEnd(22)} n=${String(r.n).padStart(4)} /yr=${String(r.tradesPerYear).padStart(5)} net=${fmt(pc.netExpectancy, 4)} t=${fmt(pc.tStat, 2)} blk=${pc.positiveBlocks}/3 dsr=${fmt(pc.dsr, 4)} pass=${pc.pass} risk=${riskCell(r)}`);
}
console.log(`\nNew trials passing all gates at 0.45: ${allPassAt45.length ? allPassAt45.join(", ") : "none"}`);
console.log(`New trials passing all gates at 0.20: ${allPassAt20.length ? allPassAt20.join(", ") : "none"}`);
console.log("\nPortfolio strong + drift roll40 at 0.45:");
console.log(port45);
console.log(`\nWrote ${OUT_JSON}`);
console.log(`Wrote ${OUT_DOC}`);
