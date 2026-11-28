/**
 * Daily discipline guard.
 *
 * Counts today's resolved signals and tells you when you have hit your loss
 * limit for the day. This is a behaviour control, not a market view: the point
 * is to stop the kind of day where one bad session turns into five.
 *
 * The day is the trading session day, not the UTC calendar day. Trading runs
 * from Sydney's open at 22:00 UTC through Tokyo, London and New York, so a day
 * is [22:00 UTC, 22:00 UTC next evening). Counting calendar days split a run
 * that crossed midnight into two fresh allowances, which is exactly the hole a
 * daily limit is meant to close. 22:00 UTC is also the hour this app uses for
 * the FX week, so the guard's day and the week's day agree.
 */

const DAY_MS = 86400000;
/** 22:00 UTC: Sydney's open, and the anchor of this app's FX week. */
const SESSION_DAY_START_HOUR = 22;

/** The instant the current session day began (ms since epoch). */
function sessionDayStart(now = new Date()) {
  const start = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
    SESSION_DAY_START_HOUR
  );
  return now.getTime() >= start ? start : start - DAY_MS;
}

/** The session day, named for the UTC date it opened on. */
function dayKey(now = new Date()) {
  return new Date(sessionDayStart(now)).toISOString().slice(0, 10);
}

/** Did this signal close inside the session day that started at `start`? */
function inSessionDay(closedAt, start) {
  const t = Date.parse(closedAt);
  return Number.isFinite(t) && t >= start && t < start + DAY_MS;
}

function todayState(history, now = new Date(), ignoredBefore) {
  const start = sessionDayStart(now);
  // A manual reset sets the instant the day's history stops counting. Signals
  // that close after it are counted again, so resetting does not disable the
  // guard — it only forgives what happened before the reset.
  const since = ignoredBefore ? Date.parse(ignoredBefore) : NaN;
  const todays = (history || []).filter(
    (h) =>
      typeof h.closedAt === "string" &&
      inSessionDay(h.closedAt, start) &&
      (!Number.isFinite(since) || Date.parse(h.closedAt) >= since)
  );

  const wins = todays.filter((h) => h.outcome === "win").length;
  const losses = todays.filter((h) => h.outcome === "loss").length;
  const r = todays.reduce((a, h) => a + (h.rMultiple || 0), 0);

  return {
    day: dayKey(now),
    // The window itself, so a readout can say which day it is counting.
    from: new Date(start).toISOString(),
    to: new Date(start + DAY_MS).toISOString(),
    startHour: SESSION_DAY_START_HOUR,
    closed: todays.length,
    wins,
    losses,
    totalR: Number(r.toFixed(2)),
  };
}

/**
 * @returns {{ stop: boolean, reason: string|null, state: object }}
 */
function check({ history, maxLosses, maxLossR, ignoredBefore, enabled = true, now = new Date() }) {
  const state = todayState(history, now, ignoredBefore);
  const lossLimit = Number(maxLosses);
  const rLimit = Number(maxLossR);

  // The guard is one switch, not two half-switches. Turning it off has to stop
  // both limits: previously setting the loss count to 0 still left the R limit
  // in place, so the day kept stopping itself and "off" looked like it had
  // turned back on. Losses are still counted and reported while it is off.
  if (enabled === false) {
    return { stop: false, reason: null, state, enabled: false };
  }

  if (Number.isFinite(lossLimit) && lossLimit > 0 && state.losses >= lossLimit) {
    return {
      stop: true,
      reason: `${state.losses} losing signals today (limit ${lossLimit}). Stop trading for today.`,
      state,
      enabled: true,
    };
  }

  if (Number.isFinite(rLimit) && rLimit > 0 && state.totalR <= -rLimit) {
    return {
      stop: true,
      reason: `Down ${Math.abs(state.totalR)}R today (limit ${rLimit}R). Stop trading for today.`,
      state,
      enabled: true,
    };
  }

  return { stop: false, reason: null, state, enabled: true };
}

/**
 * The resolved signals today's count came from, in the order they closed.
 *
 * A stop that says "4 losing signals" without naming them cannot be checked,
 * and it cannot be told apart from a bug. `journal` is optional: when supplied,
 * each row says whether the alert was delivered or held and why it was held.
 * `counted` marks the outcomes the loss limit actually counted.
 */
// The rule the stop has always applied, written down: every resolved signal
// counts, whether or not a channel sent it. A strategy that loses on paper is
// still losing, so withholding an alert is not a way around the loss limit.
const BASIS = "all-resolved";
const BASIS_NOTE =
  "The daily stop counts every resolved signal, delivered or withheld. A losing signal is still a loss when no alert went out.";

function contributors(history, now = new Date(), ignoredBefore, journal) {
  const start = sessionDayStart(now);
  const since = ignoredBefore ? Date.parse(ignoredBefore) : NaN;
  const byId = new Map(
    (Array.isArray(journal) ? journal : []).filter((e) => e && e.id).map((e) => [e.id, e])
  );

  return (history || [])
    .filter(
      (h) =>
        typeof h.closedAt === "string" &&
        inSessionDay(h.closedAt, start) &&
        (!Number.isFinite(since) || Date.parse(h.closedAt) >= since)
    )
    .map((h) => {
      const entry = byId.get(h.id) || null;
      return {
        symbol: h.symbol || null,
        side: h.side || null,
        outcome: h.outcome || null,
        rMultiple: h.rMultiple == null ? null : Number(h.rMultiple),
        closedAt: h.closedAt,
        // The journal's own status; null when no row matches. "approved" is a
        // decision no channel carried, which is not the same as delivered.
        delivery: entry ? entry.status || null : null,
        delivered: entry ? entry.status === "sent" : null,
        heldReason: entry && entry.heldReason ? entry.heldReason : null,
        counted: h.outcome === "loss",
      };
    })
    .sort((a, b) => String(a.closedAt).localeCompare(String(b.closedAt)));
}

module.exports = {
  check,
  todayState,
  dayKey,
  sessionDayStart,
  contributors,
  SESSION_DAY_START_HOUR,
  BASIS,
  BASIS_NOTE,
};
