#!/usr/bin/env node
/**
 * Round 14: retracement zone + liquidity sweep + retest + confirmation.
 * Pre-registered in docs/edge-lab.md before this script was run.
 *
 * Rule set v1 (retest-sweep-v1):
 *   1. Sharp impulse leg: L = 2..8 bars, leg range >= 2.0 x ATR(14),
 *      speed >= 0.35 x ATR(14) per bar, net progress >= 0.70 x leg range.
 *   2. Zone at the origin bar (o = s - 1): demand top = max(open, close),
 *      bottom = low; supply bottom = min(open, close), top = high.
 *      Zone width 0 < w <= 1.0 x ATR(14); close[e] beyond the near edge.
 *   3. Retest: first touch in e+1..e+40; a close through the far edge before
 *      the touch kills the zone.
 *   4. Sweep: first bar in r..r+2 that wicks past the zone far edge or the
 *      10-bar swing low/high and closes back.
 *   5. Confirmation: first bar in w+1..w+3 that closes in the trade direction
 *      and beyond the sweep bar's close. Entry at that close.
 *   6. Stop: sweep extreme (or zone far edge) +/- 0.25 x ATR(14).
 *      Target 1R. Hold 7 days. Live resolver and stop ladder.
 *
 * Data: pre-holdout only. Every bar at or after 2026-12-10T00:00:00Z is cut
 * before the lab sees it. The sealed hold-out is never read. Nothing is
 * written to the app ledger and no setting moves.
 *
 *   node scripts/retest-sweep-lab.js --out /tmp/retest-sweep-lab.json
 *   node scripts/retest-sweep-lab.js --timeframe 1h --out /tmp/retest-sweep-lab-1h.json
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zw-retest-sweep-"));
process.env.STATE_DIR = dir;
// Auto matches the live lab: 15m for the deep FX/gold markets promotes to
// Deriv, while NASDAQ, BTCUSD and every 1h series stay on Yahoo.
process.env.CANDLE_PROVIDER = "auto";
process.env.CANDLE_HOLDOUT_CUT = process.env.CANDLE_HOLDOUT_CUT || "2026-12-10T00:00:00Z";
process.env.CANDLE_DISK_CACHE = "1";
process.env.CANDLE_CACHE_DIR = process.env.CANDLE_CACHE_DIR || path.join(__dirname, "..", ".candle-cache");
require("../server/stateDir").prepare({ dir, root: dir });

const strategies = require("../server/strategies");
const brokerProfiles = require("../server/brokerprofiles");
const market = require("../server/market");
const candles = require("../server/candles");
const { openDeriv } = require("../server/derivsocket");

const HOLDOUT_START_MS = Date.parse("2026-12-10T00:00:00Z");
const HOLDOUT_START_ISO = new Date(HOLDOUT_START_MS).toISOString();
const USD_PER_R = 2.5; // paper account: 0.5% of $500
const PROFILES = ["exness-standard", "justmarkets-standard"];
const SYMBOLS = [
  "XAUUSD",
  "NASDAQ",
  "BTCUSD",
  "EURUSD",
  "GBPUSD",
  "USDJPY",
  "AUDUSD",
  "USDCAD",
  "USDCHF",
  "AUDJPY",
  "NZDJPY",
];
const MIN_TEST_TRADES = 100;
const MIN_EXPECTANCY = 0.08;
const MIN_TSTAT = 2;
const MIN_POSITIVE_FOLDS = 2;
const BLOCKS = 3;
const MIN_HISTORY = 600;
const WARMUP = 30;

// Rule set v1 (fixed in docs/edge-lab.md).
const RULE_V1 = Object.freeze({
  id: "retest-sweep-v1",
  legMinBars: 2,
  legMaxBars: 8,
  legMinAtr: 2.0,
  legMinSpeedAtr: 0.35,
  legMinProgress: 0.7,
  zoneMaxAtr: 1.0,
  retestMaxBars: 40,
  sweepWindowBars: 3, // r .. r+2
  swingLookback: 10,
  confirmWindowBars: 3, // w+1 .. w+3
  stopBufferAtr: 0.25,
  targetR: 1,
  holdHours: 168,
  minStopSpreads: 4,
  swingOnlySweep: false,
  confirmBeyondZone: false,
});

// Rule set v2 (pre-registered in docs/edge-lab.md before running): stricter
// impulse (2.5 ATR, 0.50 ATR/bar), sweep must take a 10-bar swing extreme, and
// the confirmation must close beyond the zone's near edge.
const RULE_V2 = Object.freeze({
  ...RULE_V1,
  id: "retest-sweep-v2",
  legMinAtr: 2.5,
  legMinSpeedAtr: 0.5,
  swingOnlySweep: true,
  confirmBeyondZone: true,
});
const RULES = { v1: RULE_V1, v2: RULE_V2 };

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

function log(...args) {
  console.log(new Date().toISOString(), ...args);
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
  if (!n) return { n: 0, winrate: null, totalR: 0, expectancy: null, usdTotal: 0, usdPerTrade: null };
  const wins = values.filter((r) => r > 0).length;
  const totalR = values.reduce((a, b) => a + b, 0);
  const exp = totalR / n;
  return {
    n,
    winrate: Number(((wins / n) * 100).toFixed(1)),
    totalR: Number(totalR.toFixed(2)),
    expectancy: Number(exp.toFixed(3)),
    usdTotal: Number((totalR * USD_PER_R).toFixed(2)),
    usdPerTrade: Number((exp * USD_PER_R).toFixed(2)),
  };
}

function gateReasons(row) {
  const reasons = [];
  if (row.n < MIN_TEST_TRADES) reasons.push(`${row.n} trades (needs ${MIN_TEST_TRADES})`);
  if (row.expectancy == null || row.expectancy <= MIN_EXPECTANCY) {
    reasons.push(`${row.expectancy}R per trade net (needs above ${MIN_EXPECTANCY}R)`);
  }
  if (row.tStat == null || row.tStat < MIN_TSTAT) {
    reasons.push(`t-stat ${row.tStat ?? "n/a"} (needs ${MIN_TSTAT})`);
  }
  if (row.positiveFolds < MIN_POSITIVE_FOLDS) {
    reasons.push(`${row.positiveFolds}/${BLOCKS} blocks positive (needs ${MIN_POSITIVE_FOLDS})`);
  }
  return reasons;
}

/** Simple ATR(14) series, same definition as lab.atrAt. */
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

