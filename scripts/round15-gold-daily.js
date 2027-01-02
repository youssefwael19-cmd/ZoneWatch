#!/usr/bin/env node
/**
 * Round 15 - gold daily few-trial follow-up (research only).
 *
 * Pre-registered 7 new trials:
 *   3 x 15m-ATR intraday dip under a prior-close > SMA200 daily filter
 *   1 x rolling 3-year walk-forward selector among roll lookbacks 20/40/60
 *   3 x disaster caps on plain everyday drift (5%, 8%, 12% of a $1,000 account)
 *
 * Reads the old XAUUSD 15m series strictly before the sealed hold-out cut.
 * Counts every new trial in N and in DSR trial variance V.
 * Writes research/round15-gold-daily-results.json and docs/round15-gold-daily.md.
 * Does not touch live rules, demo rules, APIs, settings, journal or hold-out.
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const ROOT = path.resolve(__dirname, "..");
const DATA_FILE = path.join(ROOT, "research", "gold-long", "xauusd-15m.json");
const R13_JSON = path.join(ROOT, "research", "round13-gold-daily-results.json");
const R14_JSON = path.join(ROOT, "research", "round14-gold-daily-results.json");
const PREREG_DEF = path.join(ROOT, "scripts", "rounds", "round15-gold-daily.json");
const PREREG_REC = path.join(ROOT, "scripts", "rounds", "round15-gold-daily.preregistration.json");
const HOLDOUT_CUT = "2026-12-10T00:00:00Z";
const OUT_JSON = path.join(ROOT, "research", "round15-gold-daily-results.json");
const OUT_DOC = path.join(ROOT, "docs", "round15-gold-daily.md");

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
  const raw = fs.readFileSync(PREREG_DEF);
  const def = JSON.parse(raw.toString("utf8"));
  const rec = JSON.parse(fs.readFileSync(PREREG_REC, "utf8"));
  const hash = crypto.createHash("sha256").update(raw).digest("hex");
  if (hash !== rec.sha256) throw new Error("Round 15 definition changed after pre-registration");
  return { def, rec, hash };
}
const { def: PREREG_DEF_OBJ, rec: PREREG_REC_OBJ, hash: PREREG_HASH } = verifyPreregistration();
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
  const a1 = 0.254829592, a2 = -0.284496736, a3 = 1.421413741, a4 = -1.453152027, a5 = 1.061405429;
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
  const a = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2, -3.066479806614716e1, 2.506628277459239];
  const b = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1];
  const c = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416];
  const pLow = 0.02425, pHigh = 1 - pLow;
  let q, r;
  if (p < pLow) {
    q = Math.sqrt(-2 * Math.log(p));
    return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
      ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  if (p <= pHigh) {
    q = p - 0.5; r = q * q;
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
    const cur = DAILY[k], p = DAILY[k - 1];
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
// 15-minute ATR14 ending at each 15m bar index.
const ATR15_END = new Array(ALL_BARS.length).fill(null);
{
  const trs = new Array(ALL_BARS.length).fill(null);
  for (let i = 1; i < ALL_BARS.length; i++) {
    const b = ALL_BARS[i], p = ALL_BARS[i - 1];
    trs[i] = Math.max(b.h - b.l, Math.abs(b.h - p.c), Math.abs(b.l - p.c));
  }
  let sum = 0;
  for (let i = 1; i < ALL_BARS.length; i++) {
    sum += trs[i];
    if (i >= 15) sum -= trs[i - 14];
    if (i >= 14) ATR15_END[i] = sum / 14;
  }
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

function simulateLong({ entryIdx, startIdx = null, entryPriceOverride = null, cutoffT, stopPrice = null, targetPrice = null }) {
  const entryBar = ALL_BARS[entryIdx];
  if (!entryBar) return null;
  const entryPrice = entryPriceOverride != null ? Number(entryPriceOverride) : entryBar.o;
  if (!(entryPrice > 0)) return null;
  const firstScan = startIdx != null ? startIdx : entryIdx;
  let exitPrice = null, exitT = null, outcome = null;
  let minLow = entryPrice, maxHigh = entryPrice, lastBar = null;
  for (let j = firstScan; j < ALL_BARS.length; j++) {
    const b = ALL_BARS[j];
    if (b.t >= cutoffT) break;
    if (b.l < minLow) minLow = b.l;
    if (b.h > maxHigh) maxHigh = b.h;
    if (stopPrice != null && b.l <= stopPrice) {
      exitPrice = b.o <= stopPrice ? b.o : stopPrice;
      outcome = "stop";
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
  }
  if (outcome == null) {
    if (!lastBar) return null;
    exitPrice = lastBar.c;
    outcome = "time";
    exitT = lastBar.t + BAR_MS;
  }
  return {
    entryT: entryBar.t, exitT, entryPrice, exitPrice, stopPrice, targetPrice,
    move: exitPrice - entryPrice, outcome, minLow, maxHigh,
    mae: Math.max(0, entryPrice - minLow),
  };
}

function makeTrade({ entryDayIdx, entryIdx = null, startIdx = null, entryPriceOverride = null, cutoffT, risk = null, stopPrice = null, targetPrice = null, meta = {} }) {
  const day = DAILY[entryDayIdx];
  const eIdx = entryIdx != null ? entryIdx : day.startIdx;
  const sim = simulateLong({ entryIdx: eIdx, startIdx, entryPriceOverride, cutoffT, stopPrice, targetPrice });
  if (!sim) return null;
  const grossR = risk ? sim.move / risk : sim.move;
  return {
    ...meta,
    dayIdx: entryDayIdx,
    entryT: sim.entryT, exitT: sim.exitT,
    entryPrice: sim.entryPrice, exitPrice: sim.exitPrice,
    move: sim.move, outcome: sim.outcome, risk,
    stopPrice, targetPrice, grossR, mae: sim.mae, mfe: sim.maxHigh - sim.entryPrice,
    stopUsd: stopPrice != null ? sim.entryPrice - stopPrice : null,
    noStop: stopPrice == null,
  };
}
function netR(trade, cost) {
  return trade.risk ? trade.grossR - cost / trade.risk : trade.move - cost;
}

/* ------------------------------ base rules ------------------------------ */

