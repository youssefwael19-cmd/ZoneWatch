/**
 * What the spread actually was, hour by hour, from the app's own quotes.
 *
 * The table in costs.js is a constant and the bridge's live reading only exists
 * when a terminal is connected to it. Between those two, the app has been
 * charging a modelled spread and calling the result net. The quote stream
 * already carries a bid and an ask wherever the provider sends them, so the
 * cheapest honest observation is to keep what was seen: per market, per UTC
 * hour, a capped sample of the spread.
 *
 * The point is the rollover window and the news spike. A guard that compares a
 * live quote with a model cannot tell "wide for this market" from "wide for
 * this hour"; one that compares it with what this market usually quotes at this
 * hour can. `hourBaseline` is that number, and it is used only when there are
 * enough samples to mean something.
 *
 * Samples are capped by dropping every other old value when the bucket fills,
 * which keeps the bucket describing the whole day rather than the last minute.
 * Writes are throttled: the watch cycle runs every ten seconds and the median
 * does not need to be on disk that often.
 */

const fs = require("fs");
const { writeJson } = require("./atomicWrite");
const stateDir = require("./stateDir");

const FILE = stateDir.file("spreadsamples.json");
const MAX_SAMPLES = 60;
const FLUSH_MS = 5 * 60 * 1000;
const MIN_SAMPLES = 8;

let cache = null;
let lastWrite = 0;

function load() {
  if (cache) return cache;
  try {
    // Read directly, not through stateFiles: this file is not one of the ten
    // bundled members, and `text()` throws for a non-member. Swallowed by the
    // catch below, that made every restart start from no samples at all.
    const raw = fs.readFileSync(FILE, "utf-8").trim();
    const parsed = raw ? JSON.parse(raw) : null;
    cache =
      parsed && typeof parsed === "object"
        ? { symbols: parsed.symbols && typeof parsed.symbols === "object" ? parsed.symbols : {} }
        : { symbols: {} };
  } catch {
    cache = { symbols: {} };
  }
  return cache;
}

function save(state) {
  try {
    writeJson(FILE, state, 1);
    lastWrite = Date.now();
  } catch {
    // A measurement that cannot be written must not stop the watch cycle.
  }
}

function bucket(state, symbol, hour) {
  const symbolRow = state.symbols[symbol] || (state.symbols[symbol] = { hours: {} });
  return symbolRow.hours[hour] || (symbolRow.hours[hour] = { n: 0, samples: [], lastAt: null });
}

/**
 * Record the bid/ask spread of every quote that carries one.
 * @param {Array<{symbol:string,bid:number,ask:number}>} quotes
 * @returns {{recorded:number}}
 */
function record(quotes, now = new Date()) {
  if (!Array.isArray(quotes) || !quotes.length) return { recorded: 0 };
  const state = load();
  const hour = now.getUTCHours();
  let recorded = 0;

  for (const q of quotes) {
    const symbol = String((q && q.symbol) || "").toUpperCase();
    const bid = Number(q && q.bid);
    const ask = Number(q && q.ask);
    if (!symbol || !Number.isFinite(bid) || !Number.isFinite(ask) || !(ask > bid)) continue;
    const spread = Number((ask - bid).toFixed(8));
    if (!(spread > 0)) continue;
    const slot = bucket(state, symbol, hour);
    slot.n += 1;
    slot.lastAt = now.toISOString();
    slot.samples.push(spread);
    if (slot.samples.length > MAX_SAMPLES) {
      slot.samples = slot.samples.filter((_, i) => i % 2 === 1);
    }
    recorded += 1;
  }

  if (recorded && Date.now() - lastWrite >= FLUSH_MS) save(state);
  return { recorded };
}

function medianOf(values) {
  const sorted = values.filter((v) => Number.isFinite(v) && v > 0).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * The spread this market usually quotes at this UTC hour, when there is enough
 * evidence to say so. Null otherwise — the caller falls back to the model.
 */
function hourBaseline(symbol, hour, minSamples = MIN_SAMPLES) {
  const state = load();
  const symbolRow = state.symbols[String(symbol || "").toUpperCase()];
  if (!symbolRow) return null;
  const slot = symbolRow.hours[String(hour)];
  if (!slot || slot.n < minSamples) return null;
  const units = medianOf(slot.samples);
  if (!(units > 0)) return null;
  return { units: Number(units.toFixed(8)), n: slot.n, source: "observed-hour" };
}

/** Everything sampled so far, for the readout. Read-only. */
function summary() {
  const state = load();
  const rows = [];
  for (const [symbol, symbolRow] of Object.entries(state.symbols)) {
    for (const [hour, slot] of Object.entries(symbolRow.hours || {})) {
      const units = medianOf(slot.samples || []);
      if (units == null) continue;
      rows.push({
        symbol,
        hour: Number(hour),
        n: slot.n,
        median: Number(units.toFixed(8)),
        lastAt: slot.lastAt,
      });
    }
  }
  return {
    markets: new Set(rows.map((r) => r.symbol)).size,
    rows: rows.sort((a, b) => a.symbol.localeCompare(b.symbol) || a.hour - b.hour),
    minSamples: MIN_SAMPLES,
    note: "Only quotes that carried both a bid and an ask are counted; the model in costs.js is used when a market-hour has fewer than the minimum.",
  };
}

module.exports = { record, hourBaseline, summary, MIN_SAMPLES };
