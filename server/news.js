/**
 * News and economic-calendar watcher.
 *
 * Two free, key-less sources:
 *   1. Economic calendar JSON (ForexFactory-style weekly feed)
 *   2. Headlines from financial RSS feeds
 *
 * Everything is cached so the app does not hammer the feeds, and every
 * network failure degrades to "we could not check news right now" instead
 * of breaking the dashboard.
 */

const CALENDAR_URL =
  process.env.CALENDAR_URL || "https://nfs.faireconomy.media/ff_calendar_thisweek.json";

/**
 * The calendar host rate-limits datacenter IPs (a Fly machine gets HTTP 429
 * within seconds of booting). When the direct fetch is refused, the same JSON
 * is pulled through a plain reader proxy, which is enough for a small weekly
 * file. Direct is always tried first, so normal hosting never depends on it.
 */
const CALENDAR_READER_URL = process.env.CALENDAR_READER_URL || `https://r.jina.ai/${CALENDAR_URL}`;

/** Last successful calendar, kept across restarts so a 429 cannot blind us. */
const CALENDAR_FILE = require("./stateDir").file("newscalendar.json");
const CALENDAR_MAX_AGE_MS = 36 * 60 * 60 * 1000;
const RETRY_AFTER_FAILURE_MS = 5 * 60 * 1000;

const RSS_FEEDS = [
  { name: "FXStreet", url: "https://www.fxstreet.com/rss/news" },
  { name: "Investing.com", url: "https://www.investing.com/rss/news_1.rss" },
];

// Currencies that move gold and the Nasdaq.
const RELEVANT_COUNTRIES = new Set(["USD", "US"]);

const CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes
// The warning is deliberately early. An hour of lead means a watcher cycle can
// be slow, rate-limited or restarting and still warn before the release.
const MINUTES_BEFORE_EVENT = 60; // "news risk" lead window
// An event used to be warnable only inside that lead window. If no cycle ran in
// it — the host was asleep, a deploy was in flight, the calendar was mid-retry —
// the release passed and the warning was never sent. Keeping the event for a
// while after it releases means the first cycle that does run still says "this
// just happened" instead of losing it.
const MINUTES_AFTER_EVENT = 30; // keep warning this long after the release

const cache = {
  calendar: { at: 0, data: null, error: null },
  headlines: { at: 0, data: null, error: null },
};

const IMPACT_ORDER = { high: 3, medium: 2, low: 1, holiday: 0 };

function impactRank(impact) {
  const key = String(impact || "").toLowerCase().trim();
  return IMPACT_ORDER[key] ?? 1;
}

/**
 * The calendar feed uses varying shapes across mirrors. This normalises
 * whatever we get into a consistent event object.
 */
function normaliseEvent(raw) {
  const title = raw.title || raw.event || raw.name;
  if (!title) return null;

  let when = raw.date || raw.datetime || raw.timestamp || raw.time;
  if (typeof when === "number") {
    // Some feeds use unix seconds, some milliseconds.
    when = new Date(when < 1e12 ? when * 1000 : when);
  }
  const date = when ? new Date(when) : null;
  if (!date || Number.isNaN(date.getTime())) return null;

  const country = String(raw.country || raw.currency || "").toUpperCase();

  return {
    title: String(title).trim(),
    country,
    impact: String(raw.impact || "medium").toLowerCase(),
    date: date.toISOString(),
    forecast: raw.forecast != null ? String(raw.forecast) : "",
    previous: raw.previous != null ? String(raw.previous) : "",
    actual: raw.actual != null ? String(raw.actual) : "",
  };
}

/** Rows out of a fetch body: plain JSON, or JSON embedded in reader output. */
function rowsFromText(text) {
  const trimmed = String(text || "").trim();
  if (trimmed.startsWith("[")) return JSON.parse(trimmed);
  const start = trimmed.indexOf("[{");
  const end = trimmed.lastIndexOf("}]");
  if (start < 0 || end <= start) throw new Error("Calendar feed was not valid JSON");
  return JSON.parse(trimmed.slice(start, end + 2));
}

async function fetchRows(url) {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(15000),
    headers: { "User-Agent": "trading-agent/1.0" },
  });
  if (!res.ok) throw new Error(`Calendar HTTP ${res.status}`);
  const rows = rowsFromText(await res.text());
  if (!Array.isArray(rows)) throw new Error("Calendar feed had an unexpected shape");
  return rows;
}