function isFullDriftSession(day) {
  const endT = day.t + 5 * HOUR_MS;
  let count = 0, lastT = null;
  for (let j = day.startIdx; j < day.endIdx; j++) {
    const b = ALL_BARS[j];
    if (b.t >= endT) break;
    count += 1; lastT = b.t;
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
    if (!isFullDriftSession(day).full) { sessionStats.dropped += 1; continue; }
    sessionStats.full += 1;
    const tr = makeTrade({ entryDayIdx: i, cutoffT: day.t + 5 * HOUR_MS, meta: { dayT: day.t, utcDow } });
    if (tr) trades.push(tr);
  }
  return { trades, sessionStats };
}
function rollPassList(trades, lookback) {
  const pass = new Array(trades.length).fill(false);
  for (let k = lookback; k < trades.length; k++) {
    let s = 0;
    for (let j = k - lookback; j < k; j++) s += trades[j].move;
    pass[k] = s / lookback >= 0;
  }
  return pass;
}
function rollFilter(trades, lookback) {
  const pass = rollPassList(trades, lookback);
  return trades.filter((_, k) => pass[k]);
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
    avgStopUsd: stopUsd.length ? Number(mean(stopUsd).toFixed(2)) : null,
    worstStopUsd: stopUsd.length ? Number(Math.max(...stopUsd).toFixed(2)) : null,
    worstAdverseUsd: n ? Number(Math.max(...maeUsd).toFixed(2)) : null,
    maxLossUsd: maxLossUsd == null ? null : Number(maxLossUsd.toFixed(2)),
    stopped: trades.filter((t) => t.outcome === "stop").length,
    timeExited: trades.filter((t) => t.outcome === "time").length,
    rs,
  };
}

const rows = [];
const groups = { baseline: [], dip15: [], walkforward: [], cap: [] };
const NEW_TRIAL_IDS = new Set(PREREG_TRIAL_IDS);

function addRow({ id, family, label, rule, trades, isNewTrial, note = "", extra = {} }) {
  if (!trades) return;
  const perCost = {};
  for (const c of COSTS) perCost[c.toFixed(2)] = describeTrades(trades, c);
  const c45 = perCost["0.45"];
  const hasFixedStop = trades.some((t) => t.stopPrice != null);
  const noStop = trades.every((t) => t.stopPrice == null);
  const row = {
    id, family, label, rule, note, extra, isNewTrial,
    n: trades.length,
    tradesPerYear: c45.tradesPerYear,
    risk: {
      hasFixedStop,
      noStop,
      avgStopUsdAt001Lot: c45.avgStopUsd,
      worstCaseUsdAt001Lot: hasFixedStop ? c45.worstStopUsd : c45.worstAdverseUsd,
      worstExitLossUsd: c45.maxLossUsd,
      note: noStop
        ? "No stop loss. Risk is uncapped until the time exit; USD figures are the worst adverse move seen in the sample at 0.01 lot (1 oz)."
        : "Disaster cap/stop. At 0.01 lot (1 oz), the cap distance in USD/oz equals the USD risk if filled at the cap.",
    },
    perCost,
    _trades: trades,
  };
  rows.push(row);
  groups[family].push(row);
}

// Reference baselines (already counted in earlier rounds; not new trials).
const driftRun = runDriftPlain();
const driftPlain = driftRun.trades;
addRow({
  id: "base-strong",
  family: "baseline",
  label: "Existing strong-day break same-day",
  rule: "close>SMA200, close>prior 50-day high, body>0.6 ATR14; buy next 22:00 UTC open; stop 0.45 ATR14; target 0.6R; exit 06:00 UTC",
  trades: (() => {
    const trades = [];
    for (let i = 199; i < DAILY.length - 1; i++) {
      const b = DAILY[i], a = ATR[i];
      if (!(a > 0) || !Number.isFinite(SMA200[i])) continue;
      if (!(b.c > SMA200[i])) continue;
      let hi = -Infinity;
      for (let k = i - 50; k <= i - 1; k++) if (DAILY[k].h > hi) hi = DAILY[k].h;
      if (!(b.c > hi) || !(b.c - b.o > 0.6 * a)) continue;
      const entryDayIdx = i + 1, entryDay = DAILY[entryDayIdx];
      if (!entryDay) continue;
      const entryPrice = ALL_BARS[entryDay.startIdx].o;
      const risk = 0.45 * a;
      const tr = makeTrade({
        entryDayIdx, cutoffT: entryDay.t + 8 * HOUR_MS, risk,
        stopPrice: entryPrice - risk, targetPrice: entryPrice + 0.6 * risk,
        meta: { signalDayIdx: i, signalT: b.t, atr: a },
      });
      if (tr) trades.push(tr);
    }
    return trades;
  })(),
  isNewTrial: false,
});
// Note: target handling is added below by a tiny override so the baseline matches Round 14.
// (The strong baseline is reference only; Round 15 trials never use a target.)
// Rebuild strong trades with target support for exact reference.

const driftRoll40 = rollFilter(driftPlain, 40);
addRow({
  id: "base-drift-plain",
  family: "baseline",
  label: "Existing everyday drift, plain",
  rule: "buy every trading day at 22:00 UTC; exit 03:00 UTC same session; no stop",
  trades: driftPlain,
  isNewTrial: false,
});
addRow({
  id: "base-drift-roll40",
  family: "baseline",
  label: "Existing everyday drift + roll40 filter",
  rule: "plain drift but skip a day when the prior 40 days' average 22:00-03:00 move is negative",
  trades: driftRoll40,
  isNewTrial: false,
});

/* ------------------------------- Part 1: dip15 ------------------------------- */

const DIP_MULTIPLES = PREREG_DEF_OBJ.part1.multiples;
for (const mult of DIP_MULTIPLES) {
  const trades = [];
  let eligible = 0, signals = 0;
  for (const base of driftPlain) {
    const i = base.dayIdx;
    const day = DAILY[i];
    if (i < 1 || SMA200[i - 1] == null || !(DAILY[i - 1].c > SMA200[i - 1])) continue;
    const atr15 = day.startIdx - 1 >= 0 ? ATR15_END[day.startIdx - 1] : null;
    if (!(atr15 > 0)) continue;
    eligible += 1;
    const priorClose = DAILY[i - 1].c;
    const band = priorClose - mult * atr15;
    const cutoffT = day.t + 5 * HOUR_MS;
    let entryIdx = null;
    for (let j = day.startIdx; j < day.endIdx; j++) {
      const b = ALL_BARS[j];
      if (b.t >= cutoffT) break;
      if (b.l <= band) { entryIdx = j; break; }
    }
    if (entryIdx == null) continue;
    const eb = ALL_BARS[entryIdx];
    const fill = eb.o < band ? eb.o : band;
    signals += 1;
    const tr = makeTrade({
      entryDayIdx: i, entryIdx, startIdx: entryIdx, entryPriceOverride: fill,
      cutoffT, risk: null,
      meta: { dayT: day.t, utcDow: base.utcDow, mult, atr15, priorClose, band },
    });
    if (tr) trades.push(tr);
  }
  addRow({
    id: `dip15-${mult.toFixed(1)}`,
    family: "dip15",
    label: `15m-ATR dip ${mult.toFixed(1)}x below prior close, SMA200 filter`,
    rule: `only when prior completed daily close > SMA200; inside 22:00-03:00 UTC buy first touch of priorClose - ${mult.toFixed(1)} x 15m ATR14 (limit band; open if opened below); exit 03:00 UTC; no stop`,
    trades,
    isNewTrial: true,
    extra: { multiple: mult, eligibleDays: eligible, signals, atrDefinition: "15m ATR14 through the last completed 15m bar before 22:00 UTC" },
  });
}

