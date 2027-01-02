/**
 * Local settings store.
 *
 * The price API key lives here, in a file on the machine running the app.
 * It is never sent back to the browser in full and never logged. The browser
 * only ever sees a masked hint such as "••••abcd".
 */

const fs = require("fs");
const path = require("path");
const { writeJson, realTarget } = require("./atomicWrite");
const marketscope = require("./marketscope");
const { demoWindow, APPROVED_LOTS } = require("./liverule");

const FILE = require("./stateDir").file("settings.json");

/*
 * The parsed settings, held in memory between writes.
 *
 * This file is asked for a few thousand times inside one watch cycle — every
 * getter parses it again — and the counters at /api/state-io showed that was the
 * single largest source of folder traffic on the host, tens of gigabytes a day
 * of reading the same unchanged bytes. It only ever changes through write()
 * below, in this process, so invalidation is exact: a save clears the cache and
 * the next getter reads the file once.
 *
 * read() hands back a shallow copy so a caller doing `const s = read(); s.x =
 * ...` before write(s) cannot alter the cached object behind write's back.
 * Nothing here mutates a nested value in place; the setters replace a whole
 * top-level key, which the copy contains.
 */
let cache = null;

function read() {
  if (cache) return { ...cache };
  let stored = {};
  try {
    const raw = fs.readFileSync(FILE, "utf-8").trim();
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object") stored = parsed;
    }
  } catch {
    // No file yet, or unreadable: an empty record, cached like any other so a
    // broken file is not re-parsed on every getter. The next write replaces it.
  }
  cache = stored;
  return { ...cache };
}

function write(obj) {
  // This file holds the broker credentials, so it is written through the shared
  // atomic writer and keeps its 0600 permissions.
  writeJson(FILE, obj, 2);
  try {
    fs.chmodSync(realTarget(FILE), 0o600);
  } catch {}
  // The file on disk is now the truth; the next getter re-reads it.
  cache = null;
}

/**
 * The dashboard password. Stored as a scrypt hash plus the cookie-signing
 * secret; the password itself is never written anywhere.
 */
/**
 * Exa API key for the assistant's internet search. Server-side only: the browser
 * never receives more than the last four characters.
 */
function getWebSearchKey() {
  const stored = read();
  return typeof stored.webSearchKey === "string" ? stored.webSearchKey : "";
}

function setWebSearchKey(key) {
  const stored = read();
  const value = String(key || "").trim();
  if (value) stored.webSearchKey = value.slice(0, 300);
  write(stored);
  return getWebSearchKey();
}

function clearWebSearchKey() {
  const stored = read();
  delete stored.webSearchKey;
  write(stored);
}

function getAuth() {
  const stored = read();
  const auth = stored.auth;
  if (!auth || typeof auth !== "object" || !auth.hash || !auth.salt) return null;
  return auth;
}

function setAuth(auth) {
  const stored = read();
  stored.auth = auth;
  write(stored);
  return auth;
}

function clearAuth() {
  const stored = read();
  delete stored.auth;
  write(stored);
}

function getKey() {
  const stored = read();
  return typeof stored.twelveDataKey === "string" ? stored.twelveDataKey : "";
}

function setKey(key) {
  const stored = read();
  stored.twelveDataKey = String(key || "").trim();
  write(stored);
}

function clearKey() {
  const stored = read();
  delete stored.twelveDataKey;
  write(stored);
}

/** Per-instrument provider symbol overrides, e.g. { NASDAQ: "QQQ" }. */
function getSymbols() {
  const stored = read();
  const s = stored.symbols;
  return s && typeof s === "object" ? s : {};
}

function setSymbols(symbols) {
  const stored = read();
  const clean = {};
  if (symbols && typeof symbols === "object") {
    for (const [k, v] of Object.entries(symbols)) {
      const val = String(v || "").trim();
      if (val) clean[k] = val.slice(0, 24);
    }
  }
  stored.symbols = clean;
  write(stored);
}

/** Per-instrument provider choice, e.g. { NASDAQ: "yahoo" }. */
function getProviders() {
  const stored = read();
  const p = stored.providers;
  return p && typeof p === "object" ? p : {};
}

function setProviders(providers) {
  const stored = read();
  const clean = {};
  const allowed = new Set(["yahoo", "twelvedata", "demo"]);
  if (providers && typeof providers === "object") {
    for (const [k, v] of Object.entries(providers)) {
      const val = String(v || "").trim();
      if (allowed.has(val)) clean[k] = val;
    }
  }
  stored.providers = clean;
  write(stored);
}

/**
 * The candle feed chosen in Settings. "" means no choice has been saved yet,
 * which lets CANDLE_PROVIDER act as the default for a fresh install.
 */
function getCandleProvider() {
  const stored = read();
  const value = String(stored.candleProvider || "").toLowerCase();
  return ["auto", "deriv", "yahoo", "oanda"].includes(value) ? value : "";
}

function setCandleProvider(provider) {
  const stored = read();
  const value = String(provider || "").toLowerCase();
  if (["auto", "deriv", "yahoo", "oanda"].includes(value)) stored.candleProvider = value;
  else delete stored.candleProvider;
  write(stored);
}

/** Discord webhook URL for alert delivery. */
function getDiscord() {
  const stored = read();
  return typeof stored.discordWebhook === "string" ? stored.discordWebhook : "";
}

function setDiscord(url) {
  const stored = read();
  const value = String(url || "").trim();
  if (value) stored.discordWebhook = value;
  else delete stored.discordWebhook;
  write(stored);
}

/**
 * Trading preferences: sizing, news blackout, timeframe filter and the daily
 * loss guard. Stored under a single `trading` object so one call reads them all.
 */
function getTradingConfig() {
  const stored = read();
  const c = stored.trading && typeof stored.trading === "object" ? stored.trading : {};

  const num = (value, fallback, min) => {
    const n = Number(value);
    return Number.isFinite(n) && n >= min ? n : fallback;
  };

  return {
    accountSize: num(c.accountSize, 0, 0),
    riskPercent: num(c.riskPercent, 0, 0),
    newsBlackout: c.newsBlackout !== false,
    blackoutMinutes: num(c.blackoutMinutes, 15, 1),
    mtfFilter: c.mtfFilter !== false,
    // One switch for the whole daily stop. Off means neither limit applies.
    guardEnabled: c.guardEnabled !== false,
    dailyMaxLosses: num(c.dailyMaxLosses, 3, 0),
    dailyMaxLossR: num(c.dailyMaxLossR, 2, 0),
    // Measured in research/confluence_test.js: requiring a higher score did not
    // improve results (min 3 was actually worse than min 0). Kept at 0 so the
    // checklist is shown for information but does not block a setup.
    minConfluence: num(c.minConfluence, 0, 0),
  };
}

