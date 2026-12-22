/**
 * Atlaas (Exness MT5) — a direct execution and market-data backend.
 *
 * Atlaas hosts the MetaTrader 5 terminal that is logged into the Exness demo
 * account and exposes it through one HTTPS API (v2). The app calls that API
 * straight from the cloud: no Windows machine and no local bridge are needed.
 *
 * Why this file exists next to oanda.js and ctrader.js: the executor already
 * talks to a broker through a fixed shape (account, pricing, place, modifyStop,
 * closeInstrument, test), so Atlaas is one more adapter and nothing in the
 * executor changes.
 *
 * Safety properties, on purpose:
 *   - demo only: every write first reads the terminal's own profile and refuses
 *     unless its trade mode is DEMO (or its server is named trial/demo).
 *   - never rounds a size up: a lot below the terminal's minimum or off its lot
 *     grid is refused instead of multiplied into more risk.
 *   - stop loss and take profit travel with every market order, so the broker
 *     holds the exits even if this process dies.
 *
 * Configuration (server-side only, never returned to the browser):
 *   direct.provider   = "atlaas"
 *   direct.token      = Atlaas service key, or ATLAAS_API_KEY in the environment
 *   direct.accountId  = Atlaas connection (terminal) id, or ATLAAS_CONNECTION_ID
 *   direct.baseUrl    = optional, default https://api.atlaas.dev
 */

const crypto = require("crypto");
const settings = require("../settings");

const NAME = "Atlaas (Exness MT5)";
const DEFAULT_BASE = "https://api.atlaas.dev";
const DEMO_ONLY = true;

// App symbol -> terminal's own symbol where the names differ. Everything else
// is sent under its own name; the terminal symbol list is read first so the
// exact spelling and lot rules come from the account, not from this table.
const SYMBOL_BASE = { NASDAQ: "USTEC" };

const APP_SYMBOLS = [
  "XAUUSD",
  "NASDAQ",
  "BTCUSD",
  "EURUSD",
  "GBPUSD",
  "USDJPY",
  "USDCHF",
  "USDCAD",
  "AUDUSD",
  "AUDJPY",
  "NZDJPY",
];

const FALLBACK_DIGITS = {
  XAUUSD: 3,
  NASDAQ: 2,
  BTCUSD: 2,
  USDJPY: 3,
  USDCHF: 5,
  USDCAD: 5,
  AUDJPY: 3,
  NZDJPY: 3,
};

function symbolBase(symbol) {
  const key = String(symbol || "").toUpperCase();
  return SYMBOL_BASE[key] || key;
}

function instrumentKeyFor(symbol) {
  return `FX:${symbolBase(symbol)}`;
}

function symbolForInstrument(instrument) {
  const name = String(instrument || "")
    .toUpperCase()
    .replace(/^FX:/, "");
  for (const [app, mapped] of Object.entries(SYMBOL_BASE)) {
    if (mapped === name) return app;
  }
  return name;
}

function configuredFor(config) {
  const direct = (config && config.direct) || {};
  const apiKey = String(direct.token || process.env.ATLAAS_API_KEY || "").trim();
  const connectionId = String(
    direct.accountId ||
      direct.connectionId ||
      process.env.ATLAAS_CONNECTION_ID ||
      process.env.ATLAAS_TERMINAL_ID ||
      ""
  ).trim();
  const base = String(direct.baseUrl || process.env.ATLAAS_BASE_URL || DEFAULT_BASE).replace(/\/+$/, "");
  const environment = direct.environment === "live" ? "live" : "practice";
  return { apiKey, connectionId, base, environment };
}

function configured(config) {
  const c = configuredFor(config);
  if (!c.apiKey || !c.connectionId) return false;
  if (DEMO_ONLY && c.environment === "live") return false;
  return true;
}

/* The feed can run even when orders are still on another provider, so it reads
 * the environment directly and only trusts the saved connection id when the
 * saved provider is Atlaas. */
