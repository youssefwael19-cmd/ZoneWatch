/**
 * Stop management after entry.
 *
 * A trade that runs in your favour and then comes all the way back to a loss is
 * the same mistake whether it was read on a chart or by a rule, so this lives in
 * one place and is applied by every path that resolves a stop: the brain's
 * backtests, the lab's zone simulation, the signal tracker and the paper
 * executor. If those disagreed, the dashboard's numbers would describe a bot
 * that does not exist.
 *
 * The ladder is fixed and absolute — nothing is tuned per market, because a
 * trail fitted to a market's past is another way to invent an edge:
 *
 *   less than 1R of open profit   stop stays where the entry put it
 *   at 1R                         half the position is banked, stop to break-even
 *   at 1.5R and beyond            stop follows 0.5R behind the best price
 *
 * The partial is there because the measurement said so: of 178 closed signals,
 * 41.6% reached +1R and 6.7% reached the 2R target, and 29 of the 74 that
 * reached 1R came all the way back to zero. A half banked at 1R turns those
 * zeros into +0.5R and costs 0.5R on a target hit — a trade worth making on the
 * distribution the book actually has, and still one fixed rule for every market.
 *
 * So at 1.5R it holds +1R, at 2R it holds +1.5R, and so on. It only ever
 * moves in the trade's favour: "protect" may never loosen a stop.
 *
 * Important: this book keeps what the stop *protects*, not what it guarantees.
 * The exit still pays the spread, so a break-even stop is a break-even stop
 * before costs, and the cost of the round trip comes out of the result.
 */

// Open profit, in R, at which the stop may start protecting capital.
const BREAKEVEN_AT_R = 1;
// Open profit, in R, at which half the position is taken off.
const PARTIAL_AT_R = 1;
// How much of the position is banked at that level. Half, not more: the trade
// still has to be worth running to its target, and a partial that leaves too
// little behind cannot pay for the ones that do run.
const PARTIAL_FRACTION = 0.5;
// Open profit, in R, at which the stop starts keeping a slice of the profit.
const LOCK_FROM_R = 1.5;
// How much R stays behind the best price once the ladder is running.
const KEEP_R = 0.5;

/**
 * How much of the trade, in R, the stop protects for a given best excursion.
 * -1 means "still risking the original stop".
 */
function protectedR(peakR) {
  return protectedRAt(peakR, BREAKEVEN_AT_R);
}

/**
 * Research-only counterfactual: the same ladder with the break-even step at a
 * chosen open profit instead of the fixed 1R. The live ladder always calls
 * `protectedR` above; this only lets a pre-registered management test measure
 * a different break-even trigger without changing the live rule.
 */
function protectedRAt(peakR, breakevenAtR = BREAKEVEN_AT_R) {
  const peak = Number(peakR);
  const beWanted = Number(breakevenAtR);
  const be = Number.isFinite(beWanted) && beWanted > 0 ? beWanted : BREAKEVEN_AT_R;
  if (!Number.isFinite(peak) || peak < be) return -1;
  if (peak < LOCK_FROM_R) return 0;
  return Number((peak - KEEP_R).toFixed(4));
}

/**
 * What the stop protects once the trail starts, with no break-even step.
 * Identical to `protectedR` above 1.5R; below it the trade keeps its original
 * stop instead of moving to entry at 1R.
 */
function trailOnlyR(peakR) {
  const peak = Number(peakR);
  if (!Number.isFinite(peak) || peak < LOCK_FROM_R) return -1;
  return Number((peak - KEEP_R).toFixed(4));
}

/**
 * The stop this trade should be holding.
 *
 * @param {object} o
 * @param {"BUY"|"SELL"} o.side
 * @param {number} o.entry        the price the position was filled at
 * @param {number} o.stop         the stop currently held
 * @param {number} o.peakR        best excursion since entry, in R
 * @param {number} [o.initialStop] the stop the trade opened with. This is the
 *   risk unit, and it has to be passed: measuring risk from the stop held now
 *   makes it zero the moment that stop reaches entry, which froze the ladder at
 *   break-even instead of letting it trail the rest of the move.
 * @returns {number} the stop to hold now — never worse than the one passed in
 */
function protect({ side, entry, stop, peakR, initialStop, breakeven = true, breakevenAtR = BREAKEVEN_AT_R }) {
  const openedWith = Number(initialStop == null ? stop : initialStop);
  const risk = Math.abs(Number(entry) - openedWith);
  if (!(risk > 0)) return stop;
  // `breakeven: false` keeps the trail but drops the step that moves the stop
  // to entry at +1R. That is the audit's counterfactual: same ladder, one rule
  // missing, so what the break-even step was worth can be measured instead of
  // assumed.
  const keep =
    breakeven === false ? trailOnlyR(peakR) : protectedRAt(peakR, breakevenAtR);
  if (keep < 0) return stop;
  const locked = side === "BUY" ? entry + keep * risk : entry - keep * risk;
  // The stop only moves forwards. A trailing rule that could give capital back
  // is not protection, it is a second way to lose.
  if (side === "BUY") return Math.max(stop, locked);
  return Math.min(stop, locked);
}

