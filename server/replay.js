/**
 * Replay a closed signal's own bars under a different exit.
 *
 * The audit's tighter-stop number (`exit.stops.halfRStop`) is a lower bound by
 * construction: it moves the trades that lost and never gave half an R back to
 * −0.5R, and refuses to price the ones that reached +0.5R first, because a
 * tighter stop might have stopped those too. A number that only counts the
 * favourable half of its own counterfactual is not a measurement, it is an
 * advertisement.
 *
 * This module walks the bars again with the alternative rule and prices both
 * directions: trades rescued and winners destroyed. The walk is deliberately
 * the same pessimism as the tracker — a bar that touches both the stop and the
 * target is a loss — and the same ladder, rescaled to the new risk, so the pair
 * differs in exactly one thing: how wide the stop is.
 *
 * Nothing here changes a signal, a stop or an order. It is called from a
 * read-only endpoint and from the check script.
 */

const stopsMod = require("./stops");

// Stop widths the study will price, as a fraction of the original risk. Below 1
// is a tighter stop; above 1 is a wider one, which is how a volatility floor
// (stop at k × ATR) is tested. The range is bounded so a stray query cannot ask
// for a stop at zero risk or at ten times the level.
const MIN_MULTIPLE = 0.2;
const MAX_MULTIPLE = 4;

// The same cut the exit audit uses for "never worked": a trade that never got
// 0.2R in its favour before it ended. Kept here as a number rather than a
// literal so the replay and the audit cannot drift apart.
const NEVER_WORKED_MFE = 0.2;

function widthOf(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 1;
  return Math.min(MAX_MULTIPLE, Math.max(MIN_MULTIPLE, n));
}

/**
 * Which closed rows a replay should walk.
 *
 * The filters apply before the limit, not after it, so `symbol=XAUUSD` prices
 * every closed XAUUSD trade rather than the XAUUSD rows that happened to fall
 * inside the last N. `neverWorked` keeps only rows whose best excursion stayed
 * under 0.2R — the stop-outs that never went anywhere, which is the sample a
 * volatility floor is supposed to rescue.
 *
 * Rows with no recorded excursion cannot be classified, so they are counted
 * and left out rather than treated as zeroes: "never measured" is not "never
 * worked".
 */
function selectRows(rows, opts = {}) {
  const symbol = opts.symbol ? String(opts.symbol).trim().toUpperCase() : null;
  const neverWorked = Boolean(opts.neverWorked);
  const limit = Math.max(1, Math.min(400, Math.floor(Number(opts.limit)) || 40));
  const pool = (Array.isArray(rows) ? rows : []).filter(
    (h) => h && (h.outcome === "win" || h.outcome === "loss" || h.outcome === "breakeven" || h.outcome === "expired")
  );

  const bySymbol = symbol
    ? pool.filter((h) => String(h.symbol || "").toUpperCase() === symbol)
    : pool;

  let missingMfe = 0;
  let worked = 0;
  let matched = bySymbol;
  if (neverWorked) {
    matched = [];
    for (const h of bySymbol) {
      const mfe = Number(h.mfeR);
      if (!Number.isFinite(mfe)) missingMfe++;
      else if (mfe < NEVER_WORKED_MFE) matched.push(h);
      else worked++;
    }
  }

  return {
    rows: matched.slice(-limit),
    symbol,
    neverWorked,
    limit,
    counts: {
      closed: pool.length,
      afterSymbol: bySymbol.length,
      matched: matched.length,
      selected: Math.min(matched.length, limit),
      missingMfe,
      worked,
    },
  };
}

function riskOf(s, multiple = 1) {
  const entry = Number(s.entry ?? s.price);
  const initial = Number(s.stop);
  // R is always the *original* risk, so a stop at half the width loses 0.5R in
  // the same unit the book reports. The tighter stop is a smaller risk on the
  // same trade, not a relabelled one.
  const risk = Math.abs(entry - initial);
  if (!(risk > 0) || !Number.isFinite(entry)) return null;
  const dir = s.side === "BUY" ? 1 : -1;
  const stopRisk = risk * multiple;
  const stop = entry - dir * stopRisk;
  const target = Number(s.target);
  if (!Number.isFinite(stop) || !Number.isFinite(target)) return null;
  return { entry, initial, dir, stop, target, risk, stopRisk };
}

function openedAtOf(s) {
  const at = new Date(s.openedAt || s.at || 0).getTime();
  return Number.isFinite(at) ? at : null;
}

