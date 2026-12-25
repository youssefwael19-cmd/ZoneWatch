#!/usr/bin/env node
/**
 * Round 33 self-adjust test: does a bot that updates its settings after each
 * closed trade beat the same rule held fixed?
 *
 * Test only. No live rule or setting moves, no live state is written. Bars come
 * only from old research files whose last bar is before 2026-12-10T00:00:00Z.
 *
 *   node scripts/selfadjust-lab.js --register scripts/rounds/round33-selfadjust.json \
 *     --out scripts/rounds/round33-selfadjust-results.json [--register-only true]
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zw-selfadjust-"));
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
const WARMUP_DAILY = 210;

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

function streakOf(values) {
  if (!values.length) return 0;
  const lastSign = values[values.length - 1] > 0 ? 1 : values[values.length - 1] < 0 ? -1 : 0;
  if (!lastSign) return 0;
  let count = 0;
  for (let i = values.length - 1; i >= 0; i--) {
    const sign = values[i] > 0 ? 1 : values[i] < 0 ? -1 : 0;
    if (sign !== lastSign) break;
    count += 1;
  }
  return count * lastSign;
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
      trades: 100,
      expectancy: 0.08,
      tStat: 2,
      positiveFolds: 2,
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
  return { bars, meta: raw };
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

function smaSeries(values, period) {
  const out = new Array(values.length).fill(null);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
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

/* ---------------------- self-adjust policy ---------------------- */

class Policy {
  constructor(def, { enabled = true } = {}) {
    this.enabled = enabled;
    this.rules = def.selfAdjust;
    this.keyRecords = new Map();
    this.marketRecords = new Map();
    this.state = new Map();
    this.events = [];
    for (const [symbol, cfg] of Object.entries(def.markets)) {
      this.state.set(symbol, {
        riskPct: 0.5,
        adjusted: false,
        paused: new Set(),
        params: { ...cfg.base },
        tradesClosed: 0,
      });
    }
  }

  params(symbol) {
    return this.state.get(symbol).params;
  }

  riskPct(symbol) {
    return this.state.get(symbol).riskPct;
  }

  isActive(symbol, side, setup) {
    if (!this.enabled) return true;
    const key = `${symbol}|${side}|${setup}`;
    return !this.state.get(symbol).paused.has(key);
  }

  keyStats(symbol, side, setup) {
    const key = `${symbol}|${side}|${setup}`;
    const rec = this.keyRecords.get(key) || { r: [] };
    return { key, ...summarise(rec.r), streak: streakOf(rec.r) };
  }

  marketStats(symbol) {
    const rec = this.marketRecords.get(symbol) || { r: [] };
    return { ...summarise(rec.r), streak: streakOf(rec.r) };
  }

  onClose(symbol, side, setup, r, shadow, at) {
    if (!this.enabled) return;
    const st = this.state.get(symbol);
    const key = `${symbol}|${side}|${setup}`;
    if (!this.keyRecords.has(key)) this.keyRecords.set(key, { r: [] });
    this.keyRecords.get(key).r.push(r);

    if (shadow) {
      // A paused key is tracked on paper so its record can turn positive.
      const ks = this.keyStats(symbol, side, setup);
      if (
        st.paused.has(key) &&
        ks.n >= this.rules.pauseMinTrades &&
        ks.expectancy > 0 &&
        ks.tStat != null &&
        ks.tStat >= this.rules.resumeMinTStat
      ) {
        st.paused.delete(key);
        this.events.push({
          at,
          market: symbol,
          type: "resume",
          key,
          detail: `n=${ks.n} net=${ks.expectancy}R t=${ks.tStat}`,
        });
      }
      return;
    }

    // Realized trade: update the market record and run all three checks.
    if (!this.marketRecords.has(symbol)) this.marketRecords.set(symbol, { r: [] });
    this.marketRecords.get(symbol).r.push(r);
    st.tradesClosed += 1;

    const ks = this.keyStats(symbol, side, setup);
    if (
      !st.paused.has(key) &&
      ks.n >= this.rules.pauseMinTrades &&
      ks.tStat != null &&
      ks.tStat <= this.rules.pauseMaxTStat
    ) {
      st.paused.add(key);
      this.events.push({
        at,
        market: symbol,
        type: "pause",
        key,
        detail: `n=${ks.n} net=${ks.expectancy}R t=${ks.tStat} streak=${ks.streak}`,
      });
    }

    const ms = this.marketStats(symbol);
    let risk = 0.5;
    if (ms.n >= this.rules.hotMinTrades && ms.tStat != null && ms.tStat >= this.rules.hotMinTStat) {
      risk = 1.0;
    } else {
      const last = this.marketRecords.get(symbol).r;
      if (last.length >= this.rules.lastTrades && mean(last.slice(-this.rules.lastTrades)) < 0) {
        risk = 0.25;
      }
    }
    if (risk !== st.riskPct) {
      this.events.push({
        at,
        market: symbol,
        type: "risk",
        from: st.riskPct,
        to: risk,
        detail: `market n=${ms.n} net=${ms.expectancy}R t=${ms.tStat}`,
      });
      st.riskPct = risk;
    }

    if (
      !st.adjusted &&
      ms.n >= this.rules.adjustMinTrades &&
      ms.tStat != null &&
      ms.tStat >= this.rules.adjustMinTStat
    ) {
      const step = this.rules.steps[symbol];
      if (step) {
        const before = { ...st.params };
        for (const [k, v] of Object.entries(step)) st.params[k] = v;
        st.adjusted = true;
        this.events.push({
          at,
          market: symbol,
          type: "adjust",
          from: before,
          to: { ...st.params },
          detail: `market n=${ms.n} net=${ms.expectancy}R t=${ms.tStat}`,
        });
      }
    }
  }
}

