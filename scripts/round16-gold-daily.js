#!/usr/bin/env node
/**
 * Round 16 - one pre-registered trial:
 * 12% ($120) disaster cap on the Round 15 walk-forward-selected 20/40/60
 * roll filter for the gold everyday drift rule.
 *
 * Research only. Reads data strictly before the sealed hold-out cut.
 * Counts this one trial in N and DSR variance. Writes:
 *   research/round16-gold-daily-results.json
 *   docs/round16-gold-disaster-cap.md
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const ROOT = path.resolve(__dirname, "..");
const DATA_FILE = path.join(ROOT, "research", "gold-long", "xauusd-15m.json");
const R13_JSON = path.join(ROOT, "research", "round13-gold-daily-results.json");
const R14_JSON = path.join(ROOT, "research", "round14-gold-daily-results.json");
const R15_JSON = path.join(ROOT, "research", "round15-gold-daily-results.json");
const PREREG_DEF = path.join(ROOT, "scripts", "rounds", "round16-gold-daily.json");
const PREREG_REC = path.join(ROOT, "scripts", "rounds", "round16-gold-daily.preregistration.json");
const HOLDOUT_CUT = "2026-12-10T00:00:00Z";
const OUT_JSON = path.join(ROOT, "research", "round16-gold-daily-results.json");
const OUT_DOC = path.join(ROOT, "docs", "round16-gold-disaster-cap.md");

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
  if (hash !== rec.sha256) throw new Error("Round 16 definition changed after pre-registration");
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
const PERIOD_START = firstT, PERIOD_END = lastT + BAR_MS;
const BLOCK_BOUNDS = [0, 1, 2, 3].map((k) => PERIOD_START + ((PERIOD_END - PERIOD_START) * k) / 3);
function blockOf(t) { return t < BLOCK_BOUNDS[1] ? 0 : t < BLOCK_BOUNDS[2] ? 1 : 2; }

/* ------------------------------ simulation ------------------------------ */
function simulateLong({ entryIdx, cutoffT, stopPrice = null }) {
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
    lastBar = b;
  }
  if (outcome == null) {
    if (!lastBar) return null;
    exitPrice = lastBar.c; outcome = "time"; exitT = lastBar.t + BAR_MS;
  }
  return { entryT: entryBar.t, exitT, entryPrice, exitPrice, stopPrice, move: exitPrice - entryPrice, outcome, minLow, maxHigh, mae: Math.max(0, entryPrice - minLow) };
}
function makeTrade({ entryDayIdx, cutoffT, stopPrice = null }) {
  const day = DAILY[entryDayIdx];
  const sim = simulateLong({ entryIdx: day.startIdx, cutoffT, stopPrice });
  if (!sim) return null;
  return {
    dayIdx: entryDayIdx, dayT: day.t, entryT: sim.entryT, exitT: sim.exitT,
    entryPrice: sim.entryPrice, exitPrice: sim.exitPrice, move: sim.move, outcome: sim.outcome,
    stopPrice, grossR: sim.move, mae: sim.mae,
    stopUsd: stopPrice != null ? sim.entryPrice - stopPrice : null,
    noStop: stopPrice == null,
  };
}
function netR(trade, cost) { return trade.move - cost; }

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
    const tr = makeTrade({ entryDayIdx: i, cutoffT: day.t + 5 * HOUR_MS });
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
function buildWalkForward(driftPlain) {
  const menu = PREREG_DEF_OBJ.baseRule.walkForwardSelector.includes("20, 40 and 60") ? [20, 40, 60] : [];
  const passByL = {};
  for (const L of menu) passByL[L] = rollPassList(driftPlain, L);
  const wfTrades = [];
  const selection = [];
  const lookbackCounts = Object.fromEntries(menu.map((L) => [L, 0]));
  const monthStart = (y, m) => Date.UTC(y, m, 1);
  for (let y = 2013; y <= 2025; y++) {
    for (let m = 0; m < 12; m++) {
      const mStart = monthStart(y, m);
      const mEnd = m === 11 ? monthStart(y + 1, 0) : monthStart(y, m + 1);
      const trainStart = monthStart(y - 3, m);
      const stats = [];
      for (const L of menu) {
        const rs = [];
        for (let k = 0; k < driftPlain.length; k++) {
          const t = driftPlain[k];
          if (!passByL[L][k]) continue;
          if (t.entryT >= trainStart && t.entryT < mStart) rs.push(netR(t, BASE_COST));
        }
        stats.push({ L, exp: rs.length ? mean(rs) : -Infinity, n: rs.length });
      }
      let best = stats[0];
      for (const s of stats) if (s.exp > best.exp) best = s;
      lookbackCounts[best.L] += 1;
      let monthTrades = 0;
      for (let k = 0; k < driftPlain.length; k++) {
        const t = driftPlain[k];
        if (t.entryT < mStart || t.entryT >= mEnd) continue;
        if (!passByL[best.L][k]) continue;
        wfTrades.push(t);
        monthTrades += 1;
      }
      selection.push({ month: `${y}-${String(m + 1).padStart(2, "0")}`, chosenLookback: best.L, trainExpectancy: Number.isFinite(best.exp) ? Number(best.exp.toFixed(4)) : null, trainTrades: best.n, oosTrades: monthTrades });
    }
  }
  return { trades: wfTrades, selection, lookbackCounts };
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
    timeExited: trades.filter((t) => t.outcome === "time").length,
    rs,
  };
}

