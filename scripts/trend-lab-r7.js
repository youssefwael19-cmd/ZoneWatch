#!/usr/bin/env node
/**
 * Round 7 edge lab: pre-registered test of the two Round 6 XAUUSD near misses.
 *
 *   d3 XAUUSD: daily EMA(20/50) trend + 20-bar breakout, 2.5xATR stop, 2R target.
 *   p1 XAUUSD: 4h EMA(20/50) trend + pullback to EMA20, 2.5xATR stop, 2R target.
 *
 * Exact same Yahoo Finance data, cleaning and hold-out cut as Round 6. Gate
 * unchanged: 100+ trades, net > +0.08R/trade, t >= 2, 2 of 3 blocks positive,
 * on both Exness Standard and JustMarkets Standard. Fixed 4 cells
 * (2 variants x 1 market x 2 profiles). No live rule moves.
 *
 *   node scripts/trend-lab-r7.js --out /tmp/edge-lab-r7.json
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zw-trend-lab-r7-"));
process.env.STATE_DIR = dir;
process.env.CANDLE_PROVIDER = "yahoo";
require("../server/stateDir").prepare({ dir, root: dir });

const candles = require("../server/candles");
const strategies = require("../server/strategies");
const brokerProfiles = require("../server/brokerprofiles");

const HOLDOUT_START_MS = Date.parse("2026-12-10T00:00:00Z");

const MIN_TEST_TRADES = 100;
const MIN_EXPECTANCY = 0.08;
const MIN_TSTAT = 2;
const MIN_POSITIVE_FOLDS = 2;
const BLOCKS = 3;
const WARMUP = 60;
const MAX_HOLD_BARS = 60;
const PROFILES = ["exness-standard", "justmarkets-standard"];
const DAILY_RANGE = "10y";
const FOUR_HOUR_RANGE = "2y";

// Pre-registered market and variants. Do not change.
const MARKET = { symbol: "XAUUSD", ticker: "GC=F", crypto: false };
const VARIANTS = [
  { id: "d3", timeframe: "1d", entry: "breakout", stopAtr: 2.5, targetR: 2 },
  { id: "p1", timeframe: "4h", entry: "pullback", stopAtr: 2.5, targetR: 2 },
];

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

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function atrSeries(bars, period = 14) {
  const out = new Array(bars.length).fill(null);
  let sum = 0;
  let prev = null;
  for (let i = 1; i < bars.length; i++) {
    const b = bars[i];
    const p = bars[i - 1];
    const tr = Math.max(
      Number(b.h) - Number(b.l),
      Math.abs(Number(b.h) - Number(p.c)),
      Math.abs(Number(b.l) - Number(p.c))
    );
    if (!Number.isFinite(tr)) continue;
    if (i <= period) {
      sum += tr;
      if (i === period) {
        prev = sum / period;
        out[i] = prev;
      }
    } else {
      prev = (prev * (period - 1) + tr) / period;
      out[i] = prev;
    }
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

function tStat(values) {
  const n = values.length;
  if (n < 2) return null;
  const mean = values.reduce((a, b) => a + b, 0) / n;
  const variance = values.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1);
  const sd = Math.sqrt(variance);
  if (!sd) return null;
  return Number((mean / (sd / Math.sqrt(n))).toFixed(2));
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

function gateReasons(oos, t, positiveFolds) {
  const reasons = [];
  if (oos.n < MIN_TEST_TRADES) reasons.push(`${oos.n} trades (needs ${MIN_TEST_TRADES})`);
  if (oos.expectancy == null || oos.expectancy <= MIN_EXPECTANCY) {
    reasons.push(`${oos.expectancy}R per trade net (needs above ${MIN_EXPECTANCY}R)`);
  }
  if (t == null || t < MIN_TSTAT) reasons.push(`t-stat ${t ?? "n/a"} (needs ${MIN_TSTAT})`);
  if (positiveFolds < MIN_POSITIVE_FOLDS) {
    reasons.push(`${positiveFolds}/${BLOCKS} blocks positive (needs ${MIN_POSITIVE_FOLDS})`);
  }
  return reasons;
}

function costModelFor(symbol, profile) {
  const row = brokerProfiles.spreadFor(profile, symbol);
  if (!row || !(Number(row.units) > 0)) return null;
  const spread = Number(row.units);
  return {
    spread,
    slippage: Number((spread * 0.25).toFixed(8)),
    commissionPerLot: 0,
    valuePerUnit: 1,
    profile,
    estimated: row.estimated === true,
  };
}

/** Same Round 6 daily cleaning: hold-out cut, 23:00 -> next day, widen OHLC. */
function cleanDaily(raw) {
  const barsRaw = (Array.isArray(raw) ? raw : [])
    .filter((b) => b && Number.isFinite(Number(b.t)) && Number(b.t) < HOLDOUT_START_MS)
    .sort((a, b) => a.t - b.t);

  const normalized = barsRaw.map((b) => {
    const t = Number(b.t);
    const hour = new Date(t).getUTCHours();
    return { ...b, t: hour === 23 ? t + 60 * 60 * 1000 : t };
  });
  normalized.sort((a, b) => a.t - b.t);

  let duplicates = 0;
  let ohlcFixed = 0;
  const bars = [];
  for (let i = 0; i < normalized.length; i++) {
    const b = normalized[i];
    if (bars.length && bars[bars.length - 1].t === b.t) {
      duplicates += 1;
      continue;
    }
    const o = Number(b.o);
    const h = Number(b.h);
    const l = Number(b.l);
    const c = Number(b.c);
    if (![o, h, l, c].every(Number.isFinite) || !(o > 0 && h > 0 && l > 0 && c > 0)) continue;
    const ch = Math.max(h, o, l, c);
    const cl = Math.min(h, o, l, c);
    if (ch !== h || cl !== l) ohlcFixed += 1;
    bars.push({ t: b.t, o, h: ch, l: cl, c, v: Number(b.v) || 0 });
  }

  let weekend = 0;
  for (const b of bars) {
    const day = new Date(b.t).getUTCDay();
    if (day === 0 || day === 6) weekend += 1;
  }

  const rets = [];
  let maxRet = 0;
  let maxRetAt = null;
  for (let i = 1; i < bars.length; i++) {
    const r = Math.abs(bars[i].c / bars[i - 1].c - 1);
    rets.push(r);
    if (r > maxRet) {
      maxRet = r;
      maxRetAt = bars[i].t;
    }
  }
  const medRet = median(rets) || 0;
  const threshold = Math.max(0.05, medRet * 12);
  const spikeDates = [];
  for (let i = 1; i < bars.length; i++) {
    const r = Math.abs(bars[i].c / bars[i - 1].c - 1);
    if (r > threshold) spikeDates.push(new Date(bars[i].t).toISOString().slice(0, 10));
  }

  return {
    bars,
    quality: {
      bars: bars.length,
      from: bars.length ? new Date(bars[0].t).toISOString().slice(0, 10) : null,
      to: bars.length ? new Date(bars[bars.length - 1].t).toISOString().slice(0, 10) : null,
      duplicates,
      weekend,
      ohlcFixed,
      maxAbsDailyReturnPct: Number((maxRet * 100).toFixed(1)),
      maxAbsDailyReturnDate: maxRetAt ? new Date(maxRetAt).toISOString().slice(0, 10) : null,
      spikeCount: spikeDates.length,
      spikeDates: spikeDates.slice(0, 12),
    },
  };
}