/* ----------------------------- runners ----------------------------- */

function tradeRecord({ symbol, side, entryIndex, exitIndex, exitAt, r, riskPct, shadow }) {
  return {
    symbol,
    side,
    entryIndex,
    exitIndex,
    at: exitAt,
    r: Number(r),
    riskPct,
    shadow,
  };
}

function runDailyMaTrend({ symbol, setup, sides, bars, costModel, policy }) {
  const closes = bars.map((b) => b.c);
  const sma = smaSeries(closes, 200);
  const atr = atrSeries(bars, 14);
  const n = bars.length;
  const realized = [];
  let nextAllowed = WARMUP_DAILY;
  for (let i = Math.max(WARMUP_DAILY, 200); i < n - 20 - 2; i++) {
    if (i < nextAllowed) continue;
    const a = atr[i];
    if (!(a > 0) || !Number.isFinite(sma[i])) continue;
    const cl = closes[i];
    const slopeOk = Number.isFinite(sma[i - 20]) && (cl > sma[i] ? sma[i] > sma[i - 20] : sma[i] < sma[i - 20]);
    if (!slopeOk) continue;
    const side = cl > sma[i] ? "BUY" : cl < sma[i] ? "SELL" : null;
    if (!side) continue;
    const entryIdx = i + 1;
    const entry = Number(bars[entryIdx].o);
    if (!(entry > 0)) continue;
    const p = policy.params(symbol);
    const risk = Math.max(p.stopAtr * a, p.minStopSpreads * costModel.spread);
    if (!(risk > 0)) continue;
    const stop = side === "BUY" ? entry - risk : entry + risk;
    const target = side === "BUY" ? entry + risk * p.targetR : entry - risk * p.targetR;
    const authorized = policy.isActive(symbol, side, setup);
    const riskPct = policy.riskPct(symbol);
    const result = strategies.resolve(
      bars,
      i,
      { side, entry, stop, target },
      n,
      costModel,
      { maxHoldBars: 21, closeAtEnd: true }
    );
    const r = result.outcome === "open" ? 0 : result.r;
    const held = Math.max(1, Number(result.bars) || 1);
    const exitIdx = Math.min(n - 1, i + held);
    const exitAt = new Date(bars[exitIdx].t).toISOString();
    if (authorized) {
      realized.push(tradeRecord({ symbol, side, entryIndex: entryIdx, exitIndex: exitIdx, exitAt, r, riskPct, shadow: false }));
    }
    policy.onClose(symbol, side, setup, r, !authorized, exitAt);
    nextAllowed = Math.max(exitIdx + 1, entryIdx + 1);
  }
  return realized;
}