function setTradingConfig(patch) {
  const stored = read();
  const current = getTradingConfig();
  const next = { ...current };

  if (patch && typeof patch === "object") {
    if (patch.accountSize != null) next.accountSize = Math.max(0, Number(patch.accountSize) || 0);
    if (patch.riskPercent != null) next.riskPercent = Math.max(0, Number(patch.riskPercent) || 0);
    if (patch.blackoutMinutes != null)
      next.blackoutMinutes = Math.max(1, Number(patch.blackoutMinutes) || 15);
    if (patch.guardEnabled != null) next.guardEnabled = Boolean(patch.guardEnabled);
    if (patch.dailyMaxLosses != null)
      next.dailyMaxLosses = Math.max(0, Number(patch.dailyMaxLosses) || 0);
    if (patch.dailyMaxLossR != null)
      next.dailyMaxLossR = Math.max(0, Number(patch.dailyMaxLossR) || 0);
    if (patch.newsBlackout != null) next.newsBlackout = Boolean(patch.newsBlackout);
    if (patch.mtfFilter != null) next.mtfFilter = Boolean(patch.mtfFilter);
    if (patch.minConfluence != null)
      next.minConfluence = Math.min(5, Math.max(0, Number(patch.minConfluence) || 0));
  }

  stored.trading = next;
  write(stored);
  return next;
}

/**
 * Which markets the watcher should follow. Missing = enabled.
 *
 * Only the three app markets are configurable. Removed FX pairs can no longer
 * be switched back on from the dashboard.
 */
const DEFAULT_DISABLED_MARKETS = {};

function getEnabledMarkets() {
  const stored = read();
  const m = stored.markets && typeof stored.markets === "object" ? stored.markets : {};
  const out = {};
  for (const symbol of marketscope.APP_MARKETS) {
    out[symbol] = m[symbol] !== false;
  }
  return out;
}

function setEnabledMarkets(patch) {
  const stored = read();
  const current = stored.markets && typeof stored.markets === "object" ? stored.markets : {};
  const next = {};
  if (patch && typeof patch === "object") {
    for (const [symbol, enabled] of Object.entries(patch)) {
      const sym = String(symbol).toUpperCase();
      if (!marketscope.isAppMarket(sym)) continue;
      next[sym] = Boolean(enabled);
    }
  }
  for (const symbol of marketscope.APP_MARKETS) {
    if (next[symbol] === undefined) next[symbol] = current[symbol] !== false;
  }
  stored.markets = next;
  write(stored);
  return getEnabledMarkets();
}

/**
 * Assistant credentials. Stored server-side only; the UI and API only ever see
 * a masked hint, never the key itself.
 */
const AI_PROVIDER_CHOICES = new Set(["auto", "groq", "inferway", "malibu"]);

function getAiConfig() {
  const stored = read();
  const c = stored.ai && typeof stored.ai === "object" ? stored.ai : {};
  const provider = String(c.provider || "auto").trim().toLowerCase();
  return {
    apiKey: typeof c.apiKey === "string" ? c.apiKey : "",
    baseUrl: typeof c.baseUrl === "string" ? c.baseUrl : "",
    model: typeof c.model === "string" ? c.model : "",
    inferwayKey: typeof c.inferwayKey === "string" ? c.inferwayKey : "",
    malibuKey: typeof c.malibuKey === "string" ? c.malibuKey : "",
    provider: AI_PROVIDER_CHOICES.has(provider) ? provider : "auto",
  };
}

function setAiConfig(patch) {
  const stored = read();
  const current = getAiConfig();
  const next = { ...current };
  if (patch && typeof patch === "object") {
    if (typeof patch.apiKey === "string" && patch.apiKey.trim()) next.apiKey = patch.apiKey.trim().slice(0, 400);
    if (patch.baseUrl != null) next.baseUrl = String(patch.baseUrl).trim();
    if (patch.model != null) next.model = String(patch.model).trim();
    if (typeof patch.inferwayKey === "string" && patch.inferwayKey.trim()) {
      next.inferwayKey = patch.inferwayKey.trim().slice(0, 400);
    }
    if (typeof patch.malibuKey === "string" && patch.malibuKey.trim()) {
      next.malibuKey = patch.malibuKey.trim().slice(0, 400);
    }
    if (patch.provider != null) {
      const provider = String(patch.provider).trim().toLowerCase();
      if (AI_PROVIDER_CHOICES.has(provider)) next.provider = provider;
    }
  }
  stored.ai = next;
  write(stored);
  return next;
}

function clearAiConfig(which) {
  const stored = read();
  if (stored.ai) {
    const current = getAiConfig();
    const target = String(which || "").trim().toLowerCase();
    const next = { ...current };
    if (target === "inferway") next.inferwayKey = "";
    else if (target === "malibu") next.malibuKey = "";
    else if (target === "groq") next.apiKey = "";
    else {
      next.apiKey = "";
      next.inferwayKey = "";
      next.malibuKey = "";
    }
    stored.ai = next;
    write(stored);
  }
  return getAiConfig();
}

function getIvbAlerts() {
  const stored = read();
  return stored.ivbAlerts !== false;
}

function setIvbAlerts(enabled) {
  const stored = read();
  stored.ivbAlerts = Boolean(enabled);
  write(stored);
}

/**
 * Markets that move together. Only one alert is sent per group, so this is the
 * list that decides what counts as "the same trade".
 */
const DEFAULT_CORRELATION_GROUPS = [];

function cleanGroups(groups) {
  if (!Array.isArray(groups)) return [];
  return groups
    .map((g) => {
      if (!Array.isArray(g)) return [];
      const symbols = g
        .map((s) => String(s || "").toUpperCase().trim())
        .filter((s) => Boolean(s) && marketscope.isAppMarket(s));
      return [...new Set(symbols)];
    })
    .filter((g) => g.length >= 2);
}

