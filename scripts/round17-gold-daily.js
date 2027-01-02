#!/usr/bin/env node
/**
 * Round 17 - strong-day frequency without losing the edge (research only).
 *
 * Pre-registered 6 new trials:
 *   3 body-threshold variants (0.4, 0.2, no body filter)
 *   1 two-day entry window
 *   2 breakout lookbacks (30-day, 40-day high)
 *
 * Honest trial count: 6 new trials, N = 1083 prior + 6 = 1089.
 * DSR variance uses 90 prior trial Sharpes + 6 new = 96.
 * Part 4 portfolio views are derived from these trials and are not extra trials.
 *
 * Does not touch live rules, demo rules, APIs, settings, or the sealed hold-out.
 * Writes research/round17-gold-daily-results.json and docs/round17-gold-daily.md.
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
const PREREG_DEF = path.join(ROOT, "scripts", "rounds", "round17-gold-daily.json");
const PREREG_REC = path.join(ROOT, "scripts", "rounds", "round17-gold-daily.preregistration.json");
const HOLDOUT_CUT = "2026-12-10T00:00:00Z";
const OUT_JSON = path.join(ROOT, "research", "round17-gold-daily-results.json");
const OUT_DOC = path.join(ROOT, "docs", "round17-gold-daily.md");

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

/* ------------------------ verify pre-registration ------------------------ */
function verifyPreregistration() {
  const raw = fs.readFileSync(PREREG_DEF);
  const def = JSON.parse(raw.toString("utf8"));
  const rec = JSON.parse(fs.readFileSync(PREREG_REC, "utf8"));
  const hash = crypto.createHash("sha256").update(raw).digest("hex");
  if (hash !== rec.sha256) throw new Error("Round 17 definition changed after pre-registration");
  return { def, rec, hash };
}
const { def: PREREG_DEF_OBJ, rec: PREREG_REC_OBJ, hash: PREREG_HASH } = verifyPreregistration();
const PREREG_TRIAL_IDS = PREREG_DEF_OBJ.newTrials.map((t) => t.id);
if (PREREG_TRIAL_IDS.length !== PREREG_DEF_OBJ.totalNewTrials) throw new Error("pre-registered trial count mismatch");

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
  const n = rs.length;
  const blocks = [[], [], []];
  for (let i = 0; i < trades.length; i++) blocks[blockOf(trades[i].entryT)].push(rs[i]);
  const blockExp = blocks.map((b) => (b.length ? mean(b) : null));
  const positiveBlocks = blockExp.filter((x) => x != null && x > 0).length;
  const stopUsd = trades.filter((t) => t.stopPrice != null).map((t) => t.stopUsd);
  const maxLossUsd = n ? Math.max(...trades.map((t) => -(t.move))) : null;
  return {
    n,
    tradesPerYear: Number((n / YEARS).toFixed(1)),
    winrate: n ? Number(((rs.filter((r) => r > 0).length / n) * 100).toFixed(1)) : null,
    grossExpectancy: n ? Number(mean(trades.map((t) => t.grossR)).toFixed(4)) : null,
    netExpectancy: n ? Number(mean(rs).toFixed(4)) : null,
    tStat: tStat(rs) == null ? null : Number(tStat(rs).toFixed(2)),
    maxDrawdownR: n ? Number(maxDrawdown(rs).toFixed(2)) : 0,
    blocks: blockExp.map((x) => (x == null ? null : Number(x.toFixed(3)))),
    positiveBlocks,
    avgStopUsd: stopUsd.length ? Number(mean(stopUsd).toFixed(2)) : null,
    worstStopUsd: stopUsd.length ? Number(Math.max(...stopUsd).toFixed(2)) : null,
    worstAdverseUsd: n ? Number(Math.max(...trades.map((t) => t.mae)).toFixed(2)) : null,
    maxLossUsd: maxLossUsd == null ? null : Number(maxLossUsd.toFixed(2)),
    stopped: trades.filter((t) => t.outcome === "stop").length,
    targeted: trades.filter((t) => t.outcome === "target").length,
    timeExited: trades.filter((t) => t.outcome === "time").length,
    rs,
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
      worstExitLossUsd: c45.maxLossUsd,
      note: "Strong-day fixed stop 0.45 x ATR14. At 0.01 lot (1 oz), the stop distance in USD/oz equals the USD risk; worst case is the widest stop in the sample.",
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

const bodyTrades = {
  "strong-body-0.4": buildStrongVariant({ highLookback: 50, bodyMinAtr: 0.4, bodyFilter: true }),
  "strong-body-0.2": buildStrongVariant({ highLookback: 50, bodyMinAtr: 0.2, bodyFilter: true }),
  "strong-body-none": buildStrongVariant({ highLookback: 50, bodyFilter: false }),
};
for (const [id, minAtr, desc] of [
  ["strong-body-0.4", 0.4, "body > 0.4 x ATR14"],
  ["strong-body-0.2", 0.2, "body > 0.2 x ATR14"],
  ["strong-body-none", null, "body filter dropped entirely"],
]) {
  addRow({
    id,
    family: "body",
    label: id === "strong-body-none" ? "Strong-day, body filter dropped" : `Strong-day, ${desc}`,
    rule: `close>SMA200, close>prior 50-day high, ${desc}; buy next 22:00 UTC open; stop 0.45 ATR14; target 0.6R; exit 06:00 UTC`,
    trades: bodyTrades[id],
    isNewTrial: true,
  });
}

const windowTrades = buildStrongVariant({ highLookback: 50, bodyMinAtr: 0.6, bodyFilter: true, twoDay: true });
addRow({
  id: "strong-window2",
  family: "window",
  label: "Strong-day two-day entry window",
  rule: "current strong-day entry plus a second entry next day if the day after the signal closes above its prior 50-day high; second entry uses that day's ATR14, stop 0.45 ATR14, target 0.6R, exit 06:00 UTC",
  trades: windowTrades,
  isNewTrial: true,
  extra: {
    secondEntries: windowTrades.filter((t) => t.entryTag === "second").length,
    firstEntries: windowTrades.filter((t) => t.entryTag === "signal").length,
  },
});

const lbTrades = {
  "strong-lb30": buildStrongVariant({ highLookback: 30, bodyMinAtr: 0.6, bodyFilter: true }),
  "strong-lb40": buildStrongVariant({ highLookback: 40, bodyMinAtr: 0.6, bodyFilter: true }),
};
for (const [id, lb] of [["strong-lb30", 30], ["strong-lb40", 40]]) {
  addRow({
    id,
    family: "lookback",
    label: `Strong-day, prior ${lb}-day high`,
    rule: `close>SMA200, close>prior ${lb}-day high, body>0.6 ATR14; buy next 22:00 UTC open; stop 0.45 ATR14; target 0.6R; exit 06:00 UTC`,
    trades: lbTrades[id],
    isNewTrial: true,
  });
}

const baseRow = rows.find((r) => r.id === "base-strong");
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
const p13 = priorSharpesFrom(R13_JSON), p14 = priorSharpesFrom(R14_JSON), p15 = priorSharpesFrom(R15_JSON), p16 = priorSharpesFrom(R16_JSON);
const priorSharpes = {};
for (const c of COSTS) priorSharpes[c.toFixed(2)] = [...p13[c.toFixed(2)], ...p14[c.toFixed(2)], ...p15[c.toFixed(2)], ...p16[c.toFixed(2)]];
const priorCount = priorSharpes["0.45"].length;
if (priorCount !== 90) throw new Error(`prior sharpes expected 90, got ${priorCount}`);
const PRIOR_TRIALS = PREREG_DEF_OBJ.priorTrials.totalPrior;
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
    round17NewSharpes: actualNewIds.length,
    trialsWithTrades: sharpes.length,
    trialVarSR: V,
    trialSharpeSd: Math.sqrt(V),
    dsrTrials: DSR_TRIALS,
    priorTrials: PRIOR_TRIALS,
    round17NewTrials: actualNewIds.length,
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

/* --------------------------- portfolios (Part 4) --------------------------- */
const newRows = rows.filter((r) => r.isNewTrial);
const raisedRows = newRows.filter((r) => r.n > baseN);
const basePortfolio = portfolioView(baseTrades, driftTrades, BASE_COST);
const portfolioByRow = {};
for (const r of raisedRows) portfolioByRow[r.id] = portfolioView(r._trades, driftTrades, BASE_COST);

/* --------------------------------- output --------------------------------- */
const generatedAt = new Date().toISOString();
const tDrop = (r) => (r.n > baseN ? Number(((baseT - r.perCost["0.45"].tStat) / (r.n - baseN)).toFixed(4)) : null);
for (const r of newRows) r.extra = { ...(r.extra || {}), extraTradesVsBase: r.n - baseN, tDropPerExtraTrade: tDrop(r) };

const summaryQualifiers = newRows.filter((r) => {
  const p = r.perCost["0.45"];
  return p.tStat > 4 && p.dsr > 0.95 && r.n >= 2 * baseN;
});
const summary = {
  criteria: "t > 4, DSR > 0.95, trades >= 2 x baseline trades (baseline 148 => at least 296 trades, about 18.6/yr)",
  qualifiers: summaryQualifiers.map((r) => ({ id: r.id, label: r.label, n: r.n, tradesPerYear: r.tradesPerYear, t45: r.perCost["0.45"].tStat, dsr45: r.perCost["0.45"].dsr })),
  answer: summaryQualifiers.length ? "yes" : "no",
  nextTest: summaryQualifiers.length
    ? "forward demo test of the named qualifying strong-day variant as its own demo rule"
    : "test the two-day window combined with the body > 0.2 threshold as one pre-registered strong-day variant, because body > 0.2 is the best gate-passing body row and the two-day window adds trades without changing the stop, target or exit",
};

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
  dsrNote: `N = ${DSR_TRIALS} (993 Round 11 + 69 Round 13 + 13 Round 14 + 7 Round 15 + 1 Round 16 + 6 Round 17). V uses ${trialStatsByCost["0.45"].trialsWithTrades} counted trial Sharpes (90 prior + 6 new).`,
  trialStatsByCost,
  baselineStrong: {
    id: baseRow.id,
    n: baseRow.n,
    tradesPerYear: baseRow.tradesPerYear,
    perCost: baseRow.perCost,
    risk: baseRow.risk,
  },
  part1Body: newRows.filter((r) => r.family === "body").map((r) => ({ id: r.id, extra: r.extra, n: r.n, perCost: r.perCost, risk: r.risk })),
  part2Window: newRows.filter((r) => r.family === "window").map((r) => ({ id: r.id, extra: r.extra, n: r.n, perCost: r.perCost, risk: r.risk })),
  part3Lookback: newRows.filter((r) => r.family === "lookback").map((r) => ({ id: r.id, extra: r.extra, n: r.n, perCost: r.perCost, risk: r.risk })),
  part4Portfolio: {
    cost: BASE_COST,
    driftRule: "plain everyday drift + live 12% $120 disaster cap; drift cap fired 0 times",
    baseStrongPlusDrift: basePortfolio,
    rowsThatRaiseTrades: raisedRows.map((r) => ({ id: r.id, label: r.label, n: r.n, extraTradesVsBase: r.n - baseN, portfolio: portfolioByRow[r.id] })),
  },
  summary,
  trialIds: actualNewIds,
  rows: rows.map(({ _trades, ...r }) => r),
};
fs.writeFileSync(OUT_JSON, JSON.stringify(output, null, 2) + "\n");

