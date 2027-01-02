/**
 * Two DEMO-ONLY gold rules that place real orders on the Exness demo account
 * through the same executor / TickerAll direct order path as the live rules.
 *
 * They are NOT live rules. They never change server/liverule.js, the live
 * daily-rule engine, the live rule list, the sealed hold-out, or Discord.
 *
 * 1) gold-strong-day-break-sameday-v1 (Round 11)
 *    Long XAUUSD. Signal on the last completed 22:00 UTC trading day:
 *    close > SMA200, close > prior 50-day high, body > 0.6 x ATR14.
 *    Entry at the next trading day open (first bar / live price at 22:00 UTC,
 *    or the first open minute when Exness gold is shut). Stop 0.45 x ATR14,
 *    target 0.6R, time exit 06:00 UTC. Fixed 0.01 lot.
 *
 * 2) gold-everyday-drift-v1 (Round 12)
 *    Long XAUUSD every trading day at 22:00 UTC (00:00 Cairo). Exit at
 *    03:00 UTC (05:00 Cairo) the same day. No indicators, no price stop,
 *    fixed 0.01 lot. Optional filter (off by default): skip a day when the
 *    prior 40 days' average 22:00-03:00 move is negative. A disaster cap
 *    closes the position early only if the loss reaches the configured USD
 *    cap (12% of the $1,000 tested account = $120) before 03:00 UTC. A
 *    force-close guard retries a failed exit every cycle while the position
 *    is still open.
 *
 * Both rules can hold separate 0.01-lot long gold positions at the same time.
 * Their state lives in demo-traders.json; real orders live in executor.json
 * and are logged in journal.json.
 */

const fs = require("fs");
const stateDir = require("./stateDir");
const { writeJson } = require("./atomicWrite");
const settings = require("./settings");
const marketCalendar = require("./marketCalendar");
const marketClosedRetry = require("./marketClosedRetry");

const FILE_NAME = "demo-traders.json";
const SYMBOL = "XAUUSD";
const LOTS = 0.01;
const OUNCES = 1;
const BAR_MS = 15 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const DAY_START_MS = 22 * HOUR_MS;

const STRONG_ID = "gold-strong-day-break-sameday-v1";
const DRIFT_ID = "gold-everyday-drift-v1";

const STRONG = {
  id: STRONG_ID,
  name: "Gold strong-day break, same day",
  smaPeriod: 200,
  lookback: 50,
  atrPeriod: 14,
  bodyAtr: 0.6,
  stopAtr: 0.45,
  targetR: 0.6,
  timeExitOffsetMs: 8 * HOUR_MS, // 22:00 UTC -> 06:00 UTC
  costRoundTrip: 0.45,
};

const DRIFT = {
  id: DRIFT_ID,
  name: "Gold everyday drift",
  timeExitOffsetMs: 5 * HOUR_MS, // 22:00 UTC -> 03:00 UTC
  filterLookbackDays: 40,
  costRoundTrip: 0.22,
  // 12% of the $1,000 tested account, in USD at the rule's 0.01 lot (1 oz).
  // Change disasterCapUsd to resize the cap.
  testedAccountUsd: 1000,
  disasterCapUsd: 120,
};

const MAX_EVENTS = 200;
const CLOSE_CONFIRM_WAIT_MS = 2 * 60 * 1000;

function stateFile() {
  return stateDir.file(FILE_NAME);
}

function freshRuleState() {
  return {
    startedAt: null,
    startedAtMs: null,
    lastTradingDayT: null,
    lastEvaluatedDayT: null,
    lastScheduledDayT: null,
    pendingEntry: null,
    events: [],
    closeRequests: {},
    capRequests: {},
    lastAtr: null,
    lastFilter: null,
  };
}

function fresh() {
  return {
    type: "demo-traders",
    version: 1,
    startedAt: null,
    startedAtMs: null,
    rules: {
      [STRONG_ID]: freshRuleState(),
      [DRIFT_ID]: freshRuleState(),
    },
  };
}

function load() {
  try {
    const raw = fs.readFileSync(stateFile(), "utf-8").trim();
    if (!raw) return fresh();
    const parsed = JSON.parse(raw);
    if (!parsed || parsed.type !== "demo-traders") return fresh();
    const base = fresh();
    return {
      ...base,
      ...parsed,
      rules: {
        [STRONG_ID]: { ...freshRuleState(), ...((parsed.rules || {})[STRONG_ID] || {}) },
        [DRIFT_ID]: { ...freshRuleState(), ...((parsed.rules || {})[DRIFT_ID] || {}) },
      },
    };
  } catch {
    return fresh();
  }
}

function save(state) {
  try {
    writeJson(stateFile(), state, 2);
  } catch (err) {
    console.error("demo-traders save:", err.message);
  }
}

function round(value, places = 3) {
  const n = Number(value);
  return Number.isFinite(n) ? Number(n.toFixed(places)) : null;
}

function tradingDayStart(t) {
  const ms = Number(t);
  return Math.floor((ms - DAY_START_MS) / DAY_MS) * DAY_MS + DAY_START_MS;
}