/**
 * One live tick's worth of stop management for an open position.
 *
 * The peak is measured with the price actually seen, and the stop it earns only
 * applies from that price onwards — the executor checks the stop against the
 * same price after calling this, so a position that reaches 1R and comes back to
 * entry closes at break-even rather than at the original loss.
 *
 * @param {object} o
 * @param {"BUY"|"SELL"} o.side
 * @param {number} o.entry         filled entry
 * @param {number} o.initialStop   the stop the trade opened with (the risk unit)
 * @param {number} o.stop          the stop held now
 * @param {number} o.peak          best price seen since entry
 * @param {number} o.price         the price just seen
 * @returns {{stop: number, peak: number, peakR: number, protectsR: number, moved: boolean}}
 */
function advance({ side, entry, initialStop, stop, peak, price }) {
  const risk = Math.abs(Number(entry) - Number(initialStop));
  const e = Number(entry);
  const p = Number(price);
  // A position that has not moved yet has no peak. `Number(null)` is 0 and
  // finite, so treating a null peak as a reading put the best price at zero —
  // for a SELL that is the *best possible* price, which yanked the stop to
  // nonsense on the first tick.
  const best = peak == null || !Number.isFinite(Number(peak)) ? e : Number(peak);
  if (!(risk > 0) || !Number.isFinite(p)) {
    return { stop, peak: best, peakR: 0, protectsR: protectedR(0), moved: false };
  }
  const nextPeak = side === "BUY" ? Math.max(best, p) : Math.min(best, p);
  const peakR = side === "BUY" ? (nextPeak - e) / risk : (e - nextPeak) / risk;
  const next = protect({ side, entry: e, stop, peakR, initialStop });
  return {
    stop: next,
    peak: nextPeak,
    peakR: Number(peakR.toFixed(4)),
    protectsR: protectedR(peakR),
    moved: next !== stop,
  };
}

/**
 * The price at which the partial is taken: exactly 1R from the entry, in the
 * trade's direction. A level, not the tick that happened to cross it, because
 * the partial is a resting limit — booking it at a better price than it could
 * have filled at would flatter every result.
 */
function partialLevel({ entry, initialStop, atR = PARTIAL_AT_R, side = "BUY" }) {
  const e = Number(entry);
  const risk = Math.abs(e - Number(initialStop));
  if (!(risk > 0) || !Number.isFinite(e)) return null;
  const level = Number(atR);
  const distance = risk * (Number.isFinite(level) && level > 0 ? level : PARTIAL_AT_R);
  // Direction matters. A sell's +1R level is *below* the entry, so the old
  // unconditional `entry + risk` asked the executor to bank half a short at a
  // price it could only reach after losing a full R.
  return side === "SELL" ? e - distance : e + distance;
}

/**
 * The partial rule actually in force, from the execution config.
 *
 * Both numbers default to the fixed rule in this file, so a config that does
 * not mention them still scores the bot that is running. The tracker and the
 * executor read the same helper, which is what keeps the two books describing
 * one exit rule instead of two.
 */
function partialRules(config) {
  const fraction = Number(config && config.partialFraction);
  const atR = Number(config && config.partialAtR);
  return {
    fraction: fraction > 0 && fraction < 1 ? fraction : PARTIAL_FRACTION,
    atR: atR > 0 ? atR : PARTIAL_AT_R,
  };
}

/**
 * Is the partial at +1R part of the exit rule that is actually running?
 *
 * Only paper takes it. In bridge and direct mode the position lives on the
 * broker's books: the executor never splits it, because closing half at a real
 * broker would mean selling something whose stop and target the broker is
 * already holding. A tracker that banked half at 1R in those modes would score
 * an exit the account never takes, so the scoring has to follow the mode, not
 * just the switch.
 */
function partialActive(config) {
  return Boolean(config) && config.mode === "paper" && config.partialExit !== false;
}

module.exports = {
  protect,
  advance,
  protectedR,
  protectedRAt,
  trailOnlyR,
  partialLevel,
  partialRules,
  partialActive,
  BREAKEVEN_AT_R,
  PARTIAL_AT_R,
  PARTIAL_FRACTION,
  LOCK_FROM_R,
  KEEP_R,
};
