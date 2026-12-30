/**
 * Forward shadow run for Round 45: 4h XAUUSD strict pullback with a fixed
 * 2x ATR trailing exit (the rule that passed the Round 44 pre-registered check).
 *
 * Log only. This module never places an order, never calls the broker, never
 * posts to Discord, never writes the live journal or signals tracker, and never
 * reads or changes live settings. It stores its own state in shadow-r45.json.
 *
 * Rule fixed from the Round 44 pre-registration:
 *   - XAUUSD 4h bars (UTC buckets), one open shadow trade at a time.
 *   - Entry, long: close > SMA(200), prior close > EMA(20), bar low <= EMA(20),
 *     close > EMA(20), close > prior bar high. Short is the mirror.
 *   - Entry at the next bar open after the signal bar closes.
 *   - Initial stop 2.0 x ATR(14) at the signal bar, with a fixed 4 x spread
 *     floor of 0.88 USD/oz (4 x 0.22).
 *   - No fixed target. The stop trails 2.0 x ATR(14) at the signal bar (same
 *     0.88 floor) behind the highest close since entry for a long (lowest close
 *     for a short), applied from the next bar.
 *   - Time exit at the close of the 20th bar after entry.
 *   - Exness Standard costs: spread 0.22 USD/oz, slippage 0.055 USD/oz,
 *     commission 0. Half spread plus adverse slippage on entry and non-gap stop
 *     exits; half spread on gap stop, target and time exits.
 *
 * It processes only closed live-feed 4h bars that close after it starts. It
 * does not backfill earlier bars. Read the state at GET /api/shadow-r45, the
 * page /shadow-r45, or the state folder file shadow-r45.json.
 */

const fs = require("fs");
const stateDir = require("./stateDir");
const { writeJson } = require("./atomicWrite");

const FILE_NAME = "shadow-r45.json";
const SYMBOL = "XAUUSD";
const TIMEFRAME = "4h";
const BAR_MS = 4 * 60 * 60 * 1000;
const MAX_HOLD_BARS = 20;
const MAX_ROWS = 1000;

const EXNESS_STANDARD = {
  spread: 0.22,
  slippage: 0.055,
  commissionPerLot: 0,
  floorSpread: 0.22,
  valuePerUnit: 100,
};
const STOP_ATR = 2.0;
const TRAIL_ATR = 2.0;
const MIN_STOP_SPREADS = 4;
const FLOOR = MIN_STOP_SPREADS * EXNESS_STANDARD.floorSpread; // 0.88
const SMA_PERIOD = 200;
const EMA_PERIOD = 20;
const ATR_PERIOD = 14;

const RULE = {
  id: "shadow-r45-gold-4h-pullback-strict-trailing",
  symbol: SYMBOL,
  timeframe: TIMEFRAME,
  entry:
    "strict pullback: close beyond SMA(200) side, prior close on trend side of EMA(20), bar touches EMA(20), close beyond EMA(20) and prior bar high/low",
  exit:
    "initial stop 2.0 x ATR(14) with 0.88 floor; trail 2.0 x ATR(14) with same floor behind best close since entry; no target; 20-bar time exit",
  oneOpenTradeAtATime: true,
  costs: {
    broker: "exness-standard",
    spread: EXNESS_STANDARD.spread,
    slippage: EXNESS_STANDARD.slippage,
    commissionPerLot: EXNESS_STANDARD.commissionPerLot,
    stopFloor: FLOOR,
  },
  sampleNeeded: {
    expectedTradesPerYear: 28,
    gateTrades: 100,
    estimatedMonths: 43,
    passRule:
      "100+ closed shadow trades, net above +0.08R per trade after Exness Standard costs, t-stat 2.0 or more, and 2 of 3 chronological blocks positive",
  },
};

function stateFile() {
  return stateDir.file(FILE_NAME);
}

function fresh() {
  return {
    type: "shadow-r45",
    version: 1,
    rule: RULE,
    startedAt: null,
    startedAtMs: null,
    lastProcessedBarT: null,
    lastProcessedBarAt: null,
    lastCycleAt: null,
    barsSeen: 0,
    skipSignalBarT: null,
    open: [],
    closed: [],
  };
}

function load() {
  try {
    const raw = fs.readFileSync(stateFile(), "utf-8").trim();
    if (!raw) return fresh();
    const parsed = JSON.parse(raw);
    if (!parsed || parsed.type !== "shadow-r45") return fresh();
    return {
      ...fresh(),
      ...parsed,
      rule: RULE,
      open: Array.isArray(parsed.open) ? parsed.open : [],
      closed: Array.isArray(parsed.closed) ? parsed.closed : [],
    };
  } catch {
    return fresh();
  }
}

