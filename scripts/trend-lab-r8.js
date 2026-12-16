#!/usr/bin/env node
/**
 * Round 8 edge lab: pooled daily time-series momentum across the 13 markets.
 *
 * Two pre-registered variants:
 *   t1: long when close > SMA200, short when close < SMA200.
 *   t2: long when close > close 252 bars ago, short when below.
 * Entry at the next daily open, stop 2.5xATR(14) at the signal bar, target 2R,
 * max hold 30 daily bars, one position per market, existing resolver ladder.
 *
 * Pooled trades per variant/profile are the gate test: 100+ trades, net > +0.08R,
 * t >= 2, 2 of 3 equal-count chronological blocks positive, on both Exness
 * Standard and JustMarkets Standard. Same Yahoo daily data and hold-out cut as
 * Round 6. No live rule moves.
 *
 *   node scripts/trend-lab-r8.js --out /tmp/edge-lab-r8.json
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zw-trend-lab-r8-"));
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
const WARMUP = 252;
const MAX_HOLD_BARS = 30;
const STOP_ATR = 2.5;
const TARGET_R = 2;
const PROFILES = ["exness-standard", "justmarkets-standard"];
const DAILY_RANGE = "10y";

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

const VARIANTS = [
  { id: "t1", rule: "close vs SMA200", lookback: 200, kind: "sma" },
  { id: "t2", rule: "close vs close 252 bars ago", lookback: 252, kind: "return" },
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

function gateReasons(pooled, t, positiveFolds) {
  const reasons = [];
  if (pooled.n < MIN_TEST_TRADES) reasons.push(`${pooled.n} trades (needs ${MIN_TEST_TRADES})`);
  if (pooled.expectancy == null || pooled.expectancy <= MIN_EXPECTANCY) {
    reasons.push(`${pooled.expectancy}R per trade net (needs above ${MIN_EXPECTANCY}R)`);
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

async function loadSeries(market) {
  const raw = await candles.getYahooCandles(market.ticker, "1d", DAILY_RANGE, { record: false });
  return cleanDaily(raw);
}

/** Signal at close of bar i. Returns "BUY", "SELL" or null. */
function signalAt(bars, i, variant, closes) {
  const c = Number(closes[i]);
  if (!Number.isFinite(c)) return null;
  if (variant.kind === "sma") {
    let sum = 0;
    for (let j = i - variant.lookback + 1; j <= i; j++) sum += Number(closes[j]);
    const sma = sum / variant.lookback;
    if (!Number.isFinite(sma) || c === sma) return null;
    return c > sma ? "BUY" : "SELL";
  }
  const back = Number(closes[i - variant.lookback]);
  if (!Number.isFinite(back) || c === back) return null;
  return c > back ? "BUY" : "SELL";
}

/**
 * Simulate one variant on one market. Enters at the open of bar i+1 after a
 * signal at bar i; stops/targets are resolved from the entry bar forward.
 */