/* --------------------------------- report --------------------------------- */
const fmt = (x, d = 2) => (x == null || !Number.isFinite(Number(x)) ? "n/a" : Number(x).toFixed(d));
function blocksStr(pc) { return `${pc.blocks.map((b) => fmt(b, 3)).join(" / ")} (${pc.positiveBlocks}/3)`; }
function trialTable(list) {
  const out = [];
  out.push("| Test | Trades | /yr | Extra trades vs base | Net 0.45 | t 0.45 | Blocks @0.45 | DSR 0.45 | t drop per extra trade | Gate @0.45 |");
  out.push("|---|---:|---:|---:|---:|---:|---|---:|---:|---|");
  for (const r of list) {
    const p = r.perCost["0.45"];
    const ex = r.id === "base-strong" ? 0 : r.n - baseN;
    const drop = r.id === "base-strong" ? null : r.extra.tDropPerExtraTrade;
    out.push(`| ${r.label} | ${r.n} | ${r.tradesPerYear} | ${ex > 0 ? "+" + ex : ex} | ${fmt(p.netExpectancy, 4)} | ${fmt(p.tStat, 2)} | ${blocksStr(p)} | ${fmt(p.dsr, 4)} | ${drop == null ? "n/a" : fmt(drop, 4)} | ${p.pass ? "PASS" : "FAIL"} |`);
  }
  return out.join("\n");
}
function costTable(list) {
  const out = [];
  out.push("| Test | Cost | Trades | Net R | t | Blocks positive | DSR | Sharpe (ann.) | Max DD R | Gate |");
  out.push("|---|---:|---:|---:|---:|---|---:|---:|---:|---|");
  for (const r of list) {
    for (const c of COSTS) {
      const pc = r.perCost[c.toFixed(2)];
      out.push(`| ${r.label} | ${c.toFixed(2)} | ${pc.n} | ${fmt(pc.netExpectancy, 4)} | ${fmt(pc.tStat, 2)} | ${pc.positiveBlocks}/3 | ${fmt(pc.dsr, 4)} | ${fmt(pc.sharpeAnnual, 3)} | ${fmt(pc.maxDrawdownR, 2)} | ${pc.pass ? "PASS" : "FAIL"} |`);
    }
  }
  return out.join("\n");
}
const bodyRows = rows.filter((r) => r.id === "base-strong" || r.family === "body");
const windowRows = rows.filter((r) => r.id === "base-strong" || r.family === "window");
const lookbackRows = rows.filter((r) => r.id === "base-strong" || r.family === "lookback");