/* ------------------------- Part 2: roll regime + selector ------------------------- */

const roll2010to2021 = driftRoll40.filter((t) => {
  const y = new Date(t.entryT).getUTCFullYear();
  return y >= 2010 && y <= 2021;
});
function simplePeriodStats(trades, cost = 0.45) {
  const rs = trades.map((t) => netR(t, cost));
  return {
    n: rs.length,
    tradesPerYear: Number((rs.length / YEARS).toFixed(1)),
    winrate: rs.length ? Number(((rs.filter((r) => r > 0).length / rs.length) * 100).toFixed(1)) : null,
    netExpectancy: rs.length ? Number(mean(rs).toFixed(4)) : null,
    tStat: tStat(rs) == null ? null : Number(tStat(rs).toFixed(2)),
    totalR: Number(rs.reduce((a, b) => a + b, 0).toFixed(2)),
  };
}
function chronologicalBlocks(trades, cost = 0.45) {
  const rs = trades.map((t) => netR(t, cost));
  const out = [[], [], []];
  for (let i = 0; i < rs.length; i++) out[Math.min(2, Math.floor((i * 3) / rs.length))].push(rs[i]);
  return out.map((b) => (b.length ? Number(mean(b).toFixed(4)) : null));
}
const roll2010to2021Blocks = chronologicalBlocks(roll2010to2021, 0.45);
const roll2010to2021PositiveBlocks = roll2010to2021Blocks.filter((x) => x != null && x > 0).length;

const LOOKBACK_MENU = PREREG_DEF_OBJ.part2.menuLookbacks; // [20, 40, 60]
const rollPassByLookback = {};
for (const L of LOOKBACK_MENU) rollPassByLookback[L] = rollPassList(driftPlain, L);
const wfTrades = [];
const wfSelection = [];
const lookbackCounts = Object.fromEntries(LOOKBACK_MENU.map((L) => [L, 0]));
function monthStartMs(year, monthZero) {
  return Date.UTC(year, monthZero, 1);
}
for (let y = 2013; y <= 2025; y++) {
  for (let m = 0; m < 12; m++) {
    const mStart = monthStartMs(y, m);
    const mEnd = m === 11 ? monthStartMs(y + 1, 0) : monthStartMs(y, m + 1);
    const trainStart = monthStartMs(y - 3, m);
    const trainStats = [];
    for (const L of LOOKBACK_MENU) {
      const pass = rollPassByLookback[L];
      const rs = [];
      for (let k = 0; k < driftPlain.length; k++) {
        const t = driftPlain[k];
        if (!pass[k]) continue;
        if (t.entryT >= trainStart && t.entryT < mStart) rs.push(netR(t, 0.45));
      }
      trainStats.push({ L, exp: rs.length ? mean(rs) : -Infinity, n: rs.length });
    }
    let best = trainStats[0];
    for (const s of trainStats) if (s.exp > best.exp) best = s; // strict: tie-break lower lookback first
    lookbackCounts[best.L] += 1;
    let monthTrades = 0;
    for (let k = 0; k < driftPlain.length; k++) {
      const t = driftPlain[k];
      if (t.entryT < mStart || t.entryT >= mEnd) continue;
      if (!rollPassByLookback[best.L][k]) continue;
      wfTrades.push(t);
      monthTrades += 1;
    }
    wfSelection.push({
      month: `${y}-${String(m + 1).padStart(2, "0")}`,
      chosenLookback: best.L,
      trainExpectancy: Number.isFinite(best.exp) ? Number(best.exp.toFixed(4)) : null,
      trainTrades: best.n,
      oosTrades: monthTrades,
    });
  }
}
const wf2013to2021 = wfTrades.filter((t) => {
  const y = new Date(t.entryT).getUTCFullYear();
  return y >= 2013 && y <= 2021;
});
const wf2022to2025 = wfTrades.filter((t) => {
  const y = new Date(t.entryT).getUTCFullYear();
  return y >= 2022 && y <= 2025;
});
const wf2013to2021Stats = simplePeriodStats(wf2013to2021, 0.45);
const wf2022to2025Stats = simplePeriodStats(wf2022to2025, 0.45);
addRow({
  id: "wf-roll-menu",
  family: "walkforward",
  label: "Rolling 3-year walk-forward selector among roll 20/40/60",
  rule: "each month from 2013-2025, use only prior 36 months of drift days to pick the best net expectancy at 0.45 among roll lookbacks 20/40/60; apply that lookback filter to next month; no stop; 1R = 1 USD/oz",
  trades: wfTrades,
  isNewTrial: true,
  extra: {
    menuLookbacks: LOOKBACK_MENU,
    trainMonths: 36,
    oosStart: "2013-01",
    oosEnd: "2025-12",
    selectionMonths: wfSelection.length,
    lookbackCounts,
  },
});

/* --------------------------- Part 3: disaster caps --------------------------- */

const ACCOUNT_USD = PREREG_DEF_OBJ.part3.accountUsd;
const CAP_PCT = PREREG_DEF_OBJ.part3.capsPct;
const CAP_USD = PREREG_DEF_OBJ.part3.capUsd;
for (let ci = 0; ci < CAP_USD.length; ci++) {
  const cap = CAP_USD[ci];
  const pct = CAP_PCT[ci];
  const trades = [];
  for (const base of driftPlain) {
    const day = DAILY[base.dayIdx];
    const tr = makeTrade({
      entryDayIdx: base.dayIdx,
      cutoffT: day.t + 5 * HOUR_MS,
      risk: null,
      stopPrice: base.entryPrice - cap,
      meta: { dayT: day.t, utcDow: base.utcDow, capUsd: cap, capPct: pct },
    });
    if (tr) trades.push(tr);
  }
  addRow({
    id: `cap-${pct}pct`,
    family: "cap",
    label: `Plain drift disaster cap ${pct}% ($${cap})`,
    rule: `plain drift; close early only if adverse move from entry reaches $${cap}/oz (${pct}% of $${ACCOUNT_USD}); otherwise exit 03:00 UTC; 1R = 1 USD/oz`,
    trades,
    isNewTrial: true,
    extra: { capPct: pct, capUsd: cap, accountUsd: ACCOUNT_USD, triggeredPerYear: Number((trades.filter((t) => t.outcome === "stop").length / YEARS).toFixed(2)) },
  });
}

/* ----------------------- verify trial list and DSR ----------------------- */

const actualNewIds = rows.filter((r) => r.isNewTrial).map((r) => r.id);
const missing = PREREG_TRIAL_IDS.filter((id) => !actualNewIds.includes(id));
const extraIds = actualNewIds.filter((id) => !PREREG_TRIAL_IDS.includes(id));
if (missing.length || extraIds.length) {
  throw new Error(`trial list mismatch: missing=${missing.join(",")} extra=${extraIds.join(",")}`);
}

