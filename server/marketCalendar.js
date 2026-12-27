/**
 * Market calendar: real holidays, early closes and session hours for the three
 * app markets.
 *
 * This sits beside the weekday session clock in sessions.js rather than
 * replacing it. The session clock decides where the cash session sits in the
 * day; this module adds the days the market does not trade and the days it
 * closes early.
 *
 *   XAUUSD  Exness gold hours (Sunday 23:05 UTC open, Mon-Thu 21:58 break,
 *           23:00:30-23:02 close-only, Friday 21:58 close), one hour earlier
 *           in US summer, plus gold holidays and early closes.
 *   NASDAQ  Exness USTEC CFD hours (Sunday 23:05 UTC open, Mon-Thu 22:00-23:00
 *           break with close-only edges, Friday 21:55 close), one hour earlier
 *           in US summer, plus the US equity holiday calendar and early closes.
 *   BTCUSD  24/7 except Exness weekend maintenance: Saturday 05:00-09:00 UTC
 *           (04:00-08:00 in US summer) and Sunday 05:00-09:00 UTC year-round.
 *
 * All times live in the one EXNESS_HOURS table below. Holiday dates are real
 * calendar dates, not weekday guesses.
 */

const sessions = require("./sessions");

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

const MARKET_LABELS = {
  XAUUSD: "Gold (XAUUSD)",
  NASDAQ: "Nasdaq 100",
  BTCUSD: "Bitcoin (BTCUSD)",
};

function pad(n) {
  return String(n).padStart(2, "0");
}