/**
 * External uptime ping. The URL belongs to a service like Healthchecks.io;
 * it contains a token, so it is stored like a secret and only shown masked.
 */
function getStatusPingUrl() {
  const stored = read();
  return typeof stored.statusPingUrl === "string" ? stored.statusPingUrl : "";
}

function getStatusPingHint() {
  const url = getStatusPingUrl();
  return url ? "••••" + url.slice(-6) : "";
}

function setStatusPingUrl(url) {
  const stored = read();
  stored.statusPingUrl = String(url || "").trim();
  write(stored);
  return stored.statusPingUrl;
}

/** Only send Discord alerts while the market is actually open. */
function getAlertOnlyWhenOpen() {
  const stored = read();
  return stored.alertOnlyWhenOpen !== false;
}

function setAlertOnlyWhenOpen(on) {
  const stored = read();
  stored.alertOnlyWhenOpen = Boolean(on);
  write(stored);
  return stored.alertOnlyWhenOpen;
}

/**
 * Only alert when the brain has a proven rule for this market's current
 * condition. On by default: silence is the correct answer when nothing has
 * been shown to work, and every held-back signal is listed in the dashboard.
 */
function getBrainGate() {
  const stored = read();
  return stored.brainGate !== false;
}

function setBrainGate(on) {
  const stored = read();
  stored.brainGate = Boolean(on);
  write(stored);
  return stored.brainGate;
}

/** Master switch. Off means every market alerts on its own. */
function getCorrelationEnabled() {
  const stored = read();
  return stored.correlationEnabled !== false;
}

function setCorrelationEnabled(on) {
  const stored = read();
  stored.correlationEnabled = Boolean(on);
  write(stored);
  return stored.correlationEnabled;
}

function getCorrelationGroups() {
  const stored = read();
  if (!Array.isArray(stored.correlationGroups)) {
    return DEFAULT_CORRELATION_GROUPS.map((g) => [...g]);
  }
  return cleanGroups(stored.correlationGroups);
}

/** Passing null (or nothing) resets to the built-in groups. */
function setCorrelationGroups(groups) {
  const stored = read();
  if (groups == null) {
    delete stored.correlationGroups;
    write(stored);
    return getCorrelationGroups();
  }
  stored.correlationGroups = cleanGroups(groups);
  write(stored);
  return stored.correlationGroups;
}

/**
 * Markets allowed to send signals even though the lab blocked them. These
 * alerts are labelled unproven so the override is never mistaken for an edge.
 * Gold is here by request.
 *
 * BTCUSD is deliberately not on the list. Its latest measurement was 974 unseen
 * trades at 0.068R each with a t-statistic of 1.75 — below the 0.08R and 2 the
 * app asks of itself, and that is before bitcoin's spread, the widest of the
 * eleven markets. Adding it would put an UNPROVEN label on noise rather than a
 * market the app believes in. It is one field in Settings if that call should
 * change, and the zones for it still show on the dashboard either way.
 */
function getUnprovenMarkets() {
  const stored = read();
  const list = stored.unprovenMarkets;
  if (!Array.isArray(list)) return ["XAUUSD"];
  return list.map((s) => String(s).toUpperCase()).filter((s) => marketscope.isAppMarket(s));
}

function setUnprovenMarkets(list) {
  const stored = read();
  const clean = Array.isArray(list)
    ? list.map((s) => String(s).toUpperCase()).filter((s) => marketscope.isAppMarket(s))
    : [];
  stored.unprovenMarkets = clean;
  write(stored);
  return clean;
}

/** Quiet hours, in UTC. Alerts are suppressed but the watcher keeps running. */
function getQuietHours() {
  const stored = read();
  const q = stored.quietHours && typeof stored.quietHours === "object" ? stored.quietHours : {};
  const num = (v, fallback) => {
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 && n <= 23 ? n : fallback;
  };
  return {
    enabled: q.enabled === true,
    from: num(q.from, 22),
    to: num(q.to, 7),
  };
}

function setQuietHours(patch) {
  const stored = read();
  const current = getQuietHours();
  const next = { ...current };
  if (patch && typeof patch === "object") {
    if (patch.enabled != null) next.enabled = Boolean(patch.enabled);
    if (patch.from != null) next.from = Math.min(23, Math.max(0, Number(patch.from) || 0));
    if (patch.to != null) next.to = Math.min(23, Math.max(0, Number(patch.to) || 0));
  }
  stored.quietHours = next;
  write(stored);
  return next;
}

const CHANNEL_KEYS = ["alerts", "signals", "results", "news", "daily", "recap"];

/** Per-purpose webhook overrides, e.g. { news: "https://discord.com/api/webhooks/..." }. */
function getDiscordChannels() {
  const stored = read();
  const raw = stored.discordChannels;
  const out = {};
  if (raw && typeof raw === "object") {
    for (const key of CHANNEL_KEYS) {
      if (typeof raw[key] === "string" && raw[key].trim()) out[key] = raw[key].trim();
    }
  }
  return out;
}

/** Merge a patch of channel webhooks. An empty string clears that channel. */
function setDiscordChannels(patch) {
  const stored = read();
  const current = getDiscordChannels();
  if (patch && typeof patch === "object") {
    for (const key of CHANNEL_KEYS) {
      if (!Object.prototype.hasOwnProperty.call(patch, key)) continue;
      const value = String(patch[key] || "").trim();
      if (value) current[key] = value;
      else delete current[key];
    }
  }
  stored.discordChannels = current;
  write(stored);
}

/**
 * The Discord application behind the /ask slash command: its id, the Ed25519
 * public key Discord signs interactions with, the one user id allowed to ask,
 * and the bot token used only to register the command. The token never leaves
 * the server and is masked wherever it is shown.
 */
function getDiscordCommand() {
  const stored = read();
  const raw = stored.discordCommand && typeof stored.discordCommand === "object" ? stored.discordCommand : {};
  const text = (v, max) => String(v || "").trim().slice(0, max);
  return {
    appId: text(raw.appId, 32),
    publicKey: text(raw.publicKey, 80),
    ownerId: text(raw.ownerId, 32),
    botToken: text(raw.botToken, 200),
  };
}

