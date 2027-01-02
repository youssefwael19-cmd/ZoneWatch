/**
 * TickerAll (Exness MT5 demo) — a direct execution and market-data backend.
 *
 * TickerAll keeps the broker account connected in the cloud and exposes it
 * through one HTTPS API (v1). The app talks to that API directly: no Windows
 * machine and no local bridge are needed. It is the free-forever path for a
 * demo account, so it replaces the Atlaas trial key.
 *
 * This adapter has the same shape as atlaas.js and oanda.js (account, pricing,
 * place, modifyStop, closeInstrument, test), so the executor and all its risk
 * guards stay unchanged. Only one provider is ever selected by direct.provider,
 * so two order executors never run at the same time.
 *
 * Safety properties, on purpose:
 *   - demo only: every write first reads the account list and refuses unless
 *     isDemo is true, readOnly is false and the account is hot and connected.
 *     When the owner has saved the Exness demo broker login, a cooled session
 *     is re-armed once with POST /v1/sessions and the call is retried once.
 *   - never rounds a size up: a lot below the account's minimum or off its lot
 *     grid is refused instead of multiplied into more risk.
 *   - stop loss and take profit travel with every market order, so the broker
 *     holds the exits even if this process dies.
 *   - writes use a fresh UUID Idempotency-Key each time. On 409
 *     TRADE_UNCONFIRMED (outcome unknown) it reads positions before retrying;
 *     on 422 with outcome "not_sent" a retry is safe.
 *
 * Configuration (server-side only, never returned to the browser):
 *   direct.provider   = "tickerall"
 *   direct.token      = TickerAll API key, or TICKERALL_API_KEY in the environment
 *   direct.accountId  = TickerAll account id, or TICKERALL_ACCOUNT_ID
 *   direct.baseUrl    = optional, default https://api.tickerall.com
 *   direct.brokerServer    = Exness demo server, or TICKERALL_BROKER_SERVER
 *   direct.brokerAccount   = Exness demo login number, or TICKERALL_BROKER_ACCOUNT
 *   direct.brokerPassword  = Exness demo password (secret), or TICKERALL_BROKER_PASSWORD
 */

const crypto = require("crypto");
const settings = require("../settings");

const NAME = "TickerAll (Exness MT5)";
const DEFAULT_BASE = "https://api.tickerall.com";
const DEMO_ONLY = true;

const SYMBOL_BASE = { NASDAQ: "USTEC" };

const APP_SYMBOLS = [...require("../marketscope").APP_MARKETS];

const FALLBACK_DIGITS = {
  XAUUSD: 3,
  NASDAQ: 2,
  BTCUSD: 2,
};

// MT5 symbol trade modes. 4 is full trading.
const TRADE_MODE_NAMES = {
  0: "DISABLED",
  1: "LONGONLY",
  2: "SHORTONLY",
  3: "CLOSEONLY",
  4: "FULL",
};

function symbolBase(symbol) {
  const key = String(symbol || "").toUpperCase();
  return SYMBOL_BASE[key] || key;
}

function symbolForInstrument(name) {
  const sym = String(name || "").toUpperCase();
  for (const [app, mapped] of Object.entries(SYMBOL_BASE)) {
    if (mapped === sym) return app;
  }
  return sym;
}

function configuredFor(config) {
  const direct = (config && config.direct) || {};
  const apiKey = String(direct.token || process.env.TICKERALL_API_KEY || "").trim();
  const accountId = String(direct.accountId || process.env.TICKERALL_ACCOUNT_ID || "").trim();
  const base = String(direct.baseUrl || process.env.TICKERALL_BASE_URL || DEFAULT_BASE).replace(/\/+$/, "");
  const environment = direct.environment === "live" ? "live" : "practice";
  const brokerServer =
    String(direct.brokerServer || process.env.TICKERALL_BROKER_SERVER || "Exness-MT5Trial16").trim() ||
    "Exness-MT5Trial16";
  const brokerAccount = String(direct.brokerAccount || process.env.TICKERALL_BROKER_ACCOUNT || "").trim();
  const brokerPassword = String(direct.brokerPassword || process.env.TICKERALL_BROKER_PASSWORD || "").trim();
  return { apiKey, accountId, base, environment, brokerServer, brokerAccount, brokerPassword };
}

function configured(config) {
  const c = configuredFor(config);
  if (!c.apiKey || !c.accountId) return false;
  if (DEMO_ONLY && c.environment === "live") return false;
  return true;
}

/* The feed can run even when orders are still on another provider, so it reads
 * the environment directly and only trusts the saved connection ids when the
 * saved provider is TickerAll. */
