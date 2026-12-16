#!/usr/bin/env node
/**
 * Round 6 edge lab: deeper daily history for the Round 5 trend-continuation
 * family, and a two-part out-of-sample check of d3 on BTCUSD.
 *
 * Data source: Yahoo Finance free chart API, 10 years of daily bars for all 13
 * markets (the 12 FX/gold/silver markets plus BTCUSD) and 2 years of 4h bars
 * built from Yahoo 1h bars for the four 4h variants. The sealed hold-out is cut
 * at 2026-12-10 00:00 UTC before any bar is used.
 *
 * The 8 variants are the exact Round 5 list, unchanged. Gate unchanged: at
 * least 100 trades, more than +0.08R net per trade, t-stat >= 2, and at least 2
 * of 3 chronological blocks positive. Both broker cost profiles. Nothing is
 * written to lab.json and no live rule moves.
 *
 * Daily data quality is measured before the test: duplicates, weekend bars,
 * OHLC glitches, missing weekdays, longest gap and large daily moves. Yahoo's
 * FX daily bars stamped 23:00 UTC are the next trading day (a timezone/DST
 * stamp), so those are moved to 00:00 UTC before the weekday check. Bars whose
 * close sits a hair outside the high/low are widened to include it. No other
 * bar is removed.
 *
 *   node scripts/trend-lab-r6.js --out /tmp/edge-lab-r6.json
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zw-trend-lab-r6-"));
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

const MARKETS = [
  { symbol: "XAUUSD", ticker: "GC=F", crypto: false },
  { symbol: "XAGUSD", ticker: "SI=F", crypto: false },
  { symbol: "EURUSD", ticker: "EURUSD=X", crypto: false },
  { symbol: "GBPUSD", ticker: "GBPUSD=X", crypto: false },
  { symbol: "USDJPY", ticker: "USDJPY=X", crypto: false },
  { symbol: "AUDUSD", ticker: "AUDUSD=X", crypto: false },
  { symbol: "USDCAD", ticker: "USDCAD=X", crypto: false },
  { symbol: "USDCHF", ticker: "USDCHF=X", crypto: false },
  { symbol: "NZDJPY", ticker: "NZDJPY=X", crypto: false },
  { symbol: "AUDJPY", ticker: "AUDJPY=X", crypto: false },
  { symbol: "EURJPY", ticker: "EURJPY=X", crypto: false },
  { symbol: "GBPJPY", ticker: "GBPJPY=X", crypto: false },
  { symbol: "BTCUSD", ticker: "BTC-USD", crypto: true },
];

// The exact Round 5 pre-registered list. Do not change.
const VARIANTS = [
  { id: "p1", timeframe: "4h", entry: "pullback", stopAtr: 2.5, targetR: 2 },
  { id: "p2", timeframe: "4h", entry: "pullback", stopAtr: 3.0, targetR: 3 },
  { id: "p3", timeframe: "4h", entry: "pullback", stopAtr: 2.5, targetR: 5, trailing: true },
  { id: "b1", timeframe: "4h", entry: "breakout", stopAtr: 2.5, targetR: 2 },
  { id: "d1", timeframe: "1d", entry: "pullback", stopAtr: 2.5, targetR: 2 },
  { id: "d2", timeframe: "1d", entry: "pullback", stopAtr: 3.0, targetR: 3 },
  { id: "d3", timeframe: "1d", entry: "breakout", stopAtr: 2.5, targetR: 2 },
  { id: "d4", timeframe: "1d", entry: "pullback", stopAtr: 2.5, targetR: 5, trailing: true },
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

/** Wilder ATR(14), aligned to bar index. */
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

/**
 * Clean one daily series fetched from Yahoo and return the quality report.
 *
 * - Cut the sealed hold-out before counting anything.
 * - Move bars stamped 23:00 UTC to 00:00 UTC next day (Yahoo FX timezone/DST
 *   stamp). This makes every FX/metals bar a weekday and stops a Sunday 23:00
 *   bar from looking like weekend trading.
 * - Widen high/low when a close/open sits a hair outside it. Count how many.
 * - Do not drop large moves: report them so they can be judged.
 */