function dateKey(date) {
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

function dateLabel(isoOrDate) {
  const date = isoOrDate instanceof Date ? isoOrDate : new Date(isoOrDate);
  if (Number.isNaN(date.getTime())) return "";
  return `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
}

function marketLabel(symbol) {
  return MARKET_LABELS[symbol] || String(symbol || "Market");
}

function normaliseSymbol(symbol) {
  const key = String(symbol == null ? "" : symbol)
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
  if (key === "NASDAQ" || key === "NAS100" || key === "NDX" || key === "USTEC") return "NASDAQ";
  if (key === "BTCUSD") return "BTCUSD";
  if (!key) return "XAUUSD";
  return key;
}

/* ------------------------------------------------------------------ *
 * Exness trading hours — the single table to edit
 *
 * Minutes/seconds are UTC from midnight. Each phase is
 * { from, to, open, phase? }. `open: true` is the full-open window; close-only,
 * daily break, weekend and maintenance all refuse new orders (open: false).
 *
 * US DST (second Sunday in March to first Sunday in November) moves every
 * boundary one hour earlier, except BTCUSD Sunday maintenance, which Exness
 * lists as 05:00-09:00 UTC all year.
 * ------------------------------------------------------------------ */

const DAY_SECONDS = 24 * 60 * 60;
const H = 60 * 60;
const M = 60;
const CLOSED_DAY = [{ from: 0, to: DAY_SECONDS, open: false, phase: "weekend" }];
const ALL_OPEN_DAY = [{ from: 0, to: DAY_SECONDS, open: true }];

const EXNESS_HOURS = {
  XAUUSD: {
    summerShiftSeconds: H,
    summerFixedDays: [],
    sunday: [
      { from: 0, to: 23 * H + 1 * M + 30, open: false, phase: "weekend" },
      { from: 23 * H + 1 * M + 30, to: 23 * H + 5 * M, open: false, phase: "close-only" },
      { from: 23 * H + 5 * M, to: DAY_SECONDS, open: true },
    ],
    mondayToThursday: [
      { from: 0, to: 21 * H + 58 * M, open: true },
      { from: 21 * H + 58 * M, to: 23 * H + 30, open: false, phase: "daily-break" },
      { from: 23 * H + 30, to: 23 * H + 2 * M, open: false, phase: "close-only" },
      { from: 23 * H + 2 * M, to: DAY_SECONDS, open: true },
    ],
    friday: [
      { from: 0, to: 21 * H + 58 * M, open: true },
      { from: 21 * H + 58 * M, to: DAY_SECONDS, open: false, phase: "weekend" },
    ],
    saturday: CLOSED_DAY,
  },
  NASDAQ: {
    // Exness calls the Nasdaq CFD USTEC. These replace the US cash-session
    // hours for signal evaluation.
    summerShiftSeconds: H,
    summerFixedDays: [],
    sunday: [
      { from: 0, to: 23 * H, open: false, phase: "weekend" },
      { from: 23 * H, to: 23 * H + 5 * M, open: false, phase: "close-only" },
      { from: 23 * H + 5 * M, to: DAY_SECONDS, open: true },
    ],
    mondayToThursday: [
      { from: 0, to: 21 * H + 59 * M, open: true },
      { from: 21 * H + 59 * M, to: 22 * H, open: false, phase: "close-only" },
      { from: 22 * H, to: 23 * H, open: false, phase: "daily-break" },
      { from: 23 * H, to: 23 * H + 1 * M, open: false, phase: "close-only" },
      { from: 23 * H + 1 * M, to: DAY_SECONDS, open: true },
    ],
    friday: [
      { from: 0, to: 21 * H + 55 * M, open: true },
      { from: 21 * H + 55 * M, to: DAY_SECONDS, open: false, phase: "weekend" },
    ],
    saturday: CLOSED_DAY,
  },
  BTCUSD: {
    summerShiftSeconds: H,
    summerFixedDays: [0], // Exness lists Sunday maintenance 05:00-09:00 UTC all year
    sunday: [
      { from: 0, to: 5 * H, open: true },
      { from: 5 * H, to: 9 * H, open: false, phase: "maintenance" },
      { from: 9 * H, to: DAY_SECONDS, open: true },
    ],
    mondayToThursday: ALL_OPEN_DAY,
    friday: ALL_OPEN_DAY,
    saturday: [
      { from: 0, to: 5 * H, open: true },
      { from: 5 * H, to: 9 * H, open: false, phase: "maintenance" },
      { from: 9 * H, to: DAY_SECONDS, open: true },
    ],
  },
};

function exnessDayKey(day) {
  if (day === 0) return "sunday";
  if (day === 6) return "saturday";
  if (day === 5) return "friday";
  return "mondayToThursday";
}

/** Shifted phases for one UTC day, or null for a symbol not in the table. */
function exnessDayPhases(symbol, date) {
  const sym = normaliseSymbol(symbol);
  const table = EXNESS_HOURS[sym];
  if (!table) return null;
  const day = date.getUTCDay();
  const raw = table[exnessDayKey(day)] || CLOSED_DAY;
  const shift =
    sessions.isUSADst(date) && !table.summerFixedDays.includes(day) ? table.summerShiftSeconds : 0;
  if (!shift) return raw;
  return raw.map((p) => ({
    ...p,
    from: p.from === 0 ? 0 : Math.max(0, p.from - shift),
    to: p.to === DAY_SECONDS ? DAY_SECONDS : p.to - shift,
  }));
}

function exnessPhaseNow(symbol, now) {
  const phases = exnessDayPhases(symbol, now);
  if (!phases) return null;
  const secs = now.getUTCHours() * H + now.getUTCMinutes() * M + now.getUTCSeconds();
  const phase = phases.find((p) => secs >= p.from && secs < p.to) || {
    from: 0,
    to: DAY_SECONDS,
    open: false,
    phase: "closed",
  };
  return { phase, phases };
}

function phaseReason(phase) {
  if (phase.phase === "close-only") return "close-only mode on Exness";
  if (phase.phase === "daily-break") return "daily break on Exness";
  if (phase.phase === "maintenance") return "Exness server maintenance";
  if (phase.phase === "weekend") return "closed for the weekend";
  return "closed on Exness";
}

/* ------------------------------------------------------------------ *
 * Holiday calendars
 * ------------------------------------------------------------------ */

const goldHolidayCache = new Map();

/** Gold holidays that fall on a weekday. Weekend dates are already closed. */
function goldHolidayMap(year) {
  const hit = goldHolidayCache.get(year);
  if (hit) return hit;
  const map = new Map();
  const add = (date, name) => {
    const dow = date.getUTCDay();
    if (dow === 0 || dow === 6) return;
    map.set(dateKey(date), name);
  };
  add(new Date(Date.UTC(year, 0, 1)), "New Year's Day");
  const goodFriday = sessions.easterSunday(year);
  goodFriday.setUTCDate(goodFriday.getUTCDate() - 2);
  add(goodFriday, "Good Friday");
  add(new Date(Date.UTC(year, 11, 25)), "Christmas Day");
  goldHolidayCache.set(year, map);
  return map;
}

function goldHoliday(date) {
  const year = date.getUTCFullYear();
  const key = dateKey(date);
  return goldHolidayMap(year).get(key) || goldHolidayMap(year + 1).get(key) || null;
}

/** Early closes: Christmas Eve and New Year's Eve at 18:00 UTC (13:00 NY). */
function goldEarlyClose(date) {
  if (goldHoliday(date)) return null;
  const year = date.getUTCFullYear();
  const key = dateKey(date);
  const dow = date.getUTCDay();
  if (dow === 0 || dow === 6) return null;
  if (key === dateKey(new Date(Date.UTC(year, 11, 24)))) return "18:00 UTC";
  if (key === dateKey(new Date(Date.UTC(year, 11, 31)))) return "18:00 UTC";
  return null;
}

/** The holiday name for this market on this date, or null. */
function holidayFor(symbol, date) {
  const sym = normaliseSymbol(symbol);
  if (sym === "BTCUSD") return null;
  if (sym === "NASDAQ") return sessions.usEquityHoliday(date);
  return goldHoliday(date);
}

function earlyCloseFor(symbol, date) {
  const sym = normaliseSymbol(symbol);
  if (sym === "BTCUSD") return null;
  if (sym === "NASDAQ") return sessions.usEquityEarlyClose(date) ? "13:00 New York" : null;
  return goldEarlyClose(date);
}

/* ------------------------------------------------------------------ *
 * Open state
 * ------------------------------------------------------------------ */

/**
 * Is this market open now, and if not, why?
 *
 * @returns {{open: boolean, reason: string|null, holiday: string|null, earlyClose: boolean}}
 */
function status(symbol, now = new Date()) {
  const sym = normaliseSymbol(symbol);
  const table = EXNESS_HOURS[sym];

  if (!table) {
    // Unknown markets keep the old FX-style week.
    const holiday = goldHoliday(now);
    if (holiday) {
      return { open: false, reason: `closed for ${holiday}`, holiday, earlyClose: false, phase: "holiday" };
    }
    if (!sessions.marketState(now)) {
      return { open: false, reason: "closed for the weekend", holiday: null, earlyClose: false, phase: "weekend" };
    }
    return { open: true, reason: null, holiday: null, earlyClose: false, phase: "open" };
  }

  if (sym === "BTCUSD") {
    const cur = exnessPhaseNow(sym, now);
    if (!cur.phase.open) {
      return {
        open: false,
        reason: phaseReason(cur.phase),
        holiday: null,
        earlyClose: false,
        phase: cur.phase.phase || "closed",
      };
    }
    return { open: true, reason: null, holiday: null, earlyClose: false, phase: "open" };
  }

  if (sym === "NASDAQ") {
    const holiday = sessions.usEquityHoliday(now);
    if (holiday) {
      return { open: false, reason: `closed for ${holiday}`, holiday, earlyClose: false, phase: "holiday" };
    }
    const cur = exnessPhaseNow(sym, now);
    if (!cur.phase.open) {
      return {
        open: false,
        reason: phaseReason(cur.phase),
        holiday: null,
        earlyClose: false,
        phase: cur.phase.phase || "closed",
      };
    }
    const early = sessions.usEquityEarlyClose(now);
    if (early) {
      const closeMins = sessions.usEquityCloseMinutes(now);
      const mins = now.getUTCHours() * 60 + now.getUTCMinutes();
      if (mins >= closeMins) {
        return { open: false, reason: "NASDAQ closed early today", holiday: null, earlyClose: true, phase: "early-close" };
      }
      return { open: true, reason: null, holiday: null, earlyClose: true, phase: "open" };
    }
    return { open: true, reason: null, holiday: null, earlyClose: false, phase: "open" };
  }

  // XAUUSD
  const holiday = goldHoliday(now);
  if (holiday) {
    return { open: false, reason: `closed for ${holiday}`, holiday, earlyClose: false, phase: "holiday" };
  }
  const cur = exnessPhaseNow(sym, now);
  if (!cur.phase.open) {
    return {
      open: false,
      reason: phaseReason(cur.phase),
      holiday: null,
      earlyClose: false,
      phase: cur.phase.phase || "closed",
    };
  }
  const early = goldEarlyClose(now);
  if (early) {
    const mins = now.getUTCHours() * 60 + now.getUTCMinutes();
    if (mins >= 18 * 60) {
      return { open: false, reason: "closed early for the holiday", holiday: null, earlyClose: true, phase: "early-close" };
    }
    return { open: true, reason: null, holiday: null, earlyClose: true, phase: "open" };
  }
  return { open: true, reason: null, holiday: null, earlyClose: false, phase: "open" };
}

function isOpen(symbol, now = new Date()) {
  return status(symbol, now).open;
}

/** Legacy name used by the market clock. */
function weeklyOpenFor(symbol, now = new Date()) {
  return isOpen(symbol, now);
}

/** When the current open session for this market started (ms), or null if shut. */
function sessionOpenedAt(symbol, now = new Date()) {
  const sym = normaliseSymbol(symbol);
  const table = EXNESS_HOURS[sym];
  if (!table) {
    if (!isOpen(sym, now)) return null;
    const step = 15 * 60 * 1000;
    let t = Math.floor(now.getTime() / step) * step;
    for (let i = 0; i < 14 * 24 * 4; i++) {
      const previous = new Date(t - step);
      if (!isOpen(sym, previous)) return t;
      t -= step;
    }
    return t;
  }
  if (!isOpen(sym, now)) return null;
  const cur = exnessPhaseNow(sym, now);
  if (!cur || !cur.phase.open) return null;
  const todayStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  if (cur.phase.from > 0) return todayStart + cur.phase.from * 1000;

  // The current phase started at midnight. Walk back through previous days
  // whose last phase ran to midnight while open, to find the real open minute.
  let startMs = todayStart;
  let dayStart = todayStart;
  for (let i = 0; i < 10; i++) {
    const prevDate = new Date(dayStart - 86400000);
    const prevPhases = exnessDayPhases(sym, prevDate);
    const last = prevPhases && prevPhases[prevPhases.length - 1];
    if (!last || !last.open || last.to !== DAY_SECONDS) break;
    startMs = dayStart - 86400000 + last.from * 1000;
    dayStart -= 86400000;
    if (last.from > 0) break;
  }
  return startMs;
}

/**
 * First full-open minute strictly at or after `now` (next phase start).
 * On a holiday day the whole day is skipped. Null for an unknown symbol.
 */
function nextOpen(symbol, now = new Date()) {
  const sym = normaliseSymbol(symbol);
  if (!EXNESS_HOURS[sym]) return null;
  const nowMs = now.getTime();
  const baseDay = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  for (let d = 0; d < 8; d++) {
    const dayStart = baseDay + d * 86400000;
    const date = new Date(dayStart);
    if (holidayFor(sym, date)) continue;
    const phases = exnessDayPhases(sym, date);
    for (const p of phases) {
      if (!p.open) continue;
      const fromMs = dayStart + p.from * 1000;
      if (fromMs >= nowMs) return new Date(fromMs);
    }
  }
  return null;
}

/* ------------------------------------------------------------------ *
 * Session notices on holidays
 * ------------------------------------------------------------------ */

/** Generic session alerts are silence on a day the market is shut. */
function sessionHolidaySuppressed(name, date) {
  if (name === "NASDAQ" || name === "New York") {
    return Boolean(holidayFor("NASDAQ", date) || holidayFor("XAUUSD", date));
  }
  if (name === "Forex market") {
    return Boolean(holidayFor("XAUUSD", date));
  }
  return Boolean(holidayFor("XAUUSD", date));
}

/** Holiday rows for the next `days` days, for the three notices. */
function upcomingHolidays(now = new Date(), days = 3) {
  const out = [];
  const base = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  for (const symbol of ["XAUUSD", "NASDAQ"]) {
    for (let offset = 0; offset <= days; offset++) {
      const date = new Date(base + offset * 86400000);
      const name = holidayFor(symbol, date);
      if (!name) continue;
      out.push({
        symbol,
        market: marketLabel(symbol),
        name,
        date: date.toISOString(),
        dateKey: dateKey(date),
        startMs: date.getTime(),
        endMs: date.getTime() + 86400000,
      });
    }
  }
  return out;
}

module.exports = {
  MARKETS: ["XAUUSD", "NASDAQ", "BTCUSD"],
  marketLabel,
  normaliseSymbol,
  dateKey,
  dateLabel,
  holidayFor,
  earlyCloseFor,
  EXNESS_HOURS,
  status,
  isOpen,
  weeklyOpenFor,
  sessionOpenedAt,
  nextOpen,
  exnessDayPhases,
  sessionHolidaySuppressed,
  upcomingHolidays,
};