function feedConfig() {
  let direct = {};
  try {
    direct = settings.getExecConfig().direct || {};
  } catch {
    direct = {};
  }
  const saved = direct.provider === "tickerall";
  return {
    apiKey: String((saved && direct.token) || process.env.TICKERALL_API_KEY || "").trim(),
    accountId: String(
      (saved && (direct.accountId || direct.connectionId)) || process.env.TICKERALL_ACCOUNT_ID || ""
    ).trim(),
    base: String((saved && direct.baseUrl) || process.env.TICKERALL_BASE_URL || DEFAULT_BASE).replace(/\/+$/, ""),
    environment: "practice",
    brokerServer:
      String((saved && direct.brokerServer) || process.env.TICKERALL_BROKER_SERVER || "Exness-MT5Trial16").trim() ||
      "Exness-MT5Trial16",
    brokerAccount: String(
      (saved && direct.brokerAccount) || process.env.TICKERALL_BROKER_ACCOUNT || ""
    ).trim(),
    brokerPassword: String(
      (saved && direct.brokerPassword) || process.env.TICKERALL_BROKER_PASSWORD || ""
    ).trim(),
  };
}

function feedConfigured() {
  const c = feedConfig();
  return Boolean(c.apiKey && c.accountId);
}

let fetchImpl = fetch;
function __setFetch(fn) {
  fetchImpl = fn || fetch;
}

function roundPrice(value, digits) {
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  const d = Number.isFinite(Number(digits)) ? Number(digits) : 5;
  return Number(n.toFixed(d));
}

