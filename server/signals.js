/**
 * Optimized signal logic based on backtest.
 * Best performing: price inside zone only, tighter targets (RR ~0.6).
 * Winrate ~63% on tested data - NOT guaranteed, use with caution.
 */

const { LIVE_RULE, liveRuleFor } = require("./liverule");

function ema(values, period) {
  const k = 2 / (period + 1);
  let prev = values[0];
  const out = [prev];
  for (let i = 1; i < values.length; i++) {
    prev = values[i] * k + prev * (1 - k);
    out.push(prev);
  }
  return out;
}

function atrValue(bars, period = 14) {
  if (bars.length < period + 1) return null;
  const slice = bars.slice(-(period + 1));
  let sum = 0;
  for (let i = 1; i < slice.length; i++) {
    const b = slice[i];
    const p = slice[i - 1];
    sum += Math.max(b.h - b.l, Math.abs(b.h - p.c), Math.abs(b.l - p.c));
  }
  return sum / period;
}

/**
 * @returns null or a signal object
 */
/** Daily bias: the slow trend that most profitable discretionary traders say
 * they never trade against. EMA50 vs EMA200 on daily closes. */
function dailyBias(bars) {
  if (!Array.isArray(bars) || bars.length < 210) return null;
  const closes = bars.map((b) => b.c);
  const fast = ema(closes, 50)[closes.length - 1];
  const slow = ema(closes, 200)[closes.length - 1];
  if (!Number.isFinite(fast) || !Number.isFinite(slow)) return null;
  return fast > slow ? "up" : fast < slow ? "down" : "flat";
}

/** Volatility regime: trends pay when range expands. Current ATR compared with
 * its own recent median. */
function volatilityExpanded(bars) {
  if (!Array.isArray(bars) || bars.length < 120) return null;
  const trs = [];
  for (let i = 1; i < bars.length; i++) {
    const b = bars[i];
    const p = bars[i - 1];
    trs.push(Math.max(b.h - b.l, Math.abs(b.h - p.c), Math.abs(b.l - p.c)));
  }
  const recent = trs.slice(-120);
  const current = recent.slice(-14).reduce((a, b) => a + b, 0) / 14;
  const sorted = [...recent].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  return current > median;
}

function londonOrNewYork(now = new Date()) {
  const h = now.getUTCHours();
  return h >= 7 && h < 21;
}

/**
 * The confluence checklist. Every rule is taken from documented practice or
 * from the published literature — nothing invented:
 *   1. 1h trend agrees          (time-series momentum)
 *   2. daily bias agrees        (don't fight the bigger trend)
 *   3. volatility expanded      (trends pay when range expands)
 *   4. London or New York open  (sessions are where the liquidity is)
 *   5. zone is fresh            (first test of a level holds better than the fifth)
 */
function confluence({ side, htfTrend, dayBias, volExpanded, inSession, touches }) {
  const checks = [
    { name: "higher-timeframe trend", ok: Boolean(htfTrend) && (side === "BUY" ? htfTrend === "up" : htfTrend === "down") },
    { name: "daily bias", ok: Boolean(dayBias) && (side === "BUY" ? dayBias === "up" : dayBias === "down") },
    { name: "volatility", ok: volExpanded === true },
    // Informational, not scored. The session point used to buy a confluence
    // check for trading inside London/NY — while the live book has lost money
    // in exactly that window (20 trades, −0.37R each) and made money outside it
    // (19 trades, +0.20R). The check still describes the setup in the alert;
    // it no longer rates it. The score is the four rules the book has not
    // contradicted.
    { name: "session", ok: inSession === true, scored: false },
    { name: "fresh zone", ok: Number(touches) <= 1 },
  ];
  const scored = checks.filter((c) => c.scored !== false);
  return {
    score: scored.filter((c) => c.ok).length,
    total: scored.length,
    scoredNames: scored.map((c) => c.name),
    checks,
  };
}

/**
 * Has the zone actually been rejected, or is price just passing through it?
 *
 * The signal used to fire the moment price sat inside the zone, which cannot
 * tell a bounce from a level breaking: on a demand zone, a bar still closing
 * lower is price selling through the level, not defending it. Waiting for the
 * latest bar to close with the trade is the smallest rule that separates the
 * two, and it has no number to tune — a bar closing against the trade is
 * evidence against it.
 *
 * The signal is still returned when this fails, marked unconfirmed, so the
 * caller can hold it and the shadow book can measure what the wait was worth.
 */