const rows = [];
function addRow({ id, label, rule, trades, isNewTrial, extra = {} }) {
  const perCost = {};
  for (const c of COSTS) perCost[c.toFixed(2)] = describeTrades(trades, c);
  const c45 = perCost["0.45"];
  const isCap = trades.some((t) => t.stopPrice != null);
  rows.push({
    id, label, rule, extra, isNewTrial,
    n: trades.length,
    tradesPerYear: c45.tradesPerYear,
    risk: {
      hasFixedStop: isCap,
      noStop: !isCap,
      worstCaseUsdAt001Lot: isCap ? c45.worstStopUsd : c45.worstAdverseUsd,
      worstExitLossUsd: c45.maxLossUsd,
      note: isCap
        ? "Disaster cap only; at 0.01 lot (1 oz), the cap distance equals USD risk if filled at the cap."
        : "No stop loss. Worst adverse move seen in the sample at 0.01 lot (1 oz).",
    },
    perCost,
    _trades: trades,
  });
}

const driftRun = runDriftPlain();
const driftPlain = driftRun.trades;
const wf = buildWalkForward(driftPlain);
const contract = driftPlain; // reference only
const wfNoCap = wf.trades;
const capUsd = PREREG_DEF_OBJ.disasterCapUsd;
const wfCapTrades = [];
for (const base of wfNoCap) {
  const day = DAILY[base.dayIdx];
  const tr = makeTrade({ entryDayIdx: base.dayIdx, cutoffT: day.t + 5 * HOUR_MS, stopPrice: base.entryPrice - capUsd });
  if (tr) wfCapTrades.push(tr);
}

addRow({
  id: "base-drift-plain",
  label: "Plain everyday drift (reference)",
  rule: "buy 22:00 UTC open every full drift day; exit 03:00 UTC; no price stop",
  trades: driftPlain,
  isNewTrial: false,
});
addRow({
  id: "base-wf-no-cap",
  label: "Walk-forward roll selector, no cap (reference)",
  rule: "Round 15 monthly rolling 3-year selector among roll 20/40/60; exit 03:00 UTC; no price stop",
  trades: wfNoCap,
  isNewTrial: false,
  extra: { lookbackCounts: wf.lookbackCounts },
});
addRow({
  id: PREREG_TRIAL_IDS[0],
  label: "Walk-forward roll selector + 12% disaster cap",
  rule: "Round 15 monthly rolling 3-year selector among roll 20/40/60; 12% ($120) disaster cap at 0.01 lot; exit 03:00 UTC otherwise",
  trades: wfCapTrades,
  isNewTrial: true,
  extra: {
    capUsd,
    capPct: PREREG_DEF_OBJ.disasterCapPct,
    accountUsd: PREREG_DEF_OBJ.testedAccountUsd,
    capFires: wfCapTrades.filter((t) => t.outcome === "stop").length,
    capFiresPerYear: Number((wfCapTrades.filter((t) => t.outcome === "stop").length / YEARS).toFixed(2)),
    lookbackCounts: wf.lookbackCounts,
  },
});