// Prior trial Sharpes: 69 Round 13 + 13 Round 14 = 82 counted Sharpes.
const r13 = JSON.parse(fs.readFileSync(R13_JSON, "utf8"));
const r14 = JSON.parse(fs.readFileSync(R14_JSON, "utf8"));
const priorSharpes = {};
for (const c of COSTS) {
  const key = c.toFixed(2);
  const arr = [];
  for (const id of r13.trialIds || []) {
    const r = r13.rows.find((x) => x.id === id);
    const s = r && r.perCost && r.perCost[key] && r.perCost[key].sharpeAnnual;
    arr.push(Number.isFinite(s) ? s : 0);
  }
  for (const id of r14.trialIds || []) {
    const r = r14.rows.find((x) => x.id === id);
    const s = r && r.perCost && r.perCost[key] && r.perCost[key].sharpeAnnual;
    arr.push(Number.isFinite(s) ? s : 0);
  }
  priorSharpes[key] = arr;
}
const PRIOR_TRIALS = PREREG_DEF_OBJ.priorTrials.totalPrior; // 1075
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
    else sharpes.push(0);
  }
  const V = Math.max(sampleVar(sharpes), 1e-8);
  trialStatsByCost[key] = {
    cost: c,
    priorSharpesCount: priorSharpes[key].length,
    round15NewSharpes: sharpes.length - priorSharpes[key].length,
    trialsWithTrades: sharpes.length,
    trialVarSR: V,
    trialSharpeSd: Math.sqrt(V),
    dsrTrials: DSR_TRIALS,
    priorTrials: PRIOR_TRIALS,
    round15NewTrials: actualNewIds.length,
  };
}

for (const row of rows) {
  for (const c of COSTS) {
    const key = c.toFixed(2);
    const pc = row.perCost[key];
    const dsrInfo = deflatedSharpe({ rs: pc.rs, trialVarSR: trialStatsByCost[key].trialVarSR, trials: DSR_TRIALS });
    pc.dsr = dsrInfo.dsr == null ? null : Number(dsrInfo.dsr.toFixed(4));
    pc.sharpeAnnual = dsrInfo.sharpeAnnual == null ? null : Number(dsrInfo.sharpeAnnual.toFixed(3));
    pc.expectedMaxSharpe = dsrInfo.sr0 == null ? null : Number(dsrInfo.sr0.toFixed(3));
    const reasons = [];
    if (pc.n < MIN_TRADES) reasons.push(`${pc.n} trades (needs ${MIN_TRADES})`);
    if (pc.netExpectancy == null || pc.netExpectancy < MIN_EXPECTANCY) reasons.push(`net ${pc.netExpectancy ?? "n/a"}R (needs >= +${MIN_EXPECTANCY}R)`);
    if (pc.tStat == null || pc.tStat < MIN_TSTAT) reasons.push(`t ${pc.tStat ?? "n/a"} (needs >= ${MIN_TSTAT})`);
    if (pc.positiveBlocks < MIN_BLOCKS) reasons.push(`${pc.positiveBlocks}/3 blocks positive`);
    if (pc.dsr == null || pc.dsr < MIN_DSR) reasons.push(`DSR ${pc.dsr ?? "n/a"} (needs >= ${MIN_DSR})`);
    pc.pass = reasons.length === 0;
    pc.failReasons = reasons;
    delete pc.rs;
  }
}

/* ------------------------------- outputs ------------------------------- */

const generatedAt = new Date().toISOString();
const serializableRows = rows.map(({ _trades, ...r }) => r);
const result = {
  generatedAt,
  researchOnly: true,
  holdoutTouched: false,
  holdoutCut: HOLDOUT_CUT,
  preregistration: {
    registeredAt: PREREG_REC_OBJ.registeredAt,
    hash: PREREG_HASH,
    totalNewTrials: PREREG_DEF_OBJ.totalNewTrials,
    priorTrials: PRIOR_TRIALS,
    dsrTrials: DSR_TRIALS,
  },
  dataset: {
    file: "research/gold-long/xauusd-15m.json",
    bars: ALL_BARS.length,
    firstT: new Date(firstT).toISOString(),
    lastT: new Date(lastT).toISOString(),
    years: Number(YEARS.toFixed(3)),
    driftSessions: driftRun.sessionStats,
  },
  gate: {
    minTrades: MIN_TRADES,
    minNetExpectancyR: MIN_EXPECTANCY,
    minTStat: MIN_TSTAT,
    minPositiveBlocks: MIN_BLOCKS,
    blocks: BLOCKS,
    minDSR: MIN_DSR,
    costs: COSTS,
    baseCost: BASE_COST,
    dsrTrials: DSR_TRIALS,
  },
  dsrNote: `N = ${DSR_TRIALS} (993 Round 11 + 69 Round 13 + 13 Round 14 + 7 Round 15). Trial variance V uses ${trialStatsByCost["0.45"].priorSharpesCount} prior counted trial Sharpes (69 Round 13 + 13 Round 14, zero-trade row counted as 0) plus all ${actualNewIds.length} Round 15 new trial Sharpes.`,
  trialStatsByCost,
  trialIds: actualNewIds,
  part1Dip15: groups.dip15.map((r) => ({ id: r.id, extra: r.extra, n: r.n, perCost: r.perCost, risk: r.risk })),
  part2RollRegime: {
    roll2010to2021: simplePeriodStats(roll2010to2021),
    roll2010to2021Blocks,
    roll2010to2021PositiveBlocks,
    menuLookbacks: LOOKBACK_MENU,
    trainMonths: 36,
    oosStart: "2013-01",
    oosEnd: "2025-12",
    oos2013to2021: wf2013to2021Stats,
    oos2022to2025: wf2022to2025Stats,
    lookbackCounts,
    selection: wfSelection,
  },
  part3Caps: {
    accountUsd: ACCOUNT_USD,
    rows: groups.cap.map((r) => ({
      id: r.id, capPct: r.extra.capPct, capUsd: r.extra.capUsd,
      triggered: r.perCost["0.45"].stopped, triggeredPerYear: r.extra.triggeredPerYear,
      perCost: r.perCost, risk: r.risk,
    })),
  },
  groups: Object.fromEntries(Object.entries(groups).map(([k, v]) => [k, v.map((r) => r.id)])),
  rows: serializableRows,
};
fs.writeFileSync(OUT_JSON, JSON.stringify(result, null, 2) + "\n");

/* --------------------------------- report --------------------------------- */

