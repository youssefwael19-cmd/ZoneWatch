/**
 * Silent shadow logger for gold rule v1 (Round L): floor 24 + 07:00-21:00 UTC.
 *
 * Log only. This module never places an order, posts to Discord, writes the
 * live journal or signals tracker, reads/changes live settings, or touches the
 * lab or any hold-out data. It stores its own state in shadow-v1.json.
 *
 * The rule is fixed to the tested v1:
 *   - XAUUSD 15m, live zone rule (limit at the far zone edge, stop 1.5 ATR
 *     beyond the far side, targetR 1, 7-day hold, one position at a time),
 *   - minStopSpreads 24 (same check as Round L: default model spread 0.30 USD),
 *   - entries only when the signal bar starts in UTC hours 07..20
 *     (07:00 inclusive to 21:00 exclusive),
 *   - outcomes priced with Exness Standard costs (0.22 USD spread, 0.055 USD
 *     slippage, no commission), the same model used in Round K/L.
 *
 * It processes only closed live-feed 15m bars that close after it starts. It
 * does not backfill earlier bars. Read the state at GET /api/shadow-v1 or in
 * the state folder file shadow-v1.json.
 */

const fs = require("fs");
const autozones = require("./autozones");
const signals = require("./signals");
const costsMod = require("./costs");
const strategies = require("./strategies");
const brokerProfiles = require("./brokerprofiles");
const stateDir = require("./stateDir");
const { writeJson } = require("./atomicWrite");

const FILE_NAME = "shadow-v1.json";
const SYMBOL = "XAUUSD";
const TIMEFRAME = "15m";
const BAR_MS = 15 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const ZONE_WINDOW = 480;
const WIDE_STOP_ATR = 1.5;
const TARGET_R = 1;
const MAX_HOLD_HOURS = 168;
const MAX_HOLD_BARS = (MAX_HOLD_HOURS * 60) / 15; // 672 bars
const COOLDOWN_BARS = 2;
const FLOOR_MULTIPLE = 24;
const WINDOW_START_HOUR = 7;
const WINDOW_END_HOUR = 21; // exclusive
const WINDOW_HOURS = Array.from(
  { length: WINDOW_END_HOUR - WINDOW_START_HOUR },
  (_, i) => WINDOW_START_HOUR + i
);
const MAX_ROWS = 1000;

// Fixed copy of the floor-check settings used by Round L: no spread override,
// so costs.thinStop uses the costs.js default XAUUSD model (0.30 USD).
const FLOOR_EXEC_CONFIG = {
  costs: {
    spreads: {},
    commissionPerLot: 0,
    swapPerLotPerNight: 0,
    slippage: {},
    slippageSpreadMultiple: 0.25,
  },
};

const EXNESS_ROW = brokerProfiles.spreadFor("exness-standard", SYMBOL);
const EXNESS_SPREAD = Number(EXNESS_ROW && EXNESS_ROW.units) || 0.22;
const COST_MODEL = {
  spread: EXNESS_SPREAD,
  slippage: Number((EXNESS_SPREAD * 0.25).toFixed(8)),
  commissionPerLot: 0,
  valuePerUnit: 1,
};

const RULE = {
  id: "shadow-v1-gold-floor24-window-07-21",
  symbol: SYMBOL,
  timeframe: TIMEFRAME,
  minStopSpreads: FLOOR_MULTIPLE,
  targetR: TARGET_R,
  wideStopAtr: WIDE_STOP_ATR,
  limitEntry: "zone far edge",
  holdHours: MAX_HOLD_HOURS,
  entryWindowUtc: "07:00-21:00 (signal bar start hour 07..20; 21:00 exclusive)",
  outcomeCosts: {
    broker: "exness-standard",
    spread: EXNESS_SPREAD,
    slippage: COST_MODEL.slippage,
    commissionPerLot: 0,
  },
  floorCheckSpread: "costs.js default XAUUSD model 0.30 USD, same as Round L",
};

function stateFile() {
  return stateDir.file(FILE_NAME);
}

function fresh() {
  return {
    type: "shadow-v1",
    version: 1,
    rule: RULE,
    startedAt: null,
    startedAtMs: null,
    lastProcessedBarT: null,
    lastProcessedBarAt: null,
    lastCycleAt: null,
    cooldownUntilT: null,
    barsSeen: 0,
    open: [],
    closed: [],
    rejected: [],
  };
}

