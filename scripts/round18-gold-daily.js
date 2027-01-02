#!/usr/bin/env node
/**
 * Round 18 - strong-day two-day entry window with body > 0.2 (research only).
 *
 * Pre-registered one new trial:
 *   strong-window2-body-0.2
 *
 * Honest trial count: 1 new trial, N = 1089 prior + 1 = 1090.
 * DSR variance uses 96 prior trial Sharpes + 1 new = 97.
 * Slices and the drift portfolio are diagnostics of the same trial, not extra trials.
 *
 * Does not touch live rules, demo rules, APIs, settings, or the sealed hold-out.
 * Writes research/round18-gold-daily-results.json and docs/round18-gold-daily.md.
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const ROOT = path.resolve(__dirname, "..");
const DATA_FILE = path.join(ROOT, "research", "gold-long", "xauusd-15m.json");
const R13_JSON = path.join(ROOT, "research", "round13-gold-daily-results.json");
const R14_JSON = path.join(ROOT, "research", "round14-gold-daily-results.json");
const R15_JSON = path.join(ROOT, "research", "round15-gold-daily-results.json");
const R16_JSON = path.join(ROOT, "research", "round16-gold-daily-results.json");
const R17_JSON = path.join(ROOT, "research", "round17-gold-daily-results.json");
const PREREG_DEF = path.join(ROOT, "scripts", "rounds", "round18-gold-daily.json");
const PREREG_REC = path.join(ROOT, "scripts", "rounds", "round18-gold-daily.preregistration.json");
const HOLDOUT_CUT = "2026-12-10T00:00:00Z";
const OUT_JSON = path.join(ROOT, "research", "round18-gold-daily-results.json");
const OUT_DOC = path.join(ROOT, "docs", "round18-gold-daily.md");

const BAR_MS = 15 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const DAY_START_MS = 22 * HOUR_MS;
const COSTS = [0.2, 0.45];
const BASE_COST = 0.45;
const MIN_TRADES = 100;
const MIN_EXPECTANCY = 0.08;
const MIN_TSTAT = 2.0;
const MIN_BLOCKS = 2;
const MIN_DSR = 0.95;

/* ------------------------ verify pre-registration ------------------------ */
function verifyPreregistration() {
  const raw = fs.readFileSync(PREREG_DEF);
  const def = JSON.parse(raw.toString("utf8"));
  const rec = JSON.parse(fs.readFileSync(PREREG_REC, "utf8"));
  const hash = crypto.createHash("sha256").update(raw).digest("hex");
  if (hash !== rec.sha256) throw new Error("Round 18 definition changed after pre-registration");
  return { def, rec, hash };
}
const { def: PREREG_DEF_OBJ, rec: PREREG_REC_OBJ, hash: PREREG_HASH } = verifyPreregistration();
const PREREG_TRIAL_IDS = PREREG_DEF_OBJ.newTrials.map((t) => t.id);
if (PREREG_TRIAL_IDS.length !== PREREG_DEF_OBJ.totalNewTrials) throw new Error("pre-registered trial count mismatch");
if (PREREG_TRIAL_IDS.length !== 1) throw new Error("Round 18 must pre-register exactly one trial");

/* --------------------------------- maths --------------------------------- */
function dayStartOf(t) { return Math.floor((t - DAY_START_MS) / DAY_MS) * DAY_MS + DAY_START_MS; }
function mean(xs) { return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null; }
function sampleVar(xs) {
  const n = xs.length;
  if (n < 2) return 0;
  const m = mean(xs);
  return xs.reduce((a, b) => a + (b - m) ** 2, 0) / (n - 1);
}
function stdev(xs) { return Math.sqrt(sampleVar(xs)); }
function tStat(xs) {
  if (xs.length < 2) return null;
  const sd = stdev(xs);
  return sd > 0 ? mean(xs) / (sd / Math.sqrt(xs.length)) : null;
}
function pearson(xs, ys) {
  const n = Math.min(xs.length, ys.length);
  if (n < 2) return null;
  const mx = mean(xs), my = mean(ys);
  let cov = 0, vx = 0, vy = 0;
  for (let i = 0; i < n; i++) {
    cov += (xs[i] - mx) * (ys[i] - my);
    vx += (xs[i] - mx) ** 2;
    vy += (ys[i] - my) ** 2;
  }
  return vx > 0 && vy > 0 ? cov / Math.sqrt(vx * vy) : null;
}
function maxDrawdown(values) {
  let eq = 0, peak = 0, dd = 0;
  for (const v of values) {
    eq += v;
    if (eq > peak) peak = eq;
    if (eq - peak < dd) dd = eq - peak;
  }
  return dd;
}
function moments(xs) {
  const n = xs.length, m = mean(xs);
  const m2 = xs.reduce((a, b) => a + (b - m) ** 2, 0) / n;
  if (!(m2 > 0)) return { skew: 0, kurt: 3 };
  const m3 = xs.reduce((a, b) => a + (b - m) ** 3, 0) / n;
  const m4 = xs.reduce((a, b) => a + (b - m) ** 4, 0) / n;
  return { skew: m3 / Math.pow(m2, 1.5), kurt: m4 / (m2 * m2) };
}
function erf(x) {
  const s = Math.sign(x); x = Math.abs(x);
  const a1 = 0.254829592, a2 = -0.284496736, a3 = 1.421413741, a4 = -1.453152027, a5 = 1.061405429;
  const p = 0.3275911, t = 1 / (1 + p * x);
  const y = 1 - (((((a5 * t + a4) * t + a3) * t + a2) * t + a1) * t) * Math.exp(-x * x);
  return s * y;
}
function normCdf(x) { return 0.5 * (1 + erf(x / Math.SQRT2)); }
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
  if (n < 2) return { dsr: null, sharpeAnnual: null, sr0: null };
  const sd = stdev(rs);
  if (!(sd > 0)) return { dsr: null, sharpeAnnual: null, sr0: null };
  const srTrade = mean(rs) / sd;
  const sr = srTrade * Math.sqrt(n / YEARS);
  const { skew, kurt } = moments(rs);
  const gamma = 0.5772156649015329;
  const sr0 = Math.sqrt(Math.max(trialVarSR, 1e-12)) *
    ((1 - gamma) * normInv(1 - 1 / trials) + gamma * normInv(1 - 1 / (trials * Math.E)));
  const denom = Math.sqrt(Math.max(1e-12, 1 - skew * sr + ((kurt - 1) / 4) * sr * sr));
  const z = ((sr - sr0) * Math.sqrt(n - 1)) / denom;
  return { dsr: normCdf(z), sharpeAnnual: sr, sr0 };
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
  const b = ALL_BARS[idx], tDay = dayStartOf(b.t);
  let d = dailyMap.get(tDay);
  if (!d) { d = { t: tDay, o: b.o, h: b.h, l: b.l, c: b.c, startIdx: idx, endIdx: idx + 1, count: 1 }; dailyMap.set(tDay, d); }
  else { if (b.h > d.h) d.h = b.h; if (b.l < d.l) d.l = b.l; d.c = b.c; d.endIdx = idx + 1; d.count += 1; }
}
const DAILY = [...dailyMap.values()].sort((a, b) => a.t - b.t);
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
function highLookback(i, n) {
  if (i < n) return null;
  let hi = -Infinity;
  for (let k = i - n; k <= i - 1; k++) if (DAILY[k].h > hi) hi = DAILY[k].h;
  return hi;
}
const PERIOD_START = firstT, PERIOD_END = lastT + BAR_MS;
const BLOCK_BOUNDS = [0, 1, 2, 3].map((k) => PERIOD_START + ((PERIOD_END - PERIOD_START) * k) / 3);
function blockOf(t) { return t < BLOCK_BOUNDS[1] ? 0 : t < BLOCK_BOUNDS[2] ? 1 : 2; }