// NASDAQ is not in the broker tables. Round 13 measured it with the live cost
// model (spread 1.5, slippage 0.375, commission 0) under both profiles; keep
// that same fallback so the two rounds are comparable.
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
      estimated: row.estimated === true,
      source: "broker-profile",
    };
  }
  const fallback = LIVE_FALLBACK_COST[symbol];
  if (!fallback) return null;
  return {
    spread: fallback.spread,
    slippage: fallback.slippage,
    commissionPerLot: 0,
    valuePerUnit: 1,
    profile,
    estimated: true,
    source: "live-cost-fallback",
  };
}

/**
 * Cut the hold-out off every series and cache one fetch per ticker/interval/
 * range. The hold-out cut is applied before the cached copy is stored, so no
 * consumer ever sees a hold-out bar.
 */
const candleCache = new Map();
function cutHoldout(bars) {
  const kept = (Array.isArray(bars) ? bars : []).filter((b) => Number(b.t) < HOLDOUT_START_MS);
  if (kept.length && Number(kept[kept.length - 1].t) >= HOLDOUT_START_MS) {
    throw new Error("hold-out cut failed");
  }
  return kept;
}
const origGetCandles = candles.getCandles;
candles.getCandles = async function cachedCandles(ticker, interval, range) {
  const key = `get|${ticker}|${interval}|${range}`;
  if (!candleCache.has(key)) {
    candleCache.set(
      key,
      origGetCandles(ticker, interval, range).then((bars) => cutHoldout(bars))
    );
  }
  const bars = await candleCache.get(key);
  return bars.slice();
};

/**
 * Slow Deriv 15m pull for the research run. The app's own fetch pages at
 * 300 ms and retries for 30 s, which is not enough when Deriv throttles long
 * history pulls ("ticks_history_expensive"). This asks one page every 2 s and
 * backs off longer, so the year of bars arrives without falling back to Yahoo
 * (which refuses a year of 15m). Same feed, same symbols, same bars.
 */