async function request(cfg, path, { method = "GET", body, headers, timeout = 15000 } = {}) {
  if (!cfg.apiKey) return { ok: false, error: "no TickerAll API key configured (TICKERALL_API_KEY)" };
  if (!cfg.accountId) {
    return { ok: false, error: "no TickerAll account id configured (TICKERALL_ACCOUNT_ID)" };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const res = await fetchImpl(`${cfg.base}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${cfg.apiKey}`,
        "Content-Type": "application/json",
        Accept: "application/json",
        ...(headers || {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
    const data = await res.json().catch(() => ({}));
    const retryAfter = Number(res.headers && res.headers.get && res.headers.get("retry-after"));
    if (!res.ok) {
      const code = (data && typeof data.error === "string" && data.error) || data.code || null;
      const message =
        (data && (data.message || (typeof data.error === "string" ? data.error : null))) ||
        `TickerAll answered HTTP ${res.status}`;
      return {
        ok: false,
        error: String(message).slice(0, 300),
        code,
        outcome: (data && data.outcome) || null,
        status: res.status,
        retryable: res.status === 429,
        retryAfterSeconds: Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : null,
      };
    }
    return { ok: true, data };
  } catch (err) {
    const reason = err.name === "AbortError" ? "TickerAll did not answer in time" : err.message;
    return { ok: false, error: `TickerAll unreachable: ${reason}` };
  } finally {
    clearTimeout(timer);
  }
}

/* ----------------------------------------------------------- connection -- */

/* GET /v1/accounts reports whether the account is hot and connected. A cooled
 * session is re-armed with POST /v1/sessions when the saved broker login is
 * present; the password is never returned to the browser or logged. */
const connection = { accountId: null, state: null, checkedAt: 0 };
const CONNECTION_FRESH_MS = 15 * 1000;
const REARM_THROTTLE_MS = 60 * 1000;
const rearmState = { lastAt: 0, pending: null };

function canRearm(cfg) {
  return Boolean(cfg && cfg.brokerPassword && cfg.brokerServer && cfg.brokerAccount);
}

function isNotHotResult(res) {
  if (!res || res.ok) return false;
  if (String(res.code || "") === "BROKER_ACCOUNT_NOT_HOT") return true;
  return res.status === 409 && /BROKER_ACCOUNT_NOT_HOT/i.test(String(res.error || ""));
}

function stateIsCold(state) {
  if (!state) return false;
  if (!state.error) return state.found === true && (!state.hot || !state.connected);
  return /BROKER_ACCOUNT_NOT_HOT|not hot|not connected/i.test(String(state.error));
}

async function postSession(cfg) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const res = await fetchImpl(`${cfg.base}/v1/sessions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${cfg.apiKey}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        broker: "mt5",
        server: cfg.brokerServer,
        account: Number(cfg.brokerAccount),
        password: cfg.brokerPassword,
      }),
      signal: controller.signal,
    });
    const data = await res.json().catch(() => ({}));
    const code = (data && typeof data.error === "string" && data.error) || data.code || null;
    const message =
      (data && (data.message || (typeof data.error === "string" ? data.error : null))) ||
      `TickerAll answered HTTP ${res.status}`;
    return { ok: res.ok, status: res.status, code, error: String(message).slice(0, 300) };
  } catch (err) {
    const reason = err.name === "AbortError" ? "TickerAll did not answer in time" : err.message;
    return { ok: false, status: 0, code: null, error: `TickerAll unreachable: ${reason}` };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Re-arm a cooled TickerAll session from the saved Exness demo broker login.
 * One attempt per minute at most; a refused password fails fast, no retry loop.
 */
async function rearm(cfg) {
  if (!canRearm(cfg)) {
    return {
      ok: false,
      error: "TickerAll auto-reconnect needs the broker server, account number and Exness demo password",
    };
  }
  if (rearmState.pending) return rearmState.pending;
  const now = Date.now();
  if (rearmState.lastAt && now - rearmState.lastAt < REARM_THROTTLE_MS) {
    return { ok: false, throttled: true, error: "TickerAll re-arm was already tried less than a minute ago" };
  }
  rearmState.lastAt = now;
  rearmState.pending = (async () => {
    let result;
    try {
      const res = await postSession(cfg);
      if (!res.ok) {
        if (res.status === 401 || res.code === "BROKER_AUTH_FAILED") {
          result = {
            ok: false,
            status: 401,
            code: "BROKER_AUTH_FAILED",
            error: "TickerAll could not reconnect: the Exness demo password was refused",
          };
        } else {
          result = {
            ok: false,
            status: res.status || undefined,
            code: res.code || undefined,
            error: `TickerAll could not reconnect: ${res.error}`,
          };
        }
      } else {
        // The session was re-armed. Drop the cached cold state and read it again.
        connection.accountId = null;
        connection.state = null;
        connection.checkedAt = 0;
        const state = await refreshConnection(cfg, { force: true, skipRearm: true });
        result = { ok: true, connection: state };
      }
    } catch (cause) {
      result = {
        ok: false,
        error: `TickerAll could not reconnect: ${(cause && cause.message) || "network error"}`,
      };
    }
    console.log(
      `[tickerall] re-arm for broker account ${cfg.brokerAccount} on ${cfg.brokerServer}: ${
        result.ok ? "ok" : result.error
      }`
    );
    return result;
  })();
  try {
    return await rearmState.pending;
  } finally {
    rearmState.pending = null;
  }
}

/** Run one call; on 409 BROKER_ACCOUNT_NOT_HOT re-arm once, then retry once. */
async function withRearm(cfg, call) {
  const first = await call();
  if (!isNotHotResult(first) || !canRearm(cfg)) return first;
  const re = await rearm(cfg);
  if (!re.ok) {
    if (re.throttled) return first;
    return {
      ...first,
      ok: false,
      error: re.error,
      code: re.code || first.code || "REARM_FAILED",
      status: re.status || first.status,
    };
  }
  return call();
}

async function refreshConnection(cfg, { force = false, skipRearm = false } = {}) {
  const now = Date.now();
  if (!force && connection.accountId === cfg.accountId && connection.state && now - connection.checkedAt < CONNECTION_FRESH_MS) {
    return connection.state;
  }
  const res = skipRearm
    ? await request(cfg, "/v1/accounts")
    : await withRearm(cfg, () => request(cfg, "/v1/accounts"));
  if (!res.ok) {
    const state = {
      found: false,
      connected: false,
      hot: false,
      status: null,
      isDemo: null,
      readOnly: null,
      lastHotAt: null,
      lastCheckedAt: new Date().toISOString(),
      error: res.error,
    };
    connection.accountId = cfg.accountId;
    connection.state = state;
    connection.checkedAt = now;
    return state;
  }
  const rows = Array.isArray(res.data) ? res.data : (res.data && res.data.accounts) || [];
  const row = rows.find((r) => r && String(r.id) === String(cfg.accountId));
  if (!row) {
    const state = {
      found: false,
      connected: false,
      hot: false,
      status: null,
      isDemo: null,
      readOnly: null,
      lastHotAt: null,
      lastCheckedAt: new Date().toISOString(),
      error: `TickerAll account ${cfg.accountId} was not found for this API key`,
    };
    connection.accountId = cfg.accountId;
    connection.state = state;
    connection.checkedAt = now;
    return state;
  }
  const status = row.status ? String(row.status) : null;
  const hot = row.hot === true;
  const state = {
    found: true,
    connected: hot && /^(CONNECTED|ONLINE)$/i.test(status || ""),
    hot,
    status,
    isDemo: row.isDemo === true ? true : row.isDemo === false ? false : null,
    readOnly: row.readOnly === true ? true : row.readOnly === false ? false : null,
    broker: row.broker || null,
    server: row.server || null,
    accountNumber: row.accountNumber || null,
    lastHotAt: row.lastHotAt || null,
    lastCheckedAt: new Date().toISOString(),
    error: null,
  };
  connection.accountId = cfg.accountId;
  connection.state = state;
  connection.checkedAt = now;
  return state;
}

function connectionSummary() {
  const s = connection.state;
  if (!s) return null;
  return {
    connected: s.connected,
    hot: s.hot,
    status: s.status,
    isDemo: s.isDemo,
    readOnly: s.readOnly,
    lastHotAt: s.lastHotAt,
    lastCheckedAt: s.lastCheckedAt,
    error: s.error || null,
  };
}

/* ---------------------------------------------------------------- demo -- */

/** Refuse every write unless TickerAll says the account is a demo, readable
 *  and hot. A cold account is re-armed once when the saved broker login is set. */
async function demoCheck(cfg) {
  if (DEMO_ONLY && cfg.environment === "live") {
    return { ok: false, error: "refusing to trade: the TickerAll adapter is demo-only and the saved environment is live" };
  }
  if (!cfg.apiKey || !cfg.accountId) {
    return { ok: false, error: "no TickerAll API key or account id configured" };
  }
  let state = await refreshConnection(cfg, { force: true });
  if (stateIsCold(state) && canRearm(cfg)) {
    const re = await rearm(cfg);
    if (!re.ok) {
      if (!re.throttled) return { ok: false, error: re.error };
    } else {
      state = await refreshConnection(cfg);
    }
  }
  if (state.error) {
    return { ok: false, error: `could not confirm the TickerAll account: ${state.error}` };
  }
  if (state.isDemo !== true) {
    return { ok: false, error: "refusing to trade: the TickerAll account does not say isDemo is true" };
  }
  if (state.readOnly !== false) {
    return { ok: false, error: "refusing to trade: the TickerAll account is read-only or its read-only state is unknown" };
  }
  if (!state.hot || !state.connected) {
    return {
      ok: false,
      error: `refusing to trade: the TickerAll account is not hot/connected (status ${state.status || "unknown"})`,
    };
  }
  return { ok: true, demo: true, connection: state };
}

/* ------------------------------------------------------------- symbols -- */

const specsCache = new Map(); // accountId -> { at, rows }
const SPECS_FRESH_MS = 10 * 60 * 1000;

async function symbolSpecs(cfg) {
  const cached = specsCache.get(cfg.accountId);
  if (cached && Date.now() - cached.at < SPECS_FRESH_MS) return cached.rows;
  const res = await withRearm(cfg, () =>
    request(cfg, `/v1/accounts/${encodeURIComponent(cfg.accountId)}/symbol-specs`)
  );
  if (!res.ok) return null;
  const rows = (res.data && res.data.specs) || [];
  specsCache.set(cfg.accountId, { at: Date.now(), rows });
  return rows;
}

async function specFor(cfg, symbol) {
  const rows = await symbolSpecs(cfg);
  if (!rows) return null;
  const base = symbolBase(symbol);
  return rows.find((row) => String(row.name || "").toUpperCase() === base) || null;
}

/* ------------------------------------------------------------- account -- */

function mapPosition(row) {
  const side = row.side === "SELL" || Number(row.side) === 1 ? "SELL" : "BUY";
  const sl = row.stopLoss ?? row.sl;
  const tp = row.takeProfit ?? row.tp;
  const rawTicket = row.ticket ?? row.positionId ?? row.id;
  return {
    ticket: rawTicket != null ? String(rawTicket) : null,
    positionId: rawTicket != null ? String(rawTicket) : null,
    symbol: symbolForInstrument(row.symbol),
    side,
    lots: row.volume != null ? Number(row.volume) : row.lots != null ? Number(row.lots) : null,
    entry: Number.isFinite(Number(row.entryPrice ?? row.entry)) ? Number(row.entryPrice ?? row.entry) : null,
    sl: Number(sl) > 0 ? Number(sl) : null,
    tp: Number(tp) > 0 ? Number(tp) : null,
    profit: Number.isFinite(Number(row.profit)) ? Number(row.profit) : null,
    magic: row.magic != null ? Number(row.magic) : null,
    openTime: row.openTime ?? null,
    raw: row,
  };
}

async function openTradesFor(cfg) {
  const res = await withRearm(cfg, () =>
    request(cfg, `/v1/accounts/${encodeURIComponent(cfg.accountId)}/positions`)
  );
  if (!res.ok) return res;
  const data = res.data || {};
  const rows = data.positions || [];
  return { ok: true, trades: rows.map(mapPosition), dropped: [] };
}

async function openTrades(config) {
  return openTradesFor(configuredFor(config));
}

async function orders(config) {
  const cfg = configuredFor(config);
  const res = await withRearm(cfg, () =>
    request(cfg, `/v1/accounts/${encodeURIComponent(cfg.accountId)}/orders`)
  );
  if (!res.ok) return res;
  const data = res.data || {};
  return { ok: true, orders: data.orders || [], dropped: [] };
}

async function account(config) {
  const cfg = configuredFor(config);
  if (!cfg.apiKey || !cfg.accountId) {
    return { ok: false, error: "no TickerAll API key or account id configured" };
  }
  const [connectionRes, detailRes] = await Promise.all([
    refreshConnection(cfg, { force: true }),
    withRearm(cfg, () => request(cfg, `/v1/accounts/${encodeURIComponent(cfg.accountId)}`)),
  ]);
  if (!detailRes.ok) return detailRes;
  const d = detailRes.data || {};
  const a = d.account || {};
  const balance = Number(a.balance);
  const equity = Number(a.equity);
  const positions = (d.positions || []).map(mapPosition);
  const demo = d.isDemo === true;
  const status = d.status || (connectionRes && connectionRes.status) || null;
  const hot = connectionRes && typeof connectionRes.hot === "boolean" ? connectionRes.hot : null;
  return {
    ok: true,
    account: {
      login: connectionRes && connectionRes.accountNumber ? connectionRes.accountNumber : d.accountNumber || null,
      server: (connectionRes && connectionRes.server) || d.server || "TickerAll MT5",
      currency: a.currency || "USD",
      balance: Number.isFinite(balance) ? Number(balance.toFixed(2)) : null,
      equity: Number.isFinite(equity) ? Number(equity.toFixed(2)) : null,
      demo,
      tradeMode: demo ? "DEMO" : "LIVE",
      positions: positions.slice(0, 25),
      hot,
      status,
      readOnly: d.readOnly === true || (connectionRes && connectionRes.readOnly === true),
    },
  };
}

/* -------------------------------------------------------------- quotes -- */

async function ticksFor(cfg, symbols) {
  const names = [...new Set((symbols || []).map(symbolBase))];
  if (!names.length) return { ok: true, ticks: {} };
  const path =
    `/v1/accounts/${encodeURIComponent(cfg.accountId)}/quotes` +
    `?symbols=${encodeURIComponent(names.join(","))}`;
  const res = await withRearm(cfg, () => request(cfg, path));
  if (!res.ok) return res;
  const data = res.data || {};
  const ticks = {};
  for (const q of data.quotes || []) {
    if (!q || !q.symbol) continue;
    ticks[String(q.symbol).toUpperCase()] = q;
  }
  return { ok: true, ticks };
}

async function quotesCfg(cfg, symbols) {
  const res = await ticksFor(cfg, symbols);
  if (!res.ok) return res;
  const out = {};
  const missing = [];
  const at = Date.now();
  for (const symbol of symbols || []) {
    const key = symbolBase(symbol).toUpperCase();
    const tick = res.ticks[key];
    const bid = Number(tick && tick.bid);
    const ask = Number(tick && tick.ask);
    const usable = tick && Number.isFinite(bid) && Number.isFinite(ask) && bid > 0 && ask >= bid;
    if (!usable) {
      missing.push(symbol);
      continue;
    }
    const price = bid === ask ? bid : (bid + ask) / 2;
    out[symbol] = {
      price,
      ltp: price,
      bid,
      ask,
      at,
      instrumentKey: key,
      source: "tickerall",
    };
  }
  return { ok: true, quotes: out, missing };
}

async function quotes(config, symbols) {
  const cfg = configuredFor(config);
  return quotesCfg(cfg, symbols);
}

async function pricing(config, symbols) {
  const res = await quotes(config, symbols);
  if (!res.ok) return res;
  const spreads = {};
  const missing = [...(res.missing || [])];
  const at = new Date().toISOString();
  for (const symbol of symbols || []) {
    const q = res.quotes[symbol];
    if (!q) continue;
    const spread = Number((q.ask - q.bid).toPrecision(10));
    spreads[symbol] = {
      price: spread,
      points: null,
      bid: q.bid,
      ask: q.ask,
      at,
    };
  }
  if (!Object.keys(spreads).length) {
    return { ok: false, error: "no quotes came back from TickerAll for these markets" };
  }
  return { ok: true, spreads, missing };
}

/* ------------------------------------------------------- cached feed API -- */

const feed = {
  cache: {},
  fetchedAt: 0,
  pending: null,
  retryAt: 0,
  lastOkAt: null,
  lastError: null,
};
const FEED_MIN_GAP_MS = 9000;
const FEED_FAIL_BACKOFF_MS = 15000;

async function feedQuote(symbol) {
  const cfg = feedConfig();
  if (!cfg.apiKey || !cfg.accountId) return null;
  const key = String(symbol || "").toUpperCase();
  const now = Date.now();

  if (feed.fetchedAt && now - feed.fetchedAt < FEED_MIN_GAP_MS) {
    return feed.cache[key] || null;
  }
  if (now < feed.retryAt) return null;

  if (!feed.pending) {
    feed.pending = (async () => {
      try {
        let conn = await refreshConnection(cfg);
        if (stateIsCold(conn) && canRearm(cfg)) {
          const re = await rearm(cfg);
          if (re.ok) conn = await refreshConnection(cfg);
        }
        if (conn && (conn.error || !conn.hot || !conn.connected)) {
          feed.fetchedAt = Date.now();
          feed.cache = {};
          feed.lastError = conn.error
            ? `TickerAll account check failed: ${conn.error}`
            : `TickerAll account is not hot/connected (status ${conn.status || "unknown"})`;
          feed.retryAt = Date.now() + FEED_FAIL_BACKOFF_MS;
          return;
        }
        const res = await quotesCfg(cfg, APP_SYMBOLS);
        feed.fetchedAt = Date.now();
        if (res.ok) {
          feed.cache = {};
          for (const [sym, row] of Object.entries(res.quotes || {})) feed.cache[sym] = row;
          feed.lastOkAt = new Date().toISOString();
          feed.lastError = res.missing && res.missing.length ? `no quote for ${res.missing.join(", ")}` : null;
        } else {
          feed.cache = {};
          feed.lastError = res.error || "TickerAll quote failed";
          const backoff = res.retryAfterSeconds ? Math.max(res.retryAfterSeconds * 1000, 30000) : FEED_FAIL_BACKOFF_MS;
          feed.retryAt = Date.now() + backoff;
        }
      } catch (err) {
        feed.fetchedAt = Date.now();
        feed.cache = {};
        feed.lastError = err.message;
        feed.retryAt = Date.now() + FEED_FAIL_BACKOFF_MS;
      } finally {
        feed.pending = null;
      }
    })();
  }
  await feed.pending;
  return feed.cache[key] || null;
}

function feedStatus() {
  const cfg = feedConfig();
  const conn = connection.accountId === cfg.accountId ? connectionSummary() : null;
  return {
    configured: Boolean(cfg.apiKey && cfg.accountId),
    lastOkAt: feed.lastOkAt,
    lastError: feed.lastError,
    cachedMarkets: Object.keys(feed.cache).length,
    minGapMs: FEED_MIN_GAP_MS,
    account: conn,
  };
}

/* --------------------------------------------------------------- writes -- */

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function findPosition(cfg, match, timeoutMs = 2500) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const open = await openTradesFor(cfg);
    if (open.ok) {
      const hit = open.trades.find((t) => match(t));
      if (hit) return hit;
    }
    await sleep(250);
  }
  return null;
}

async function waitGone(cfg, ticket, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const open = await openTradesFor(cfg);
    if (open.ok) {
      const still = open.trades.some((t) => String(t.ticket) === String(ticket));
      if (!still) return { ok: true };
    }
    await sleep(250);
  }
  return { ok: false };
}

/**
 * Send one state-changing request with a fresh UUID Idempotency-Key.
 *
 * - 409 TRADE_UNCONFIRMED (outcome "unknown"): check positions first via
 *   verify(). If the change is seen there, it is done. If not, retry once with
 *   a new key.
 * - 422 with outcome "not_sent": nothing reached the broker, retry once.
 * - Any other status: returned as-is, never retried.
 */
async function writeRequest(cfg, path, { method, body, verify }) {
  let last;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const res = await withRearm(cfg, () =>
      request(cfg, path, {
        method,
        body,
        headers: { "Idempotency-Key": crypto.randomUUID() },
      })
    );
    if (res.ok) return res;
    last = res;
    const unknown =
      res.code === "TRADE_UNCONFIRMED" ||
      res.outcome === "unknown" ||
      /outcome is unknown|may have been executed/i.test(String(res.error || ""));
    if (unknown) {
      const check = verify ? await verify() : null;
      if (check && check.done) {
        return { ok: true, recovered: true, data: check.data || {} };
      }
      if (attempt === 0) continue;
      return res;
    }
    const notSent = res.status === 422 && res.outcome === "not_sent";
    if (notSent && attempt === 0) continue;
    return res;
  }
  return last;
}

async function place(config, order) {
  const cfg = configuredFor(config);
  if (!cfg.apiKey || !cfg.accountId) {
    return { ok: false, error: "no TickerAll API key or account id configured" };
  }
  const gate = await demoCheck(cfg);
  if (!gate.ok) return gate;

  const symbol = String((order && order.symbol) || "").toUpperCase();
  const side = String((order && order.side) || "").toUpperCase();
  const lots = Number(order && order.lots);
  const stop = Number(order && order.stop);
  const target = Number(order && order.target);
  const specName = symbolBase(symbol);
  if (!symbol) return { ok: false, error: "order has no symbol" };
  if (!["BUY", "SELL"].includes(side)) return { ok: false, error: "side must be BUY or SELL" };
  if (!(lots > 0)) return { ok: false, error: "lots must be positive" };
  const noTarget = order && order.noTarget === true;
  // The everyday gold drift demo rule was tested with no stop loss. No other
  // order may omit its stop: that exception is only for a marked demo rule.
  const noStop = order && order.noStop === true && order.demoOnly === true;
  if ((!noStop && !(stop > 0)) || (!noStop && !noTarget && !(target > 0))) {
    return { ok: false, error: "refusing to open a position without a stop loss and take profit" };
  }

  const spec = await specFor(cfg, symbol);
  if (spec) {
    const modeNum = Number(spec.tradeMode);
    const modeName = Number.isFinite(modeNum) ? TRADE_MODE_NAMES[modeNum] || String(spec.tradeMode) : null;
    if (modeName && modeName !== "FULL") {
      return { ok: false, error: `${specName} is ${modeName} at the broker (not tradable)` };
    }
    const min = Number(spec.volumeMin);
    const max = Number(spec.volumeMax);
    const step = Number(spec.volumeStep);
    if (min > 0 && lots + 1e-9 < min) {
      return { ok: false, error: `broker minimum is ${min} lots (${specName}), this order sized ${lots}` };
    }
    if (max > 0 && lots - 1e-9 > max) {
      return { ok: false, error: `broker maximum is ${max} lots (${specName}), this order sized ${lots}` };
    }
    if (step > 0) {
      const steps = Math.round(lots / step);
      if (Math.abs(steps * step - lots) > 1e-6) {
        return { ok: false, error: `size ${lots} is off the broker's ${step}-lot grid` };
      }
    }
  }

  const digits = spec && spec.digits != null ? Number(spec.digits) : FALLBACK_DIGITS[symbol] ?? 5;
  const body = {
    type: "market",
    symbol: specName,
    side,
    volume: lots,
    ...(noStop ? {} : { stopLoss: roundPrice(stop, digits) }),
    ...(noStop || noTarget ? {} : { takeProfit: roundPrice(target, digits) }),
  };

  const beforeOpen = await openTradesFor(cfg);
  const beforeTickets = new Set(
    beforeOpen.ok ? beforeOpen.trades.map((t) => String(t.ticket)) : []
  );

  const res = await writeRequest(cfg, `/v1/accounts/${encodeURIComponent(cfg.accountId)}/orders`, {
    method: "POST",
    body,
    verify: async () => {
      const hit = await findPosition(
        cfg,
        (t) =>
          String(t.symbol || "").toUpperCase() === symbolForInstrument(specName) &&
          t.side === side &&
          !beforeTickets.has(String(t.ticket)) &&
          (t.lots == null || Math.abs(Number(t.lots) - lots) < 1e-6),
        2500
      );
      if (hit) return { done: true, data: { ticket: hit.ticket, price: hit.entry, recovered: true } };
      return { done: false };
    },
  });
  if (!res.ok) return res;
  const d = res.data || {};

  let found = null;
  if (d.ticket != null) {
    const ticket = String(d.ticket);
    const open = await openTradesFor(cfg);
    if (open.ok) found = open.trades.find((t) => String(t.ticket) === ticket) || null;
  } else {
    found = await findPosition(
      cfg,
      (t) =>
        String(t.symbol || "").toUpperCase() === symbolForInstrument(specName) &&
        t.side === side &&
        !beforeTickets.has(String(t.ticket)),
      2500
    );
  }
  const ticket = found && found.ticket ? found.ticket : d.ticket != null ? String(d.ticket) : null;
  const price = Number.isFinite(Number(d.price))
    ? Number(d.price)
    : found && found.entry != null
      ? found.entry
      : null;
  return {
    ok: true,
    id: ticket,
    tradeId: ticket,
    orderId: ticket,
    price,
    lots,
    symbol: specName,
    recovered: Boolean(res.recovered),
    note: ticket ? null : "order accepted; position ticket not seen yet",
  };
}