/* ------------------------------ simulation ------------------------------ */
function simulateLong({ entryIdx, cutoffT, stopPrice = null, targetPrice = null }) {
  const entryBar = ALL_BARS[entryIdx];
  if (!entryBar) return null;
  const entryPrice = entryBar.o;
  if (!(entryPrice > 0)) return null;
  let exitPrice = null, exitT = null, outcome = null;
  let minLow = entryPrice, maxHigh = entryPrice, lastBar = null;
  for (let j = entryIdx; j < ALL_BARS.length; j++) {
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
    exitPrice = lastBar.c; outcome = "time"; exitT = lastBar.t + BAR_MS;
  }
  return { entryT: entryBar.t, exitT, entryPrice, exitPrice, stopPrice, targetPrice, move: exitPrice - entryPrice, outcome, minLow, maxHigh, mae: Math.max(0, entryPrice - minLow) };
}
function makeTrade({ entryDayIdx, cutoffT, risk = null, stopPrice = null, targetPrice = null, meta = {} }) {
  const day = DAILY[entryDayIdx];
  const sim = simulateLong({ entryIdx: day.startIdx, cutoffT, stopPrice, targetPrice });
  if (!sim) return null;
  const grossR = risk ? sim.move / risk : sim.move;
  return {
    ...meta,
    dayIdx: entryDayIdx, dayT: day.t, entryT: sim.entryT, exitT: sim.exitT,
    entryPrice: sim.entryPrice, exitPrice: sim.exitPrice, move: sim.move, outcome: sim.outcome,
    risk, stopPrice, targetPrice, grossR, mae: sim.mae, mfe: sim.maxHigh - sim.entryPrice,
    stopUsd: stopPrice != null ? sim.entryPrice - stopPrice : null,
    noStop: stopPrice == null,
  };
}
function netR(trade, cost) { return trade.risk ? trade.grossR - cost / trade.risk : trade.move - cost; }

/* ------------------------------ strong rule ------------------------------ */
function buildStrongVariant({ highLookback: lookback = 50, bodyMinAtr = 0.6, bodyFilter = true, twoDay = false }) {
  const byEntryDay = new Map();
  function addEntry(signalDayIdx, tag) {
    const i = signalDayIdx;
    const a = ATR[i];
    const entryDayIdx = i + 1;
    const entryDay = DAILY[entryDayIdx];
    if (!(a > 0) || !entryDay || byEntryDay.has(entryDayIdx)) return;
    const entryPrice = ALL_BARS[entryDay.startIdx].o;
    if (!(entryPrice > 0)) return;
    const risk = 0.45 * a;
    const tr = makeTrade({
      entryDayIdx,
      cutoffT: entryDay.t + 8 * HOUR_MS,
      risk,
      stopPrice: entryPrice - risk,
      targetPrice: entryPrice + 0.6 * risk,
      meta: { signalDayIdx: i, signalT: DAILY[i].t, atr: a, entryTag: tag },
    });
    if (tr) byEntryDay.set(entryDayIdx, tr);
  }
  for (let i = 199; i < DAILY.length - 1; i++) {
    const b = DAILY[i];
    const a = ATR[i];
    if (!(a > 0) || !Number.isFinite(SMA200[i])) continue;
    const hi = highLookback(i, lookback);
    if (hi == null || !(b.c > SMA200[i]) || !(b.c > hi)) continue;
    if (bodyFilter) {
      const body = b.c - b.o;
      if (!(body > bodyMinAtr * a)) continue;
    }
    addEntry(i, "signal");
    if (twoDay) {
      const next = i + 1;
      if (next < DAILY.length - 1) {
        const hiNext = highLookback(next, 50);
        if (hiNext != null && DAILY[next].c > hiNext) addEntry(next, "second");
      }
    }
  }
  return [...byEntryDay.values()].sort((a, b) => a.entryT - b.entryT);
}

/* ------------------------------ drift rule ------------------------------ */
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
function runDemoDriftCap() {
  const trades = [];
  const sessionStats = { total: 0, full: 0, dropped: 0 };
  for (let i = 0; i < DAILY.length; i++) {
    const day = DAILY[i];
    const utcDow = new Date(day.t).getUTCDay();
    if (!(utcDow >= 0 && utcDow <= 4)) continue;
    sessionStats.total += 1;
    if (!isFullDriftSession(day).full) { sessionStats.dropped += 1; continue; }
    sessionStats.full += 1;
    const entryPrice = ALL_BARS[day.startIdx].o;
    if (!(entryPrice > 0)) continue;
    const tr = makeTrade({
      entryDayIdx: i,
      cutoffT: day.t + 5 * HOUR_MS,
      risk: null,
      stopPrice: entryPrice - 120, // live demo 12% disaster cap, $120 at $1,000
      meta: { dayT: day.t, utcDow },
    });
    if (tr) trades.push(tr);
  }
  return { trades, sessionStats };
}

