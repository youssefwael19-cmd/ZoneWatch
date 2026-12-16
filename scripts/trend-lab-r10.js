#!/usr/bin/env node
/**
 * Round 10 edge lab: pre-registered confirmation of XAUUSD t2 on earlier gold data.
 *
 * Same rule as Round 9 (XAUUSD only): long when daily close > close 252 bars
 * ago, short when below; enter next daily open; stop 2.5xATR(14) at the signal
 * bar; target 2R; max hold 30 bars; one position at a time; existing resolver.
 *
 * Data: Yahoo GC=F daily, range=max, keeping only bars strictly before
 * 2016-12-16T00:00:00Z (not used in Rounds 6-9). Same cleaning as Round 6.
 * Quality checks can stop the run before any test. Hold-out untouched.
 *
 * Full earlier-period gate: 100+ trades, net > +0.08R, t >= 2, 2 of 3 equal-count
 * chronological blocks positive, on both Exness Standard and JustMarkets
 * Standard. Plus an early/late split of the earlier period. No live change.
 *
 *   node scripts/trend-lab-r10.js --out /tmp/edge-lab-r10.json
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zw-trend-lab-r10-"));
process.env.STATE_DIR = dir;
process.env.CANDLE_PROVIDER = "yahoo";
require("../server/stateDir").prepare({ dir, root: dir });

const candles = require("../server/candles");
const strategies = require("../server/strategies");
const brokerProfiles = require("../server/brokerprofiles");

const HOLDOUT_START_MS = Date.parse("2026-12-10T00:00:00Z");
const FRESH_CUT_MS = Date.parse("2016-12-16T00:00:00Z"); // earlier data only

const MIN_TEST_TRADES = 100;
const MIN_EXPECTANCY = 0.08;
const MIN_TSTAT = 2;
const MIN_POSITIVE_FOLDS = 2;
const BLOCKS = 3;
const WARMUP = 252;
const MAX_HOLD_BARS = 30;
const STOP_ATR = 2.5;
const TARGET_R = 2;
const LOOKBACK = 252;
const PROFILES = ["exness-standard", "justmarkets-standard"];
const MARKET = { symbol: "XAUUSD", ticker: "GC=F", range: "max" };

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

/** Same Round 6 cleaning, restricted to bars strictly before 2016-12-16. */
function cleanEarlier(raw) {
  const barsRaw = (Array.isArray(raw) ? raw : [])
    .filter(
      (b) =>
        b &&
        Number.isFinite(Number(b.t)) &&
        Number(b.t) < FRESH_CUT_MS &&
        Number(b.t) < HOLDOUT_START_MS
    )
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

  const gaps = [];
  let missingWeekdays = 0;
  let maxGapDays = 0;
  let maxGapAt = null;
  for (let i = 1; i < bars.length; i++) {
    const prevMs = bars[i - 1].t;
    const nextMs = bars[i].t;
    const gapDays = (nextMs - prevMs) / 86400000;
    gaps.push(gapDays);
    if (gapDays > maxGapDays) {
      maxGapDays = gapDays;
      maxGapAt = prevMs;
    }
    const cur = new Date(prevMs);
    cur.setUTCDate(cur.getUTCDate() + 1);
    while (cur.getTime() < nextMs) {
      const wd = cur.getUTCDay();
      if (wd !== 0 && wd !== 6) missingWeekdays += 1;
      cur.setUTCDate(cur.getUTCDate() + 1);
    }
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

  const spanYears =
    bars.length > 1
      ? Number(((bars[bars.length - 1].t - bars[0].t) / (365.25 * 86400000)).toFixed(2))
      : 0;
  const medGapDays = median(gaps);
  const zeroRangePct = bars.length ? (zeroRange / bars.length) * 100 : 0;

  const quality = {
    bars: bars.length,
    from: bars.length ? new Date(bars[0].t).toISOString().slice(0, 10) : null,
    to: bars.length ? new Date(bars[bars.length - 1].t).toISOString().slice(0, 10) : null,
    spanYears,
    duplicates,
    weekend,
    ohlcFixed,
    zeroRange,
    zeroRangePct: Number(zeroRangePct.toFixed(2)),
    missingWeekdays,
    medianGapDays: medGapDays == null ? null : Number(medGapDays.toFixed(2)),
    maxGapDays: Number(maxGapDays.toFixed(1)),
    maxGapFrom: maxGapAt ? new Date(maxGapAt).toISOString().slice(0, 10) : null,
    medianAbsDailyReturnPct: Number((medRet * 100).toFixed(2)),
    maxAbsDailyReturnPct: Number((maxRet * 100).toFixed(1)),
    maxAbsDailyReturnDate: maxRetAt ? new Date(maxRetAt).toISOString().slice(0, 10) : null,
    spikeThresholdPct: Number((threshold * 100).toFixed(1)),
    spikeCount: spikeDates.length,
    spikeDates: spikeDates.slice(0, 20),
  };

  const stops = [];
  if (!bars.length) stops.push("zero usable bars");
  if (bars.length < 1000) stops.push(`too short: ${bars.length} daily bars (needs 1000)`);
  if (spanYears < 5) stops.push(`too short: span ${spanYears} years (needs 5)`);
  if (medGapDays != null && medGapDays > 4) {
    stops.push(`not a daily series: median gap ${medGapDays} calendar days (needs <= 4)`);
  }
  if (zeroRangePct > 5) {
    stops.push(`quality problem: ${zeroRangePct.toFixed(2)}% zero-range bars (needs <= 5%)`);
  }

  return { bars, quality, stops };
}

function signalAt(closes, i) {
  const c = Number(closes[i]);
  const back = Number(closes[i - LOOKBACK]);
  if (!Number.isFinite(c) || !Number.isFinite(back) || c === back) return null;
  return c > back ? "BUY" : "SELL";
}

function simulate(bars, costModel) {
  const closes = bars.map((b) => Number(b.c));
  const atr = atrSeries(bars, 14);
  const trades = [];
  const lastSignal = bars.length - (MAX_HOLD_BARS + 1);
  let i = WARMUP;

  while (i <= lastSignal) {
    const side = signalAt(closes, i);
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

function evaluate(bars, costModel, label) {
  const trades = simulate(bars, costModel);
  const net = trades.map((t) => t.r);
  const gross = trades.map((t) => t.grossR);
  const oos = summarise(net);
  const grossStats = summarise(gross);
  const t = tStat(net);
  const n = trades.length;
  const b1 = Math.floor(n / 3);
  const b2 = Math.floor((2 * n) / 3);
  const slices = [trades.slice(0, b1), trades.slice(b1, b2), trades.slice(b2, n)];
  const blocks = slices.map((slice, k) => ({
    fold: k + 1,
    ...summarise(slice.map((tr) => tr.r)),
    gross: summarise(slice.map((tr) => tr.grossR)),
    from: slice.length ? new Date(slice[0].entryAt).toISOString().slice(0, 10) : null,
    to: slice.length ? new Date(slice[slice.length - 1].entryAt).toISOString().slice(0, 10) : null,
  }));
  const positiveFolds = blocks.filter((b) => (b.expectancy || 0) > 0).length;
  const avgCost = n
    ? Number(
        (
          trades.reduce((a, tr) => a + (Number(tr.grossR) - Number(tr.r)), 0) / n
        ).toFixed(4)
      )
    : null;
  const reasons = gateReasons(oos, t, positiveFolds);
  return {
    label,
    symbol: MARKET.symbol,
    variant: "t2",
    profile: costModel.profile,
    spreadUnits: costModel.spread,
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
    bars: bars.length,
    covered: {
      from: bars.length ? new Date(bars[0].t).toISOString().slice(0, 10) : null,
      to: bars.length ? new Date(bars[bars.length - 1].t).toISOString().slice(0, 10) : null,
    },
  };
}

function printRow(r) {
  console.log(
    `${r.label.padEnd(6)} ${r.profile.padEnd(20)} ${r.symbol} t2 ` +
      `n=${r.n} win=${r.winrate}% gross=${r.grossExpectancy}R cost=${r.avgCostR}R ` +
      `net=${r.expectancy}R t=${r.tStat} blocks=${r.positiveFolds}/3 ` +
      `[${r.blocks.map((b) => `${b.n}:${b.expectancy}R`).join(" / ")}] ` +
      `${r.pass ? "PASS" : "fail"} (${r.reasons.join("; ") || "none"}) ` +
      `(${r.covered.from} → ${r.covered.to})`
  );
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const out = args.out || path.join(os.tmpdir(), "edge-lab-r10.json");
  console.log(
    "Round 10 XAUUSD t2 confirmation: Yahoo GC=F daily, range=max, only bars before 2016-12-16."
  );

  let raw;
  try {
    raw = await candles.getYahooCandles(MARKET.ticker, "1d", MARKET.range, { record: false });
  } catch (err) {
    const payload = {
      at: new Date().toISOString(),
      stopped: true,
      stopReason: `Yahoo fetch failed: ${err.message}`,
      source: "Yahoo Finance chart API (free), GC=F daily range=max, pre-2016-12-16 only",
    };
    fs.writeFileSync(path.resolve(out), JSON.stringify(payload, null, 2));
    console.log(`STOP: ${payload.stopReason}`);
    console.log(`wrote ${path.resolve(out)}`);
    return;
  }

  const loaded = cleanEarlier(raw);
  const q = loaded.quality;
  console.log(
    `XAUUSD pre-2016: ${q.bars} bars ${q.from} → ${q.to} span=${q.spanYears}y ` +
      `dup=${q.duplicates} weekend=${q.weekend} ohlcFixed=${q.ohlcFixed} zeroRange=${q.zeroRange} (${q.zeroRangePct}%) ` +
      `missingWeekdays=${q.missingWeekdays} medianGap=${q.medianGapDays}d maxGap=${q.maxGapDays}d ` +
      `maxRet=${q.maxAbsDailyReturnPct}% spikes=${q.spikeCount}`
  );

  if (loaded.stops.length) {
    const payload = {
      at: new Date().toISOString(),
      stopped: true,
      stopReason: loaded.stops.join("; "),
      source: "Yahoo Finance chart API (free), GC=F daily range=max, pre-2016-12-16 only",
      cutoff: new Date(FRESH_CUT_MS).toISOString(),
      quality: loaded.quality,
    };
    fs.writeFileSync(path.resolve(out), JSON.stringify(payload, null, 2));
    console.log(`STOP: ${payload.stopReason}`);
    console.log(`wrote ${path.resolve(out)}`);
    return;
  }

  const bars = loaded.bars;
  const startMs = bars[0].t;
  const endMs = bars[bars.length - 1].t;
  const midMs = startMs + (endMs - startMs) / 2;
  const earlyBars = bars.filter((b) => b.t < midMs);
  const lateBars = bars.filter((b) => b.t >= midMs);
  const splitInfo = {
    method: "midpoint by time between first and last earlier bar",
    midpoint: new Date(midMs).toISOString(),
    earlyFrom: new Date(earlyBars[0].t).toISOString().slice(0, 10),
    earlyTo: new Date(earlyBars[earlyBars.length - 1].t).toISOString().slice(0, 10),
    lateFrom: new Date(lateBars[0].t).toISOString().slice(0, 10),
    lateTo: new Date(lateBars[lateBars.length - 1].t).toISOString().slice(0, 10),
    earlyBars: earlyBars.length,
    lateBars: lateBars.length,
  };
  console.log(
    `Split midpoint ${splitInfo.midpoint}: Early ${splitInfo.earlyFrom} → ${splitInfo.earlyTo} (${splitInfo.earlyBars} bars), ` +
      `Late ${splitInfo.lateFrom} → ${splitInfo.lateTo} (${splitInfo.lateBars} bars)`
  );

  const fullRows = [];
  const earlyRows = [];
  const lateRows = [];
  for (const profile of PROFILES) {
    const costModel = costModelFor(MARKET.symbol, profile);
    if (!costModel) {
      console.log(`no cost row for ${profile}`);
      continue;
    }
    const full = evaluate(bars, costModel, "FULL");
    fullRows.push(full);
    printRow(full);
    const early = evaluate(earlyBars, costModel, "EARLY");
    earlyRows.push(early);
    printRow(early);
    const late = evaluate(lateBars, costModel, "LATE");
    lateRows.push(late);
    printRow(late);
  }

  const fullPassBoth = PROFILES.every((p) => fullRows.some((r) => r.profile === p && r.pass));
  console.log(
    `\nEarlier-period full gate both profiles: ${fullPassBoth ? "PASS" : "FAIL"}. ` +
      `${fullRows.length + earlyRows.length + lateRows.length} confirmation cells measured.`
  );

  fs.writeFileSync(
    path.resolve(out),
    JSON.stringify(
      {
        at: new Date().toISOString(),
        stopped: false,
        gate: {
          trades: MIN_TEST_TRADES,
          expectancy: MIN_EXPECTANCY,
          tStat: MIN_TSTAT,
          positiveFolds: MIN_POSITIVE_FOLDS,
          blocks: BLOCKS,
        },
        cutoff: new Date(FRESH_CUT_MS).toISOString(),
        holdoutCut: new Date(HOLDOUT_START_MS).toISOString(),
        source: "Yahoo Finance chart API (free), GC=F daily range=max, pre-2016-12-16 only",
        warmupBars: WARMUP,
        lookback: LOOKBACK,
        stopAtr: STOP_ATR,
        targetR: TARGET_R,
        maxHoldBars: MAX_HOLD_BARS,
        profiles: PROFILES,
        quality: loaded.quality,
        splitInfo,
        fullRows,
        earlyRows,
        lateRows,
        fullPassBoth,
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
