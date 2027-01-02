/**
 * Shadow / grading logger for the demo-only gold same-day rule
 * "gold-strong-day-break-sameday-v1".
 *
 * Log only. This module never places an order, never calls the broker, never
 * posts to Discord, never writes the live journal or signals tracker, never
 * changes settings or lab.json and never touches the live daily rules. Its own
 * state lives in shadow-gold-strong-day.json.
 *
 * Rule (fixed from the Round 11 spec, long only, XAUUSD):
 *   - Daily bars are grouped into trading days that start at 22:00 UTC:
 *     bar timestamps 22:00 ... 21:45 UTC (a full 24 hours of 15m bars).
 *   - Signal on the completed daily bar:
 *       close > SMA(200) of daily closes,
 *       close > highest high of the previous 50 daily bars,
 *       (close - open) > 0.6 x ATR(14) of the daily bars.
 *   - Entry: next trading day's open = the 22:00 UTC 15m bar open.
 *   - Stop: 0.45 x ATR(14) of the signal day. Target: 0.6R.
 *   - If neither stop nor target is hit, exit at the 06:00 UTC 15m bar close.
 *     Never hold overnight past that.
 *   - Position: 0.01 lot (1 oz). Risk percent is logged from the risk in USD
 *     against a 1000 USD demo equity; a large stop is logged, not refused.
 *   - Exness gold cost: 0.45 USD/oz round trip, charged in R at 0.45 / risk.
 *
 * It processes only closed live-feed 15m bars that close after it starts. It
 * does not backfill earlier signals or trades.
 */

const fs = require("fs");
const stateDir = require("./stateDir");
const { writeJson } = require("./atomicWrite");

const FILE_NAME = "shadow-gold-strong-day.json";
const SYMBOL = "XAUUSD";
const TIMEFRAME = "15m";
const BAR_MS = 15 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const DAY_START_MS = 22 * HOUR_MS;
const SMA_PERIOD = 200;
const LOOKBACK = 50;
const ATR_PERIOD = 14;
const BODY_ATR = 0.6;
const STOP_ATR = 0.45;
const TARGET_R = 0.6;
const TIME_EXIT_HOUR_UTC = 6;
// The trading day starts at 22:00 UTC, so 06:00 UTC next day is +8 hours.
const TIME_EXIT_OFFSET_MS = 8 * HOUR_MS;
const COST_ROUND_TRIP = 0.45;
const LOTS = 0.01;
const OUNCES = 1;
const DEMO_EQUITY_USD = 1000;
const MAX_ROWS = 1000;

const RULE = {
  id: "gold-strong-day-break-sameday-v1",
  name: "Gold strong-day break, same day",
  symbol: SYMBOL,
  side: "long only",
  timeframe: TIMEFRAME,
  demoOnly: true,
  shadowOnly: true,
  liveRule: false,
  placesOrders: false,
  tradingDayStartUtc: "22:00",
  dailyBarsGroupedUtc: "22:00 to 21:45",
  smaPeriod: SMA_PERIOD,
  lookback: LOOKBACK,
  atrPeriod: ATR_PERIOD,
  bodyAtr: BODY_ATR,
  stopAtr: STOP_ATR,
  targetR: TARGET_R,
  timeExitUtc: "06:00",
  lots: LOTS,
  ounces: OUNCES,
  demoEquityUsd: DEMO_EQUITY_USD,
  costRoundTripUsdPerOz: COST_ROUND_TRIP,
  logRiskPct: true,
  refuseTrades: false,
  entry: "next trading day open = first 15m bar of the new trading day (the 22:00 UTC bar open when present; the first bar the market trades otherwise)",
  exit: "stop 0.45 x daily ATR(14), target 0.6R, or 06:00 UTC 15m bar close",
};

function stateFile() {
  return stateDir.file(FILE_NAME);
}

function fresh() {
  return {
    type: "shadow-gold-strong-day",
    version: 1,
    rule: RULE,
    startedAt: null,
    startedAtMs: null,
    lastProcessedBarT: null,
    lastProcessedBarAt: null,
    lastTradingDayT: null,
    lastEvaluatedDayT: null,
    lastCycleAt: null,
    barsSeen: 0,
    signals: [],
    open: [],
    closed: [],
  };
}