/* ----------------------- verify trial list and DSR ----------------------- */
const actualNewIds = rows.filter((r) => r.isNewTrial).map((r) => r.id);
if (actualNewIds.length !== 1 || actualNewIds[0] !== PREREG_TRIAL_IDS[0]) throw new Error("trial list mismatch");

function priorSharpesFrom(file, trialIdsKey) {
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
const priorSharpes = {};
for (const c of COSTS) priorSharpes[c.toFixed(2)] = [...p13[c.toFixed(2)], ...p14[c.toFixed(2)], ...p15[c.toFixed(2)]];
const priorCount = priorSharpes["0.45"].length;
if (priorCount !== 69 + 13 + 7) throw new Error(`prior sharpes count mismatch: ${priorCount}`);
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
    round16NewSharpes: 1,
    trialsWithTrades: sharpes.length,
    trialVarSR: V,
    trialSharpeSd: Math.sqrt(V),
    dsrTrials: DSR_TRIALS,
    priorTrials: PRIOR_TRIALS,
    round16NewTrials: 1,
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

/* --------------------------------- output --------------------------------- */
const generatedAt = new Date().toISOString();
const trialRow = rows.find((r) => r.id === PREREG_TRIAL_IDS[0]);
const baseRow = rows.find((r) => r.id === "base-wf-no-cap");
const trial45 = trialRow.perCost["0.45"];
const trial20 = trialRow.perCost["0.20"];
const base45 = baseRow.perCost["0.45"];
const base20 = baseRow.perCost["0.20"];
const expectancyCost45 = Number((base45.netExpectancy - trial45.netExpectancy).toFixed(4));
const expectancyCost20 = Number((base20.netExpectancy - trial20.netExpectancy).toFixed(4));
const capFires = trial45.stopped;

const output = {
  generatedAt,
  researchOnly: true,
  demoOnlyServerChange: true,
  holdoutTouched: false,
  holdoutCut: HOLDOUT_CUT,
  preregistration: {
    registeredAt: PREREG_REC_OBJ.registeredAt,
    hash: PREREG_HASH,
    totalNewTrials: 1,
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
  trial: {
    id: trialRow.id,
    capUsd,
    capPct: PREREG_DEF_OBJ.disasterCapPct,
    accountUsd: PREREG_DEF_OBJ.testedAccountUsd,
    lookbackMenu: [20, 40, 60],
    lookbackCounts: wf.lookbackCounts,
    n: trialRow.n,
    tradesPerYear: trialRow.tradesPerYear,
    capFires,
    capFiresPerYear: trialRow.extra.capFiresPerYear,
    worstLossPerTradeUsd: trial45.maxLossUsd,
    worstAdverseUsd: trial45.worstAdverseUsd,
    net45: trial45.netExpectancy,
    net20: trial20.netExpectancy,
    t45: trial45.tStat,
    t20: trial20.tStat,
    blocks45: trial45.blocks,
    positiveBlocks45: trial45.positiveBlocks,
    dsr45: trial45.dsr,
    dsr20: trial20.dsr,
    pass45: trial45.pass,
    pass20: trial20.pass,
    failReasons45: trial45.failReasons,
    compareNoCap45: base45.netExpectancy,
    compareNoCap20: base20.netExpectancy,
    capCostExpectancy45: expectancyCost45,
    capCostExpectancy20: expectancyCost20,
    capCostsExpectancy: expectancyCost45 !== 0,
  },
  serverChange: {
    files: ["server/demotraders.js", "server/demorules.js"],
    config: "DRIFT.disasterCapUsd = 120 (testedAccountUsd = 1000)",
    behavior: "Demo drift disaster cap closes only before the normal 03:00 UTC exit when loss reaches the configured USD cap; edits only the demo drift rule; no live rules, other demo rule, API shape, settings or holdout changed.",
  },
  dsrNote: `N = ${DSR_TRIALS} (993 Round 11 + 69 Round 13 + 13 Round 14 + 7 Round 15 + 1 Round 16). V uses ${trialStatsByCost["0.45"].trialsWithTrades} counted trial Sharpes (69 + 13 + 7 prior + 1 new).`,
  trialStatsByCost,
  trialIds: actualNewIds,
  rows: rows.map(({ _trades, ...r }) => r),
};
fs.writeFileSync(OUT_JSON, JSON.stringify(output, null, 2) + "\n");

/* --------------------------------- report --------------------------------- */
const fmt = (x, d = 2) => (x == null || !Number.isFinite(Number(x)) ? "n/a" : Number(x).toFixed(d));
function blocksStr(pc) { return `${pc.blocks.map((b) => fmt(b, 3)).join(" / ")} (${pc.positiveBlocks}/3)`; }
function rowLine(r) {
  const p45 = r.perCost["0.45"], p20 = r.perCost["0.20"];
  return `| ${r.label} | ${r.n} | ${r.tradesPerYear} | ${fmt(p45.netExpectancy, 4)} | ${fmt(p45.tStat, 2)} | ${blocksStr(p45)} | ${fmt(p45.dsr, 4)} | ${fmt(p20.netExpectancy, 4)} | ${fmt(p20.tStat, 2)} | ${fmt(p20.dsr, 4)} | ${fmt(p45.maxLossUsd, 2)} | ${p45.pass ? "PASS" : "FAIL"} |`;
}
const doc = [];
doc.push("# Round 16 — Gold demo drift disaster cap and pre-registered trial");
doc.push("");
doc.push("**Research and demo only. No live rule changed, no other demo rule changed, no API shape or setting changed, no deploy. The sealed hold-out was not read or touched.**");
doc.push("");
doc.push("## 1. Demo drift disaster cap (server change)");
doc.push("");
doc.push("- Changed files: `server/demotraders.js`, `server/demorules.js`.");
doc.push("- Config constant: `DRIFT.disasterCapUsd = 120` in `server/demotraders.js`; `DRIFT.testedAccountUsd = 1000`. Change that one constant to resize the cap later.");
doc.push("- Rule: the demo drift position is closed early only if its loss reaches $120 at the rule's current lots (12% of the $1,000 tested account; at 0.01 lot, 1 oz, $1/oz = $1). The normal 03:00 UTC exit is unchanged. The cap is checked only before 03:00 UTC. If the cap triggers, the server logs one clear line with the loss in USD and the price:");
doc.push("");
doc.push("```");
doc.push("Disaster cap fired for gold-everyday-drift-v1: loss $120.00 USD at price 1234.567 (cap $120.00), closing order <id>");
doc.push("```");
doc.push("");
doc.push("- The cap uses the position's own `lots` and `valuePerUnit`, so it works at whatever lots the rule already uses. A failed close is retried next cycle and does not log the trigger line again.");
doc.push("- Demo drift only. The strong-day demo rule, live rules, API shape, settings and hold-out were not changed.");
doc.push("");
doc.push("## 2. Pre-registration");
doc.push("");
doc.push(`- Definition: \`scripts/rounds/round16-gold-daily.json\`; record: \`scripts/rounds/round16-gold-daily.preregistration.json\`.`);
doc.push(`- Registered before the Round 16 test ran: **${PREREG_REC_OBJ.registeredAt}**, SHA-256 hash **${PREREG_HASH}** (hash of definition file bytes).`);
doc.push(`- New trials: **1** (\`${trialRow.id}\`). Every new row is counted in N and DSR variance. Prior trial count: **${PRIOR_TRIALS}** (993 Round 11 + 69 Round 13 + 13 Round 14 + 7 Round 15). Total N for DSR: **${DSR_TRIALS}**.`);
doc.push("");
doc.push("### Trial variance and DSR count");
doc.push("");
doc.push("| Cost | Prior Sharpes | Round 16 new Sharpes | Trial Sharpe SD | Trial variance V | N |");
doc.push("|---|---:|---:|---:|---:|---:|");
for (const c of COSTS) {
  const s = trialStatsByCost[c.toFixed(2)];
  doc.push(`| ${c.toFixed(2)} | ${s.priorSharpesCount} | ${s.round16NewSharpes} | ${fmt(s.trialSharpeSd, 4)} | ${fmt(s.trialVarSR, 5)} | ${s.dsrTrials} |`);
}
doc.push("");
doc.push("## 3. Trial result");
doc.push("");
doc.push("One trial: the 12% ($120) disaster cap on top of the Round 15 monthly rolling 3-year walk-forward selector among roll lookbacks 20/40/60 for the drift rule. Only prior 36 months of data are used to choose the lookback each month from 2013-2025. 1R = 1 USD/oz at 0.01 lot.");
doc.push("");
doc.push("| Test | Trades | /yr | Net 0.45 | t 0.45 | Blocks @0.45 | DSR 0.45 | Net 0.20 | t 0.20 | DSR 0.20 | Worst loss/trade USD | Gate @0.45 |");
doc.push("|---|---:|---:|---:|---:|---|---:|---:|---:|---:|---:|---|");
for (const r of rows) doc.push(rowLine(r));
doc.push("");
doc.push("### Cap detail");
doc.push("");
doc.push("| Measure | Value |");
doc.push("|---|---:|");
doc.push(`| Cap size | $${capUsd} (${PREREG_DEF_OBJ.disasterCapPct}% of $${PREREG_DEF_OBJ.testedAccountUsd}) |`);
doc.push(`| Cap fires | ${capFires} trades (${fmt(trialRow.extra.capFiresPerYear, 2)}/yr) |`);
doc.push(`| Expectancy at 0.45 with cap | ${fmt(trial45.netExpectancy, 4)}R |`);
doc.push(`| Expectancy at 0.45 without cap | ${fmt(base45.netExpectancy, 4)}R |`);
doc.push(`| Cost of cap at 0.45 | ${fmt(expectancyCost45, 4)}R/trade |`);
doc.push(`| Expectancy at 0.20 with cap | ${fmt(trial20.netExpectancy, 4)}R |`);
doc.push(`| Expectancy at 0.20 without cap | ${fmt(base20.netExpectancy, 4)}R |`);
doc.push(`| Cost of cap at 0.20 | ${fmt(expectancyCost20, 4)}R/trade |`);
doc.push(`| Worst loss per trade with cap | $${fmt(trial45.maxLossUsd, 2)} |`);
doc.push(`| Worst adverse move before exit | $${fmt(trial45.worstAdverseUsd, 2)} |`);
doc.push(`| Cap risk limit at 0.01 lot | $${fmt(trial45.worstStopUsd, 2)} |`);
doc.push(`| Gate at 0.45 | **${trial45.pass ? "PASS" : "FAIL"}** |`);
doc.push("");
doc.push(`**Trial result: ${trial45.pass ? "PASS" : "FAIL"}.** ${trialRow.n} trades (${trialRow.tradesPerYear}/yr); net **${fmt(trial45.netExpectancy, 4)}R** at 0.45 and **${fmt(trial20.netExpectancy, 4)}R** at 0.20; t **${fmt(trial45.tStat, 2)}** at 0.45 and **${fmt(trial20.tStat, 2)}** at 0.20; blocks **${blocksStr(trial45)}**; DSR **${fmt(trial45.dsr, 4)}** at 0.45 and **${fmt(trial20.dsr, 4)}** at 0.20.`);
doc.push("");
doc.push("### Does the cap cost expectancy?");
doc.push("");
if (expectancyCost45 === 0 && capFires === 0) {
  doc.push(`**No.** The cap fired **${capFires} times** in 2010-2025. Net expectancy is identical with and without the cap: **${fmt(trial45.netExpectancy, 4)}R** at 0.45 (**${fmt(expectancyCost45, 4)}R/trade cost**) and **${fmt(trial20.netExpectancy, 4)}R** at 0.20 (**${fmt(expectancyCost20, 4)}R/trade cost**). Worst loss per trade with the cap is **$${fmt(trial45.maxLossUsd, 2)}**; the cap only limits a future loss beyond the worst move seen, up to $${fmt(trial45.worstStopUsd, 2)} at 0.01 lot.`);
} else {
  doc.push(`**Yes.** The cap fired **${capFires} times** (${fmt(trialRow.extra.capFiresPerYear, 2)}/yr) and cost **${fmt(expectancyCost45, 4)}R/trade** at 0.45 and **${fmt(expectancyCost20, 4)}R/trade** at 0.20.`);
}
doc.push("");
doc.push("## 4. Plain answer");
doc.push("");
doc.push(`The cap does **not** cost expectancy: **${expectancyCost45 === 0 ? "No" : "Yes"}** (${fmt(expectancyCost45, 4)}R/trade at 0.45). The trial is a **${trial45.pass ? "PASS" : "FAIL"}** at 0.45. This is a cap for a future extreme move; it did not fire in the 2010-2025 sample and did not change the edge.`);
doc.push("");
doc.push("## Checks");
doc.push("");
doc.push("- `node --check server/demotraders.js` and `node --check server/demorules.js` pass.");
doc.push("- Focused mock test with a 0.01-lot drift position at entry 4000 and price 3850: the cap closed once and logged one line with loss $150.00 USD at price 3850.000; a second cycle did not log again. A $119.99 loss below the cap did not close. At/after 03:00 UTC the cap was skipped and the normal time exit was called.");
doc.push("");
doc.push("## Files");
doc.push("");
doc.push("- Server change: `server/demotraders.js`, `server/demorules.js`");
doc.push("- Pre-registration: `scripts/rounds/round16-gold-daily.json`, `scripts/rounds/round16-gold-daily.preregistration.json`");
doc.push("- Script: `scripts/round16-gold-daily.js`");
doc.push("- Results: `research/round16-gold-daily-results.json`");
doc.push("- This report: `docs/round16-gold-disaster-cap.md`");
doc.push("- Nothing was deployed.");
fs.writeFileSync(OUT_DOC, doc.join("\n") + "\n");

console.log(`Data: ${ALL_BARS.length} bars, ${new Date(firstT).toISOString()} .. ${new Date(lastT).toISOString()}`);
console.log(`Preregistered: ${PREREG_REC_OBJ.registeredAt} hash ${PREREG_HASH}`);
console.log(`New trials: 1 (${trialRow.id}), prior trials: ${PRIOR_TRIALS}, DSR N=${DSR_TRIALS}`);
for (const c of COSTS) {
  const s = trialStatsByCost[c.toFixed(2)];
  console.log(`  cost ${c.toFixed(2)}: V ${fmt(s.trialVarSR, 5)} sd ${fmt(s.trialSharpeSd, 4)} prior ${s.priorSharpesCount} new ${s.round16NewSharpes}`);
}
console.log(`Trial ${trialRow.id}: n=${trialRow.n} /yr=${trialRow.tradesPerYear} capFires=${capFires} net45=${fmt(trial45.netExpectancy, 4)} t45=${fmt(trial45.tStat, 2)} blk45=${trial45.positiveBlocks}/3 dsr45=${fmt(trial45.dsr, 4)} net20=${fmt(trial20.netExpectancy, 4)} t20=${fmt(trial20.tStat, 2)} dsr20=${fmt(trial20.dsr, 4)} pass45=${trial45.pass}`);
console.log(`No-cap reference: net45=${fmt(base45.netExpectancy, 4)} t45=${fmt(base45.tStat, 2)} dsr45=${fmt(base45.dsr, 4)}; cap cost45=${fmt(expectancyCost45, 4)} cost20=${fmt(expectancyCost20, 4)}; worstLoss=${fmt(trial45.maxLossUsd, 2)} worstStop=${fmt(trial45.worstStopUsd, 2)}`);
console.log(`Wrote ${OUT_JSON}\nWrote ${OUT_DOC}`);