async function resolveTicket(cfg, { positionId, tradeId, symbol, side }) {
  const direct =
    tradeId != null && tradeId !== "" ? String(tradeId) : positionId != null && positionId !== "" ? String(positionId) : "";
  const open = await openTradesFor(cfg);
  if (!open.ok) return open;
  if (direct) {
    const hit = open.trades.find((t) => String(t.ticket) === direct || String(t.positionId) === direct);
    if (hit) return { ok: true, ticket: hit.ticket, trade: hit };
  }
  const wanted = String(symbol || "").toUpperCase();
  const hit = open.trades.find(
    (t) => String(t.symbol || "").toUpperCase() === wanted && (!side || t.side === side)
  );
  if (!hit) return { ok: false, error: `no open ${symbol || "position"} at the broker to amend` };
  return { ok: true, ticket: hit.ticket, trade: hit };
}

async function modifyStop(config, { positionId, tradeId, symbol, side, stop, target }) {
  const cfg = configuredFor(config);
  const gate = await demoCheck(cfg);
  if (!gate.ok) return gate;
  const price = Number(stop);
  if (!(price > 0)) return { ok: false, error: "no stop price to send" };

  const resolved = await resolveTicket(cfg, { positionId, tradeId, symbol, side });
  if (!resolved.ok) return resolved;
  const ticket = resolved.ticket;
  const appSymbol = String(symbol || resolved.trade.symbol || "").toUpperCase();
  const spec = await specFor(cfg, appSymbol);
  const digits = spec && spec.digits != null ? Number(spec.digits) : FALLBACK_DIGITS[appSymbol] ?? 5;
  const rounded = roundPrice(price, digits);
  const body = { stopLoss: rounded };
  const take = Number(target);
  const roundedTake = take > 0 ? roundPrice(take, digits) : null;
  if (roundedTake != null) body.takeProfit = roundedTake;

  const res = await writeRequest(
    cfg,
    `/v1/accounts/${encodeURIComponent(cfg.accountId)}/positions/${encodeURIComponent(ticket)}`,
    {
      method: "PATCH",
      body,
      verify: async () => {
        const deadline = Date.now() + 2500;
        while (Date.now() < deadline) {
          const open = await openTradesFor(cfg);
          if (open.ok) {
            const held = open.trades.find((t) => String(t.ticket) === String(ticket));
            if (
              held &&
              held.sl != null &&
              Math.abs(Number(held.sl) - rounded) <= Math.max(Math.abs(rounded) * 1e-6, 1e-6) &&
              (roundedTake == null || (held.tp != null && Math.abs(Number(held.tp) - roundedTake) <= 1e-6))
            ) {
              return { done: true, data: { ticket, stopLoss: Number(held.sl), takeProfit: held.tp } };
            }
          }
          await sleep(250);
        }
        return { done: false };
      },
    }
  );
  if (!res.ok) return res;

  // The acknowledgement is not proof the broker holds the stop; ask again.
  const deadline = Date.now() + 3000;
  let seen = null;
  while (Date.now() < deadline) {
    const open = await openTradesFor(cfg);
    if (open.ok) {
      const held = open.trades.find((t) => String(t.ticket) === String(ticket));
      if (!held) return { ok: false, error: "the broker no longer holds this position" };
      seen = held;
      if (held.sl != null && Math.abs(Number(held.sl) - rounded) <= Math.max(Math.abs(rounded) * 1e-6, 1e-6)) {
        return {
          ok: true,
          tradeId: ticket,
          stop: Number(held.sl),
          ...(roundedTake != null && held.tp != null ? { target: Number(held.tp) } : {}),
        };
      }
    }
    await sleep(250);
  }
  return {
    ok: false,
    error: `the broker still shows the stop at ${seen && seen.sl != null ? seen.sl : "unknown"}`,
  };
}