function load() {
  try {
    const raw = fs.readFileSync(stateFile(), "utf-8").trim();
    if (!raw) return fresh();
    const parsed = JSON.parse(raw);
    if (!parsed || parsed.type !== "shadow-gold-strong-day") return fresh();
    return {
      ...fresh(),
      ...parsed,
      rule: RULE,
      signals: Array.isArray(parsed.signals) ? parsed.signals : [],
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
    console.error("shadow-gold-strong save:", err.message);
  }
}

function round(value, places = 6) {
  return Number(Number(value).toFixed(places));
}

/** Trading day starts at 22:00 UTC and ends at 21:45 UTC the next day. */
function tradingDayStart(t) {
  return Math.floor((Number(t) - DAY_START_MS) / DAY_MS) * DAY_MS + DAY_START_MS;
}

/** Group 15m bars into daily bars labelled by their 22:00 UTC start. */
function dailyBarsFrom15m(bars) {
  const map = new Map();
  for (const b of bars) {
    const t = Number(b.t);
    if (!Number.isFinite(t)) continue;
    const dayT = tradingDayStart(t);
    const o = Number(b.o), h = Number(b.h), l = Number(b.l), c = Number(b.c);
    if (![o, h, l, c].every(Number.isFinite)) continue;
    const cur = map.get(dayT);
    if (!cur) map.set(dayT, { t: dayT, o, h, l, c, lastBarT: t });
    else {
      if (h > cur.h) cur.h = h;
      if (l < cur.l) cur.l = l;
      cur.c = c;
      cur.lastBarT = t;
    }
  }
  return [...map.values()].sort((a, b) => a.t - b.t);
}

/** Daily ATR(14), same arithmetic as server/dailyrule.js. */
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

/** Evaluate the long-only setup on daily bar index i. */
function evaluateDaily(daily, atr, i) {
  if (!Array.isArray(daily) || i < Math.max(SMA_PERIOD - 1, LOOKBACK, ATR_PERIOD)) return null;
  const bar = daily[i];
  if (!bar) return null;
  const c = Number(bar.c);
  const o = Number(bar.o);
  const a = Number(atr[i]);
  if (!(c > 0) || !(a > 0)) return null;

  let sum = 0;
  for (let k = i - SMA_PERIOD + 1; k <= i; k++) sum += Number(daily[k].c);
  const sma = sum / SMA_PERIOD;
  if (!Number.isFinite(sma) || !(c > sma)) return null;

  let high50 = -Infinity;
  for (let k = i - LOOKBACK; k <= i - 1; k++) {
    if (Number(daily[k].h) > high50) high50 = Number(daily[k].h);
  }
  if (!Number.isFinite(high50) || !(c > high50)) return null;

  const body = c - o;
  if (!(body > BODY_ATR * a)) return null;

  return {
    side: "BUY",
    signalDayStartT: Number(bar.t),
    signalDayStartAt: new Date(Number(bar.t)).toISOString(),
    signalBarCloseAt: new Date(Number(bar.t) + DAY_MS).toISOString(),
    open: round(o, 3),
    high: round(Number(bar.h), 3),
    low: round(Number(bar.l), 3),
    close: round(c, 3),
    sma200: round(sma, 3),
    high50: round(high50, 3),
    atr: round(a, 3),
    body: round(body, 3),
    bodyAtr: round(body / a, 4),
  };
}

function openTrade(state, setup, entryBar) {
  const entryT = Number(entryBar.t);
  const entry = Number(entryBar.o);
  const risk = Number(setup.atr) * STOP_ATR;
  if (!(entry > 0) || !(risk > 0)) return null;
  const stop = entry - risk;
  const target = entry + TARGET_R * risk;
  const riskUsd = risk * OUNCES;
  const riskPct = (riskUsd / DEMO_EQUITY_USD) * 100;
  const entryDayT = tradingDayStart(entryT);
  const timeExitMs = entryDayT + TIME_EXIT_OFFSET_MS;
  const id = `gold-strong-${entryT}`;
  const signal = {
    id: `signal-${entryT}`,
    tradeId: id,
    rule: RULE.id,
    symbol: SYMBOL,
    side: "BUY",
    ...setup,
    entryBarT: entryT,
    entryAt: new Date(entryT).toISOString(),
    entry: round(entry, 3),
    stop: round(stop, 3),
    target: round(target, 3),
    risk: round(risk, 3),
    riskUsd: round(riskUsd, 2),
    riskPct: round(riskPct, 3),
    lots: LOTS,
    ounces: OUNCES,
    status: "entered",
    loggedAt: new Date(Number(entryBar.t) + BAR_MS).toISOString(),
  };
  const trade = {
    id,
    signalId: signal.id,
    rule: RULE.id,
    symbol: SYMBOL,
    side: "BUY",
    status: "open",
    signalDayStartT: setup.signalDayStartT,
    signalDayStartAt: setup.signalDayStartAt,
    signalBarCloseAt: setup.signalBarCloseAt,
    signalOpen: setup.open,
    signalClose: setup.close,
    signalSma200: setup.sma200,
    signalHigh50: setup.high50,
    signalAtr: setup.atr,
    signalBody: setup.body,
    signalBodyAtr: setup.bodyAtr,
    entryBarT: entryT,
    entryAt: new Date(entryT).toISOString(),
    tradingDayStartT: entryDayT,
    timeExitAt: new Date(timeExitMs).toISOString(),
    entry: round(entry, 3),
    stop: round(stop, 3),
    target: round(target, 3),
    risk: round(risk, 3),
    riskUsd: round(riskUsd, 2),
    riskPct: round(riskPct, 3),
    lots: LOTS,
    ounces: OUNCES,
    costRoundTripUsdPerOz: COST_ROUND_TRIP,
    exitAt: null,
    exitBarT: null,
    exit: null,
    exitReason: null,
    grossR: null,
    costR: null,
    netR: null,
    r: null,
    outcome: null,
  };
  state.signals.push(signal);
  if (state.signals.length > MAX_ROWS) state.signals = state.signals.slice(-MAX_ROWS);
  state.open.push(trade);
  return trade;
}

function closeTrade(state, trade, bar, exitPrice, exitReason) {
  const entry = Number(trade.entry);
  const risk = Number(trade.risk);
  const grossR = (Number(exitPrice) - entry) / risk;
  const costR = COST_ROUND_TRIP / risk;
  const netR = grossR - costR;
  const exitAtMs = Number(bar.t) + BAR_MS;
  trade.status = "closed";
  trade.exitAt = new Date(exitAtMs).toISOString();
  trade.exitBarT = Number(bar.t);
  trade.exit = round(exitPrice, 3);
  trade.exitReason = exitReason;
  trade.grossR = round(grossR, 4);
  trade.costR = round(costR, 4);
  trade.netR = round(netR, 4);
  trade.r = trade.netR;
  trade.outcome = exitReason === "target" ? "target" : exitReason === "stop" ? "stop" : "time";
  trade.closedAt = trade.exitAt;
  state.closed.push(trade);
  if (state.closed.length > MAX_ROWS) state.closed = state.closed.slice(-MAX_ROWS);
  state.open = state.open.filter((t) => t.id !== trade.id);
  const signal = state.signals.find((s) => s.tradeId === trade.id);
  if (signal) {
    signal.status = "closed";
    signal.exitAt = trade.exitAt;
    signal.exit = trade.exit;
    signal.exitReason = trade.exitReason;
    signal.grossR = trade.grossR;
    signal.costR = trade.costR;
    signal.netR = trade.netR;
  }
}

/** Advance one open long trade by one closed 15m bar. */
function advanceTrade(state, trade, bar) {
  const b = {
    t: Number(bar.t),
    o: Number(bar.o),
    h: Number(bar.h),
    l: Number(bar.l),
    c: Number(bar.c),
  };
  const stop = Number(trade.stop);
  const target = Number(trade.target);
  const entryBarT = Number(trade.entryBarT);

  // Gap through the stop on a later bar fills at that bar's open.
  if (b.t > entryBarT && b.o <= stop) {
    closeTrade(state, trade, bar, b.o, "stop");
    return;
  }
  // Conservative: stop before target on the same bar is a loss.
  if (b.l <= stop) {
    closeTrade(state, trade, bar, stop, "stop");
    return;
  }
  if (b.h >= target) {
    closeTrade(state, trade, bar, target, "target");
    return;
  }
  const timeExitMs =
    trade.timeExitAt && Number.isFinite(Date.parse(trade.timeExitAt))
      ? Date.parse(trade.timeExitAt)
      : tradingDayStart(entryBarT) + TIME_EXIT_OFFSET_MS;
  if (b.t + BAR_MS >= timeExitMs) {
    closeTrade(state, trade, bar, b.c, "time");
  }
}

function summarize(state) {
  const closed = state.closed || [];
  const values = closed.map((t) => Number(t.netR) || 0);
  const totalR = values.reduce((a, b) => a + b, 0);
  const mean = values.length ? totalR / values.length : null;
  let tStat = null;
  if (values.length > 1) {
    const variance = values.reduce((a, v) => a + (v - mean) ** 2, 0) / (values.length - 1);
    const se = Math.sqrt(variance / values.length);
    tStat = se > 0 ? round(mean / se, 2) : null;
  }
  const riskPcts = [...(state.open || []), ...closed].map((t) => Number(t.riskPct)).filter(Number.isFinite);
  return {
    barsSeen: Number(state.barsSeen) || 0,
    signals: (state.signals || []).length,
    open: (state.open || []).length,
    closed: closed.length,
    target: closed.filter((t) => t.exitReason === "target").length,
    stop: closed.filter((t) => t.exitReason === "stop").length,
    time: closed.filter((t) => t.exitReason === "time").length,
    wins: closed.filter((t) => Number(t.netR) > 0).length,
    losses: closed.filter((t) => Number(t.netR) < 0).length,
    winrate: closed.length ? round((closed.filter((t) => Number(t.netR) > 0).length / closed.length) * 100, 1) : null,
    runningR: round(totalR, 2),
    avgR: closed.length ? round(totalR / closed.length, 3) : null,
    tStat,
    lastClosedAt: closed.length ? closed[closed.length - 1].exitAt : null,
    riskPctRange: riskPcts.length
      ? { min: round(Math.min(...riskPcts), 3), max: round(Math.max(...riskPcts), 3) }
      : null,
  };
}

/**
 * Called by the live watch cycle with 15m gold bars. Processes only newly
 * closed 15m bars after the logger's start time, in order.
 */
function cycle({ bars = [], now = Date.now() } = {}) {
  const state = load();
  let changed = false;
  const nowMs = Number(now);
  if (!state.startedAt) {
    state.startedAt = new Date(nowMs).toISOString();
    state.startedAtMs = nowMs;
    // Start in the trading day that contains "now": the first new-day bar
    // after this is the next valid entry point, so nothing is backfilled.
    state.lastTradingDayT = tradingDayStart(nowMs);
    changed = true;
  }
  if (state.lastTradingDayT == null) {
    state.lastTradingDayT = tradingDayStart(nowMs);
    changed = true;
  }
  const startedAtMs = Number(state.startedAtMs) || Date.parse(state.startedAt) || nowMs;

  const byT = new Map();
  for (const b of Array.isArray(bars) ? bars : []) {
    const t = Number(b && b.t);
    if (!Number.isFinite(t)) continue;
    if (t + BAR_MS > nowMs) continue; // closed 15m bars only
    const o = Number(b.o), h = Number(b.h), l = Number(b.l), c = Number(b.c);
    if (![o, h, l, c].every(Number.isFinite)) continue;
    byT.set(t, { t, o, h, l, c });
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

  // Daily context from all closed bars supplied, enough for SMA(200). The
  // evaluation at day i reads only bars up to i, so later bars are not used.
  const daily = dailyBarsFrom15m(closedBars);
  const atr = atrSeries(daily, ATR_PERIOD);
  const dailyIndex = new Map(daily.map((d, i) => [d.t, i]));

  for (const bar of newest) {
    const barT = Number(bar.t);

    // 1. Advance any open shadow trade with this closed bar.
    for (const trade of [...state.open]) {
      advanceTrade(state, trade, bar);
    }

    // 2. First bar of a new trading day: the previous trading day's daily bar
    // is complete. If it is a setup and no trade is open, enter at this bar's
    // open (the next day's open). In winter gold's first bar can be 23:00 UTC;
    // using the first bar of the day avoids skipping those entries and never
    // backfills a day that started before the logger.
    const curDay = tradingDayStart(barT);
    const isFirstBarOfDay = state.lastTradingDayT !== curDay;
    if (isFirstBarOfDay) {
      if (barT >= startedAtMs && state.open.length === 0) {
        // Previous completed daily bar in the series: this skips weekends
        // and holidays (Friday's next trading day is Sunday, not Saturday).
        const curIdx = dailyIndex.get(curDay);
        const prevIdx = curIdx != null ? curIdx - 1 : null;
        const prevDayT = prevIdx != null && prevIdx >= 0 ? Number(daily[prevIdx].t) : null;
        const already =
          prevDayT != null &&
          (state.lastEvaluatedDayT === prevDayT ||
            state.signals.some((s) => Number(s.signalDayStartT) === prevDayT));
        if (prevIdx != null && prevIdx >= 0 && !already) {
          state.lastEvaluatedDayT = prevDayT;
          const setup = evaluateDaily(daily, atr, prevIdx);
          if (setup) {
            const trade = openTrade(state, setup, bar);
            if (trade) advanceTrade(state, trade, bar);
          }
        }
      }
      state.lastTradingDayT = curDay;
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

/** Read-only view for GET /api/shadow-gold-strong-day and the Lab panel. */
function status() {
  const state = load();
  return {
    type: "shadow-gold-strong-day",
    file: stateFile(),
    demoOnly: true,
    shadowOnly: true,
    liveRule: false,
    placesOrders: false,
    rule: RULE,
    startedAt: state.startedAt,
    lastProcessedBarAt: state.lastProcessedBarAt,
    lastCycleAt: state.lastCycleAt,
    summary: summarize(state),
    open: state.open,
    signals: state.signals.slice(-100).reverse(),
    closed: state.closed.slice(-100).reverse(),
  };
}

function summary() {
  return summarize(load());
}

module.exports = {
  cycle,
  status,
  summary,
  load,
  RULE,
  FILE_NAME,
  tradingDayStart,
  dailyBarsFrom15m,
  atrSeries,
  evaluateDaily,
  advanceTrade,
};
