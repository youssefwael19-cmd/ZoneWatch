#!/usr/bin/env node
/**
 * Round 16: Ramy Asalya rule book test on XAUUSD.
 * Pre-registered in docs/edge-lab.md before this script was run.
 *
 * Rule set v1 (asalya-xau-v1), 15m bars:
 *   1. Sharpness leg (2..6 bars, 1.5 ATR, 0.4 ATR/bar, 0.6 progress).
 *   2. Zone from the bodies of the two candles at the turn, width 12-32 pips
 *      (1.2-3.2 USD), with at least 3 earlier body touches in the last 80 bars.
 *
 * Round 17, rule set v3 (asalya-xau-v3), pre-registered in docs/edge-lab.md:
 *   Same as v2 (zone = body of the single turn candle) with ONE change:
 *   no zone width limit at all. Everything else is unchanged.
 *   3. First touch is not an entry.
 *   4. Sweep: wick through the zone far edge and close back, within 4 bars.
 *   5. Engulfing entry at the zone, closes back outside, EMA 50 agrees, in the
 *      first two hours of the New York session.
 *   6. Stop beyond the last low/high and the zone, plus 20 pips (2.00 USD).
 *      Fixed 2R target. Hold max 7 days, then expire at 0R.
 *   7. One trade per UTC date, one open trade at a time.
 *
 * Data: pre-holdout only. Every bar at or after 2026-12-10T00:00:00Z is cut.
 * Nothing is written to the app ledger and no setting moves.
 *
 *   node scripts/asalya-lab.js --rule v1 --out /tmp/asalya-lab-v1.json
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zw-asalya-"));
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
const SYMBOL = "XAUUSD";
const PIP = 0.1; // server/pips.js: 10 cents on gold
const MIN_TEST_TRADES = 100;
const MIN_EXPECTANCY = 0.08;
const MIN_TSTAT = 2;
const MIN_POSITIVE_FOLDS = 2;
const BLOCKS = 3;
const MIN_HISTORY = 600;
const WARMUP = 60; // EMA 50 warm-up
const HOLD_BARS = 7 * 24 * 4; // 7 days of 15m bars

const RULE_V1 = Object.freeze({
  id: "asalya-xau-v1",
  timeframe: "15m",
  emaPeriod: 50,
  atrPeriod: 14,
  legMinBars: 2,
  legMaxBars: 6,
  legMinAtr: 1.5,
  legMinSpeedAtr: 0.4,
  legMinProgress: 0.6,
  zoneCandles: 2, // v1: bodies of both turn candles (s-2 and s-1)
  zoneMinPips: 12,
  zoneMaxPips: 32,
  zoneTouchLookback: 80,
  zoneMinTouches: 3,
  sweepWindowBars: 4, // t .. t+4
  confirmWindowBars: 3, // w+1 .. w+3
  bodyMinAtr: 0.5,
  stopBufferPips: 20,
  targetR: 2,
  minStopSpreads: 4,
  session: "New York",
  sessionMinutes: 120,
  holdBars: HOLD_BARS,
  breakEvenAtR: null,
});
// Rule set v2 (pre-registered in docs/edge-lab.md after seeing v1 only):
// one change — the zone is the body of the single turn candle (s-1).
const RULE_V2 = Object.freeze({
  ...RULE_V1,
  id: "asalya-xau-v2",
  zoneCandles: 1,
});
// Rule set v3 (pre-registered in docs/edge-lab.md before running, Round 17):
// same as v2, with ONE change — no zone width limit at all.
const RULE_V3 = Object.freeze({
  ...RULE_V2,
  id: "asalya-xau-v3",
  zoneMinPips: null,
  zoneMaxPips: null,
});
const RULES = { v1: RULE_V1, v2: RULE_V2, v3: RULE_V3 };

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
  return null;
}

/* ------------------------- bars and caching ------------------------- */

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

let BARS_DIR = null;
async function fetchXauBars() {
  // Shared persistent cache + deepest free history + hold-out cut in one place.
  const series = await candles.getDeepSeries("GC=F", "15m", { disk: true });
  if (!Array.isArray(series.bars) || series.bars.length < MIN_HISTORY) {
    throw new Error(`only ${series.bars ? series.bars.length : 0} 15m bars from Deriv for XAUUSD`);
  }
  return { bars: series.bars, range: series.range, info: series.info, cached: series.cached };
}

/* ------------------------- fixed stop/target resolver ------------------------- */

