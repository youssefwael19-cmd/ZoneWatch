/**
 * Live bid and ask from the broker, so a trade's cost is a quote, not a table.
 *
 * The cost table in costs.js is a constant: it describes a quiet afternoon and
 * cannot know that gold widened at the rollover. Until now the only observed
 * spread came from the MT5 bridge, so an install without that machine charged
 * every trade a model number and honestly marked it "cost not recorded".
 *
 * OANDA's v20 REST API answers with a bid and an ask per instrument from the
 * cloud, with no terminal and no VPS. This module asks it one question — what
 * is the spread right now — and returns the answer or an error. It never
 * invents a number: a missing key, a timeout or a refused request is a failure
 * that the trade records as "cost not recorded".
 *
 * The key and account id live in settings.json on the server (owner-only), are
 * never returned to the browser, and are never written to the page.
 */

const settings = require("./settings");
const oanda = require("./brokers/oanda");

// OANDA's practice and live accounts are different hosts; a practice token is
// refused by the live one, which is why the account type is a saved setting
// rather than a guess.
const HOSTS = {
  practice: "https://api-fxpractice.oanda.com",
  live: "https://api-fxtrade.oanda.com",
};

// A quote this old is still "the spread now" for a trade opened seconds later,
// and it keeps one dashboard cycle from asking the broker the same question
// for every market.
const FRESH_MS = 15 * 1000;
const TIMEOUT_MS = 4000;

const cache = new Map(); // symbol -> { bid, ask, units, at }
let lastAttemptAt = null;
let lastOkAt = null;
let lastError = null;

/** What is saved, without ever handing the token back. */
function config() {
  const direct = settings.getExecConfig().direct || {};
  const environment = direct.environment === "live" ? "live" : "practice";
  return {
    provider: direct.provider || "oanda",
    environment,
    token: String(direct.token || "").trim(),
    accountId: String(direct.accountId || "").trim(),
    base: direct.baseUrl ? String(direct.baseUrl).replace(/\/$/, "") : HOSTS[environment],
  };
}

/** Is there enough saved to ask the broker? */
function configured() {
  const cfg = config();
  return cfg.provider === "oanda" && Boolean(cfg.token && cfg.accountId);
}

/**
 * Spread in the instrument's own price units.
 *
 * Both sides must be real, positive quotes and the ask must not be below the
 * bid. Anything else returns null — a bad quote is not a cost of zero.
 */
function spreadUnits({ bid, ask } = {}) {
  const b = Number(bid);
  const a = Number(ask);
  if (!Number.isFinite(b) || !Number.isFinite(a) || b <= 0 || a <= 0 || a < b) return null;
  const units = Number((a - b).toPrecision(10));
  return units > 0 ? units : null;
}

/**
 * The spread as a share of the risk: the same maths the book uses for every
 * cost, so lot size cancels out and a tight stop pays more.
 */
function spreadR({ bid, ask, entry, stop } = {}) {
  const units = spreadUnits({ bid, ask });
  const risk = Math.abs(Number(entry) - Number(stop));
  if (units == null || !(risk > 0)) return null;
  return Number((units / risk).toFixed(4));
}

/** Turn one OANDA price object into the shape the rest of the app reads. */
function quoteFromPrice(symbol, price, at = null) {
  const bid = Number(price && price.bids && price.bids[0] && price.bids[0].price);
  const ask = Number(price && price.asks && price.asks[0] && price.asks[0].price);
  const units = spreadUnits({ bid, ask });
  if (units == null) return { ok: false, error: "the broker returned no usable bid/ask" };
  return {
    ok: true,
    symbol,
    bid,
    ask,
    units,
    at: at || (price && price.time) || new Date().toISOString(),
  };
}

/**
 * Ask the broker for one market's quote.
 *
 * `fetchImpl`, `cfg` and `timeout` exist so the conversion and the failure path
 * can be checked with fixed fixtures, without a network or a real key.
 */