function simulate(bars, variant, costModel) {
  const closes = bars.map((b) => Number(b.c));
  const atr = atrSeries(bars, 14);
  const trades = [];
  // Last signal bar must leave entry bar + 29 more bars (30 bars total).
  const lastSignal = bars.length - (MAX_HOLD_BARS + 1);
  let i = WARMUP;

  while (i <= lastSignal) {
    const side = signalAt(bars, i, variant, closes);
    const a = atr[i];
    const entryIdx = i + 1;
    const entry = Number(bars[entryIdx] && bars[entryIdx].o);
    if (!side || !(a > 0) || !Number.isFinite(entry) || !(entry > 0)) {
      i += 1;
      continue;
    }
    const stop = side === "BUY" ? entry - a * STOP_ATR : entry + a * STOP_ATR;
    const risk = Math.abs(entry - stop);
    if (!(risk > 0)) {
      i += 1;
      continue;
    }
    const target = side === "BUY" ? entry + risk * TARGET_R : entry - risk * TARGET_R;
    // resolver starts scanning at i+1 = entryIdx, and with maxHoldBars = MAX_HOLD_BARS + 1
    // its last checked bar is i + MAX_HOLD_BARS = entryIdx + MAX_HOLD_BARS - 1 (30th bar).
    const result = strategies.resolve(
      bars,
      i,
      { side, entry, stop, target },
      bars.length,
      costModel,
      { maxHoldBars: MAX_HOLD_BARS + 1, closeAtEnd: true }
    );
    if (result.outcome === "open") {
      i += 1;
      continue;
    }
    const exitIdx = i + Math.max(1, Number(result.bars) || 1);
    trades.push({
      symbol: null,
      side,
      entryIndex: entryIdx,
      exitIndex: exitIdx,
      entryAt: bars[entryIdx].t,
      at: new Date(bars[entryIdx].t).toISOString(),
      outcome: result.outcome,
      r: result.r,
      grossR: result.grossR,
      bars: result.bars,
    });
    i = exitIdx + 1;
  }
  return trades;
}

function marketStats(trades) {
  const net = trades.map((t) => t.r);
  const gross = trades.map((t) => t.grossR);
  const oos = summarise(net);
  const grossStats = summarise(gross);
  const avgCost = trades.length
    ? Number(
        (
          trades.reduce((a, tr) => a + (Number(tr.grossR) - Number(tr.r)), 0) / trades.length
        ).toFixed(4)
      )
    : null;
  return {
    n: oos.n,
    winrate: oos.winrate,
    totalR: oos.totalR,
    expectancy: oos.expectancy,
    grossExpectancy: grossStats.expectancy,
    avgCostR: avgCost,
    tStat: tStat(net),
  };
}

