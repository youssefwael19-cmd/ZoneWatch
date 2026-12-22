#!/usr/bin/env node
/**
 * Round 15: session opening-range breakout with pullback and engulfing
 * confirmation (Youssef's strategy video). Pre-registered in docs/edge-lab.md
 * before this script was run.
 *
 * Rule set v1 (session-orb-v1), 15m bars:
 *   1. London and New York sessions from the app's own calendar (UTC + DST).
 *      The first 15m candle of the session sets the range (its high and low).
 *   2. Breakout: first later bar whose close is above the range high (long)
 *      or below the range low (short).
 *   3. Pullback (sweep): first later bar whose close is back inside the range.
 *   4. Confirmation: first bar in w+1..w+3 that is a strong engulfing candle
 *      (body >= 0.50 x ATR(14), engulfs the previous body), closes back beyond
 *      the range edge in the breakout direction, and agrees with EMA 50.
 *   5. Entry at that close. Stop below the last low / above the last high
 *      (+/- 0.10 x ATR(14)). Target 2R. Fixed stop and target, flat at session
 *      close. One trade per session per market.
 *
 * Data: pre-holdout only. Every bar at or after 2026-12-10T00:00:00Z is cut
 * before the lab sees it. The sealed hold-out is never read. Nothing is
 * written to the app ledger and no setting moves.
 *
 *   node scripts/session-orb-lab.js --out /tmp/session-orb-lab-v1.json
 *   node scripts/session-orb-lab.js --rule v2 --out /tmp/session-orb-lab-v2.json
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zw-session-orb-"));
process.env.STATE_DIR = dir;
process.env.CANDLE_PROVIDER = "auto";
process.env.CANDLE_HOLDOUT_CUT = process.env.CANDLE_HOLDOUT_CUT || "2026-12-10T00:00:00Z";
process.env.CANDLE_DISK_CACHE = "1";
process.env.CANDLE_CACHE_DIR = process.env.CANDLE_CACHE_DIR || path.join(__dirname, "..", ".candle-cache");
require("../server/stateDir").prepare({ dir, root: dir });

const brokerProfiles = require("../server/brokerprofiles");
const market = require("../server/market");
const candles = require("../server/candles");
const sessions = require("../server/sessions");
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
const WARMUP = 60; // EMA 50 warm-up

const RULE_V1 = Object.freeze({
  id: "session-orb-v1",
  timeframe: "15m",
  emaPeriod: 50,
  atrPeriod: 14,
  bodyMinAtr: 0.5,
  confirmWindowBars: 3, // w+1 .. w+3
  stopBufferAtr: 0.1,
  targetR: 2,
  minStopSpreads: 4,
  sessions: ["London", "New York"],
});
// Rule set v2 (pre-registered in docs/edge-lab.md before running): stronger
// engulfing body (0.80 ATR), faster confirmation (w+1..w+2), and the breakout
// bar must also agree with EMA 50.
const RULE_V2 = Object.freeze({
  ...RULE_V1,
  id: "session-orb-v2",
  bodyMinAtr: 0.8,
  confirmWindowBars: 2,
  trendAtBreakout: true,
});
const RULES = { v1: RULE_V1, v2: RULE_V2 };

const LIVE_FALLBACK_COST = { NASDAQ: { spread: 1.5, slippage: 0.375 } };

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

function emaSeries(closes, period) {
  const k = 2 / (period + 1);
  const out = new Array(closes.length).fill(null);
  if (!closes.length) return out;
  out[0] = Number(closes[0]);
  for (let i = 1; i < closes.length; i++) {
    out[i] = Number(closes[i]) * k + out[i - 1] * (1 - k);
  }
  return out;
}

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

/* ------------------------- bars and caching ------------------------- */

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
        // Drop page-boundary partial bars (epoch not on the 15m grid).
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
  return [...byTime.values()]
    .sort((a, b) => a.t - b.t)
    .filter((b) => b.t >= cutoff && b.t < HOLDOUT_START_MS);
}

async function fetchBars(candleSymbol, timeframe) {
  // Shared persistent cache + deepest free history + hold-out cut in one place.
  const series = await candles.getDeepSeries(candleSymbol, timeframe, { disk: true });
  if (!Array.isArray(series.bars) || series.bars.length < MIN_HISTORY) {
    throw new Error(`only ${series.bars ? series.bars.length : 0} ${timeframe} bars for ${candleSymbol}`);
  }
  return { bars: series.bars, range: series.range, info: series.info, cached: series.cached };
}