function resolveFixed(bars, entryIndex, trade, endIndex, costs, rule) {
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

  let stopNow = stop;
  let moved = false;
  const beR = rule.breakEvenAtR == null ? null : Number(rule.breakEvenAtR);

  for (let j = entryIndex + 1; j <= endIndex; j++) {
    const b = bars[j];
    if (!b) break;
    if (beR != null && !moved) {
      const level = buy ? entry + risk * beR : entry - risk * beR;
      const hit = buy ? Number(b.h) >= level : Number(b.l) <= level;
      if (hit) {
        stopNow = entry;
        moved = true;
      }
    }
    if (buy) {
      if (Number(b.l) <= stopNow) {
        const gapped = Number(b.o) <= stopNow;
        const base = gapped ? Number(b.o) : stopNow;
        const exit = gapped ? base - half : base - half - slippage;
        return settled("loss", exit, (base - entry) / risk, j);
      }
      if (Number(b.h) >= target) {
        return settled("win", target - half, (target - entry) / risk, j);
      }
    } else {
      if (Number(b.h) >= stopNow) {
        const gapped = Number(b.o) >= stopNow;
        const base = gapped ? Number(b.o) : stopNow;
        const exit = gapped ? base + half : base + half + slippage;
        return settled("loss", exit, (entry - base) / risk, j);
      }
      if (Number(b.l) <= target) {
        return settled("win", target + half, (entry - target) / risk, j);
      }
    }
  }
  return { outcome: "open", r: 0, grossR: 0, bars: endIndex - entryIndex };
}

/* ------------------------- zone / setup walk ------------------------- */

function inNewYorkFirstTwoHours(bar, rule) {
  const d = new Date(Number(bar.t));
  if (d.getUTCSeconds() !== 0 || d.getUTCMilliseconds() !== 0) return false;
  const mins = d.getUTCHours() * 60 + d.getUTCMinutes();
  const defs = sessions.sessionDefs(d);
  const def = defs.find((item) => item.name === rule.session);
  if (!def) return false;
  if (!def.days.includes(d.getUTCDay())) return false;
  return mins >= def.open && mins < def.open + rule.sessionMinutes;
}

function findLeg(bars, atr, e, rule) {
  const minL = rule.legMinBars;
  const maxL = Math.min(rule.legMaxBars, e - 2); // need s-2 >= 0
  const a = atr[e];
  if (!(a > 0)) return null;
  for (let L = minL; L <= maxL; L++) {
    const s = e - L + 1;
    if (s - 2 < 0) continue;
    const prevClose = Number(bars[s - 1].c);
    const closeE = Number(bars[e].c);
    const move = closeE - prevClose;
    if (!(Math.abs(move) >= rule.legMinAtr * a)) continue;
    if (Math.abs(move) / L < rule.legMinSpeedAtr * a) continue;
    let hi = -Infinity;
    let lo = Infinity;
    for (let k = s; k <= e; k++) {
      hi = Math.max(hi, Number(bars[k].h));
      lo = Math.min(lo, Number(bars[k].l));
    }
    const range = hi - lo;
    if (!(range > 0)) continue;
    if (Math.abs(move) < rule.legMinProgress * range) continue;
    const side = move > 0 ? "BUY" : "SELL";
    let withMove = 0;
    for (let k = s; k <= e; k++) {
      const b = bars[k];
      const op = Number(b.o);
      const cl = Number(b.c);
      if (side === "BUY" ? cl >= op : cl <= op) withMove += 1;
    }
    if (withMove < L - 1) continue;
    return { side, s, e, L, move, range };
  }
  return null;
}

function bodyBounds(bar) {
  const o = Number(bar.o);
  const c = Number(bar.c);
  return { low: Math.min(o, c), high: Math.max(o, c) };
}

