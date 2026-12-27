/**
 * Swiftedge order flow data for the Order flow tab.
 *
 * The browser never calls Swiftedge's JSON API. This module fetches the free
 * order-book and 1h candle endpoints on the server, caches each response for
 * 60 minutes, and keeps the last good response if a later refresh fails.
 * One order-book refresh appends one compact line to the monthly order-flow log.
 */

const fs = require("fs");
const path = require("path");
const stateDir = require("./stateDir");

const MARKETS = {
  gold: { market: "gold", label: "Gold", coin: "gold" },
  btc: { market: "btc", label: "Bitcoin", coin: "btc" },
};
const API_BASE = "https://swiftedge.uk/api/v1";
const CACHE_MS = 60 * 60 * 1000;
const LOG_MAX_BYTES = 5 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 12000;

function defaultLogFile() {
  const dir = process.env.ORDERFLOW_LOG_DIR || "/data";
  try {
    fs.mkdirSync(dir, { recursive: true });
    return path.join(dir, "orderflow-log.jsonl");
  } catch {
    try {
      return stateDir.file("orderflow-log.jsonl");
    } catch {
      return path.join(__dirname, "..", "orderflow-log.jsonl");
    }
  }
}

function validateBook(data) {
  if (!data || typeof data !== "object") throw new Error("empty order book response");
  if (!Number.isFinite(Number(data.mid_price))) throw new Error("order book response has no mid_price");
  if (!Array.isArray(data.largest_bids) || !Array.isArray(data.largest_asks)) {
    throw new Error("order book response has no walls");
  }
}

function validateCandles(data) {
  if (!data || !Array.isArray(data.candles)) throw new Error("candles response has no candles");
}

function createOrderflow(options = {}) {
  const cacheMs = Number(options.cacheMs) > 0 ? Number(options.cacheMs) : CACHE_MS;
  const fetchImpl = options.fetchImpl || ((url, opts) => fetch(url, opts));
  const now = options.now || (() => Date.now());
  const logFile = options.logFile || defaultLogFile;
  const logMaxBytes = Number(options.logMaxBytes) > 0 ? Number(options.logMaxBytes) : LOG_MAX_BYTES;
  const slots = {};

  for (const key of Object.keys(MARKETS)) {
    slots[key] = {
      book: { data: null, fetchedAt: 0, error: null, inflight: null },
      candles: { data: null, fetchedAt: 0, error: null, inflight: null },
    };
  }

  function currentLogFile() {
    return typeof logFile === "function" ? logFile() : logFile;
  }

  function appendLog(entry) {
    try {
      const file = currentLogFile();
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const at = now();
      const ym = new Date(at).toISOString().slice(0, 7);
      if (fs.existsSync(file)) {
        const stat = fs.statSync(file);
        const stamp = new Date(stat.mtimeMs).toISOString().slice(0, 7);
        if (stat.size >= logMaxBytes || stamp !== ym) {
          const base = file.replace(/\.jsonl$/i, "");
          let target = `${base}-${stamp}.jsonl`;
          let n = 1;
          while (fs.existsSync(target)) target = `${base}-${stamp}-${n++}.jsonl`;
          fs.renameSync(file, target);
        }
      }
      fs.appendFileSync(file, JSON.stringify(entry) + "\n");
    } catch (err) {
      console.error(`[orderflow] log write failed: ${err.message}`);
    }
  }

  async function fetchPart(market, kind) {
    const meta = MARKETS[market];
    const slot = slots[market][kind];
    if (slot.inflight) return slot.inflight;
    const url =
      kind === "book"
        ? `${API_BASE}/order-book?market=${encodeURIComponent(meta.market)}`
        : `${API_BASE}/candles?market=${encodeURIComponent(meta.market)}`;
    slot.inflight = (async () => {
      try {
        const res = await fetchImpl(url, {
          headers: { Accept: "application/json" },
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        });
        if (!res.ok) throw new Error(`Swiftedge ${kind} returned HTTP ${res.status}`);
        const data = await res.json();
        if (kind === "book") validateBook(data);
        else validateCandles(data);
        slot.data = data;
        slot.fetchedAt = now();
        slot.error = null;
        if (kind === "book") {
          appendLog({
            time: new Date(slot.fetchedAt).toISOString(),
            market,
            mid_price: data.mid_price,
            imbalance: data.imbalance,
            bid_walls: (data.largest_bids || []).slice(0, 2).map((w) => ({
              price: w.price,
              size_usd: w.size_usd,
            })),
            ask_walls: (data.largest_asks || []).slice(0, 2).map((w) => ({
              price: w.price,
              size_usd: w.size_usd,
            })),
          });
        }
      } catch (err) {
        slot.error = err && err.message ? err.message : String(err);
      } finally {
        slot.inflight = null;
      }
    })();
    return slot.inflight;
  }

  function partMeta(slot, at) {
    const hasData = Boolean(slot.data);
    const ageMs = hasData ? Math.max(0, at - slot.fetchedAt) : null;
    return {
      ok: hasData,
      fetchedAt: hasData ? new Date(slot.fetchedAt).toISOString() : null,
      ageSeconds: ageMs == null ? null : Math.round(ageMs / 1000),
      stale: Boolean(hasData && slot.error),
      error: slot.error || null,
    };
  }

  async function getOrderflow(market) {
    const key = String(market || "").toLowerCase();
    if (!MARKETS[key]) {
      const err = new Error("market must be gold or btc");
      err.status = 400;
      throw err;
    }
    const at = now();
    const marketSlots = slots[key];
    const pending = [];
    for (const kind of ["book", "candles"]) {
      const slot = marketSlots[kind];
      const age = slot.data ? at - slot.fetchedAt : Infinity;
      if (!slot.data || age >= cacheMs) pending.push(fetchPart(key, kind));
    }
    if (pending.length) await Promise.all(pending);
    const atEnd = now();
    const bookSlot = marketSlots.book;
    const candlesSlot = marketSlots.candles;
    const bookMeta = partMeta(bookSlot, atEnd);
    const candleMeta = partMeta(candlesSlot, atEnd);
    const book = bookSlot.data
      ? {
          ...bookMeta,
          updated: bookSlot.data.updated || null,
          mid_price: bookSlot.data.mid_price,
          imbalance: bookSlot.data.imbalance,
          bids_total_usd: bookSlot.data.bids_total_usd,
          asks_total_usd: bookSlot.data.asks_total_usd,
          largest_bids: bookSlot.data.largest_bids || [],
          largest_asks: bookSlot.data.largest_asks || [],
        }
      : bookMeta;
    const candles = candlesSlot.data
      ? {
          ...candleMeta,
          timeframe: candlesSlot.data.timeframe || "1h",
          updated: candlesSlot.data.updated || null,
          candles: candlesSlot.data.candles || [],
        }
      : candleMeta;
    const ok = Boolean(book.ok || candles.ok);
    return {
      ok,
      market: key,
      label: MARKETS[key].label,
      cacheMinutes: Math.round(cacheMs / 60000),
      checkedAt: new Date(atEnd).toISOString(),
      book,
      candles,
      ...(ok ? {} : { error: book.error || candles.error || "Could not load Swiftedge data" }),
    };
  }

  return { getOrderflow, logPath: currentLogFile, _slots: slots };
}

module.exports = { createOrderflow, MARKETS, CACHE_MS, LOG_MAX_BYTES };