function feedConfig() {
  let direct = {};
  try {
    direct = settings.getExecConfig().direct || {};
  } catch {
    direct = {};
  }
  const saved = direct.provider === "atlaas";
  return {
    apiKey: String((saved && direct.token) || process.env.ATLAAS_API_KEY || "").trim(),
    connectionId: String(
      (saved && (direct.accountId || direct.connectionId)) ||
        process.env.ATLAAS_CONNECTION_ID ||
        process.env.ATLAAS_TERMINAL_ID ||
        ""
    ).trim(),
    base: String((saved && direct.baseUrl) || process.env.ATLAAS_BASE_URL || DEFAULT_BASE).replace(/\/+$/, ""),
    environment: "practice",
  };
}

function feedConfigured() {
  const c = feedConfig();
  return Boolean(c.apiKey && c.connectionId);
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
  if (!cfg.apiKey) return { ok: false, error: "no Atlaas API key configured (ATLAAS_API_KEY)" };
  if (!cfg.connectionId) {
    return { ok: false, error: "no Atlaas connection id configured (ATLAAS_CONNECTION_ID)" };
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
    if (!res.ok || (data && data.success === false)) {
      const err = data && data.error;
      const message =
        typeof err === "string"
          ? err
          : err && (err.message || err.code)
            ? err.message || err.code
            : `Atlaas answered HTTP ${res.status}`;
      return {
        ok: false,
        error: String(message).slice(0, 300),
        code: (err && typeof err === "object" && err.code) || data.code || null,
        status: res.status,
        retryable: Boolean(err && typeof err === "object" && err.retryable) || res.status === 429,
        retryAfterSeconds: Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : null,
      };
    }
    return { ok: true, data: data && data.success === true ? data.data : data };
  } catch (err) {
    const reason = err.name === "AbortError" ? "Atlaas did not answer in time" : err.message;
    return { ok: false, error: `Atlaas unreachable: ${reason}` };
  } finally {
    clearTimeout(timer);
  }
}

/* --------------------------------------------------------------- profile -- */

const profileCache = new Map(); // connectionId -> { at, result }
const PROFILE_FRESH_MS = 2 * 60 * 1000;

async function profile(cfg) {
  const key = cfg.connectionId;
  const cached = profileCache.get(key);
  if (cached && Date.now() - cached.at < PROFILE_FRESH_MS) return cached.result;
  const res = await request(
    cfg,
    `/api/v2/connections/${encodeURIComponent(cfg.connectionId)}/profile?includeRaw=true`
  );
  if (!res.ok) return res;
  const data = res.data || {};
  const raw = (data && data.raw) || {};
  const result = {
    ok: true,
    clientId: data.clientId != null ? String(data.clientId) : null,
    displayName: data.displayName || null,
    server: raw.server || null,
    tradeMode: raw.tradeMode ? String(raw.tradeMode).toUpperCase() : null,
    login: raw.login != null ? String(raw.login) : data.clientId != null ? String(data.clientId) : null,
    currency: raw.currency || null,
    raw,
  };
  profileCache.set(key, { at: Date.now(), result });
  return result;
}

/** Refuse every write unless the terminal itself says its account is demo. */
async function demoCheck(cfg) {
  if (DEMO_ONLY && cfg.environment === "live") {
    return { ok: false, error: "refusing to trade: the Atlaas adapter is demo-only and the saved environment is live" };
  }
  const p = await profile(cfg);
  if (!p.ok) {
    return { ok: false, error: `could not confirm the Atlaas account is demo: ${p.error}` };
  }
  if (p.tradeMode) {
    if (p.tradeMode !== "DEMO") {
      return { ok: false, error: `refusing to trade: the Atlaas account trade mode is ${p.tradeMode}, not DEMO` };
    }
    return { ok: true, demo: true, profile: p };
  }
  if (/trial|demo/i.test(String(p.server || ""))) return { ok: true, demo: true, profile: p };
  return { ok: false, error: "refusing to trade: could not confirm the Atlaas account is a demo account" };
}

/* -------------------------------------------------------------- symbols -- */

const symbolsCache = new Map(); // connectionId -> { at, rows }
const SYMBOLS_FRESH_MS = 10 * 60 * 1000;

async function terminalSymbols(cfg) {
  const cached = symbolsCache.get(cfg.connectionId);
  if (cached && Date.now() - cached.at < SYMBOLS_FRESH_MS) return cached.rows;
  const res = await request(cfg, `/api/v2/connections/${encodeURIComponent(cfg.connectionId)}/symbols`);
  if (!res.ok) return null;
  const rows = (res.data && res.data.symbols) || [];
  symbolsCache.set(cfg.connectionId, { at: Date.now(), rows });
  return rows;
}