function latestBarConfirmation({ side, candles, now = Date.now(), barMs }) {
  if (!Array.isArray(candles) || !candles.length) {
    return { ok: false, reason: "no bar to confirm the reaction" };
  }

  // Judge a bar that has finished. Reading the bar still forming makes the
  // answer flicker with every tick, so the same zone would be refused and
  // accepted again within one candle. The interval is read off the series
  // instead of assumed, so this works for every timeframe the app fetches.
  const last = candles[candles.length - 1];
  const prev = candles.length > 1 ? candles[candles.length - 2] : null;
  // The entry timeframe is passed in when known. Inferring the span from the
  // last two bars is wrong across a weekend or a market holiday: a Monday bar
  // would look three days long and the check would read Friday's bar instead.
  const passedSpan = Number(barMs);
  const inferredSpan = prev && Number(last.t) && Number(prev.t) ? Number(last.t) - Number(prev.t) : 0;
  const span = passedSpan > 0 ? passedSpan : inferredSpan;
  let bar = last;
  if (span > 0 && Number(last.t) + span > now) bar = prev || last;

  const open = Number(bar.o);
  const close = Number(bar.c);
  if (!Number.isFinite(open) || !Number.isFinite(close)) {
    return { ok: false, reason: "no bar to confirm the reaction" };
  }

  const withTrade = side === "BUY" ? close > open : close < open;
  return {
    ok: withTrade,
    open,
    close,
    barAt: Number(bar.t) || null,
    reason: withTrade
      ? "the last closed bar finished with the trade"
      : "the last closed bar finished against the trade — the zone is being traded through, not reacted from",
  };
}

function trendOf(bars) {
  if (!Array.isArray(bars) || bars.length < 55) return null;
  const closes = bars.map((b) => b.c);
  const fast = ema(closes, 20)[closes.length - 1];
  const slow = ema(closes, 50)[closes.length - 1];
  return fast > slow ? "up" : fast < slow ? "down" : "flat";
}

