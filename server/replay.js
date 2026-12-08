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
 * target is a loss — and the same ladder, so the pair differs in one thing: how
 * wide the stop is, or where the entry was.
 *
 * Two conventions decide what a "wider stop" even means, and both are explicit
 * arms here:
 *
 *   fixed-size (default)  the position is unchanged, so a stop at `m` × the
 *                         original risk risks `m` R. This is what a wider stop
 *                         costs if nothing else moves.
 *   fixed-risk            the size is scaled by 1/m so a stop-out is still
 *                         −1R. The target price is unchanged, so the same
 *                         target now pays 2/m R — the payoff the floor has to
 *                         be judged on, not an accident of the R unit.
 *
 * `targetMultiple` re-places the target at k × the new width, which is the only
 * way to ask "wider stop, same payoff". `slipR` charges the alternative arm for
 * the fill it would not get exactly at the level; it is never applied to the
 * arm that actually happened.
 *
 * Nothing here changes a signal, a stop or an order. It is called from read-only
 * endpoints and from the check script.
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

// How long a resting limit may wait for its price before the counterfactual
// counts it as a trade that was never taken. Four hours is longer than any
// signal's 24h expiry allows for a pullback to matter, and short enough that a
// limit is not credited with a fill a day later.
const DEFAULT_FILL_WINDOW_MINUTES = 240;

function widthOf(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 1;
  return Math.min(MAX_MULTIPLE, Math.max(MIN_MULTIPLE, n));
}

function openedAtOf(s) {
  const at = new Date(s.openedAt || s.at || 0).getTime();
  return Number.isFinite(at) ? at : null;
}

/**
 * The near edge of the zone, when a limit there would have been a better fill
 * than the entry that was actually taken.
 *
 * A buy is entered above its demand zone, so the near edge is `zone.high`; a
 * sell is entered below its supply zone, so it is `zone.low`. An entry already
 * at or inside that edge has nothing to improve, and is left to the normal arm
 * rather than relabelled.
 */
function zoneEdgeOf(s) {
  const zone = s && s.zone;
  const entry = Number(s.entry ?? s.price);
  const stop = Number(s.stop);
  if (!zone || !Number.isFinite(entry) || !Number.isFinite(stop)) return null;
  const low = Number(zone.low);
  const high = Number(zone.high);
  if (!Number.isFinite(low) || !Number.isFinite(high) || high < low) return null;
  const dir = s.side === "BUY" ? 1 : -1;
  const risk = Math.abs(entry - stop);
  if (!(risk > 0)) return null;
  const edge = dir > 0 ? high : low;
  // At least 5% of the original risk better, or it is not an entry-quality
  // question; and the edge has to stay on the right side of the stop.
  if (dir * (entry - edge) < 0.05 * risk) return null;
  if (dir > 0 && !(edge > stop)) return null;
  if (dir < 0 && !(edge < stop)) return null;
  return { edge, risk, dir };
}

/**
 * The levels for one arm.
 *
 * `unit` is one R in price terms — what the result is divided by. For a
 * fixed-size arm that is always the original risk, so a stop at 2× shows up as
 * −2R; for a fixed-risk arm it is the new width, so the same stop-out is −1R
 * and the target pays 2/m R.
 */
function armOf(s, opts = {}) {
  const dir = s.side === "BUY" ? 1 : -1;
  const entry0 = Number(s.entry ?? s.price);
  const initial = Number(s.stop);
  const target0 = Number(s.target);
  const d0 = Math.abs(entry0 - initial);
  if (!(d0 > 0) || !Number.isFinite(entry0) || !Number.isFinite(initial)) return null;
  if (!Number.isFinite(target0)) return null;

  if (opts.fill === "zone-edge") {
    const z = zoneEdgeOf(s);
    if (!z) return null;
    const riskDist = Math.abs(z.edge - initial);
    if (!(riskDist > 0)) return null;
    return {
      mode: "zone-edge",
      entry: z.edge,
      dir,
      stop: initial,
      target: target0,
      // Same size as the trade that was taken, so one R stays the original
      // risk and a stop-out from the better fill shows as less than −1R. This
      // is the entry-geometry counterfactual, not a width one.
      unit: d0,
      width: riskDist,
      riskDist,
      multiple: 1,
      fixedRisk: false,
    };
  }

  const multiple = Number(opts.multiple) > 0 ? Number(opts.multiple) : 1;
  const fixedRisk =
    opts.fixedRisk === true || opts.fixedRisk === 1 || opts.fixedRisk === "1" || opts.fixedRisk === "true";
  const width = d0 * multiple;
  const stop = entry0 - dir * width;
  const unit = fixedRisk ? width : d0;
  const tm = Number(opts.targetMultiple);
  const target = Number.isFinite(tm) && tm > 0 ? entry0 + dir * tm * width : target0;
  return {
    mode: fixedRisk ? "fixed-risk" : "fixed-size",
    entry: entry0,
    dir,
    stop,
    target,
    unit,
    width,
    riskDist: width,
    multiple,
    fixedRisk,
  };
}