function generateSetups(bars, atr, ema, rule) {
  const setups = [];
  const stats = {
    legs: 0,
    droppedZoneWidth: 0,
    droppedTouches: 0,
    droppedKilledBeforeTouch: 0,
    droppedNoTouch: 0,
    zonesTouched: 0,
    droppedSweep: 0,
    droppedConfirm: 0,
    candidates: 0,
  };
  const hasWidthLimit = rule.zoneMinPips != null || rule.zoneMaxPips != null;
  const minWidth = rule.zoneMinPips == null ? null : rule.zoneMinPips * PIP;
  const maxWidth = rule.zoneMaxPips == null ? null : rule.zoneMaxPips * PIP;
  const stopBuffer = rule.stopBufferPips * PIP;

  for (let e = WARMUP; e < bars.length - 3; e++) {
    const leg = findLeg(bars, atr, e, rule);
    if (!leg) continue;
    stats.legs += 1;
    const { side, s } = leg;
    const originFirst = s - rule.zoneCandles;
    const originA = bars[originFirst];
    const originB = bars[s - 1];
    const ba = bodyBounds(originA);
    const bb = bodyBounds(originB);
    const zoneLow = rule.zoneCandles === 1 ? bb.low : Math.min(ba.low, bb.low);
    const zoneHigh = rule.zoneCandles === 1 ? bb.high : Math.max(ba.high, bb.high);
    const width = zoneHigh - zoneLow;
    if (
      hasWidthLimit &&
      ((minWidth != null && width < minWidth) || (maxWidth != null && width > maxWidth))
    ) {
      stats.droppedZoneWidth += 1;
      continue;
    }

    // At least 3 earlier body touches in the 80 bars before the origin bar(s).
    let touchesBefore = 0;
    const lookStart = Math.max(0, originFirst - rule.zoneTouchLookback);
    for (let k = lookStart; k <= originFirst - 1; k++) {
      const body = bodyBounds(bars[k]);
      if (body.high >= zoneLow && body.low <= zoneHigh) touchesBefore += 1;
    }
    if (touchesBefore < rule.zoneMinTouches) {
      stats.droppedTouches += 1;
      continue;
    }

    // First touch after formation; a close through the far edge kills first.
    let t = -1;
    let dead = false;
    for (let j = e + 1; j < bars.length; j++) {
      const b = bars[j];
      const cl = Number(b.c);
      const through = side === "BUY" ? cl < zoneLow : cl > zoneHigh;
      if (through) {
        dead = true;
        break;
      }
      const touched =
        side === "BUY"
          ? Number(b.h) >= zoneLow && Number(b.l) <= zoneHigh
          : Number(b.h) >= zoneLow && Number(b.l) <= zoneHigh;
      if (touched) {
        t = j;
        break;
      }
    }
    if (dead) {
      stats.droppedKilledBeforeTouch += 1;
      continue;
    }
    if (t < 0) {
      stats.droppedNoTouch += 1;
      continue;
    }
    stats.zonesTouched += 1;

    // Sweep within t..t+4: wick through far edge, close back on the other side.
    let w = -1;
    const sweepEnd = Math.min(t + rule.sweepWindowBars - 1, bars.length - 1);
    for (let j = t; j <= sweepEnd; j++) {
      const b = bars[j];
      const lo = Number(b.l);
      const hi = Number(b.h);
      const cl = Number(b.c);
      if (side === "BUY") {
        if (cl < zoneLow) break;
        if (lo < zoneLow && cl >= zoneLow) {
          w = j;
          break;
        }
      } else {
        if (cl > zoneHigh) break;
        if (hi > zoneHigh && cl <= zoneHigh) {
          w = j;
          break;
        }
      }
    }
    if (w < 0) {
      stats.droppedSweep += 1;
      continue;
    }

    // Engulfing entry in w+1..w+3, closes back outside zone, EMA 50 agrees,
    // and the entry bar sits in the New York first-two-hour window.
    let c = -1;
    const confirmEnd = Math.min(w + rule.confirmWindowBars, bars.length - 1);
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
      const through = side === "BUY" ? cl < zoneLow : cl > zoneHigh;
      if (through) break;
      if (!inNewYorkFirstTwoHours(cur, rule)) continue;
      if (side === "BUY") {
        const bullish = cl > op;
        const engulfs = op <= prevC && cl >= prevO;
        const body = cl - op;
        if (bullish && engulfs && body >= rule.bodyMinAtr * a && cl > zoneHigh && cl > trend) {
          c = j;
          break;
        }
      } else {
        const bearish = cl < op;
        const engulfs = op >= prevC && cl <= prevO;
        const body = op - cl;
        if (bearish && engulfs && body >= rule.bodyMinAtr * a && cl < zoneLow && cl < trend) {
          c = j;
          break;
        }
      }
    }
    if (c < 0) {
      stats.droppedConfirm += 1;
      continue;
    }

    const aC = atr[c];
    const entry = Number(bars[c].c);
    let extreme = side === "BUY" ? zoneLow : zoneHigh;
    for (let j = w; j <= c; j++) {
      if (side === "BUY") extreme = Math.min(extreme, Number(bars[j].l));
      else extreme = Math.max(extreme, Number(bars[j].h));
    }
    const stop = side === "BUY" ? extreme - stopBuffer : extreme + stopBuffer;
    const risk = Math.abs(entry - stop);
    if (!(risk > 0)) continue;
    const target = side === "BUY" ? entry + risk * rule.targetR : entry - risk * rule.targetR;

    setups.push({
      symbol: SYMBOL,
      entryIndex: c,
      zoneEnd: e,
      at: new Date(bars[c].t).toISOString(),
      date: new Date(bars[c].t).toISOString().slice(0, 10),
      side,
      session: rule.session,
      entry: Number(entry.toFixed(8)),
      stop: Number(stop.toFixed(8)),
      target: Number(target.toFixed(8)),
      risk: Number(risk.toFixed(8)),
      setup: {
        legStart: s,
        legEnd: e,
        legBars: leg.L,
        legMove: Number(leg.move.toFixed(8)),
        legRange: Number(leg.range.toFixed(8)),
        zoneLow: Number(zoneLow.toFixed(8)),
        zoneHigh: Number(zoneHigh.toFixed(8)),
        zoneWidthPips: Number((width / PIP).toFixed(1)),
        touchesBefore,
        firstTouch: t,
        firstTouchAt: new Date(bars[t].t).toISOString(),
        sweep: w,
        sweepAt: new Date(bars[w].t).toISOString(),
        sweepLow: Number(bars[w].l),
        sweepHigh: Number(bars[w].h),
        confirm: c,
        confirmAt: new Date(bars[c].t).toISOString(),
        ema50: Number(ema[c].toFixed(8)),
        atr: Number(aC.toFixed(8)),
        body: Number(Math.abs(Number(bars[c].c) - Number(bars[c].o)).toFixed(8)),
        origin1At: rule.zoneCandles === 2 ? new Date(originA.t).toISOString() : null,
        origin1O: rule.zoneCandles === 2 ? Number(originA.o) : null,
        origin1C: rule.zoneCandles === 2 ? Number(originA.c) : null,
        origin2At: new Date(originB.t).toISOString(),
        origin2O: Number(originB.o),
        origin2C: Number(originB.c),
      },
    });
    stats.candidates += 1;
  }
  return { setups, stats };
}