/** Remember the last good calendar so a restart starts with real events. */
function loadSavedCalendar() {
  try {
    const raw = require("fs").readFileSync(CALENDAR_FILE, "utf-8").trim();
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    const age = Date.now() - new Date(parsed.at).getTime();
    if (!Array.isArray(parsed.events) || !Number.isFinite(age) || age > CALENDAR_MAX_AGE_MS) return null;
    return parsed.events;
  } catch {
    return null;
  }
}

/**
 * Save the calendar, but not on every fetch.
 *
 * The weekly feed answers with the same rows for days at a time, and every save
 * carries a fresh `at`, so writeJson's comparison read could only ever report a
 * difference. Two cuts instead: the file is only written when the events moved,
 * and the save skips that doomed read.
 *
 * The hourly floor exists for loadSavedCalendar: its 36-hour window is measured
 * from `at`, and a file whose stamp only moves when events change could look
 * too old on a quiet weekend. One write an hour keeps the stamp recent without
 * rewriting identical rows every ten minutes.
 */
const CALENDAR_SAVE_GAP_MS = 60 * 60 * 1000;
let calendarSavedAt = 0;
let calendarSignature = null;

function saveCalendar(events) {
  const signature = JSON.stringify(events);
  const now = Date.now();
  if (signature === calendarSignature && now - calendarSavedAt < CALENDAR_SAVE_GAP_MS) return;
  try {
    require("./atomicWrite").writeJson(
      CALENDAR_FILE,
      { at: new Date(now).toISOString(), events },
      2,
      { compare: false }
    );
    calendarSavedAt = now;
    calendarSignature = signature;
  } catch {}
}

async function fetchCalendar() {
  const cached = cache.calendar;
  if (Date.now() - cached.at < CACHE_TTL_MS && cached.data && cached.data.length) {
    return cached;
  }

  // No network answer yet this run: start from the last good file, if recent.
  if (!cached.data || !cached.data.length) {
    const saved = loadSavedCalendar();
    if (saved) cache.calendar = { ...cached, data: saved, savedAt: true };
  }

  try {
    let rows;
    let source = "direct";
    try {
      rows = await fetchRows(CALENDAR_URL);
    } catch (directErr) {
      source = "reader";
      try {
        rows = await fetchRows(CALENDAR_READER_URL);
      } catch (readerErr) {
        throw new Error(`${directErr.message}; fallback: ${readerErr.message}`);
      }
    }

    const events = rows.map(normaliseEvent).filter(Boolean);
    if (!events.length) throw new Error("Calendar feed came back empty");

    cache.calendar = { at: Date.now(), data: events, error: null, source };
    saveCalendar(events);
  } catch (err) {
    // Keep whatever we have (memory or the saved file) and slow down retries so
    // a rate-limited host is not hammered every ten seconds.
    cache.calendar = {
      at: Date.now() - CACHE_TTL_MS + RETRY_AFTER_FAILURE_MS,
      data: cache.calendar.data || [],
      error: err.message,
    };
  }

  return cache.calendar;
}

function stripTags(value) {
  return String(value || "")
    .replace(/<!\[CDATA\[|\]\]>/g, "")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
}

function parseRss(xml, sourceName) {
  const items = [];
  const blocks = xml.split(/<item[\s>]/i).slice(1);
  for (const block of blocks.slice(0, 8)) {
    const title = block.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const link = block.match(/<link[^>]*>([\s\S]*?)<\/link>/i);
    const date = block.match(/<pubDate[^>]*>([\s\S]*?)<\/pubDate>/i);
    if (!title) continue;
    const published = date ? new Date(stripTags(date[1])) : null;
    items.push({
      title: stripTags(title[1]),
      link: link ? stripTags(link[1]) : "",
      source: sourceName,
      published: published && !Number.isNaN(published.getTime())
        ? published.toISOString()
        : null,
    });
  }
  return items;
}