function armSummary(arm) {
  return {
    mode: arm.mode,
    entry: arm.entry,
    stop: arm.stop,
    target: arm.target,
    multiple: arm.multiple,
    fixedRisk: arm.fixedRisk,
    // One R in price terms, so a caller can re-price a spread against it.
    unit: arm.unit,
  };
}

/** Kept for callers that only need the levels of the width arm. */
function riskOf(s, multiple = 1) {
  const arm = armOf(s, { multiple });
  if (!arm) return null;
  return {
    entry: arm.entry,
    initial: Number(s.stop),
    dir: arm.dir,
    stop: arm.stop,
    target: arm.target,
    risk: arm.unit,
    stopRisk: arm.width,
  };
}

const round4 = (n) => (Number.isFinite(n) ? Number(n.toFixed(4)) : null);

/**
 * Walk the bars with one arm's stop and target.
 *
 * @param {object} s          the signal (entry/stop/target/side/openedAt/zone)
 * @param {Array} bars        OHLC bars, any order-preserving shape {t,h,l,c}
 * @param {object} [opts]
 * @param {number} [opts.multiple]  stop width as a fraction of the original risk
 * @param {boolean} [opts.fixedRisk] size scaled so a stop-out is −1R
 * @param {number} [opts.targetMultiple] target at k × the width instead of its price
 * @param {number} [opts.slipR]     adverse R charged to stop/time exits
 * @param {"zone-edge"} [opts.fill] fill at the near zone edge if it trades
 * @param {number} [opts.fillWindowMinutes] how long that limit may wait
 * @param {boolean} [opts.trail]   apply the live ladder
 * @param {number} [opts.holdMinutes] close at the market after this long (0 = no cap)
 */
