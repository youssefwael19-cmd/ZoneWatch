/**
 * Market calendar: real holidays, early closes and session hours for the three
 * app markets.
 *
 * This sits beside the weekday session clock in sessions.js rather than
 * replacing it. The session clock decides where the cash session sits in the
 * day; this module adds the days the market does not trade and the days it
 * closes early.
 *
 *   XAUUSD  FX-style week (Sunday 22:00 UTC to Friday close) plus gold holidays
 *           (New Year's Day, Good Friday, Christmas Day) and early closes on
 *           Christmas Eve and New Year's Eve.
 *   NASDAQ  Nasdaq cash session plus the US equity holiday calendar and the
 *           13:00 New York early closes.
 *   BTCUSD  Always open, every day of the year.
 *
 * Times follow the same UTC approximations the rest of the app uses. Holiday
 * dates are real calendar dates, not weekday guesses.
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
  if (key === "NASDAQ" || key === "NAS100" || key === "NDX") return "NASDAQ";
  if (key === "BTCUSD") return "BTCUSD";
  if (!key) return "XAUUSD";
  return key;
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

  if (sym === "BTCUSD") {
    return { open: true, reason: null, holiday: null, earlyClose: false };
  }

  if (sym === "NASDAQ") {
    const holiday = sessions.usEquityHoliday(now);
    if (holiday) {
      return { open: false, reason: `closed for ${holiday}`, holiday, earlyClose: false };
    }
    const def = sessions.sessionDefs(now).find((d) => d.name === "NASDAQ");
    if (!def || !sessions.isOpen(def, now)) {
      return { open: false, reason: "outside the NASDAQ trading window", holiday: null, earlyClose: false };
    }
    const early = sessions.usEquityEarlyClose(now);
    if (early) {
      const closeMins = sessions.usEquityCloseMinutes(now);
      const mins = now.getUTCHours() * 60 + now.getUTCMinutes();
      if (mins >= closeMins) {
        return { open: false, reason: "NASDAQ closed early today", holiday: null, earlyClose: true };
      }
      return { open: true, reason: null, holiday: null, earlyClose: true };
    }
    return { open: true, reason: null, holiday: null, earlyClose: false };
  }

  // Gold and any FX-style market follow the FX week.
  const holiday = goldHoliday(now);
  if (holiday) {
    return { open: false, reason: `closed for ${holiday}`, holiday, earlyClose: false };
  }
  if (!sessions.marketState(now)) {
    return { open: false, reason: "closed for the weekend", holiday: null, earlyClose: false };
  }
  const early = goldEarlyClose(now);
  if (early) {
    const mins = now.getUTCHours() * 60 + now.getUTCMinutes();
    if (mins >= 18 * 60) {
      return { open: false, reason: "closed early for the holiday", holiday: null, earlyClose: true };
    }
    return { open: true, reason: null, holiday: null, earlyClose: true };
  }
  return { open: true, reason: null, holiday: null, earlyClose: false };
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
  if (sym === "BTCUSD") return null;
  if (!isOpen(sym, now)) return null;

  if (sym === "NASDAQ") {
    const def = sessions.sessionDefs(now).find((d) => d.name === "NASDAQ");
    if (!def) return null;
    const dayStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    return dayStart + def.open * 60000;
  }

  // Walk back in 15-minute steps until the market was shut, and return the
  // boundary. This makes the first minute after a holiday reopen start from
  // the reopen, not from a week ago.
  const step = 15 * 60 * 1000;
  let t = Math.floor(now.getTime() / step) * step;
  for (let i = 0; i < 14 * 24 * 4; i++) {
    const previous = new Date(t - step);
    if (!isOpen(sym, previous)) return t;
    t -= step;
  }
  return t;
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
  status,
  isOpen,
  weeklyOpenFor,
  sessionOpenedAt,
  sessionHolidaySuppressed,
  upcomingHolidays,
};
