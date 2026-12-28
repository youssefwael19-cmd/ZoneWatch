/**
 * Live daily rules (XAUUSD Round 27 v2; BTCUSD Round 30 v1; NASDAQ Round 36 v1).
 *
 * A daily rule reads completed daily bars only. The last daily bar that has
 * finished is the signal bar; the entry is the next daily open, which is the
 * live quote when the signal is acted on. Values come from server/liverule.js
 * so the code and the published live settings cannot drift apart.
 */
const DAY_MS = 24 * 60 * 60 * 1000;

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

function smaSeries(values, period) {
  const out = new Array(values.length).fill(null);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

/**
 * Daily bars whose session has finished. A bar stamped at the session open is
 * complete one full day later, so the still-forming bar is never read as a
 * close.
 */
function completedBars(bars, now = Date.now()) {
  const list = Array.isArray(bars) ? bars : [];
  return list.filter((b) => {
    const t = Number(b && b.t);
    return Number.isFinite(t) && t + DAY_MS <= now;
  });
}

/** Evaluate the rule on the last completed daily bar. Null when no signal. */
function evaluate({ symbol, bars, rule, at = Date.now() }) {
  if (!rule) return null;
  const done = completedBars(bars, at);
  const minBars = Math.max(30, Number(rule.maPeriod) || 0, Number(rule.lookback) || 0) + 2;
  if (done.length < minBars) return null;
  const i = done.length - 1;
  const close = Number(done[i].c);
  const atr = atrSeries(done, Number(rule.atrPeriod) || 14)[i];
  if (!(close > 0) || !(atr > 0)) return null;

  const closes = done.map((b) => Number(b.c));
  let sma = null;
  if (rule.maPeriod) {
    sma = smaSeries(closes, Number(rule.maPeriod));
    if (!Number.isFinite(sma[i])) return null;
  }

  let side = null;
  if (rule.id === "daily-ma-trend-v2") {
    const back = Number(rule.slopeLookback) || 20;
    const prior = sma[i - back];
    if (!Number.isFinite(prior)) return null;
    if (close > sma[i] && sma[i] > prior) side = "BUY";
    else if (close < sma[i] && sma[i] < prior) side = "SELL";
  } else if (rule.id === "daily-breakout-trail-v1") {
    const lookback = Number(rule.lookback) || 20;
    if (i < lookback) return null;
    let hi = -Infinity;
    let lo = Infinity;
    for (let k = i - lookback; k <= i - 1; k++) {
      hi = Math.max(hi, Number(done[k].h));
      lo = Math.min(lo, Number(done[k].l));
    }
    if (close > hi && close > sma[i]) side = "BUY";
    else if (close < lo && close < sma[i]) side = "SELL";
  } else if (
    rule.id === "nasdaq-daily-momentum-300-v1" ||
    rule.id === "nasdaq-daily-momentum-250-v1"
  ) {
    const fallback = rule.id === "nasdaq-daily-momentum-300-v1" ? 300 : 250;
    const lookback = Number(rule.lookback) || fallback;
    if (i < lookback) return null;
    if (close > Number(done[i - lookback].c)) side = "BUY";
  }
  if (!side) return null;

  return {
    symbol,
    side,
    atr,
    sma: sma ? sma[i] : null,
    close,
    signalBarAt: new Date(Number(done[i].t)).toISOString(),
    signalBarT: Number(done[i].t),
    rule: rule.id,
  };
}

/**
 * True when the NASDAQ long-only momentum rule has flipped off at the last
 * completed daily bar: the close is no longer above the close 300 days before
 * (or 250 days for a position still carrying the old rule).
 */
function momentumFlipped({ bars, rule, at = Date.now() }) {
  if (!rule) return null;
  if (
    rule.id !== "nasdaq-daily-momentum-300-v1" &&
    rule.id !== "nasdaq-daily-momentum-250-v1"
  ) {
    return null;
  }
  const done = completedBars(bars, at);
  const i = done.length - 1;
  const fallback = rule.id === "nasdaq-daily-momentum-300-v1" ? 300 : 250;
  const lookback = Number(rule.lookback) || fallback;
  if (i < lookback) return null;
  const close = Number(done[i].c);
  const refClose = Number(done[i - lookback].c);
  if (!(close > refClose)) {
    return {
      at: new Date(Number(done[i].t)).toISOString(),
      barT: Number(done[i].t),
      close,
      refClose,
      lookback,
    };
  }
  return null;
}

/**
 * Turn an evaluation into a live signal at the next daily open (the current
 * live quote). Stop = rule.stopAtr × ATR(14) from entry with the tested 4× spread floor.
 * Gold takes profit at 2R; BTCUSD trails; NASDAQ trails and exits on the
 * momentum flip.
 */
function buildSignal({ evaluation, rule, price, spread, decimals = 2, at = Date.now() }) {
  if (!evaluation || !rule) return null;
  const entry = Number(price);
  const spreadPx = Number(spread);
  if (!(entry > 0)) return null;
  const atr = Number(evaluation.atr);
  const floor = (Number(rule.minStopSpreads) || 4) * (Number.isFinite(spreadPx) && spreadPx > 0 ? spreadPx : 0);
  const risk = Math.max((Number(rule.stopAtr) || 2) * atr, floor);
  if (!(risk > 0)) return null;

  const buy = evaluation.side === "BUY";
  const stop = buy ? entry - risk : entry + risk;
  const hasTarget = Number(rule.targetR) > 0;
  const target = hasTarget ? (buy ? entry + risk * rule.targetR : entry - risk * rule.targetR) : null;
  const round = (v) => Number(Number(v).toFixed(decimals));
  const atISO = new Date(at).toISOString();

  return {
    symbol: evaluation.symbol,
    side: evaluation.side,
    price: round(entry),
    entry: round(entry),
    stop: round(stop),
    target: hasTarget ? round(target) : 0,
    noTarget: !hasTarget,
    confidence: rule.id,
    source: "daily-rule",
    rule: rule.id,
    ruleName: rule.name,
    dailyRule: {
      ...rule,
      atr,
      spread: Number.isFinite(spreadPx) && spreadPx > 0 ? spreadPx : 0,
      signalBarT: evaluation.signalBarT,
      signalBarAt: evaluation.signalBarAt,
    },
    signalBarAt: evaluation.signalBarAt,
    signalBarT: evaluation.signalBarT,
    at: atISO,
    expiresAt: null,
    // Fields the alert card and journal read, kept shape-compatible.
    score: 0,
    maxScore: 0,
    confirmation: { ok: true, reason: `${rule.name}: daily close confirmed` },
    zone: {
      type: evaluation.side === "BUY" ? "demand" : "supply",
      low: round(stop),
      high: round(hasTarget ? target : entry),
      label: rule.name,
      source: "daily-rule",
      touches: 0,
      strength: null,
    },
    reasons: [
      `${rule.name} on the completed daily bar (${evaluation.signalBarAt})`,
      `Daily close ${round(evaluation.close)} · ATR(14) ${round(atr)} · stop ${round(risk)}`,
      `Entry at the next daily open ${round(entry)}; stop ${round(stop)}` +
        (hasTarget
          ? `; target 2R ${round(target)}`
          : `; trailing stop ${Number(rule.trailAtr) || 2.0}x ATR, no fixed target` +
            (rule.longOnly ? "; exit at the daily close on a momentum flip" : "")),
    ],
    riskReward: hasTarget ? Number(rule.targetR) : null,
    htfTrend: null,
    dailyBias: null,
    confluence: null,
    timeframe: "1d",
    demo: true,
    unproven: false,
    labApproved: true,
    labVerdict: "Approved live daily rule",
  };
}

/** One fired daily bar is identified by its symbol and signal bar time. */
function barKey(symbol, signalBarAt) {
  return `${symbol}|${signalBarAt}`;
}

/** Already seen in memory/state, or already booked as an order? */
function isDuplicateBar({ symbol, signalBarAt, seen, open = [], closed = [] }) {
  if (seen && typeof seen.has === "function" && seen.has(barKey(symbol, signalBarAt))) {
    return true;
  }
  return [...(open || []), ...(closed || [])].some(
    (o) => o && o.symbol === symbol && o.signalBarAt === signalBarAt
  );
}

module.exports = {
  DAY_MS,
  atrSeries,
  smaSeries,
  completedBars,
  evaluate,
  momentumFlipped,
  buildSignal,
  barKey,
  isDuplicateBar,
};