function geometry(s, bars, opts = {}) {
  const openedAt = openedAtOf(s);
  const arm = armOf(s, opts);
  if (!arm || !Array.isArray(bars) || !bars.length || openedAt == null) return null;

  const { entry, dir, target, unit, width } = arm;
  const trail = opts.trail !== false;
  const holdMinutes = Math.max(0, Number(opts.holdMinutes) || 0);
  const slipR = Math.min(1, Math.max(0, Number(opts.slipR) || 0));
  const fillWindow = Math.max(1, Number(opts.fillWindowMinutes) || DEFAULT_FILL_WINDOW_MINUTES);

  let stop = arm.stop;
  // Two excursions: one in the arm's own R for the report, one in stop widths
  // for the ladder, because the ladder is defined on the stop the trade holds.
  let peakR = 0;
  let troughR = 0;
  let ladderPeak = 0;
  let trailed = false;
  let filled = arm.mode !== "zone-edge";
  let filledAt = filled ? openedAt : null;

  const rAt = (price) => (dir * (Number(price) - entry)) / unit;
  const slipped = (r) => round4(r - slipR);

  for (const bar of bars) {
    const at = Number(bar.t) < 1e12 ? Number(bar.t) * 1000 : Number(bar.t);
    if (!Number.isFinite(at) || at + 60000 < openedAt) continue;
    const high = Number(bar.h);
    const low = Number(bar.l);
    if (!Number.isFinite(high) || !Number.isFinite(low)) continue;

    let justFilled = false;
    if (!filled) {
      const touched = dir > 0 ? low <= entry : high >= entry;
      if (!touched) {
        if (at - openedAt >= fillWindow * 60000) {
          return {
            outcome: "no-fill",
            exit: null,
            at,
            r: null,
            mfeR: 0,
            maeR: 0,
            trailed: false,
            filled: false,
            arm: armSummary(arm),
          };
        }
        continue;
      }
      filled = true;
      filledAt = at;
      justFilled = true;
    }

    const hitStop = dir > 0 ? low <= stop : high >= stop;
    const hitTarget = dir > 0 ? high >= target : low <= target;

    // Both inside one bar: unknown order, so the pessimistic reading stands.
    if (hitStop) {
      const raw = rAt(stop);
      return {
        outcome: raw > 0 ? "win" : raw < 0 ? "loss" : "breakeven",
        exit: stop,
        at,
        r: slipped(raw),
        mfeR: round4(peakR),
        maeR: round4(Math.min(troughR, raw, 0)),
        trailed,
        filled: true,
        filledAt: new Date(filledAt).toISOString(),
        arm: armSummary(arm),
      };
    }
    // A target touch on the bar that filled the limit cannot be assumed to have
    // happened after the fill, so it is not counted on that bar.
    if (hitTarget && !justFilled) {
      const raw = rAt(target);
      return {
        outcome: "win",
        exit: target,
        at,
        // A resting limit is not slipped: it paid the price it was left at.
        r: round4(raw),
        mfeR: round4(Math.max(peakR, raw, 0)),
        maeR: round4(Math.min(troughR, 0)),
        trailed,
        filled: true,
        filledAt: new Date(filledAt).toISOString(),
        arm: armSummary(arm),
      };
    }

    if (justFilled) {
      // Only the adverse side of the fill bar counts: its high may have printed
      // before the pullback that filled us.
      const adverse = (dir > 0 ? low - entry : entry - high) / unit;
      troughR = Math.min(troughR, adverse);
    } else {
      const favourable = (dir > 0 ? high - entry : entry - low) / unit;
      const adverse = (dir > 0 ? low - entry : entry - high) / unit;
      peakR = Math.max(peakR, favourable);
      troughR = Math.min(troughR, adverse);
      ladderPeak = Math.max(ladderPeak, (dir > 0 ? high - entry : entry - low) / width);
    }

    if (trail) {
      const next = stopsMod.protect({
        side: s.side,
        entry,
        stop,
        peakR: ladderPeak,
        initialStop: arm.stop,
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
        r: slipped(rAt(close)),
        mfeR: round4(peakR),
        maeR: round4(Math.min(troughR, 0)),
        trailed,
        filled: true,
        filledAt: new Date(filledAt).toISOString(),
        arm: armSummary(arm),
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

/**
 * Price one alternative over the rows that have bars to replay.
 *
 * Both arms are walked here, so the comparison is paired on the same bars and
 * differs only in the rule. Each arm pays the spread against its own R, because
 * a wider stop spreads the same spread over more price distance and a smaller
 * position pays less of it in money — the old single-arm cost made
 * `deltaNetR === deltaGrossR` by construction, which hid exactly the effect a
 * floor is supposed to have.
 *
 * @param {object} args
 * @param {Array} args.rows        closed tracker rows
 * @param {Function} args.barsFor  (symbol) => bars
 * @param {number} [args.multiple] stop width to test (default 0.5)
 * @param {number} [args.holdMinutes] also cap the hold, if set
 */
function study({
  rows = [],
  barsFor = null,
  multiple = 0.5,
  holdMinutes = 0,
  fixedRisk = false,
  targetMultiple = null,
  slipR = 0,
  fill = null,
  fillWindowMinutes = DEFAULT_FILL_WINDOW_MINUTES,
} = {}) {
  if (typeof barsFor !== "function") return { n: 0, paired: 0, note: "no bar source" };
  const capped = Math.max(0, Number(holdMinutes) || 0);
  const width = Number(multiple) > 0 ? Number(multiple) : 0.5;
  const altOpts = { multiple: width, holdMinutes: capped, fixedRisk, targetMultiple, slipR, fill, fillWindowMinutes };
  let paired = 0;
  let skipped = 0;
  let noBars = 0;
  let unresolved = 0;
  let noFill = 0;
  let noArm = 0;
  let deltaGross = 0;
  let deltaNet = 0;
  let baseTotal = 0;
  let altTotal = 0;
  let baseCostTotal = 0;
  let altCostTotal = 0;
  let safer = 0;
  let worse = 0;
  let flippedWins = 0;
  let rescuedLosses = 0;
  const examples = [];
  const ignored = [];

  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || (row.outcome !== "win" && row.outcome !== "loss" && row.outcome !== "breakeven" && row.outcome !== "expired")) {
      continue;
    }
    const bars = barsFor(row.symbol);
    if (!Array.isArray(bars) || !bars.length) {
      skipped++;
      noBars++;
      continue;
    }
    // An arm that cannot be built at all (no zone edge to fill at, no target)
    // is not an unresolved path: the counterfactual does not exist for this row,
    // and reporting it as "never resolved in the bars" hid that distinction.
    if (!armOf(row, altOpts)) {
      skipped++;
      noArm++;
      continue;
    }
    const base = geometry(row, bars, { multiple: 1, holdMinutes: capped });
    const alt = geometry(row, bars, altOpts);
    if (!base || !alt) {
      skipped++;
      if ((base && base.outcome === "no-fill") || (alt && alt.outcome === "no-fill")) noFill++;
      else unresolved++;
      continue;
    }
    if (alt.outcome === "no-fill") {
      // No fill means no trade: it cannot be scored as a result.
      skipped++;
      noFill++;
      continue;
    }
    paired++;
    const spread = spreadOf(row);
    const costOf = (arm) =>
      arm && spread.units != null && Number(arm.unit) > 0 ? spread.units / Number(arm.unit) : 0;
    const baseCost = costOf(base.arm);
    const altCost = costOf(alt.arm);
    const dGross = alt.r - base.r;
    const dNet = alt.r - altCost - (base.r - baseCost);
    deltaGross += dGross;
    deltaNet += dNet;
    baseTotal += base.r;
    altTotal += alt.r;
    baseCostTotal += baseCost;
    altCostTotal += altCost;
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
        entry: Number(base.arm.entry.toFixed(5)),
        altEntry: Number(alt.arm.entry.toFixed(5)),
        originalOutcome: row.outcome,
      });
    }
    if (ignored.length < 5 && spread.units == null) ignored.push(row.symbol);
  }

  return {
    multiple: width,
    holdMinutes: capped || null,
    mode: fill === "zone-edge" ? "zone-edge" : fixedRisk ? "fixed-risk" : "fixed-size",
    targetMultiple: targetMultiple == null ? null : Number(targetMultiple),
    slipR: Number(slipR) || 0,
    n: paired + skipped,
    paired,
    skipped,
    skippedReasons: { noBars, noArm, unresolved, noFill },
    improved: safer,
    worsened: worse,
    flippedWins,
    rescuedLosses,
    // Each arm's own average: a wider stop that costs more gross per stop-out
    // still pays less cost per R, and only these two numbers show both halves.
    avgR: {
      base: paired ? Number((baseTotal / paired).toFixed(3)) : null,
      alt: paired ? Number((altTotal / paired).toFixed(3)) : null,
    },
    costR: {
      base: paired ? Number((baseCostTotal / paired).toFixed(4)) : null,
      alt: paired ? Number((altCostTotal / paired).toFixed(4)) : null,
      note: "each arm pays the spread against its own R",
    },
    deltaGrossR: Number(deltaGross.toFixed(2)),
    deltaNetR: Number(deltaNet.toFixed(2)),
    avgDeltaR: paired ? Number((deltaGross / paired).toFixed(3)) : null,
    avgDeltaNetR: paired ? Number((deltaNet / paired).toFixed(3)) : null,
    examples,
    ignoredSymbols: ignored,
    note: paired
      ? "both arms replayed on the same bars with the same ladder; the only difference is the arm's stop, entry or target, and each pays cost against its own R"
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
  armOf,
  widthOf,
  selectRows,
  MIN_MULTIPLE,
  MAX_MULTIPLE,
  NEVER_WORKED_MFE,
  DEFAULT_FILL_WINDOW_MINUTES,
};