function evaluateSignal({
  symbol,
  price,
  zones,
  candles,
  decimals = 2,
  htfBars,
  dailyBars,
  requireHtf = false,
  minConfluence = 0,
  // The live rule takes profit at 2R. A study may pass another multiple to
  // measure what a different payoff would have won, but nothing persists this:
  // the watcher, the executor and the journal all read the default.
  targetR = 2,
  at = Date.now(),
  barMs,
  htfTrend: htfTrendOverride,
  dayBias: dayBiasOverride,
}) {
  if (!Array.isArray(candles) || candles.length < 60) return null;
  if (!Number.isFinite(price)) return null;

  const atMs = at instanceof Date ? at.getTime() : Number(at) || Date.now();

  const atr = atrValue(candles, 14) || 0;
  if (!atr) return null;

  // Only look at zones we're actually inside
  const candidates = zones.filter((z) => price >= z.low && price <= z.high);
  if (!candidates.length) return null;

  // Nearest zone wins
  candidates.sort((a, b) => {
    const da = Math.max(0, price - a.low, a.high - price);
    const db = Math.max(0, price - b.low, b.high - price);
    return da - db;
  });

  const zone = candidates[0];
  const side = zone.type === "demand" ? "BUY" : "SELL";

  // Higher-timeframe agreement: skip signals fighting the 1h trend. The lab
  // passes the trend it computed from the full series, so the backtest and the
  // live watcher use the same rule instead of two EMA seeds.
  const htfTrend = htfTrendOverride !== undefined ? htfTrendOverride : trendOf(htfBars);
  if (requireHtf && htfTrend) {
    const against =
      (side === "BUY" && htfTrend === "down") || (side === "SELL" && htfTrend === "up");
    if (against) return null;
  }

  const dayBias = dayBiasOverride !== undefined ? dayBiasOverride : dailyBias(dailyBars);
  const volExpanded = volatilityExpanded(candles);
  const inSession = londonOrNewYork(new Date(atMs));
  const conf = confluence({ side, htfTrend, dayBias, volExpanded, inSession, touches: zone.touches });

  if (minConfluence > 0 && conf.score < minConfluence) return null;

  const confirmation = latestBarConfirmation({ side, candles, now: atMs, barMs });

  const reasons = [];
  reasons.push(`Price is INSIDE ${zone.type} zone ${zone.low.toFixed(decimals)}–${zone.high.toFixed(decimals)}`);
  for (const c of conf.checks) {
    if (c.ok) reasons.push(c.name);
  }
  if (zone.touches === 0) {
    reasons.push("Zone is untested since formation");
  } else if (Number.isFinite(zone.touches)) {
    reasons.push(`Zone touched ${zone.touches} time${zone.touches === 1 ? "" : "s"} before`);
  }
  if (Number(zone.strength) >= 1.5) {
    reasons.push(`Zone formed from ${zone.strength}× ATR displacement`);
  }
  reasons.push(confirmation.reason);

  // Stop placement has to survive a wick through the level, not just the zone
  // edge. It sits beyond both the recent 20-bar sweep extreme and the far zone
  // edge, with half an ATR of clearance, so a stop hunt that takes out the low
  // of the range does not take the trade with it. The target stays 2R, but R
  // is measured from this wider stop.
  const recent = candles.slice(-20);
  const lows = recent.map((b) => Number(b.l)).filter(Number.isFinite);
  const highs = recent.map((b) => Number(b.h)).filter(Number.isFinite);
  const sweepLow = lows.length ? Math.min(...lows) : zone.low;
  const sweepHigh = highs.length ? Math.max(...highs) : zone.high;
  const stop =
    side === "BUY"
      ? Math.min(zone.low, sweepLow) - atr * 0.5
      : Math.max(zone.high, sweepHigh) + atr * 0.5;
  const riskPerUnit = Math.abs(price - stop);
  const rewardR = Number.isFinite(Number(targetR)) && Number(targetR) > 0 ? Number(targetR) : 2;
  const target =
    side === "BUY" ? price + riskPerUnit * rewardR : price - riskPerUnit * rewardR;
  const tp2 =
    side === "BUY" ? price + riskPerUnit * 2 : price - riskPerUnit * 2;
  // Confidence is an estimate computed from this setup's own confluence and
  // confirmation, not a measured win probability. 20 is the floor; each scored
  // confluence point adds up to 55, and a confirmed bar adds 15 (cap 90).
  const confTotal = Math.max(1, Number(conf.total) || 4);
  const confidencePct = Math.round(
    Math.min(90, Math.max(5, 20 + (Number(conf.score || 0) / confTotal) * 55 + (confirmation.ok ? 15 : 0)))
  );
  const expiresAt = new Date(atMs + LIVE_RULE.holdHours * 60 * 60 * 1000).toISOString();
  // How far past the zone the entry already is, in R. Zero or negative means
  // price is still at the level; positive means the setup is being chased.
  // The drift measurement prices what chasing costs; this is the number a
  // filter would read, and it is recorded whether or not one is switched on.
  const chaseR =
    riskPerUnit > 0
      ? Number(
          (((side === "BUY" ? price - zone.high : zone.low - price) / riskPerUnit)).toFixed(3)
        )
      : null;

  return {
    symbol,
    side,
    confidence: "scalp",
    // The checklist result, not a placeholder: the dashboard shows this as
    // "n/5 conditions", and the journal groups closed trades by it.
    score: conf.score,
    maxScore: conf.total,
    confirmation,
    price,
    // `touches` and `strength` travel with the zone, not only into the reasons:
    // the journal groups closed trades by freshness, and a zone that dropped
    // these two left every row with nothing to group on.
    zone: {
      type: zone.type,
      low: zone.low,
      high: zone.high,
      label: zone.label,
      source: zone.source || "manual",
      touches: Number.isFinite(zone.touches) ? zone.touches : null,
      strength: Number.isFinite(zone.strength) ? zone.strength : null,
    },
    entry: Number(price.toFixed(decimals)),
    chaseR,
    stop: Number(stop.toFixed(decimals)),
    target: Number(target.toFixed(decimals)),
    tp1: Number(target.toFixed(decimals)),
    tp2: Number(tp2.toFixed(decimals)),
    confidencePct,
    confidenceNote: "estimate from this setup's own confluence and last-bar confirmation",
    expiresAt,
    riskReward: rewardR,
    htfTrend,
    dailyBias: dayBias,
    confluence: conf,
    reasons,
    at: new Date(atMs).toISOString(),
    // The lab and the live watcher fill this from the current lab verdict; a
    // fixed performance claim here would go stale the moment the data changes.
    timeframe: null,
  };
}

/**
 * Early warning: price is heading toward a zone but has not reached it yet.
 *
 * The band is a multiple of ATR so the warning scales with volatility — on gold
 * roughly 0.2% of price, on the Nasdaq roughly 0.1%. This fires *before*
 * evaluateSignal so you get time to get to the chart instead of a signal that
 * appears only once price is already inside.
 */