function cleanDaily(raw, crypto) {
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
  let zeroRange = 0;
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
    if (ch === cl) zeroRange += 1;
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

  let missingWeekdays = 0;
  let maxGapDays = 0;
  let maxGapAt = null;
  for (let i = 1; i < bars.length; i++) {
    const prevMs = bars[i - 1].t;
    const nextMs = bars[i].t;
    const gapDays = (nextMs - prevMs) / 86400000;
    if (gapDays > maxGapDays) {
      maxGapDays = gapDays;
      maxGapAt = prevMs;
    }
    // Crypto trades on weekends, so its gap check only counts missing days in
    // the weekday sense too; FX/metals have no legitimate weekend bar.
    const cur = new Date(prevMs);
    cur.setUTCDate(cur.getUTCDate() + 1);
    while (cur.getTime() < nextMs) {
      const wd = cur.getUTCDay();
      if (wd !== 0 && wd !== 6) missingWeekdays += 1;
      cur.setUTCDate(cur.getUTCDate() + 1);
    }
  }
  if (crypto) {
    // For BTC every calendar day is expected; count missing calendar days too.
    missingWeekdays = 0;
    for (let i = 1; i < bars.length; i++) {
      const gap = Math.round((bars[i].t - bars[i - 1].t) / 86400000);
      if (gap > 1) missingWeekdays += gap - 1;
    }
  }

  const spanYears =
    bars.length > 1 ? Number(((bars[bars.length - 1].t - bars[0].t) / (365.25 * 86400000)).toFixed(2)) : 0;

  return {
    bars,
    quality: {
      bars: bars.length,
      from: bars.length ? new Date(bars[0].t).toISOString().slice(0, 10) : null,
      to: bars.length ? new Date(bars[bars.length - 1].t).toISOString().slice(0, 10) : null,
      years: spanYears,
      duplicates,
      weekend,
      ohlcFixed,
      zeroRange,
      missingDays: missingWeekdays,
      maxGapDays: Number(maxGapDays.toFixed(1)),
      maxGapFrom: maxGapAt ? new Date(maxGapAt).toISOString().slice(0, 10) : null,
      medianAbsDailyReturnPct: Number((medRet * 100).toFixed(2)),
      maxAbsDailyReturnPct: Number((maxRet * 100).toFixed(1)),
      maxAbsDailyReturnDate: maxRetAt ? new Date(maxRetAt).toISOString().slice(0, 10) : null,
      spikeThresholdPct: Number((threshold * 100).toFixed(1)),
      spikeCount: spikeDates.length,
      spikeDates: spikeDates.slice(0, 12),
    },
  };
}