async function fetchDerivSlow(symbol, range) {
  const wanted = range === "1y" ? 365 : 60;
  const cutoff = Date.now() - wanted * 24 * 60 * 60 * 1000;
  const byTime = new Map();
  let end = "latest";
  const session = await openDeriv();
  try {
    for (let page = 0; page < 30; page++) {
      let json = null;
      for (let attempt = 0; attempt <= 5; attempt++) {
        if (page > 0 || attempt > 0) {
          await new Promise((resolve) => setTimeout(resolve, attempt > 0 ? 15000 * attempt : 2000));
        }
        json = await session.request({
          ticks_history: symbol,
          style: "candles",
          granularity: 900,
          count: 5000,
          end,
        });
        const msg = json && json.error ? String(json.error.message || json.error.code || "") : "";
        const throttled = /rate limit|ratelimit/i.test(msg);
        if (!throttled || attempt === 5) break;
      }
      if (json && json.error) {
        throw new Error(`Deriv: ${String(json.error.message || json.error.code || "refused").slice(0, 200)}`);
      }
      const candlesRaw = (json && json.candles) || [];
      if (!candlesRaw.length) break;
      let oldest = Infinity;
      for (const c of candlesRaw) {
        const t = Number(c.epoch) * 1000;
        if (!Number.isFinite(t)) continue;
        // Deriv's page boundary can return a partial bar whose epoch is not on
        // the 15m grid. Keep only real 15m candles so the series is clean.
        if (t % 900000 !== 0) continue;
        byTime.set(t, {
          t,
          o: Number(c.open),
          h: Number(c.high),
          l: Number(c.low),
          c: Number(c.close),
          v: 0,
        });
        if (t < oldest) oldest = t;
      }
      if (!Number.isFinite(oldest) || oldest < cutoff) break;
      const before = String(Math.floor(oldest / 1000) - 1);
      if (before === end || Number(before) <= 0) break;
      end = before;
    }
  } finally {
    session.close();
  }
  const bars = [...byTime.values()]
    .sort((a, b) => a.t - b.t)
    .filter((b) => b.t >= cutoff && b.t < HOLDOUT_START_MS);
  return bars;
}

const barsCache = new Map();
let BARS_DIR = null;
async function fetchBarsCached(candleSymbol, timeframe) {
  const key = `${timeframe}|${candleSymbol}`;
  if (!barsCache.has(key)) {
    barsCache.set(
      key,
      (async () => {
        if (BARS_DIR) {
          const file = path.join(BARS_DIR, `${timeframe}-${candleSymbol.replace(/[^A-Za-z0-9]/g, "_")}.json`);
          try {
            if (fs.existsSync(file)) {
              const saved = JSON.parse(fs.readFileSync(file, "utf-8"));
              const span = timeframe === "1h" ? 3600000 : 900000;
              if (Array.isArray(saved.bars)) {
                // Drop page-boundary partial bars (epoch not on the bar grid).
                saved.bars = saved.bars.filter((b) => Number(b.t) % span === 0);
              }
              if (Array.isArray(saved.bars) && saved.bars.length >= MIN_HISTORY) return saved;
            }
          } catch {}
          const fetched = await fetchBars(candleSymbol, timeframe);
          try {
            fs.mkdirSync(BARS_DIR, { recursive: true });
            fs.writeFileSync(file, JSON.stringify(fetched));
          } catch {}
          return fetched;
        }
        return fetchBars(candleSymbol, timeframe);
      })()
    );
  }
  return barsCache.get(key);
}

async function fetchBars(candleSymbol, timeframe) {
  // Shared persistent cache + deepest free history + hold-out cut in one place.
  const series = await candles.getDeepSeries(candleSymbol, timeframe, { disk: true });
  if (!Array.isArray(series.bars) || series.bars.length < MIN_HISTORY) {
    throw new Error(`only ${series.bars ? series.bars.length : 0} ${timeframe} bars for ${candleSymbol}`);
  }
  return { bars: series.bars, range: series.range, info: series.info, cached: series.cached };
}