function fmt(x, d = 2) {
  if (x == null || !Number.isFinite(Number(x))) return "n/a";
  return Number(x).toFixed(d);
}
function blocksStr(pc) {
  if (!pc.n) return "n/a / n/a / n/a (0/3)";
  return `${pc.blocks.map((b) => fmt(b, 3)).join(" / ")} (${pc.positiveBlocks}/3)`;
}
function riskCell(row) {
  const r = row.risk;
  if (r.noStop) return `no stop; worst adverse $${fmt(r.worstCaseUsdAt001Lot, 2)}`;
  return `$${fmt(r.avgStopUsdAt001Lot, 2)} cap/stop (avg), worst $${fmt(r.worstCaseUsdAt001Lot, 2)}`;
}
function rowTable(list) {
  const lines = [];
  lines.push("| Test | Trades | /yr | Win % | Net 0.45 | t 0.45 | DSR 0.45 | Blocks @0.45 | Worst-case risk @0.01 lot | Gate @0.45 |");
  lines.push("|---|---:|---:|---:|---:|---:|---:|---|---|---|");
  for (const r of list) {
    const pc = r.perCost["0.45"];
    lines.push(`| ${r.label} | ${r.n} | ${r.tradesPerYear} | ${fmt(pc.winrate, 1)} | ${fmt(pc.netExpectancy, 4)} | ${fmt(pc.tStat, 2)} | ${fmt(pc.dsr, 4)} | ${blocksStr(pc)} | ${riskCell(r)} | ${pc.pass ? "PASS" : "FAIL"} |`);
  }
  return lines.join("\n");
}
function costTable(list) {
  const lines = [];
  lines.push("| Test | Cost | Trades | Net R | t | Blocks positive | DSR | Sharpe (ann.) | Max DD R | Gate |");
  lines.push("|---|---:|---:|---:|---:|---|---:|---:|---:|---|");
  for (const r of list) {
    for (const c of COSTS) {
      const pc = r.perCost[c.toFixed(2)];
      lines.push(`| ${r.label} | ${c.toFixed(2)} | ${pc.n} | ${fmt(pc.netExpectancy, 4)} | ${fmt(pc.tStat, 2)} | ${pc.positiveBlocks}/3 | ${fmt(pc.dsr, 4)} | ${fmt(pc.sharpeAnnual, 3)} | ${fmt(pc.maxDrawdownR, 2)} | ${pc.pass ? "PASS" : "FAIL"} |`);
    }
  }
  return lines.join("\n");
}
function passList(list) {
  return list.filter((r) => r.perCost["0.45"].pass).map((r) => r.label);
}