/** Close one exact position ticket, leaving any other position on the same symbol open. */
async function closePosition(config, { positionId, tradeId, symbol } = {}) {
  const cfg = configuredFor(config);
  const gate = await demoCheck(cfg);
  if (!gate.ok) return gate;
  const wanted = [tradeId, positionId].filter((v) => v != null && v !== "").map(String);
  if (!wanted.length) return { ok: false, error: "no position ticket to close" };
  const open = await openTradesFor(cfg);
  if (!open.ok) return open;
  const trade = open.trades.find((t) => wanted.includes(String(t.ticket)) || wanted.includes(String(t.positionId)));
  if (!trade || !trade.ticket) {
    return { ok: false, error: `no open ${symbol || "position"} with ticket ${wanted[0]} at the broker` };
  }
  const ticket = String(trade.ticket);
  const res = await writeRequest(
    cfg,
    `/v1/accounts/${encodeURIComponent(cfg.accountId)}/positions/${encodeURIComponent(ticket)}`,
    {
      method: "DELETE",
      verify: async () => {
        const gone = await waitGone(cfg, ticket, 2500);
        return gone.ok ? { done: true, data: { ticket, closed: true } } : { done: false };
      },
    }
  );
  if (!res.ok) return res;
  const gone = await waitGone(cfg, ticket, 3000);
  if (!gone.ok) return { ok: false, error: "close was accepted but the broker still shows the position" };
  return { ok: true, closed: [ticket], ticket };
}