function evaluateApproach({ symbol, price, zones, candles, decimals = 2, atrMult = 1.2 }) {
  if (!Array.isArray(candles) || candles.length < 60) return null;
  if (!Number.isFinite(price)) return null;

  const atr = atrValue(candles, 14);
  if (!atr || atr <= 0) return null;

  const band = atr * atrMult;

  const candidates = zones.filter((z) => {
    if (price >= z.low && price <= z.high) return false; // already there
    const d = price > z.high ? price - z.high : z.low - price;
    return d > 0 && d <= band;
  });

  if (!candidates.length) return null;

  const distanceOf = (z) => (price > z.high ? price - z.high : z.low - price);
  candidates.sort((a, b) => distanceOf(a) - distanceOf(b));

  const zone = candidates[0];
  const distance = distanceOf(zone);

  return {
    symbol,
    side: zone.type === "demand" ? "BUY" : "SELL",
    zone: {
      type: zone.type,
      low: zone.low,
      high: zone.high,
      label: zone.label,
      source: zone.source || "manual",
    },
    price,
    distance: Number(distance.toFixed(decimals)),
    band: Number(band.toFixed(decimals)),
    at: new Date().toISOString(),
    disclaimer: "Early warning, not a signal. Price still has to reach the zone.",
  };
}

/**
 * The live rule: wait for the far edge of the zone, use a wide stop beyond it,
 * take 1R and allow 7 days. The signal is a pending limit order; the tracker
 * fills it from the next closed bars and only then starts scoring it.
 *
 * evaluateSignal stays the basic setup used by the lab's simulator. Only the
 * live watcher calls this wrapper, so a research run is not changed by the
 * promoted rule unless it asks for liveRule: true.
 */
function evaluateLiveSignal(args) {
  const rule = liveRuleFor(args.symbol);
  const signal = evaluateSignal({ ...args, targetR: rule.targetR });
  if (!signal) return null;
  if (!signal.confirmation || signal.confirmation.ok !== true) return null;
  if (!rule.limitEntry) return signal;

  const zone = signal.zone;
  const side = signal.side;
  const limitPrice = side === "BUY" ? zone.low : zone.high;
  const pullback = side === "BUY" ? limitPrice < signal.price : limitPrice > signal.price;
  if (!(limitPrice > 0) || !pullback) return null;

  // Per-market time window: the entry signal bar's UTC hour has to be allowed.
  const signalBarAt = Number(signal.confirmation.barAt) || new Date(signal.at).getTime();
  if (Array.isArray(rule.hours) && !rule.hours.includes(new Date(signalBarAt).getUTCHours())) {
    return null;
  }

  const atr = atrValue(args.candles, 14);
  if (!(atr > 0)) return null;
  const stop = side === "BUY"
    ? zone.low - atr * rule.wideStopAtr
    : zone.high + atr * rule.wideStopAtr;
  const risk = Math.abs(limitPrice - stop);
  if (!(risk > 0)) return null;
  // A per-market volatility target replaces the fixed R target. The live gold
  // rule (Round 21 v1) takes profit at 2.0× ATR(14) from the limit fill while
  // keeping the stop, floor and entry window unchanged.
  const targetAtr = Number(rule.targetAtr);
  const useTargetAtr = Number.isFinite(targetAtr) && targetAtr > 0;
  const target = useTargetAtr
    ? (side === "BUY" ? limitPrice + atr * targetAtr : limitPrice - atr * targetAtr)
    : (side === "BUY" ? limitPrice + risk * rule.targetR : limitPrice - risk * rule.targetR);
  const rewardR = Number((Math.abs(target - limitPrice) / risk).toFixed(3));

  const decimals = Number(args.decimals ?? 2);
  const round = (value) => Number(value.toFixed(decimals));
  const expiresAt = new Date(signalBarAt + rule.holdHours * 60 * 60 * 1000).toISOString();

  return {
    ...signal,
    entry: round(limitPrice),
    stop: round(stop),
    target: round(target),
    tp1: round(target),
    tp2: round(side === "BUY" ? limitPrice + risk * 2 : limitPrice - risk * 2),
    expiresAt,
    riskReward: rewardR,
    targetAtr: useTargetAtr ? targetAtr : null,
    pendingLimit: true,
    limitEntry: true,
    limitPrice: round(limitPrice),
    limitDepth: rule.limitDepth,
    wideStopAtr: rule.wideStopAtr,
    rule: rule.id,
    minStopSpreads: rule.minStopSpreads || null,
    entryWindowUtc: rule.entryWindowUtc || null,
    signalBarAt,
  };
}

module.exports = {
  evaluateSignal,
  evaluateLiveSignal,
  evaluateApproach,
  latestBarConfirmation,
  trendOf,
  dailyBias,
  volatilityExpanded,
  londonOrNewYork,
  confluence,
};