/** Merge a patch; clearToken empties the bot token without touching the rest. */
function setDiscordCommand(patch) {
  const stored = read();
  const next = getDiscordCommand();
  if (patch && typeof patch === "object") {
    if (patch.appId != null) next.appId = String(patch.appId).trim().slice(0, 32);
    if (patch.publicKey != null) next.publicKey = String(patch.publicKey).trim().slice(0, 80);
    if (patch.ownerId != null) next.ownerId = String(patch.ownerId).trim().slice(0, 32);
    if (typeof patch.botToken === "string" && patch.botToken.trim()) {
      next.botToken = patch.botToken.trim().slice(0, 200);
    }
    if (patch.clearToken) next.botToken = "";
  }
  stored.discordCommand = next;
  write(stored);
  return next;
}

/** What the browser may see about the /ask setup: no token, only its tail. */
function getDiscordCommandStatus() {
  const cmd = getDiscordCommand();
  return {
    appId: cmd.appId,
    publicKey: cmd.publicKey,
    ownerId: cmd.ownerId,
    token: cmd.botToken ? `\u2022\u2022\u2022\u2022${cmd.botToken.slice(-4)}` : "",
    ready: Boolean(cmd.appId && cmd.publicKey && cmd.ownerId),
  };
}

/** Whether news-risk warnings are also posted to Discord. */
function getDiscordNews() {
  const stored = read();
  return stored.discordNews !== false;
}

function setDiscordNews(enabled) {
  const stored = read();
  stored.discordNews = Boolean(enabled);
  write(stored);
}

/** Whether the bot draws its own zones from candle data. */
function getAutoZones() {
  const stored = read();
  return stored.autoZones !== false;
}

function setAutoZones(enabled) {
  const stored = read();
  stored.autoZones = Boolean(enabled);
  write(stored);
}

/** Whether signal changes are posted to Discord. */
function getSignalAlerts() {
  const stored = read();
  return stored.signalAlerts !== false;
}

function setSignalAlerts(enabled) {
  const stored = read();
  stored.signalAlerts = Boolean(enabled);
  write(stored);
}

/** Whether market session open/close alerts are posted to Discord. */
function getSessionAlerts() {
  const stored = read();
  return stored.sessionAlerts !== false;
}

function getApproachAlerts() {
  const stored = read();
  return stored.approachAlerts !== false;
}

function setApproachAlerts(enabled) {
  const stored = read();
  stored.approachAlerts = Boolean(enabled);
  write(stored);
}

function setSessionAlerts(enabled) {
  const stored = read();
  stored.sessionAlerts = Boolean(enabled);
  write(stored);
}

/** Only ever reveal the last four characters. */
function mask(key) {
  if (!key) return "";
  const tail = key.length >= 4 ? key.slice(-4) : key;
  return "••••" + tail;
}

/* ------------------------------------------------------------------ *
 * Auto-trading
 *
 * Off by default, paper mode by default, and every value clamped to
 * something survivable. The executor refuses anything outside these.
 * ------------------------------------------------------------------ */

// The brokers a simulated trade can be priced at. A stored value that is not in
// this list (a broker the owner stopped using) reads as the default, so an old
// saved choice can never break the page or the cost book.
const COST_MODELS = ["exness-standard", "justmarkets-standard", "none"];