/**
 * Find the first qualifying impulse leg ending at bar e. Returns the shortest
 * qualifying leg, or null. If both directions qualify at the same length, e is
 * skipped (ambiguous).
 */
function findLeg(bars, atr, e, rule) {
  const minL = rule.legMinBars;
  const maxL = Math.min(rule.legMaxBars, e - 1); // need origin bar o = s - 1 >= 0
  for (let L = minL; L <= maxL; L++) {
    const s = e - L + 1;
    const o = s - 1;
    const a = atr[e];
    if (!(a > 0)) continue;
    let hi = -Infinity;
    let lo = Infinity;
    let hiIdx = -1;
    let loIdx = -1;
    for (let k = s; k <= e; k++) {
      const b = bars[k];
      if (Number(b.h) > hi) {
        hi = Number(b.h);
        hiIdx = k;
      }
      if (Number(b.l) < lo) {
        lo = Number(b.l);
        loIdx = k;
      }
    }
    const range = hi - lo;
    if (!(range > 0)) continue;
    if (range < rule.legMinAtr * a) continue;
    if (range / L < rule.legMinSpeedAtr * a) continue;
    const cs = Number(bars[s].c);
    const ce = Number(bars[e].c);
    const bull =
      loIdx === s && hiIdx === e && ce > cs && ce - cs >= rule.legMinProgress * range;
    const bear =
      hiIdx === s && loIdx === e && ce < cs && cs - ce >= rule.legMinProgress * range;
    if (bull && bear) return null;
    if (bull) return { side: "BUY", s, e, o, legRange: range, L };
    if (bear) return { side: "SELL", s, e, o, legRange: range, L };
  }
  return null;
}

/**
 * Walk one market's bars with rule set v1 and return the trades it takes.
 * One position at a time; a dropped setup does not take the slot.
 */