function runDailyBreakoutTrail({ symbol, setup, sides, bars, costModel, policy }) {
  const closes = bars.map((b) => b.c);
  const sma = smaSeries(closes, 200);
  const atr = atrSeries(bars, 14);
  const n = bars.length;
  const realized = [];
  let nextAllowed = WARMUP_DAILY;
  const lookback = 20;
  const maxHoldBars = 100;
  for (let i = Math.max(WARMUP_DAILY, lookback + 1); i < n - maxHoldBars - 2; i++) {
    if (i < nextAllowed) continue;
    const a = atr[i];
    if (!(a > 0) || !Number.isFinite(sma[i])) continue;
    let hi = -Infinity;
    let lo = Infinity;
    for (let k = i - lookback; k <= i - 1; k++) {
      hi = Math.max(hi, Number(bars[k].h));
      lo = Math.min(lo, Number(bars[k].l));
    }
    const cl = closes[i];
    const side = cl > hi && cl > sma[i] ? "BUY" : cl < lo && cl < sma[i] ? "SELL" : null;
    if (!side) continue;
    const entryIdx = i + 1;
    const entry = Number(bars[entryIdx].o);
    if (!(entry > 0)) continue;
    const p = policy.params(symbol);
    const risk = Math.max(p.stopAtr * a, p.minStopSpreads * costModel.spread);
    if (!(risk > 0)) continue;
    const trailDist = p.trailAtr * a;
    const buy = side === "BUY";
    const spread = costModel.spread;
    const half = spread / 2;
    const slip = Math.min(costModel.slippage, risk * 0.25);
    const entryFill = buy ? entry + half + slip : entry - half - slip;
    let stop = buy ? entry - risk : entry + risk;
    let bestClose = entry;
    const lastIdx = Math.min(n - 1, entryIdx + maxHoldBars - 1);
    let exitIdx = lastIdx;
    let exitFill = null;
    let grossExit = null;
    for (let j = entryIdx; j <= lastIdx; j++) {
      const b = bars[j];
      if (buy ? Number(b.l) <= stop : Number(b.h) >= stop) {
        const gapped = buy ? Number(b.o) <= stop : Number(b.o) >= stop;
        const base = gapped ? Number(b.o) : stop;
        exitFill = buy ? base - half - slip : base + half + slip;
        grossExit = base;
        exitIdx = j;
        break;
      }
      const c = Number(b.c);
      bestClose = buy ? Math.max(bestClose, c) : Math.min(bestClose, c);
      stop = buy ? Math.max(stop, bestClose - trailDist) : Math.min(stop, bestClose + trailDist);
      if (j === lastIdx) {
        exitIdx = j;
        exitFill = buy ? c - half - slip : c + half + slip;
        grossExit = c;
      }
    }
    if (exitFill == null) continue;
    const r = Number((buy ? (exitFill - entryFill) / risk : (entryFill - exitFill) / risk).toFixed(3));
    const authorized = policy.isActive(symbol, side, setup);
    const riskPct = policy.riskPct(symbol);
    const exitAt = new Date(bars[exitIdx].t).toISOString();
    if (authorized) {
      realized.push(tradeRecord({ symbol, side, entryIndex: entryIdx, exitIndex: exitIdx, exitAt, r, riskPct, shadow: false }));
    }
    policy.onClose(symbol, side, setup, r, !authorized, exitAt);
    nextAllowed = Math.max(exitIdx + 1, entryIdx + 1);
  }
  return realized;
}