async function specFor(cfg, symbol) {
  const rows = await terminalSymbols(cfg);
  if (!rows) return null;
  const key = instrumentKeyFor(symbol);
  const base = symbolBase(symbol);
  const candidates = rows.filter(
    (row) => String(row.instrumentKey || "").toUpperCase() === key || String(row.symbol || "").toUpperCase() === base
  );
  if (!candidates.length) return null;
  // Prefer the fully tradable spelling when the account lists more than one.
  return candidates.find((row) => row.tradeMode === "FULL") || candidates[0];
}

/* ------------------------------------------------------------- account -- */

function mapPosition(row) {
  const mt5 = (row && row.mt5) || {};
  const instrument = row.instrumentKey || (mt5.symbol ? `FX:${mt5.symbol}` : "");
  const symbol = symbolForInstrument(instrument || mt5SymbolName(row));
  const side =
    row.side === "SHORT"
      ? "SELL"
      : row.side === "LONG"
        ? "BUY"
        : Number(row.netQty) < 0
          ? "SELL"
          : "BUY";
  const entry =
    side === "SELL"
      ? row.sellAvg ?? row.avgPrice ?? row.price ?? null
      : row.buyAvg ?? row.avgPrice ?? row.price ?? null;
  const rawTicket = mt5.ticket ?? mt5.positionId ?? row.positionId ?? row.ticket ?? row.orderId;
  const sl = mt5.sl ?? row.sl ?? row.stopLoss;
  const tp = mt5.tp ?? row.tp ?? row.takeProfit;
  return {
    ticket: rawTicket != null ? String(rawTicket) : null,
    positionId: rawTicket != null ? String(rawTicket) : null,
    symbol,
    side,
    lots: mt5.volume != null ? Number(mt5.volume) : null,
    entry: entry != null && Number.isFinite(Number(entry)) ? Number(entry) : null,
    sl: Number(sl) > 0 ? Number(sl) : null,
    tp: Number(tp) > 0 ? Number(tp) : null,
    profit: Number.isFinite(Number(row.unrealizedPnl)) ? Number(row.unrealizedPnl) : null,
    magic: mt5.magic != null ? Number(mt5.magic) : null,
    openTime: mt5.openTime ?? null,
    raw: row,
  };
}

function mt5SymbolName(row) {
  const mt5 = (row && row.mt5) || {};
  return String(mt5.symbol || "").toUpperCase();
}

async function openTradesFor(cfg) {
  const res = await request(cfg, `/api/v2/connections/${encodeURIComponent(cfg.connectionId)}/positions`);
  if (!res.ok) return res;
  const data = res.data || {};
  const rows = data.positions || [];
  return { ok: true, trades: rows.map(mapPosition), dropped: data.dropped || [] };
}

async function openTrades(config) {
  return openTradesFor(configuredFor(config));
}

async function orders(config) {
  const cfg = configuredFor(config);
  const res = await request(cfg, `/api/v2/connections/${encodeURIComponent(cfg.connectionId)}/orders`);
  if (!res.ok) return res;
  const data = res.data || {};
  return { ok: true, orders: data.orders || [], dropped: data.dropped || [] };
}

async function fundsFor(cfg) {
  const res = await request(cfg, `/api/v2/connections/${encodeURIComponent(cfg.connectionId)}/funds`);
  if (!res.ok) return res;
  const f = res.data || {};
  const breakdown = f.breakdown || {};
  const balance = Number(breakdown.balance ?? f.availableBalance);
  const equity = Number(f.equity ?? breakdown.balance ?? f.availableBalance);
  return {
    ok: true,
    funds: {
      currency: f.currency || "USD",
      balance: Number.isFinite(balance) ? Number(balance.toFixed(2)) : null,
      equity: Number.isFinite(equity) ? Number(equity.toFixed(2)) : null,
      available: Number.isFinite(Number(f.availableBalance)) ? Number(f.availableBalance) : null,
      utilized: Number.isFinite(Number(f.utilizedAmount)) ? Number(f.utilizedAmount) : null,
      leverage: Number.isFinite(Number(breakdown.leverage)) ? Number(breakdown.leverage) : null,
    },
  };
}