function pooledStats(trades) {
  const sorted = [...trades].sort((a, b) => a.entryAt - b.entryAt || String(a.symbol).localeCompare(String(b.symbol)));
  const net = sorted.map((t) => t.r);
  const gross = sorted.map((t) => t.grossR);
  const oos = summarise(net);
  const grossStats = summarise(gross);
  const t = tStat(net);
  const n = sorted.length;
  const b1 = Math.floor(n / 3);
  const b2 = Math.floor((2 * n) / 3);
  const slices = [sorted.slice(0, b1), sorted.slice(b1, b2), sorted.slice(b2, n)];
  const blocks = slices.map((slice, k) => ({
    fold: k + 1,
    ...summarise(slice.map((t) => t.r)),
    gross: summarise(slice.map((t) => t.grossR)),
    from: slice.length ? new Date(slice[0].entryAt).toISOString().slice(0, 10) : null,
    to: slice.length ? new Date(slice[slice.length - 1].entryAt).toISOString().slice(0, 10) : null,
  }));
  const positiveFolds = blocks.filter((b) => (b.expectancy || 0) > 0).length;
  const avgCost = n
    ? Number(
        (
          sorted.reduce((a, tr) => a + (Number(tr.grossR) - Number(tr.r)), 0) / n
        ).toFixed(4)
      )
    : null;
  const reasons = gateReasons(oos, t, positiveFolds);
  return {
    n: oos.n,
    winrate: oos.winrate,
    totalR: oos.totalR,
    expectancy: oos.expectancy,
    grossExpectancy: grossStats.expectancy,
    avgCostR: avgCost,
    tStat: t,
    positiveFolds,
    blocks,
    pass: reasons.length === 0,
    reasons,
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const out = args.out || path.join(os.tmpdir(), "edge-lab-r8.json");
  const data = {};
  const coverage = [];

  console.log("Round 8 pooled time-series momentum: 13 Yahoo daily markets, 10y, hold-out cut 2026-12-10.");
  for (const market of MARKETS) {
    try {
      const loaded = await loadSeries(market);
      data[market.symbol] = loaded.bars;
      coverage.push({ symbol: market.symbol, ticker: market.ticker, ...loaded.quality });
      const q = loaded.quality;
      console.log(
        `${market.symbol.padEnd(7)} ${String(q.bars).padStart(5)} bars ${q.from} → ${q.to} ` +
          `dup=${q.duplicates} weekend=${q.weekend} ohlcFixed=${q.ohlcFixed} spikes=${q.spikeCount}`
      );
    } catch (err) {
      data[market.symbol] = [];
      coverage.push({ symbol: market.symbol, ticker: market.ticker, error: err.message });
      console.log(`${market.symbol}: no data — ${err.message}`);
    }
    await sleep(1200);
  }

  const marketRows = [];
  const pooledRows = [];
  for (const variant of VARIANTS) {
    for (const profile of PROFILES) {
      const allTrades = [];
      for (const market of MARKETS) {
        const bars = data[market.symbol] || [];
        const costModel = costModelFor(market.symbol, profile);
        if (bars.length <= WARMUP + MAX_HOLD_BARS + 2 || !costModel) {
          console.log(`${variant.id} ${profile} ${market.symbol}: not measured`);
          continue;
        }
        const trades = simulate(bars, variant, costModel).map((t) => ({ ...t, symbol: market.symbol }));
        allTrades.push(...trades);
        const s = marketStats(trades);
        marketRows.push({
          variant: variant.id,
          profile,
          symbol: market.symbol,
          ...s,
          bars: bars.length,
        });
        console.log(
          `${variant.id} ${profile.padEnd(20)} ${market.symbol.padEnd(7)} ` +
            `n=${String(s.n).padStart(3)} win=${s.winrate == null ? "n/a" : s.winrate.toFixed(1)}% ` +
            `gross=${s.grossExpectancy == null ? "n/a" : s.grossExpectancy.toFixed(3)}R ` +
            `cost=${s.avgCostR == null ? "n/a" : s.avgCostR.toFixed(3)}R ` +
            `net=${s.expectancy == null ? "n/a" : s.expectancy.toFixed(3)}R ` +
            `t=${s.tStat == null ? "n/a" : s.tStat}`
        );
      }
      const p = pooledStats(allTrades);
      pooledRows.push({ variant: variant.id, rule: variant.rule, profile, ...p });
      console.log(
        `POOLED ${variant.id} ${profile.padEnd(20)} n=${p.n} win=${p.winrate}% ` +
          `gross=${p.grossExpectancy}R cost=${p.avgCostR}R net=${p.expectancy}R ` +
          `t=${p.tStat} blocks=${p.positiveFolds}/3 ` +
          `[${p.blocks.map((b) => `${b.n}:${b.expectancy}R`).join(" / ")}] ` +
          `${p.pass ? "PASS" : "fail"} (${p.reasons.join("; ")})`
      );
    }
  }

  const variantVerdicts = VARIANTS.map((variant) => {
    const rows = pooledRows.filter((r) => r.variant === variant.id);
    const passProfiles = rows.filter((r) => r.pass).map((r) => r.profile);
    const both = PROFILES.every((p) => passProfiles.includes(p));
    console.log(
      `${variant.id}: ${both ? "PASS on both profiles" : "FAIL"} ` +
        `(${PROFILES.map((p) => `${p}:${passProfiles.includes(p) ? "pass" : "fail"}`).join(", ")})`
    );
    return { variant: variant.id, passProfiles, passBothProfiles: both };
  });

  const cells = marketRows.length + pooledRows.length;
  console.log(`\n${marketRows.length} per-market cells + ${pooledRows.length} pooled cells = ${cells} cells measured.`);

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
        source: "Yahoo Finance chart API (free), daily 10y",
        warmupBars: WARMUP,
        stopAtr: STOP_ATR,
        targetR: TARGET_R,
        maxHoldBars: MAX_HOLD_BARS,
        variants: VARIANTS,
        profiles: PROFILES,
        coverage,
        marketRows,
        pooledRows,
        variantVerdicts,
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