function load() {
  try {
    const raw = fs.readFileSync(stateFile(), "utf-8").trim();
    if (!raw) return fresh();
    const parsed = JSON.parse(raw);
    if (!parsed || parsed.type !== "shadow-v1") return fresh();
    return {
      ...fresh(),
      ...parsed,
      rule: RULE,
      open: Array.isArray(parsed.open) ? parsed.open : [],
      closed: Array.isArray(parsed.closed) ? parsed.closed : [],
      rejected: Array.isArray(parsed.rejected) ? parsed.rejected : [],
    };
  } catch {
    return fresh();
  }
}

function save(state) {
  try {
    writeJson(stateFile(), state, 2);
  } catch (err) {
    console.error("shadow-v1 save:", err.message);
  }
}

function round(value, places = 6) {
  return Number(Number(value).toFixed(places));
}

function atrAt(bars, i, period = 14) {
  if (!Array.isArray(bars) || i < 1) return null;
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
  return n ? sum / n : null;
}

function closedHtfBars(barsUpTo, at) {
  const htf = candlesAggregate(barsUpTo, HOUR_MS);
  return htf.filter((b) => Number(b.t) + HOUR_MS <= at);
}

function candlesAggregate(bars, span) {
  const out = [];
  for (const bar of bars) {
    const bucket = Math.floor(Number(bar.t) / span) * span;
    const last = out[out.length - 1];
    if (last && last.t === bucket) {
      last.h = Math.max(last.h, Number(bar.h));
      last.l = Math.min(last.l, Number(bar.l));
      last.c = Number(bar.c);
    } else {
      out.push({
        t: bucket,
        o: Number(bar.o),
        h: Number(bar.h),
        l: Number(bar.l),
        c: Number(bar.c),
      });
    }
  }
  return out;
}

/** Evaluate the raw v1 setup on one closed bar, before the two gating checks. */
function evaluateSetup(bars, index, dailyBars) {
  const bar = bars[index];
  if (!bar || !Number.isFinite(Number(bar.c))) return null;
  const at = Number(bar.t) + BAR_MS;
  if (index < 60) return null;

  const zoneStart = Math.max(0, index - ZONE_WINDOW + 1);
  const detected = autozones.detectZones(bars.slice(zoneStart, index + 1), { maxPerSide: 3 });
  if (!detected.length) return null;

  const atr = atrAt(bars, index, 14);
  if (!(atr > 0)) return null;

  const htf = closedHtfBars(bars.slice(0, index + 1), at);
  const htfTrend = htf.length >= 55 ? signals.trendOf(htf) : null;
  const closedDaily = (Array.isArray(dailyBars) ? dailyBars : []).filter(
    (b) => Number(b.t) + DAY_MS <= at
  );
  const dayBias = closedDaily.length >= 210 ? signals.dailyBias(closedDaily) : null;

  const signal = signals.evaluateSignal({
    symbol: SYMBOL,
    price: Number(bar.c),
    zones: detected,
    candles: bars.slice(Math.max(0, index - 119), index + 1),
    decimals: 2,
    htfBars: null,
    dailyBars: null,
    requireHtf: true,
    minConfluence: 0,
    targetR: TARGET_R,
    at,
    barMs: BAR_MS,
    htfTrend,
    dayBias,
  });
  if (!signal || !signal.confirmation || signal.confirmation.ok !== true) return null;

  const side = signal.side;
  const zone = signal.zone;
  const limitPrice = side === "BUY" ? Number(zone.low) : Number(zone.high);
  const pullback = side === "BUY" ? limitPrice < Number(bar.c) : limitPrice > Number(bar.c);
  if (!(limitPrice > 0) || !pullback) return null;

  // Same stop and target arithmetic as the Round L lab walk (depth 0).
  const stop =
    side === "BUY"
      ? limitPrice - atr * WIDE_STOP_ATR
      : limitPrice + atr * WIDE_STOP_ATR;
  const risk = Math.abs(limitPrice - stop);
  if (!(risk > 0)) return null;
  const target =
    side === "BUY" ? limitPrice + risk * TARGET_R : limitPrice - risk * TARGET_R;

  const entry = round(limitPrice);
  const stopRounded = round(stop);
  const targetRounded = round(target);
  const floorCheck = costsMod.thinStop({
    symbol: SYMBOL,
    entry,
    stop: stopRounded,
    config: FLOOR_EXEC_CONFIG,
    multiple: FLOOR_MULTIPLE,
  });
  const floorPass = !floorCheck.thin;
  const hourUtc = new Date(Number(bar.t)).getUTCHours();
  const windowPass = hourUtc >= WINDOW_START_HOUR && hourUtc < WINDOW_END_HOUR;

  return {
    id: `shadow-v1-${Number(bar.t)}-${side}`,
    time: new Date(at).toISOString(),
    signalBarAt: new Date(Number(bar.t)).toISOString(),
    signalBarCloseAt: new Date(at).toISOString(),
    direction: side,
    entry,
    stop: stopRounded,
    target: targetRounded,
    risk: round(risk),
    timeframe: TIMEFRAME,
    floor24: {
      pass: floorPass,
      multiple: FLOOR_MULTIPLE,
      distance: floorCheck.distance == null ? null : round(floorCheck.distance),
      spreadUnits: floorCheck.spreadUnits == null ? null : round(floorCheck.spreadUnits),
      spreadSource: floorCheck.spreadSource || null,
      required: floorCheck.required == null ? null : round(floorCheck.required),
      ratio: floorCheck.ratio == null ? null : floorCheck.ratio,
    },
    window: {
      pass: windowPass,
      startUtc: "07:00",
      endUtc: "21:00",
      signalBarStartHourUtc: hourUtc,
      allowedHoursUtc: "07..20 (07:00 inclusive, 21:00 exclusive)",
    },
    accepted: floorPass && windowPass,
    rejection: !floorPass ? "floor24" : !windowPass ? "window" : null,
  };
}