function walkMarket({ symbol, bars, atr, costModel, timeframe, rule }) {
  const minutes = timeframe === "1h" ? 60 : 15;
  const maxHoldBars = Math.ceil((rule.holdHours * 60) / minutes);
  const cooldownBars = Math.max(1, Math.ceil(30 / minutes));
  const trades = [];
  let nextAllowed = WARMUP;
  let setupsSeen = 0;
  let droppedRetest = 0;
  let droppedSweep = 0;
  let droppedConfirm = 0;
  let droppedThin = 0;

  for (let e = WARMUP; e < bars.length - 1; e++) {
    if (e < nextAllowed) continue;
    const leg = findLeg(bars, atr, e, rule);
    if (!leg) continue;
    setupsSeen += 1;

    const { side, s, o } = leg;
    const origin = bars[o];
    const aO = atr[o];
    if (!(aO > 0)) continue;
    let zoneTop;
    let zoneBottom;
    if (side === "BUY") {
      zoneTop = Math.max(Number(origin.o), Number(origin.c));
      zoneBottom = Number(origin.l);
    } else {
      zoneBottom = Math.min(Number(origin.o), Number(origin.c));
      zoneTop = Number(origin.h);
    }
    const zoneWidth = zoneTop - zoneBottom;
    if (!(zoneWidth > 0) || zoneWidth > rule.zoneMaxAtr * aO) continue;
    const closeE = Number(bars[e].c);
    if (side === "BUY" ? !(closeE > zoneTop) : !(closeE < zoneBottom)) continue;

    // 3. Retest: first touch in e+1..e+40; a close through the far edge before
    // the touch kills the zone.
    let r = -1;
    let invalid = false;
    const retestEnd = Math.min(e + rule.retestMaxBars, bars.length - 1);
    for (let j = e + 1; j <= retestEnd; j++) {
      const b = bars[j];
      const touched =
        side === "BUY"
          ? Number(b.l) <= zoneTop && Number(b.h) >= zoneBottom
          : Number(b.h) >= zoneBottom && Number(b.l) <= zoneTop;
      if (touched) {
        r = j;
        break;
      }
      if (side === "BUY" ? Number(b.c) < zoneBottom : Number(b.c) > zoneTop) {
        invalid = true;
        break;
      }
    }
    if (invalid || r < 0) {
      droppedRetest += 1;
      continue;
    }

    // 4. Sweep: first bar in r..r+2 that wicks past the zone far edge or the
    // 10-bar swing low/high and closes back.
    let swingLow = Infinity;
    let swingHigh = -Infinity;
    for (let k = Math.max(0, r - rule.swingLookback); k <= r - 1; k++) {
      swingLow = Math.min(swingLow, Number(bars[k].l));
      swingHigh = Math.max(swingHigh, Number(bars[k].h));
    }
    let w = -1;
    const sweepEnd = Math.min(r + rule.sweepWindowBars - 1, bars.length - 1);
    for (let j = r; j <= sweepEnd; j++) {
      const b = bars[j];
      const lo = Number(b.l);
      const hi = Number(b.h);
      const cl = Number(b.c);
      if (side === "BUY") {
        const zoneSweep = lo < zoneBottom && cl > zoneBottom;
        const swingSweep = lo < swingLow && cl > swingLow;
        if (swingSweep || (!rule.swingOnlySweep && zoneSweep)) {
          w = j;
          break;
        }
      } else {
        const zoneSweep = hi > zoneTop && cl < zoneTop;
        const swingSweep = hi > swingHigh && cl < swingHigh;
        if (swingSweep || (!rule.swingOnlySweep && zoneSweep)) {
          w = j;
          break;
        }
      }
    }
    if (w < 0) {
      droppedSweep += 1;
      continue;
    }

    // 5. Confirmation: first bar in w+1..w+3 that closes in the trade direction
    // and beyond the sweep bar's close.
    let c = -1;
    const confirmEnd = Math.min(w + rule.confirmWindowBars, bars.length - 1);
    for (let j = w + 1; j <= confirmEnd; j++) {
      const b = bars[j];
      const op = Number(b.o);
      const cl = Number(b.c);
      const prevClose = Number(bars[w].c);
      if (side === "BUY") {
        const floor = rule.confirmBeyondZone ? zoneTop : zoneBottom;
        const strong = rule.confirmBeyondZone ? cl > floor : cl >= floor;
        if (cl > op && cl > prevClose && strong) {
          c = j;
          break;
        }
      } else if (cl < op && cl < prevClose) {
        const ceil = rule.confirmBeyondZone ? zoneBottom : zoneTop;
        const strong = rule.confirmBeyondZone ? cl < ceil : cl <= ceil;
        if (strong) {
          c = j;
          break;
        }
      }
    }
    if (c < 0) {
      droppedConfirm += 1;
      continue;
    }

    // 6. Stop, target, hold.
    const aC = atr[c];
    if (!(aC > 0)) continue;
    const entry = Number(bars[c].c);
    const sweepBar = bars[w];
    const stop =
      side === "BUY"
        ? Math.min(Number(sweepBar.l), zoneBottom) - rule.stopBufferAtr * aC
        : Math.max(Number(sweepBar.h), zoneTop) + rule.stopBufferAtr * aC;
    const risk = Math.abs(entry - stop);
    if (!(risk > 0)) continue;
    if (risk < rule.minStopSpreads * costModel.spread) {
      droppedThin += 1;
      continue;
    }
    const target =
      side === "BUY" ? entry + risk * rule.targetR : entry - risk * rule.targetR;

    const result = strategies.resolve(
      bars,
      c,
      { side, entry, stop, target },
      bars.length,
      costModel,
      { maxHoldBars }
    );
    const expired = result.outcome === "open";
    const spreadR = Number((Number(result.costs && result.costs.spread) / risk).toFixed(4));
    const commissionR = Number(result.costs && result.costs.commissionR) || 0;
    trades.push({
      entryIndex: c,
      at: new Date(bars[c].t).toISOString(),
      side,
      entry: Number(entry.toFixed(8)),
      stop: Number(stop.toFixed(8)),
      target: Number(target.toFixed(8)),
      risk: Number(risk.toFixed(8)),
      outcome: expired ? "expired" : result.outcome,
      r: expired ? 0 : result.r,
      grossR: expired ? 0 : result.grossR,
      bars: result.bars,
      spreadR,
      commissionR,
      totalCostR: Number((spreadR + commissionR).toFixed(4)),
      setup: {
        legStart: s,
        legEnd: e,
        origin: o,
        legBars: leg.L,
        legRange: Number(leg.legRange.toFixed(8)),
        zoneTop: Number(zoneTop.toFixed(8)),
        zoneBottom: Number(zoneBottom.toFixed(8)),
        retest: r,
        sweep: w,
        confirm: c,
        atr: Number(aC.toFixed(8)),
        retestBars: r - e,
        sweepOffset: w - r,
        confirmOffset: c - w,
      },
    });

    const held = Math.max(1, Number(result.bars) || 1);
    const after = expired ? c + held : c + held + 1;
    nextAllowed = Math.max(after, e + cooldownBars);
  }

  return {
    trades,
    stats: { setupsSeen, droppedRetest, droppedSweep, droppedConfirm, droppedThin },
  };
}