async function loadSeries(market, timeframe) {
  const range = timeframe === "1d" ? DAILY_RANGE : FOUR_HOUR_RANGE;
  const raw = await candles.getYahooCandles(market.ticker, timeframe, range, { record: false });
  if (timeframe === "1d") return cleanDaily(raw);
  const bars = (Array.isArray(raw) ? raw : [])
    .filter((b) => b && Number.isFinite(Number(b.t)) && Number(b.t) < HOLDOUT_START_MS)
    .sort((a, b) => a.t - b.t)
    .map((b) => ({ ...b, t: Number(b.t) }));
  return {
    bars,
    quality: {
      bars: bars.length,
      from: bars.length ? new Date(bars[0].t).toISOString().slice(0, 10) : null,
      to: bars.length ? new Date(bars[bars.length - 1].t).toISOString().slice(0, 10) : null,
    },
  };
}

function setupAt(bars, i, ema20, ema50, variant) {
  const fast = ema20[i];
  const slow = ema50[i];
  if (!Number.isFinite(fast) || !Number.isFinite(slow) || fast === slow) return null;
  const side = fast > slow ? "BUY" : "SELL";
  const bar = bars[i];
  const prev = bars[i - 1];
  const c = Number(bar.c);
  if (!Number.isFinite(c) || !prev || !Number.isFinite(Number(prev.c))) return null;

  if (variant.entry === "pullback") {
    if (side === "BUY") {
      if (!(Number(bar.l) <= fast && c > fast && c > Number(prev.c))) return null;
    } else if (!(Number(bar.h) >= fast && c < fast && c < Number(prev.c))) {
      return null;
    }
    return side;
  }

  if (variant.entry === "breakout") {
    let hi = -Infinity;
    let lo = Infinity;
    for (let j = i - 20; j < i; j++) {
      hi = Math.max(hi, Number(bars[j].h));
      lo = Math.min(lo, Number(bars[j].l));
    }
    if (side === "BUY") return c > hi ? side : null;
    return c < lo ? side : null;
  }
  return null;
}