const barsCache = new Map();
let BARS_DIR = null;
async function fetchBarsCached(candleSymbol, timeframe) {
  const key = `${timeframe}|${candleSymbol}`;
  if (!barsCache.has(key)) {
    barsCache.set(
      key,
      (async () => {
        const span = timeframe === "1h" ? 3600000 : 900000;
        if (BARS_DIR) {
          const file = path.join(BARS_DIR, `${timeframe}-${candleSymbol.replace(/[^A-Za-z0-9]/g, "_")}.json`);
          try {
            if (fs.existsSync(file)) {
              const saved = JSON.parse(fs.readFileSync(file, "utf-8"));
              if (Array.isArray(saved.bars)) {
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

/* ------------------------- fixed stop/target resolver ------------------------- */

/**
 * Resolve one trade with a fixed stop and target, using the same cost model as
 * strategies.resolve: half-spread entry and exit, adverse slippage on entry and
 * on a stop (capped at a quarter of the risk), commission in R, gap fills at
 * the bar's open. If a bar touches both stop and target, the stop is assumed
 * first. If neither is hit by `endIndex`, the trade closes at that bar's close.
 */
function resolveFixed(bars, entryIndex, trade, endIndex, costs) {
  const entry = Number(trade.entry);
  const stop = Number(trade.stop);
  const target = Number(trade.target);
  const risk = Math.abs(entry - stop);
  if (!(risk > 0)) return { outcome: "open", r: 0, grossR: 0, bars: 0 };
  const buy = trade.side === "BUY";
  const spread = costs ? Math.max(0, Number(costs.spread) || 0) : 0;
  const half = spread / 2;
  const slippage = Math.min(costs ? Math.max(0, Number(costs.slippage) || 0) : 0, risk * 0.25);
  const perUnit = costs ? Number(costs.valuePerUnit) : 0;
  const commission = costs ? Number(costs.commissionPerLot) : 0;
  const commissionR = commission > 0 && perUnit > 0 ? commission / (risk * perUnit) : 0;
  const entryFill = buy ? entry + half + slippage : entry - half - slippage;

  const settled = (outcome, exit, priceR, j) => ({
    outcome,
    r: Number((((buy ? exit - entryFill : entryFill - exit) / risk) - commissionR).toFixed(3)),
    grossR: Number(priceR.toFixed(3)),
    bars: j - entryIndex,
  });

  for (let j = entryIndex + 1; j <= endIndex; j++) {
    const b = bars[j];
    if (!b) break;
    if (buy) {
      if (Number(b.l) <= stop) {
        const gapped = Number(b.o) <= stop;
        const base = gapped ? Number(b.o) : stop;
        const exit = gapped ? base - half : base - half - slippage;
        return settled("loss", exit, (base - entry) / risk, j);
      }
      if (Number(b.h) >= target) {
        return settled("win", target - half, (target - entry) / risk, j);
      }
    } else {
      if (Number(b.h) >= stop) {
        const gapped = Number(b.o) >= stop;
        const base = gapped ? Number(b.o) : stop;
        const exit = gapped ? base + half : base + half + slippage;
        return settled("loss", exit, (entry - base) / risk, j);
      }
      if (Number(b.l) <= target) {
        return settled("win", target + half, (entry - target) / risk, j);
      }
    }
  }
  // Still open at the session's last bar: close at that bar's close.
  const last = bars[endIndex];
  if (!last) return { outcome: "open", r: 0, grossR: 0, bars: 0 };
  const close = Number(last.c);
  const exit = buy ? close - half : close + half;
  return settled("close", exit, (buy ? close - entry : entry - close) / risk, endIndex);
}

/* ------------------------- session ORB walk ------------------------- */

function isSessionOpenBar(bar, rule) {
  const d = new Date(Number(bar.t));
  if (d.getUTCSeconds() !== 0 || d.getUTCMilliseconds() !== 0) return null;
  const mins = d.getUTCHours() * 60 + d.getUTCMinutes();
  const defs = sessions.sessionDefs(d);
  for (const def of defs) {
    if (!rule.sessions.includes(def.name)) continue;
    if (!def.days.includes(d.getUTCDay())) continue;
    if (def.open === mins) return def;
  }
  return null;
}

function walkMarket({ symbol, bars, atr, ema, costModel, rule }) {
  const trades = [];
  let sessionsSeen = 0;
  let noBreakout = 0;
  let noPullback = 0;
  let noConfirm = 0;
  let droppedThin = 0;
  let droppedTrend = 0;

  for (let oi = WARMUP; oi < bars.length - 3; oi++) {
    const def = isSessionOpenBar(bars[oi], rule);
    if (!def) continue;
    sessionsSeen += 1;

    const d = new Date(Number(bars[oi].t));
    const dayStart = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
    const closeMins = sessions.sessionCloseMinutes(def, d);
    const endMs = dayStart + closeMins * 60000;
    let endIdx = oi;
    while (endIdx + 1 < bars.length && Number(bars[endIdx + 1].t) < endMs) {
      endIdx += 1;
    }
    if (endIdx - oi < 3) continue;

    const rangeHigh = Number(bars[oi].h);
    const rangeLow = Number(bars[oi].l);
    if (!(rangeHigh > rangeLow)) continue;

    // 2. Breakout: first later close beyond the range (leave two bars for w and e).
    let b = -1;
    let side = null;
    for (let j = oi + 1; j <= endIdx - 2; j++) {
      const cl = Number(bars[j].c);
      if (cl > rangeHigh) {
        b = j;
        side = "BUY";
        break;
      }
      if (cl < rangeLow) {
        b = j;
        side = "SELL";
        break;
      }
    }
    if (b < 0) {
      noBreakout += 1;
      continue;
    }
    if (rule.trendAtBreakout) {
      const trendB = ema[b];
      const closeB = Number(bars[b].c);
      const agrees = trendB == null ? false : side === "BUY" ? closeB > trendB : closeB < trendB;
      if (!agrees) {
        droppedTrend += 1;
        continue;
      }
    }

    // 3. Pullback / sweep: first later close back inside the range.
    let w = -1;
    for (let j = b + 1; j <= endIdx - 1; j++) {
      const cl = Number(bars[j].c);
      if (cl >= rangeLow && cl <= rangeHigh) {
        w = j;
        break;
      }
    }
    if (w < 0) {
      noPullback += 1;
      continue;
    }

    // 4. Confirmation: strong engulfing bar in w+1..w+3, back beyond the range
    // edge and with the EMA 50 trend.
    let e = -1;
    const confirmEnd = Math.min(w + rule.confirmWindowBars, endIdx - 1);
    for (let j = w + 1; j <= confirmEnd; j++) {
      const cur = bars[j];
      const prev = bars[j - 1];
      const op = Number(cur.o);
      const cl = Number(cur.c);
      const prevO = Number(prev.o);
      const prevC = Number(prev.c);
      const a = atr[j];
      const trend = ema[j];
      if (!(a > 0) || trend == null) continue;
      if (side === "BUY") {
        const bullish = cl > op;
        const engulfs = op <= prevC && cl >= prevO;
        const strong = cl - op >= rule.bodyMinAtr * a;
        const beyond = cl > rangeHigh;
        const withTrend = cl > trend;
        if (bullish && engulfs && strong && beyond && withTrend) {
          e = j;
          break;
        }
      } else {
        const bearish = cl < op;
        const engulfs = op >= prevC && cl <= prevO;
        const strong = op - cl >= rule.bodyMinAtr * a;
        const beyond = cl < rangeLow;
        const withTrend = cl < trend;
        if (bearish && engulfs && strong && beyond && withTrend) {
          e = j;
          break;
        }
      }
    }
    if (e < 0) {
      // The pullback may also fail the EMA trend filter; recorded as no confirm.
      noConfirm += 1;
      continue;
    }

    // 5. Stop, target, exit.
    const aE = atr[e];
    if (!(aE > 0)) continue;
    const entry = Number(bars[e].c);
    let extreme = side === "BUY" ? Infinity : -Infinity;
    for (let j = b + 1; j <= e; j++) {
      if (side === "BUY") extreme = Math.min(extreme, Number(bars[j].l));
      else extreme = Math.max(extreme, Number(bars[j].h));
    }
    const stop =
      side === "BUY" ? extreme - rule.stopBufferAtr * aE : extreme + rule.stopBufferAtr * aE;
    const risk = Math.abs(entry - stop);
    if (!(risk > 0)) continue;
    if (risk < rule.minStopSpreads * costModel.spread) {
      droppedThin += 1;
      continue;
    }
    const target = side === "BUY" ? entry + risk * rule.targetR : entry - risk * rule.targetR;

    const result = resolveFixed(bars, e, { side, entry, stop, target }, endIdx, costModel);
    if (result.outcome === "open") continue;
    const spreadR = Number((Number(costModel.spread) / risk).toFixed(4));
    trades.push({
      entryIndex: e,
      at: new Date(bars[e].t).toISOString(),
      side,
      session: def.name,
      entry: Number(entry.toFixed(8)),
      stop: Number(stop.toFixed(8)),
      target: Number(target.toFixed(8)),
      risk: Number(risk.toFixed(8)),
      outcome: result.outcome,
      r: result.r,
      grossR: result.grossR,
      bars: result.bars,
      spreadR,
      commissionR: 0,
      totalCostR: spreadR,
      setup: {
        session: def.name,
        sessionOpen: new Date(bars[oi].t).toISOString(),
        sessionEnd: new Date(bars[endIdx].t).toISOString(),
        rangeHigh: Number(rangeHigh.toFixed(8)),
        rangeLow: Number(rangeLow.toFixed(8)),
        breakout: b,
        pullback: w,
        confirm: e,
        breakoutAt: new Date(bars[b].t).toISOString(),
        pullbackAt: new Date(bars[w].t).toISOString(),
        confirmAt: new Date(bars[e].t).toISOString(),
        ema50: Number(ema[e].toFixed(8)),
        atr: Number(aE.toFixed(8)),
        body: Number(Math.abs(Number(bars[e].c) - Number(bars[e].o)).toFixed(8)),
      },
    });
  }

  return {
    trades,
    stats: { sessionsSeen, noBreakout, noPullback, noConfirm, droppedThin, droppedTrend },
  };
}

function blockOf(entryIndex, foldFrom, blockSize) {
  const k = Math.floor((entryIndex - foldFrom) / blockSize);
  return Math.max(0, Math.min(BLOCKS - 1, k));
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const rule = RULES[args.rule] || RULE_V1;
  if (args.barsDir) BARS_DIR = args.barsDir;
  const out = args.out || path.join(os.tmpdir(), `session-orb-lab-${rule.id}.json`);
  const instruments = market.instrumentList();
  const results = {};
  const errors = [];
  const output = {
    startedAt: new Date().toISOString(),
    rule,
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
        const fetched = await fetchBarsCached(inst.candleSymbol, rule.timeframe);
        const bars = fetched.bars;
        if (!fetched.info || fetched.info.actualKnown !== true) {
          throw new Error(`series source unknown for ${inst.candleSymbol} ${rule.timeframe} ${fetched.range}`);
        }
        if (fetched.info.fallback || fetched.info.depthFallback) {
          throw new Error(`series came from a fallback feed (${fetched.info.provider})`);
        }
        const atr = atrSeries(bars, rule.atrPeriod);
        const ema = emaSeries(bars.map((b) => b.c), rule.emaPeriod);
        const costModel = costModelFor(symbol, profile);
        if (!costModel) throw new Error(`no ${profile} spread for ${symbol}`);
        const sim = walkMarket({ symbol, bars, atr, ema, costModel, rule });
        const foldFrom = WARMUP;
        const foldTo = bars.length;
        const blockSize = Math.floor((foldTo - foldFrom) / BLOCKS);
        if (blockSize <= 0) throw new Error(`too few ${rule.timeframe} bars (${bars.length})`);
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
          timeframe: rule.timeframe,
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
          `${profile.padEnd(20)} ${symbol.padEnd(7)} ${rule.timeframe} ` +
            `n=${row.n} win=${row.winrate == null ? "n/a" : row.winrate + "%"} ` +
            `net=${row.expectancy == null ? "n/a" : row.expectancy + "R"} t=${row.tStat} ` +
            `blocks=${row.positiveFolds}/3 sessions=${sim.stats.sessionsSeen} ` +
            `[${Math.round((Date.now() - started) / 1000)}s]`
        );
      } catch (err) {
        errors.push(`${profile} ${symbol}: ${err.message}`);
        log(`${profile} ${symbol}: not measured — ${err.message}`);
      }
      writeOut();
    }
  }

  const pooled = {};
  const sessionSplit = {};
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

    sessionSplit[profile] = {};
    for (const name of rule.sessions) {
      const vals = all.filter((t) => t.session === name).map((t) => t.r);
      sessionSplit[profile][name] = { ...summarise(vals), tStat: tStat(vals) };
    }
    sessionSplit[profile].buy = { ...summarise(all.filter((t) => t.side === "BUY").map((t) => t.r)) };
    sessionSplit[profile].sell = { ...summarise(all.filter((t) => t.side === "SELL").map((t) => t.r)) };
  }

  output.pooled = pooled;
  output.sessionSplit = sessionSplit;
  output.finishedAt = new Date().toISOString();
  output.errors = errors;
  fs.writeFileSync(path.resolve(out), JSON.stringify(output, null, 2));

  const fmt = (r) =>
    `n=${r.n} win=${r.winrate == null ? "n/a" : r.winrate + "%"} ` +
    `net=${r.expectancy == null ? "n/a" : r.expectancy + "R"} ` +
    `USD/trade=${r.usdPerTrade == null ? "n/a" : "$" + r.usdPerTrade} ` +
    `total=${r.totalR}R/$${r.usdTotal} t=${r.tStat} blocks=${r.positiveFolds}/3` +
    (r.pass === false ? ` fail: ${r.reasons.join("; ")}` : r.pass ? " PASS" : "");

  console.log(`\n=== Pooled gate (${rule.timeframe}, rule ${rule.id}) ===`);
  for (const profile of PROFILES) {
    console.log(`${profile.padEnd(20)} ${fmt(pooled[profile])}`);
  }
  console.log("\n=== Session split (information only) ===");
  for (const profile of PROFILES) {
    for (const name of rule.sessions) {
      console.log(`${profile.padEnd(20)} ${name.padEnd(9)} ${fmt(sessionSplit[profile][name])}`);
    }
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
  emaSeries,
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
