/**
 * The free path after the Atlaas trial: an Expert Advisor on the MT5 terminal
 * polls this server for orders and posts back account state, positions and
 * quotes.
 *
 * Why it exists: Atlaas API keys stop working when the Pro trial ends, but the
 * free plan keeps the demo terminal and one EA running. The EA opens a plain
 * HTTP conversation with ZoneWatch instead of the app calling Atlaas:
 *
 *   POST /api/ea/poll    EA -> server: account, positions, quotes; server -> EA:
 *                        queued commands (OPEN / MODIFY / CLOSE)
 *   POST /api/ea/result  EA -> server: what each command did
 *
 * Every request carries the EA token in `x-ea-token`. With no token configured
 * the endpoints refuse everything rather than run open.
 *
 * Note: Atlaas' own documentation says EAs on its hosted terminals cannot call
 * WebRequest (the terminal has no allowed URLs). The EA source in
 * bridge/zonewatch_ea.mq5 is ready for a terminal that allows outbound HTTP
 * (a self-hosted MT5, or Atlaas if they allow the URL). Until then the free
 * path needs that permission from Atlaas, or the existing local MT5 bridge.
 */

const crypto = require("crypto");

const TOKEN_ENV = "ZW_EA_TOKEN";
const ONLINE_MS = 15 * 1000;
const QUOTE_FRESH_MS = 15 * 1000;
const COMMAND_TTL_MS = 60 * 1000;

const store = {
  seenAt: 0,
  account: null,
  positions: [],
  quotes: {}, // terminal symbol (upper) -> { bid, ask, ltp, at }
  pending: new Map(), // id -> command record
  lastPollAt: null,
  lastError: null,
};

let overrideToken = "";
function __setToken(token) {
  overrideToken = String(token || "");
}

function token() {
  if (overrideToken) return overrideToken.trim();
  try {
    const cfg = require("./settings").getExecConfig();
    const fromSettings = cfg && cfg.ea && cfg.ea.token;
    if (fromSettings && String(fromSettings).trim()) return String(fromSettings).trim();
  } catch {
    // fall through to the environment variable
  }
  return String(process.env[TOKEN_ENV] || "").trim();
}

function configured() {
  return Boolean(token());
}

function hash(value) {
  return crypto.createHash("sha256").update(String(value || "")).digest();
}

/** Constant-time token check for a request carrying x-ea-token. */
function authorized(req) {
  const expected = token();
  if (!expected) return false;
  const got = String(
    (req && req.headers && (req.headers["x-ea-token"] || req.headers["X-EA-Token"])) ||
      (req && req.body && req.body.token) ||
      ""
  ).trim();
  if (!got) return false;
  return crypto.timingSafeEqual(hash(expected), hash(got));
}

function normalizeAccount(input) {
  if (!input || typeof input !== "object") return store.account;
  const tradeMode = input.tradeMode ? String(input.tradeMode).toUpperCase() : null;
  const demo =
    input.demo === true || tradeMode === "DEMO" || /trial|demo/i.test(String(input.server || ""));
  return {
    login: input.login != null ? String(input.login) : null,
    server: input.server || null,
    currency: input.currency || "USD",
    balance: Number.isFinite(Number(input.balance)) ? Number(input.balance) : null,
    equity: Number.isFinite(Number(input.equity)) ? Number(input.equity) : null,
    tradeMode,
    demo,
    leverage: Number.isFinite(Number(input.leverage)) ? Number(input.leverage) : null,
  };
}

function normalizePosition(row) {
  const ticket = row.ticket != null ? String(row.ticket) : row.positionId != null ? String(row.positionId) : null;
  const side = String(row.side || "").toUpperCase() === "SELL" ? "SELL" : "BUY";
  return {
    ticket,
    positionId: ticket,
    symbol: String(row.symbol || "").toUpperCase(),
    side,
    lots: Number.isFinite(Number(row.lots)) ? Number(row.lots) : null,
    entry: Number.isFinite(Number(row.entry)) ? Number(row.entry) : null,
    sl: Number(row.sl) > 0 ? Number(row.sl) : null,
    tp: Number(row.tp) > 0 ? Number(row.tp) : null,
    profit: Number.isFinite(Number(row.profit)) ? Number(row.profit) : null,
    magic: Number.isFinite(Number(row.magic)) ? Number(row.magic) : null,
  };
}