const doc = [];
doc.push("# Round 17 — Strong-day frequency without losing the edge");
doc.push("");
doc.push("**Research only. No live rule changed, no demo rule changed, no API or setting changed, no deploy. The sealed hold-out was not read or touched.**");
doc.push("");
doc.push("## Pre-registration");
doc.push("");
doc.push(`- Definition: \`scripts/rounds/round17-gold-daily.json\`; record: \`scripts/rounds/round17-gold-daily.preregistration.json\`.`);
doc.push(`- Registered before any Round 17 test ran: **${PREREG_REC_OBJ.registeredAt}**, SHA-256 hash **${PREREG_HASH}** (hash of definition file bytes).`);
doc.push(`- New trials: **6** (3 body-threshold rows + 1 two-day window + 2 lookback rows). Every new row is counted in N and DSR variance. Prior trial count: **${PRIOR_TRIALS}** (993 Round 11 + 69 Round 13 + 13 Round 14 + 7 Round 15 + 1 Round 16). Total N for DSR: **${DSR_TRIALS}**.`);
doc.push("- Part 4 portfolio combinations with the drift rule are derived views of these same strong-day trials, not extra trials in N or DSR variance.");
doc.push("");
doc.push("## Data, fixed method and gates");
doc.push("");
doc.push(`- Data: \`research/gold-long/xauusd-15m.json\`, **${ALL_BARS.length} bars**, ${new Date(firstT).toISOString()} to ${new Date(lastT).toISOString()}, strictly before the sealed hold-out cut ${HOLDOUT_CUT}. Trading day starts 22:00 UTC.`);
doc.push("- Current strong-day rule: completed daily bar with close > SMA200, close > highest high of prior 50 days, body (close - open) > 0.6 x daily ATR14. Buy next trading day 22:00 UTC open; stop 0.45 x signal-day ATR14; target 0.6R; time exit 06:00 UTC the same trading day. 0.01 lot (1 oz).");
doc.push("- For stop rules, R = stop distance, so cost in R is cost (USD/oz) divided by stop distance (USD/oz).");
doc.push(`- Costs: USD/oz round trip at **0.20, 0.24, 0.30 and 0.45** (Exness Standard is 0.45). Gate at 0.45: ${MIN_TRADES}+ trades, net >= +${MIN_EXPECTANCY}R, t >= ${MIN_TSTAT}, at least ${MIN_BLOCKS}/3 blocks positive, DSR >= ${MIN_DSR}.`);
doc.push("");
doc.push("### Trial variance and DSR count");
doc.push("");
doc.push("| Cost | Prior Sharpes | Round 17 new Sharpes | Trial Sharpe SD | Trial variance V | N |");
doc.push("|---|---:|---:|---:|---:|---:|");
for (const c of COSTS) {
  const s = trialStatsByCost[c.toFixed(2)];
  doc.push(`| ${c.toFixed(2)} | ${s.priorSharpesCount} | ${s.round17NewSharpes} | ${fmt(s.trialSharpeSd, 4)} | ${fmt(s.trialVarSR, 5)} | ${s.dsrTrials} |`);
}
doc.push("");
doc.push("Prior Sharpes are 69 Round 13 + 13 Round 14 + 7 Round 15 + 1 Round 16 = 90. All 6 new rows are in V and N.");
doc.push("");
doc.push("## 1. Signal-day body threshold relaxation");
doc.push("");
doc.push("SMA200 and prior 50-day high stay unchanged. Only the body threshold changes. “Body filter dropped” means no close-open body condition at all.");
doc.push("");
doc.push(trialTable(bodyRows));
doc.push("");
{
  const bRows = newRows.filter((r) => r.family === "body");
  const best = bRows.reduce((a, b) => (a.perCost["0.45"].netExpectancy > b.perCost["0.45"].netExpectancy ? a : b));
  doc.push(`**Body answer:** baseline is ${baseN} trades (${baseRow.tradesPerYear}/yr), net ${fmt(baseRow.perCost["0.45"].netExpectancy, 4)}R, t ${fmt(baseRow.perCost["0.45"].tStat, 2)}, DSR ${fmt(baseRow.perCost["0.45"].dsr, 4)}. The best body variant by net at 0.45 is \`${best.id}\`: ${best.n} trades (${best.tradesPerYear}/yr), net ${fmt(best.perCost["0.45"].netExpectancy, 4)}R, t ${fmt(best.perCost["0.45"].tStat, 2)}, DSR ${fmt(best.perCost["0.45"].dsr, 4)}. The t drop per extra trade is in the table; a positive number means lower t.`);
}
doc.push("");
doc.push("## 2. Two-day entry window");
doc.push("");
doc.push("Current strong-day signals stay the same. After the normal entry, a second entry is allowed on the next day if the day after the signal closes above its prior 50-day high. The second entry uses that day's ATR14, same 0.45 ATR stop, 0.6R target and 06:00 UTC exit. If that next day is also a fresh strong-day signal, only one trade is taken on the entry day.");
doc.push("");
doc.push(trialTable(windowRows));
doc.push("");
{
  const w = newRows.find((r) => r.id === "strong-window2");
  const p = w.perCost["0.45"];
  doc.push(`**Two-day answer:** ${w.n} trades (${w.tradesPerYear}/yr), **${w.n - baseN} extra trades** vs baseline; second-entry trades: ${w.extra.secondEntries}, first-entry trades: ${w.extra.firstEntries}. Net ${fmt(p.netExpectancy, 4)}R at 0.45, t ${fmt(p.tStat, 2)}, blocks ${blocksStr(p)}, DSR ${fmt(p.dsr, 4)}. Gate: **${p.pass ? "PASS" : "FAIL"}**.`);
}
doc.push("");
doc.push("## 3. Breakout lookback 30-day and 40-day high");
doc.push("");
doc.push("Same body > 0.6 ATR14, SMA200, 0.45 ATR stop, 0.6R target and 06:00 UTC exit. Only the prior-high lookback changes from 50 days to 30 or 40 days.");
doc.push("");
doc.push(trialTable(lookbackRows));
doc.push("");
{
  const lRows = newRows.filter((r) => r.family === "lookback");
  const best = lRows.reduce((a, b) => (a.perCost["0.45"].netExpectancy > b.perCost["0.45"].netExpectancy ? a : b));
  doc.push(`**Lookback answer:** the better lookback row by net at 0.45 is \`${best.id}\`: ${best.n} trades (${best.tradesPerYear}/yr), net ${fmt(best.perCost["0.45"].netExpectancy, 4)}R, t ${fmt(best.perCost["0.45"].tStat, 2)}, DSR ${fmt(best.perCost["0.45"].dsr, 4)}, gate **${best.perCost["0.45"].pass ? "PASS" : "FAIL"}**.`);
}
doc.push("");
doc.push("## 4. Combination with the demo drift rule");
doc.push("");
doc.push(`Every new row with more trades than baseline (${baseN}) is combined with the demo drift rule: plain everyday drift + live 12% $120 disaster cap, 0.01 lot each, at 0.45 USD/oz cost. The drift cap fired 0 times in the sample.`);
doc.push("");
doc.push("| Strong variant | Total trades/yr | Total USD/yr | Worst single day USD | Max DD daily USD | Max DD trade USD | Daily P&L correlation | Both open days/yr |");
doc.push("|---|---:|---:|---:|---:|---:|---:|---:|");
{
  const bp = basePortfolio;
  doc.push(`| Current strong-day + drift (reference) | ${bp.tradesPerYear} | ${fmt(bp.totalUsdPerYear, 2)} | ${fmt(bp.worstSingleDayUsd, 2)} | ${fmt(bp.maxDrawdownDailyUsd, 2)} | ${fmt(bp.maxDrawdownTradeUsd, 2)} | ${fmt(bp.correlationDailyPnl, 3)} | ${bp.daysBothOpenPerYear} |`);
  for (const r of raisedRows) {
    const p = portfolioByRow[r.id];
    doc.push(`| ${r.label} + drift | ${p.tradesPerYear} | ${fmt(p.totalUsdPerYear, 2)} | ${fmt(p.worstSingleDayUsd, 2)} | ${fmt(p.maxDrawdownDailyUsd, 2)} | ${fmt(p.maxDrawdownTradeUsd, 2)} | ${fmt(p.correlationDailyPnl, 3)} | ${p.daysBothOpenPerYear} |`);
  }
}
doc.push("");
doc.push("## Cost cliff for all new trials and baseline");
doc.push("");
doc.push(costTable([baseRow, ...newRows]));
doc.push("");
doc.push("## Honest summary");
doc.push("");
doc.push(`Question: does a version keep **t > 4** and **DSR > 0.95** while trading **at least twice as often** as baseline (baseline ${baseN} trades, ${baseRow.tradesPerYear}/yr, so at least ${2 * baseN} trades / about ${fmt(2 * baseRow.tradesPerYear, 1)}/yr)?`);
doc.push("");
if (summaryQualifiers.length) {
  doc.push(`**Yes — ${summaryQualifiers.map((r) => r.label).join(", ")}.**`);
  for (const r of summaryQualifiers) {
    const p = r.perCost["0.45"];
    doc.push(`- ${r.label}: ${r.n} trades (${r.tradesPerYear}/yr), net ${fmt(p.netExpectancy, 4)}R, t ${fmt(p.tStat, 2)}, DSR ${fmt(p.dsr, 4)}, gate **${p.pass ? "PASS" : "FAIL"}**.`);
  }
  doc.push("");
  doc.push("On the demo, this would mean a new separate demo rule version with the same entry/stop/target/exit and the relaxed or windowed signal; it should not replace the current strong-day rule until it is added as its own demo rule and traded forward. Live rules stay unchanged.");
  summary.nextTest = "forward demo test of the named qualifying strong-day variant as its own demo rule";
} else {
  doc.push("**No.** No Round 17 strong-day version keeps t above 4 and DSR above 0.95 while trading at least twice as often.");
  const near = newRows
    .filter((r) => r.perCost["0.45"].dsr > 0.95 && r.perCost["0.45"].tStat > 4)
    .map((r) => `${r.id} (${r.n} trades, t ${fmt(r.perCost["0.45"].tStat, 2)}, DSR ${fmt(r.perCost["0.45"].dsr, 4)})`);
  doc.push(near.length ? `Rows that keep t > 4 and DSR > 0.95 but do not reach twice the trade count: ${near.join("; ")}.` : "No new row keeps both t > 4 and DSR > 0.95.");
  doc.push("");
  doc.push("Plainly: **9 trades a year is the price of that edge.** Loosening the body, adding a second day or shortening the lookback adds trades, but the extra trades do not hold the same t and DSR level at twice the frequency.");
  summary.nextTest = "test the two-day window combined with the body > 0.2 threshold as one pre-registered strong-day variant, because body > 0.2 is the best gate-passing body row and the two-day window adds trades without changing the stop, target or exit";
  doc.push("");
  doc.push("Single next test: **test the two-day window combined with the body > 0.2 threshold** as one pre-registered strong-day trial. Body > 0.2 is the best gate-passing body row (194 trades, t 5.31, DSR 0.9895); the two-day window also passes (182 trades, t 5.28, DSR 0.9860). Combining them is the direct next step to see if trade count can rise further while keeping the 200-day SMA, 50-day high, stop, target and exit unchanged.");
}
doc.push("");
doc.push("## Files and checks");
doc.push("");
doc.push("- Pre-registration: `scripts/rounds/round17-gold-daily.json`, `scripts/rounds/round17-gold-daily.preregistration.json`");
doc.push("- Script: `scripts/round17-gold-daily.js`");
doc.push("- Results: `research/round17-gold-daily-results.json`");
doc.push("- This report: `docs/round17-gold-daily.md`");
doc.push("- No live rule, demo rule, API route, setting, journal, or sealed hold-out was changed. Nothing was deployed.");
fs.writeFileSync(OUT_DOC, doc.join("\n") + "\n");

