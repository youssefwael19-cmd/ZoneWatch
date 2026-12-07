/**
 * Did the trade close near a news event?
 *
 * `newscalendar.json` has held the events since the blackout was added, and
 * until now nothing joined them to results. The question is cheap and concrete:
 * of the trades that lost, how many closed within a quarter of an hour of a
 * high-impact release in a currency they were exposed to?
 *
 * This is a join, not a filter. If losses cluster on events, a blackout window
 * is a two-line rule; if they do not, the hypothesis dies for free and no rule
 * is added to the book.
 *
 * Time windows are symmetric around the close, because the release that hurts
 * a trade is often the one that reversed it rather than the one at entry. Entry
 * proximity is counted separately, so the two questions stay apart.
 */

const fs = require("fs");
const stateDir = require("./stateDir");

const FILE = stateDir.file("newscalendar.json");
const CACHE_MS = 5 * 60 * 1000;

const PAIR = /^[A-Z]{6}$/;

function currenciesOf(symbol) {
  const s = String(symbol || "").toUpperCase();
  if (PAIR.test(s)) return [s.slice(0, 3), s.slice(3)];
  if (["XAUUSD", "XAGUSD", "BTCUSD", "ETHUSD"].includes(s)) return ["USD"];
  // Dollar-denominated indices are driven by the same US releases.
  if (["NASDAQ", "US30", "SPX500", "NAS100", "US500"].includes(s)) return ["USD"];
  return [];
}

/**
 * The calendar, read from disk directly.
 *
 * It is written by the news pipeline, not by this module, and it is not one of
 * the bundled state members — asking `stateFiles` for it throws, which a catch
 * would turn into "no news on file" forever. Read on a five-minute window: the
 * file changes rarely and the journal asks for it on every refresh.
 */
let cached = { at: 0, events: [] };

function loadEvents() {
  if (Date.now() - cached.at < CACHE_MS) return cached.events;
  try {
    const raw = fs.readFileSync(FILE, "utf-8").trim();
    const parsed = raw ? JSON.parse(raw) : null;
    const events = Array.isArray(parsed && parsed.events) ? parsed.events : [];
    const list = events
      .map((e) => ({ ...e, at: new Date(e.date || e.at || 0).getTime() }))
      .filter((e) => Number.isFinite(e.at));
    cached = { at: Date.now(), events: list };
    return list;
  } catch {
    cached = { at: Date.now(), events: [] };
    return [];
  }
}

function bookOf(rows) {
  const n = rows.length;
  const net = rows.reduce((a, r) => a + (Number.isFinite(Number(r.rNet)) ? Number(r.rNet) : Number(r.rMultiple) || 0), 0);
  const wins = rows.filter((r) => r.outcome === "win").length;
  const losses = rows.filter((r) => r.outcome === "loss").length;
  return {
    n,
    wins,
    losses,
    winrate: n ? Number(((wins / n) * 100).toFixed(1)) : null,
    totalR: Number(net.toFixed(2)),
    avgR: n ? Number((net / n).toFixed(3)) : null,
  };
}

/**
 * @param {object} args
 * @param {Array} args.trades   closed rows with symbol, at/openedAt, closedAt, outcome, rNet
 * @param {Array} [args.events] parsed events; read from disk when omitted
 * @param {number} [args.windowMinutes] how close counts as "near"
 * @param {string} [args.impact] "high" (default) or "any"
 */
function correlate({ trades = [], events = null, windowMinutes = 15, impact = "high" } = {}) {
  const all = Array.isArray(events) ? events : loadEvents();
  const wanted = all.filter(
    (e) => (impact === "any" ? true : String(e.impact || "").toLowerCase() === "high") && e.at > 0
  );
  const windowMs = Math.max(1, Number(windowMinutes) || 15) * 60000;

  const near = [];
  const far = [];
  const matches = [];
  for (const trade of Array.isArray(trades) ? trades : []) {
    if (!trade || trade.outcome == null) continue;
    const currencies = currenciesOf(trade.symbol);
    const closedAt = new Date(trade.closedAt || trade.at || 0).getTime();
    const openedAt = new Date(trade.at || trade.openedAt || 0).getTime();
    let hit = null;
    for (const event of wanted) {
      if (!currencies.includes(String(event.country || "").toUpperCase())) continue;
      const exitGap = Number.isFinite(closedAt) ? Math.abs(closedAt - event.at) : Infinity;
      const entryGap = Number.isFinite(openedAt) ? Math.abs(openedAt - event.at) : Infinity;
      const gap = Math.min(exitGap, entryGap);
      if (gap <= windowMs && (!hit || gap < hit.gap)) {
        hit = {
          event: event.title || "event",
          country: event.country || null,
          impact: event.impact || null,
          gapMinutes: Math.round(gap / 60000),
          atEntry: Number.isFinite(entryGap) && entryGap <= windowMs,
          atExit: Number.isFinite(exitGap) && exitGap <= windowMs,
        };
      }
    }
    if (hit) {
      near.push(trade);
      matches.push({
        symbol: trade.symbol,
        side: trade.side || null,
        outcome: trade.outcome,
        rNet: Number.isFinite(Number(trade.rNet)) ? Number(trade.rNet) : Number(trade.rMultiple) || 0,
        ...hit,
      });
    } else {
      far.push(trade);
    }
  }

  const nearBook = bookOf(near);
  const farBook = bookOf(far);
  return {
    windowMinutes: Math.round(windowMs / 60000),
    events: wanted.length,
    eventsOnFile: all.length,
    ...nearBook,
    // The comparison that matters: R on the trades that landed on an event
    // against R on the ones that did not.
    near: nearBook,
    far: farBook,
    deltaR: Number((nearBook.avgR == null || farBook.avgR == null ? 0 : nearBook.avgR - farBook.avgR).toFixed(3)),
    matches: matches.slice(-20),
    note: "closed trades within the window of a high-impact release in a currency the market is exposed to; a join, not a filter",
  };
}

module.exports = { correlate, currenciesOf, loadEvents };