function simulate(bars, variant, costModel) {
  const closes = bars.map((b) => Number(b.c));
  const ema20 = emaSeries(closes, 20);
  const ema50 = emaSeries(closes, 50);
  const atr = atrSeries(bars, 14);
  const trades = [];
  let i = Math.max(WARMUP, 20);

  while (i < bars.length) {
    const side = setupAt(bars, i, ema20, ema50, variant);
    const a = atr[i];
    const entry = Number(bars[i].c);
    if (!side || !(a > 0) || !Number.isFinite(entry)) {
      i += 1;
      continue;
    }
    const stop = side === "BUY" ? entry - a * variant.stopAtr : entry + a * variant.stopAtr;
    const risk = Math.abs(entry - stop);
    if (!(risk > 0)) {
      i += 1;
      continue;
    }
    const target = side === "BUY" ? entry + risk * variant.targetR : entry - risk * variant.targetR;
    const result = strategies.resolve(
      bars,
      i,
      { side, entry, stop, target },
      bars.length,
      costModel,
      { maxHoldBars: MAX_HOLD_BARS, closeAtEnd: true }
    );
    if (result.outcome === "open") {
      i += 1;
      continue;
    }
    trades.push({
      entryIndex: i,
      at: new Date(bars[i].t).toISOString(),
      side,
      outcome: result.outcome,
      r: result.r,
      grossR: result.grossR,
      bars: result.bars,
    });
    i = i + Math.max(1, Number(result.bars) || 1) + 1;
  }
  return trades;
}