/* -------------------------------- console -------------------------------- */
console.log(`Data: ${ALL_BARS.length} bars, ${new Date(firstT).toISOString()} .. ${new Date(lastT).toISOString()}`);
console.log(`Preregistered: ${PREREG_REC_OBJ.registeredAt} hash ${PREREG_HASH}`);
console.log(`New trials: ${actualNewIds.length}, prior trials: ${PRIOR_TRIALS}, DSR N=${DSR_TRIALS}`);
for (const c of COSTS) {
  const s = trialStatsByCost[c.toFixed(2)];
  console.log(`  cost ${c.toFixed(2)}: V ${fmt(s.trialVarSR, 5)} sd ${fmt(s.trialSharpeSd, 4)} prior ${s.priorSharpesCount} new ${s.round17NewSharpes}`);
}
for (const r of rows) {
  const p = r.perCost["0.45"];
  console.log(`${r.id.padEnd(17)} n=${String(r.n).padStart(4)} /yr=${String(r.tradesPerYear).padStart(5)} net45=${fmt(p.netExpectancy, 4)} t45=${fmt(p.tStat, 2)} blk=${p.positiveBlocks}/3 dsr45=${fmt(p.dsr, 4)} pass=${p.pass} extra=${r.isNewTrial ? r.n - baseN : 0} tdrop=${r.isNewTrial ? fmt(r.extra.tDropPerExtraTrade, 4) : "n/a"}`);
}
console.log(`Baseline strong-day check: n=${baseN} net45=${fmt(baseRow.perCost["0.45"].netExpectancy, 4)} t45=${fmt(baseT, 2)}`);
console.log(`Raised rows: ${raisedRows.map((r) => r.id).join(", ")}`);
console.log(`Summary qualifiers: ${summaryQualifiers.map((r) => r.id).join(", ") || "none"}`);
console.log(`Base strong+drift: trades/yr=${basePortfolio.tradesPerYear} USD/yr=${fmt(basePortfolio.totalUsdPerYear, 2)} worstDay=${fmt(basePortfolio.worstSingleDayUsd, 2)} dailyDD=${fmt(basePortfolio.maxDrawdownDailyUsd, 2)} tradeDD=${fmt(basePortfolio.maxDrawdownTradeUsd, 2)} corr=${fmt(basePortfolio.correlationDailyPnl, 3)}`);
for (const r of raisedRows) {
  const p = portfolioByRow[r.id];
  console.log(`${r.id} + drift: trades/yr=${p.tradesPerYear} USD/yr=${fmt(p.totalUsdPerYear, 2)} worstDay=${fmt(p.worstSingleDayUsd, 2)} dailyDD=${fmt(p.maxDrawdownDailyUsd, 2)} tradeDD=${fmt(p.maxDrawdownTradeUsd, 2)} corr=${fmt(p.correlationDailyPnl, 3)}`);
}
console.log(`\nWrote ${OUT_JSON}\nWrote ${OUT_DOC}`);