async function closeInstrument(config, symbol) {
  const cfg = configuredFor(config);
  const gate = await demoCheck(cfg);
  if (!gate.ok) return gate;
  const appSymbol = String(symbol || "").toUpperCase();
  const open = await openTradesFor(cfg);
  if (!open.ok) return open;
  const trades = open.trades.filter((t) => String(t.symbol || "").toUpperCase() === appSymbol);
  if (!trades.length) return { ok: false, error: `no open ${symbol} position at the broker` };

  const closed = [];
  const errors = [];
  for (const trade of trades) {
    if (!trade.ticket) continue;
    const ticket = String(trade.ticket);
    const res = await writeRequest(
      cfg,
      `/v1/accounts/${encodeURIComponent(cfg.accountId)}/positions/${encodeURIComponent(ticket)}`,
      {
        method: "DELETE",
        verify: async () => {
          const gone = await waitGone(cfg, ticket, 2500);
          return gone.ok ? { done: true, data: { ticket, closed: true } } : { done: false };
        },
      }
    );
    if (res.ok) closed.push(ticket);
    else errors.push(`${ticket}: ${res.error}`);
  }
  if (errors.length) return { ok: false, error: errors.join("; "), closed };

  // Confirm the broker no longer holds them.
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    const now = await openTradesFor(cfg);
    if (now.ok) {
      const still = now.trades.filter((t) => String(t.symbol || "").toUpperCase() === appSymbol);
      if (!still.length) return { ok: true, closed };
    }
    await sleep(250);
  }
  return { ok: false, error: "close was accepted but the broker still shows the position", closed };
}