/* ------------------------------- summaries ------------------------------- */
function describeTrades(trades, cost) {
  const rs = trades.map((t) => netR(t, cost));
  const pnlUsd = trades.map((t) => t.move - cost);
  const n = rs.length;
  const blocks = [[], [], []];
  for (let i = 0; i < trades.length; i++) blocks[blockOf(trades[i].entryT)].push(rs[i]);
  const blockExp = blocks.map((b) => (b.length ? mean(b) : null));
  const positiveBlocks = blockExp.filter((x) => x != null && x > 0).length;
  const stopUsd = trades.filter((t) => t.stopPrice != null).map((t) => t.stopUsd);
  const worstLossUsd = pnlUsd.length ? Math.max(0, ...pnlUsd.map((x) => -x)) : null;
  return {
    n,
    tradesPerYear: Number((n / YEARS).toFixed(1)),
    winrate: n ? Number(((rs.filter((r) => r > 0).length / n) * 100).toFixed(1)) : null,
    grossExpectancy: n ? Number(mean(trades.map((t) => t.grossR)).toFixed(4)) : null,
    netExpectancy: n ? Number(mean(rs).toFixed(4)) : null,
    tStat: tStat(rs) == null ? null : Number(tStat(rs).toFixed(2)),
    totalR: n ? Number(rs.reduce((a, b) => a + b, 0).toFixed(2)) : 0,
    maxDrawdownR: n ? Number(maxDrawdown(rs).toFixed(2)) : 0,
    blocks: blockExp.map((x) => (x == null ? null : Number(x.toFixed(3)))),
    positiveBlocks,
    avgStopUsd: stopUsd.length ? Number(mean(stopUsd).toFixed(2)) : null,
    worstStopUsd: stopUsd.length ? Number(Math.max(...stopUsd).toFixed(2)) : null,
    worstAdverseUsd: n ? Number(Math.max(...trades.map((t) => t.mae)).toFixed(2)) : null,
    worstLossUsd: worstLossUsd == null ? null : Number(worstLossUsd.toFixed(2)),
    stopped: trades.filter((t) => t.outcome === "stop").length,
    targeted: trades.filter((t) => t.outcome === "target").length,
    timeExited: trades.filter((t) => t.outcome === "time").length,
    rs,
  };
}

function sliceStats(trades, cost, fromYear, toYear) {
  const arr = trades.filter((t) => {
    const y = new Date(t.entryT).getUTCFullYear();
    return y >= fromYear && y <= toYear;
  });
  const rs = arr.map((t) => netR(t, cost));
  const years = toYear - fromYear + 1;
  const blocks = [[], [], []];
  for (let i = 0; i < arr.length; i++) blocks[Math.min(2, Math.floor((i * 3) / Math.max(1, arr.length)))].push(rs[i]);
  const blockExp = blocks.map((b) => (b.length ? mean(b) : null));
  const positiveBlocks = blockExp.filter((x) => x != null && x > 0).length;
  return {
    fromYear,
    toYear,
    years,
    cost,
    n: rs.length,
    tradesPerYear: Number((rs.length / years).toFixed(1)),
    netExpectancy: rs.length ? Number(mean(rs).toFixed(4)) : null,
    tStat: tStat(rs) == null ? null : Number(tStat(rs).toFixed(2)),
    totalR: rs.length ? Number(rs.reduce((a, b) => a + b, 0).toFixed(2)) : 0,
    blocks: blockExp.map((x) => (x == null ? null : Number(x.toFixed(3)))),
    positiveBlocks,
  };
}

function portfolioView(strongTrades, driftTrades, cost = 0.45) {
  const dayMap = new Map();
  function add(dayT, side, pnl) {
    let row = dayMap.get(dayT);
    if (!row) { row = { dayT, strong: 0, drift: 0, hasStrong: false, hasDrift: false }; dayMap.set(dayT, row); }
    row[side] += pnl;
    row[`has${side === "strong" ? "Strong" : "Drift"}`] = true;
  }
  for (const t of strongTrades) add(dayStartOf(t.entryT), "strong", t.move - cost);
  for (const t of driftTrades) add(dayStartOf(t.entryT), "drift", t.move - cost);
  const days = [...dayMap.values()].sort((a, b) => a.dayT - b.dayT);
  const strongSeries = days.map((d) => d.strong);
  const driftSeries = days.map((d) => d.drift);
  const combined = days.map((d) => d.strong + d.drift);
  let worstDay = null;
  for (const d of days) {
    const pnl = d.strong + d.drift;
    if (!worstDay || pnl < worstDay.pnlUsd) worstDay = { day: new Date(d.dayT).toISOString(), pnlUsd: Number(pnl.toFixed(3)) };
  }
  const allTrades = [];
  for (const t of strongTrades) allTrades.push({ exitT: t.exitT, pnlUsd: t.move - cost });
  for (const t of driftTrades) allTrades.push({ exitT: t.exitT, pnlUsd: t.move - cost });
  allTrades.sort((a, b) => a.exitT - b.exitT);
  const tradeSeries = allTrades.map((t) => t.pnlUsd);
  const totalUsd = combined.reduce((a, b) => a + b, 0);
  const overlap = days.filter((d) => d.hasStrong && d.hasDrift);
  return {
    cost,
    trades: allTrades.length,
    tradesPerYear: Number((allTrades.length / YEARS).toFixed(1)),
    totalUsd: Number(totalUsd.toFixed(2)),
    totalUsdPerYear: Number((totalUsd / YEARS).toFixed(2)),
    worstSingleDayUsd: worstDay ? worstDay.pnlUsd : null,
    worstSingleDay: worstDay ? worstDay.day : null,
    maxDrawdownDailyUsd: Number(maxDrawdown(combined).toFixed(2)),
    maxDrawdownTradeUsd: Number(maxDrawdown(tradeSeries).toFixed(2)),
    correlationDailyPnl: (() => { const r = pearson(strongSeries, driftSeries); return r == null ? null : Number(r.toFixed(3)); })(),
    daysBothOpen: overlap.length,
    daysBothOpenPerYear: Number((overlap.length / YEARS).toFixed(1)),
    tradingDaysWithEitherRule: days.length,
  };
}

/* ------------------------------- build rows ------------------------------- */
const driftRun = runDemoDriftCap();
const driftTrades = driftRun.trades;
if (driftTrades.some((t) => t.outcome === "stop")) throw new Error("unexpected drift cap trigger");

