#!/usr/bin/env node
/**
 * Round 5 edge lab: higher-timeframe trend continuation (4h and daily).
 *
 * Pre-registered in docs/edge-lab.md before this script was run. Eight fixed
 * variants, 13 markets, two broker cost profiles, the unchanged gate: at least
 * 100 trades, more than +0.08R net per trade, t-stat >= 2, and at least 2 of 3
 * chronological blocks positive.
 *
 * Entry: with the EMA(20/50) trend on the entry timeframe, either a pullback
 * to EMA(20) that closes back in the trend direction, or a close beyond the
 * previous 20 bars' high/low. Stop 2.5x or 3x Wilder ATR(14). Target 2R, 3R
 * or a 5R trailing cap. Exit uses the same strategies.resolve() ladder as the
 * rest of the lab: break-even at +1R, then trail 0.5R behind the best price
 * above +1.5R. One position at a time; a trade still open after 60 bars closes
 * at that bar's close.
 *
 * The sealed hold-out (from 2026-12-10 00:00 UTC) is cut out of the series
 * before any bar is read, so no test, stop or target touches it. Nothing is
 * written to lab.json and no live setting moves.
 *
 *   node scripts/trend-lab.js --out /tmp/edge-lab-r5.json
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zw-trend-lab-"));
process.env.STATE_DIR = dir;
process.env.CANDLE_PROVIDER = "deriv";
require("../server/stateDir").prepare({ dir, root: dir });

const candles = require("../server/candles");
const strategies = require("../server/strategies");
const brokerProfiles = require("../server/brokerprofiles");

// The sealed hold-out starts here. No bar at or after this time is read.
const HOLDOUT_START_MS = Date.parse("2026-12-10T00:00:00Z");

const MIN_TEST_TRADES = 100;
const MIN_EXPECTANCY = 0.08;
const MIN_TSTAT = 2;
const MIN_POSITIVE_FOLDS = 2;
const BLOCKS = 3;
const WARMUP = 60;
const MAX_HOLD_BARS = 60;
const PROFILES = ["exness-standard", "justmarkets-standard"];
const RANGE = { "4h": "2y", "1d": "10y" };

const MARKETS = [
  { symbol: "XAUUSD", ticker: "GC=F", source: "deriv" },
  { symbol: "XAGUSD", ticker: "SI=F", source: "deriv" },
  { symbol: "EURUSD", ticker: "EURUSD=X", source: "deriv" },
  { symbol: "GBPUSD", ticker: "GBPUSD=X", source: "deriv" },
  { symbol: "USDJPY", ticker: "USDJPY=X", source: "deriv" },
  { symbol: "AUDUSD", ticker: "AUDUSD=X", source: "deriv" },
  { symbol: "USDCAD", ticker: "USDCAD=X", source: "deriv" },
  { symbol: "USDCHF", ticker: "USDCHF=X", source: "deriv" },
  { symbol: "NZDJPY", ticker: "NZDJPY=X", source: "deriv" },
  { symbol: "AUDJPY", ticker: "AUDJPY=X", source: "deriv" },
  { symbol: "EURJPY", ticker: "EURJPY=X", source: "deriv" },
  { symbol: "GBPJPY", ticker: "GBPJPY=X", source: "deriv" },
  { symbol: "BTCUSD", ticker: "BTC-USD", source: "yahoo" },
];

// Pre-registered list. Do not change after results are seen.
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

/** Wilder's ATR(14), aligned to bar index. */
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

/** Fetch one series and cut the sealed hold-out off before it can be read. */
async function loadSeries(market, timeframe) {
  const range = RANGE[timeframe];
  let bars;
  if (market.source === "yahoo") {
    bars = await candles.getYahooCandles(market.ticker, timeframe, range, { record: false });
  } else {
    bars = await candles.getCandles(market.ticker, timeframe, range);
  }
  const list = (Array.isArray(bars) ? bars : [])
    .filter((b) => b && Number.isFinite(Number(b.t)) && Number(b.t) < HOLDOUT_START_MS)
    .sort((a, b) => a.t - b.t);
  return list;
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
    trailing: variant.trailing === true,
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
      from: bars.length ? new Date(bars[0].t).toISOString() : null,
      to: bars.length ? new Date(bars[bars.length - 1].t).toISOString() : null,
    },
  };
}

function pooled(rows) {
  // Weighted by each market's trades, and a t-stat over every trade.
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
  const out = args.out || path.join(os.tmpdir(), "edge-lab-r5.json");
  const data = {};
  const coverage = [];

  console.log("Round 5 trend lab: loading 13 markets, 4h and daily, hold-out cut at 2026-12-10.");
  for (const market of MARKETS) {
    data[market.symbol] = {};
    for (const timeframe of ["4h", "1d"]) {
      try {
        const bars = await loadSeries(market, timeframe);
        data[market.symbol][timeframe] = bars;
        coverage.push({
          symbol: market.symbol,
          timeframe,
          ticker: market.ticker,
          source: market.source,
          bars: bars.length,
          from: bars.length ? new Date(bars[0].t).toISOString() : null,
          to: bars.length ? new Date(bars[bars.length - 1].t).toISOString() : null,
        });
        console.log(
          `${market.symbol} ${timeframe}: ${bars.length} bars ` +
            (bars.length
              ? `${new Date(bars[0].t).toISOString().slice(0, 10)} → ${new Date(
                  bars[bars.length - 1].t
                )
                  .toISOString()
                  .slice(0, 10)}`
              : "")
        );
      } catch (err) {
        data[market.symbol][timeframe] = [];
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

  const summary = [];
  for (const variant of VARIANTS) {
    for (const profile of PROFILES) {
      const mine = rows.filter((r) => r.variant === variant.id && r.profile === profile);
      summary.push({ variant: variant.id, timeframe: variant.timeframe, profile, ...pooled(mine) });
    }
  }
  const passing = rows.filter((r) => r.pass);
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
        variants: VARIANTS,
        profiles: PROFILES,
        coverage,
        summary,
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