function save(state) {
  try {
    writeJson(stateFile(), state, 2);
  } catch (err) {
    console.error("shadow-r45 save:", err.message);
  }
}

function round(value, places = 6) {
  return Number(Number(value).toFixed(places));
}

function smaSeries(values, period) {
  const out = new Array(values.length).fill(null);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += Number(values[i]);
    if (i >= period) sum -= Number(values[i - period]);
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

function emaSeries(values, period) {
  const out = new Array(values.length).fill(null);
  if (!values.length) return out;
  const k = 2 / (period + 1);
  let ema = Number(values[0]);
  out[0] = ema;
  for (let i = 1; i < values.length; i++) {
    ema = Number(values[i]) * k + ema * (1 - k);
    out[i] = ema;
  }
  return out;
}

/** Same ATR(14) arithmetic as the Round 43/44 lab. */
function atrSeries(bars, period = ATR_PERIOD) {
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

function indicators(bars) {
  const closes = bars.map((b) => Number(b.c));
  return {
    closes,
    sma: smaSeries(closes, SMA_PERIOD),
    ema: emaSeries(closes, EMA_PERIOD),
    atr: atrSeries(bars, ATR_PERIOD),
  };
}

/** Evaluate the strict pullback setup on closed bar index i. */
function evaluateSetup(bars, i, ind) {
  if (i < Math.max(210, SMA_PERIOD, EMA_PERIOD + 1)) return null;
  const sma = ind.sma[i];
  const ema = ind.ema[i];
  const emaPrev = ind.ema[i - 1];
  const a = ind.atr[i];
  if (!Number.isFinite(sma) || !Number.isFinite(ema) || !Number.isFinite(emaPrev) || !(a > 0)) {
    return null;
  }
  const cur = bars[i];
  const prev = bars[i - 1];
  if (!cur || !prev) return null;
  const c = Number(cur.c);
  const cPrev = Number(prev.c);
  const long =
    c > sma &&
    cPrev > emaPrev &&
    Number(cur.l) <= ema &&
    c > ema &&
    c > Number(prev.h);
  const short =
    c < sma &&
    cPrev < emaPrev &&
    Number(cur.h) >= ema &&
    c < ema &&
    c < Number(prev.l);
  const side = long ? "BUY" : short ? "SELL" : null;
  if (!side) return null;
  const risk = Math.max(STOP_ATR * a, FLOOR);
  const trailDistance = Math.max(TRAIL_ATR * a, FLOOR);
  if (!(risk > 0)) return null;
  return {
    side,
    atr: round(a),
    risk: round(risk),
    trailDistance: round(trailDistance),
    floor: FLOOR,
  };
}

function newPendingTrade(setup, bar) {
  const barT = Number(bar.t);
  return {
    id: `shadow-r45-${barT}-${setup.side}`,
    symbol: SYMBOL,
    timeframe: TIMEFRAME,
    status: "pending-entry",
    side: setup.side,
    signalBarT: barT,
    signalBarAt: new Date(barT).toISOString(),
    signalBarCloseAt: new Date(barT + BAR_MS).toISOString(),
    signalClose: round(bar.c),
    atr: setup.atr,
    stopAtr: STOP_ATR,
    trailAtr: TRAIL_ATR,
    risk: setup.risk,
    trailDistance: setup.trailDistance,
    floor: setup.floor,
    entryAt: null,
    entry: null,
    entryFill: null,
    initialStop: null,
    stop: null,
    bestClose: null,
    barsHeld: 0,
    trail: [],
    exitAt: null,
    exit: null,
    exitRaw: null,
    exitReason: null,
    outcome: null,
    grossR: null,
    costR: null,
    netR: null,
    r: null,
    createdAt: new Date(barT + BAR_MS).toISOString(),
  };
}

function closeTrade(state, trade, bar, exitFill, grossExit, exitReason) {
  const buy = trade.side === "BUY";
  const entry = Number(trade.entry);
  const entryFill = Number(trade.entryFill);
  const risk = Number(trade.risk);
  const priceR = round((buy ? exitFill - entryFill : entryFill - exitFill) / risk, 3);
  const grossR = round((buy ? grossExit - entry : entry - grossExit) / risk, 3);
  const commissionPerLot = Number(EXNESS_STANDARD.commissionPerLot) || 0;
  const valuePerUnit = Number(EXNESS_STANDARD.valuePerUnit) || 1;
  const commissionR = commissionPerLot > 0 ? commissionPerLot / (risk * valuePerUnit) : 0;
  const netR = round(priceR - commissionR, 3);
  trade.status = "closed";
  trade.exitAt = new Date(Number(bar.t) + BAR_MS).toISOString();
  trade.exitBarT = Number(bar.t);
  trade.exit = round(exitFill);
  trade.exitRaw = round(grossExit);
  trade.exitReason = exitReason;
  trade.outcome = netR > 0 ? "win" : netR < 0 ? "loss" : "breakeven";
  trade.grossR = grossR;
  trade.costR = round(grossR - netR, 4);
  trade.netR = netR;
  trade.r = netR;
  trade.closedAt = trade.exitAt;
  state.closed.push(trade);
  if (state.closed.length > MAX_ROWS) state.closed = state.closed.slice(-MAX_ROWS);
  state.open = state.open.filter((t) => t.id !== trade.id);
  state.skipSignalBarT = Number(bar.t);
}

/** Advance one open/pending shadow trade by one newly closed bar. */
function advanceTrade(state, trade, bar) {
  const b = {
    t: Number(bar.t),
    o: Number(bar.o),
    h: Number(bar.h),
    l: Number(bar.l),
    c: Number(bar.c),
  };
  const buy = trade.side === "BUY";
  const half = EXNESS_STANDARD.spread / 2;

  if (trade.status === "pending-entry") {
    const risk = Number(trade.risk);
    const entry = b.o;
    const stop = buy ? entry - risk : entry + risk;
    const slip = Math.min(EXNESS_STANDARD.slippage, risk * 0.25);
    const entryFill = buy ? entry + half + slip : entry - half - slip;
    trade.status = "open";
    trade.entryAt = new Date(b.t).toISOString();
    trade.entryBarT = b.t;
    trade.entry = round(entry);
    trade.entryFill = round(entryFill);
    trade.entrySlippage = round(slip);
    trade.initialStop = round(stop);
    trade.stop = round(stop);
    trade.bestClose = round(entry);
    trade.barsHeld = 1;
  } else if (trade.status === "open") {
    trade.barsHeld = (Number(trade.barsHeld) || 0) + 1;
  } else {
    return;
  }

  const risk = Number(trade.risk);
  const slip = Math.min(EXNESS_STANDARD.slippage, risk * 0.25);
  const curStop = Number(trade.stop);
  const hitStop = buy ? b.l <= curStop : b.h >= curStop;
  if (hitStop) {
    const gapped = buy ? b.o <= curStop : b.o >= curStop;
    const basePrice = gapped ? b.o : curStop;
    const exitFill = buy
      ? gapped
        ? basePrice - half
        : basePrice - half - slip
      : gapped
        ? basePrice + half
        : basePrice + half + slip;
    closeTrade(state, trade, bar, exitFill, basePrice, "trailing-stop");
    return;
  }

  if (trade.barsHeld >= MAX_HOLD_BARS) {
    const exitFill = buy ? b.c - half : b.c + half;
    closeTrade(state, trade, bar, exitFill, b.c, "time");
    return;
  }

  const c = b.c;
  const best = buy ? Math.max(Number(trade.bestClose), c) : Math.min(Number(trade.bestClose), c);
  const newStop = buy
    ? Math.max(curStop, best - Number(trade.trailDistance))
    : Math.min(curStop, best + Number(trade.trailDistance));
  trade.bestClose = round(best);
  const roundedStop = round(newStop);
  if (roundedStop !== curStop) {
    trade.stop = roundedStop;
    trade.trail.push({
      at: new Date(b.t + BAR_MS).toISOString(),
      barT: b.t,
      stop: roundedStop,
      bestClose: trade.bestClose,
    });
  }
}

function cumulativeClosed(state) {
  let running = 0;
  return state.closed.map((t) => {
    running += Number(t.netR) || 0;
    return { ...t, cumulativeR: round(running, 2) };
  });
}

function summarize(state) {
  const closed = state.closed;
  const wins = closed.filter((c) => c.outcome === "win").length;
  const losses = closed.filter((c) => c.outcome === "loss").length;
  const totalR = closed.reduce((a, c) => a + (Number(c.netR) || 0), 0);
  const values = closed.map((c) => Number(c.netR) || 0);
  const mean = values.length ? totalR / values.length : null;
  let tStat = null;
  if (values.length > 1) {
    const variance = values.reduce((a, v) => a + (v - mean) ** 2, 0) / (values.length - 1);
    const se = Math.sqrt(variance / values.length);
    tStat = se > 0 ? Number((mean / se).toFixed(2)) : null;
  }
  return {
    barsSeen: Number(state.barsSeen) || 0,
    closed: closed.length,
    open: state.open.filter((t) => t.status === "open").length,
    pendingEntry: state.open.filter((t) => t.status === "pending-entry").length,
    wins,
    losses,
    winrate: closed.length ? Number(((wins / closed.length) * 100).toFixed(1)) : null,
    runningR: round(totalR, 2),
    avgR: closed.length ? round(totalR / closed.length, 3) : null,
    tStat,
    lastClosedAt: closed.length ? closed[closed.length - 1].exitAt : null,
  };
}

/**
 * Called by the live watcher with current 4h gold bars. Processes only newly
 * closed 4h bars after the logger's start time, in order.
 */
function cycle({ bars = [], now = Date.now() } = {}) {
  const state = load();
  let changed = false;
  const nowMs = Number(now);
  if (!state.startedAt) {
    state.startedAt = new Date(nowMs).toISOString();
    state.startedAtMs = nowMs;
    changed = true;
  }
  const startedAtMs = Number(state.startedAtMs) || Date.parse(state.startedAt) || nowMs;

  const byT = new Map();
  for (const b of Array.isArray(bars) ? bars : []) {
    const t = Number(b && b.t);
    if (!Number.isFinite(t)) continue;
    if (t + BAR_MS > nowMs) continue;
    byT.set(t, {
      t,
      o: Number(b.o),
      h: Number(b.h),
      l: Number(b.l),
      c: Number(b.c),
    });
  }
  const closedBars = [...byT.values()].sort((a, b) => a.t - b.t);
  if (!closedBars.length) {
    if (changed) {
      state.lastCycleAt = new Date(nowMs).toISOString();
      state.summary = summarize(state);
      save(state);
    }
    return summarize(state);
  }
  const newest = closedBars.filter(
    (b) =>
      b.t > (state.lastProcessedBarT == null ? -Infinity : Number(state.lastProcessedBarT)) &&
      b.t + BAR_MS > startedAtMs
  );
  if (!newest.length) {
    if (changed) {
      state.lastCycleAt = new Date(nowMs).toISOString();
      state.summary = summarize(state);
      save(state);
    }
    return summarize(state);
  }

  const ind = indicators(closedBars);
  const indexByT = new Map(closedBars.map((b, idx) => [b.t, idx]));

  for (const bar of newest) {
    const barT = Number(bar.t);

    // 1. Advance any open or pending shadow trade with this closed bar.
    for (const trade of [...state.open]) {
      advanceTrade(state, trade, bar);
    }

    // 2. One open shadow trade at a time. A new signal can form only on a bar
    // after the exit bar (same rule as the lab's nextAllowed = exitIdx + 1).
    const busy = state.open.length > 0;
    const skipSignal = state.skipSignalBarT != null && Number(state.skipSignalBarT) === barT;
    if (!busy && !skipSignal) {
      const idx = indexByT.get(barT);
      if (idx != null) {
        const setup = evaluateSetup(closedBars, idx, ind);
        if (setup) {
          state.open.push(newPendingTrade(setup, bar));
        }
      }
    }

    state.barsSeen = (Number(state.barsSeen) || 0) + 1;
    state.lastProcessedBarT = barT;
    state.lastProcessedBarAt = new Date(barT + BAR_MS).toISOString();
    changed = true;
  }

  if (changed) {
    state.lastCycleAt = new Date(nowMs).toISOString();
    state.summary = summarize(state);
    save(state);
  }
  return summarize(state);
}

/** Read-only view for GET /api/shadow-r45 and the /shadow-r45 page. */
function status() {
  const state = load();
  const summary = summarize(state);
  const withCumulative = cumulativeClosed(state);
  return {
    type: "shadow-r45",
    file: stateFile(),
    rule: RULE,
    startedAt: state.startedAt,
    lastProcessedBarAt: state.lastProcessedBarAt,
    lastCycleAt: state.lastCycleAt,
    summary,
    open: state.open,
    closed: withCumulative.slice(-100).reverse(),
  };
}

module.exports = {
  cycle,
  status,
  summarize,
  evaluateSetup,
  indicators,
  RULE,
  FILE_NAME,
};