function blockOf(entryIndex, foldFrom, blockSize) {
  const k = Math.floor((entryIndex - foldFrom) / blockSize);
  return Math.max(0, Math.min(BLOCKS - 1, k));
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const timeframe = args.timeframe === "1h" ? "1h" : "15m";
  const rule = RULES[args.rule] || RULE_V1;
  BARS_DIR = args.barsDir || null;
  const out = args.out || path.join(os.tmpdir(), `retest-sweep-lab-${timeframe}.json`);
  const instruments = market.instrumentList();
  const results = {};
  const errors = [];
  const output = {
    startedAt: new Date().toISOString(),
    rule,
    timeframe,
    holdoutCut: HOLDOUT_START_ISO,
    usdPerR: USD_PER_R,
  };

  const writeOut = () => {
    output.results = results;
    output.errors = errors;
    output.updatedAt = new Date().toISOString();
    fs.writeFileSync(path.resolve(out), JSON.stringify(output, null, 2));
  };

  for (const profile of PROFILES) {
    results[profile] = {};
    for (const symbol of SYMBOLS) {
      const inst = instruments.find((item) => item.symbol === symbol);
      if (!inst) {
        errors.push(`${symbol}: unknown symbol`);
        continue;
      }
      const started = Date.now();
      try {
        const fetched = await fetchBarsCached(inst.candleSymbol, timeframe);
        const bars = fetched.bars;
        if (!fetched.info || fetched.info.actualKnown !== true) {
          throw new Error(`series source unknown for ${inst.candleSymbol} ${timeframe} ${fetched.range}`);
        }
        if (fetched.info.fallback || fetched.info.depthFallback) {
          throw new Error(`series came from a fallback feed (${fetched.info.provider})`);
        }
        const atr = atrSeries(bars, 14);
        const costModel = costModelFor(symbol, profile);
        if (!costModel) throw new Error(`no ${profile} spread for ${symbol}`);
        const sim = walkMarket({ symbol, bars, atr, costModel, timeframe, rule });
        const foldFrom = WARMUP;
        const foldTo = bars.length;
        const blockSize = Math.floor((foldTo - foldFrom) / BLOCKS);
        if (blockSize <= 0) throw new Error(`too few ${timeframe} bars (${bars.length})`);
        const trades = sim.trades.map((t) => ({
          ...t,
          symbol,
          block: blockOf(t.entryIndex, foldFrom, blockSize),
        }));
        const values = trades.map((t) => t.r);
        const summary = summarise(values);
        const blockRows = [];
        for (let k = 0; k < BLOCKS; k++) {
          const slice = trades.filter((t) => t.block === k).map((t) => t.r);
          blockRows.push({ fold: k + 1, ...summarise(slice) });
        }
        const positiveFolds = blockRows.filter((b) => (b.expectancy || 0) > 0).length;
        const row = {
          symbol,
          timeframe,
          ...summary,
          tStat: tStat(values),
          blocks: blockRows,
          positiveFolds,
          grossExpectancy: summarise(trades.map((t) => t.grossR)).expectancy,
          avgCostR: trades.length
            ? Number((trades.reduce((a, t) => a + (Number(t.totalCostR) || 0), 0) / trades.length).toFixed(4))
            : null,
          stats: sim.stats,
          covered: candles.coverageOf(bars),
          provider: fetched.info.provider,
          providerSymbol: fetched.info.providerSymbol,
          range: fetched.range,
          costModel: {
            spread: costModel.spread,
            slippage: costModel.slippage,
            commissionPerLot: costModel.commissionPerLot,
            estimated: costModel.estimated,
            source: costModel.source,
          },
          trades,
        };
        results[profile][symbol] = row;
        log(
          `${profile.padEnd(20)} ${symbol.padEnd(7)} ${timeframe} ` +
            `n=${row.n} win=${row.winrate == null ? "n/a" : row.winrate + "%"} ` +
            `net=${row.expectancy == null ? "n/a" : row.expectancy + "R"} t=${row.tStat} ` +
            `blocks=${row.positiveFolds}/3 setups=${sim.stats.setupsSeen} ` +
            `[${Math.round((Date.now() - started) / 1000)}s]`
        );
      } catch (err) {
        errors.push(`${profile} ${symbol}: ${err.message}`);
        log(`${profile} ${symbol}: not measured — ${err.message}`);
      }
      writeOut();
    }
  }

  // Pooled gate: combine all markets' trades for each profile, folding each
  // market's own chronological thirds into the pooled block of the same number.
  const pooled = {};
  for (const profile of PROFILES) {
    const rows = results[profile];
    const all = [];
    const blocks = Array.from({ length: BLOCKS }, () => []);
    for (const symbol of SYMBOLS) {
      const row = rows[symbol];
      if (!row) continue;
      for (const t of row.trades) {
        all.push(t);
        blocks[t.block].push(t.r);
      }
    }
    const values = all.map((t) => t.r);
    const summary = summarise(values);
    const blockRows = blocks.map((vals, idx) => ({ fold: idx + 1, ...summarise(vals) }));
    const positiveFolds = blockRows.filter((b) => (b.expectancy || 0) > 0).length;
    const row = {
      ...summary,
      tStat: tStat(values),
      blocks: blockRows,
      positiveFolds,
      grossExpectancy: summarise(all.map((t) => t.grossR)).expectancy,
      avgCostR: all.length
        ? Number((all.reduce((a, t) => a + (Number(t.totalCostR) || 0), 0) / all.length).toFixed(4))
        : null,
    };
    row.reasons = gateReasons(row);
    row.pass = row.reasons.length === 0;
    pooled[profile] = row;
  }

  output.pooled = pooled;
  output.finishedAt = new Date().toISOString();
  output.errors = errors;
  fs.writeFileSync(path.resolve(out), JSON.stringify(output, null, 2));

  const fmt = (r) =>
    `n=${r.n} win=${r.winrate == null ? "n/a" : r.winrate + "%"} ` +
    `net=${r.expectancy == null ? "n/a" : r.expectancy + "R"} ` +
    `USD/trade=${r.usdPerTrade == null ? "n/a" : "$" + r.usdPerTrade} ` +
    `total=${r.totalR}R/$${r.usdTotal} t=${r.tStat} blocks=${r.positiveFolds}/3` +
    (r.pass === false ? ` fail: ${r.reasons.join("; ")}` : r.pass ? " PASS" : "");

  console.log(`\n=== Pooled gate (${timeframe}, rule ${rule.id}) ===`);
  for (const profile of PROFILES) {
    console.log(`${profile.padEnd(20)} ${fmt(pooled[profile])}`);
  }
  if (errors.length) {
    console.log(`\nErrors (${errors.length}):`);
    for (const e of errors) console.log(`  ${e}`);
  }
  console.log(`\nwrote ${path.resolve(out)}`);
}

module.exports = {
  RULES,
  RULE_V1,
  RULE_V2,
  SYMBOLS,
  PROFILES,
  BLOCKS,
  WARMUP,
  MIN_HISTORY,
  USD_PER_R,
  HOLDOUT_START_MS,
  HOLDOUT_START_ISO,
  MIN_TEST_TRADES,
  MIN_EXPECTANCY,
  MIN_TSTAT,
  MIN_POSITIVE_FOLDS,
  atrSeries,
  costModelFor,
  tStat,
  summarise,
  gateReasons,
  blockOf,
  walkMarket,
  fetchBars,
};

if (require.main === module) {
  main().catch((err) => {
    console.error(err.stack || err.message);
    process.exitCode = 1;
  });
}