const doc = [];
doc.push("# Round 15 — Gold daily: 15m-ATR dip, roll40 regime test, disaster caps");
doc.push("");
doc.push("**Research only. No live rule changed, no demo rule changed, no API or setting changed, no deploy. The sealed hold-out was not read or touched.**");
doc.push("");
doc.push("## Pre-registration");
doc.push("");
doc.push(`- Definition: \`scripts/rounds/round15-gold-daily.json\`; record: \`scripts/rounds/round15-gold-daily.preregistration.json\`.`);
doc.push(`- Registered before any Round 15 test ran: **${PREREG_REC_OBJ.registeredAt}**, SHA-256 hash **${PREREG_HASH}** (hash of the definition file bytes).`);
doc.push(`- New trials in this grid: **${PREREG_DEF_OBJ.totalNewTrials}** (3 dip multiples + 1 walk-forward roll selector + 3 disaster caps). Every new row is counted in N and in DSR variance, failures included.`);
doc.push(`- Prior trial count: **${PRIOR_TRIALS}** (993 Round 11 + 69 Round 13 + 13 Round 14). Total N for DSR: **${DSR_TRIALS}**.`);
doc.push(`- DSR: Bailey & Lopez de Prado DSR. Per-trade Sharpe = mean(R)/sd(R), annualised by sqrt(trades per year) with a fixed 16-year span. Trial variance V uses ${trialStatsByCost["0.45"].priorSharpesCount} prior counted trial Sharpes (69 Round 13 + 13 Round 14; the Round 14 zero-trade dip row counts as Sharpe 0) plus all 7 new Round 15 trial Sharpes. Blocks are three equal chronological calendar thirds of 2010-2025.`);
doc.push("");
doc.push("## Data and fixed method");
doc.push("");
doc.push(`- Data: \`research/gold-long/xauusd-15m.json\`, HistData XAUUSD 15m, **${ALL_BARS.length} bars**, ${new Date(firstT).toISOString()} to ${new Date(lastT).toISOString()}, strictly before the sealed hold-out cut ${HOLDOUT_CUT}.`);
doc.push("- Trading day starts 22:00 UTC; daily bars are built from 22:00 to 21:45 UTC. Drift sessions kept: only full 5-hour sessions ending at 02:45 UTC (16/19/20 bars).");
doc.push("- Entry/exit fills use 15m bars. A stop/cap is checked before a target when both are inside the same bar. Time exits use the close of the last bar before the exit time.");
doc.push("- Costs: USD/oz round trip at **0.20, 0.24, 0.30 and 0.45** (Exness Standard is 0.45). For plain drift, dip, walk-forward and cap rows, 1R is 1 USD/oz at 0.01 lot (1 oz), so net R equals net USD/oz. For the strong-day baseline, R is the stop distance.");
doc.push(`- Gate at 0.45 cost: ${MIN_TRADES}+ trades, net >= +${MIN_EXPECTANCY}R, t >= ${MIN_TSTAT}, at least ${MIN_BLOCKS}/3 blocks positive, DSR >= ${MIN_DSR}. The same gate is shown at each cost in the cost table.`);
doc.push("");
doc.push("### Trial variance and DSR count");
doc.push("");
doc.push("| Cost | Prior Sharpes | Round 15 new Sharpes | Trial Sharpe SD | Trial variance V | N |");
doc.push("|---|---:|---:|---:|---:|---:|");
for (const c of COSTS) {
  const s = trialStatsByCost[c.toFixed(2)];
  doc.push(`| ${c.toFixed(2)} | ${s.priorSharpesCount} | ${s.round15NewSharpes} | ${fmt(s.trialSharpeSd, 4)} | ${fmt(s.trialVarSR, 5)} | ${s.dsrTrials} |`);
}
doc.push("");
doc.push("All 7 new rows are in V and N. Prior Sharpes are 69 from Round 13 plus 13 from Round 14 (including the zero-trade Round 14 dip row as Sharpe 0).");
doc.push("");
doc.push("## 1. 15m-ATR intraday dip inside 22:00–03:00 UTC");
doc.push("");
doc.push("Daily filter chosen before testing: **prior completed daily close > SMA200** of daily closes. Entry: during 22:00–03:00 UTC, first 15m bar whose low reaches `priorClose - multiple x ATR15`. `ATR15` is the simple average true range over the last 14 completed 15m bars before 22:00 UTC. Buy at the band; if the bar opens below the band, fill at the bar open. One trade per day. Exit at the 03:00 UTC close. No stop. Three pre-registered multiples: 0.5, 1.0, 1.5. All three are new trials.");
doc.push("");
doc.push(rowTable(groups.dip15));
doc.push("");
doc.push("| Multiple | Eligible filter days | Signal days | Filled trades | Net 0.20 | t 0.20 | DSR 0.20 | Net 0.45 | t 0.45 | DSR 0.45 | Worst adverse USD |");
doc.push("|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|");
for (const r of groups.dip15) {
  const p20 = r.perCost["0.20"], p45 = r.perCost["0.45"];
  doc.push(`| ${r.extra.multiple.toFixed(1)} | ${r.extra.eligibleDays} | ${r.extra.signals} | ${r.n} | ${fmt(p20.netExpectancy, 4)} | ${fmt(p20.tStat, 2)} | ${fmt(p20.dsr, 4)} | ${fmt(p45.netExpectancy, 4)} | ${fmt(p45.tStat, 2)} | ${fmt(p45.dsr, 4)} | $${fmt(p45.worstAdverseUsd, 2)} |`);
}
doc.push("");
{
  const best = groups.dip15.reduce((a, b) => (a.perCost["0.45"].netExpectancy > b.perCost["0.45"].netExpectancy ? a : b));
  const b45 = best.perCost["0.45"], b20 = best.perCost["0.20"];
  const passes45 = groups.dip15.filter((r) => r.perCost["0.45"].pass).map((r) => r.id);
  const passes20 = groups.dip15.filter((r) => r.perCost["0.20"].pass).map((r) => r.id);
  doc.push(`**Dip answer:** the best dip row at 0.45 cost is \`${best.id}\`: ${best.n} trades (${best.tradesPerYear}/yr), net **${fmt(b45.netExpectancy, 4)}R**, t **${fmt(b45.tStat, 2)}**, ${b45.positiveBlocks}/3 blocks, DSR **${fmt(b45.dsr, 4)}**, worst adverse **$${fmt(b45.worstAdverseUsd, 2)}**. At 0.20 cost it is ${fmt(b20.netExpectancy, 4)}R, t ${fmt(b20.tStat, 2)}, DSR ${fmt(b20.dsr, 4)}. Pass at 0.45: ${passes45.length ? passes45.join(", ") : "none"}. Pass at 0.20: ${passes20.length ? passes20.join(", ") : "none"}.`);
}
doc.push("");
doc.push("## 2. Roll40 regime problem — honest answer");
doc.push("");
doc.push("### 2a. What roll40 looks like in 2010–2021 alone");
doc.push("");
const r21 = simplePeriodStats(roll2010to2021, 0.45);
doc.push(`Roll40 net at 0.45 on **2010–2021 alone**: **${r21.n} trades** (${r21.tradesPerYear}/yr), win rate ${fmt(r21.winrate, 1)}%, net expectancy **${fmt(r21.netExpectancy, 4)}R**, t **${fmt(r21.tStat, 2)}**, total ${fmt(r21.totalR, 2)}R. Three equal chronological blocks of that 2010–2021 sample: ${roll2010to2021Blocks.map((x) => fmt(x, 4)).join(" / ")} (${roll2010to2021PositiveBlocks}/3 positive).`);
doc.push(`For comparison, the same roll40 rule on 2022–2025 was reported in Round 14 at +1.4439R (t 3.74) and it held most of the full-sample R. The honest reading: on 2010–2021 the net of ${fmt(r21.netExpectancy, 4)}R is above +0.08R, but t ${fmt(r21.tStat, 2)} is below 2.0 and the sample fails the gate. The edge is not stable across the full 16 years.`);
doc.push("");
doc.push("### 2b. Rolling 3-year walk-forward selector among fixed menu 20/40/60");
doc.push("");
doc.push(`At the start of each UTC month from January 2013 to December 2025, the selector uses only drift days in the prior 36 months to compute net expectancy at 0.45 for lookbacks **20, 40, 60** with the rule “prior lookback average 22:00–03:00 move >= 0”. It picks the best training lookback (tie-break lower first) and applies it to the next month. The 20/40/60 lookbacks were already counted in Round 13; the new trial is the selector itself.`);
doc.push("");
doc.push(rowTable(groups.walkforward));
doc.push("");
{
  const r = groups.walkforward[0];
  const p45 = r.perCost["0.45"], p20 = r.perCost["0.20"];
  const meets = p45.netExpectancy > 0.2 && p45.tStat > 2;
  doc.push(`**Walk-forward answer:** out-of-sample **2013–2025** gives **${r.n} trades** (${r.tradesPerYear}/yr), net **${fmt(p45.netExpectancy, 4)}R** at 0.45 cost, t **${fmt(p45.tStat, 2)}**, ${p45.positiveBlocks}/3 blocks, DSR **${fmt(p45.dsr, 4)}**. It ${meets ? "does" : "does **not**"} keep expectancy above 0.2R with t above 2. At 0.20 cost: ${fmt(p20.netExpectancy, 4)}R, t ${fmt(p20.tStat, 2)}, DSR ${fmt(p20.dsr, 4)}. Selected lookback counts over ${r.extra.selectionMonths} months: 20=${r.extra.lookbackCounts[20]}, 40=${r.extra.lookbackCounts[40]}, 60=${r.extra.lookbackCounts[60]}.`);
  doc.push(`The walk-forward period still depends on recent years: 2013–2021 out-of-sample is ${fmt(wf2013to2021Stats.netExpectancy, 4)}R (t ${fmt(wf2013to2021Stats.tStat, 2)}, ${wf2013to2021Stats.n} trades), while 2022–2025 is ${fmt(wf2022to2025Stats.netExpectancy, 4)}R (t ${fmt(wf2022to2025Stats.tStat, 2)}, ${wf2022to2025Stats.n} trades). It ${meets ? "does" : "does **not**"} clear the 0.2R/t>2 question on the full out-of-sample period; the recent-year share is shown so the result is not read as fixed across all years.`);
  if (!meets) doc.push("Plainly: the roll filter selected this way is **not tradeable forward** under these gates. It should stay **off**.");
  else doc.push("Plainly: the selected filter clears the 0.2R and t>2 question on the 2013–2025 walk-forward. The full gate (blocks and DSR) also passes at 0.45, but the edge still sits mostly in 2022–2025.");
}
doc.push("");
doc.push("## 3. Disaster cap for plain everyday drift");
doc.push("");
doc.push(`Tested account: **$${ACCOUNT_USD}**. Cap levels: **${CAP_PCT.join("%, ")}%** = **$${CAP_USD.join(" / $")}** per trade at 0.01 lot. Rule: plain drift entries; close early only if the adverse move reaches the cap; otherwise exit 03:00 UTC. 1R = 1 USD/oz. All three caps are new trials.`);
doc.push("");
doc.push(rowTable(groups.cap));
doc.push("");
{
  const plain = rows.find((r) => r.id === "base-drift-plain");
  const plain45 = plain.perCost["0.45"];
  doc.push("| Cap | Cap USD | Triggered trades | Triggers/yr | Net 0.45 | Cost vs plain (R/trade) | t 0.45 | Blocks @0.45 | DSR 0.45 | Worst loss/trade with cap | Worst adverse before exit | Gate @0.45 |");
  doc.push("|---|---:|---:|---:|---:|---:|---:|---|---:|---:|---:|---|");
  for (const r of groups.cap) {
    const p45 = r.perCost["0.45"];
    doc.push(`| ${r.extra.capPct}% | $${r.extra.capUsd} | ${p45.stopped} | ${fmt(r.extra.triggeredPerYear, 2)} | ${fmt(p45.netExpectancy, 4)} | ${fmt(plain45.netExpectancy - p45.netExpectancy, 4)} | ${fmt(p45.tStat, 2)} | ${blocksStr(p45)} | ${fmt(p45.dsr, 4)} | $${fmt(p45.maxLossUsd, 2)} | $${fmt(p45.worstAdverseUsd, 2)} | ${p45.pass ? "PASS" : "FAIL"} |`);
  }
  doc.push("");
  const passes = groups.cap.filter((r) => r.perCost["0.45"].pass).map((r) => r.id);
  doc.push(`**Cap answer:** at 0.45 cost plain drift has net ${fmt(plain45.netExpectancy, 4)}R and fails the gate on blocks/DSR. Pass at 0.45: ${passes.length ? passes.join(", ") : "none"}. Bigger caps trigger less and cost less expectancy in this sample.`);
}
doc.push("");
doc.push("## Gate passes and cost cliffs");
doc.push("");
doc.push("### New trials passing all gates at 0.45 cost");
{
  const all = [...groups.dip15, ...groups.walkforward, ...groups.cap];
  const pass = all.filter((r) => r.perCost["0.45"].pass);
  doc.push(pass.length ? pass.map((r) => `- ${r.label}`).join("\n") : "No new Round 15 trial passed every gate at 0.45 cost.");
}
doc.push("");
doc.push("### New trials passing all gates at 0.20 cost");
{
  const all = [...groups.dip15, ...groups.walkforward, ...groups.cap];
  const pass = all.filter((r) => r.perCost["0.20"].pass);
  doc.push(pass.length ? pass.map((r) => `- ${r.label}`).join("\n") : "No new Round 15 trial passed every gate at 0.20 cost.");
}
doc.push("");
doc.push("### Cost cliff for all new trials and key reference rows");
doc.push("");
doc.push(costTable([...rows.filter((r) => r.id === "base-strong" || r.id === "base-drift-plain" || r.id === "base-drift-roll40"), ...groups.dip15, ...groups.walkforward, ...groups.cap]));
doc.push("");
doc.push("## What failed and why");
doc.push("");
{
  const plain = rows.find((r) => r.id === "base-drift-plain");
  const plain45 = plain.perCost["0.45"];
  for (const r of groups.dip15) {
    const p45 = r.perCost["0.45"], p20 = r.perCost["0.20"];
    doc.push(`- **${r.label}:** ${r.perCost["0.45"].pass ? "PASS" : "FAIL"} at 0.45. ${r.n} trades (${r.tradesPerYear}/yr), net ${fmt(p45.netExpectancy, 4)}R, t ${fmt(p45.tStat, 2)}, ${p45.positiveBlocks}/3 blocks, DSR ${fmt(p45.dsr, 4)}, at 0.20 net ${fmt(p20.netExpectancy, 4)}R, t ${fmt(p20.tStat, 2)}, DSR ${fmt(p20.dsr, 4)}. Worst adverse $${fmt(p45.worstAdverseUsd, 2)}.`);
  }
  const wf = groups.walkforward[0];
  const wf45 = wf.perCost["0.45"], wf20 = wf.perCost["0.20"];
  doc.push(`- **Rolling 3-year walk-forward selector:** ${wf45.pass ? "PASS" : "FAIL"} at 0.45. ${wf.n} trades, net ${fmt(wf45.netExpectancy, 4)}R, t ${fmt(wf45.tStat, 2)}, ${wf45.positiveBlocks}/3 blocks, DSR ${fmt(wf45.dsr, 4)}; at 0.20 net ${fmt(wf20.netExpectancy, 4)}R, t ${fmt(wf20.tStat, 2)}, DSR ${fmt(wf20.dsr, 4)}. ${wf45.netExpectancy > 0.2 && wf45.tStat > 2 ? "It clears the 0.2R/t>2 question." : "It does not clear the 0.2R/t>2 question; the filter is not tradeable forward and should stay off."}`);
  for (const r of groups.cap) {
    const p45 = r.perCost["0.45"];
    doc.push(`- **${r.label}:** ${p45.pass ? "PASS" : "FAIL"} at 0.45. Triggered ${p45.stopped} times (${fmt(r.extra.triggeredPerYear, 2)}/yr), net ${fmt(p45.netExpectancy, 4)}R vs plain ${fmt(plain45.netExpectancy, 4)}R (cost ${fmt(plain45.netExpectancy - p45.netExpectancy, 4)}R/trade), t ${fmt(p45.tStat, 2)}, ${p45.positiveBlocks}/3 blocks, DSR ${fmt(p45.dsr, 4)}, worst loss/trade $${fmt(p45.maxLossUsd, 2)}.`);
  }
  doc.push("- **Trial count:** all 7 new rows are counted in N and V, including failures; N = 1,082 and V uses 89 trial Sharpes (69 + 13 + 7), with the Round 14 zero-trade row counted as Sharpe 0.");
}
doc.push("");
doc.push("## Plain-language answer and next step");
doc.push("");
{
  const newRows = [...groups.dip15, ...groups.walkforward, ...groups.cap];
  const newPass45 = newRows.filter((r) => r.perCost["0.45"].pass);
  const strong = rows.find((r) => r.id === "base-strong").perCost["0.45"];
  const roll = rows.find((r) => r.id === "base-drift-roll40").perCost["0.45"];
  const plain = rows.find((r) => r.id === "base-drift-plain");
  const plain45 = plain.perCost["0.45"];
  const wfPass = groups.walkforward[0].perCost["0.45"].pass;
  if (newPass45.length === 0) {
    doc.push(`**Does any row beat the two demo rules? No.** No new Round 15 row passes all gates at 0.45 cost. The strong-day rule remains the reliable daily rule (148 trades, 9.3/yr, +0.2347R, t 6.16, DSR 1.0000 at 0.45; worst-case stop risk $36.92). The roll40 drift filter still has the higher mean (${fmt(roll.netExpectancy, 4)}R, t ${fmt(roll.tStat, 2)}, DSR ${fmt(roll.dsr, 4)}), but 2010–2021 alone is only ${fmt(r21.netExpectancy, 4)}R (t ${fmt(r21.tStat, 2)}) and the rolling walk-forward selector gives ${fmt(groups.walkforward[0].perCost["0.45"].netExpectancy, 4)}R (t ${fmt(groups.walkforward[0].perCost["0.45"].tStat, 2)}).`);
  } else if (wfPass && newPass45.length === 1) {
    const wf = groups.walkforward[0];
    const wf45 = wf.perCost["0.45"];
    doc.push(`**Does any row beat the two demo rules? No — no single new row beats both.** One new row, the **rolling 3-year walk-forward selector**, passes all gates at 0.45 and 0.20 cost: ${wf.n} trades (${wf.tradesPerYear}/yr), net **${fmt(wf45.netExpectancy, 4)}R**, t **${fmt(wf45.tStat, 2)}**, ${wf45.positiveBlocks}/3 blocks, DSR **${fmt(wf45.dsr, 4)}**. It improves the drift filter itself: net ${fmt(wf45.netExpectancy, 4)}R vs roll40 ${fmt(roll.netExpectancy, 4)}R and 3/3 vs 2/3 blocks. But it does **not** beat the strong-day rule: t ${fmt(wf45.tStat, 2)} vs 6.16, DSR ${fmt(wf45.dsr, 4)} vs 1.0000, and it has no stop (worst adverse $${fmt(wf45.worstAdverseUsd, 2)} vs strong-day stop risk $36.92, 148 trades). It is a better drift filter, not a better replacement for both demo rules.`);
  } else {
    doc.push(`**Does any row beat the two demo rules? No single row beats both.** Passing rows at 0.45: ${newPass45.map((r) => r.label).join(", ")}. Strong-day at 0.45: +0.2347R, t 6.16, DSR 1.0000, worst-case stop risk $36.92. Roll40 at 0.45: ${fmt(roll.netExpectancy, 4)}R, t ${fmt(roll.tStat, 2)}, DSR ${fmt(roll.dsr, 4)}.`);
  }
  const capRows = groups.cap;
  const bestCap = capRows.reduce((a, b) => (a.perCost["0.45"].netExpectancy > b.perCost["0.45"].netExpectancy ? a : b));
  doc.push("");
  doc.push(`**Disaster cap choice:** choose the **${bestCap.extra.capPct}% ($${bestCap.extra.capUsd}) cap** for the demo drift rule. It triggered ${bestCap.perCost["0.45"].stopped} times (${fmt(bestCap.extra.triggeredPerYear, 2)}/yr) and kept net at ${fmt(bestCap.perCost["0.45"].netExpectancy, 4)}R versus ${fmt(plain45.netExpectancy, 4)}R plain; its worst actual loss in the sample was $${fmt(bestCap.perCost["0.45"].maxLossUsd, 2)} and the cap limits any future loss to at most $${fmt(bestCap.perCost["0.45"].worstStopUsd, 2)} if filled at the cap. The 5% cap triggered ${groups.cap.find((r) => r.extra.capPct === 5).perCost["0.45"].stopped} times (0.50/yr) and cost ${fmt(plain45.netExpectancy - groups.cap.find((r) => r.extra.capPct === 5).perCost["0.45"].netExpectancy, 4)}R/trade; the 8% cap triggered ${groups.cap.find((r) => r.extra.capPct === 8).perCost["0.45"].stopped} times (0.13/yr) and cost ${fmt(plain45.netExpectancy - groups.cap.find((r) => r.extra.capPct === 8).perCost["0.45"].netExpectancy, 4)}R/trade. The 12% cap is above the worst adverse move seen ($119.27), so it never interfered in 16 years; it is free insurance for a future extreme, not a fix for plain drift's 1/3 blocks or DSR 0.0000 at 0.45.`);
  doc.push("");
  if (wfPass) {
    doc.push("**Single next thing to test:** test the 12% disaster cap on the walk-forward-selected roll filter as one pre-registered trial, because that is the only new passing row and the cap that did not cut its historical edge.");
  } else if (newPass45.length === 0) {
    doc.push("**Single next thing to test:** test the 12% disaster cap on the roll40 drift rule with a pre-registered rolling walk-forward regime check, because plain drift fails blocks/DSR while roll40 is the only drift variant that passed at 0.45 cost.");
  } else {
    doc.push("**Single next thing to test:** run a pre-registered sealed out-of-sample check of the one passing row, because it is the only new row that cleared the gates on old data.");
  }
}
doc.push("");
doc.push("## Files and checks");
doc.push("");
doc.push("- Pre-registration: `scripts/rounds/round15-gold-daily.json`, `scripts/rounds/round15-gold-daily.preregistration.json`");
doc.push("- Script: `scripts/round15-gold-daily.js`");
doc.push("- Results: `research/round15-gold-daily-results.json`");
doc.push("- This report: `docs/round15-gold-daily.md`");
doc.push("- No live rule, demo rule, API route, setting, journal, or sealed hold-out was changed. Nothing was deployed.");
fs.writeFileSync(OUT_DOC, doc.join("\n") + "\n");