function runZoneBase({ symbol, setup, bars, dailyBars, costModel, policy }) {
  const plan = timeframes.plan("15m");
  plan.maxHoldBars = Math.ceil((168 * 60) / plan.minutes);
  const trading = settings.getTradingConfig();
  const exec = settings.getExecConfig();
  const decimals = 1;
  const htfBars = candlesMod.aggregateBars(bars, plan.htfMinutes * 60 * 1000);
  const htfTrendAt = trendLookup(htfBars, plan.htfMinutes * 60 * 1000);
  const dayBiasAt = biasLookup(dailyBars);
  const warmup = Math.max(plan.zoneWindow + 1, 210);
  const realized = [];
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
    const p = policy.params(symbol);
    const depth = 0;
    const zoneLow = Number(signal.zone.low);
    const zoneHigh = Number(signal.zone.high);
    const zoneSpan = zoneHigh - zoneLow;
    const limitPrice =
      signal.side === "BUY" ? zoneLow + zoneSpan * depth : zoneHigh - zoneSpan * depth;
    const pullback =
      signal.side === "BUY" ? limitPrice < Number(signal.price) : limitPrice > Number(signal.price);
    if (!(limitPrice > 0) || !pullback) {
      i += 1;
      continue;
    }
    const atr = atrAt(bars, i, 14);
    if (!(atr > 0)) {
      i += 1;
      continue;
    }
    const fillStop =
      signal.side === "BUY"
        ? zoneLow - atr * p.wideStopAtr
        : zoneHigh + atr * p.wideStopAtr;
    const fillRisk = Math.abs(limitPrice - fillStop);
    if (!(fillRisk > 0)) {
      i += 1;
      continue;
    }
    const targetR = Number(p.targetR) > 0 ? Number(p.targetR) : 1;
    const fillTarget =
      signal.side === "BUY"
        ? limitPrice + fillRisk * targetR
        : limitPrice - fillRisk * targetR;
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
    const r = expired ? 0 : result.r;
    const held = Math.max(1, Number(result.bars) || 1);
    const exitIdx = Math.min(n - 1, fill + held);
    const exitAt = new Date(bars[exitIdx].t).toISOString();
    const authorized = policy.isActive(symbol, signal.side, setup);
    const riskPct = policy.riskPct(symbol);
    if (authorized) {
      realized.push(
        tradeRecord({
          symbol,
          side: signal.side,
          entryIndex: fill,
          exitIndex: exitIdx,
          exitAt,
          r,
          riskPct,
          shadow: false,
        })
      );
    }
    policy.onClose(symbol, signal.side, setup, r, !authorized, exitAt);
    const after = expired ? fill + held : fill + held + 1;
    i = Math.max(after, i + plan.cooldownBars);
  }
  return realized;
}

/* ------------------------------ metrics ----------------------------- */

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

function maxDrawdownPct(trades) {
  let equity = 1;
  let peak = 1;
  let dd = 0;
  for (const t of trades) {
    equity *= 1 + (t.riskPct / 100) * t.r;
    if (equity > peak) peak = equity;
    dd = Math.max(dd, (peak - equity) / peak);
  }
  return Number((dd * 100).toFixed(2));
}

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

function halvesOf(trades, bars) {
  const mid = (bars[0].t + bars[bars.length - 1].t) / 2;
  const early = trades.filter((t) => Date.parse(t.at) < mid).map((t) => t.r);
  const late = trades.filter((t) => Date.parse(t.at) >= mid).map((t) => t.r);
  return {
    splitAt: new Date(mid).toISOString(),
    early: summarise(early),
    late: summarise(late),
  };
}

function metricsFor({ trades, bars, warmup, events, symbol }) {
  const values = trades.map((t) => t.r);
  const summary = summarise(values);
  const blocks = blocksOf(trades, bars, warmup);
  const halvest = halvesOf(trades, bars);
  const marketEvents = events.filter((e) => e.market === symbol);
  const changeCounts = {
    pause: marketEvents.filter((e) => e.type === "pause").length,
    resume: marketEvents.filter((e) => e.type === "resume").length,
    risk: marketEvents.filter((e) => e.type === "risk").length,
    adjust: marketEvents.filter((e) => e.type === "adjust").length,
  };
  return {
    ...summary,
    blocks: blocks.rows,
    positiveFolds: blocks.positiveFolds,
    halves: halvest,
    maxDrawdownR: maxDrawdownR(trades),
    maxDrawdownPct: maxDrawdownPct(trades),
    changes: { ...changeCounts, total: Object.values(changeCounts).reduce((a, b) => a + b, 0) },
    events: marketEvents,
  };
}

/* ------------------------------- main ------------------------------- */