async function loadSeries(market, timeframe) {
  const range = timeframe === "1d" ? DAILY_RANGE : FOUR_HOUR_RANGE;
  const raw = await candles.getYahooCandles(market.ticker, timeframe, range, { record: false });
  if (timeframe === "1d") {
    const cleaned = cleanDaily(raw, market.crypto);
    return cleaned;
  }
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
      years:
        bars.length > 1
          ? Number(((bars[bars.length - 1].t - bars[0].t) / (365.25 * 86400000)).toFixed(2))
          : 0,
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
    const target =
      side === "BUY" ? entry + risk * variant.targetR : entry - risk * variant.targetR;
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

function evaluate(bars, variant, costModel, symbol, extra = {}) {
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
    trailing: variant.trailing === true,
    profile: costModel.profile,
    spreadUnits: costModel.spread,
    estimatedCostRow: costModel.estimated === true,
    ...extra,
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

function pooled(rows) {
  let n = 0;
  let wins = 0;
  let grossSum = 0;
  let costSum = 0;
  let netSum = 0;
  for (const r of rows) {
    n += r.n;
    wins += Math.round((r.n * (r.winrate || 0)) / 100);
    grossSum += (r.grossExpectancy || 0) * r.n;
    netSum += (r.expectancy || 0) * r.n;
    costSum += (r.avgCostR || 0) * r.n;
  }
  return {
    markets: rows.length,
    n,
    winrate: n ? Number(((wins / n) * 100).toFixed(1)) : null,
    grossExpectancy: n ? Number((grossSum / n).toFixed(3)) : null,
    avgCostR: n ? Number((costSum / n).toFixed(4)) : null,
    expectancy: n ? Number((netSum / n).toFixed(3)) : null,
    marketsPassing: rows.filter((r) => r.pass).length,
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const out = args.out || path.join(os.tmpdir(), "edge-lab-r6.json");
  const data = {};
  const coverage = [];

  console.log("Round 6 trend lab: Yahoo Finance daily 10y and 4h 2y, hold-out cut at 2026-12-10.");
  for (const market of MARKETS) {
    data[market.symbol] = {};
    for (const timeframe of ["4h", "1d"]) {
      try {
        const loaded = await loadSeries(market, timeframe);
        data[market.symbol][timeframe] = loaded.bars;
        coverage.push({
          symbol: market.symbol,
          timeframe,
          ticker: market.ticker,
          source: "yahoo",
          range: timeframe === "1d" ? DAILY_RANGE : FOUR_HOUR_RANGE,
          ...loaded.quality,
        });
        if (timeframe === "1d") {
          const q = loaded.quality;
          console.log(
            `${market.symbol.padEnd(7)} 1d: ${q.bars} bars ${q.from} → ${q.to} (${q.years}y) ` +
              `dup=${q.duplicates} weekend=${q.weekend} ohlcFixed=${q.ohlcFixed} ` +
              `missing=${q.missingDays} maxGap=${q.maxGapDays}d ` +
              `maxRet=${q.maxAbsDailyReturnPct}% spikes=${q.spikeCount}`
          );
        } else {
          const q = loaded.quality;
          console.log(`${market.symbol.padEnd(7)} 4h: ${q.bars} bars ${q.from} → ${q.to} (${q.years}y)`);
        }
      } catch (err) {
        data[market.symbol][timeframe] = [];
        coverage.push({
          symbol: market.symbol,
          timeframe,
          ticker: market.ticker,
          source: "yahoo",
          error: err.message,
        });
        console.log(`${market.symbol} ${timeframe}: no data — ${err.message}`);
      }
      await sleep(1200);
    }
  }

  const rows = [];
  for (const variant of VARIANTS) {
    for (const profile of PROFILES) {
      for (const market of MARKETS) {
        const bars = data[market.symbol][variant.timeframe] || [];
        const costModel = costModelFor(market.symbol, profile);
        if (bars.length <= WARMUP + BLOCKS * 2) {
          console.log(`${variant.id} ${profile} ${market.symbol}: not measured — too few bars`);
          continue;
        }
        if (!costModel) {
          console.log(`${variant.id} ${profile} ${market.symbol}: not measured — no cost row`);
          continue;
        }
        const r = evaluate(bars, variant, costModel, market.symbol);
        rows.push(r);
        console.log(
          `${variant.id.padEnd(3)} ${profile.padEnd(20)} ${market.symbol.padEnd(7)} ` +
            `n=${String(r.n).padStart(3)} win=${r.winrate == null ? "n/a" : r.winrate.toFixed(1)}% ` +
            `gross=${r.grossExpectancy == null ? "n/a" : r.grossExpectancy.toFixed(3)}R ` +
            `cost=${r.avgCostR == null ? "n/a" : r.avgCostR.toFixed(3)}R ` +
            `net=${r.expectancy == null ? "n/a" : r.expectancy.toFixed(3)}R ` +
            `t=${r.tStat == null ? "n/a" : r.tStat} ` +
            `blocks=${r.positiveFolds}/3 ${r.pass ? "PASS" : "fail"}`
        );
      }
    }
  }

  // Two-part by-time out-of-sample check of d3 on BTCUSD.
  const btcDaily = data.BTCUSD["1d"] || [];
  const d3 = VARIANTS.find((v) => v.id === "d3");
  const split = [];
  let splitInfo = null;
  if (btcDaily.length > WARMUP * 2 + 20) {
    const startMs = btcDaily[0].t;
    const endMs = btcDaily[btcDaily.length - 1].t;
    const midMs = startMs + (endMs - startMs) / 2;
    const early = btcDaily.filter((b) => b.t < midMs);
    const late = btcDaily.filter((b) => b.t >= midMs);
    splitInfo = {
      method: "midpoint by time",
      midpoint: new Date(midMs).toISOString().slice(0, 10),
      earlyFrom: new Date(early[0].t).toISOString().slice(0, 10),
      earlyTo: new Date(early[early.length - 1].t).toISOString().slice(0, 10),
      lateFrom: new Date(late[0].t).toISOString().slice(0, 10),
      lateTo: new Date(late[late.length - 1].t).toISOString().slice(0, 10),
    };
    for (const profile of PROFILES) {
      const costModel = costModelFor("BTCUSD", profile);
      for (const [partName, bars] of [
        ["early", early],
        ["late", late],
      ]) {
        const r = evaluate(bars, d3, costModel, "BTCUSD", {
          part: partName,
          splitMidpoint: splitInfo.midpoint,
        });
        split.push(r);
        console.log(
          `SPLIT ${partName.padEnd(5)} ${profile.padEnd(20)} BTCUSD d3 ` +
            `n=${r.n} win=${r.winrate}% gross=${r.grossExpectancy}R cost=${r.avgCostR}R ` +
            `net=${r.expectancy}R t=${r.tStat} blocks=${r.positiveFolds}/3 ` +
            `${r.pass ? "PASS" : "fail"} (${r.covered.from}→${r.covered.to})`
        );
      }
    }
  }

  const summary = [];
  for (const variant of VARIANTS) {
    for (const profile of PROFILES) {
      const mine = rows.filter((r) => r.variant === variant.id && r.profile === profile);
      summary.push({ variant: variant.id, timeframe: variant.timeframe, profile, ...pooled(mine) });
    }
  }
  const passing = rows.filter((r) => r.pass);
  const splitPassing = split.filter((r) => r.pass);
  console.log(`\n${rows.length} cells measured, ${passing.length} passed the gate.`);
  for (const s of summary) {
    console.log(
      `  ${s.variant.padEnd(3)} ${s.profile.padEnd(20)} pooled n=${s.n} win=${s.winrate}% ` +
        `gross=${s.grossExpectancy}R cost=${s.avgCostR}R net=${s.expectancy}R ` +
        `markets passing=${s.marketsPassing}/${s.markets}`
    );
  }
  if (passing.length) {
    console.log(
      `PASS: ${passing
        .map((r) => `${r.variant}/${r.profile}/${r.symbol} n=${r.n} net=${r.expectancy}R t=${r.tStat}`)
        .join("; ")}`
    );
  }
  console.log(`Split cells: ${split.length}, passing each part: ${splitPassing.length}`);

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
        summary,
        rows,
        btcSplit: { info: splitInfo, rows: split },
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