function evaluate(bars, variant, costModel, symbol) {
  const trades = simulate(bars, variant, costModel);
  const span = bars.length - WARMUP;
  const blockSize = Math.max(1, Math.floor(span / BLOCKS));
  const blocks = [];
  for (let k = 0; k < BLOCKS; k++) {
    const from = WARMUP + k * blockSize;
    const to = k === BLOCKS - 1 ? bars.length : from + blockSize;
    const slice = trades.filter((t) => t.entryIndex >= from && t.entryIndex < to);
    blocks.push({
      fold: k + 1,
      ...summarise(slice.map((t) => t.r)),
      gross: summarise(slice.map((t) => t.grossR)),
    });
  }
  const net = trades.map((t) => t.r);
  const gross = trades.map((t) => t.grossR);
  const oos = summarise(net);
  const grossStats = summarise(gross);
  const t = tStat(net);
  const positiveFolds = blocks.filter((b) => (b.expectancy || 0) > 0).length;
  const avgCost = trades.length
    ? Number(
        (
          trades.reduce((a, tr) => a + (Number(tr.grossR) - Number(tr.r)), 0) / trades.length
        ).toFixed(4)
      )
    : null;
  const reasons = gateReasons(oos, t, positiveFolds);
  return {
    symbol,
    variant: variant.id,
    timeframe: variant.timeframe,
    entry: variant.entry,
    stopAtr: variant.stopAtr,
    targetR: variant.targetR,
    profile: costModel.profile,
    spreadUnits: costModel.spread,
    estimatedCostRow: costModel.estimated === true,
    n: oos.n,
    winrate: oos.winrate,
    expectancy: oos.expectancy,
    grossExpectancy: grossStats.expectancy,
    avgCostR: avgCost,
    totalR: oos.totalR,
    tStat: t,
    positiveFolds,
    blocks,
    pass: reasons.length === 0,
    reasons,
    bars: bars.length,
    covered: {
      from: bars.length ? new Date(bars[0].t).toISOString().slice(0, 10) : null,
      to: bars.length ? new Date(bars[bars.length - 1].t).toISOString().slice(0, 10) : null,
    },
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const out = args.out || path.join(os.tmpdir(), "edge-lab-r7.json");
  const data = {};
  const coverage = [];

  console.log("Round 7 trend lab: pre-registered XAUUSD near misses, same Yahoo data, hold-out cut at 2026-12-10.");
  for (const timeframe of ["4h", "1d"]) {
    try {
      const loaded = await loadSeries(MARKET, timeframe);
      data[timeframe] = loaded.bars;
      coverage.push({
        symbol: MARKET.symbol,
        timeframe,
        ticker: MARKET.ticker,
        source: "yahoo",
        range: timeframe === "1d" ? DAILY_RANGE : FOUR_HOUR_RANGE,
        ...loaded.quality,
      });
      const q = loaded.quality;
      console.log(
        `${MARKET.symbol} ${timeframe}: ${q.bars} bars ${q.from} → ${q.to}` +
          (timeframe === "1d"
            ? ` dup=${q.duplicates} weekend=${q.weekend} ohlcFixed=${q.ohlcFixed} maxRet=${q.maxAbsDailyReturnPct}% spikes=${q.spikeCount}`
            : "")
      );
    } catch (err) {
      data[timeframe] = [];
      coverage.push({
        symbol: MARKET.symbol,
        timeframe,
        ticker: MARKET.ticker,
        source: "yahoo",
        error: err.message,
      });
      console.log(`${MARKET.symbol} ${timeframe}: no data — ${err.message}`);
    }
    await sleep(1200);
  }

  const rows = [];
  for (const variant of VARIANTS) {
    for (const profile of PROFILES) {
      const bars = data[variant.timeframe] || [];
      const costModel = costModelFor(MARKET.symbol, profile);
      if (bars.length <= WARMUP + BLOCKS * 2) {
        console.log(`${variant.id} ${profile} ${MARKET.symbol}: not measured — too few bars`);
        continue;
      }
      if (!costModel) {
        console.log(`${variant.id} ${profile} ${MARKET.symbol}: not measured — no cost row`);
        continue;
      }
      const r = evaluate(bars, variant, costModel, MARKET.symbol);
      rows.push(r);
      console.log(
        `${variant.id.padEnd(3)} ${profile.padEnd(20)} ${r.symbol.padEnd(7)} ` +
          `n=${String(r.n).padStart(3)} win=${r.winrate == null ? "n/a" : r.winrate.toFixed(1)}% ` +
          `gross=${r.grossExpectancy == null ? "n/a" : r.grossExpectancy.toFixed(3)}R ` +
          `cost=${r.avgCostR == null ? "n/a" : r.avgCostR.toFixed(3)}R ` +
          `net=${r.expectancy == null ? "n/a" : r.expectancy.toFixed(3)}R ` +
          `t=${r.tStat == null ? "n/a" : r.tStat} ` +
          `blocks=${r.positiveFolds}/3 ${r.pass ? "PASS" : "fail"} ` +
          `(${r.reasons.join("; ")})`
      );
    }
  }

  const passing = rows.filter((r) => r.pass);
  console.log(`\n${rows.length} cells measured, ${passing.length} passed the gate.`);

  fs.writeFileSync(
    path.resolve(out),
    JSON.stringify(
      {
        at: new Date().toISOString(),
        gate: {
          trades: MIN_TEST_TRADES,
          expectancy: MIN_EXPECTANCY,
          tStat: MIN_TSTAT,
          positiveFolds: MIN_POSITIVE_FOLDS,
          blocks: BLOCKS,
        },
        holdoutCut: new Date(HOLDOUT_START_MS).toISOString(),
        source: "Yahoo Finance chart API (free)",
        variants: VARIANTS,
        profiles: PROFILES,
        coverage,
        rows,
      },
      null,
      2
    )
  );
  console.log(`wrote ${path.resolve(out)}`);
}

main().catch((err) => {
  console.error(err.stack || err.message);
  process.exitCode = 1;
});