async function account(config) {
  const cfg = configuredFor(config);
  const [profileRes, fundsRes, tradesRes] = await Promise.all([
    profile(cfg),
    fundsFor(cfg),
    openTradesFor(cfg),
  ]);
  if (!fundsRes.ok) return fundsRes;
  if (!tradesRes.ok) return tradesRes;
  const p = profileRes.ok ? profileRes : {};
  const f = fundsRes.funds;
  const demo =
    p.tradeMode === "DEMO" || /trial|demo/i.test(String(p.server || "")) ? true : false;
  return {
    ok: true,
    account: {
      login: p.login || p.clientId || null,
      server: p.server || "Atlaas MT5",
      currency: f.currency || p.currency || "USD",
      balance: f.balance,
      equity: f.equity,
      demo,
      tradeMode: p.tradeMode || null,
      positions: tradesRes.trades.slice(0, 25),
    },
  };
}

/* --------------------------------------------------------------- quotes -- */

async function ticksFor(cfg, symbols) {
  const list = [...new Set((symbols || []).map(instrumentKeyFor))];
  if (!list.length) return { ok: true, ticks: {}, unresolved: [] };
  const path =
    `/api/v2/market/quote?instrumentKeys=${encodeURIComponent(list.join(","))}` +
    `&connectionId=${encodeURIComponent(cfg.connectionId)}`;
  const res = await request(cfg, path);
  if (!res.ok) return res;
  const data = res.data || {};
  const ticks = {};
  for (const tick of data.ticks || []) {
    if (!tick || !tick.instrumentKey) continue;
    ticks[String(tick.instrumentKey).toUpperCase()] = tick;
  }
  return { ok: true, ticks, unresolved: data.unresolved || [] };
}

async function pricing(config, symbols) {
  const cfg = configuredFor(config);
  const res = await ticksFor(cfg, symbols);
  if (!res.ok) return res;
  const spreads = {};
  const missing = [];
  const at = new Date().toISOString();
  for (const symbol of symbols || []) {
    const tick = res.ticks[instrumentKeyFor(symbol)];
    const bid = Number(tick && tick.bid);
    const ask = Number(tick && tick.ask);
    if (!tick || !Number.isFinite(bid) || !Number.isFinite(ask) || bid <= 0 || ask < bid) {
      missing.push(symbol);
      continue;
    }
    spreads[symbol] = {
      price: Number((ask - bid).toPrecision(10)),
      points: null,
      bid,
      ask,
      at: tick.ts ? new Date(Number(tick.ts)).toISOString() : at,
    };
  }
  if (!Object.keys(spreads).length) {
    return { ok: false, error: "no quotes came back from Atlaas for these markets" };
  }
  return { ok: true, spreads, missing };
}