async function quote(symbol, { fetchImpl = fetch, cfg = config(), timeout = TIMEOUT_MS } = {}) {
  if (!cfg.token || !cfg.accountId) return { ok: false, error: "no broker key saved" };
  if (cfg.provider && cfg.provider !== "oanda") {
    return { ok: false, error: "the saved broker is not OANDA" };
  }

  const instrument = oanda.instrumentFor(symbol);
  const url =
    `${cfg.base}/v3/accounts/${encodeURIComponent(cfg.accountId)}/pricing` +
    `?instruments=${encodeURIComponent(instrument)}`;

  lastAttemptAt = new Date().toISOString();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const res = await fetchImpl(url, {
      headers: { Authorization: `Bearer ${cfg.token}`, Accept: "application/json" },
      signal: controller.signal,
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      const detail = body.errorMessage || body.errorCode || `HTTP ${res.status}`;
      lastError = String(detail).slice(0, 300);
      return { ok: false, error: lastError, status: res.status };
    }
    const row = (body.prices || [])[0];
    const result = quoteFromPrice(symbol, row);
    if (!result.ok) {
      lastError = result.error;
      return result;
    }
    cache.set(symbol, result);
    lastOkAt = new Date().toISOString();
    lastError = null;
    return result;
  } catch (err) {
    const reason = err.name === "AbortError" ? "the broker did not answer in time" : err.message;
    lastError = reason;
    return { ok: false, error: reason };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Quotes for a list of markets, in one request per ten instruments.
 *
 * A failure for any chunk returns no fresh reading for those markets rather
 * than a guess. One market failing must not stop the others from recording.
 */
async function liveMap(symbols, { fetchImpl = fetch, cfg = config(), timeout = TIMEOUT_MS } = {}) {
  const list = [...new Set((symbols || []).map((s) => String(s || "").toUpperCase()).filter(Boolean))];
  if (!list.length || !cfg.token || !cfg.accountId) return {};

  const out = {};
  for (let i = 0; i < list.length; i += 10) {
    const chunk = list.slice(i, i + 10);
    const instruments = chunk.map((symbol) => oanda.instrumentFor(symbol));
    const url =
      `${cfg.base}/v3/accounts/${encodeURIComponent(cfg.accountId)}/pricing` +
      `?instruments=${encodeURIComponent(instruments.join(","))}`;
    lastAttemptAt = new Date().toISOString();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const res = await fetchImpl(url, {
        headers: { Authorization: `Bearer ${cfg.token}`, Accept: "application/json" },
        signal: controller.signal,
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        lastError = String(body.errorMessage || body.errorCode || `HTTP ${res.status}`).slice(0, 300);
        continue;
      }
      for (const price of body.prices || []) {
        const symbol = oanda.symbolFor(price.instrument);
        const result = quoteFromPrice(symbol, price);
        if (!result.ok) continue;
        cache.set(symbol, result);
        out[symbol] = { price: result.units, bid: result.bid, ask: result.ask, at: result.at };
      }
      lastOkAt = new Date().toISOString();
      lastError = null;
    } catch (err) {
      lastError = err.name === "AbortError" ? "the broker did not answer in time" : err.message;
    } finally {
      clearTimeout(timer);
    }
  }
  return out;
}

/** The newest cached quote for one market, or null when it is stale. */
function recent(symbol) {
  const row = cache.get(String(symbol || "").toUpperCase());
  if (!row) return null;
  const at = new Date(row.at).getTime();
  if (!Number.isFinite(at) || Date.now() - at > FRESH_MS) return null;
  return row;
}

/**
 * Plain English status for the Settings screen. Never includes the token.
 */
function status() {
  const cfg = config();
  return {
    configured: configured(),
    provider: "OANDA",
    environment: cfg.environment,
    accountId: cfg.accountId || "",
    source: "live bid/ask from your OANDA account",
    cachedMarkets: cache.size,
    lastAttemptAt,
    lastOkAt,
    lastError,
    keyHint: settings.getDirectHint(),
  };
}

/**
 * Test the saved key and say, in plain words, whether it works.
 *
 * Two questions in one: does the account answer, and does a real quote come
 * back for a market the app watches. A token can be valid and the account id
 * wrong; this checks both, in order, and reports the first thing that failed.
 */
async function test({ fetchImpl = fetch, cfg = config(), symbol = "XAUUSD", timeout = TIMEOUT_MS } = {}) {
  if (!cfg.token) {
    return {
      ok: false,
      plain:
        "Not connected. No OANDA token is saved yet. Paste your token and account number, then press Save.",
      error: "no broker key saved",
    };
  }
  if (!cfg.accountId) {
    return {
      ok: false,
      plain: "Not connected. No OANDA account number is saved yet. Add your account number and press Save.",
      error: "no broker account id saved",
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const res = await fetchImpl(
      `${cfg.base}/v3/accounts/${encodeURIComponent(cfg.accountId)}/summary`,
      {
        headers: { Authorization: `Bearer ${cfg.token}`, Accept: "application/json" },
        signal: controller.signal,
      }
    );
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      // OANDA's own message often ends in a full stop; strip it so the plain
      // sentence does not end in two.
      const detail = String(body.errorMessage || body.errorCode || `HTTP ${res.status}`)
        .replace(/\.+$/, "")
        .slice(0, 300);
      const mismatch =
        res.status === 401 || res.status === 403
          ? " The token is wrong, or it belongs to the other account type (practice or live)."
          : res.status === 404
            ? " That account number was not found. Check it, and check practice or live."
            : "";
      return { ok: false, plain: `Does not work: ${detail}.${mismatch}`, error: detail, status: res.status };
    }
    const account = (body.account && body.account) || {};
    const priced = await quote(symbol, { fetchImpl, cfg, timeout });
    const label = account.alias || account.id || cfg.accountId;
    const money = Number(account.balance);
    const balance = Number.isFinite(money)
      ? ` The balance it reports is ${money.toFixed(2)} ${account.currency || ""}.`.trimEnd()
      : "";

    if (!priced.ok) {
      return {
        ok: false,
        plain:
          `The account answers (${label}, ${cfg.environment}) but no live price came back for ${symbol}: ` +
          `${priced.error}. Spreads will not be recorded until a quote comes back.`,
        error: priced.error,
        account: label,
      };
    }

    return {
      ok: true,
      plain:
        `Works. OANDA answered for account ${label} on ${cfg.environment}. ` +
        `Live ${symbol}: bid ${priced.bid}, ask ${priced.ask}, spread ${priced.units} price units.` +
        balance,
      account: label,
      environment: cfg.environment,
      balance: Number.isFinite(money) ? money : null,
      quote: { symbol, bid: priced.bid, ask: priced.ask, units: priced.units, at: priced.at },
    };
  } catch (err) {
    const reason = err.name === "AbortError" ? "the broker did not answer in time" : err.message;
    return { ok: false, plain: `Does not work: ${reason}.`, error: reason };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = {
  HOSTS,
  FRESH_MS,
  config,
  configured,
  spreadUnits,
  spreadR,
  quoteFromPrice,
  quote,
  liveMap,
  recent,
  status,
  test,
};