function barCopy(bar) {
  return {
    t: Number(bar.t),
    o: Number(bar.o),
    h: Number(bar.h),
    l: Number(bar.l),
    c: Number(bar.c),
  };
}

function finishTrade(state, trade, result, barT, outcome, r, grossR) {
  trade.status = "closed";
  trade.outcome = outcome;
  trade.r = r;
  trade.grossR = grossR;
  trade.closedAt = new Date(
    outcome === "no-fill" || outcome === "expired"
      ? barT + BAR_MS
      : trade.path[Math.max(0, (trade.fillIndex || 0) + (result ? result.bars || 0 : 0))].t + BAR_MS
  ).toISOString();
  if (result && result.bars != null) trade.barsHeld = result.bars;
  if (result && result.costs) trade.exitCosts = result.costs;
  // Keep the closed log small: the forward path is only needed while active.
  delete trade.path;
  state.closed.push(trade);
  if (state.closed.length > MAX_ROWS) state.closed = state.closed.slice(-MAX_ROWS);
  state.open = state.open.filter((t) => t.id !== trade.id);
  state.cooldownUntilT = barT + COOLDOWN_BARS * BAR_MS;
}

/** Advance one active shadow trade by one new closed bar. */
function advanceTrade(state, trade, bar) {
  trade.path.push(barCopy(bar));
  const index = trade.path.length - 1;

  if (trade.status === "pending-limit") {
    const touched =
      trade.direction === "BUY"
        ? Number(bar.l) <= trade.entry
        : Number(bar.h) >= trade.entry;
    if (touched) {
      trade.status = "open";
      trade.fillIndex = index;
      trade.fillAt = new Date(Number(bar.t)).toISOString();
    } else if (index >= MAX_HOLD_BARS) {
      trade.fillIndex = null;
      trade.fillAt = null;
      finishTrade(state, trade, null, Number(bar.t), "no-fill", null, null);
      return;
    } else {
      return;
    }
  }

  if (trade.status !== "open") return;
  const result = strategies.resolve(
    trade.path,
    0,
    {
      side: trade.direction,
      entry: trade.entry,
      stop: trade.stop,
      target: trade.target,
    },
    trade.path.length,
    COST_MODEL,
    {
      maxHoldBars: MAX_HOLD_BARS,
      limitEntry: true,
      entryBar: trade.fillIndex,
    }
  );
  if (result.outcome !== "open") {
    finishTrade(
      state,
      trade,
      result,
      Number(bar.t),
      result.outcome,
      result.r,
      result.grossR
    );
    return;
  }
  if (trade.path.length >= MAX_HOLD_BARS) {
    finishTrade(state, trade, result, Number(bar.t), "expired", 0, 0);
  }
}