const rows = [];
function addRow({ id, family, label, rule, trades, isNewTrial, extra = {} }) {
  const perCost = {};
  for (const c of COSTS) perCost[c.toFixed(2)] = describeTrades(trades, c);
  const c45 = perCost["0.45"];
  rows.push({
    id, family, label, rule, extra, isNewTrial,
    n: trades.length,
    tradesPerYear: c45.tradesPerYear,
    risk: {
      hasFixedStop: trades.some((t) => t.stopPrice != null),
      noStop: trades.every((t) => t.stopPrice == null),
      worstCaseUsdAt001Lot: c45.worstStopUsd,
      worstExitLossUsd45: c45.worstLossUsd,
      note: "Strong-day fixed stop 0.45 x ATR14. At 0.01 lot (1 oz), the stop distance in USD/oz equals the USD risk; worst single loss is the worst actual exit at the stated round-trip cost.",
    },
    perCost,
    _trades: trades,
  });
}

const baseTrades = buildStrongVariant({ highLookback: 50, bodyMinAtr: 0.6, bodyFilter: true, twoDay: false });
addRow({
  id: "base-strong",
  family: "baseline",
  label: "Current strong-day (baseline)",
  rule: "close>SMA200, close>prior 50-day high, body>0.6 ATR14; buy next 22:00 UTC open; stop 0.45 ATR14; target 0.6R; exit 06:00 UTC",
  trades: baseTrades,
  isNewTrial: false,
});

const variantTrades = buildStrongVariant({ highLookback: 50, bodyMinAtr: 0.2, bodyFilter: true, twoDay: true });
addRow({
  id: "strong-window2-body-0.2",
  family: "window-and-body",
  label: "Strong-day two-day window + body > 0.2",
  rule: "close>SMA200, close>prior 50-day high, body>0.2 ATR14; normal entry next 22:00 UTC open plus second entry following 22:00 UTC open if the day after the signal closes above its prior 50-day high; each entry uses 0.45 ATR14 stop, 0.6R target, 06:00 UTC exit; one trade per entry day",
  trades: variantTrades,
  isNewTrial: true,
  extra: {
    secondEntries: variantTrades.filter((t) => t.entryTag === "second").length,
    firstEntries: variantTrades.filter((t) => t.entryTag === "signal").length,
  },
});

const baseRow = rows.find((r) => r.id === "base-strong");
const variantRow = rows.find((r) => r.id === "strong-window2-body-0.2");
const baseN = baseRow.n;
const baseT = baseRow.perCost["0.45"].tStat;
if (baseN !== 148) throw new Error(`baseline strong-day trades expected 148, got ${baseN}`);
if (Math.abs(baseRow.perCost["0.45"].netExpectancy - 0.2347) > 0.0002) throw new Error("baseline strong-day net mismatch");

const actualNewIds = rows.filter((r) => r.isNewTrial).map((r) => r.id);
const missing = PREREG_TRIAL_IDS.filter((id) => !actualNewIds.includes(id));
const extraIds = actualNewIds.filter((id) => !PREREG_TRIAL_IDS.includes(id));
if (missing.length || extraIds.length) throw new Error(`trial list mismatch: ${missing.join(",")} ${extraIds.join(",")}`);