async function quotes(config, symbols) {
  const cfg = configuredFor(config);
  const res = await ticksFor(cfg, symbols);
  if (!res.ok) return res;
  const out = {};
  const missing = [];
  for (const symbol of symbols || []) {
    const key = instrumentKeyFor(symbol).toUpperCase();
    const tick = res.ticks[key];
    const bid = Number(tick && tick.bid);
    const ask = Number(tick && tick.ask);
    const ltp = Number(tick && tick.ltp);
    const price = Number.isFinite(ltp) && ltp > 0 ? ltp : Number.isFinite(bid) && Number.isFinite(ask) ? (bid + ask) / 2 : NaN;
    if (!tick || !Number.isFinite(price)) {
      missing.push(symbol);
      continue;
    }
    out[symbol] = {
      price,
      ltp: Number.isFinite(ltp) ? ltp : null,
      bid: Number.isFinite(bid) ? bid : null,
      ask: Number.isFinite(ask) ? ask : null,
      at: tick.ts ? Number(tick.ts) || Date.now() : Date.now(),
      instrumentKey: key,
      source: tick.source || "mt5",
    };
  }
  return { ok: true, quotes: out, missing };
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
  if (!cfg.apiKey || !cfg.connectionId) return null;
  const key = String(symbol || "").toUpperCase();
  const now = Date.now();

  if (feed.fetchedAt && now - feed.fetchedAt < FEED_MIN_GAP_MS) {
    return feed.cache[key] || null;
  }
  if (now < feed.retryAt) return null;

  if (!feed.pending) {
    feed.pending = (async () => {
      try {
        const res = await quotesCfg(cfg, APP_SYMBOLS);
        feed.fetchedAt = Date.now();
        if (res.ok) {
          feed.cache = {};
          for (const [sym, row] of Object.entries(res.quotes || {})) feed.cache[sym] = row;
          feed.lastOkAt = new Date().toISOString();
          feed.lastError = res.missing && res.missing.length ? `no tick yet for ${res.missing.join(", ")}` : null;
        } else {
          feed.cache = {};
          feed.lastError = res.error || "Atlaas quote failed";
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

async function quotesCfg(cfg, symbols) {
  const res = await ticksFor(cfg, symbols);
  if (!res.ok) return res;
  const out = {};
  const missing = [];
  for (const symbol of symbols || []) {
    const key = instrumentKeyFor(symbol).toUpperCase();
    const tick = res.ticks[key];
    const bid = Number(tick && tick.bid);
    const ask = Number(tick && tick.ask);
    const ltp = Number(tick && tick.ltp);
    const price =
      Number.isFinite(ltp) && ltp > 0
        ? ltp
        : Number.isFinite(bid) && Number.isFinite(ask)
          ? (bid + ask) / 2
          : NaN;
    if (!tick || !Number.isFinite(price)) {
      missing.push(symbol);
      continue;
    }
    out[symbol] = {
      price,
      ltp: Number.isFinite(ltp) ? ltp : null,
      bid: Number.isFinite(bid) ? bid : null,
      ask: Number.isFinite(ask) ? ask : null,
      at: tick.ts ? Number(tick.ts) || Date.now() : Date.now(),
      instrumentKey: key,
      source: tick.source || "mt5",
    };
  }
  return { ok: true, quotes: out, missing };
}

function feedStatus() {
  const cfg = feedConfig();
  return {
    configured: Boolean(cfg.apiKey && cfg.connectionId),
    lastOkAt: feed.lastOkAt,
    lastError: feed.lastError,
    cachedMarkets: Object.keys(feed.cache).length,
    minGapMs: FEED_MIN_GAP_MS,
  };
}

/* --------------------------------------------------------------- writes -- */

async function waitForPosition(cfg, symbol, timeoutMs = 3000) {
  const wanted = symbolForInstrument(instrumentKeyFor(symbol));
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const open = await openTradesFor(cfg);
    if (open.ok) {
      const hit = open.trades.find(
        (t) => String(t.symbol || "").toUpperCase() === String(wanted || "").toUpperCase()
      );
      if (hit) return hit;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return null;
}

async function place(config, order) {
  const cfg = configuredFor(config);
  if (!cfg.apiKey || !cfg.connectionId) {
    return { ok: false, error: "no Atlaas API key or connection id configured" };
  }
  const gate = await demoCheck(cfg);
  if (!gate.ok) return gate;

  const symbol = String((order && order.symbol) || "").toUpperCase();
  const side = String((order && order.side) || "").toUpperCase();
  const lots = Number(order && order.lots);
  const stop = Number(order && order.stop);
  const target = Number(order && order.target);
  if (!symbol) return { ok: false, error: "order has no symbol" };
  if (!["BUY", "SELL"].includes(side)) return { ok: false, error: "side must be BUY or SELL" };
  if (!(lots > 0)) return { ok: false, error: "lots must be positive" };
  if (!(stop > 0) || !(target > 0)) {
    return { ok: false, error: "refusing to open a position without a stop loss and take profit" };
  }

  const spec = await specFor(cfg, symbol);
  if (spec) {
    if (spec.tradeMode && spec.tradeMode !== "FULL") {
      return { ok: false, error: `${spec.symbol || symbolBase(symbol)} is ${spec.tradeMode} at the broker (not tradable)` };
    }
    const min = Number(spec.volumeMin);
    const step = Number(spec.volumeStep);
    if (min > 0 && lots + 1e-9 < min) {
      return { ok: false, error: `broker minimum is ${min} lots (${spec.symbol || symbolBase(symbol)}), this order sized ${lots}` };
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
    instrumentKey: instrumentKeyFor(symbol),
    side,
    orderType: "MARKET",
    lots,
    stopLoss: roundPrice(stop, digits),
    takeProfit: roundPrice(target, digits),
    clientTag: "zone-watch",
  };
  if (spec && spec.symbol) body.symbol = spec.symbol;

  const res = await request(
    cfg,
    `/api/v2/connections/${encodeURIComponent(cfg.connectionId)}/orders`,
    {
      method: "POST",
      body,
      headers: { "Idempotency-Key": crypto.randomUUID() },
    }
  );
  if (!res.ok) return res;
  const d = res.data || {};
  const orderId = d.orderId || d.id || null;
  const found = await waitForPosition(cfg, symbol, 3000);
  return {
    ok: true,
    id: found && found.ticket ? found.ticket : orderId,
    tradeId: found && found.ticket ? found.ticket : orderId,
    orderId,
    price: found && found.entry != null ? found.entry : null,
    lots,
    symbol: (spec && spec.symbol) || symbolBase(symbol),
    note: found ? null : "order accepted; position ticket not seen yet",
  };
}

async function resolveTicket(cfg, { positionId, tradeId, symbol, side }) {
  const direct = tradeId != null && tradeId !== "" ? String(tradeId) : positionId != null && positionId !== "" ? String(positionId) : "";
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

async function modifyStop(config, { positionId, tradeId, symbol, side, stop }) {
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

  const res = await request(
    cfg,
    `/api/v2/connections/${encodeURIComponent(cfg.connectionId)}/positions/${encodeURIComponent(ticket)}`,
    { method: "PUT", body: { stopLoss: rounded } }
  );
  if (!res.ok) return res;

  // The acknowledgement is not proof the terminal holds the stop; ask again.
  const deadline = Date.now() + 3000;
  let seen = null;
  while (Date.now() < deadline) {
    const open = await openTradesFor(cfg);
    if (open.ok) {
      const held = open.trades.find((t) => String(t.ticket) === String(ticket));
      if (!held) return { ok: false, error: "the broker no longer holds this position" };
      seen = held;
      if (held.sl != null && Math.abs(Number(held.sl) - rounded) <= Math.max(Math.abs(rounded) * 1e-6, 1e-6)) {
        return { ok: true, tradeId: ticket, stop: Number(held.sl) };
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return {
    ok: false,
    error: `the broker still shows the stop at ${seen && seen.sl != null ? seen.sl : "unknown"}`,
  };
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
    const res = await request(
      cfg,
      `/api/v2/connections/${encodeURIComponent(cfg.connectionId)}/positions/close`,
      {
        method: "POST",
        body: { instrumentKey: instrumentKeyFor(appSymbol), positionId: trade.ticket },
        headers: { "Idempotency-Key": crypto.randomUUID() },
      }
    );
    if (res.ok) closed.push(trade.ticket);
    else errors.push(`${trade.ticket}: ${res.error}`);
  }
  if (errors.length) return { ok: false, error: errors.join("; "), closed };

  // Confirm the terminal no longer holds them.
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    const now = await openTradesFor(cfg);
    if (now.ok) {
      const still = now.trades.filter((t) => String(t.symbol || "").toUpperCase() === appSymbol);
      if (!still.length) return { ok: true, closed };
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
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
  environmentKey: "atlaas",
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
  instrumentKeyFor,
  symbolForInstrument,
  account,
  openTrades,
  orders,
  pricing,
  quotes,
  place,
  modifyStop,
  closeInstrument,
  closeAll,
  test,
  // The executor's direct-mode size check asks this; Atlaas sizes in lots and
  // validates against the terminal's own symbol rules, so there is no static
  // units-per-lot table to hand back.
  unitsPerLot: () => null,
  __setFetch,
  __resetCache() {
    profileCache.clear();
    symbolsCache.clear();
    feed.cache = {};
    feed.fetchedAt = 0;
    feed.pending = null;
    feed.retryAt = 0;
    feed.lastOkAt = null;
    feed.lastError = null;
  },
};