function summarize(state) {
  const filled = state.closed.filter((c) => c.outcome !== "no-fill");
  const wins = filled.filter((c) => c.outcome === "win").length;
  const losses = filled.filter((c) => c.outcome === "loss").length;
  const expired = filled.filter((c) => c.outcome === "expired").length;
  const noFill = state.closed.filter((c) => c.outcome === "no-fill").length;
  const totalR = filled.reduce((a, c) => a + (Number(c.r) || 0), 0);
  return {
    barsSeen: state.barsSeen || 0,
    signalsLogged: state.closed.length + state.rejected.length + state.open.length,
    accepted: state.closed.length + state.open.length,
    rejected: state.rejected.length,
    pendingLimit: state.open.filter((t) => t.status === "pending-limit").length,
    openPositions: state.open.filter((t) => t.status === "open").length,
    closed: filled.length,
    noFill,
    wins,
    losses,
    expired,
    totalR: Number(totalR.toFixed(2)),
    avgR: filled.length ? Number((totalR / filled.length).toFixed(3)) : null,
    winrate: filled.length ? Number(((wins / filled.length) * 100).toFixed(1)) : null,
  };
}

/**
 * Called by the live watcher with the current 15m gold bars. Processes only
 * newly closed bars, after the logger's start time, in order.
 */
function cycle({ bars = [], dailyBars = [], now = Date.now() } = {}) {
  const state = load();
  let changed = false;
  if (!state.startedAt) {
    const startMs = Number(now);
    state.startedAt = new Date(startMs).toISOString();
    state.startedAtMs = startMs;
    changed = true;
  }
  const startedAtMs = Number(state.startedAtMs) || Date.parse(state.startedAt) || Number(now);

  // Deduplicate and sort closed 15m bars from the live window.
  const byT = new Map();
  for (const b of Array.isArray(bars) ? bars : []) {
    const t = Number(b && b.t);
    if (!Number.isFinite(t)) continue;
    if (t + BAR_MS > now) continue; // still forming
    byT.set(t, b);
  }
  const closedBars = [...byT.values()].sort((a, b) => Number(a.t) - Number(b.t));
  const newest = closedBars.filter(
    (b) =>
      Number(b.t) > (state.lastProcessedBarT == null ? -Infinity : Number(state.lastProcessedBarT)) &&
      Number(b.t) + BAR_MS > startedAtMs
  );

  for (const bar of newest) {
    const barT = Number(bar.t);

    // 1. Advance any open/pending shadow v1 trade with this closed bar.
    for (const trade of [...state.open]) {
      advanceTrade(state, trade, bar);
    }

    // 2. One position at a time, with a 2-bar cooldown after a close. While
    // busy, the lab walk does not take another setup.
    const busy = state.open.length > 0;
    const cooling =
      state.cooldownUntilT != null && barT < Number(state.cooldownUntilT);
    if (!busy && !cooling) {
      const index = closedBars.findIndex((b) => Number(b.t) === barT);
      if (index >= 0) {
        const setup = evaluateSetup(closedBars, index, dailyBars);
        if (setup) {
          if (setup.accepted) {
            state.open.push({
              ...setup,
              status: "pending-limit",
              limitPrice: setup.entry,
              fillIndex: null,
              fillAt: null,
              path: [barCopy(bar)],
            });
          } else {
            state.rejected.push({ ...setup, status: "rejected" });
            if (state.rejected.length > MAX_ROWS) {
              state.rejected = state.rejected.slice(-MAX_ROWS);
            }
          }
        }
      }
    }

    state.barsSeen = (Number(state.barsSeen) || 0) + 1;
    state.lastProcessedBarT = barT;
    state.lastProcessedBarAt = new Date(barT + BAR_MS).toISOString();
    changed = true;
  }

  if (changed) {
    state.lastCycleAt = new Date(Number(now)).toISOString();
    state.summary = summarize(state);
    save(state);
  }
  return summarize(state);
}

/** Read-only view for GET /api/shadow-v1. */
function status() {
  const state = load();
  const file = stateFile();
  const stripPath = (t) => {
    const { path, ...rest } = t;
    return { ...rest, pathBars: Array.isArray(path) ? path.length : 0 };
  };
  const summary = summarize(state);
  return {
    type: "shadow-v1",
    file,
    rule: RULE,
    startedAt: state.startedAt,
    lastProcessedBarAt: state.lastProcessedBarAt,
    lastCycleAt: state.lastCycleAt,
    summary,
    open: state.open.map(stripPath),
    closed: state.closed.slice(-100),
    rejected: state.rejected.slice(-50),
  };
}

module.exports = {
  cycle,
  status,
  RULE,
  FILE_NAME,
  summarize,
};