function ingest(body) {
  const input = body && typeof body === "object" ? body : {};
  store.seenAt = Date.now();
  store.lastPollAt = new Date().toISOString();
  if (input.account) store.account = normalizeAccount(input.account);
  if (Array.isArray(input.positions)) {
    store.positions = input.positions.map(normalizePosition).filter((p) => p.symbol);
  }
  if (input.quotes && typeof input.quotes === "object") {
    const at = Date.now();
    for (const [rawSymbol, row] of Object.entries(input.quotes)) {
      const symbol = String(rawSymbol || "").toUpperCase();
      if (!symbol || !row) continue;
      const bid = Number(row.bid);
      const ask = Number(row.ask);
      const ltp = Number(row.ltp ?? row.price);
      if (!Number.isFinite(bid) && !Number.isFinite(ask) && !Number.isFinite(ltp)) continue;
      store.quotes[symbol] = {
        bid: Number.isFinite(bid) ? bid : null,
        ask: Number.isFinite(ask) ? ask : null,
        ltp: Number.isFinite(ltp) ? ltp : null,
        at,
      };
    }
  }
  return store;
}

/** Commands the EA should run now, as plain objects. */
function drainCommands() {
  const now = Date.now();
  const out = [];
  for (const cmd of store.pending.values()) {
    if (cmd.done) continue;
    if (now - cmd.createdAt > COMMAND_TTL_MS) {
      finish(cmd.id, { ok: false, error: "expired before the EA picked it up" });
      continue;
    }
    if (cmd.sentAt) {
      // Still show it until it is answered, so a lost poll reply retries.
      out.push(cmd.payload);
      continue;
    }
    cmd.sentAt = now;
    out.push(cmd.payload);
  }
  return out;
}

function finish(id, result) {
  const cmd = store.pending.get(id);
  if (!cmd || cmd.done) return false;
  cmd.done = true;
  if (cmd.timer) clearTimeout(cmd.timer);
  store.pending.delete(id);
  cmd.resolve(result && typeof result === "object" ? result : { ok: false, error: "empty result" });
  return true;
}

function send(type, payload, { timeout = 15000 } = {}) {
  if (!configured()) return Promise.resolve({ ok: false, error: "no EA token configured" });
  const id = `ea-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`;
  const command = { id, type, payload: { id, type, ...payload } };
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (!store.pending.has(id)) return;
      store.pending.delete(id);
      resolve({ ok: false, error: `EA did not answer within ${Math.round(timeout / 1000)}s` });
    }, timeout);
    store.pending.set(id, {
      id,
      type,
      payload: command.payload,
      createdAt: Date.now(),
      sentAt: 0,
      done: false,
      timer,
      resolve,
    });
  });
}

function online() {
  return store.seenAt > 0 && Date.now() - store.seenAt < ONLINE_MS;
}

function demoConfirmed() {
  return Boolean(store.account && (store.account.demo === true || store.account.tradeMode === "DEMO"));
}

/** Newest EA quote for one terminal symbol name (e.g. XAUUSD, USTEC). */
function quote(symbol) {
  const key = String(symbol || "").toUpperCase();
  const row = store.quotes[key];
  if (!row) return null;
  if (Date.now() - row.at > QUOTE_FRESH_MS) return null;
  return { ...row };
}

function positions() {
  return store.positions.slice();
}

function status() {
  return {
    configured: configured(),
    online: online(),
    seenAt: store.seenAt ? new Date(store.seenAt).toISOString() : null,
    lastPollAt: store.lastPollAt,
    account: store.account,
    positions: store.positions.length,
    quotes: Object.keys(store.quotes).length,
    pendingCommands: [...store.pending.values()].filter((c) => !c.done).length,
    lastError: store.lastError,
  };
}

function __reset() {
  store.seenAt = 0;
  store.account = null;
  store.positions = [];
  store.quotes = {};
  for (const cmd of store.pending.values()) {
    if (cmd.timer) clearTimeout(cmd.timer);
  }
  store.pending.clear();
  store.lastPollAt = null;
  store.lastError = null;
  overrideToken = "";
}

module.exports = {
  TOKEN_ENV,
  token,
  configured,
  authorized,
  ingest,
  drainCommands,
  finish,
  send,
  online,
  demoConfirmed,
  positions,
  __positions: positions,
  quote,
  status,
  __setToken,
  __reset,
};