/**
 * Walk the bars with a stop at `multiple` × the original risk.
 *
 * @param {object} s        the signal (entry/stop/target/side/openedAt)
 * @param {Array} bars      OHLC bars, any order-preserving shape {t,h,l,c}
 * @param {object} [opts]
 * @param {number} [opts.multiple] stop width as a fraction of the original risk
 * @param {boolean} [opts.trail] apply the live ladder (break-even at 1R, 0.5R behind)
 * @param {number} [opts.holdMinutes] close at the market after this long, if 0 no cap
 */
function geometry(s, bars, opts = {}) {
  const multiple = Number(opts.multiple) > 0 ? Number(opts.multiple) : 1;
  const trail = opts.trail !== false;
  const holdMinutes = Math.max(0, Number(opts.holdMinutes) || 0);
  const openedAt = openedAtOf(s);
  const lv = riskOf(s, multiple);
  if (!lv || !Array.isArray(bars) || !bars.length || openedAt == null) return null;

  const { entry, dir, target, risk, stopRisk } = lv;
  let stop = lv.stop;
  let peakR = 0;
  let troughR = 0;
  let trailed = false;

  const rAt = (price) => (dir * (Number(price) - entry)) / risk;

  for (const bar of bars) {
    const at = Number(bar.t) < 1e12 ? Number(bar.t) * 1000 : Number(bar.t);
    if (!Number.isFinite(at) || at + 60000 < openedAt) continue;
    const high = Number(bar.h);
    const low = Number(bar.l);
    if (!Number.isFinite(high) || !Number.isFinite(low)) continue;

    const hitStop = dir > 0 ? low <= stop : high >= stop;
    const hitTarget = dir > 0 ? high >= target : low <= target;
    // Both inside one bar: unknown order, so the pessimistic reading stands.
    if (hitStop) {
      return {
        outcome: rAt(stop) > 0 ? "win" : rAt(stop) < 0 ? "loss" : "breakeven",
        exit: stop,
        at,
        r: Number(rAt(stop).toFixed(4)),
        mfeR: Number(peakR.toFixed(4)),
        maeR: Number(Math.min(troughR, rAt(stop), 0).toFixed(4)),
        trailed,
        riskR: risk,
        stopRisk,
        multiple,
      };
    }
    if (hitTarget) {
      return {
        outcome: "win",
        exit: target,
        at,
        r: Number(rAt(target).toFixed(4)),
        mfeR: Number(Math.max(peakR, rAt(target), 0).toFixed(4)),
        maeR: Number(Math.min(troughR, 0).toFixed(4)),
        trailed,
        riskR: risk,
        stopRisk,
        multiple,
      };
    }

    // The ladder is measured in the new stop's own units, because that is what
    // moving it to break-even at 1R means for a tighter stop.
    const favourable = dir > 0 ? (high - entry) / stopRisk : (entry - low) / stopRisk;
    const adverse = dir > 0 ? (low - entry) / stopRisk : (entry - high) / stopRisk;
    peakR = Math.max(peakR, favourable);
    troughR = Math.min(troughR, adverse);
    if (trail) {
      const next = stopsMod.protect({
        side: s.side,
        entry,
        stop,
        peakR,
        initialStop: lv.stop,
      });
      if (next !== stop) trailed = true;
      stop = next;
    }

    // A time cap is a market exit at the first close after the limit, not at a
    // level: nothing was touched, the clock ran out.
    if (holdMinutes > 0 && at - openedAt >= holdMinutes * 60000) {
      const close = Number(bar.c);
      if (!Number.isFinite(close)) continue;
      return {
        outcome: "expired",
        exit: close,
        at,
        r: Number(rAt(close).toFixed(4)),
        mfeR: Number(peakR.toFixed(4)),
        maeR: Number(Math.min(troughR, 0).toFixed(4)),
        trailed,
        riskR: risk,
        stopRisk,
        multiple,
        timeCap: true,
      };
    }
  }
  return null;
}

/** The spread this row was charged, in price units, when it is known. */
function spreadOf(row) {
  const observed = Number(row && row.spreadUnits);
  if (Number.isFinite(observed) && observed > 0) return { units: observed, source: "observed" };
  const modelled = Number(row && row.spreadModelUnits);
  if (Number.isFinite(modelled) && modelled > 0) return { units: modelled, source: "model" };
  return { units: null, source: null };
}

/**
 * Price one alternative over the rows that have bars to replay.
 *
 * Both arms are walked here, so the comparison is paired on the same bars and
 * differs only in the rule — and the spread is charged against the original
 * risk in both arms, because the position is sized to that risk either way. A
 * stop wider than the original (`multiple` > 1) is the volatility-floor case:
 * the same trade carried through noise that stopped it.
 *
 * @param {object} args
 * @param {Array} args.rows        closed tracker rows
 * @param {Function} args.barsFor  (symbol) => bars
 * @param {number} [args.multiple] stop width to test (default 0.5)
 * @param {number} [args.holdMinutes] also cap the hold, if set
 */