/* ----------------------- DSR variance and gates ----------------------- */
function priorSharpesFrom(file) {
  const data = JSON.parse(fs.readFileSync(file, "utf8"));
  const out = {};
  for (const c of COSTS) {
    const key = c.toFixed(2);
    const arr = [];
    for (const id of data.trialIds || []) {
      const r = (data.rows || []).find((x) => x.id === id);
      const s = r && r.perCost && r.perCost[key] && r.perCost[key].sharpeAnnual;
      arr.push(Number.isFinite(s) ? s : 0);
    }
    out[key] = arr;
  }
  return out;
}
const p13 = priorSharpesFrom(R13_JSON);
const p14 = priorSharpesFrom(R14_JSON);
const p15 = priorSharpesFrom(R15_JSON);
const p16 = priorSharpesFrom(R16_JSON);
const p17 = priorSharpesFrom(R17_JSON);
const priorSharpes = {};
for (const c of COSTS) priorSharpes[c.toFixed(2)] = [...p13[c.toFixed(2)], ...p14[c.toFixed(2)], ...p15[c.toFixed(2)], ...p16[c.toFixed(2)], ...p17[c.toFixed(2)]];
const priorCount = priorSharpes["0.45"].length;
if (priorCount !== 96) throw new Error(`prior sharpes expected 96, got ${priorCount}`);
const PRIOR_TRIALS = PREREG_DEF_OBJ.priorTrials.totalPrior;
if (PRIOR_TRIALS !== 1089) throw new Error(`prior trials expected 1089, got ${PRIOR_TRIALS}`);
const DSR_TRIALS = PRIOR_TRIALS + actualNewIds.length;
if (DSR_TRIALS !== 1090) throw new Error(`DSR trials expected 1090, got ${DSR_TRIALS}`);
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
    round18NewSharpes: actualNewIds.length,
    trialsWithTrades: sharpes.length,
    trialVarSR: V,
    trialSharpeSd: Math.sqrt(V),
    dsrTrials: DSR_TRIALS,
    priorTrials: PRIOR_TRIALS,
    round18NewTrials: actualNewIds.length,
  };
}
for (const row of rows) {
  for (const c of COSTS) {
    const key = c.toFixed(2);
    const pc = row.perCost[key];
    const dsrInfo = deflatedSharpe({ rs: pc.rs, trialVarSR: trialStatsByCost[key].trialVarSR, trials: DSR_TRIALS });
    pc.dsr = dsrInfo.dsr == null ? null : Number(dsrInfo.dsr.toFixed(4));
    pc.sharpeAnnual = dsrInfo.sharpeAnnual == null ? null : Number(dsrInfo.sharpeAnnual.toFixed(3));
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

/* ------------------------- slices and portfolio ------------------------- */
const slices = {
  "2013-2021": {},
  "2022-2025": {},
};
for (const c of COSTS) {
  const key = c.toFixed(2);
  slices["2013-2021"][key] = sliceStats(variantTrades, c, 2013, 2021);
  slices["2022-2025"][key] = sliceStats(variantTrades, c, 2022, 2025);
}

const basePortfolio = portfolioView(baseTrades, driftTrades, BASE_COST);
const variantPortfolio = portfolioView(variantTrades, driftTrades, BASE_COST);
const r17 = JSON.parse(fs.readFileSync(R17_JSON, "utf8"));
const r17Base = r17.part4Portfolio.baseStrongPlusDrift;
const r17Body02 = r17.part4Portfolio.rowsThatRaiseTrades.find((x) => x.id === "strong-body-0.2").portfolio;
if (Math.abs(basePortfolio.totalUsdPerYear - r17Base.totalUsdPerYear) > 0.02) throw new Error("base portfolio mismatch vs Round 17");
if (Math.abs(basePortfolio.maxDrawdownDailyUsd - r17Base.maxDrawdownDailyUsd) > 0.02) throw new Error("base portfolio drawdown mismatch vs Round 17");

/* --------------------------------- verdict --------------------------------- */
const v45 = variantRow.perCost["0.45"];
const v20 = variantRow.perCost["0.20"];
const b45 = baseRow.perCost["0.45"];
const b20 = baseRow.perCost["0.20"];
const passesAllGates45 = v45.pass;
const passesAllGates20 = v20.pass;
const beatsNetExpectancy = v45.netExpectancy > b45.netExpectancy;
const beatsTStat = v45.tStat > b45.tStat;
const beatsCurrentStrongDay = passesAllGates45 && beatsNetExpectancy && beatsTStat;
const verdict = {
  question: PREREG_DEF_OBJ.verdictQuestion,
  passesAllGates45,
  passesAllGates20,
  passesAllGatesDetail45: {
    trades100Plus: v45.n >= MIN_TRADES,
    netExpectancyAtLeast008: v45.netExpectancy >= MIN_EXPECTANCY,
    tAtLeast2: v45.tStat >= MIN_TSTAT,
    blocksAtLeast2of3: v45.positiveBlocks >= MIN_BLOCKS,
    dsrAtLeast095: v45.dsr >= MIN_DSR,
    failReasons: v45.failReasons,
  },
  beatsCurrentStrongDay,
  beatsCriterion: "passes every hard gate at 0.45 and has higher net expectancy and higher t than the 148-trade current strong-day rule",
  beatsNetExpectancy,
  beatsTStat,
  plain: passesAllGates45
    ? (beatsCurrentStrongDay
      ? `PASSES every gate at 0.45 and beats current strong-day on net expectancy and t: ${v45.n} trades (${variantRow.tradesPerYear}/yr), net ${v45.netExpectancy}R, t ${v45.tStat}, DSR ${v45.dsr}.`
      : `PASSES every gate at 0.45 but does NOT beat current strong-day on edge quality: net ${v45.netExpectancy}R vs ${b45.netExpectancy}R and t ${v45.tStat} vs ${b45.tStat}; it only adds ${v45.n - baseN} trades.`)
    : `FAILS the hard gate at 0.45: ${v45.failReasons.join("; ")}. It does not beat current strong-day.`,
};
if (!passesAllGates45) {
  verdict.nextTestIfFails = "Do not tune this combination again. Pre-register a forward-only paper test of the stronger single gate-passing row from Round 17, body > 0.2 alone (194 trades, +0.1863R, t 5.31, DSR 0.9895 at 0.45), while keeping the current strong-day and drift demo rules unchanged.";
} else {
  verdict.nextTestIfFails = "No failed gate to follow up. If this variant fails in forward demo trading, return to the current strong-day rule and do not tune this combination again.";
}

/* --------------------------------- output --------------------------------- */
const generatedAt = new Date().toISOString();
const output = {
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
    priorSharpes: priorCount,
    newSharpes: priorCount + actualNewIds.length,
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
    blocks: 3,
    minDSR: MIN_DSR,
    costs: COSTS,
    baseCost: BASE_COST,
    dsrTrials: DSR_TRIALS,
  },
  dsrNote: `N = ${DSR_TRIALS} (993 Round 11 + 69 Round 13 + 13 Round 14 + 7 Round 15 + 1 Round 16 + 6 Round 17 + 1 Round 18). V uses ${trialStatsByCost["0.45"].trialsWithTrades} counted trial Sharpes (96 prior + 1 new). Slices and the drift portfolio are diagnostics, not extra trials.`,
  trialStatsByCost,
  baselineStrong: {
    id: baseRow.id,
    n: baseRow.n,
    tradesPerYear: baseRow.tradesPerYear,
    perCost: baseRow.perCost,
    risk: baseRow.risk,
  },
  part1SingleVariant: {
    id: variantRow.id,
    label: variantRow.label,
    rule: variantRow.rule,
    extra: {
      ...variantRow.extra,
      extraTradesVsBase: variantRow.n - baseN,
    },
    n: variantRow.n,
    tradesPerYear: variantRow.tradesPerYear,
    perCost: variantRow.perCost,
    risk: variantRow.risk,
  },
  part2Slices: slices,
  part3Portfolio: {
    cost: BASE_COST,
    driftRule: "plain everyday drift + live 12% $120 disaster cap; drift cap fired 0 times",
    currentStrongPlusDrift: {
      source: "Round 17 result",
      tradesPerYear: r17Base.tradesPerYear,
      totalUsdPerYear: r17Base.totalUsdPerYear,
      worstSingleDayUsd: r17Base.worstSingleDayUsd,
      maxDrawdownDailyUsd: r17Base.maxDrawdownDailyUsd,
      maxDrawdownTradeUsd: r17Base.maxDrawdownTradeUsd,
      correlationDailyPnl: r17Base.correlationDailyPnl,
      daysBothOpenPerYear: r17Base.daysBothOpenPerYear,
    },
    body02PlusDrift: {
      source: "Round 17 result",
      tradesPerYear: r17Body02.tradesPerYear,
      totalUsdPerYear: r17Body02.totalUsdPerYear,
      worstSingleDayUsd: r17Body02.worstSingleDayUsd,
      maxDrawdownDailyUsd: r17Body02.maxDrawdownDailyUsd,
      maxDrawdownTradeUsd: r17Body02.maxDrawdownTradeUsd,
      correlationDailyPnl: r17Body02.correlationDailyPnl,
      daysBothOpenPerYear: r17Body02.daysBothOpenPerYear,
    },
    newVariantPlusDrift: variantPortfolio,
  },
  verdict,
  summary: verdict,
  trialIds: actualNewIds,
  rows: rows.map(({ _trades, ...r }) => r),
};
fs.writeFileSync(OUT_JSON, JSON.stringify(output, null, 2) + "\n");

/* --------------------------------- report --------------------------------- */
const fmt = (x, d = 2) => (x == null || !Number.isFinite(Number(x)) ? "n/a" : Number(x).toFixed(d));
function blocksStr(pc) { return `${pc.blocks.map((b) => fmt(b, 3)).join(" / ")} (${pc.positiveBlocks}/3)`; }

const doc = [];
doc.push("# Round 18 — Strong-day two-day entry window with body > 0.2");
doc.push("");
doc.push("**Research only. No live rule changed, no demo rule changed, no API or setting changed, no deploy. The sealed hold-out was not read or touched.**");
doc.push("");
doc.push("## Pre-registration");
doc.push("");
doc.push("- Definition: `scripts/rounds/round18-gold-daily.json`; record: `scripts/rounds/round18-gold-daily.preregistration.json`.");
doc.push(`- Registered before the Round 18 test ran: **${PREREG_REC_OBJ.registeredAt}**, SHA-256 hash **${PREREG_HASH}** (hash of definition file bytes).`);
doc.push(`- New trials: **1** (\`strong-window2-body-0.2\`). It is counted in N and in DSR variance whether it passes or fails. Prior trial count: **${PRIOR_TRIALS}** (993 Round 11 + 69 Round 13 + 13 Round 14 + 7 Round 15 + 1 Round 16 + 6 Round 17). Total N for DSR: **${DSR_TRIALS}**; counted trial Sharpes: **97** (96 prior + 1 new).`);
doc.push("- The 2013-2021 and 2022-2025 slices and the drift portfolio are diagnostics of the same trial, not extra trials.");
doc.push("");
doc.push("## Data, fixed method and gates");
doc.push("");
doc.push(`- Data: \`research/gold-long/xauusd-15m.json\`, **${ALL_BARS.length} bars**, ${new Date(firstT).toISOString()} to ${new Date(lastT).toISOString()}, strictly before the sealed hold-out cut ${HOLDOUT_CUT}. Trading day starts 22:00 UTC.`);
doc.push("- Current strong-day rule: completed daily bar with close > SMA200, close > highest high of prior 50 days, body (close - open) > 0.6 x daily ATR14. Buy next trading day 22:00 UTC open; stop 0.45 x signal-day ATR14; target 0.6R; time exit 06:00 UTC the same trading day. 0.01 lot (1 oz).");
doc.push("- Round 18 variant: same rule and same stop, target and exit, but body > **0.2** x ATR14 and the **two-day entry window**. After the normal entry at day i+1 22:00 UTC open, a second entry is allowed at day i+2 22:00 UTC open if day i+1 close is above its prior 50-day high. The second entry uses day i+1 ATR14 for its 0.45 ATR stop and 0.6R target. Only one trade is taken per entry day.");
doc.push("- For stop rules, R = stop distance, so cost in R is cost (USD/oz) divided by stop distance (USD/oz). Worst single loss is the worst actual exit at 0.01 lot after the stated round-trip cost.");
doc.push(`- Costs: USD/oz round trip at **0.45** (Exness Standard) and **0.20**. Gate at 0.45: ${MIN_TRADES}+ trades, net >= +${MIN_EXPECTANCY}R, t >= ${MIN_TSTAT}, at least ${MIN_BLOCKS}/3 blocks positive, DSR >= ${MIN_DSR}. The same gate is also shown at 0.20.`);
doc.push("");
doc.push("### Trial variance and DSR count");
doc.push("");
doc.push("| Cost | Prior Sharpes | Round 18 new Sharpes | Trial Sharpe SD | Trial variance V | N |");
doc.push("|---|---:|---:|---:|---:|---:|");
for (const c of COSTS) {
  const s = trialStatsByCost[c.toFixed(2)];
  doc.push(`| ${c.toFixed(2)} | ${s.priorSharpesCount} | ${s.round18NewSharpes} | ${fmt(s.trialSharpeSd, 4)} | ${fmt(s.trialVarSR, 5)} | ${s.dsrTrials} |`);
}
doc.push("");
doc.push("Prior Sharpes are 69 Round 13 + 13 Round 14 + 7 Round 15 + 1 Round 16 + 6 Round 17 = 96. The 1 new Round 18 row is in V and N.");
doc.push("");
doc.push("## 1. Pre-registered variant at 0.45 and 0.20");
doc.push("");
doc.push("| Rule | Cost | Trades | /yr | Net expectancy R | t | Blocks positive | DSR | Worst single loss USD | Worst stop USD | Gate |");
doc.push("|---|---:|---:|---:|---:|---:|---|---:|---:|---:|---|");
for (const r of [baseRow, variantRow]) {
  for (const c of COSTS) {
    const p = r.perCost[c.toFixed(2)];
    doc.push(`| ${r.label} | ${c.toFixed(2)} | ${p.n} | ${p.tradesPerYear} | ${fmt(p.netExpectancy, 4)} | ${fmt(p.tStat, 2)} | ${blocksStr(p)} | ${fmt(p.dsr, 4)} | ${fmt(p.worstLossUsd, 2)} | ${fmt(p.worstStopUsd, 2)} | ${p.pass ? "PASS" : "FAIL"} |`);
  }
}
doc.push("");
doc.push(`**Part 1 answer:** \`strong-window2-body-0.2\` has **${v45.n} trades** (${variantRow.tradesPerYear}/yr), net **${fmt(v45.netExpectancy, 4)}R**, t **${fmt(v45.tStat, 2)}**, blocks **${v45.positiveBlocks}/3**, DSR **${fmt(v45.dsr, 4)}**, worst single loss **$${fmt(v45.worstLossUsd, 2)}** at 0.45. At 0.20: **${v20.n} trades** (${variantRow.tradesPerYear}/yr), net **${fmt(v20.netExpectancy, 4)}R**, t **${fmt(v20.tStat, 2)}**, blocks **${v20.positiveBlocks}/3**, DSR **${fmt(v20.dsr, 4)}**, worst single loss **$${fmt(v20.worstLossUsd, 2)}**. Gate at 0.45: **${v45.pass ? "PASS" : "FAIL"}**; gate at 0.20: **${v20.pass ? "PASS" : "FAIL"}**.`);
doc.push("");
doc.push(`Against current strong-day at 0.45: **${v45.n - baseN} extra trades**, net expectancy ${fmt(v45.netExpectancy - b45.netExpectancy, 4)}R change, t ${fmt(v45.tStat - b45.tStat, 2)} change, DSR ${fmt(v45.dsr - b45.dsr, 4)} change.`);
doc.push("");
doc.push("## 2. Slices: 2013-2021 and 2022-2025");
doc.push("");
doc.push("| Slice | Years | Cost | Trades | /yr | Net expectancy R | t | Blocks positive | Total R |");
doc.push("|---|---:|---:|---:|---:|---:|---:|---|---:|");
for (const name of ["2013-2021", "2022-2025"]) {
  for (const c of COSTS) {
    const s = slices[name][c.toFixed(2)];
    doc.push(`| ${name} | ${s.years} | ${c.toFixed(2)} | ${s.n} | ${s.tradesPerYear} | ${fmt(s.netExpectancy, 4)} | ${fmt(s.tStat, 2)} | ${blocksStr(s)} | ${fmt(s.totalR, 2)} |`);
  }
}
doc.push("");
{
  const a45 = slices["2013-2021"]["0.45"], b450 = slices["2022-2025"]["0.45"];
  const a20 = slices["2013-2021"]["0.20"], b20 = slices["2022-2025"]["0.20"];
  const totalR = a45.totalR + b450.totalR;
  const recentShare = totalR !== 0 ? (b450.totalR / totalR) * 100 : null;
  doc.push(`**Part 2 answer:** at 0.45, 2013-2021 is **${fmt(a45.netExpectancy, 4)}R** (t ${fmt(a45.tStat, 2)}, ${a45.n} trades) and 2022-2025 is **${fmt(b450.netExpectancy, 4)}R** (t ${fmt(b450.tStat, 2)}, ${b450.n} trades). 2022-2025 holds **${fmt(recentShare, 1)}%** of the total R over 2013-2025. At 0.20, 2013-2021 is **${fmt(a20.netExpectancy, 4)}R** (t ${fmt(a20.tStat, 2)}, ${a20.n} trades) and 2022-2025 is **${fmt(b20.netExpectancy, 4)}R** (t ${fmt(b20.tStat, 2)}, ${b20.n} trades).`);
}
doc.push("");
doc.push("## 3. Portfolio with the drift rule at 0.45");
doc.push("");
doc.push("All rows use the demo drift rule: plain everyday drift + live 12% $120 disaster cap, 0.01 lot each, 0.45 USD/oz round-trip cost. The drift cap fired 0 times.");
doc.push("");
doc.push("| Strong rule + drift | Total trades/yr | Total USD/yr | Worst single day USD | Max DD daily USD | Max DD trade USD | Daily P&L correlation | Both open days/yr |");
doc.push("|---|---:|---:|---:|---:|---:|---:|---:|");
doc.push(`| Current strong-day + drift (Round 17 reference) | ${r17Base.tradesPerYear} | ${fmt(r17Base.totalUsdPerYear, 2)} | ${fmt(r17Base.worstSingleDayUsd, 2)} | ${fmt(r17Base.maxDrawdownDailyUsd, 2)} | ${fmt(r17Base.maxDrawdownTradeUsd, 2)} | ${fmt(r17Base.correlationDailyPnl, 3)} | ${r17Base.daysBothOpenPerYear} |`);
doc.push(`| Body > 0.2 + drift (Round 17 reference) | ${r17Body02.tradesPerYear} | ${fmt(r17Body02.totalUsdPerYear, 2)} | ${fmt(r17Body02.worstSingleDayUsd, 2)} | ${fmt(r17Body02.maxDrawdownDailyUsd, 2)} | ${fmt(r17Body02.maxDrawdownTradeUsd, 2)} | ${fmt(r17Body02.correlationDailyPnl, 3)} | ${r17Body02.daysBothOpenPerYear} |`);
doc.push(`| Strong-day window + body > 0.2 + drift (Round 18) | ${variantPortfolio.tradesPerYear} | ${fmt(variantPortfolio.totalUsdPerYear, 2)} | ${fmt(variantPortfolio.worstSingleDayUsd, 2)} | ${fmt(variantPortfolio.maxDrawdownDailyUsd, 2)} | ${fmt(variantPortfolio.maxDrawdownTradeUsd, 2)} | ${fmt(variantPortfolio.correlationDailyPnl, 3)} | ${variantPortfolio.daysBothOpenPerYear} |`);
doc.push("");
{
  const dBaseUsd = variantPortfolio.totalUsdPerYear - r17Base.totalUsdPerYear;
  const dBaseDd = variantPortfolio.maxDrawdownDailyUsd - r17Base.maxDrawdownDailyUsd;
  const dBaseCorr = variantPortfolio.correlationDailyPnl - r17Base.correlationDailyPnl;
  const dBodyUsd = variantPortfolio.totalUsdPerYear - r17Body02.totalUsdPerYear;
  const dBodyDd = variantPortfolio.maxDrawdownDailyUsd - r17Body02.maxDrawdownDailyUsd;
  const dBodyCorr = variantPortfolio.correlationDailyPnl - r17Body02.correlationDailyPnl;
  doc.push(`**Part 3 answer:** Round 18 + drift makes **$${fmt(variantPortfolio.totalUsdPerYear, 2)}/yr**, with worst day **$${fmt(variantPortfolio.worstSingleDayUsd, 2)}**, daily max drawdown **$${fmt(variantPortfolio.maxDrawdownDailyUsd, 2)}**, and daily P&L correlation **${fmt(variantPortfolio.correlationDailyPnl, 3)}**. Versus current strong-day + drift: USD/yr ${dBaseUsd >= 0 ? "+" : "-"}$${fmt(Math.abs(dBaseUsd), 2)}, drawdown ${dBaseDd >= 0 ? "+" : "-"}$${fmt(Math.abs(dBaseDd), 2)}, correlation ${dBaseCorr >= 0 ? "+" : "-"}${fmt(Math.abs(dBaseCorr), 3)}. Versus body > 0.2 + drift: USD/yr ${dBodyUsd >= 0 ? "+" : "-"}$${fmt(Math.abs(dBodyUsd), 2)}, drawdown ${dBodyDd >= 0 ? "+" : "-"}$${fmt(Math.abs(dBodyDd), 2)}, correlation ${dBodyCorr >= 0 ? "+" : "-"}${fmt(Math.abs(dBodyCorr), 3)}.`);
}
doc.push("");
doc.push("## 4. Verdict");
doc.push("");
doc.push(`- Hard gates at 0.45: trades ${v45.n} (${v45.n >= MIN_TRADES ? "PASS" : "FAIL"}), net ${fmt(v45.netExpectancy, 4)}R (${v45.netExpectancy >= MIN_EXPECTANCY ? "PASS" : "FAIL"}), t ${fmt(v45.tStat, 2)} (${v45.tStat >= MIN_TSTAT ? "PASS" : "FAIL"}), blocks ${v45.positiveBlocks}/3 (${v45.positiveBlocks >= MIN_BLOCKS ? "PASS" : "FAIL"}), DSR ${fmt(v45.dsr, 4)} (${v45.dsr >= MIN_DSR ? "PASS" : "FAIL"}).`);
doc.push(`- **Does it pass every gate?** **${passesAllGates45 ? "YES" : "NO"}** at 0.45. At 0.20: **${passesAllGates20 ? "YES" : "NO"}**.${v45.failReasons.length ? ` Fail reasons at 0.45: ${v45.failReasons.join("; ")}.` : ""}`);
doc.push(`- **Does it beat the current strong-day rule?** **${beatsCurrentStrongDay ? "YES" : "NO"}**. Criterion: pass every hard gate at 0.45 and have higher net expectancy and higher t than current strong-day. Round 18 net is ${fmt(v45.netExpectancy, 4)}R vs ${fmt(b45.netExpectancy, 4)}R, and t is ${fmt(v45.tStat, 2)} vs ${fmt(b45.tStat, 2)}.`);
doc.push("");
doc.push(`**Plain verdict:** ${verdict.plain}`);
doc.push("");
doc.push(`**Single next test if it fails:** ${verdict.nextTestIfFails}`);
doc.push("");
doc.push("## Files and checks");
doc.push("");
doc.push("- Pre-registration: `scripts/rounds/round18-gold-daily.json`, `scripts/rounds/round18-gold-daily.preregistration.json`");
doc.push("- Script: `scripts/round18-gold-daily.js`");
doc.push("- Results: `research/round18-gold-daily-results.json`");
doc.push("- This report: `docs/round18-gold-daily.md`");
doc.push("- No live rule, demo rule, API route, setting, journal, or sealed hold-out was changed. Nothing was deployed.");
fs.writeFileSync(OUT_DOC, doc.join("\n") + "\n");

/* -------------------------------- console -------------------------------- */
console.log(`Data: ${ALL_BARS.length} bars, ${new Date(firstT).toISOString()} .. ${new Date(lastT).toISOString()}`);
console.log(`Preregistered: ${PREREG_REC_OBJ.registeredAt} hash ${PREREG_HASH}`);
console.log(`New trials: ${actualNewIds.length}, prior trials: ${PRIOR_TRIALS}, DSR N=${DSR_TRIALS}, prior Sharpes=${priorCount}, total Sharpes=${priorCount + actualNewIds.length}`);
for (const c of COSTS) {
  const s = trialStatsByCost[c.toFixed(2)];
  console.log(`  cost ${c.toFixed(2)}: V ${fmt(s.trialVarSR, 5)} sd ${fmt(s.trialSharpeSd, 4)} prior ${s.priorSharpesCount} new ${s.round18NewSharpes} total ${s.trialsWithTrades}`);
}
for (const r of rows) {
  for (const c of COSTS) {
    const p = r.perCost[c.toFixed(2)];
    console.log(`${r.id.padEnd(24)} cost=${c.toFixed(2)} n=${String(p.n).padStart(4)} /yr=${String(p.tradesPerYear).padStart(5)} net=${fmt(p.netExpectancy, 4)} t=${fmt(p.tStat, 2)} blk=${p.positiveBlocks}/3 dsr=${fmt(p.dsr, 4)} worstLoss=${fmt(p.worstLossUsd, 2)} pass=${p.pass}`);
  }
}
console.log(`Baseline check: n=${baseN} net45=${fmt(baseRow.perCost["0.45"].netExpectancy, 4)} t45=${fmt(baseT, 2)}`);
for (const name of ["2013-2021", "2022-2025"]) {
  for (const c of COSTS) {
    const s = slices[name][c.toFixed(2)];
    console.log(`Slice ${name} cost=${c.toFixed(2)} n=${s.n} /yr=${s.tradesPerYear} net=${fmt(s.netExpectancy, 4)} t=${fmt(s.tStat, 2)} blocks=${s.positiveBlocks}/3 totalR=${fmt(s.totalR, 2)}`);
  }
}
console.log(`Current strong+drift: trades/yr=${r17Base.tradesPerYear} USD/yr=${fmt(r17Base.totalUsdPerYear, 2)} worstDay=${fmt(r17Base.worstSingleDayUsd, 2)} dailyDD=${fmt(r17Base.maxDrawdownDailyUsd, 2)} corr=${fmt(r17Base.correlationDailyPnl, 3)}`);
console.log(`Body0.2+drift: trades/yr=${r17Body02.tradesPerYear} USD/yr=${fmt(r17Body02.totalUsdPerYear, 2)} worstDay=${fmt(r17Body02.worstSingleDayUsd, 2)} dailyDD=${fmt(r17Body02.maxDrawdownDailyUsd, 2)} corr=${fmt(r17Body02.correlationDailyPnl, 3)}`);
console.log(`Round18+drift: trades/yr=${variantPortfolio.tradesPerYear} USD/yr=${fmt(variantPortfolio.totalUsdPerYear, 2)} worstDay=${fmt(variantPortfolio.worstSingleDayUsd, 2)} dailyDD=${fmt(variantPortfolio.maxDrawdownDailyUsd, 2)} tradeDD=${fmt(variantPortfolio.maxDrawdownTradeUsd, 2)} corr=${fmt(variantPortfolio.correlationDailyPnl, 3)}`);
console.log(`Verdict: pass45=${passesAllGates45} pass20=${passesAllGates20} beats=${beatsCurrentStrongDay}`);
console.log(`Next test if fails: ${verdict.nextTestIfFails}`);
console.log(`\nWrote ${OUT_JSON}\nWrote ${OUT_DOC}`);
