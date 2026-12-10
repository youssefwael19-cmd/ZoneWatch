/**
 * How many trades a measured edge would need before it means anything.
 *
 * The page reports an average R per trade. An average is not evidence: with a
 * wide spread of outcomes, the same +0.10R could come from a real edge or from
 * ten lucky trades. The standard sample-size formula answers the honest
 * question — how many resolved trades until this edge would sit about two
 * standard errors above zero?
 *
 *     n = 7.85 × (standard deviation of R ÷ edge per trade)²
 *
 * 7.85 is (1.96 + 0.84)²: a two-sided 5% test at 80% power. It does not know
 * anything about this book; it is the usual rule, written down so the number on
 * the page can be checked by hand. With a standard deviation near 1.5R a
 * +0.30R edge reads about 200 trades, +0.20R about 440, +0.10R about 1770 and
 * +0.08R about 2760. The gate's bar is not changed by any of this — the page
 * only says how far away its proof is.
 */

const Z = 7.85;

/** The sample standard deviation (n − 1), or null when there is no sample. */
function stdDev(values) {
  // `Number(null)` is 0, which would turn a missing reading into a flat trade
  // and shrink the spread it is supposed to measure. Drop it before converting.
  const nums = (Array.isArray(values) ? values : [])
    .filter((v) => v != null && v !== "")
    .map(Number)
    .filter((v) => Number.isFinite(v));
  if (nums.length < 2) return null;
  const mean = nums.reduce((a, b) => a + b, 0) / nums.length;
  const variance = nums.reduce((a, b) => a + (b - mean) ** 2, 0) / (nums.length - 1);
  return Math.sqrt(variance);
}

/**
 * Trades needed for an edge to be believable, rounded to the nearest ten.
 *
 * Edge cases are answers, not errors:
 *   no sample or no dispersion reading   null (nothing to compute)
 *   edge at or below zero                null (there is no edge to prove)
 *   zero dispersion                     0 (every trade is identical, so one
 *                                          trade already fixes the mean; this
 *                                          is arithmetic, not a promise)
 */
function neededTrades({ edge, sd } = {}) {
  const e = Number(edge);
  const s = Number(sd);
  if (!Number.isFinite(e) || e <= 0) return null;
  if (sd == null || !Number.isFinite(s) || s < 0) return null;
  if (s === 0) return 0;
  return Math.max(10, Math.round((Z * (s / e) ** 2) / 10) * 10);
}

/**
 * The proof block for a set of rows, using the same R the headline shows.
 * `netOf` is passed in so this stays a pure calculation with no opinion about
 * which book it is reading.
 */
function proofOf(rows, netOf) {
  const list = Array.isArray(rows) ? rows : [];
  const values = list.map(netOf).filter((v) => Number.isFinite(Number(v)));
  const n = values.length;
  if (n < 2) {
    return {
      n,
      meanR: n === 1 ? Number(Number(values[0]).toFixed(3)) : null,
      sdR: null,
      needed: null,
      have: n,
      enough: false,
      note: "fewer than two results: no sample, so no sample-size figure",
    };
  }
  const mean = values.reduce((a, b) => a + Number(b), 0) / n;
  const sd = stdDev(values);
  const needed = neededTrades({ edge: mean, sd });
  return {
    n,
    meanR: Number(mean.toFixed(3)),
    sdR: Number(sd.toFixed(3)),
    needed,
    have: n,
    enough: needed != null && n >= needed,
    note:
      needed == null
        ? "the average is not above zero, so there is no edge to size a sample for"
        : `at ${Number(sd.toFixed(2))}R spread of outcomes, a ${mean > 0 ? "+" : ""}${mean.toFixed(2)}R edge needs about ${needed} trades; this sample has ${n}`,
  };
}

/**
 * The sealed hold-out. Fixed in source on 2026-12-10, never tuned on.
 *
 * The dates start on the day this was written on purpose: every trade before it
 * has already been read by the app and by the owner, so calling that data
 * "sealed" would be a claim about the past that is not true. This window can
 * still be sealed, because no rule has been chosen from it.
 */
const HOLDOUT = {
  from: "2026-12-10T00:00:00.000Z",
  to: "2027-01-09T23:59:59.999Z",
  sealedAt: "2026-12-10",
  note:
    "Sealed before its data arrived. No entry, stop, target or sizing change may be chosen from trades inside this window; results here are read once, for a pass or fail, and not used to tune.",
};

/** A plain summary of the sealed window for the page and the API. */
function holdoutStatus(now = Date.now()) {
  const from = new Date(HOLDOUT.from).getTime();
  const to = new Date(HOLDOUT.to).getTime();
  const at = Number(now);
  return {
    ...HOLDOUT,
    state: at < from ? "not started" : at > to ? "closed" : "open",
    daysLeft:
      at < from
        ? Math.ceil((from - at) / 86400000)
        : at > to
          ? 0
          : Math.ceil((to - at) / 86400000),
  };
}

module.exports = { Z, stdDev, neededTrades, proofOf, HOLDOUT, holdoutStatus };