const EXEC_DEFAULTS = {
  enabled: false,
  mode: "paper",
  // Which broker's published average spread prices a simulated trade. The
  // trades here are simulated, so there is no live quote to record; this table
  // is the honest alternative, and the row says it is modelled, not observed.
  // "none" leaves every trade marked cost not recorded.
  costModel: "exness-standard",
  riskPct: 0.5,
  // The daily stop is a switch of its own, and off by default: the owner asked
  // for it to be removed for now, with a way to turn it back on in the paper
  // panel. The percentage below is kept, so switching it on restores the limit
  // rather than needing the number typed again.
  dailyStop: false,
  maxDailyLossPct: 2,
  maxPositions: 2,
  accountBalance: 1000,
  // Take half the position off at +1R (stops.js). The book's own exits say
  // 41.6% of signals reached 1R and only 6.7% reached the 2R target, so banking
  // half there is worth more than the 0.5R it gives up on the target hits.
  partialExit: true,
  // How much of the position is banked at the partial, and at what open profit
  // in R. The rule stays half at +1R: both numbers are settings so the exit
  // audit can price an alternative on the paths it already has, instead of the
  // app changing its exit on a hunch. Paper only — a real broker holds the
  // position whole (stops.partialActive).
  partialFraction: 0.5,
  partialAtR: 1,
  // A trade taken against the daily bias is the account's clearest leak: 21
  // closed trades at 19% wins and −0.28R each, against 18 agreeing trades at
  // 38.9% and +0.13R. This is a hard filter, and the refusals it makes are
  // journaled like every other hold, so its own cost is measured too.
  requireDailyBiasAgreement: true,
  // Refuse a new entry when the broker quotes a spread this many times its
  // normal one. Rollover and news widen the quote; the table in costs.js is a
  // constant and cannot see that. Inactive with no live reading — an unknown
  // spread is not evidence of a wide one.
  spreadGuard: { enabled: true, maxMultiple: 3 },
  // Re-entering the zone that just stopped the trade out turns one bad read
  // into two. Zero means off, which is the default: the guard waits until the
  // book says re-entries lose.
  zoneCooldownMinutes: 0,
  // The exploration lane exists to produce evidence, not to hold positions: it
  // lost 0.25R over 19 paper trades. One at a time is the cap; zero means
  // unlimited, and the lane stays quarter size either way.
  maxOpenExploration: 1,
  // A setup whose entry has already left the zone by more than this share of
  // its own risk is a chase. The exit audit's drift measurement is what would
  // justify a number; until then this is off (0), not quietly switched on.
  maxChaseR: 0,
  // Close at the market after this long, on top of maxHoldHours. Zero is off.
  // The audit's hold curve prices the alternative; the rule waits for it.
  maxHoldMinutes: 0,
  // Risk on one side of the dollar, as a percentage of equity, when it would
  // otherwise be spread across several "different" trades. Zero is off.
  maxCorrelatedRiskPct: 0,
  // Refuse a target that is inside N× the round-trip cost in R. Zero is off.
  // BTCUSD's modelled cost is 0.061R against a 0.06R gross — the case for a
  // number exists, but the observation that would set it is still missing.
  minEdgeCostMultiple: 0,
  // A position that has not resolved in a day is dead weight: it holds one of
  // the two slots and the setup is no longer the one that was signalled. The
  // tracker already expires signals at 24h; this is the executor doing the
  // same, at the market rather than on paper.
  maxHoldHours: 24,
  // Leverage the paper account models. A real $200 account cannot open these
  // positions without borrowing, so paper reserves notional / leverage as
  // margin and refuses an order that would need more than the free margin.
  leverage: 2000,
  // Margin level (equity / margin used) at which paper stops positions out, as
  // a percentage. 100 closes when equity no longer covers the margin, 50 when
  // half of it is gone — the level most retail brokers use.
  stopOutPct: 100,
  symbolSuffix: "m",
  symbolOverrides: { NASDAQ: "USTEC" },
  // Owner-approved fixed order size per market, in lots. NASDAQ uses 0.05 on
  // TickerAll (the broker minimum) instead of the 0.5% risk calculation; its
  // real risk is reported on the order and the position size card.
  symbolLots: { ...APPROVED_LOTS },
  bridgeUrl: "",
  bridgeSecret: "",
  // A broker's own REST API, for accounts with no terminal to run: the app
  // places the order from the cloud and the broker holds the stop. Off until
  // an account id and token are filled in.
  direct: {
    provider: "oanda",
    environment: "practice",
    accountId: "",
    token: "",
    // TickerAll auto-reconnect: the Exness demo broker login, used only to
    // re-arm a cooled TickerAll session. The password is a secret like token.
    brokerServer: "Exness-MT5Trial16",
    brokerAccount: "",
    brokerPassword: "",
  },
  requireGate: true,
  // The two ways a refused signal can still trade, and how small it must be.
  // Exploration exists so an unproven market produces outcomes at all; live
  // evidence is the market's own results earning half size. Neither is proof.
  // `mode` is what the exploration budget buys. "risk" places a quarter-size
  // trade in the account; "shadow" hands the same setup to the shadow book,
  // which prices it for nothing. The lane has been losing (−0.25R over 19 paper
  // trades) and its only job is to produce evidence, so the free book is the
  // default. The cost is that the tracker stops scoring these, and with it the
  // live-evidence path that earns half-size trades; switching back to "risk"
  // restores that at the old price.
  exploration: {
    enabled: true,
    perDay: 3,
    perSymbolPerDay: 1,
    sizeMultiplier: 0.25,
    mode: "shadow",
    // The lane's own record can pause one market. The last three exploration
    // trades netting −1.2R or worse, or three exploration losses in a row,
    // stops that market for two weeks. Three trades is the sample the live lane
    // actually reaches; five never did. Every number is a setting, so the pause
    // is visible rather than inferred.
    // The whole lane can stop too. Ten closes at the same −0.4R per trade the
    // market rule uses is the rolling reading; thirty closes is the
    // pre-registered stop, and it asks for the gate's own +0.08R bar. Neither
    // number comes from the live sample. `laneFloorR` is derived in
    // exploration.brakeConfig, so it is not stored here.
    brake: {
      enabled: true,
      afterTrades: 3,
      floorR: -1.2,
      lossStreak: 3,
      pauseDays: 14,
      laneAfterTrades: 10,
      stopAfterTrades: 30,
      stopFloorR: 0.08,
      resumeAfter: 0,
      resumeFloorR: 0,
    },
    // "order" spends the day's slots in watch-list order. "uncertainty"
    // prioritises the markets with the least evidence. Off by default: it
    // changes which market gets the slot.
    priority: "order",
  },
  liveEvidence: { enabled: true, minTrades: 20, minExpectancy: 0.05, minTStat: 1.5, sizeMultiplier: 0.5 },
  // TradingView can only send alerts, so these settings describe the receiver.
  // requireGate stays true by default: an alert from outside the app has not
  // been measured by the brain, and should not silently skip it.
  tv: { enabled: false, secret: "", requireGate: true },
  // The free path after the Atlaas trial: an Expert Advisor on the MT5 terminal
  // polls /api/ea/poll with this token. Never returned to the browser.
  ea: { token: "" },
  // Broker costs. Spreads come from server/costs.js unless overridden per
  // symbol here; commission and swap default to zero rather than a guess.
  // Slippage is charged as a fraction of the spread, with per-symbol overrides
  // in `slippage` when one market behaves differently.
  costs: {
    spreads: {},
    commissionPerLot: 0,
    swapPerLotPerNight: 0,
    slippage: {},
    slippageSpreadMultiple: 0.25,
  },
};

function getExecConfig() {
  const stored = read();
  const exec = stored.exec && typeof stored.exec === "object" ? stored.exec : {};
  const demo = demoWindow();
  const config = {
    ...EXEC_DEFAULTS,
    ...exec,
    costModel: COST_MODELS.includes(String(exec.costModel || "").trim().toLowerCase())
      ? String(exec.costModel).trim().toLowerCase()
      : EXEC_DEFAULTS.costModel,
    // Stored values are not trusted to be booleans: an old string "false"
    // must never switch the daily stop on.
    dailyStop: exec.dailyStop === true,
    symbolOverrides: { ...EXEC_DEFAULTS.symbolOverrides, ...(exec.symbolOverrides || {}) },
    symbolLots: { ...EXEC_DEFAULTS.symbolLots, ...(exec.symbolLots || {}) },
    tv: { ...EXEC_DEFAULTS.tv, ...(exec.tv || {}) },
    ea: { ...EXEC_DEFAULTS.ea, ...(exec.ea || {}) },
    direct: { ...EXEC_DEFAULTS.direct, ...(exec.direct || {}) },
    exploration: {
      ...EXEC_DEFAULTS.exploration,
      ...(exec.exploration || {}),
      brake: {
        ...EXEC_DEFAULTS.exploration.brake,
        ...((exec.exploration && exec.exploration.brake) || {}),
      },
    },
    liveEvidence: { ...EXEC_DEFAULTS.liveEvidence, ...(exec.liveEvidence || {}) },
    spreadGuard: { ...EXEC_DEFAULTS.spreadGuard, ...(exec.spreadGuard || {}) },
    costs: {
      ...EXEC_DEFAULTS.costs,
      ...(exec.costs || {}),
      spreads: { ...(exec.costs && exec.costs.spreads) },
    },
  };
  // Approved temporary demo window: demo trading runs the current live rule.
  // Orders go to the Exness demo account through TickerAll in direct mode
  // (demo only). Daily limits and every other saved value are kept.
  if (demo.active) {
    config.enabled = true;
    config.mode = demo.mode === "direct" ? "direct" : "paper";
    if (config.mode === "direct") {
      config.direct = {
        ...config.direct,
        provider: demo.broker || "tickerall",
        environment: "practice",
      };
    }
  }
  config.demoWindow = demo;
  return config;
}