async function closeAll(config) {
  const open = await openTrades(config);
  if (!open.ok) return open;
  const results = [];
  for (const symbol of [...new Set(open.trades.map((t) => t.symbol).filter(Boolean))]) {
    results.push({ symbol, ...(await closeInstrument(config, symbol)) });
  }
  return { ok: true, results };
}

async function test(config) {
  const res = await account(config);
  if (!res.ok) return res;
  return { ok: true, broker: res.account };
}

module.exports = {
  name: NAME,
  environmentKey: "tickerall",
  DEMO_ONLY,
  APP_SYMBOLS,
  SYMBOL_BASE,
  configured,
  configuredFor,
  feedConfigured,
  feedConfig,
  feedQuote,
  feedStatus,
  symbolBase,
  symbolForInstrument,
  account,
  openTrades,
  orders,
  pricing,
  quotes,
  place,
  modifyStop,
  closePosition,
  closeInstrument,
  closeAll,
  test,
  connectionSummary,
  rearm,
  // The executor's direct-mode size check asks this; TickerAll sizes in lots
  // and validates against the account's own symbol specs.
  unitsPerLot: () => null,
  __setFetch,
  __resetCache() {
    specsCache.clear();
    feed.cache = {};
    feed.fetchedAt = 0;
    feed.pending = null;
    feed.retryAt = 0;
    feed.lastOkAt = null;
    feed.lastError = null;
    connection.accountId = null;
    connection.state = null;
    connection.checkedAt = 0;
    rearmState.lastAt = 0;
    rearmState.pending = null;
  },
};