function study({ rows = [], barsFor = null, multiple = 0.5, holdMinutes = 0 } = {}) {
  if (typeof barsFor !== "function") return { n: 0, paired: 0, note: "no bar source" };
  const capped = Math.max(0, Number(holdMinutes) || 0);
  const width = Number(multiple) > 0 ? Number(multiple) : 0.5;
  let paired = 0;
  let skipped = 0;
  let deltaGross = 0;
  let deltaNet = 0;
  let safer = 0;
  let worse = 0;
  let flippedWins = 0;
  let rescuedLosses = 0;
  const examples = [];

  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || (row.outcome !== "win" && row.outcome !== "loss" && row.outcome !== "breakeven" && row.outcome !== "expired")) {
      continue;
    }
    const bars = barsFor(row.symbol);
    const base = geometry(row, bars, { multiple: 1, holdMinutes: capped });
    const alt = geometry(row, bars, { multiple: width, holdMinutes: capped });
    if (!base || !alt) {
      skipped++;
      continue;
    }
    paired++;
    const spread = spreadOf(row);
    // The same position, sized to the same risk: a tighter stop is not a bigger
    // trade, so the spread is the same cost in R in both arms.
    const costR = spread.units != null ? spread.units / base.riskR : 0;
    const dGross = alt.r - base.r;
    const dNet = alt.r - costR - (base.r - costR);
    deltaGross += dGross;
    deltaNet += dNet;
    if (dGross > 0.005) safer++;
    else if (dGross < -0.005) worse++;
    // Read on the sign of R, not on the outcome label: a tighter stop still
    // "loses" when it is hit, it just loses less. What matters is whether a
    // winner was turned into a loser, or a loss made smaller.
    if (base.r > 0 && alt.r <= 0) flippedWins++;
    if (base.r < 0 && alt.r > base.r + 0.005) rescuedLosses++;
    if (examples.length < 8 && Math.abs(dGross) >= 0.25) {
      examples.push({
        symbol: row.symbol,
        side: row.side,
        fromR: Number(base.r.toFixed(2)),
        toR: Number(alt.r.toFixed(2)),
        deltaR: Number(dGross.toFixed(2)),
        originalOutcome: row.outcome,
      });
    }
  }

  return {
    multiple: width,
    holdMinutes: capped || null,
    n: paired + skipped,
    paired,
    skipped,
    improved: safer,
    worsened: worse,
    flippedWins,
    rescuedLosses,
    deltaGrossR: Number(deltaGross.toFixed(2)),
    deltaNetR: Number(deltaNet.toFixed(2)),
    avgDeltaR: paired ? Number((deltaGross / paired).toFixed(3)) : null,
    examples,
    note: paired
      ? "both arms replayed on the same bars with the same ladder; the only difference is stop width"
      : "no closed row had bars to replay",
  };
}

/**
 * Did price come back into the zone after the trade was stopped out?
 *
 * The re-entry question: a clean stop that is immediately retested is a
 * different event from a level that broke. Only used by the endpoint and the
 * checks — no rule reads it yet.
 */
function retest(s, bars, opts = {}) {
  const windowMinutes = Math.max(1, Number(opts.windowMinutes) || 180);
  const zone = s && s.zone;
  if (!zone || !Array.isArray(bars) || !bars.length) return null;
  const low = Number(zone.low);
  const high = Number(zone.high);
  if (!Number.isFinite(low) || !Number.isFinite(high)) return null;

  const base = geometry(s, bars, { multiple: 1 });
  const from = base ? base.at : openedAtOf(s);
  if (from == null) return null;
  const until = from + windowMinutes * 60000;

  for (const bar of bars) {
    const at = Number(bar.t) < 1e12 ? Number(bar.t) * 1000 : Number(bar.t);
    // The exit bar itself is not a retest: the trade died inside it.
    if (!Number.isFinite(at) || at <= from) continue;
    if (at > until) break;
    const barLow = Number(bar.l);
    const barHigh = Number(bar.h);
    if (!Number.isFinite(barLow) || !Number.isFinite(barHigh)) continue;
    if (barLow <= high && barHigh >= low) {
      return { retested: true, minutes: Math.round((at - from) / 60000), windowMinutes, exitOutcome: base ? base.outcome : null };
    }
  }
  return { retested: false, minutes: null, windowMinutes, exitOutcome: base ? base.outcome : null };
}

module.exports = {
  geometry,
  study,
  retest,
  riskOf,
  widthOf,
  selectRows,
  MIN_MULTIPLE,
  MAX_MULTIPLE,
  NEVER_WORKED_MFE,
};