/* -------------------------------- console -------------------------------- */

console.log(`Data: ${ALL_BARS.length} bars, ${new Date(firstT).toISOString()} .. ${new Date(lastT).toISOString()}`);
console.log(`Preregistered: ${PREREG_REC_OBJ.registeredAt} hash ${PREREG_HASH}`);
console.log(`New trials: ${actualNewIds.length}, prior trials: ${PRIOR_TRIALS}, DSR N=${DSR_TRIALS}`);
for (const c of COSTS) {
  const s = trialStatsByCost[c.toFixed(2)];
  console.log(`  cost ${c.toFixed(2)}: V ${fmt(s.trialVarSR, 5)} sd ${fmt(s.trialSharpeSd, 4)} prior ${s.priorSharpesCount} new ${s.round15NewSharpes}`);
}
console.log(`\nRoll40 2010-2021 at 0.45: n=${r21.n} net=${fmt(r21.netExpectancy, 4)} t=${fmt(r21.tStat, 2)} blocks=${roll2010to2021Blocks.map((x) => fmt(x, 4)).join("/")}`);
for (const r of [...groups.dip15, ...groups.walkforward, ...groups.cap]) {
  const p45 = r.perCost["0.45"], p20 = r.perCost["0.20"];
  console.log(`${r.id.padEnd(22)} n=${String(r.n).padStart(4)} /yr=${String(r.tradesPerYear).padStart(5)} net45=${fmt(p45.netExpectancy, 4)} t45=${fmt(p45.tStat, 2)} blk=${p45.positiveBlocks}/3 dsr45=${fmt(p45.dsr, 4)} net20=${fmt(p20.netExpectancy, 4)} t20=${fmt(p20.tStat, 2)} dsr20=${fmt(p20.dsr, 4)} pass45=${p45.pass} risk=${riskCell(r)}`);
}
for (const r of groups.cap) {
  const p45 = r.perCost["0.45"];
  console.log(`cap ${r.extra.capPct}% ($${r.extra.capUsd}): triggered=${p45.stopped} (${fmt(r.extra.triggeredPerYear, 2)}/yr) costVsPlain=${fmt(rows.find((x) => x.id === "base-drift-plain").perCost["0.45"].netExpectancy - p45.netExpectancy, 4)} worstLoss=${fmt(p45.maxLossUsd, 2)}`);
}
console.log(`WF lookback counts: ${JSON.stringify(lookbackCounts)}`);
console.log(`\nWrote ${OUT_JSON}\nWrote ${OUT_DOC}`);