function selectAndResolve(setups, bars, costModel, rule) {
  const sorted = setups.slice().sort((a, b) => a.entryIndex - b.entryIndex || a.zoneEnd - b.zoneEnd);
  const trades = [];
  const usedDates = new Set();
  let openUntil = -1;
  let skippedOpen = 0;
  let skippedDate = 0;
  let skippedThin = 0;

  for (const s of sorted) {
    if (s.entryIndex <= openUntil) {
      skippedOpen += 1;
      continue;
    }
    if (usedDates.has(s.date)) {
      skippedDate += 1;
      continue;
    }
    if (s.risk < rule.minStopSpreads * costModel.spread) {
      skippedThin += 1;
      continue;
    }
    const endIndex = Math.min(s.entryIndex + rule.holdBars, bars.length - 1);
    const result = resolveFixed(bars, s.entryIndex, s, endIndex, costModel, rule);
    const expired = result.outcome === "open";
    const spreadR = Number((Number(costModel.spread) / s.risk).toFixed(4));
    const trade = {
      ...s,
      block: 0,
      outcome: expired ? "expired" : result.outcome,
      r: expired ? 0 : result.r,
      grossR: expired ? 0 : result.grossR,
      barsHeld: result.bars,
      spreadR,
      commissionR: 0,
      totalCostR: spreadR,
    };
    trades.push(trade);
    usedDates.add(s.date);
    openUntil = expired ? s.entryIndex + rule.holdBars : s.entryIndex + result.bars;
  }
  return { trades, stats: { skippedOpen, skippedDate, skippedThin } };
}