function runMarket({ symbol, cfg, policy }) {
  const { bars } = loadBars(cfg.dataFile);
  const costModel = costModelFor(symbol, "exness-standard");
  let trades;
  let dailyBars = null;
  if (cfg.kind === "daily-ma-trend") {
    trades = runDailyMaTrend({ symbol, setup: cfg.setup, bars, costModel, policy });
  } else if (cfg.kind === "daily-breakout-trail") {
    trades = runDailyBreakoutTrail({ symbol, setup: cfg.setup, bars, costModel, policy });
  } else if (cfg.kind === "zone") {
    dailyBars = loadBars(cfg.dailyFile).bars;
    trades = runZoneBase({ symbol, setup: cfg.setup, bars, dailyBars, costModel, policy });
  } else {
    throw new Error(`unknown kind ${cfg.kind}`);
  }
  return { bars, trades, costModel };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.register) {
    console.error(
      "usage: node scripts/selfadjust-lab.js --register <def.json> --out <out.json> [--register-only true]"
    );
    process.exitCode = 1;
    return;
  }
  const def = JSON.parse(fs.readFileSync(path.resolve(args.register), "utf-8"));
  const out = path.resolve(args.out || path.join(__dirname, "rounds", "round33-selfadjust-results.json"));
  const record = preRegister(def, out);
  if (args["register-only"] === "true") {
    console.log(JSON.stringify({ registeredAt: record.registeredAt, definitionHash: record.definitionHash }));
    return;
  }
  console.log(`Self-adjust test registered: hash ${record.definitionHash.slice(0, 12)} at ${record.registeredAt}`);

  const result = {
    round: def.round,
    registration: record,
    holdoutCut: new Date(CUT_MS).toISOString(),
    brokerProfile: "exness-standard",
    fixed: {},
    selfAdjust: {},
    pooled: {},
    finishedAt: null,
  };
  const fixedTradesAll = [];
  const selfTradesAll = [];

  for (const [symbol, cfg] of Object.entries(def.markets)) {
    const fixedPolicy = new Policy(def, { enabled: false });
    const fixedRun = runMarket({ symbol, cfg, policy: fixedPolicy });
    const warmup = cfg.kind === "zone" ? Math.max(timeframes.plan("15m").zoneWindow + 1, 210) : WARMUP_DAILY;
    result.fixed[symbol] = {
      setup: cfg.setup,
      dataFile: cfg.dataFile,
      ...metricsFor({
        trades: fixedRun.trades,
        bars: fixedRun.bars,
        warmup,
        events: [],
        symbol,
      }),
    };
    fixedTradesAll.push(...fixedRun.trades);

    const selfPolicy = new Policy(def, { enabled: true });
    const selfRun = runMarket({ symbol, cfg, policy: selfPolicy });
    result.selfAdjust[symbol] = {
      setup: cfg.setup,
      dataFile: cfg.dataFile,
      ...metricsFor({
        trades: selfRun.trades,
        bars: selfRun.bars,
        warmup,
        events: selfPolicy.events,
        symbol,
      }),
    };
    selfTradesAll.push(...selfRun.trades);

    console.log(
      `${symbol} fixed    n=${result.fixed[symbol].n} net=${result.fixed[symbol].expectancy}R t=${result.fixed[symbol].tStat} blocks=${result.fixed[symbol].positiveFolds}/3 ddR=${result.fixed[symbol].maxDrawdownR}`
    );
    console.log(
      `${symbol} selfadj  n=${result.selfAdjust[symbol].n} net=${result.selfAdjust[symbol].expectancy}R t=${result.selfAdjust[symbol].tStat} blocks=${result.selfAdjust[symbol].positiveFolds}/3 ddR=${result.selfAdjust[symbol].maxDrawdownR} changes=${result.selfAdjust[symbol].changes.total}`
    );
  }

  const fixedSummary = summarise(fixedTradesAll.map((t) => t.r));
  const selfSummary = summarise(selfTradesAll.map((t) => t.r));
  result.pooled = {
    fixed: {
      ...fixedSummary,
      maxDrawdownR: maxDrawdownR(fixedTradesAll),
      maxDrawdownPct: maxDrawdownPct(fixedTradesAll),
    },
    selfAdjust: {
      ...selfSummary,
      maxDrawdownR: maxDrawdownR(selfTradesAll),
      maxDrawdownPct: maxDrawdownPct(selfTradesAll),
    },
  };
  result.finishedAt = new Date().toISOString();
  fs.writeFileSync(out, JSON.stringify(result, null, 2));
  console.log(
    `Pooled fixed n=${fixedSummary.n} net=${fixedSummary.expectancy}R t=${fixedSummary.tStat} | self-adjust n=${selfSummary.n} net=${selfSummary.expectancy}R t=${selfSummary.tStat}`
  );
  console.log(`wrote ${out}`);
}

main();