async function fetchHeadlines() {
  if (Date.now() - cache.headlines.at < CACHE_TTL_MS && cache.headlines.data) {
    return cache.headlines;
  }

  const results = await Promise.all(
    RSS_FEEDS.map(async (feed) => {
      try {
        const res = await fetch(feed.url, {
          signal: AbortSignal.timeout(10000),
          headers: { "User-Agent": "trading-agent/1.0" },
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const xml = await res.text();
        return { items: parseRss(xml, feed.name), error: null, name: feed.name };
      } catch (err) {
        return { items: [], error: `${feed.name}: ${err.message}`, name: feed.name };
      }
    })
  );

  const items = results
    .flatMap((r) => r.items)
    .sort((a, b) => new Date(b.published || 0) - new Date(a.published || 0))
    .slice(0, 30);

  const errors = results.filter((r) => r.error).map((r) => r.error);

  cache.headlines = {
    at: Date.now(),
    data: items,
    error: errors.length === results.length ? errors.join("; ") : null,
  };

  return cache.headlines;
}

/**
 * The combined news picture for the dashboard:
 *  - upcoming relevant events, soonest first
 *  - whether we are inside a news-risk window right now
 *  - recent headlines
 */
async function getNewsSummary() {
  const [calendar, headlines] = await Promise.all([fetchCalendar(), fetchHeadlines()]);
  const now = Date.now();

  const relevant = (calendar.data || [])
    .filter((e) => RELEVANT_COUNTRIES.has(e.country))
    .map((e) => {
      const ms = new Date(e.date).getTime() - now;
      return {
        ...e,
        minutesUntil: Math.round(ms / 60000),
        isPast: ms < 0,
      };
    })
    .sort((a, b) => new Date(a.date) - new Date(b.date));

  const upcoming = relevant.filter((e) => !e.isPast && e.minutesUntil <= 24 * 60);

  // A high-impact event is warnable from an hour before it releases until half
  // an hour after: the release itself is inside the window, so a missed cycle
  // cannot make the event disappear before anyone has seen it.
  const highImpactSoon = relevant.filter(
    (e) =>
      e.minutesUntil <= MINUTES_BEFORE_EVENT &&
      e.minutesUntil >= -MINUTES_AFTER_EVENT &&
      impactRank(e.impact) >= 3
  );

  // Event alerts cover medium and high impact USD releases. Small events get
  // the alert but no trade idea; the alert itself says which is which.
  const alertEvents = relevant.filter(
    (e) =>
      impactRank(e.impact) >= 2 &&
      e.minutesUntil <= MINUTES_BEFORE_EVENT &&
      e.minutesUntil >= -MINUTES_AFTER_EVENT
  );
  // Recent releases, so the 15-minute follow-up can still find the event.
  const recent = relevant.filter((e) => e.isPast && e.minutesUntil >= -240);

  return {
    ok: true,
    checkedAt: new Date().toISOString(),
    calendarError: calendar.error,
    calendarSource: calendar.source || (calendar.savedAt ? "saved" : null),
    headlinesError: headlines.error,
    windowMinutes: MINUTES_BEFORE_EVENT,
    graceMinutes: MINUTES_AFTER_EVENT,
    highImpactSoon,
    alertEvents,
    recent,
    newsRisk: highImpactSoon.length > 0,
    upcoming: upcoming.slice(0, 25),
    headlines: headlines.data || [],
  };
}

/**
 * News blackout: are we within `minutes` either side of a high-impact USD
 * event? Used to suppress signals around releases, when a stop can be jumped
 * by a spike rather than reached by price action.
 */
async function getBlackout(minutes = 15) {
  const calendar = await fetchCalendar();
  const now = Date.now();
  const windowMs = Math.max(1, Number(minutes) || 15) * 60000;

  const active = (calendar.data || [])
    .filter((e) => RELEVANT_COUNTRIES.has(e.country) && impactRank(e.impact) >= 3)
    .map((e) => {
      const ms = new Date(e.date).getTime() - now;
      return { title: e.title, date: e.date, impact: e.impact, msUntil: ms };
    })
    .filter((e) => Math.abs(e.msUntil) <= windowMs)
    .sort((a, b) => Math.abs(a.msUntil) - Math.abs(b.msUntil));

  return {
    active: active.length > 0,
    minutes,
    events: active.map((e) => ({
      title: e.title,
      date: e.date,
      impact: e.impact,
      minutesUntil: Math.round(e.msUntil / 60000),
    })),
  };
}

module.exports = { getNewsSummary, getBlackout, saveCalendar };