function clampNumber(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function setExecConfig(patch = {}) {
  const stored = read();
  const current = getExecConfig();
  const next = { ...current };

  if (patch.enabled !== undefined) next.enabled = Boolean(patch.enabled);
  if (patch.mode !== undefined) {
    next.mode = ["paper", "bridge", "direct"].includes(patch.mode) ? patch.mode : "paper";
  }
  if (patch.costModel !== undefined) {
    const chosen = String(patch.costModel || "").trim().toLowerCase();
    next.costModel = COST_MODELS.includes(chosen) ? chosen : current.costModel;
  }
  if (patch.riskPct !== undefined) next.riskPct = clampNumber(patch.riskPct, 0.01, 3, current.riskPct);
  if (patch.maxDailyLossPct !== undefined) {
    next.maxDailyLossPct = clampNumber(patch.maxDailyLossPct, 0.5, 10, current.maxDailyLossPct);
  }
  if (patch.dailyStop !== undefined) next.dailyStop = Boolean(patch.dailyStop);
  if (patch.maxPositions !== undefined) {
    next.maxPositions = Math.round(clampNumber(patch.maxPositions, 1, 5, current.maxPositions));
  }
  if (patch.accountBalance !== undefined) {
    next.accountBalance = clampNumber(patch.accountBalance, 1, 1e9, current.accountBalance);
  }
  if (patch.leverage !== undefined) {
    next.leverage = Math.round(clampNumber(patch.leverage, 1, 3000, current.leverage));
  }
  if (patch.stopOutPct !== undefined) {
    next.stopOutPct = Math.round(clampNumber(patch.stopOutPct, 0, 100, current.stopOutPct));
  }
  if (patch.requireGate !== undefined) next.requireGate = Boolean(patch.requireGate);
  if (patch.partialExit !== undefined) next.partialExit = Boolean(patch.partialExit);
  if (patch.maxHoldHours !== undefined) {
    next.maxHoldHours = Math.round(clampNumber(patch.maxHoldHours, 0, 168, current.maxHoldHours));
  }
  if (patch.partialFraction !== undefined) {
    next.partialFraction = clampNumber(patch.partialFraction, 0.1, 0.9, current.partialFraction);
  }
  if (patch.partialAtR !== undefined) {
    next.partialAtR = clampNumber(patch.partialAtR, 0.5, 3, current.partialAtR);
  }
  if (patch.requireDailyBiasAgreement !== undefined) {
    next.requireDailyBiasAgreement = Boolean(patch.requireDailyBiasAgreement);
  }
  if (patch.zoneCooldownMinutes !== undefined) {
    next.zoneCooldownMinutes = Math.round(
      clampNumber(patch.zoneCooldownMinutes, 0, 1440, current.zoneCooldownMinutes)
    );
  }
  if (patch.maxOpenExploration !== undefined) {
    next.maxOpenExploration = Math.round(
      clampNumber(patch.maxOpenExploration, 0, 5, current.maxOpenExploration)
    );
  }
  if (patch.maxChaseR !== undefined) {
    next.maxChaseR = clampNumber(patch.maxChaseR, 0, 3, current.maxChaseR);
  }
  if (patch.maxHoldMinutes !== undefined) {
    next.maxHoldMinutes = Math.round(
      clampNumber(patch.maxHoldMinutes, 0, 1440, current.maxHoldMinutes)
    );
  }
  if (patch.maxCorrelatedRiskPct !== undefined) {
    next.maxCorrelatedRiskPct = clampNumber(
      patch.maxCorrelatedRiskPct,
      0,
      20,
      current.maxCorrelatedRiskPct
    );
  }
  if (patch.minEdgeCostMultiple !== undefined) {
    next.minEdgeCostMultiple = clampNumber(
      patch.minEdgeCostMultiple,
      0,
      100,
      current.minEdgeCostMultiple
    );
  }
  if (patch.spreadGuard && typeof patch.spreadGuard === "object") {
    const guard = { ...next.spreadGuard };
    if (patch.spreadGuard.enabled !== undefined) guard.enabled = Boolean(patch.spreadGuard.enabled);
    if (patch.spreadGuard.maxMultiple !== undefined) {
      guard.maxMultiple = clampNumber(patch.spreadGuard.maxMultiple, 1.5, 20, guard.maxMultiple);
    }
    next.spreadGuard = guard;
  }
  if (patch.exploration && typeof patch.exploration === "object") {
    const e = { ...next.exploration };
    if (patch.exploration.enabled !== undefined) e.enabled = Boolean(patch.exploration.enabled);
    if (patch.exploration.perDay !== undefined) {
      e.perDay = Math.round(clampNumber(patch.exploration.perDay, 0, 12, e.perDay));
    }
    if (patch.exploration.perSymbolPerDay !== undefined) {
      e.perSymbolPerDay = Math.round(clampNumber(patch.exploration.perSymbolPerDay, 0, 4, e.perSymbolPerDay));
    }
    if (patch.exploration.sizeMultiplier !== undefined) {
      e.sizeMultiplier = clampNumber(patch.exploration.sizeMultiplier, 0.05, 0.5, e.sizeMultiplier);
    }
    if (patch.exploration.mode !== undefined) {
      e.mode = patch.exploration.mode === "shadow" ? "shadow" : "risk";
    }
    if (patch.exploration.brake && typeof patch.exploration.brake === "object") {
      const b = { ...(e.brake || {}) };
      if (patch.exploration.brake.enabled !== undefined) {
        b.enabled = Boolean(patch.exploration.brake.enabled);
      }
      if (patch.exploration.brake.afterTrades !== undefined) {
        b.afterTrades = Math.round(
          clampNumber(patch.exploration.brake.afterTrades, 1, 12, b.afterTrades ?? 3)
        );
      }
      if (patch.exploration.brake.floorR !== undefined) {
        b.floorR = clampNumber(patch.exploration.brake.floorR, -10, 0, b.floorR ?? -1.2);
      }
      if (patch.exploration.brake.lossStreak !== undefined) {
        b.lossStreak = Math.round(
          clampNumber(patch.exploration.brake.lossStreak, 1, 12, b.lossStreak ?? 3)
        );
      }
      if (patch.exploration.brake.pauseDays !== undefined) {
        b.pauseDays = Math.round(
          clampNumber(patch.exploration.brake.pauseDays, 1, 90, b.pauseDays ?? 14)
        );
      }
      if (patch.exploration.brake.laneAfterTrades !== undefined) {
        b.laneAfterTrades = Math.round(
          clampNumber(patch.exploration.brake.laneAfterTrades, 2, 50, b.laneAfterTrades ?? 10)
        );
      }
      if (patch.exploration.brake.laneFloorR !== undefined) {
        b.laneFloorR = clampNumber(
          patch.exploration.brake.laneFloorR,
          -30,
          0,
          b.laneFloorR ?? -4
        );
      }
      if (patch.exploration.brake.stopAfterTrades !== undefined) {
        b.stopAfterTrades = Math.round(
          clampNumber(patch.exploration.brake.stopAfterTrades, 10, 500, b.stopAfterTrades ?? 30)
        );
      }
      if (patch.exploration.brake.stopFloorR !== undefined) {
        b.stopFloorR = clampNumber(
          patch.exploration.brake.stopFloorR,
          -1,
          1,
          b.stopFloorR ?? 0.08
        );
      }
      if (patch.exploration.brake.resumeAfter !== undefined) {
        b.resumeAfter = Math.round(
          clampNumber(patch.exploration.brake.resumeAfter, 0, 20, b.resumeAfter ?? 0)
        );
      }
      if (patch.exploration.brake.resumeFloorR !== undefined) {
        b.resumeFloorR = clampNumber(
          patch.exploration.brake.resumeFloorR,
          -1,
          1,
          b.resumeFloorR ?? 0
        );
      }
      e.brake = b;
    }
    if (patch.exploration.priority !== undefined) {
      e.priority = patch.exploration.priority === "uncertainty" ? "uncertainty" : "order";
    }
    next.exploration = e;
  }
  if (patch.liveEvidence && typeof patch.liveEvidence === "object") {
    const l = { ...next.liveEvidence };
    if (patch.liveEvidence.enabled !== undefined) l.enabled = Boolean(patch.liveEvidence.enabled);
    if (patch.liveEvidence.minTrades !== undefined) {
      l.minTrades = Math.round(clampNumber(patch.liveEvidence.minTrades, 10, 200, l.minTrades));
    }
    if (patch.liveEvidence.minExpectancy !== undefined) {
      l.minExpectancy = clampNumber(patch.liveEvidence.minExpectancy, 0, 1, l.minExpectancy);
    }
    if (patch.liveEvidence.minTStat !== undefined) {
      l.minTStat = clampNumber(patch.liveEvidence.minTStat, 0, 5, l.minTStat);
    }
    if (patch.liveEvidence.sizeMultiplier !== undefined) {
      l.sizeMultiplier = clampNumber(patch.liveEvidence.sizeMultiplier, 0.05, 1, l.sizeMultiplier);
    }
    next.liveEvidence = l;
  }
  if (patch.symbolOverrides && typeof patch.symbolOverrides === "object") {
    for (const [k, v] of Object.entries(patch.symbolOverrides)) {
      if (typeof v === "string" && v.trim()) next.symbolOverrides[k] = v.trim().slice(0, 40);
    }
  }
  if (typeof patch.symbolSuffix === "string") next.symbolSuffix = patch.symbolSuffix.trim().slice(0, 10);
  if (typeof patch.bridgeUrl === "string") next.bridgeUrl = patch.bridgeUrl.trim().slice(0, 500);
  if (typeof patch.bridgeSecret === "string" && patch.bridgeSecret.trim()) {
    next.bridgeSecret = patch.bridgeSecret.trim().slice(0, 200);
  }
  if (patch.clearBridgeSecret) next.bridgeSecret = "";
  if (patch.direct && typeof patch.direct === "object") {
    const direct = { ...next.direct };
    if (typeof patch.direct.provider === "string") {
      direct.provider = patch.direct.provider.trim().slice(0, 40) || EXEC_DEFAULTS.direct.provider;
    }
    if (patch.direct.environment !== undefined) {
      direct.environment = patch.direct.environment === "live" ? "live" : "practice";
    }
    if (typeof patch.direct.accountId === "string") {
      direct.accountId = patch.direct.accountId.trim().slice(0, 40);
    }
    if (typeof patch.direct.baseUrl === "string") {
      direct.baseUrl = patch.direct.baseUrl.trim().slice(0, 300);
    }
    if (typeof patch.direct.token === "string" && patch.direct.token.trim()) {
      direct.token = patch.direct.token.trim().slice(0, 400);
    }
    // TickerAll auto-reconnect credentials. The password is stored like the
    // token and is never returned by an API response.
    if (typeof patch.direct.brokerServer === "string") {
      direct.brokerServer =
        patch.direct.brokerServer.trim().slice(0, 400) || EXEC_DEFAULTS.direct.brokerServer;
    }
    if (typeof patch.direct.brokerAccount === "string") {
      direct.brokerAccount = patch.direct.brokerAccount.trim().slice(0, 400);
    }
    if (typeof patch.direct.brokerPassword === "string" && patch.direct.brokerPassword.trim()) {
      direct.brokerPassword = patch.direct.brokerPassword.trim().slice(0, 400);
    }
    if (patch.direct.clearBrokerPassword) direct.brokerPassword = "";
    // cTrader credentials: the OAuth application and its refresh token.
    for (const field of ["clientId", "clientSecret", "refreshToken"]) {
      if (typeof patch.direct[field] === "string" && patch.direct[field].trim()) {
        direct[field] = patch.direct[field].trim().slice(0, 400);
      }
    }
    if (patch.direct.clearToken) direct.token = "";
    next.direct = direct;
  }
  if (patch.costs && typeof patch.costs === "object") {
    const costs = { ...next.costs, spreads: { ...(next.costs.spreads || {}) } };
    if (patch.costs.commissionPerLot !== undefined) {
      costs.commissionPerLot = clampNumber(patch.costs.commissionPerLot, 0, 1000, costs.commissionPerLot);
    }
    if (patch.costs.swapPerLotPerNight !== undefined) {
      costs.swapPerLotPerNight = clampNumber(patch.costs.swapPerLotPerNight, -1000, 1000, costs.swapPerLotPerNight);
    }
    if (patch.costs.spreads && typeof patch.costs.spreads === "object") {
      for (const [symbol, value] of Object.entries(patch.costs.spreads)) {
        const n = Number(value);
        if (Number.isFinite(n) && n >= 0) costs.spreads[String(symbol).toUpperCase()] = n;
      }
    }
    if (patch.costs.slippageSpreadMultiple !== undefined) {
      costs.slippageSpreadMultiple = clampNumber(
        patch.costs.slippageSpreadMultiple,
        0,
        5,
        costs.slippageSpreadMultiple
      );
    }
    if (patch.costs.slippage && typeof patch.costs.slippage === "object") {
      costs.slippage = { ...(costs.slippage || {}) };
      for (const [symbol, value] of Object.entries(patch.costs.slippage)) {
        const n = Number(value);
        if (Number.isFinite(n) && n >= 0) costs.slippage[String(symbol).toUpperCase()] = n;
      }
    }
    next.costs = costs;
  }
  if (patch.tv && typeof patch.tv === "object") {
    const tv = { ...next.tv };
    if (patch.tv.enabled !== undefined) tv.enabled = Boolean(patch.tv.enabled);
    if (patch.tv.requireGate !== undefined) tv.requireGate = Boolean(patch.tv.requireGate);
    if (typeof patch.tv.secret === "string" && patch.tv.secret.trim()) {
      tv.secret = patch.tv.secret.trim().slice(0, 200);
    }
    if (patch.tv.clearSecret) tv.secret = "";
    next.tv = tv;
  }
  if (patch.ea && typeof patch.ea === "object") {
    const ea = { ...next.ea };
    if (typeof patch.ea.token === "string" && patch.ea.token.trim()) {
      ea.token = patch.ea.token.trim().slice(0, 200);
    }
    if (patch.ea.clearToken) ea.token = "";
    next.ea = ea;
  }

  delete next.demoWindow;
  stored.exec = next;
  write(stored);
  return getExecConfig();
}

/** Masked broker API token, the same way the bridge secret is masked. */
function getDirectHint() {
  const direct = getExecConfig().direct || {};
  // cTrader can run on the refresh token alone, so either credential proves
  // something is stored without revealing what.
  const token = direct.token || direct.refreshToken || "";
  if (!token) return "";
  return `••••${token.slice(-4)}`;
}

/** Masked TickerAll broker password, shown only as a saved/not-saved signal. */
function getBrokerHint() {
  const direct = getExecConfig().direct || {};
  const password = direct.brokerPassword || "";
  if (!password) return "";
  return `••••${password.slice(-4)}`;
}

function getEaHint() {
  const token = ((getExecConfig().ea || {}).token || "") + "";
  if (!token) return "";
  return `••••${token.slice(-4)}`;
}

function getExecHint() {
  const config = getExecConfig();
  const secret = config.bridgeSecret || "";
  if (!secret) return "";
  return `••••${secret.slice(-4)}`;
}

/** The TradingView webhook token, masked the same way. */
function getTvHint() {
  const secret = (getExecConfig().tv || {}).secret || "";
  if (!secret) return "";
  return `••••${secret.slice(-4)}`;
}

const DEMO_RULE_SETTINGS_DEFAULTS = Object.freeze({
  everydayDriftFilterEnabled: false,
});

function getDemoRuleSettings() {
  const stored = read();
  const d = stored.demoRules;
  const src = d && typeof d === "object" ? d : {};
  return {
    ...DEMO_RULE_SETTINGS_DEFAULTS,
    everydayDriftFilterEnabled: src.everydayDriftFilterEnabled === true,
  };
}

function setDemoRuleSettings(patch = {}) {
  const stored = read();
  const current = getDemoRuleSettings();
  const next = {
    ...current,
    ...(Object.prototype.hasOwnProperty.call(patch || {}, "everydayDriftFilterEnabled")
      ? { everydayDriftFilterEnabled: patch.everydayDriftFilterEnabled === true }
      : {}),
  };
  stored.demoRules = next;
  write(stored);
  return getDemoRuleSettings();
}

module.exports = {
  getDemoRuleSettings,
  setDemoRuleSettings,
  DEMO_RULE_SETTINGS_DEFAULTS,
  getBrainGate,
  getExecConfig,
  setExecConfig,
  getExecHint,
  getEaHint,
  getTvHint,
  getDirectHint,
  getBrokerHint,
  setBrainGate,
  getWebSearchKey,
  setWebSearchKey,
  clearWebSearchKey,
  getAuth,
  setAuth,
  clearAuth,
  getKey,
  setKey,
  clearKey,
  getSymbols,
  setSymbols,
  getProviders,
  setProviders,
  getCandleProvider,
  setCandleProvider,
  getDiscord,
  setDiscord,
  getDiscordChannels,
  setDiscordChannels,
  getTradingConfig,
  setTradingConfig,
  getEnabledMarkets,
  setEnabledMarkets,
  getUnprovenMarkets,
  setUnprovenMarkets,
  getCorrelationGroups,
  setCorrelationGroups,
  getCorrelationEnabled,
  setCorrelationEnabled,
  getAlertOnlyWhenOpen,
  setAlertOnlyWhenOpen,
  getStatusPingUrl,
  getStatusPingHint,
  setStatusPingUrl,
  DEFAULT_CORRELATION_GROUPS,
  getIvbAlerts,
  setIvbAlerts,
  getAiConfig,
  setAiConfig,
  clearAiConfig,
  getQuietHours,
  setQuietHours,
  getDiscordCommand,
  setDiscordCommand,
  getDiscordCommandStatus,
  getDiscordNews,
  setDiscordNews,
  getAutoZones,
  setAutoZones,
  getSignalAlerts,
  setSignalAlerts,
  getSessionAlerts,
  setSessionAlerts,
  getApproachAlerts,
  setApproachAlerts,
  mask,
};