function blockOf(entryIndex, foldFrom, blockSize) {
  const k = Math.floor((entryIndex - foldFrom) / blockSize);
  return Math.max(0, Math.min(BLOCKS - 1, k));
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const rule = RULES[args.rule] || RULE_V1;
  if (args.barsDir) BARS_DIR = args.barsDir;
  const out = args.out || path.join(os.tmpdir(), `asalya-lab-${rule.id}.json`);
  const inst = market.instrumentList().find((item) => item.symbol === SYMBOL);
  if (!inst) throw new Error("XAUUSD not found in market list");

  const output = {
    startedAt: new Date().toISOString(),
    rule,
    holdoutCut: HOLDOUT_START_ISO,
    usdPerR: USD_PER_R,
    results: {},
    errors: [],
  };
  const writeOut = () => {
    output.updatedAt = new Date().toISOString();
    fs.writeFileSync(path.resolve(out), JSON.stringify(output, null, 2));
  };

  const started = Date.now();
  const fetched = await fetchXauBars();
  const bars = fetched.bars;
  if (!fetched.info || fetched.info.actualKnown !== true) {
    throw new Error(`series source unknown for ${inst.candleSymbol} ${rule.timeframe} ${fetched.range}`);
  }
  if (fetched.info.fallback || fetched.info.depthFallback) {
    throw new Error(`series came from a fallback feed (${fetched.info.provider})`);
  }
  const atr = atrSeries(bars, rule.atrPeriod);
  const ema = emaSeries(bars.map((b) => b.c), rule.emaPeriod);
  const generated = generateSetups(bars, atr, ema, rule);
  log(
    `bars=${bars.length} ${new Date(bars[0].t).toISOString()} -> ${new Date(bars[bars.length - 1].t).toISOString()} ` +
      `legs=${generated.stats.legs} candidates=${generated.stats.candidates} [${Math.round((Date.now() - started) / 1000)}s]`
  );

  const foldFrom = WARMUP;
  const foldTo = bars.length;
  const blockSize = Math.floor((foldTo - foldFrom) / BLOCKS);
  if (blockSize <= 0) throw new Error(`too few 15m bars (${bars.length})`);
  const blocksDef = Array.from({ length: BLOCKS }, (_, k) => ({
    block: k + 1,
    fromIndex: foldFrom + k * blockSize,
    toIndex: k === BLOCKS - 1 ? foldTo : foldFrom + (k + 1) * blockSize,
    from: new Date(bars[foldFrom + k * blockSize].t).toISOString(),
    to: new Date(bars[k === BLOCKS - 1 ? foldTo - 1 : foldFrom + (k + 1) * blockSize - 1].t).toISOString(),
  }));

  for (const profile of PROFILES) {
    const costModel = costModelFor(SYMBOL, profile);
    if (!costModel) throw new Error(`no ${profile} spread for ${SYMBOL}`);
    const selected = selectAndResolve(generated.setups, bars, costModel, rule);
    const trades = selected.trades.map((t) => ({
      ...t,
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
      symbol: SYMBOL,
      timeframe: rule.timeframe,
      ...summary,
      tStat: tStat(values),
      blocks: blockRows,
      positiveFolds,
      grossExpectancy: summarise(trades.map((t) => t.grossR)).expectancy,
      avgCostR: trades.length
        ? Number((trades.reduce((a, t) => a + (Number(t.totalCostR) || 0), 0) / trades.length).toFixed(4))
        : null,
      stats: { ...generated.stats, ...selected.stats },
      covered: candles.coverageOf(bars),
      provider: fetched.info.provider,
      providerSymbol: fetched.info.providerSymbol,
      range: fetched.range,
      blocksDef,
      costModel: {
        spread: costModel.spread,
        slippage: costModel.slippage,
        commissionPerLot: costModel.commissionPerLot,
        estimated: costModel.estimated,
        source: costModel.source,
      },
      trades,
    };
    row.reasons = gateReasons(row);
    row.pass = row.reasons.length === 0;
    output.results[profile] = row;
    log(
      `${profile.padEnd(20)} ${SYMBOL} n=${row.n} win=${row.winrate == null ? "n/a" : row.winrate + "%"} ` +
        `net=${row.expectancy == null ? "n/a" : row.expectancy + "R"} t=${row.tStat} blocks=${row.positiveFolds}/3`
    );
  }

  output.finishedAt = new Date().toISOString();
  writeOut();

  const fmt = (r) =>
    `n=${r.n} win=${r.winrate == null ? "n/a" : r.winrate + "%"} net=${r.expectancy == null ? "n/a" : r.expectancy + "R"} ` +
    `USD/trade=${r.usdPerTrade == null ? "n/a" : "$" + r.usdPerTrade} total=${r.totalR}R/$${r.usdTotal} ` +
    `t=${r.tStat} blocks=${r.positiveFolds}/3 gross=${r.grossExpectancy}R cost=${r.avgCostR}R`;
  console.log(`\n=== Pooled gate (${rule.timeframe}, rule ${rule.id}, ${SYMBOL}) ===`);
  for (const profile of PROFILES) {
    const r = output.results[profile];
    console.log(`${profile.padEnd(20)} ${fmt(r)} ${r.pass ? "PASS" : "fail: " + r.reasons.join("; ")}`);
    console.log(
      `  blocks: ${r.blocks
        .map((b) => `B${b.fold} n=${b.n} net=${b.expectancy == null ? "n/a" : b.expectancy + "R"} total=${b.totalR}R`)
        .join(" | ")}`
    );
  }
  console.log(`\nwrote ${path.resolve(out)}`);
}

module.exports = {
  RULES,
  RULE_V1,
  RULE_V2,
  RULE_V3,
  SYMBOL,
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
  generateSetups,
  selectAndResolve,
  fetchXauBars,
};

if (require.main === module) {
  main().catch((err) => {
    console.error(err.stack || err.message);
    process.exitCode = 1;
  });
}