function dailyBarsFrom15m(bars) {
  const map = new Map();
  for (const b of Array.isArray(bars) ? bars : []) {
    const t = Number(b && b.t);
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

/** Evaluate the long-only strong-day setup on daily bar index i. */
function evaluateDaily(daily, atr, i) {
  if (!Array.isArray(daily) || i < Math.max(STRONG.smaPeriod - 1, STRONG.lookback, STRONG.atrPeriod)) {
    return null;
  }
  const bar = daily[i];
  if (!bar) return null;
  const c = Number(bar.c);
  const o = Number(bar.o);
  const a = Number(atr[i]);
  if (!(c > 0) || !(a > 0)) return null;

  let sum = 0;
  for (let k = i - STRONG.smaPeriod + 1; k <= i; k++) sum += Number(daily[k].c);
  const sma = sum / STRONG.smaPeriod;
  if (!Number.isFinite(sma) || !(c > sma)) return null;

  let high50 = -Infinity;
  for (let k = i - STRONG.lookback; k <= i - 1; k++) {
    if (Number(daily[k].h) > high50) high50 = Number(daily[k].h);
  }
  if (!Number.isFinite(high50) || !(c > high50)) return null;

  const body = c - o;
  if (!(body > STRONG.bodyAtr * a)) return null;

  return {
    side: "BUY",
    signalDayStartT: Number(bar.t),
    signalDayStartAt: new Date(Number(bar.t)).toISOString(),
    signalBarCloseAt: new Date(Number(bar.t) + DAY_MS).toISOString(),
    open: round(o),
    high: round(bar.h),
    low: round(bar.l),
    close: round(c),
    sma200: round(sma),
    high50: round(high50),
    atr: round(a),
    body: round(body),
    bodyAtr: round(body / a, 4),
  };
}

/**
 * Average move from the first 15m bar open at/after 22:00 UTC to the last
 * 15m bar close at/before 03:00 UTC, over the prior 40 trading days with data.
 */
function driftFilterAverage(bars, dayStart) {
  const byDay = new Map();
  for (const b of Array.isArray(bars) ? bars : []) {
    const t = Number(b && b.t);
    if (!Number.isFinite(t) || t >= dayStart) continue;
    const d = tradingDayStart(t);
    if (t < d || t + BAR_MS > d + DRIFT.timeExitOffsetMs) continue;
    const o = Number(b.o), c = Number(b.c);
    if (!(o > 0) || !(c > 0)) continue;
    const row = byDay.get(d) || { firstOpen: null, firstT: null, lastClose: null, lastT: null };
    if (row.firstT == null || t < row.firstT) {
      row.firstT = t;
      row.firstOpen = o;
    }
    if (row.lastT == null || t > row.lastT) {
      row.lastT = t;
      row.lastClose = c;
    }
    byDay.set(d, row);
  }
  const days = [...byDay.entries()]
    .filter(([, row]) => row.firstOpen > 0 && row.lastClose > 0)
    .map(([d, row]) => ({ dayT: d, move: row.lastClose - row.firstOpen }))
    .sort((a, b) => a.dayT - b.dayT)
    .slice(-DRIFT.filterLookbackDays);
  if (days.length < DRIFT.filterLookbackDays) {
    return { ready: false, days: days.length, averageMove: null };
  }
  const averageMove = days.reduce((sum, d) => sum + d.move, 0) / days.length;
  return {
    ready: true,
    days: days.length,
    averageMove: round(averageMove),
    skip: averageMove < 0,
    from: new Date(days[0].dayT).toISOString(),
    to: new Date(days[days.length - 1].dayT).toISOString(),
  };
}

function pushEvent(ruleState, ruleId, type, message, extra = {}) {
  const event = { at: new Date().toISOString(), rule: ruleId, type, message, ...extra };
  ruleState.events = [...(ruleState.events || []), event].slice(-MAX_EVENTS);
  return event;
}

function journalSignalFor(signal, order) {
  const nowISO = signal.at;
  return {
    symbol: signal.symbol,
    side: signal.side,
    confidence: signal.rule,
    at: nowISO,
    entry: order && Number.isFinite(Number(order.entry)) ? Number(order.entry) : signal.entry,
    stop: signal.noStop ? null : signal.stop,
    target: signal.noStop || signal.noTarget ? null : signal.target,
    htfTrend: null,
    dailyBias: null,
    confluence: null,
    zone: signal.zone,
    source: "demo-rule",
    rule: signal.rule,
    demoOnly: true,
    labApproved: true,
    labVerdict: "Demo-only rule: real orders on the Exness demo account, not a live rule",
    timeframe: "15m",
  };
}

function recordJournal(signal, order) {
  try {
    const journal = require("./journal");
    journal.record(journalSignalFor(signal, order), { status: "order-placed" });
  } catch (err) {
    console.error("demo-traders journal:", err.message);
  }
}

function strongSignal(dayStart, setup, entryPrice) {
  const entry = Number(entryPrice);
  const risk = Number(setup.atr) * STRONG.stopAtr;
  if (!(entry > 0) || !(risk > 0)) return null;
  const stop = Number((entry - risk).toFixed(3));
  const target = Number((entry + STRONG.targetR * risk).toFixed(3));
  const timeExitAt = new Date(dayStart + STRONG.timeExitOffsetMs).toISOString();
  return {
    symbol: SYMBOL,
    side: "BUY",
    price: Number(entry.toFixed(3)),
    entry: Number(entry.toFixed(3)),
    stop,
    target,
    noStop: false,
    noTarget: false,
    confidence: STRONG_ID,
    source: "demo-rule",
    rule: STRONG_ID,
    ruleName: STRONG.name,
    demoOnly: true,
    fixedLots: LOTS,
    demoRule: {
      id: STRONG_ID,
      name: STRONG.name,
      demoOnly: true,
      entryTradingDayStartT: dayStart,
      timeExitAt,
      atr: setup.atr,
      stopAtr: STRONG.stopAtr,
      targetR: STRONG.targetR,
      lots: LOTS,
      riskUsd: round(risk * OUNCES, 2),
    },
    signalBarAt: setup.signalDayStartAt,
    signalBarT: setup.signalDayStartT,
    at: new Date(dayStart).toISOString(),
    expiresAt: null,
    gate: { blocked: false, condition: "demo-rule", verdict: null },
    score: 0,
    maxScore: 0,
    confirmation: { ok: true, reason: `${STRONG.name}: demo rule setup` },
    zone: {
      type: "demand",
      low: stop,
      high: target,
      label: STRONG.name,
      source: "demo-rule",
      touches: 0,
      strength: null,
    },
    reasons: [
      `Demo-only ${STRONG.name} signal on ${setup.signalDayStartAt}`,
      `Daily close ${setup.close} > SMA200 ${setup.sma200} and > prior 50-day high ${setup.high50}`,
      `Body ${setup.body} > ${STRONG.bodyAtr} x ATR14 ${setup.atr}`,
      `Entry ${entry.toFixed(3)}, stop ${stop}, target ${target} (0.6R), time exit 06:00 UTC`,
      `Fixed ${LOTS} lot (1 oz) on the Exness demo account`,
    ],
    riskReward: STRONG.targetR,
    htfTrend: null,
    dailyBias: null,
    timeframe: "15m",
    demo: true,
    unproven: false,
    labApproved: true,
    labVerdict: "Demo-only rule (Round 11): real orders on Exness demo, not live",
  };
}

function driftSignal(dayStart, entryPrice) {
  const entry = Number(entryPrice);
  if (!(entry > 0)) return null;
  const timeExitAt = new Date(dayStart + DRIFT.timeExitOffsetMs).toISOString();
  const price = Number(entry.toFixed(3));
  return {
    symbol: SYMBOL,
    side: "BUY",
    price,
    entry: price,
    stop: null,
    target: null,
    noStop: true,
    noTarget: true,
    confidence: DRIFT_ID,
    source: "demo-rule",
    rule: DRIFT_ID,
    ruleName: DRIFT.name,
    demoOnly: true,
    fixedLots: LOTS,
    demoRule: {
      id: DRIFT_ID,
      name: DRIFT.name,
      demoOnly: true,
      entryTradingDayStartT: dayStart,
      timeExitAt,
      noStop: true,
      lots: LOTS,
    },
    at: new Date(dayStart).toISOString(),
    expiresAt: null,
    gate: { blocked: false, condition: "demo-rule", verdict: null },
    score: 0,
    maxScore: 0,
    confirmation: { ok: true, reason: `${DRIFT.name}: demo rule entry` },
    zone: {
      type: "demo-rule",
      low: price,
      high: price,
      label: DRIFT.name,
      source: "demo-rule",
      touches: 0,
      strength: null,
    },
    reasons: [
      `Demo-only ${DRIFT.name}: market buy at 00:00 Cairo (22:00 UTC)`,
      `Close at 05:00 Cairo (03:00 UTC) the same day; no overnight hold`,
      `No indicators, no price stop; disaster cap closes early at -$${DRIFT.disasterCapUsd}/oz; fixed 0.01 lot (1 oz) on the Exness demo account`,
    ],
    riskReward: null,
    htfTrend: null,
    dailyBias: null,
    timeframe: "15m",
    demo: true,
    unproven: false,
    labApproved: true,
    labVerdict: "Demo-only rule (Round 12): real orders on Exness demo, not live",
  };
}

function nextOpenRetry(ruleState, ruleId, nowMs, dayStart) {
  const nowDate = new Date(nowMs);
  const nextOpen = marketCalendar.nextOpen(SYMBOL, nowDate);
  const nextOpenMs = nextOpen ? nextOpen.getTime() : null;
  let openedAtMs = null;
  if (marketCalendar.isOpen(SYMBOL, nowDate)) {
    const opened = marketCalendar.sessionOpenedAt(SYMBOL, nowDate);
    if (opened != null && nowMs - opened <= marketClosedRetry.RETRY_WINDOW_MS) {
      openedAtMs = opened;
    }
  }
  const planned = marketClosedRetry.planRetry({
    symbol: SYMBOL,
    signal: { signalBarAt: new Date(dayStart).toISOString() },
    refusedAtMs: nowMs,
    nextOpenMs,
    openedAtMs,
  });
  if (!planned) {
    ruleState.pendingEntry = null;
    pushEvent(ruleState, ruleId, "entry-skipped", "Exness gold is closed and the next open is too far away", {
      dayStart: new Date(dayStart).toISOString(),
      nextOpen: nextOpenMs ? new Date(nextOpenMs).toISOString() : null,
    });
    return false;
  }
  if (ruleState.pendingEntry) {
    ruleState.pendingEntry.retryFrom = new Date(planned.retryFromMs).toISOString();
    ruleState.pendingEntry.retryFromMs = planned.retryFromMs;
    ruleState.pendingEntry.openAt = planned.openAt;
    ruleState.pendingEntry.openAtMs = planned.openAtMs;
    ruleState.pendingEntry.expiresAtMs = planned.expiresAtMs;
    pushEvent(ruleState, ruleId, "entry-waiting-open", "Entry time falls while Exness gold is closed; waiting for the first open minute", {
      dayStart: new Date(dayStart).toISOString(),
      openAt: planned.openAt,
      retryUntil: new Date(planned.expiresAtMs).toISOString(),
    });
  }
  return true;
}

async function attemptPendingEntry(ruleState, ruleId, nowMs, priceBySymbol) {
  const pending = ruleState.pendingEntry;
  if (!pending) return false;
  const nowDate = new Date(nowMs);
  const executor = require("./executor");

  if (nowMs < Number(pending.retryFromMs)) return false;
  if (Number.isFinite(Number(pending.expiresAtMs)) && nowMs > Number(pending.expiresAtMs)) {
    ruleState.pendingEntry = null;
    pushEvent(ruleState, ruleId, "entry-missed", "Entry retry window expired before an order could be placed", {
      dayStart: pending.dayStart,
      expiresAt: new Date(Number(pending.expiresAtMs)).toISOString(),
    });
    return true;
  }

  if (!marketCalendar.isOpen(SYMBOL, nowDate)) {
    return nextOpenRetry(ruleState, ruleId, nowMs, Number(pending.dayStartMs));
  }

  const price = priceBySymbol instanceof Map ? priceBySymbol.get(SYMBOL) : (priceBySymbol || {})[SYMBOL];
  if (!Number.isFinite(Number(price)) || !(Number(price) > 0)) {
    pushEvent(ruleState, ruleId, "entry-waiting-price", "No live XAUUSD price yet; will try again next cycle", {
      dayStart: pending.dayStart,
    });
    return true;
  }

  const dayStart = Number(pending.dayStartMs);
  const signal =
    ruleId === STRONG_ID
      ? strongSignal(dayStart, pending.setup, Number(price))
      : driftSignal(dayStart, Number(price));
  if (!signal) {
    ruleState.pendingEntry = null;
    pushEvent(ruleState, ruleId, "entry-skipped", "Could not build a valid demo order signal", {
      dayStart: pending.dayStart,
    });
    return true;
  }

  let placed;
  try {
    placed = await executor.place(signal, priceBySymbol);
  } catch (err) {
    placed = { ok: false, reason: err.message || String(err) };
  }

  if (placed && placed.ok) {
    const order = placed.order || {};
    ruleState.pendingEntry = null;
    const extra = {
      dayStart: pending.dayStart,
      orderId: order.id || null,
      ticket: order.brokerTradeId || order.brokerOrderId || null,
      lots: order.lots,
      entry: order.entry,
      stop: order.stop,
      target: order.target,
      riskMoney: order.riskMoney == null ? null : order.riskMoney,
      riskPct: order.riskPct == null ? null : order.riskPct,
      mode: placed.mode || null,
    };
    pushEvent(ruleState, ruleId, "order-placed", `Placed BUY ${order.lots} lot XAUUSD on the Exness demo`, extra);
    recordJournal(signal, order);
    return true;
  }

  const reason = (placed && placed.reason) || "order refused";
  const isClosed =
    marketClosedRetry.isMarketClosedRefusal(reason) ||
    /^MARKET_CLOSED/i.test(reason) ||
    /market is closed/i.test(reason);
  if (isClosed) {
    const kept = nextOpenRetry(ruleState, ruleId, nowMs, dayStart);
    if (kept) {
      pushEvent(ruleState, ruleId, "entry-refused-market-closed", `Broker refused entry: ${reason}`, {
        dayStart: pending.dayStart,
      });
    }
    return true;
  }

  ruleState.pendingEntry = null;
  pushEvent(ruleState, ruleId, "entry-refused", `Order not placed: ${reason}`, {
    dayStart: pending.dayStart,
    reason,
  });
  return true;
}

function createPending(ruleState, ruleId, dayStart, setup, nowMs) {
  const nowDate = new Date(nowMs);
  const pending = {
    rule: ruleId,
    dayStart: new Date(dayStart).toISOString(),
    dayStartMs: dayStart,
    scheduledAt: new Date(dayStart).toISOString(),
    setup,
    retryFromMs: nowMs,
    retryFrom: nowDate.toISOString(),
    openAt: null,
    openAtMs: null,
    expiresAtMs: nowMs + marketClosedRetry.RETRY_WINDOW_MS,
  };
  ruleState.pendingEntry = pending;
  if (!marketCalendar.isOpen(SYMBOL, nowDate)) {
    nextOpenRetry(ruleState, ruleId, nowMs, dayStart);
  }
  return pending;
}

function openForRule(book, ruleId) {
  return ((book && book.open) || []).filter((o) => o && o.demoOnly && o.rule === ruleId);
}

async function manageTimeExits(ruleState, ruleId, book, priceBySymbol, nowMs) {
  const executor = require("./executor");
  const open = openForRule(book, ruleId);
  if (!open.length) return false;
  let changed = false;
  for (const pos of open) {
    const exitAtMs =
      pos.demoRule && Number.isFinite(Date.parse(pos.demoRule.timeExitAt))
        ? Date.parse(pos.demoRule.timeExitAt)
        : Number(pos.demoRule && pos.demoRule.entryTradingDayStartT) +
          (ruleId === STRONG_ID ? STRONG.timeExitOffsetMs : DRIFT.timeExitOffsetMs);
    if (!(nowMs >= exitAtMs)) continue;

    const req = (ruleState.closeRequests || {})[pos.id] || {};
    if (req.okAt && nowMs - Date.parse(req.okAt) < CLOSE_CONFIRM_WAIT_MS) continue;

    const nowDate = new Date(nowMs);
    if (!marketCalendar.isOpen(SYMBOL, nowDate)) {
      if (!req.waitingOpenAt || !req.openAt) {
        const next = marketCalendar.nextOpen(SYMBOL, nowDate);
        const openAt = next ? next.toISOString() : null;
        ruleState.closeRequests = {
          ...(ruleState.closeRequests || {}),
          [pos.id]: { ...req, waitingOpenAt: nowDate.toISOString(), openAt },
        };
        pushEvent(ruleState, ruleId, "exit-waiting-open", "Exit time falls while Exness gold is closed; waiting for the first open minute", {
          orderId: pos.id,
          exitAt: new Date(exitAtMs).toISOString(),
          openAt,
        });
        changed = true;
      }
      continue;
    }

    let res;
    try {
      res = await executor.closePosition(pos.id, priceBySymbol);
    } catch (err) {
      res = { ok: false, reason: err.message || String(err) };
    }
    if (res && res.ok) {
      ruleState.closeRequests = {
        ...(ruleState.closeRequests || {}),
        [pos.id]: {
          okAt: nowDate.toISOString(),
          attempts: (Number(req.attempts) || 0) + 1,
          ticket: res.ticket || pos.brokerTradeId || pos.brokerOrderId || null,
        },
      };
      pushEvent(ruleState, ruleId, "exit-closed", `Time exit close sent for ${pos.symbol} order ${pos.id}`, {
        orderId: pos.id,
        ticket: res.ticket || pos.brokerTradeId || pos.brokerOrderId || null,
        exitAt: new Date(exitAtMs).toISOString(),
        attempts: (Number(req.attempts) || 0) + 1,
      });
    } else {
      const reason = (res && res.reason) || "close refused";
      ruleState.closeRequests = {
        ...(ruleState.closeRequests || {}),
        [pos.id]: {
          lastError: reason,
          lastAttemptAt: nowDate.toISOString(),
          attempts: (Number(req.attempts) || 0) + 1,
        },
      };
      pushEvent(ruleState, ruleId, "exit-failed", `Time exit close failed; force-close will retry next cycle: ${reason}`, {
        orderId: pos.id,
        exitAt: new Date(exitAtMs).toISOString(),
        reason,
        attempts: (Number(req.attempts) || 0) + 1,
      });
    }
    changed = true;
  }
  return changed;
}

/**
 * Demo drift disaster cap. Closes the open drift position only if its loss
 * reaches the configured USD cap before the normal 03:00 UTC exit. The time
 * exit stays unchanged and still owns every exit at/after 03:00 UTC.
 */
async function manageDisasterCap(ruleState, ruleId, book, priceBySymbol, nowMs) {
  if (ruleId !== DRIFT_ID) return false;
  const capUsd = Number(DRIFT.disasterCapUsd);
  if (!(capUsd > 0)) return false;
  const open = openForRule(book, ruleId);
  if (!open.length) return false;
  const executor = require("./executor");
  let changed = false;
  for (const pos of open) {
    const exitAtMs =
      pos.demoRule && Number.isFinite(Date.parse(pos.demoRule.timeExitAt))
        ? Date.parse(pos.demoRule.timeExitAt)
        : Number(pos.demoRule && pos.demoRule.entryTradingDayStartT) + DRIFT.timeExitOffsetMs;
    if (nowMs >= exitAtMs) continue; // normal 03:00 UTC exit already owns this
    const price = priceBySymbol instanceof Map ? priceBySymbol.get(pos.symbol) : (priceBySymbol || {})[pos.symbol];
    const entry = Number(pos.entry);
    const lots = Number(pos.lots);
    const valuePerUnit = Number(pos.valuePerUnit) > 0 ? Number(pos.valuePerUnit) : 100;
    if (!(Number(price) > 0) || !(entry > 0) || !(lots > 0)) continue;
    const lossUsd = (pos.side === "BUY" ? entry - Number(price) : Number(price) - entry) * lots * valuePerUnit;
    if (!(lossUsd >= capUsd)) continue;

    const req = (ruleState.capRequests || {})[pos.id] || {};
    if (req.okAt && nowMs - Date.parse(req.okAt) < CLOSE_CONFIRM_WAIT_MS) continue;
    const priceRounded = round(price, 3);
    const lossRounded = round(lossUsd, 2);
    if (!req.firedAt) {
      const message = `Disaster cap fired for ${ruleId}: loss $${lossRounded.toFixed(2)} USD at price ${priceRounded.toFixed(3)} (cap $${capUsd.toFixed(2)}), closing order ${pos.id}`;
      console.log(message);
      ruleState.capRequests = {
        ...(ruleState.capRequests || {}),
        [pos.id]: {
          ...req,
          firedAt: new Date(nowMs).toISOString(),
          lossUsd: lossRounded,
          price: priceRounded,
          capUsd,
          lots,
          ticket: pos.brokerTradeId || pos.brokerOrderId || null,
        },
      };
      pushEvent(ruleState, ruleId, "disaster-cap", message, {
        orderId: pos.id,
        lossUsd: lossRounded,
        price: priceRounded,
        capUsd,
        lots,
        ticket: pos.brokerTradeId || pos.brokerOrderId || null,
      });
      changed = true;
    }

    let res;
    try {
      res = await executor.closePosition(pos.id, priceBySymbol);
    } catch (err) {
      res = { ok: false, reason: err.message || String(err) };
    }
    const attempts = (Number(req.attempts) || 0) + 1;
    if (res && res.ok) {
      ruleState.capRequests = {
        ...(ruleState.capRequests || {}),
        [pos.id]: {
          ...((ruleState.capRequests || {})[pos.id] || {}),
          firedAt: ((ruleState.capRequests || {})[pos.id] || {}).firedAt || new Date(nowMs).toISOString(),
          lossUsd: lossRounded,
          price: priceRounded,
          capUsd,
          lots,
          okAt: new Date(nowMs).toISOString(),
          attempts,
          ticket: res.ticket || pos.brokerTradeId || pos.brokerOrderId || null,
        },
      };
    } else {
      const reason = (res && res.reason) || "close refused";
      ruleState.capRequests = {
        ...(ruleState.capRequests || {}),
        [pos.id]: {
          ...((ruleState.capRequests || {})[pos.id] || {}),
          firedAt: ((ruleState.capRequests || {})[pos.id] || {}).firedAt || new Date(nowMs).toISOString(),
          lossUsd: lossRounded,
          price: priceRounded,
          capUsd,
          lots,
          lastError: reason,
          lastAttemptAt: new Date(nowMs).toISOString(),
          attempts,
        },
      };
      pushEvent(ruleState, ruleId, "disaster-cap-failed", `Disaster cap close failed for order ${pos.id}; will retry next cycle: ${reason}`, {
        orderId: pos.id,
        lossUsd: lossRounded,
        price: priceRounded,
        reason,
        attempts,
      });
      changed = true;
    }
  }
  return changed;
}

async function cycleStrong(state, { bars, priceBySymbol, nowMs, book }) {
  const rs = state.rules[STRONG_ID];
  if (rs.lastTradingDayT == null) {
    rs.lastTradingDayT = tradingDayStart(nowMs);
    return false;
  }
  let changed = false;
  const curDay = tradingDayStart(nowMs);
  if (rs.lastTradingDayT !== curDay) {
    rs.lastTradingDayT = curDay;
    changed = true;
    const startedAtMs = Number(rs.startedAtMs) || nowMs;
    if (curDay >= startedAtMs) {
      const closedBars = (Array.isArray(bars) ? bars : [])
        .map((b) => ({
          t: Number(b && b.t),
          o: Number(b && b.o),
          h: Number(b && b.h),
          l: Number(b && b.l),
          c: Number(b && b.c),
        }))
        .filter((b) => Number.isFinite(b.t) && b.t + BAR_MS <= nowMs && [b.o, b.h, b.l, b.c].every(Number.isFinite))
        .sort((a, b) => a.t - b.t);
      const daily = dailyBarsFrom15m(closedBars);
      const atr = atrSeries(daily, STRONG.atrPeriod);
      let prevIdx = -1;
      for (let i = daily.length - 1; i >= 0; i--) {
        if (Number(daily[i].t) < curDay) {
          prevIdx = i;
          break;
        }
      }
      if (prevIdx >= 0) {
        const prevDayT = Number(daily[prevIdx].t);
        const already =
          rs.lastEvaluatedDayT === prevDayT ||
          (book && [...(book.open || []), ...(book.closed || [])].some(
            (o) => o && o.demoOnly && o.rule === STRONG_ID && Number(o.demoRule && o.demoRule.entryTradingDayStartT) === curDay
          ));
        if (!already) {
          rs.lastEvaluatedDayT = prevDayT;
          const setup = evaluateDaily(daily, atr, prevIdx);
          if (setup && !openForRule(book, STRONG_ID).length && !rs.pendingEntry) {
            rs.lastAtr = setup.atr;
            createPending(rs, STRONG_ID, curDay, setup, nowMs);
            pushEvent(rs, STRONG_ID, "signal", `Strong-day setup on ${setup.signalDayStartAt}; entry day ${new Date(curDay).toISOString()}`, {
              dayStart: new Date(curDay).toISOString(),
              signalDayStartAt: setup.signalDayStartAt,
              atr: setup.atr,
              stopDistanceUsd: round(setup.atr * STRONG.stopAtr, 2),
            });
            changed = true;
          }
        }
      }
    }
  }
  if (rs.pendingEntry) {
    changed = (await attemptPendingEntry(rs, STRONG_ID, nowMs, priceBySymbol)) || changed;
  }
  return changed;
}

async function cycleDrift(state, { bars, priceBySymbol, nowMs, book }) {
  const rs = state.rules[DRIFT_ID];
  const curDay = tradingDayStart(nowMs);
  if (rs.lastScheduledDayT == null) {
    rs.lastScheduledDayT = curDay;
    return false;
  }
  let changed = false;
  if (rs.lastScheduledDayT !== curDay) {
    rs.lastScheduledDayT = curDay;
    changed = true;
    const startedAtMs = Number(rs.startedAtMs) || nowMs;
    const utcDow = new Date(curDay).getUTCDay();
    // 22:00 UTC Sunday-Thursday is 00:00 Cairo Monday-Friday: the five
    // trading days. Friday/Saturday 22:00 UTC is the weekend.
    const tradingDay = utcDow >= 0 && utcDow <= 4;
    if (curDay >= startedAtMs && tradingDay) {
      const filterOn = settings.getDemoRuleSettings().everydayDriftFilterEnabled === true;
      let skip = false;
      let filter = null;
      if (filterOn) {
        filter = driftFilterAverage(bars, curDay);
        rs.lastFilter = { at: new Date(nowMs).toISOString(), dayStart: new Date(curDay).toISOString(), enabled: true, ...filter };
        if (!filter.ready) {
          skip = true;
          pushEvent(rs, DRIFT_ID, "filter-skipped", `Filter is on and only ${filter.days}/${DRIFT.filterLookbackDays} prior days are ready; day skipped`, {
            dayStart: new Date(curDay).toISOString(),
            filter,
          });
        } else if (filter.averageMove < 0) {
          skip = true;
          pushEvent(rs, DRIFT_ID, "filter-skipped", `Filter skipped the day: prior 40-day average 22:00-03:00 move is ${filter.averageMove} USD/oz (negative)`, {
            dayStart: new Date(curDay).toISOString(),
            filter,
          });
        }
      } else if (rs.lastFilter && rs.lastFilter.enabled) {
        rs.lastFilter = { ...rs.lastFilter, enabled: false, at: new Date(nowMs).toISOString() };
      }
      if (!skip && !openForRule(book, DRIFT_ID).length && !rs.pendingEntry) {
        createPending(rs, DRIFT_ID, curDay, { type: "everyday-drift", filter }, nowMs);
        pushEvent(rs, DRIFT_ID, "signal", `Every-day drift entry due at ${new Date(curDay).toISOString()} (00:00 Cairo)`, {
          dayStart: new Date(curDay).toISOString(),
          filter,
        });
        changed = true;
      }
    }
  }
  if (rs.pendingEntry) {
    changed = (await attemptPendingEntry(rs, DRIFT_ID, nowMs, priceBySymbol)) || changed;
  }
  return changed;
}

/**
 * Called once per live watch cycle with closed 15m gold bars and live prices.
 * Places real demo orders through executor.place and manages time exits.
 */
async function cycle({ bars = [], priceBySymbol = null, now = Date.now() } = {}) {
  const state = load();
  const nowMs = Number(now);
  const wasStarted = Boolean(state.startedAt);
  if (!state.startedAt) {
    state.startedAt = new Date(nowMs).toISOString();
    state.startedAtMs = nowMs;
    for (const id of [STRONG_ID, DRIFT_ID]) {
      state.rules[id].startedAt = state.startedAt;
      state.rules[id].startedAtMs = nowMs;
    }
  }
  for (const id of [STRONG_ID, DRIFT_ID]) {
    if (!state.rules[id].startedAt) {
      state.rules[id].startedAt = new Date(nowMs).toISOString();
      state.rules[id].startedAtMs = nowMs;
    }
  }

  let book = null;
  try {
    const executor = require("./executor");
    book = executor.directBook();
  } catch {
    book = { open: [], closed: [] };
  }

  let changed = false;
  try {
    changed = (await cycleStrong(state, { bars, priceBySymbol, nowMs, book })) || changed;
  } catch (err) {
    pushEvent(state.rules[STRONG_ID], STRONG_ID, "error", `cycle error: ${err.message}`);
    changed = true;
  }
  try {
    changed = (await cycleDrift(state, { bars, priceBySymbol, nowMs, book })) || changed;
  } catch (err) {
    pushEvent(state.rules[DRIFT_ID], DRIFT_ID, "error", `cycle error: ${err.message}`);
    changed = true;
  }

  // Refresh the book after any entry so a position opened in this cycle can
  // also be checked for its time exit (normally hours later).
  try {
    const executor = require("./executor");
    book = executor.directBook();
  } catch {
    /* keep previous book */
  }
  try {
    changed = (await manageTimeExits(state.rules[STRONG_ID], STRONG_ID, book, priceBySymbol, nowMs)) || changed;
  } catch (err) {
    pushEvent(state.rules[STRONG_ID], STRONG_ID, "error", `exit error: ${err.message}`);
    changed = true;
  }
  try {
    changed = (await manageDisasterCap(state.rules[DRIFT_ID], DRIFT_ID, book, priceBySymbol, nowMs)) || changed;
  } catch (err) {
    pushEvent(state.rules[DRIFT_ID], DRIFT_ID, "error", `disaster cap error: ${err.message}`);
    changed = true;
  }
  try {
    changed = (await manageTimeExits(state.rules[DRIFT_ID], DRIFT_ID, book, priceBySymbol, nowMs)) || changed;
  } catch (err) {
    pushEvent(state.rules[DRIFT_ID], DRIFT_ID, "error", `exit error: ${err.message}`);
    changed = true;
  }

  state.lastCycleAt = new Date(nowMs).toISOString();
  const dueSave =
    !wasStarted ||
    changed ||
    !state.lastSavedAt ||
    nowMs - Date.parse(state.lastSavedAt) > 5 * 60 * 1000;
  if (dueSave) {
    state.lastSavedAt = state.lastCycleAt;
    save(state);
  }
  return statusAll(book);
}

function riskFor(ruleId, open, events) {
  if (ruleId === DRIFT_ID) {
    return {
      noStop: true,
      uncapped: false,
      lots: LOTS,
      ounces: OUNCES,
      usdPerDollarMove: 1,
      note:
        `No price stop. Normal exit is at 03:00 UTC. A disaster cap closes the position early only if the loss reaches $${DRIFT.disasterCapUsd} at 0.01 lot (${((DRIFT.disasterCapUsd / DRIFT.testedAccountUsd) * 100).toFixed(0)}% of a $${DRIFT.testedAccountUsd} demo balance); at 0.01 lot each $1/oz move is $1.`,
    };
  }
  const placed = [...(open || [])]
    .map((o) => Number(o.riskMoney))
    .filter(Number.isFinite);
  const eventRisk = (events || [])
    .map((e) => Number(e.riskMoney))
    .filter(Number.isFinite);
  const observed = placed.length ? placed : eventRisk;
  return {
    noStop: false,
    formula: "0.45 x ATR14 x 1 oz at 0.01 lot",
    latestRiskUsd: observed.length ? observed[observed.length - 1] : null,
    exampleUsd: 33,
    examplePctOf1000: 3.3,
    note:
      "Stop is 0.45 x ATR14. At 0.01 lot (1 oz), risk in USD equals the stop distance in dollars per ounce. A wide stop up to about $33 risks about $33, or 3.3% of a $1,000 demo balance. The exact riskMoney is logged with each order.",
  };
}

function statusFor(ruleId, book) {
  const state = load();
  const rs = state.rules[ruleId] || freshRuleState();
  let liveBook = book;
  if (!liveBook) {
    try {
      liveBook = require("./executor").directBook();
    } catch {
      liveBook = { open: [], closed: [] };
    }
  }
  const all = [...(liveBook.open || []), ...(liveBook.closed || [])].filter(
    (o) => o && o.demoOnly && o.rule === ruleId
  );
  const open = (liveBook.open || []).filter((o) => o && o.demoOnly && o.rule === ruleId);
  const closed = (liveBook.closed || [])
    .filter((o) => o && o.demoOnly && o.rule === ruleId)
    .slice(-50)
    .reverse();
  const closedAll = (liveBook.closed || []).filter((o) => o && o.demoOnly && o.rule === ruleId);
  const wins = closedAll.filter((o) => o.outcome === "win").length;
  const losses = closedAll.filter((o) => o.outcome === "loss").length;
  const realizedPnl = closedAll.reduce((sum, o) => sum + (Number(o.pnl) || 0), 0);
  const filterEnabled = settings.getDemoRuleSettings().everydayDriftFilterEnabled === true;
  const pending = rs.pendingEntry
    ? {
        dayStart: rs.pendingEntry.dayStart,
        scheduledAt: rs.pendingEntry.scheduledAt,
        retryFrom: rs.pendingEntry.retryFrom,
        openAt: rs.pendingEntry.openAt || null,
        expiresAt: rs.pendingEntry.expiresAtMs
          ? new Date(Number(rs.pendingEntry.expiresAtMs)).toISOString()
          : null,
        setup: rs.pendingEntry.setup || null,
      }
    : null;
  return {
    id: ruleId,
    name: ruleId === STRONG_ID ? STRONG.name : DRIFT.name,
    mode: "demo-live-orders",
    demoOnly: true,
    liveRule: false,
    placesOrders: true,
    startedAt: rs.startedAt || state.startedAt,
    lastCycleAt: state.lastCycleAt || null,
    pendingEntry: pending,
    summary: {
      orders: all.length,
      open: open.length,
      closed: closedAll.length,
      wins,
      losses,
      realizedPnl: round(realizedPnl, 2),
      lastOrderAt: all.length ? all[all.length - 1].openedAt || null : null,
      lastClosedAt: closedAll.length ? closedAll[closedAll.length - 1].closedAt || null : null,
    },
    open,
    closed,
    events: (rs.events || []).slice(-30).reverse(),
    risk: riskFor(ruleId, open, rs.events || []),
    ...(ruleId === DRIFT_ID
      ? {
          filter: {
            settingKey: "everydayDriftFilterEnabled",
            enabled: filterEnabled,
            defaultEnabled: false,
            description: "Skip a day when the prior 40 days' average 22:00-03:00 move is negative.",
            last: rs.lastFilter || null,
          },
        }
      : { lastAtr: rs.lastAtr || null }),
  };
}

function statusAll(book) {
  return {
    type: "demo-traders",
    file: stateFile(),
    startedAt: load().startedAt,
    rules: [statusFor(STRONG_ID, book), statusFor(DRIFT_ID, book)],
    filterSettings: settings.getDemoRuleSettings(),
  };
}

function status(ruleId) {
  return statusFor(ruleId);
}

module.exports = {
  FILE_NAME,
  STRONG_ID,
  DRIFT_ID,
  LOTS,
  cycle,
  status,
  statusFor,
  statusAll,
  tradingDayStart,
  dailyBarsFrom15m,
  atrSeries,
  evaluateDaily,
  driftFilterAverage,
  fresh,
  load,
};
