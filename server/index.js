const express = require("express");
const cors = require("cors");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

// Before every module that resolves a state file: with a mounted folder the
// paths have to point into it from their first use, not once the server starts.
const stateDirMod = require("./stateDir");
stateDirMod.prepare();
// Before any module touches a state file: from here on every read and write of
// one is counted, so /api/state-io can say what this run really pushed through
// the folder. It only counts; the fs calls are the same ones as before.
const stateIO = require("./stateIO");
const cycleCache = require("./cycleCache");

const market = require("./market");
const marketscope = require("./marketscope");
const { demoWindow, liveRuleFor, liveRulesSummary, APPROVED_LOTS } = require("./liverule");
const dailyRuleMod = require("./dailyrule");
const newsPlaybook = require("./newsplaybook");
const zonesStore = require("./zones");
const drawingsMod = require("./drawings");
const news = require("./news");
const macroMod = require("./macro");
const settings = require("./settings");
const capitalMod = require("./capital");
const discord = require("./discord");
const discordCommandMod = require("./discordcommand");
const discordGateway = require("./discordgateway");
const candlesMod = require("./candles");
const autozones = require("./autozones");
const signalsMod = require("./signals");
const timeframes = require("./timeframes");
const sessionsMod = require("./sessions");
const marketCalendar = require("./marketCalendar");
const marketClosedRetry = require("./marketClosedRetry");
const orderAttemptsMod = require("./orderAttempts");
const newsevents = require("./newsevents");
const tracker = require("./signaltracker");
const recapMod = require("./recap");
const riskMod = require("./risk");
const guardMod = require("./guard");
const runtime = require("./runtimeState");
const labMod = require("./lab");
const orderflow = require("./orderflow");
const swiftedge = require("./swiftedge");
const swiftedgeData = swiftedge.createOrderflow();
const aiMod = require("./ai");
const aiRaceMod = require("../scripts/ai-race-gold");
const ivbMod = require("./ivb");
const learning = require("./learning");
const marketclock = require("./marketclock");
const feedwatch = require("./feedwatch");
const healthMod = require("./health");
const brainMod = require("./brain");
const gateMod = require("./gate");
const explorationMod = require("./exploration");
const ledgerMod = require("./ledger");
const rulesample = require("./rulesample");
const buildInfo = require("./buildinfo");
const auditMod = require("./audit");
const journal = require("./journal");
const refusalsMod = require("./refusals");
const spreadstats = require("./spreadstats");
const shadowledger = require("./shadowledger");
const replayMod = require("./replay");
const neverworkedMod = require("./neverworked");
const policyMod = require("./policy");
const botNotes = require("./botjournal");
const locksMod = require("./locks");
const tradelog = require("./tradelog");
const executor = require("./executor");
const tradeSections = require("./tradeSections");
const shadowMod = require("./shadow");
const shadowV1Mod = require("./shadowv1");
const shadowR45Mod = require("./shadowr45");
const demoTradersMod = require("./demotraders");
const demoRulesMod = require("./demorules");
const manualTradesMod = require("./manualtrades");
const tvMod = require("./tradingview");
const costsMod = require("./costs");
const liveprice = require("./liveprice");
const brokerprofiles = require("./brokerprofiles");
const pipsMod = require("./pips");
const ctraderBroker = require("./brokers/ctrader");
const atlaasBroker = require("./brokers/atlaas");
const tickerallBroker = require("./brokers/tickerall");
const eabridge = require("./eabridge");
const { writeJson } = require("./atomicWrite");
const stateStore = require("./stateStore");
const auth = require("./auth");
const digestMod = require("./digest");
const dailyRecapMod = require("./dailyrecap");
const gateDigestMod = require("./gatedigest");
const websearchMod = require("./websearch");
const paperReviewMod = require("./paperreview");
const heartbeatMod = require("./heartbeat");
const ivbSent = new Set();

const app = express();
const PORT = process.env.PORT || 3000;
const WORKSPACE = path.resolve(__dirname, "..");

// 10s is the floor. Twelve Data is self-throttled to 120s inside market.js so
// a fast loop cannot burn a free-plan key; Yahoo is fine at this rate.
const WATCH_INTERVAL_MS = Math.max(10000, Number(process.env.WATCH_INTERVAL_MS || 10000));
const AUTO_ZONE_TTL_MS = 5 * 60 * 1000;
const SIGNAL_COOLDOWN_MS = 30 * 60 * 1000;
const APPROACH_COOLDOWN_MS = 30 * 60 * 1000;

app.use(cors());
// The Discord slash-command route needs the exact bytes Discord signed, so the
// raw body is kept alongside the parsed one.
app.use(
  express.json({
    // Screenshot imports send up to 6 compressed images as base64 JSON.
    limit: "8mb",
    verify: (req, _res, buf) => {
      req.rawBody = buf;
    },
  })
);

/* ------------------------------------------------------------------ *
 * Access
 *
 * The dashboard reads without a password; changing anything needs one. Every
 * settings, key, execution and delivery route is listed in AUTH_ONLY below and
 * answers 401 until the session cookie has been earned on the Settings tab, so
 * the public page never shows a webhook, an API key or an account number.
 * ------------------------------------------------------------------ */

// Before the first request: a locked-out owner on a host with no shell sets
// ZW_DASH_PASSWORD and restarts instead of editing settings.json by hand.
const envPasswordAdopted = auth.adoptEnvPassword(settings.getAuth, settings.setAuth);
if (envPasswordAdopted) console.log("[auth] the server variable is now the dashboard password");

app.get("/api/auth/status", (req, res) => {
  const record = settings.getAuth();
  const expires = auth.sessionExpiry(req, record);
  const envValue = auth.envPassword();
  res.json({
    ok: true,
    configured: Boolean(record),
    signedIn: auth.isSignedIn(req, record),
    expiresAt: expires ? new Date(expires).toISOString() : null,
    envManaged: Boolean(envValue),
    // Whether the variable really is the password on file. `envManaged` only
    // says a value was supplied; this says the lock compares against it, which
    // is what tells a locked-out owner whether they are typing the wrong string
    // or the server never took the value.
    envAdopted: Boolean(envValue) && auth.verifyPassword(envValue, record),
    // Whether the variable can still replace the password on the next start.
    // A value the owner has already replaced from the dashboard cannot.
    envOverrides: Boolean(envValue) && !(record && auth.envSpent(record, envValue)),
  });
});

app.post("/api/auth/setup", (req, res) => {
  if (settings.getAuth()) {
    res.status(400).json({ ok: false, error: "a password is already set" });
    return;
  }
  const password = String((req.body && req.body.password) || "");
  if (password.length < auth.MIN_PASSWORD) {
    res.status(400).json({ ok: false, error: `use at least ${auth.MIN_PASSWORD} characters` });
    return;
  }
  const record = settings.setAuth(auth.createAuth(password));
  res.setHeader("set-cookie", auth.sessionCookie(req, record));
  res.json({ ok: true });
});

app.post("/api/auth/login", (req, res) => {
  if (!auth.allowAttempt(req)) {
    res.status(429).json({ ok: false, error: "too many attempts; wait a few minutes" });
    return;
  }
  const stored = settings.getAuth();
  const password = String((req.body && req.body.password) || "");
  // The variable counts as a password too, so a failed adoption write or a
  // missing restart cannot leave the owner with a form that keeps saying no.
  if (!auth.verifyPassword(password, stored) && !auth.envAccepted(password, stored)) {
    auth.noteFailure(req);
    res.status(401).json({ ok: false, error: "that password is not right" });
    return;
  }
  auth.noteSuccess(req);
  // No record at all means every write to settings.json failed; sign this
  // process in anyway rather than refuse the one password the server knows.
  const record = stored || auth.createAuth(password);
  res.setHeader("set-cookie", auth.sessionCookie(req, record));
  res.json({ ok: true });
});

app.post("/api/auth/logout", (req, res) => {
  res.setHeader("set-cookie", auth.clearCookie(req));
  res.json({ ok: true });
});

/*
 * Change the dashboard password from the Settings tab.
 *
 * The current password is required, so a borrowed phone that is already signed
 * in cannot lock the owner out. A new password rotates the session signing key,
 * which signs other devices out; this one gets a fresh cookie.
 */
app.post("/api/auth/password", (req, res) => {
  const record = settings.getAuth();
  if (!record) {
    res.status(400).json({ ok: false, error: "no password is set yet" });
    return;
  }
  // This route is registered before the locked-route middleware, so check the
  // session here instead of relying on the prefix list.
  if (!auth.isSignedIn(req, record)) {
    res.status(401).json({
      ok: false,
      error: "unlock the Settings tab with the dashboard password",
      locked: true,
    });
    return;
  }
  if (!auth.allowAttempt(req)) {
    res.status(429).json({ ok: false, error: "too many attempts; wait a few minutes" });
    return;
  }
  const current = String((req.body && req.body.current) || "");
  const next = String((req.body && req.body.next) || "");
  // Someone signed in on a long-lived cookie who has forgotten the old password
  // can still replace it with the variable they control on the server.
  if (!auth.verifyPassword(current, record) && !auth.envAccepted(current, record)) {
    auth.noteFailure(req);
    res.status(401).json({ ok: false, error: "the current password is not right" });
    return;
  }
  if (next.length < auth.MIN_PASSWORD) {
    res.status(400).json({ ok: false, error: `use at least ${auth.MIN_PASSWORD} characters` });
    return;
  }
  if (next === current) {
    res.status(400).json({ ok: false, error: "the new password is the same as the old one" });
    return;
  }
  const fresh = auth.createAuth(next);
  // Remember which variable value this password replaces. Without it, a host
  // that keeps injecting ZW_DASH_PASSWORD after it was "deleted" would undo
  // this change at the next restart, every restart, with no way to tell why.
  const envValue = auth.envPassword();
  if (envValue) fresh.envSpent = auth.envFingerprint(fresh, envValue);
  settings.setAuth(fresh);
  auth.noteSuccess(req);
  res.setHeader("set-cookie", auth.sessionCookie(req, fresh));
  res.json({ ok: true });
});

app.get("/login", (req, res) => {
  if (auth.isSignedIn(req, settings.getAuth())) {
    res.redirect("/");
    return;
  }
  const record = settings.getAuth();
  const envValue = auth.envPassword();
  res.type("html").send(
    auth.page({
      mode: record ? "login" : "setup",
      envManaged: Boolean(envValue) && !(record && auth.envSpent(record, envValue)),
    })
  );
});

app.get("/setup", (req, res) => {
  if (settings.getAuth()) {
    res.redirect("/login");
    return;
  }
  const envValue = auth.envPassword();
  res.type("html").send(
    auth.page({ mode: "setup", envManaged: Boolean(envValue) && !auth.envSpent(settings.getAuth(), envValue) })
  );
});

/*
 * The locked half of the app: exactly the Settings tab (keys, Discord, trading,
 * execution, alerts, uptime, recap, web search) and nothing the public dashboard
 * polls. Prefixes cover whole namespaces so a new /api/exec/* route is private
 * by default instead of by remembering.
 */
const AUTH_ONLY_PREFIXES = [
  "/api/settings",
  "/api/guard",
  "/api/exec",
  "/api/websearch",
  "/api/recap",
  "/api/status-ping",
  "/api/delivery",
  "/api/discord/command",
];
const AUTH_ONLY_PATHS = new Set([
  "/api/auth/password",
  "/api/ai/status",
  "/api/ai/config",
  "/api/ai/race-gold",
  "/api/ai/test",
  "/api/ai/clear",
  "/api/discord/test",
  "/api/lab/run",
  "/api/brain/run",
  "/api/demo-rules/settings",
]);
// Public pages read alerts and zones, but changing them needs the password.
// The AI buttons spend the owner's paid key, so they are locked too.
const AUTH_ONLY_METHODS = {
  "/api/alerts": ["DELETE"],
  "/api/save-log": ["POST"],
  // Screenshot import spends the AI key and writes manual rows: owner only.
  "/api/manual-trades/parse": ["POST"],
  "/api/manual-trades": ["POST"],
  "/api/drawings": ["POST"],
  "/api/ai/ask": ["POST"],
  "/api/ai/agent": ["POST"],
};

function needsPassword(req) {
  if (AUTH_ONLY_PATHS.has(req.path)) return true;
  const methods = AUTH_ONLY_METHODS[req.path];
  if (methods && methods.includes(req.method)) return true;
  if (
    (req.path === "/api/zones" || req.path.startsWith("/api/zones/")) &&
    req.method !== "GET" &&
    req.method !== "HEAD"
  ) {
    return true;
  }
  if (req.path.startsWith("/api/drawings/") && req.method !== "GET" && req.method !== "HEAD") {
    return true;
  }
  return AUTH_ONLY_PREFIXES.some((p) => req.path === p || req.path.startsWith(p + "/"));
}

app.use((req, res, next) => {
  if (!needsPassword(req)) return next();
  const record = settings.getAuth();
  if (!record) {
    res.status(401).json({ ok: false, error: "set a dashboard password at /setup first" });
    return;
  }
  if (auth.isSignedIn(req, record)) return next();
  res.status(401).json({
    ok: false,
    error: "unlock the Settings tab with the dashboard password",
    locked: true,
  });
});

// Android Trusted Web Activity link: /.well-known/assetlinks.json lets the
// Play Store app open the live site without a browser bar.
// It is served only when a real SHA-256 signing fingerprint is known, from
// ANDROID_SHA256_CERT_FINGERPRINT (upload key), ANDROID_SHA256_CERT_FINGERPRINT_PLAY
// (Play App Signing key, added after the first upload) or a committed
// public/.well-known/assetlinks.json with the same shape.
const ANDROID_PACKAGE = "com.zonewatch.app";
const SHA256_FINGERPRINT = /^([0-9A-Fa-f]{2}:){31}[0-9A-Fa-f]{2}$/;
app.get("/.well-known/assetlinks.json", (_req, res) => {
  const fps = [
    process.env.ANDROID_SHA256_CERT_FINGERPRINT,
    process.env.ANDROID_SHA256_CERT_FINGERPRINT_PLAY,
  ]
    .map((v) => (typeof v === "string" ? v.trim() : ""))
    .filter((v) => SHA256_FINGERPRINT.test(v))
    .map((v) => v.toUpperCase());
  if (!fps.length) {
    try {
      const saved = JSON.parse(
        fs.readFileSync(path.join(__dirname, "..", "public", ".well-known", "assetlinks.json"), "utf8")
      );
      for (const item of Array.isArray(saved) ? saved : []) {
        const t = item && item.target;
        if (!t || t.package_name !== ANDROID_PACKAGE) continue;
        for (const fp of Array.isArray(t.sha256_cert_fingerprints) ? t.sha256_cert_fingerprints : []) {
          if (typeof fp === "string" && SHA256_FINGERPRINT.test(fp.trim())) fps.push(fp.trim().toUpperCase());
        }
      }
    } catch (e) {}
  }
  if (!fps.length) return res.status(404).json({ ok: false, error: "asset links not configured yet" });
  res.set("Cache-Control", "no-cache").json([
    {
      relation: ["delegate_permission/common.handle_all_urls"],
      target: {
        namespace: "android_app",
        package_name: ANDROID_PACKAGE,
        sha256_cert_fingerprints: Array.from(new Set(fps)),
      },
    },
  ]);
});

// Public HTML is never cached. The app shell carries a build id that the
// browser compares with /api/health so a phone can tell when a new build is live.
const PUBLIC_DIR = path.join(__dirname, "..", "public");
const INDEX_HTML = path.join(PUBLIC_DIR, "index.html");
const BUILD_ID = (() => {
  try {
    return crypto.createHash("sha1").update(fs.readFileSync(INDEX_HTML)).digest("hex").slice(0, 10);
  } catch {
    return "dev";
  }
})();
function sendNoCacheHtml(res) {
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0");
  res.setHeader("Pragma", "no-cache");
  res.setHeader("Expires", "0");
}
app.get(["/", "/index.html"], (_req, res) => {
  try {
    sendNoCacheHtml(res);
    const html = fs.readFileSync(INDEX_HTML, "utf8").replace(/__ZW_BUILD__/g, BUILD_ID);
    res.type("html").send(html);
  } catch (err) {
    res.status(500).send("Could not read the app page.");
  }
});
// Public pages: the privacy policy lives at /privacy; the app shell stays at /.
app.get(["/privacy", "/privacy/"], (_req, res) => {
  sendNoCacheHtml(res);
  res.sendFile(path.join(PUBLIC_DIR, "privacy.html"));
});
// Public read-only page for the Round 45 4h gold shadow run. No secrets, no controls.
app.get(["/shadow-r45", "/shadow-r45/"], (_req, res) => {
  sendNoCacheHtml(res);
  res.sendFile(path.join(PUBLIC_DIR, "shadow-r45.html"));
});
app.get("/sw.js", (_req, res, next) => {
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0");
  next();
});
app.use(
  express.static(PUBLIC_DIR, {
    setHeaders(res, filePath) {
      if (/\.html?$/i.test(filePath) || filePath.endsWith("sw.js")) sendNoCacheHtml(res);
    },
  })
);

/**
 * Journal a decision and let that market's bot say it in the Journal tab.
 *
 * The entry is the record; the post is the bot explaining itself in the same
 * moment. A delivery upgrade (held → sent) goes through journal.record directly,
 * because the decision was already explained and a second copy would be noise.
 */
function recordDecision(signal, extras = {}) {
  const written = journal.record(signal, extras);
  if (written) botNotes.decision(signal, extras);
  return written;
}

function fullInfo() {
  return {
    ...market.providerInfo(),
    candleFeed: candlesMod.candleProviderInfo(),
    discord: { ...discord.status(), bot: discordGateway.status() },
    autoZones: settings.getAutoZones(),
    signalAlerts: settings.getSignalAlerts(),
    ivbAlerts: settings.getIvbAlerts(),
    trading: settings.getTradingConfig(),
    markets: settings.getEnabledMarkets(),
    unprovenMarkets: settings.getUnprovenMarkets(),
    correlationGroups: settings.getCorrelationGroups(),
    correlationEnabled: settings.getCorrelationEnabled(),
    alertOnlyWhenOpen: settings.getAlertOnlyWhenOpen(),
    brainGate: settings.getBrainGate(),
    demoRules: settings.getDemoRuleSettings(),
    // The two lanes a refused signal can still trade through, and how small
    // they are. Shown in Settings so they are never invisible behaviour.
    exploration: settings.getExecConfig().exploration,
    liveEvidence: settings.getExecConfig().liveEvidence,
    statusPingHint: settings.getStatusPingHint(),
    statusPingConfigured: Boolean(settings.getStatusPingUrl()),
    statusPing: statusPingInfo(),
    externalChecks: externalCheckInfo(),
    quietHours: settings.getQuietHours(),
    entryTimeframe: timeframes.entry(),
    lab: { ...labMod.summary(), results: undefined },
    ai: { ...aiMod.status() },
    // Is a live bid/ask feed saved, which account, and did it answer last time.
    // Never the token: only the masked tail the app already shows.
    brokerFeed: liveprice.status(),
    // Which broker's published average prices a simulated trade, and the line
    // that says where the numbers came from.
    costModel: brokerprofiles.info(settings.getExecConfig().costModel),
    sessionAlerts: settings.getSessionAlerts(),
    approachAlerts: settings.getApproachAlerts(),
  };
}

/* ------------------------------------------------------------------ *
 * Watcher state
 * ------------------------------------------------------------------ */

const lastStates = new Map();
const announcedNews = new Map();
const autoZoneCache = new Map();
const lastSignalKey = new Map();
const lastSignalSentAt = new Map();
// One entry per market and completed daily signal bar, so a daily rule never
// re-enters the same bar after a stop-out or a restart. Persisted in state.json.
const dailyRuleSeen = new Map();
// Daily bars whose order was refused MARKET_CLOSED: one retry at the next open.
const dailyClosedRetries = new Map();
// Automatic zone alerts by stable setup identity (market + side + forming
// candle), not by the moving zone price. Persisted in state.json.
const autoSetupAlerted = new Map();
const sessionStates = new Map();
const announcedSessions = new Map();
const marketOpenState = { value: undefined };
// Holiday notices (heads-up, closed, reopen), news follow-ups sent, and live
// news suggestions whose wrong level is watched for the "idea is off" message.
const holidayNotices = new Map();
const newsFollowups = new Map();
const activeIdeas = new Map();
const lastApproachAt = new Map();
const hotZones = new Set();
const brokenZones = new Set();
const lastAlertAt = new Map();
// Feed watchdog state: when each price last moved, and who has been warned.
const lastPriceBySymbol = new Map();
const lastMoveAt = new Map();
const feedWarned = new Map();
let guardSentDay = null;
// Set when you forgive today's closed signals from the dashboard.
let guardResetAt = null;
let stateRestored = false;

// Markets that move together, editable in Settings. Alerting on both is one
// trade, not two.
function correlationGroups() {
  try {
    return settings.getCorrelationGroups();
  } catch {
    return [];
  }
}
const CORRELATION_WINDOW_MS = 45 * 60 * 1000;

function correlatedRecently(symbol) {
  if (!settings.getCorrelationEnabled()) return false;
  const group = correlationGroups().find((g) => g.includes(symbol));
  if (!group) return false;
  return group.some(
    (s) => s !== symbol && Date.now() - (lastAlertAt.get(s) || 0) < CORRELATION_WINDOW_MS
  );
}

/**
 * The other markets in this symbol's moving group, for the alert message.
 * Only one alert is sent per group, so without this the message never says
 * which other charts would have shown the same move.
 */
function linkedMarketsFor(symbol) {
  if (!settings.getCorrelationEnabled()) return [];
  const group = correlationGroups().find((g) => g.includes(symbol));
  if (!group) return [];
  const enabled = settings.getEnabledMarkets() || {};
  return group
    .filter((s) => s !== symbol && enabled[s] !== false)
    .map((s) => {
      const at = lastAlertAt.get(s);
      const minutesAgo = at ? Math.round((Date.now() - at) / 60000) : null;
      return { symbol: s, minutesAgo: minutesAgo != null && minutesAgo >= 0 && minutesAgo <= 240 ? minutesAgo : null };
    });
}

function restoreState() {
  if (stateRestored) return;
  stateRestored = true;
  const s = runtime.load();
  for (const [k, v] of Object.entries(s.lastApproachAt || {})) lastApproachAt.set(k, v);
  for (const [k, v] of Object.entries(s.lastSignalKey || {})) lastSignalKey.set(k, v);
  for (const [k, v] of Object.entries(s.lastSignalSentAt || {})) lastSignalSentAt.set(k, v);
  for (const [k, v] of Object.entries(s.dailyRuleSeen || {})) dailyRuleSeen.set(k, Number(v) || 0);
  for (const [k, v] of Object.entries(s.dailyClosedRetries || {})) {
    if (v && typeof v === "object" && v.signal && Number.isFinite(v.openAtMs)) {
      dailyClosedRetries.set(k, v);
    }
  }
  for (const [k, v] of Object.entries(s.lastAlertBySymbol || {})) lastAlertAt.set(k, v);
  for (const [k, v] of Object.entries(s.autoSetupAlerted || {})) autoSetupAlerted.set(k, Number(v) || 0);
  for (const z of s.hotZones || []) hotZones.add(z);
  for (const z of s.brokenZones || []) brokenZones.add(z);
  if (s.guardSentDay) guardSentDay = s.guardSentDay;
  if (s.guardResetAt) guardResetAt = s.guardResetAt;

  // These used to live only in memory, so every restart re-sent the same IVB,
  // news and market-open messages. A restart must be invisible to Discord.
  for (const k of s.ivbSent || []) ivbSent.add(k);
  for (const [k, v] of Object.entries(s.announcedNews || {})) announcedNews.set(k, v);
  for (const [k, v] of Object.entries(s.announcedSessions || {})) announcedSessions.set(k, v);
  for (const [k, v] of Object.entries(s.holidayNotices || {})) holidayNotices.set(k, v);
  for (const [k, v] of Object.entries(s.newsFollowups || {})) newsFollowups.set(k, v);
  for (const idea of s.activeIdeas || []) {
    if (idea && idea.id) activeIdeas.set(idea.id, idea);
  }
  if (s.marketOpenState !== undefined) marketOpenState.value = s.marketOpenState;
}

function persistState() {
  runtime.save({
    lastApproachAt: Object.fromEntries(lastApproachAt),
    lastSignalKey: Object.fromEntries(lastSignalKey),
    lastSignalSentAt: Object.fromEntries(lastSignalSentAt),
    dailyRuleSeen: Object.fromEntries([...dailyRuleSeen.entries()].slice(-200)),
    dailyClosedRetries: Object.fromEntries([...dailyClosedRetries.entries()].slice(-20)),
    lastAlertBySymbol: Object.fromEntries(lastAlertAt),
    autoSetupAlerted: Object.fromEntries([...autoSetupAlerted.entries()].slice(-400)),
    hotZones: [...hotZones].slice(-400),
    brokenZones: [...brokenZones].slice(-400),
    guardSentDay,
    guardResetAt,
    ivbSent: [...ivbSent].slice(-200),
    announcedNews: Object.fromEntries([...announcedNews.entries()].slice(-200)),
    announcedSessions: Object.fromEntries([...announcedSessions.entries()].slice(-200)),
    holidayNotices: Object.fromEntries([...holidayNotices.entries()].slice(-120)),
    newsFollowups: Object.fromEntries([...newsFollowups.entries()].slice(-120)),
    activeIdeas: [...activeIdeas.values()].slice(-40),
    marketOpenState: marketOpenState.value,
  });
}

/*
 * The beat is a liveness stamp, not a log line: the gap detector calls anything
 * over 15 minutes a gap, and /api/heartbeat calls it stale after three beats.
 * Rewriting it every ten-second cycle therefore bought nothing and cost a read
 * on every cycle plus a write and a rename per beat on the metered folder — so
 * it is stamped at most once a minute (six cycles), and the read is held in
 * server/heartbeat.js and refreshed by every beat it writes.
 *
 * The staleness limits below are derived from this interval rather than fixed
 * at ninety seconds, so a watcher that is beating exactly on schedule is never
 * reported stale, and a wedged one is still caught within three beats.
 */
const HEARTBEAT_WRITE_MS = 6 * WATCH_INTERVAL_MS;

/**
 * Dead-man's switch. The app pings an external service on a schedule; that
 * service alerts you when the pings STOP, which is the one failure the app
 * cannot report itself. The URL carries a token, so it is never logged.
 */
// Ping every 20 seconds, not 60. The ping is attempted from the watch cycle, so
// the real gap is the interval plus up to one cycle: at 60s that is up to 70s,
// which a one-minute check reads as "late" or "down" even though every ping
// arrives. At 20s the worst case is 30s, comfortably inside a minute.
const STATUS_PING_INTERVAL_MS = 20 * 1000;

let lastStatusPingAt = 0;
let lastStatusPingError = null;
let lastStatusPingOk = null;

async function pingStatus({ force = false } = {}) {
  const url = settings.getStatusPingUrl();
  if (!url) return { skipped: true, reason: "no uptime URL set" };
  if (!force && Date.now() - lastStatusPingAt < STATUS_PING_INTERVAL_MS) {
    return { skipped: true, reason: "pinged within the last 20 seconds" };
  }
  try {
    const res = await fetch(url, { method: "GET", signal: AbortSignal.timeout(8000) });
    lastStatusPingAt = Date.now();
    lastStatusPingOk = res.ok;
    lastStatusPingError = res.ok ? null : `HTTP ${res.status}`;
    return { ok: res.ok, status: res.status };
  } catch (err) {
    lastStatusPingAt = Date.now() - STATUS_PING_INTERVAL_MS + 10 * 1000; // try again in 10s
    lastStatusPingOk = false;
    lastStatusPingError = err.message;
    return { ok: false, error: err.message };
  }
}

/*
 * Outside checks on /healthz. A stopped machine stays stopped until something
 * requests its URL, so "no outside check since start" is the answer to "why was
 * there a 40-minute gap?" — nobody was knocking. In memory on purpose: every
 * wake-up restarts the process, and a stale count would be misleading.
 */
const processStartedAt = Date.now();
let externalCheckCount = 0;
let lastExternalCheckAt = null;

function noteExternalCheck() {
  externalCheckCount += 1;
  lastExternalCheckAt = Date.now();
}

function externalCheckInfo() {
  return {
    count: externalCheckCount,
    lastAt: lastExternalCheckAt ? new Date(lastExternalCheckAt).toISOString() : null,
    lastAgeSeconds: lastExternalCheckAt ? Math.round((Date.now() - lastExternalCheckAt) / 1000) : null,
    sinceStartSeconds: Math.round((Date.now() - processStartedAt) / 1000),
  };
}

/** What the dashboard shows next to the ping URL: proof pings are leaving. */
function statusPingInfo() {
  return {
    lastAt: lastStatusPingAt ? new Date(lastStatusPingAt).toISOString() : null,
    lastAgeSeconds: lastStatusPingAt ? Math.round((Date.now() - lastStatusPingAt) / 1000) : null,
    ok: lastStatusPingOk,
    error: lastStatusPingError,
    intervalSeconds: Math.round(STATUS_PING_INTERVAL_MS / 1000),
  };
}

let snapshot = null;
let snapshotAt = 0;
let inFlight = null;

async function autoZonesFor(inst, price) {
  const cached = autoZoneCache.get(inst.symbol);
  if (cached && Date.now() - cached.at < AUTO_ZONE_TTL_MS) {
    return cached;
  }

  // The watcher and the lab both read the same entry timeframe and the same
  // lookback. The full series is kept for confirmation/ATR; zones are detected
  // on the last zoneWindow bars, exactly as the lab does at every bar.
  const plan = timeframes.plan();
  const bars = await candlesMod.getCandles(inst.candleSymbol, plan.timeframe, plan.entryRange);
  const zoneBars = bars.slice(-plan.zoneWindow);
  const detected = autozones.detectZones(zoneBars, { maxPerSide: 3 });

  // Candles may come from a different instrument than the quote (gold futures
  // vs spot), so shift levels onto the quoted scale.
  const lastClose = bars[bars.length - 1].c;
  const basisOffset = Number.isFinite(price) && Number.isFinite(lastClose) ? price - lastClose : 0;

  const zones = autozones.toAppZones(inst.symbol, detected, {
    basisOffset,
    decimals: inst.decimals,
  });

  const result = { at: Date.now(), zones, candles: bars, basisOffset };
  autoZoneCache.set(inst.symbol, result);
  return result;
}

async function buildSnapshot() {
  // Heartbeat: notice if the watcher itself was down for a while
  const previousBeat = heartbeatMod.read();
  let watcherGapMinutes = null;
  // The window matters as much as the length: it is what lets you match the
  // gap against the host's own start/stop events instead of guessing.
  let watcherGapFrom = null;
  let watcherGapTo = null;
  if (previousBeat && Number.isFinite(previousBeat.at)) {
    const gapMs = Date.now() - previousBeat.at;
    if (gapMs > Math.max(15 * 60 * 1000, WATCH_INTERVAL_MS * 6)) {
      watcherGapMinutes = Math.round(gapMs / 60000);
      watcherGapFrom = new Date(previousBeat.at).toISOString();
      watcherGapTo = new Date().toISOString();
    }
  }
  heartbeatMod.write({ everyMs: HEARTBEAT_WRITE_MS });
  pingStatus().catch(() => {});

  const manualZones = zonesStore.loadZones().filter((z) => z.active !== false);

  restoreState();

  const demo = demoWindow();
  const demoActive = demo.active;
  const enabledMarkets = settings.getEnabledMarkets();
  const instruments = market.instrumentList().filter(
    (i) => marketscope.isAppMarket(i.symbol) && (!enabledMarkets || enabledMarkets[i.symbol] !== false)
  );
  // One plan for the whole cycle: the entry timeframe, its higher-timeframe
  // filter and the lab's timeframe can never disagree within a snapshot.
  const entryPlan = timeframes.plan();

  const symbols = [...new Set(manualZones.map((z) => z.symbol))];
  for (const inst of instruments) {
    if (!symbols.includes(inst.symbol)) symbols.push(inst.symbol);
  }

  const quotes = await market.getQuotes(symbols);
  const priceBySymbol = new Map(quotes.map((q) => [q.symbol, q.price]));
  // What the market is actually quoting, hour by hour, wherever the provider
  // sends a bid and an ask. The spread guard and the cost model both read this
  // instead of assuming a constant spread. A quote without both prices is not
  // recorded — a guess would be worse than the model.
  spreadstats.record(quotes);

  // Automatic zones
  const autoErrors = [];
  const autoBySymbol = {};
  const candleBySymbol = {};
  if (settings.getAutoZones()) {
    for (const inst of instruments) {
      try {
        const auto = await autoZonesFor(inst, priceBySymbol.get(inst.symbol));
        autoBySymbol[inst.symbol] = auto.zones;
        candleBySymbol[inst.symbol] = auto.candles;
      } catch (err) {
        autoErrors.push(`${inst.symbol}: ${err.message}`);
      }
    }
  }

  const allZones = [...manualZones, ...Object.values(autoBySymbol).flat()];

  // Evaluate every zone against price
  const fired = [];
  const evaluated = allZones.map((zone) => {
    const price = priceBySymbol.get(zone.symbol);
    const evaluation = zonesStore.evaluateZone(zone, price);
    const previous = lastStates.get(zone.id) || "unknown";

    if (Number.isFinite(price)) {
      const message = zonesStore.shouldFire(previous, zone, evaluation);
      if (message) {
        const isAuto = zone.source === "auto";
        const setupKey = isAuto
          ? zone.setupKey || autozones.setupKeyFor(zone.symbol, zone)
          : null;
        // Automatic zones warn on approach too, not only when price is already
        // inside. One setup alerts once: the cooldown is keyed by the setup's
        // stable identity, so moving zone edges cannot fire it again. A real
        // new setup gets a new key and alerts normally. The key is cleared
        // below when the setup is invalidated (price closes through it).
        const autoAllowed =
          !isAuto ||
          (setupKey &&
            ["approaching", "inside"].includes(evaluation.state) &&
            !autoSetupAlerted.has(setupKey));

        if (autoAllowed) {
          fired.push({
            id: `${zone.id}-${Date.now()}`,
            zoneId: zone.id,
            setupKey,
            symbol: zone.symbol,
            label: zone.label,
            type: zone.type,
            state: evaluation.state,
            price,
            low: zone.low,
            high: zone.high,
            distance: evaluation.distance,
            source: zone.source || "manual",
            message,
            at: new Date().toISOString(),
          });
          if (isAuto && setupKey) autoSetupAlerted.set(setupKey, Date.now());
        }
      }
      lastStates.set(zone.id, evaluation.state);
    }

    return { ...zone, ...evaluation, price };
  });

  for (const alert of fired) zonesStore.appendAlert(alert);

  // Drop the one-alert memo for auto setups that are no longer active (their
  // zone was broken or no longer detected). A real new setup has a new identity
  // and alerts normally; the same still-active setup keeps its memo.
  for (const [symbol, zones] of Object.entries(autoBySymbol)) {
    const active = new Set(
      (zones || []).map((z) => z.setupKey || autozones.setupKeyFor(symbol, z))
    );
    const prefix = `auto-setup-${symbol.toUpperCase()}-`;
    for (const key of [...autoSetupAlerted.keys()]) {
      if (key.startsWith(prefix) && !active.has(key)) autoSetupAlerted.delete(key);
    }
  }

  // Zone invalidation: a level price has closed through after being live
  const newlyBroken = [];
  for (const zone of evaluated) {
    if (["approaching", "inside"].includes(zone.state)) hotZones.add(zone.id);

    const bars = candleBySymbol[zone.symbol];
    if (!bars || !bars.length) continue;

    const lastBar = bars[bars.length - 1];
    const buffer = Math.abs(Number(zone.price) || 0) * 0.0005;
    const closedThrough =
      zone.type === "supply" ? lastBar.c > zone.high + buffer : lastBar.c < zone.low - buffer;

    // Invalidated setup: clear its one-alert memo so a real new setup can fire.
    if (closedThrough && zone.source === "auto") {
      const setupKey = zone.setupKey || autozones.setupKeyFor(zone.symbol, zone);
      autoSetupAlerted.delete(setupKey);
    }

    if (closedThrough && hotZones.has(zone.id) && !brokenZones.has(zone.id)) {
      brokenZones.add(zone.id);
      hotZones.delete(zone.id);
      newlyBroken.push({
        id: zone.id,
        symbol: zone.symbol,
        type: zone.type,
        low: zone.low,
        high: zone.high,
        price: zone.price,
        source: zone.source || "manual",
      });
    }
  }

  const nearest = {};
  for (const zone of evaluated) {
    if (zone.distance == null) continue;
    const current = nearest[zone.symbol];
    if (!current || zone.distance < current.distance) nearest[zone.symbol] = zone;
  }

  // Trading preferences and the things that can suppress a signal
  const trading = settings.getTradingConfig();

  let blackout = { active: false, events: [], minutes: trading.blackoutMinutes };
  if (trading.newsBlackout) {
    try {
      blackout = await news.getBlackout(trading.blackoutMinutes);
    } catch {}
  }

  const guard = guardMod.check({
    history: tracker.load().history,
    maxLosses: trading.dailyMaxLosses,
    maxLossR: trading.dailyMaxLossR,
    ignoredBefore: guardResetAt,
    enabled: trading.guardEnabled !== false,
  });

  const blockSignals = blackout.active || guard.stop;
  const blockReason = blackout.active
    ? `news blackout (${(blackout.events[0] || {}).title || "high-impact event"})`
    : guard.stop
      ? "daily loss limit"
      : null;

  // Higher-timeframe candles: one step above the entry for the trend filter,
  // daily for the bias. For a 4h entry the step is the daily bar itself.
  const htfBySymbol = {};
  const dailyBySymbol = {};
  for (const inst of instruments) {
    if (trading.mtfFilter) {
      try {
        htfBySymbol[inst.symbol] = await candlesMod.getCandles(
          inst.candleSymbol,
          entryPlan.htf,
          entryPlan.htfRange
        );
      } catch {}
    }
    try {
      // Two years of daily bars covers SMA(200) plus its 20-day slope with room.
      dailyBySymbol[inst.symbol] = await candlesMod.getCandles(inst.candleSymbol, "1d", "2y");
    } catch {}
  }

  // Display-only daily change for the home market cards. This reads the daily
  // bars already fetched above and never feeds the watcher, signals or orders.
  const changes = {};
  for (const inst of instruments) {
    const daily = dailyBySymbol[inst.symbol] || [];
    if (!Array.isArray(daily) || daily.length < 2) continue;
    const last = daily[daily.length - 1];
    const prev = daily[daily.length - 2];
    if (!Number.isFinite(last.c) || !Number.isFinite(prev.c) || !prev.c) continue;
    const diff = last.c - prev.c;
    changes[inst.symbol] = {
      change: Number(diff.toFixed(inst.decimals)),
      pct: Number(((diff / prev.c) * 100).toFixed(2)),
      at: Number.isFinite(last.t) ? new Date(last.t).toISOString() : null,
      day: Number.isFinite(last.t) ? new Date(last.t).toISOString().slice(0, 10) : null,
    };
  }

  // Silent shadow logger for gold v1 (Round L: floor 24 + 07:00-21:00 UTC).
  // Log only: it reads live bars and writes its own shadow-v1.json file. A
  // failure here must never affect the live watcher, signals or orders.
  try {
    const goldInst = instruments.find((i) => i.symbol === "XAUUSD");
    if (goldInst) {
      let shadowBars = candleBySymbol.XAUUSD;
      if (!shadowBars || !shadowBars.length) {
        shadowBars = await candlesMod.getCandles(goldInst.candleSymbol, "15m", "5d");
      }
      shadowV1Mod.cycle({
        bars: shadowBars,
        dailyBars: dailyBySymbol.XAUUSD || [],
        now: Date.now(),
      });
    }
  } catch (err) {
    console.error("shadow-v1:", err.message);
  }

  // Forward shadow run for the Round 44/45 4h gold trailing pullback rule.
  // Log only: reads closed live 4h bars and writes its own shadow-r45.json.
  // A failure here must never affect the live watcher, signals, orders or Discord.
  try {
    const goldInst = instruments.find((i) => i.symbol === "XAUUSD");
    if (goldInst) {
      const shadow4h = await candlesMod.getCandles(goldInst.candleSymbol, "4h", "1y");
      shadowR45Mod.cycle({ bars: shadow4h, now: Date.now() });
    }
  } catch (err) {
    console.error("shadow-r45:", err.message);
  }

  // Initial balance breakout watch (New York open) — Nasdaq and gold
  const ivbState = {};
  for (const inst of instruments) {
    if (!["XAUUSD", "NASDAQ"].includes(inst.symbol)) continue;
    try {
      const bars5 = await candlesMod.getCandles(inst.candleSymbol, "5m", "5d");
      const result = ivbMod.evaluate(bars5, new Date());
      if (result) ivbState[inst.symbol] = result;
    } catch {}
  }

  // Volume profile and structural levels (decision support, not a filter)
  const levelMaps = {};
  for (const inst of instruments) {
    const bars = candleBySymbol[inst.symbol];
    const price = priceBySymbol.get(inst.symbol);
    if (!bars || bars.length < 60 || !Number.isFinite(price)) continue;
    const roundStep =
      inst.symbol === "NASDAQ" ? 100 : inst.symbol === "XAUUSD" ? 10 : inst.decimals === 5 ? 0.005 : 0.05;
    try {
      levelMaps[inst.symbol] = orderflow.buildLevels({
        bars,
        daily: dailyBySymbol[inst.symbol],
        price,
        decimals: inst.decimals,
        roundStep,
      });
    } catch {}
  }

  const profileFor = (symbol) => {
    const map = levelMaps[symbol];
    if (!map || !map.profile) return null;
    return { poc: map.profile.poc, vah: map.profile.vah, val: map.profile.val };
  };

  for (const zone of evaluated) {
    const map = levelMaps[zone.symbol];
    if (!map) continue;
    const hit = orderflow.levelScoreAt((zone.low + zone.high) / 2, map);
    zone.levelScore = hit.score;
    zone.levelPrice = hit.price;
    zone.profile = profileFor(zone.symbol);
  }

  for (const alert of fired) alert.profile = profileFor(alert.symbol);

  // Overrides and lab verdicts, read once per cycle
  const unprovenMarkets = new Set(settings.getUnprovenMarkets());
  const labSummary = labMod.summary();
  // One edge-pause reading per market for this cycle. A market the lab measured
  // as "no edge" with negative net expectancy sends no new signal at all — no
  // alert, no tracker entry, no exploration trade, no order — until a fresh
  // verdict clears the unchanged gate and lifts the pause by itself.
  const edgePauses = new Map(
    instruments.map((inst) => [inst.symbol, labMod.edgePauseOf(labSummary.results[inst.symbol], inst.symbol)])
  );
  const edgePaused = (symbol) => {
    if (demoActive && marketscope.isAppMarket(symbol)) return false;
    return Boolean((edgePauses.get(symbol) || {}).paused);
  };
  // Alert-only gates. Trading keeps its own rules; these only stop a Discord
  // alert for a market that is closed, on holiday, or paused by the lab
  // "no edge" verdict.
  const labPausedForAlerts = (symbol) => {
    if (liveRuleFor(symbol).daily) return false;
    return Boolean((edgePauses.get(symbol) || {}).paused);
  };
  const alertMarketClosed = (symbol, at = new Date()) => {
    const st = marketCalendar.status(symbol, at);
    return st.open ? null : st.reason;
  };

  // One read of the execution settings per cycle. The signal funnel needs the
  // exploration budget before anything is sized, and the gate reuses the same
  // reading, so a setup can never be admitted by one number and sized by another.
  const execConfig = settings.getExecConfig();
  const liveCfg = execConfig.liveEvidence || {};
  const exploreCfg = execConfig.exploration || {};
  const exploreRules = explorationMod.config(exploreCfg);
  const exploreBudget = exploreRules.enabled ? explorationMod.budget({ config: exploreCfg }) : null;
  // The lane's own closed rows, read once per cycle. A market that keeps losing
  // in the lane stops exploring for a while (see exploration.laneBrakeFor); the
  // budget still has to allow the trade, so the brake can only ever refuse.
  const exploreBrake = explorationMod.brakeConfig(exploreCfg.brake);
  const laneRows = exploreRules.enabled ? journal.readJournal().entries : [];
  // The brake's own refusals, priced by the shadow book. They are what an early
  // resume is allowed to read, and what the brake's cost or saving is measured
  // from.
  const brakeEvidence = marketscope.filterBySymbol((shadowMod.readState() || {}).closed || []);
  // The whole lane can stop, not only one market. One reading per cycle, shared
  // by every market so the card cannot say two different things.
  const laneStop = exploreRules.enabled
    ? explorationMod.laneStopFor(laneRows, Date.now(), exploreBrake)
    : { paused: false, reason: null, rule: null, until: null };
  // One brake reading per market per cycle, kept so the card can say why a
  // market is paused instead of just going quiet. A lane stop is merged in, so
  // the card names the lane rule that actually stopped it.
  const exploreBrakeBy = new Map();
  const brakeFor = (symbol) => {
    if (!exploreBrakeBy.has(symbol)) {
      const own = explorationMod.laneBrakeFor(
        symbol,
        laneRows,
        Date.now(),
        exploreBrake,
        brakeEvidence
      );
      const merged =
        laneStop.paused && !own.paused
          ? {
              ...own,
              paused: true,
              until: laneStop.until,
              rule: laneStop.rule,
              reason: laneStop.reason,
              laneStopped: true,
            }
          : { ...own, laneStopped: laneStop.paused };
      exploreBrakeBy.set(symbol, merged);
    }
    return exploreBrakeBy.get(symbol);
  };
  // The day's exploration slots can be ordered by least evidence instead of by
  // watch-list order. Off by default: it changes which markets get the slot, so
  // it is a deliberate choice, not a silent improvement.
  const explorePriorityOn = String(exploreCfg.priority || "order") === "uncertainty";
  const exploreRoom = Number((exploreBudget && exploreBudget.remaining) || 0);
  const priorityOrder = explorePriorityOn
    ? (() => {
        const ranked = explorationMod.priorityList(laneRows, exploreBrake).map((p) => p.symbol);
        const seen = new Set(ranked);
        // A market with no closes has the most to learn, so it comes first.
        const untouched = instruments.map((i) => i.symbol).filter((s) => !seen.has(s));
        return [...untouched, ...ranked];
      })()
    : null;
  const priorityAllows = (symbol) => {
    if (!explorePriorityOn) return true;
    const at = priorityOrder.indexOf(symbol);
    return at >= 0 && at < exploreRoom;
  };
  const exploreAllowed = (symbol) =>
    explorationMod.allowsSymbol(exploreBudget, symbol, exploreRules) &&
    !brakeFor(symbol).paused &&
    priorityAllows(symbol);

  // Signals
  const signals = [];
  const newSignals = [];
  // Setups a news blackout silenced. They are not alerts and never trade, but
  // they are kept for the shadow book, so the blackout can be priced instead of
  // just obeyed.
  const newsHeldSignals = [];
  const openTrades = tracker.load().open || [];
  for (const inst of instruments) {
    const bars = candleBySymbol[inst.symbol];
    const price = priceBySymbol.get(inst.symbol);
    if (!bars || !Number.isFinite(price)) continue;
    // A market with a live daily rule trades that rule only; the old 15m zone
    // setup is not used for it.
    if (liveRuleFor(inst.symbol).daily) continue;

    const zonesForSymbol = evaluated.filter((z) => z.symbol === inst.symbol);
    const signal = signalsMod.evaluateLiveSignal({
      symbol: inst.symbol,
      price,
      zones: zonesForSymbol,
      candles: bars,
      decimals: inst.decimals,
      htfBars: htfBySymbol[inst.symbol],
      dailyBars: dailyBySymbol[inst.symbol],
      requireHtf: trading.mtfFilter,
      minConfluence: trading.minConfluence,
      barMs: entryPlan.minutes * 60 * 1000,
    });
    if (!signal) continue;

    // Paused by the edge test: no new signal in this market.
    if (edgePaused(inst.symbol)) continue;

    // The entry timeframe and the evidence behind it travel with the signal,
    // so the card cannot show a 1h setup under a 15m study's verdict.
    const labRow = labSummary.results[signal.symbol];
    signal.timeframe = entryPlan.timeframe;
    signal.disclaimer = labRow
      ? labRow.verdict
      : "not tested yet — the lab gate is holding this market";

    if (trading.accountSize > 0 && trading.riskPercent > 0) {
      signal.sizing = riskMod.sizePosition({
        accountSize: trading.accountSize,
        riskPercent: trading.riskPercent,
        entry: signal.entry,
        stop: signal.stop,
        valuePerPointPerLot: inst.valuePerPointPerLot,
        minLot: APPROVED_LOTS[inst.symbol] || 0.01,
      });
    }

    signal.profile = profileFor(inst.symbol);
    signal.providerSymbol = quotes.find((q) => q.symbol === inst.symbol)?.providerSymbol;
    signals.push(signal);

    if (blockSignals) {
      // A blackout used to drop the setup on this line, so the app never
      // learned what avoiding the news cost or saved. Keep it, labelled with
      // the event that held it, for the shadow book only: it cannot reach the
      // tracker, Discord or the executor from there.
      if (blackout.active) {
        newsHeldSignals.push({
          signal,
          reason: `news blackout (${(blackout.events[0] || {}).title || "high-impact event"})`,
          condition: null,
          newsBlocked: true,
        });
      }
      continue;
    }

    // Auto zones are recomputed every cycle, so their bounds drift by a
    // fraction of a pip. Rounding the key to two pips keeps one setup as one
    // signal instead of a fresh one every time the zone is redrawn.
    const zoneStep = Math.max(pipsMod.pipSize(signal.symbol) * 2, 1e-9);
    const key = `${signal.symbol}|${signal.side}|${Math.round(signal.zone.low / zoneStep)}|${Math.round(signal.zone.high / zoneStep)}`;
    const changed = lastSignalKey.get(signal.symbol) !== key;
    const cooled = Date.now() - (lastSignalSentAt.get(signal.symbol) || 0) > SIGNAL_COOLDOWN_MS;
    // Never stack a second signal on a market that is already being tracked in
    // the same direction: every copy would be scored as its own winner.
    const alreadyOpen = openTrades.some((t) => t.symbol === signal.symbol && t.side === signal.side);
    // The lab decides whether this market has ever shown an out-of-sample edge.
    // If it has not, the signal is normally shown but never sent — unless the
    // market is on the explicit override list, in which case it goes out
    // clearly labelled as unproven.
    signal.labApproved = labMod.tradable(signal.symbol);
    signal.demo = demoActive && marketscope.isAppMarket(signal.symbol);
    signal.unproven = !signal.demo && !signal.labApproved && unprovenMarkets.has(signal.symbol);
    if (signal.unproven) {
      const labResult = labSummary.results[signal.symbol];
      signal.labVerdict = labResult ? labResult.verdict : "not tested yet";
    }

    // A lab verdict of "no edge" used to silence a market completely — which
    // also silenced the one thing that could ever change that verdict. The
    // exploration budget is the way past it: a quarter-size trade, tagged
    // exploration, never counted as proof. The gate still has the final say
    // and still spends the budget, so this only makes the setup a candidate.
    const explorable = !signal.labApproved && exploreRules.enabled && exploreAllowed(signal.symbol);

    // The shadow book prices the refusals, so a refused setup has to reach it.
    // While the shadow book is running, a market the lab silenced still sends
    // its setups down the gate: the proven-rule gate refuses them (or takes its
    // one exploration trade), and what it refuses is measured instead of being
    // dropped one step earlier where the shadow book could never see it.
    const shadowWatching = shadowMod.enabled(execConfig);
    const shadowable = !signal.labApproved && shadowWatching;

    const worthAsking =
      signal.demo ||
      gateMod.worthAsking({
        labApproved: signal.labApproved,
        unproven: signal.unproven,
        explorable,
        shadowWatching: shadowable,
      });

    if (changed && cooled && !alreadyOpen && worthAsking) {
      newSignals.push(signal);
      lastSignalKey.set(signal.symbol, key);
      lastSignalSentAt.set(signal.symbol, Date.now());
    }
  }

  // News
  let newsSummary = null;
  try {
    newsSummary = await news.getNewsSummary();
  } catch {
    newsSummary = { ok: false, newsRisk: false, upcoming: [], headlines: [] };
  }
  const newsRiskEvents = ((newsSummary && newsSummary.highImpactSoon) || []).map((e) => newsevents.enrich(e));
  const newsAlertEvents = ((newsSummary && (newsSummary.alertEvents || newsSummary.highImpactSoon)) || []).map((e) =>
    newsevents.enrich(e)
  );
  const newsRecentEvents = ((newsSummary && newsSummary.recent) || []).map((e) => newsevents.enrich(e));

  // Open positions from the executor and the signal tracker, for the "what does
  // this news mean for my open trade" block that goes first in event alerts.
  const openPositions = [];
  try {
    const ex = executor.status(priceBySymbol);
    for (const p of ex.open || []) openPositions.push({ symbol: p.symbol, side: p.side });
  } catch {}
  for (const t of openTrades || []) {
    const side = String(t.side || "").toUpperCase();
    if (!openPositions.some((p) => p.symbol === t.symbol && String(p.side || "").toUpperCase() === side)) {
      openPositions.push({ symbol: t.symbol, side: t.side });
    }
  }

  // Early warning: price heading toward a zone where a setup could form
  const approachWarnings = [];
  for (const inst of instruments) {
    const bars = candleBySymbol[inst.symbol];
    const price = priceBySymbol.get(inst.symbol);
    if (!bars || !Number.isFinite(price)) continue;

    const warning = signalsMod.evaluateApproach({
      symbol: inst.symbol,
      price,
      zones: evaluated.filter((z) => z.symbol === inst.symbol),
      candles: bars,
      decimals: inst.decimals,
    });
    if (!warning) continue;

    // Skip if that zone is already producing a real signal
    const hasSignal = signals.some(
      (s) => s.symbol === warning.symbol && s.zone.low === warning.zone.low && s.zone.high === warning.zone.high
    );
    if (hasSignal) continue;

    if (blockSignals) continue;
    if (edgePaused(warning.symbol)) continue;
    if (labPausedForAlerts(warning.symbol)) continue;
    if (alertMarketClosed(warning.symbol)) continue;

    // One approach warning per market and side per cooldown window. Auto zones
    // drift at the edges, so the exact zone prices must not reset the cooldown.
    const key = `${warning.symbol}|${warning.side}`;
    if (Date.now() - (lastApproachAt.get(key) || 0) < APPROACH_COOLDOWN_MS) continue;

    approachWarnings.push({ ...warning, key });
  }

  // Track posted signals and resolve any that hit target, stop or expiry.
  // The entry spread is read from the same live broker readings the executor
  // prices with, so a price really observed at entry is recorded as observed
  // instead of always falling back to the cost table.
  const liveSpreads = executor.liveSpreads();
  // No bridge? Ask the broker API for the bid and ask at the moment the trade
  // is opened. A quote read here is an observation, and the tracker records it
  // as the trade's cost. A failure adds nothing, so the trade keeps its honest
  // "cost not recorded" mark instead of a made-up number. A fresh bridge
  // reading still wins, because that is the account actually being traded.
  if (newSignals.length && liveprice.configured()) {
    try {
      const quotes = await liveprice.liveMap(newSignals.map((s) => s.symbol));
      for (const [symbol, reading] of Object.entries(quotes)) {
        const existing = liveSpreads[symbol];
        const at = existing ? new Date(existing.at).getTime() : NaN;
        if (!Number.isFinite(at) || Date.now() - at > liveprice.FRESH_MS) liveSpreads[symbol] = reading;
      }
    } catch {}
  }
  for (const signal of newSignals) tracker.add(signal, { live: liveSpreads });

  // Judge open signals on the bars they lived through, not on the price that
  // happens to be on screen when the app next wakes up. Only markets with an
  // open signal pay for candles.
  const barsForSymbol = {};
  const openRows = tracker.load().open || [];
  for (const symbol of new Set(openRows.map((t) => t.symbol))) {
    const inst = instruments.find((i) => i.symbol === symbol);
    if (!inst) continue;
    // The live rule holds for up to seven days and fills on 15m bars. A row
    // under that rule needs the whole window; legacy 24h rows keep the short
    // 5m series they were always scored on.
    const longRow = openRows.find(
      (t) => t.symbol === symbol && (t.pendingLimit === true || t.expiresAt || t.rule)
    );
    const longHold = Boolean(longRow);
    const timeframe = longHold ? longRow.timeframe || entryPlan.timeframe : "5m";
    const range = longHold ? "1mo" : "5d";
    try {
      const bars = await candlesMod.getCandles(inst.candleSymbol, timeframe, range);
      const price = priceBySymbol.get(symbol);
      const last = bars[bars.length - 1];
      // Gold is quoted as spot but its candles are futures: shift the series
      // onto the quoted scale, the same way zone detection does.
      const offset =
        inst.candleSymbol !== inst.providerSymbol && Number.isFinite(price) && last && Number.isFinite(last.c)
          ? price - last.c
          : 0;
      barsForSymbol[symbol] = offset
        ? bars.map((b) => ({ ...b, o: b.o + offset, h: b.h + offset, l: b.l + offset, c: b.c + offset }))
        : bars;
    } catch {}
  }
  const tracked = tracker.update(priceBySymbol, Date.now(), { barsFor: (symbol) => barsForSymbol[symbol] });
  const signalStats = tracker.stats();

  // Judge itself on what has actually closed, every cycle.
  let learningRows = [];
  try {
    learningRows = learning.refresh();
  } catch (err) {
    console.error("learner:", err.message);
  }

  // Session open/close transitions
  const sessionResult = sessionsMod.detectSessionEvents(sessionStates, new Date());
  sessionResult.states.forEach((v, k) => sessionStates.set(k, v));
  const sessionEvents = sessionResult.events;

  // Weekly market open/close rides the same channel and toggle
  const marketResult = sessionsMod.detectMarketEvents(marketOpenState.value, new Date());
  marketOpenState.value = marketResult.open;
  sessionEvents.push(...marketResult.events);
  // No generic session open/close message on a market holiday. The three
  // holiday notices replace it.
  const sessionEventsToSend = sessionEvents.filter(
    (ev) => !marketCalendar.sessionHolidaySuppressed(ev.name, new Date(ev.at))
  );

  // Gate evaluation is independent of Discord. Auto-trading must work with no
  // webhook configured (and during quiet hours), and the dashboard needs to
  // show what the gates held back whether or not anything was delivered.
  //
  // Nothing is sent or traded while the market is shut: weekend, daily rollover
  // gap, or a price feed that has stopped ticking. Tracking continues either way.
  const onlyWhenOpen = settings.getAlertOnlyWhenOpen();
  const tickBySymbol = new Map((quotes || []).map((q) => [q.symbol, q.lastMarketUpdate]));
  const heldByHours = [];
  const hoursBlocked = (symbol) => {
    if (!onlyWhenOpen) return false;
    const gate = marketclock.check({ lastMarketUpdate: tickBySymbol.get(symbol), symbol });
    if (gate.allowed) return false;
    heldByHours.push({ symbol, reason: gate.reason });
    return true;
  };

  // The brain gate: a trade prompt only goes out if some strategy has been
  // measured to make money in this market, in the condition it is in now.
  // Blocked prompts are recorded rather than dropped silently.
  const brainGateOn = settings.getBrainGate();
  const gateCandleSymbols = new Map(market.instrumentList().map((i) => [i.symbol, i.candleSymbol]));
  const brainHeld = [];
  // Markets the brain last measured as ranging-volatile. Scalp setups in that
  // tape were the whole of the losing week (three for three), so a scalp is no
  // longer offered there. The condition comes from the brain's own stored
  // reading, so this costs no extra candle requests; a market with no reading
  // is never blocked by it.
  const brainRows = brainMod.summary().conditions || [];
  const chopSymbols = new Set(
    brainRows.filter((c) => c.condition === "ranging-volatile").map((c) => c.symbol)
  );
  // ...unless that market has had a rule measured to make money in that exact
  // tape. The rule was written when nothing was proven there; a proof is the
  // one thing that should be able to lift it, and it is measured rather than
  // argued. Borrowed proofs do not count: the neighbouring condition is a
  // different pace, and this rule is about the pace.
  const chopProven = new Set(
    brainRows
      .filter((c) => c.condition === "ranging-volatile" && c.champion)
      .map((c) => c.symbol)
  );
  // A proof in the neighbouring condition buys a half-size trade, never a free
  // pass. The multiplier rides on the signal, so the executor sizes it down and
  // the order records why — the owner can always see that a trade was cut in
  // half and by which proof.
  function noteAdjacentProof(target, verdict) {
    if (!target || !verdict || !verdict.adjacent) return false;
    if (!(Number(verdict.sizeMultiplier) > 0)) return false;
    target.riskMultiplier = Number(verdict.sizeMultiplier);
    target.proofSource = "adjacent";
    target.adjacentProof = {
      provenIn: verdict.provenCondition || null,
      current: verdict.condition || null,
    };
    return true;
  }

  // The market's own results, read once per cycle: whether a refusal may still
  // be taken at half size because the live book is positive. Reading it here
  // keeps a 10-second cycle from re-reading the tracker for every signal.
  const liveEvidence = liveCfg.enabled
    ? learning.liveEvidenceAll(tracker.load().history, liveCfg)
    : {};

  /**
   * Attach how a signal was allowed and at what fraction of the risk. The
   * journal reads these, so a half-size or exploration trade is scored apart
   * from a fully proven one instead of blending into one number.
   */
  function applyDecision(target, decision) {
    if (!target || !decision) return;
    const m = Number(decision.sizeMultiplier);
    if (Number.isFinite(m) && m > 0 && m < 1) target.riskMultiplier = m;
    if (decision.exploration) {
      target.proofSource = "exploration";
    } else if (decision.live) {
      target.proofSource = "live";
    } else if (decision.adjacent) {
      noteAdjacentProof(target, decision);
    } else {
      target.proofSource = "proven";
    }
    if (decision.reason) target.proofReason = decision.reason;
  }

  // Returns the gate verdict, so callers can also journal the condition that
  // was in force when the decision was made.
  const brainVerdict = async (symbol, setup, side, target) => {
    if (demoActive && marketscope.isAppMarket(symbol)) {
      return {
        blocked: false,
        condition: null,
        reason: "demo window: Exness demo via TickerAll on the current live rule",
        demo: true,
      };
    }
    if (!brainGateOn) return { blocked: false, condition: null, reason: "gate off" };
    let verdict;
    try {
      verdict = await brainMod.gate(symbol, gateCandleSymbols.get(symbol));
    } catch (err) {
      // If the brain cannot answer, do not let that become an alert or an order.
      const reason = `brain gate failed (${err.message})`;
      learning.noteSuppressed({ symbol, side, confidence: setup }, { reason });
      return { blocked: true, condition: null, reason };
    }

    // Softening a refusal is only possible where a position can be sized. A
    // zone-touch alert has nothing behind it, so it must not spend the budget.
    const decision = gateMod.decide({
      symbol,
      verdict,
      live: liveEvidence[symbol] || null,
      explorationAllowed:
        Boolean(target) &&
        exploreCfg.enabled !== false &&
        explorationMod.hasBudget({ symbol, config: exploreCfg }),
      liveMultiple: liveCfg.sizeMultiplier,
      exploreMultiple: exploreCfg.sizeMultiplier,
    });

    if (decision.allowed) {
      if (decision.exploration) {
        // Spent here, not after delivery: the same signal is re-evaluated every
        // cycle, and a budget that is only spent on delivery would be spent over
        // and over by the same setup.
        const took = explorationMod.take({ symbol, condition: decision.condition, config: exploreCfg });
        if (!took.ok) {
          learning.noteSuppressed({ symbol, side, confidence: setup }, { reason: verdict.reason });
          return { blocked: true, condition: verdict.condition, reason: verdict.reason };
        }
        // What the budget buys. A quarter-size trade costs real paper money to
        // find out whether an unproven market is worth anything; the shadow book
        // prices the same setup for nothing. In "shadow" mode the budget is
        // still spent — the point is not to look at a setup over and over — but
        // the caller records it as held, so the shadow book takes it and no
        // order is placed. The trade-off is explicit: the tracker stops scoring
        // these, and the live-evidence lane that earns half-size trades stops
        // growing from them.
        if (exploreCfg.mode === "shadow") {
          return {
            blocked: true,
            condition: decision.condition,
            reason: `exploration is priced in the shadow book, not the account: ${verdict.reason}`,
          };
        }
        brainHeld.push({ symbol, condition: verdict.condition, reason: decision.reason, exploration: true });
      }
      applyDecision(target, decision);
      return {
        blocked: false,
        condition: decision.condition,
        verdict: decision,
        exploration: Boolean(decision.exploration),
        live: Boolean(decision.live),
      };
    }

    brainHeld.push({ symbol, condition: verdict.condition, reason: verdict.reason });
    learning.noteSuppressed({ symbol, side, confidence: setup }, { reason: verdict.reason });
    return { blocked: true, condition: verdict.condition, reason: verdict.reason };
  };

  // Is the price actually moving? A running app with a frozen feed looks
  // perfectly healthy and alerts nobody, which is the worst kind of failure.
  feedwatch.recordMoves({ quotes, lastPrice: lastPriceBySymbol, movedAt: lastMoveAt });
  const feed = feedwatch.evaluate({ quotes, movedAt: lastMoveAt });

  // Which of this cycle's signals survived every gate? Evaluated once, so the
  // Discord message and the order can never disagree about what was approved.
  const approvedSignals = [];
  // Signals for markets on the owner's override list. They are posted even
  // though the gate refused them, so they are kept apart from approvedSignals:
  // auto-trading and the shadow book must keep seeing the gate's real verdict.
  const overrideSignals = [];
  // Rejected setups, kept only so the shadow book can measure what the gate
  // held back. They are still never posted and never ordered.
  const gateHeldSignals = [];
  for (const signal of newSignals) {
    if (hoursBlocked(signal.symbol)) continue;
    if (correlatedRecently(signal.symbol)) continue;

    // The learner can mute one specific setup (market + direction + type)
    // after it has lost money on enough closed trades to be sure.
    const verdict = learning.verdictFor(signal);
    if (!verdict.allowed) {
      learning.noteSuppressed(signal, verdict);
      continue;
    }

    // The override list says "always send signals for these markets, even
    // when blocked". That is a delivery promise, not a trading bypass: a setup
    // the gate approved is an ordinary approved signal, so the executor may
    // trade it. A refused one is still posted, labelled with the reason, but
    // stays out of approvedSignals — and is handed to the shadow book, which
    // is what measures what those refusals were worth.
    if (!demoActive && unprovenMarkets.has(signal.symbol)) {
      let listed;
      try {
        listed = await brainMod.gate(signal.symbol, gateCandleSymbols.get(signal.symbol));
      } catch (err) {
        listed = { allowed: false, condition: null, reason: `brain gate failed (${err.message})` };
      }
      const gate = { blocked: false, condition: listed.condition || null, verdict: listed, overridden: true };
      if (listed.allowed) {
        noteAdjacentProof(signal, listed);
        approvedSignals.push({ signal, gate });
        continue;
      }
      signal.gateBypassed = listed.reason;
      gateHeldSignals.push({ signal, reason: listed.reason, condition: listed.condition || null });
      overrideSignals.push({ signal, gate });
      continue;
    }

    // A stop that sits inside the spread is not a stop. Refuse it, and record
    // the refusal so the shadow book can still measure whether refusing was the
    // right call. These two checks come after the override branch on purpose:
    // the override list is a delivery promise about the brain gate, and it is
    // still kept.
    const liveRule = liveRuleFor(signal.symbol);
    const thin = costsMod.thinStop({
      symbol: signal.symbol,
      entry: signal.entry,
      stop: signal.stop,
      config: settings.getExecConfig(),
      live: executor.liveSpreads(),
      multiple: Number(liveRule.minStopSpreads) || undefined,
    });
    if (thin.thin) {
      const stopPips = pipsMod.pipsOf(signal.symbol, thin.distance);
      const spreadPips = pipsMod.pipsOf(signal.symbol, thin.spreadUnits);
      const reason = `stop too tight: ${pipsMod.pipsLabel(signal.symbol, stopPips, { signed: false })} of risk against a ${pipsMod.pipsLabel(signal.symbol, spreadPips, { signed: false })} spread (needs ${thin.multiple}×)`;
      learning.noteSuppressed(signal, { reason });
      recordDecision(signal, {
        status: "held",
        heldReason: reason,
        regime: null,
        newsNear: Boolean(blackout && blackout.active),
      });
      gateHeldSignals.push({ signal, reason, condition: null });
      continue;
    }

    const execCfg = settings.getExecConfig();

    // A setup whose price has already left the zone is a chase, not an entry at
    // the level. Off at zero: the exit audit's drift buckets are what would
    // justify a threshold, and they have not separated anything yet.
    const chaseR = Number(signal.chaseR);
    const maxChase = Number(execCfg.maxChaseR);
    if (maxChase > 0 && Number.isFinite(chaseR) && chaseR > maxChase) {
      const reason = `chased the entry: price is already ${chaseR.toFixed(2)}R past the zone (limit ${maxChase}R)`;
      learning.noteSuppressed(signal, { reason });
      recordDecision(signal, {
        status: "held",
        heldReason: reason,
        regime: null,
        newsNear: Boolean(blackout && blackout.active),
      });
      gateHeldSignals.push({ signal, reason, condition: null });
      continue;
    }

    // The spread is a fixed cost in price, so in R it grows as the target
    // shrinks. Off at zero: the number that would set it is an observed bid/ask
    // spread, and the book does not have one yet.
    const edge = costsMod.edgeGuard({
      symbol: signal.symbol,
      entry: signal.entry,
      stop: signal.stop,
      target: signal.target,
      config: execCfg,
      live: executor.liveSpreads(),
    });
    if (edge.blocked) {
      const reason = edge.reason;
      learning.noteSuppressed(signal, { reason });
      recordDecision(signal, {
        status: "held",
        heldReason: reason,
        regime: null,
        newsNear: Boolean(blackout && blackout.active),
      });
      gateHeldSignals.push({ signal, reason, condition: null });
      continue;
    }

    // Trading against the daily bias has been the account's clearest leak: 21
    // closed signals at 19% wins and −0.28R each, against 18 agreeing ones at
    // 38.9% and +0.13R. The filter is hard, and its refusals are journaled and
    // handed to the shadow book, so what it costs is measured as well as what
    // it saves.
    if (execCfg.requireDailyBiasAgreement && signal.dailyBias) {
      const agrees =
        signal.side === "BUY" ? signal.dailyBias === "up" : signal.dailyBias === "down";
      if (!agrees) {
        const reason = `against the daily bias (${signal.dailyBias}): a hard filter, not a weaker setup`;
        learning.noteSuppressed(signal, { reason });
        recordDecision(signal, {
          status: "held",
          heldReason: reason,
          regime: null,
          newsNear: Boolean(blackout && blackout.active),
        });
        gateHeldSignals.push({ signal, reason, condition: null });
        continue;
      }
    }

    // The spread the broker is actually quoting, not the table in costs.js. A
    // quote several times its normal width is the rollover or a news spike:
    // the entry pays it and the stop sits inside it. With no live reading the
    // guard stays quiet — an unknown cost is not evidence of a wide one.
    const hourBase = spreadstats.hourBaseline(signal.symbol, new Date().getUTCHours());
    const spreadGuard = costsMod.spreadGuard({
      symbol: signal.symbol,
      config: execCfg,
      live: executor.liveSpreads(),
      baseline: hourBase ? hourBase.units : null,
    });
    if (spreadGuard.blocked) {
      const reason = `spread guard — ${spreadGuard.reason}`;
      learning.noteSuppressed(signal, { reason });
      recordDecision(signal, {
        status: "held",
        heldReason: reason,
        regime: null,
        newsNear: Boolean(blackout && blackout.active),
      });
      gateHeldSignals.push({ signal, reason, condition: null });
      continue;
    }

    // Scalps belong to markets that are moving. In a ranging-volatile tape the
    // 1:2 target needs the level to hold through noise that the app's own
    // measurements say is above normal — every one of the week's three losses
    // was exactly that trade.
    if (
      !demoActive &&
      signal.confidence === "scalp" &&
      chopSymbols.has(signal.symbol) &&
      !chopProven.has(signal.symbol)
    ) {
      const reason = "scalp setup refused in a ranging-volatile market";
      learning.noteSuppressed(signal, { reason });
      recordDecision(signal, {
        status: "held",
        heldReason: reason,
        regime: "ranging-volatile",
        newsNear: Boolean(blackout && blackout.active),
      });
      gateHeldSignals.push({ signal, reason, condition: "ranging-volatile" });
      continue;
    }

    // A zone is only a setup once price has shown a reaction in it. Entering
    // while the latest bar is still closing through the zone is how a level
    // that is breaking gets bought — a short trade taken in front of it can
    // exactly that entry. Held rather than dropped, so the shadow book can
    // price the wait.
    if (signal.confirmation && signal.confirmation.ok === false) {
      const reason = `waiting for a reaction: ${signal.confirmation.reason}`;
      learning.noteSuppressed(signal, { reason });
      recordDecision(signal, {
        status: "held",
        heldReason: reason,
        regime: null,
        newsNear: Boolean(blackout && blackout.active),
      });
      gateHeldSignals.push({ signal, reason, condition: null });
      continue;
    }

    // Proven-rule gate. This is the strict one: it can silence the app
    // completely, which is the point — an unproven setup is not news.
    const gateVerdict = await brainVerdict(
      signal.symbol,
      signal.confidence || "signal",
      signal.side,
      signal
    );
    if (gateVerdict.blocked) {
      // Name the rule that actually held the setup. When the exploration budget
      // would have taken it, the brake or the priority order is the reason, and
      // saying so is what lets the shadow book price the brake instead of
      // crediting the gate with a refusal it did not make.
      const budgetOpen = explorationMod.allowsSymbol(
        exploreBudget,
        signal.symbol,
        exploreRules
      );
      const brake = brakeFor(signal.symbol);
      const heldReason = budgetOpen
        ? brake.paused
          ? brake.reason
          : !priorityAllows(signal.symbol)
            ? `exploration priority — ${signal.symbol} has more evidence than the markets ahead of it today`
            : gateVerdict.reason
        : gateVerdict.reason;
      // Still written down: a held signal is evidence about the filter too.
      recordDecision(signal, {
        status: "held",
        heldReason,
        regime: gateVerdict.condition,
        newsNear: Boolean(blackout && blackout.active),
      });
      gateHeldSignals.push({
        signal,
        reason: heldReason,
        condition: gateVerdict.condition,
      });
      continue;
    }

    approvedSignals.push({ signal, gate: gateVerdict });
  }

  // Live daily rules (XAUUSD Round 27 v2; BTCUSD Round 30 v1; NASDAQ Round 36
  // v1). They are standalone rules: no zone and no confluence checklist. A
  // signal fires once per completed daily bar, enters at the next daily open
  // (the live quote), and is sized by the same 0.5% risk setting as every other
  // trade.
  if (execConfig.enabled) {
    try {
      const book = executor.directBook();
      let dailyRuleFired = false;
      for (const inst of instruments) {
        const rule = liveRuleFor(inst.symbol).daily;
        if (!rule) continue;
        const bars = dailyBySymbol[inst.symbol];
        if (!bars || !bars.length) continue;
        // Only evaluate when the symbol is actually open for trading on Exness.
        // A bar that closes while the market is shut waits for the next open.
        const status = marketCalendar.status(inst.symbol, new Date());
        if (!status.open) continue;
        const evaluation = dailyRuleMod.evaluate({ symbol: inst.symbol, bars, rule, at: Date.now() });
        if (!evaluation) continue;
        const price = priceBySymbol.get(inst.symbol);
        if (!Number.isFinite(price)) continue;
        const key = dailyRuleMod.barKey(inst.symbol, evaluation.signalBarAt);
        if (dailyRuleSeen.has(key)) continue;
        const already = dailyRuleMod.isDuplicateBar({
          symbol: inst.symbol,
          signalBarAt: evaluation.signalBarAt,
          seen: dailyRuleSeen,
          open: book.open,
          closed: book.closed,
        });
        if (already) {
          dailyRuleSeen.set(key, Date.now());
          continue;
        }
        const spreadInfo = costsMod.spreadInfo(inst.symbol, execConfig, executor.liveSpreads());
        const signal = dailyRuleMod.buildSignal({
          evaluation,
          rule,
          price,
          spread: spreadInfo.units,
          decimals: inst.decimals,
          at: Date.now(),
        });
        if (!signal) continue;
        signal.profile = profileFor(inst.symbol);
        signal.providerSymbol = quotes.find((q) => q.symbol === inst.symbol)?.providerSymbol;
        if (dailyRuleSeen.size >= 200) {
          const oldest = [...dailyRuleSeen.entries()].sort((a, b) => a[1] - b[1]);
          while (dailyRuleSeen.size >= 200 && oldest.length) dailyRuleSeen.delete(oldest.shift()[0]);
        }
        dailyRuleSeen.set(key, Date.now());
        signals.push(signal);
        approvedSignals.push({ signal, gate: { blocked: false, condition: null, verdict: null } });
        dailyRuleFired = true;
        console.log(
          `daily rule: ${signal.symbol} ${signal.side} at next open ${signal.entry} (${rule.id}, bar ${evaluation.signalBarAt})`
        );
      }
      // Save the fired key before Discord delivery, so a restart cannot resend.
      if (dailyRuleFired) persistState();
    } catch (err) {
      console.error("daily rule signal:", err.message);
    }
  }

  // What the app decided, written down whether or not a channel is configured.
  // Before this, only delivered signals reached the journal, so the panel showed
  // fewer trades than the tracker had scored and the two could never agree.
  // Delivery below upgrades the same row to "sent".
  for (const { signal, gate } of [...approvedSignals, ...overrideSignals]) {
    recordDecision(signal, {
      status: "approved",
      regime: gate.condition,
      newsNear: Boolean(blackout && blackout.active),
    });
  }

  // Discord delivery
  const discordErrors = [];
  let hoursHeldSnapshot = heldByHours.slice(0, 25);
  let brainHeldSnapshot = brainHeld.slice(0, 25);
  let feedSnapshotStale = feed.stale;
  let feedSnapshotChecked = feed.checked;
  let quietNow = false;
  if (discord.configured()) {
    const quiet = settings.getQuietHours();
    const utcHour = new Date().getUTCHours();
    quietNow =
      quiet.enabled &&
      (quiet.from <= quiet.to
        ? utcHour >= quiet.from && utcHour < quiet.to
        : utcHour >= quiet.from || utcHour < quiet.to);

    const alertsReady = discord.channelConfigured("alerts") && !quietNow;
    const newsReady = discord.channelConfigured("news") && !quietNow;
    const recapReady = discord.channelConfigured("recap") && !quietNow;
    const dailyRecapReady = discord.channelConfigured("daily") && !quietNow;

    // Holiday notices: heads-up before, closed on the day, reopen when trading
    // is back. Each stage is remembered so it is sent once per holiday.
    if (alertsReady) {
      const nowDate = new Date();
      const nowMs = nowDate.getTime();
      for (const h of marketCalendar.upcomingHolidays(nowDate, 3)) {
        const key = `${h.symbol}|${h.dateKey}`;
        let rec = holidayNotices.get(key);
        if (!rec) {
          rec = {
            key,
            symbol: h.symbol,
            market: h.market,
            name: h.name,
            dateKey: h.dateKey,
            dateLabel: marketCalendar.dateLabel(h.date),
            startMs: h.startMs,
          };
          holidayNotices.set(key, rec);
        }
        rec.market = h.market;
        rec.name = h.name;
        rec.dateLabel = marketCalendar.dateLabel(h.date);
        if (!rec.headsUp && h.startMs > nowMs && h.startMs - nowMs <= 36 * 60 * 60 * 1000) {
          try {
            await discord.sendHolidayNotice({ ...rec, stage: "heads-up" });
            rec.headsUp = nowMs;
          } catch (err) {
            discordErrors.push(err.message);
          }
        }
        if (!rec.closed && nowMs >= h.startMs && nowMs < h.endMs) {
          try {
            await discord.sendHolidayNotice({ ...rec, stage: "closed" });
            rec.closed = nowMs;
          } catch (err) {
            discordErrors.push(err.message);
          }
        }
      }
      for (const rec of holidayNotices.values()) {
        if (!rec.closed || rec.reopened) continue;
        if (nowMs < (rec.startMs || 0) + 86400000) continue;
        if (!marketCalendar.isOpen(rec.symbol, nowDate)) continue;
        try {
          await discord.sendHolidayNotice({ ...rec, stage: "reopen" });
          rec.reopened = nowMs;
        } catch (err) {
          discordErrors.push(err.message);
        }
      }
    }

    let sent = 0;
    for (const alert of alertsReady ? fired : []) {
      if (sent >= 3) break;
      if (hoursBlocked(alert.symbol)) continue;
      if (edgePaused(alert.symbol)) continue;
      if (labPausedForAlerts(alert.symbol)) continue;
      if (alertMarketClosed(alert.symbol)) continue;
      if ((await brainVerdict(alert.symbol, "zone touch", alert.side)).blocked) continue;
      if (correlatedRecently(alert.symbol)) continue;
      try {
        await discord.sendZoneAlert({ ...alert, linked: linkedMarketsFor(alert.symbol) });
        lastAlertAt.set(alert.symbol, Date.now());
        sent++;
      } catch (err) {
        discordErrors.push(err.message);
      }
    }

    // Approach warnings stay inside the app only. Nothing that says price is
    // approaching a setup is posted to Discord: the signals channel carries
    // real tradable signal entries only.

    if (alertsReady && settings.getIvbAlerts()) {
      for (const [symbol, result] of Object.entries(ivbState)) {
        if (!result || !result.side) continue;
        if (hoursBlocked(symbol)) continue;
        if (edgePaused(symbol)) continue;
        if (labPausedForAlerts(symbol)) continue;
        if (alertMarketClosed(symbol)) continue;
        const key = `${symbol}|${result.day}|${result.side}`;
        if (ivbSent.has(key)) continue;
        try {
          await discord.sendIvb({ symbol, ...result });
          ivbSent.add(key);
        } catch (err) {
          discordErrors.push(err.message);
        }
      }
    }

    if (alertsReady && newlyBroken.length) {
      for (const info of newlyBroken) {
        if (hoursBlocked(info.symbol)) continue;
        if (labPausedForAlerts(info.symbol) || alertMarketClosed(info.symbol)) continue;
        try {
          await discord.sendZoneBroken(info);
        } catch (err) {
          discordErrors.push(err.message);
        }
      }
    }

    if (alertsReady && guard.stop && guardSentDay !== guard.state.day) {
      try {
        await discord.sendDailyGuard(guard);
        guardSentDay = guard.state.day;
      } catch (err) {
        discordErrors.push(err.message);
      }
    }

    if (alertsReady && watcherGapMinutes) {
      try {
        await discord.sendWatcherGap(watcherGapMinutes, {
          from: watcherGapFrom,
          to: watcherGapTo,
        });
      } catch (err) {
        discordErrors.push(err.message);
      }
    }

    if (alertsReady && settings.getSignalAlerts()) {
      for (const { signal, gate } of [...approvedSignals, ...overrideSignals]) {
        if (labPausedForAlerts(signal.symbol)) continue;
        if (alertMarketClosed(signal.symbol)) continue;
        try {
          // What the broker was charging at the moment of the signal: a trade has
          // to clear this before it makes a penny.
          const spreadNow = costsMod.spreadInfo(signal.symbol, settings.getExecConfig(), executor.liveSpreads());
        await discord.sendSignal({ ...signal, spread: spreadNow, linked: linkedMarketsFor(signal.symbol) });
          lastAlertAt.set(signal.symbol, Date.now());
          journal.record(signal, {
            status: "sent",
            regime: gate.condition,
            newsNear: Boolean(blackout && blackout.active),
          });
        } catch (err) {
          discordErrors.push(err.message);
        }
      }
    }

    if (newsReady && settings.getDiscordNews()) {
      // Event alerts: one message per event, with forecast, previous, wait time,
      // the markets it can move and one plain line for each. Open trade impact
      // goes first when there is an open position.
      const freshEvents = newsAlertEvents.filter((e) => {
        const sentAt = announcedNews.get(`${e.title}|${e.date}`);
        return !sentAt || Date.now() - sentAt > 6 * 60 * 60 * 1000;
      });
      for (const e of freshEvents) {
        try {
          await discord.sendNewsEvent(e, {
            markets: e.markets,
            big: e.bigEvent,
            openTradeLines: newsevents.openTradeLines(openPositions, e),
          });
          announcedNews.set(`${e.title}|${e.date}`, Date.now());
        } catch (err) {
          discordErrors.push(err.message);
        }
      }

      // 15-minute follow-up for big releases that were alerted. Only an idea
      // when the 15m trend agrees with the news and price really moved.
      const dueFollowups = newsRecentEvents.filter((e) => {
        if (!e.bigEvent) return false;
        if (e.minutesUntil > -15 || e.minutesUntil < -180) return false;
        const key = `${e.title}|${e.date}`;
        return announcedNews.has(key) && !newsFollowups.has(key);
      });
      if (dueFollowups.length) {
        const barsBySymbol = {};
        const priceMap = Object.fromEntries(priceBySymbol);
        for (const inst of market.instrumentList()) {
          if (!newsevents.MARKETS.some((m) => m.symbol === inst.symbol)) continue;
          try {
            barsBySymbol[inst.symbol] = await candlesMod.getCandles(inst.candleSymbol, "15m", "5d");
          } catch {}
        }
        for (const e of dueFollowups) {
          const key = `${e.title}|${e.date}`;
          const result = newsevents.followUp({ event: e, barsBySymbol, prices: priceMap, now: Date.now() });
          try {
            await discord.sendNewsFollowUp(result, {
              openTradeLines: newsevents.openTradeLines(openPositions, e, result.surprise),
            });
            newsFollowups.set(key, Date.now());
            if (result.outcome === "idea" && result.openIdea) {
              activeIdeas.set(key, {
                id: key,
                symbol: result.symbol,
                side: result.side,
                proof: result.proof,
                wrong: result.wrong,
                eventTitle: e.title,
                createdAt: Date.now(),
                expiresAt: Date.now() + 4 * 60 * 60 * 1000,
              });
            }
          } catch (err) {
            discordErrors.push(err.message);
          }
        }
      }

      // Watch live suggestions: cancel when the wrong level is hit first.
      const nowMsIdeas = Date.now();
      for (const [id, idea] of [...activeIdeas.entries()]) {
        if (nowMsIdeas > idea.expiresAt) {
          activeIdeas.delete(id);
          continue;
        }
        const price = Number(priceBySymbol.get(idea.symbol));
        if (!Number.isFinite(price)) continue;
        const proved = idea.side === "BUY" ? price >= idea.proof : price <= idea.proof;
        if (proved) {
          activeIdeas.delete(id);
          continue;
        }
        const wrongHit = idea.side === "BUY" ? price <= idea.wrong : price >= idea.wrong;
        if (!wrongHit) continue;
        try {
          await discord.sendNewsIdeaOff(idea, price);
          activeIdeas.delete(id);
        } catch (err) {
          discordErrors.push(err.message);
        }
      }
    }

    for (const result of alertsReady ? tracked.resolved : []) {
      try {
        result.spread = costsMod.spreadInfo(result.symbol, settings.getExecConfig(), executor.liveSpreads());
        await discord.sendSignalResult(result);
      } catch (err) {
        discordErrors.push(err.message);
      }
    }

    // Daily recap, due from 21:00 UTC: always sent, unlike the old conditional
    // digest, because "nothing happened and here is why" is the useful answer at
    // the end of a day. The digest endpoint stays for previewing its content.
    //
    // It needs a cycle with real prices behind it. A cold start can produce a
    // cycle with no quotes and no zones, and a recap built from that would say
    // "0 markets · 0 zones" for a day the app spent watching ten of them — and
    // then mark itself sent, so the day's real recap never went out.
    const recapHasPrices = (quotes || []).some((q) => Number.isFinite(Number(q.price)));
    if (dailyRecapReady && recapHasPrices && dailyRecapMod.shouldSend(new Date())) {
      try {
        const recapStats = tracker.stats();
        const recapProven = (brainMod.summary().conditions || [])
          .filter((r) => r.champion && r.champion.family)
          .map((r) => r.symbol);
        const recapText = dailyRecapMod.fromApp({
          journal: journal.summary(),
          exec: executor.status(priceBySymbol),
          shadow: shadowMod.status(priceBySymbol),
          history: tracker.load().history,
          openTrades: recapStats.open,
          proven: recapProven,
          live: {
            zones: evaluated,
            nearest,
            brokenZones: newlyBroken,
            quotes,
            feed: { stale: Boolean(feed && feed.stale && feed.stale.length) },
          },
        });
        dailyRecapMod.markSent();
        await discord.post({ content: recapText }, "daily");
      } catch (err) {
        dailyRecapMod.markSent();
        console.error("daily recap:", err.message);
      }
    }

    // Weekly paper review: the fills against the promise, from Monday 08:00 UTC.
    if (discord.channelConfigured("recap") && !quietNow && paperReviewMod.shouldSend(new Date())) {
      try {
        const review = paperReviewMod.buildReview({
          exec: executor.status(priceBySymbol),
          brain: brainMod.summary(),
        });
        paperReviewMod.markSent();
        if (review.ready) await discord.post({ content: review.text }, "recap");
      } catch (err) {
        paperReviewMod.markSent();
        console.error("paper review:", err.message);
      }
    }

    // Weekly recap, due from Monday 08:00 UTC and sent once per week.
    // Marked as sent even when there is nothing to report, so a quiet week
    // does not produce an empty message and does not re-check all week.
    if (recapReady && recapMod.shouldSend(new Date())) {
      try {
        const recap = recapMod.buildRecap(tracker.load().history);
        if (recap.total > 0) await discord.sendWeeklyRecap(recap);
        recapMod.markSent();
      } catch (err) {
        discordErrors.push(err.message);
      }
    }

    if (newsReady && settings.getSessionAlerts() && sessionEventsToSend.length) {
      for (const ev of sessionEventsToSend) {
        const key = `${ev.name}|${ev.type}|${new Date(ev.at).toISOString().slice(0, 13)}`;
        const sentAt = announcedSessions.get(key);
        if (sentAt && Date.now() - sentAt < 2 * 60 * 60 * 1000) continue;
        try {
          await discord.sendSessionEvent(ev);
          announcedSessions.set(key, Date.now());
        } catch (err) {
          discordErrors.push(err.message);
        }
      }
    }

    // Health pass runs last, so it sees any delivery failure from this cycle.
    try {
      const healthResult = healthMod.observe({
        feed: { marketOpen: feed.marketOpen, checked: feed.checked, stale: feed.stale.length },
        discord: { configured: discord.configured(), failures: discordErrors.length > 0 ? 1 : 0 },
      });

      for (const action of healthResult.actions) {
        const minutes = action.since ? Math.max(1, Math.round((Date.now() - action.since) / 60000)) : 1;
        try {
          if (action.state === "bad" && action.component === "feed") {
            await discord.sendFeedStale(feed.stale, feed.staleMinutes);
          } else if (action.state === "bad") {
            await discord.sendHealthAlert(action.component, "");
          } else if (action.state === "recovered") {
            await discord.sendHealthRecovered(action.component, minutes);
          }
        } catch (err) {
          discordErrors.push(err.message);
          healthMod.markUndelivered(action.component);
        }
      }
    } catch (err) {
      console.error("health:", err.message);
    }
  }

  // Delivery is over. Bookkeeping and orders are the app's own work, so they
  // run whether or not Discord is configured, and whether or not a message got
  // through: an alert the webhook rejected must not silently cancel a trade.
  if (tracked.resolved && tracked.resolved.length) {
    journal.resolve(tracked.resolved);
    botNotes.results(tracked.resolved);
  }

  try {
    // A real broker closes stops and targets itself, so ask it before assuming
    // the position is still there. Paper resolves its own stops; the terminal
    // through the bridge and the REST API both report what they still hold.
    const execMode = settings.getExecConfig().mode;
    if (execMode === "direct" || execMode === "bridge") {
      const reconciled = await executor.reconcile(priceBySymbol);
      for (const done of reconciled.closed) {
        console.log(
          `executor: ${done.symbol} ${done.side} closed at broker ${done.outcome} ${done.pnl}` +
            `${done.exitSource === "broker-deal" ? ` at ${done.exit} (${done.brokerDeal && done.brokerDeal.reason})` : " on a quote"}`
        );
      }
      if (reconciled.error) console.error(`executor: could not reconcile — ${reconciled.error}`);
    }
    const executed = executor.mark(priceBySymbol);
    for (const done of executed.closed) {
      console.log(
        `executor: ${done.symbol} ${done.side} closed ${done.outcome} ${done.pnl}${done.marginCall ? " (margin call)" : ""}`
      );
    }
    // On a real account the stop that matters is the broker's, so the ladder is
    // walked against the positions the broker holds. Paper does this inside
    // mark(); every other mode needs the broker to confirm the new stop.
    const trailed = await executor.trailStops(priceBySymbol);
    for (const step of trailed.moved) {
      console.log(
        `executor: ${step.symbol} ${step.side} stop -> ${step.stop} (${step.protectsR}R protected)`
      );
    }
    for (const fail of trailed.errors) {
      console.error(`executor: could not move the ${fail.symbol} stop — ${fail.reason}`);
    }
    // Live daily rules: the gold break-even move, trailing stops behind the
    // best close, the rule time exits and the NASDAQ momentum-flip exit.
    const dailyManaged = await executor.manageDailyRules(priceBySymbol, dailyBySymbol);
    for (const step of dailyManaged.moved) {
      const action = step.closed
        ? step.closed === "time-exit"
          ? "time exit"
          : step.closed
        : `stop -> ${step.stop}${step.breakEven ? " (break-even)" : ""}`;
      console.log(
        `daily rule: ${step.symbol} ${step.side} ${action}${step.rule ? ` (${step.rule})` : ""}`
      );
    }
    for (const fail of dailyManaged.errors) {
      console.error(`daily rule: ${fail.symbol} — ${fail.reason}`);
    }
  } catch (err) {
    console.error("executor mark:", err.message);
  }

  // Demo-only gold rules place real orders on the Exness demo account through
  // the same executor / TickerAll path as the live rules. They never touch the
  // live rule definitions, the live daily-rule engine or Discord. A failure
  // here must never affect the live watcher or live orders.
  try {
    const goldInst = instruments.find((i) => i.symbol === "XAUUSD");
    if (goldInst) {
      const demoBars15m = await candlesMod.getCandles(goldInst.candleSymbol, "15m", "1y");
      await demoTradersMod.cycle({ bars: demoBars15m, priceBySymbol, now: Date.now() });
    }
  } catch (err) {
    console.error("demo-traders:", err.message);
  }

  // Auto-trading. The executor re-checks the brain gate itself, so a signal
  // reaching it by any path still cannot bypass "is there a proven rule now".
  if (settings.getExecConfig().enabled) {
    // Daily-rule bars refused MARKET_CLOSED get one retry at the next Exness
    // open. Nothing is posted to Discord here; the bar's signal already went.
    for (const pending of marketClosedRetry.dueEntries(dailyClosedRetries, Date.now())) {
      try {
        const placed = await executor.place(pending.signal, priceBySymbol);
        if (placed.ok) {
          console.log(
            `daily rule: MARKET_CLOSED retry at open ${pending.openAt} placed ${pending.symbol} ${pending.signal.side} ${placed.order.lots} lots (refused ${pending.refusedAt}, retried ${new Date().toISOString()})`
          );
        } else {
          console.log(
            `daily rule: MARKET_CLOSED retry at open ${pending.openAt} refused ${pending.symbol} at ${new Date().toISOString()}: ${placed.reason} (refused ${pending.refusedAt})`
          );
        }
      } catch (err) {
        console.error(`daily rule: MARKET_CLOSED retry ${pending.symbol}:`, err.message);
      }
    }
    for (const { signal, gate } of approvedSignals) {
      try {
        const orderSignal = {
          ...signal,
          gate: {
            blocked: false,
            condition: gate.condition,
            verdict: (gate.verdict && gate.verdict.champion) || null,
          },
        };
        const placed = await executor.place(orderSignal, priceBySymbol);
        if (placed.ok) {
          console.log(
            `executor: ${placed.mode} ${signal.symbol} ${signal.side} ${placed.order.lots} lots (risk ${placed.order.riskPct}%)`
          );
        } else {
          console.log(`executor: skipped ${signal.symbol} — ${placed.reason}`);
          if (signal.source === "daily-rule" && marketClosedRetry.isMarketClosedRefusal(placed.reason)) {
            const nowMs = Date.now();
            const nowDate = new Date(nowMs);
            const st = marketCalendar.status(signal.symbol, nowDate);
            let nextOpenMs = null;
            let openedAtMs = null;
            if (st.open) {
              const opened = marketCalendar.sessionOpenedAt(signal.symbol, nowDate);
              if (opened != null && nowMs - opened <= marketClosedRetry.RETRY_WINDOW_MS) {
                nextOpenMs = nowMs;
                openedAtMs = opened;
              } else {
                const next = marketCalendar.nextOpen(signal.symbol, nowDate);
                nextOpenMs = next ? next.getTime() : null;
              }
            } else {
              const next = marketCalendar.nextOpen(signal.symbol, nowDate);
              nextOpenMs = next ? next.getTime() : null;
            }
            const pending = marketClosedRetry.planRetry({
              symbol: signal.symbol,
              signal: orderSignal,
              refusedAtMs: nowMs,
              nextOpenMs,
              openedAtMs,
            });
            if (pending && !dailyClosedRetries.has(pending.key)) {
              dailyClosedRetries.set(pending.key, pending);
              persistState();
              console.log(
                `daily rule: ${signal.symbol} order refused MARKET_CLOSED at ${nowDate.toISOString()}; retry once at open ${pending.openAt}`
              );
            } else if (!pending) {
              console.log(
                `daily rule: ${signal.symbol} order refused MARKET_CLOSED at ${nowDate.toISOString()}; no retry (next open ${nextOpenMs ? new Date(nextOpenMs).toISOString() : "unknown"} is too far away)`
              );
            }
          }
        }
      } catch (err) {
        console.error("executor:", err.message);
      }
    }
  }

  // The shadow book: what the gate's refusals would have been worth. It cannot
  // place an order or affect the live account, so a failure here must never
  // break the cycle.
  try {
    shadowMod.cycle([...gateHeldSignals, ...newsHeldSignals], priceBySymbol);
  } catch (err) {
    console.error("shadow book:", err.message);
  }

  // Why each market is quiet, in the order the gates run. This is a reading of
  // the stored state, not a decision: nothing here can approve or refuse a
  // trade. The three gates that need a setup in hand (confirmation, thin stop,
  // learner mute) are named on the card but cannot be judged here.
  const staleSymbols = new Set(((feed && feed.stale) || []).map((s) => s.symbol));
  const brainBySymbol = new Map(brainRows.map((row) => [row.symbol, row]));
  const correlationOn = settings.getCorrelationEnabled();
  const lockRows = instruments.map((inst) => {
    const clock = (() => {
      const st = marketCalendar.status(inst.symbol, new Date());
      if (!st.open) return { allowed: false, reason: st.reason };
      const gate = marketclock.check({ lastMarketUpdate: tickBySymbol.get(inst.symbol), symbol: inst.symbol });
      return { allowed: gate.allowed, reason: gate.reason };
    })();
    const labRow = labSummary.results[inst.symbol] || null;
    const dailyRule = Boolean(liveRuleFor(inst.symbol).daily);
    const brainRow = brainBySymbol.get(inst.symbol) || null;
    const group = correlationOn
      ? correlationGroups().find((g) => g.includes(inst.symbol))
      : null;
    const partner = group
      ? group.find(
          (s) =>
            s !== inst.symbol &&
            Date.now() - (lastAlertAt.get(s) || 0) < CORRELATION_WINDOW_MS
        )
      : null;
    const sinceSignal = Date.now() - (lastSignalSentAt.get(inst.symbol) || 0);
    return {
      symbol: inst.symbol,
      label: inst.label,
      marketOpen: clock.allowed,
      marketReason: clock.reason,
      feedStale: staleSymbols.has(inst.symbol),
      feedDetail: "the provider has stopped sending new prices",
      newsActive: Boolean(blackout && blackout.active),
      newsDetail: `news blackout: ${
        ((blackout && blackout.events && blackout.events[0]) || {}).title ||
        "high-impact event"
      }`,
      guardStop: Boolean(guard && guard.stop),
      guardReason: (guard && guard.reason) || "daily loss limit",
      labTradable: labRow ? labRow.tradable === true : null,
      labVerdict: labRow ? labRow.verdict : "not tested yet",
      dailyRule,
      // A daily-rule market is never paused by the old zone-lab test or the
      // exploration lane; its own live rule trades it.
      edgePause: dailyRule ? null : edgePauses.get(inst.symbol) || null,
      unproven: unprovenMarkets.has(inst.symbol),
      // Neither a lab "no edge" nor a missing champion is silence while the
      // exploration budget is open: the card and the digest both need to say
      // the market can still take one small evidence trade. A paused lane is
      // the exception, and it travels with its reason.
      exploreAvailable: exploreAllowed(inst.symbol),
      exploreBrake: dailyRule ? null : brakeFor(inst.symbol),
      correlatedWith: partner || null,
      brainGateOn,
      brainCondition: brainRow ? brainRow.condition : null,
      brainChampion: brainRow ? brainRow.champion : null,
      brainAdjacent: brainRow ? brainRow.adjacent : null,
      chopHeld: chopSymbols.has(inst.symbol) && !chopProven.has(inst.symbol),
      cooldownMinutes:
        sinceSignal < SIGNAL_COOLDOWN_MS ? Math.max(1, Math.round(sinceSignal / 60000)) : null,
    };
  });
  const lockSummary = locksMod.explain(lockRows);

  // The daily gate digest: one message naming every market and the gates that
  // are holding it. Built from the same lock summary the card shows, so the two
  // can never describe the day differently. Sent after the recap, once a day;
  // a failed send is marked done so a broken webhook cannot become one retry
  // every ten seconds until midnight.
  if (
    discord.configured() &&
    discord.channelConfigured("daily") &&
    !quietNow &&
    gateDigestMod.shouldSend(new Date())
  ) {
    gateDigestMod.markSent();
    try {
      const digest = gateDigestMod.buildGateDigest({ locks: lockSummary });
      for (const content of digest.messages) await discord.post({ content }, "daily");
    } catch (err) {
      console.error("gate digest:", err.message);
    }
  }

  snapshot = {
    ok: true,
    checkedAt: new Date().toISOString(),
    intervalMs: WATCH_INTERVAL_MS,
    provider: fullInfo(),
    quotes,
    zones: evaluated,
    manualZoneCount: manualZones.length,
    autoZoneCount: Object.values(autoBySymbol).flat().length,
    autoErrors,
    nearest,
    signals,
    approachWarnings,
    resourcesRestored: stateRestored,
    signalStats,
    trading,
    demoWindow: demo,
    rules: liveRulesSummary(),
    changes,
    blackout,
    guard,
    blockReason,
    levels: levelMaps,
    ivb: ivbState,
    brokenZones: newlyBroken,
    watcherGapMinutes,
    watcherGapFrom,
    watcherGapTo,
    resolvedSignals: tracked.resolved,
    fired,
    alerts: zonesStore.loadAlerts().slice(-40).reverse(),
    newsRisk: Boolean(newsSummary && newsSummary.newsRisk),
    newsRiskEvents,
    sessions: sessionsMod.getSessionStates(new Date()),
    sessionEvents: sessionEventsToSend,
    newsIdeas: [...activeIdeas.values()],
    discordErrors,
    marketOpen: sessionsMod.marketState(new Date()),
    alertsHeldByHours: hoursHeldSnapshot,
    locks: lockSummary,
    alertsHeldByBrain: brainHeldSnapshot,
    feed: { stale: feedSnapshotStale, checked: feedSnapshotChecked, staleMinutes: feedwatch.STALE_MINUTES },
    deliveries: discord.getDeliveries().slice(0, 10),
  };
  persistState();
  snapshotAt = Date.now();
  return snapshot;
}

function runWatchCycle() {
  if (inFlight) return inFlight;
  // A new cycle starts with a clean read cache: settings are held until their
  // next write, but brain/lab/signals are re-read from the folder once here
  // rather than once per caller.
  cycleCache.tick();
  inFlight = buildSnapshot().finally(() => {
    inFlight = null;
    // The app keeps testing itself in the background, one market at a time.
    labMod.maybeRun(market.instrumentList()).catch(() => {});
    // A finished measurement is worth a word from the bot that ran it: it is
    // the one moment the app has something new to say about a market.
    brainMod
      .maybeRun(market.instrumentList())
      .then((result) => {
        if (result) botNotes.measured(result, {
          trades: brainMod.MIN_TRADES,
          expectancy: brainMod.MIN_EXPECTANCY,
          tStat: brainMod.MIN_TSTAT,
          folds: brainMod.MIN_GOOD_FOLDS,
        });
      })
      .catch(() => {});
    // And keeps the Exness balance fresh, if the bridge is set up.
    executor.maybeSyncAccount().catch(() => {});
  });
  return inFlight;
}

async function getSnapshot({ maxAgeMs = 3000 } = {}) {
  if (snapshot && Date.now() - snapshotAt < maxAgeMs) return snapshot;
  try {
    return await runWatchCycle();
  } catch (err) {
    if (snapshot) return snapshot;
    return { ok: false, error: err.message, quotes: [], zones: [], signals: [], alerts: [], fired: [] };
  }
}

/* ------------------------------------------------------------------ *
 * Routes
 * ------------------------------------------------------------------ */

app.get("/api/health", (_req, res) =>
  res.json({
    ok: true,
    version: "4.0.0",
    build: BUILD_ID,
    state: stateDirMod.status(),
    ...fullInfo(),
    tickerallFeed: tickerallBroker.feedStatus(),
    atlaasFeed: atlaasBroker.feedStatus(),
    eaBridge: { configured: eabridge.configured(), online: eabridge.online() },
  })
);
app.get("/api/instruments", (_req, res) => res.json({ ok: true, ...fullInfo() }));

/** Public live rules, including the approved NASDAQ 0.05-lot order size. */
app.get("/api/rules", (_req, res) => {
  res.json({ ok: true, ...liveRulesSummary() });
});

/**
 * What this run has asked of the state folder, per file. Read-only, unauthenticated
 * like /api/health, and honest about its window: the counters start at boot, so a
 * redeploy resets them. `skipped` counts the saves atomicWrite.js found to be
 * unchanged and did not perform.
 */
app.get("/api/state-io", (_req, res) => res.json({ ok: true, ...stateIO.summary() }));

// Which candle feed each market actually read last, and which feed served its
// live price. Public and secret-free, because the readout is only useful if it
// can be seen without a password.
app.get("/api/candle-feeds", (_req, res) => {
  const entryTimeframe = timeframes.entry();
  const now = new Date();
  const feeds = market.instrumentList().map((inst) => {
    const quote = market.quoteInfo(inst.symbol);
    const calendar = marketCalendar.status(inst.symbol, now);
    return {
      symbol: inst.symbol,
      label: inst.label,
      candleSymbol: inst.candleSymbol,
      ...candlesMod.feedInfo(inst.candleSymbol, entryTimeframe),
      // The quote feed only knows its own breaks. Combine it with the market
      // calendar so a weekend or holiday is never reported as open here.
      quote: {
        ...quote,
        marketClosed: Boolean(quote.marketClosed) || !calendar.open,
        calendarClosed: !calendar.open,
        calendarReason: calendar.reason || null,
      },
    };
  });
  res.json({ ok: true, entryTimeframe, feeds });
});

app.get("/api/watch", async (_req, res) => {
  try {
    res.json(await getSnapshot());
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.get("/api/signals", async (_req, res) => {
  const snap = await getSnapshot();
  res.json({ ok: true, signals: snap.signals || [], checkedAt: snap.checkedAt });
});

app.get("/api/signal-results", (_req, res) => {
  res.json({ ok: true, ...tracker.stats() });
});

// Silent forward logger for gold v1 (Round N). Read-only; its own file is
// shadow-v1.json and it never mixes with signals.json or the live journal.
app.get("/api/shadow-v1", (_req, res) => {
  try {
    res.json({ ok: true, ...shadowV1Mod.status() });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// Read-only forward shadow run for the Round 44/45 4h gold trailing pullback
// rule. Its own file is shadow-r45.json; it never mixes with signals or the
// live journal, and nothing here can place an order or post to Discord.
app.get("/api/shadow-r45", (_req, res) => {
  try {
    res.json({ ok: true, ...shadowR45Mod.status() });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// Compatibility endpoint for the demo-only gold same-day rule. It now reports
// the real Exness demo order state (the old shadow logger is retired).
app.get("/api/shadow-gold-strong-day", (_req, res) => {
  try {
    res.json({ ok: true, demoOnly: true, placesOrders: true, ...demoTradersMod.statusFor(demoTradersMod.STRONG_ID) });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// Demo-only rules and their fixed lab record, kept separate from /api/rules.
app.get("/api/demo-rules", (_req, res) => {
  try {
    res.json({
      ok: true,
      demoOnly: true,
      liveRulesChanged: false,
      filterSettings: settings.getDemoRuleSettings(),
      rules: demoRulesMod.list().map((rule) => ({
        ...rule,
        demo: demoTradersMod.statusFor(rule.id),
      })),
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.get("/api/demo-rules/:id", (req, res) => {
  try {
    const rule = demoRulesMod.list().find((r) => r.id === req.params.id);
    if (!rule) return res.status(404).json({ ok: false, error: "unknown demo rule" });
    res.json({ ok: true, demoOnly: true, ...rule, demo: demoTradersMod.statusFor(rule.id) });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post("/api/demo-rules/settings", (req, res) => {
  try {
    const next = settings.setDemoRuleSettings(req.body || {});
    res.json({ ok: true, filterSettings: next });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

/** Compact live state handed to the model — numbers come from here, never invented. */
function condense(snap) {
  if (!snap) return {};
  return {
    checkedAt: snap.checkedAt,
    quotes: (snap.quotes || []).map((q) => ({ symbol: q.symbol, price: q.price })),
    zones: (snap.zones || []).slice(0, 18).map((z) => ({
      symbol: z.symbol,
      type: z.type,
      state: z.state,
      low: z.low,
      high: z.high,
      distance: z.distance,
    })),
    signals: (snap.signals || []).map((s) => ({
      symbol: s.symbol,
      side: s.side,
      entry: s.entry,
      stop: s.stop,
      target: s.target,
    })),
    guard: snap.guard,
    blackout: snap.blackout,
    marketOpen: snap.marketOpen,
    feed: snap.feed,
    labGate: labMod.summary().gate,
    brainGate: settings.getBrainGate(),
    alertOnlyWhenOpen: settings.getAlertOnlyWhenOpen(),
    unprovenMarkets: settings.getUnprovenMarkets(),
    // Why a market is or is not prompting right now: the proven rule for its
    // current condition, or null when the brain has nothing for it.
    brain: (brainMod.summary().conditions || []).map((c) => ({
      symbol: c.symbol,
      condition: c.condition,
      proven: c.champion ? c.champion.name : null,
    })),
    quietHours: settings.getQuietHours(),
    signalStats: snap.signalStats,
  };
}

app.get("/api/ai/status", (_req, res) => res.json({ ok: true, ...aiMod.status() }));

/* ---- gold-candle AI race, run in the app with the server AI key ---- */
const goldRaceState = {
  running: false,
  startedAt: null,
  finishedAt: null,
  error: null,
  progress: [],
  result: null,
};

function goldRaceSummary(result) {
  if (!result) return null;
  const models = {};
  for (const [id, model] of Object.entries(result.models || {})) {
    const { trades, ...rest } = model;
    models[id] = rest;
  }
  return { ...result, models };
}

function goldRaceStatus() {
  return {
    ok: true,
    running: goldRaceState.running,
    startedAt: goldRaceState.startedAt,
    finishedAt: goldRaceState.finishedAt,
    error: goldRaceState.error,
    progress: goldRaceState.progress.slice(-30),
    result: goldRaceSummary(goldRaceState.result),
  };
}

app.get("/api/ai/race-gold", (_req, res) => res.json(goldRaceStatus()));

app.post("/api/ai/race-gold", (_req, res) => {
  if (goldRaceState.running) return res.json({ ...goldRaceStatus(), alreadyRunning: true });
  const creds = aiMod.serverCredentials();
  if (!creds.apiKey) {
    return res.status(400).json({
      ok: false,
      error: "No AI key is configured on the server. Set AI_API_KEY in the app environment first.",
    });
  }
  goldRaceState.running = true;
  goldRaceState.startedAt = new Date().toISOString();
  goldRaceState.finishedAt = null;
  goldRaceState.error = null;
  goldRaceState.progress = [];
  goldRaceState.result = null;
  aiRaceMod
    .runRace({
      key: creds.apiKey,
      baseUrl: creds.baseUrl,
      outPath: stateDirMod.file("ai-race-gold.results.json"),
      log: (line) => {
        goldRaceState.progress.push(line);
        if (goldRaceState.progress.length > 200) goldRaceState.progress.shift();
      },
    })
    .then((result) => {
      goldRaceState.result = result;
    })
    .catch((err) => {
      goldRaceState.error = aiRaceMod.redact(err.message, creds.apiKey);
    })
    .finally(() => {
      goldRaceState.running = false;
      goldRaceState.finishedAt = new Date().toISOString();
    });
  res.json({ ...goldRaceStatus(), started: true });
});

app.post("/api/ai/config", (req, res) => {
  try {
    const body = req.body || {};
    settings.setAiConfig({
      apiKey: body.apiKey,
      baseUrl: body.baseUrl,
      model: body.model,
      inferwayKey: body.inferwayKey,
      malibuKey: body.malibuKey,
      provider: body.provider,
    });
    res.json({ ok: true, ...aiMod.status() });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post("/api/ai/clear", (req, res) => {
  const body = req.body || {};
  settings.clearAiConfig(body.provider);
  aiMod.resetConversation();
  res.json({ ok: true, ...aiMod.status() });
});

/** One line per AI failure in the host logs, so a stuck or busy assistant is visible. */
function logAiError(route, err) {
  const kind = err.rateLimited ? "rate limited" : err.providerStatus || err.status || "error";
  console.error(`[ai] ${route} failed (${kind}): ${String(err.message || "").slice(0, 300)}`);
}

app.post("/api/ai/test", async (_req, res) => {
  try {
    const result = await aiMod.testConnection();
    res.json({ ok: true, ...result });
  } catch (err) {
    logAiError("test", err);
    res.status(err.status || 500).json({ ok: false, error: err.message });
  }
});

app.post("/api/ai/ask", async (req, res) => {
  try {
    const question = String((req.body && req.body.question) || "").trim();
    if (!question) return res.status(400).json({ ok: false, error: "Ask a question first" });
    const snap = await getSnapshot();
    const result = await aiMod.ask(question, condense(snap));
    res.json({ ok: true, ...result });
  } catch (err) {
    logAiError("ask", err);
    res.status(err.status || 500).json({ ok: false, error: err.message });
  }
});

app.post("/api/ai/agent", async (req, res) => {
  try {
    const name = String((req.body && req.body.agent) || "briefing");
    const snap = await getSnapshot();
    const result = await aiMod.runAgent(name, condense(snap));
    res.json({ ok: true, ...result });
  } catch (err) {
    logAiError("agent", err);
    res.status(err.status || 500).json({ ok: false, error: err.message });
  }
});

app.get("/api/levels", async (_req, res) => {
  try {
    const snap = await getSnapshot();
    res.json({ ok: true, levels: snap.levels || {}, prices: snap.quotes || [] });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.get("/api/lab", (_req, res) => res.json({ ok: true, ...labMod.summary() }));

/** Which strategy has proven itself, in which market condition. */
app.get("/api/brain", (_req, res) => res.json({ ok: true, ...brainMod.summary() }));

/** Every measured cell, gross and net of costs. Read-only, like /api/brain. */
app.get("/api/brain/cells", (req, res) => {
  res.json({ ok: true, ...brainMod.cellReport(req.query.symbol) });
});

/* --------------------------- auto-trading --------------------------- */

const priceMapNow = () => {
  const map = new Map();
  const quotes = (snapshot && snapshot.quotes) || [];
  for (const q of quotes) if (q && q.symbol) map.set(q.symbol, q.price);
  return map;
};

/** Never hand a secret back to the browser, even on the same-origin UI. */
function publicExecConfig(config) {
  return {
    ...config,
    bridgeSecret: "",
    tv: { ...(config.tv || {}), secret: "" },
    ea: { ...(config.ea || {}), token: "" },
    // Broker credentials are the account. They go in, they never come back out.
    direct: {
      ...(config.direct || {}),
      token: "",
      clientSecret: "",
      refreshToken: "",
      brokerPassword: "",
    },
  };
}

/*
 * The money strip on the Watch tab. /api/exec needs the dashboard password, so
 * the public dashboard gets the totals only: no exec config, no bridge hint, no
 * account login, and nothing here can place or close an order. Keeping the
 * numbers public means the paper account is visible without unlocking anything.
 */
app.get("/api/money", (_req, res) => {
  const prices = priceMapNow();
  const totals = (o) => ({
    enabled: Boolean(o.enabled),
    mode: o.mode || "paper",
    demoWindow: o.demoWindow || null,
    balance: o.balance == null ? null : o.balance,
    equity: o.equity == null ? null : o.equity,
    dayRealized: Number(o.dayRealized) || 0,
    dayRealizedPct: o.dayRealizedPct == null ? null : o.dayRealizedPct,
    dayClosed: o.dayClosed || 0,
    dayWins: o.dayWins || 0,
    dayLosses: o.dayLosses || 0,
    openCount: o.openCount || 0,
    closedCount: o.closedCount || 0,
    killSwitch: Boolean(o.killSwitch),
    killReason: o.killReason || null,
  });
  const account = executor.status(prices);
  const shadow = shadowMod.status(prices);
  const direct = executor.directBook();
  const exnessOrders = tradeSections.exnessSection(direct, account.account || direct.account);
  // The balance in this strip belongs to the Exness demo account. In direct
  // mode count only orders actually sent there, never old paper rows.
  const accountTotals =
    account.mode === "direct"
      ? {
          ...totals(account),
          balance: exnessOrders.balance != null ? exnessOrders.balance : account.balance,
          equity: exnessOrders.equity != null ? exnessOrders.equity : account.equity,
          dayRealized: exnessOrders.dayRealized,
          dayClosed: exnessOrders.dayClosed,
          dayWins: exnessOrders.dayWins,
          dayLosses: exnessOrders.dayLosses,
          openCount: exnessOrders.openCount,
          closedCount: exnessOrders.count,
          label: tradeSections.EXNESS_LABEL,
          balanceOwner: tradeSections.EXNESS_LABEL,
        }
      : { ...totals(account), label: "Paper account", balanceOwner: "Paper account" };
  res.json({
    ok: true,
    account: accountTotals,
    exnessOrders,
    drawdownGuard: account.drawdownGuard || null,
    orderAttempts: orderAttemptsMod.list(),
    shadow: totals(shadow),
    // Which book is which, so the two balances are never read as one account.
    books: ledgerMod.reconcile({
      tracker: tracker.load(),
      journal: journal.readJournal().entries,
      executor: account,
      shadow,
    }).books,
  });
});

app.get("/api/exec", (_req, res) => {
  res.json({
    ok: true,
    ...executor.status(priceMapNow()),
    shadow: shadowMod.status(priceMapNow()),
    bridgeHint: settings.getExecHint(),
    tvHint: settings.getTvHint(),
    directHint: settings.getDirectHint(),
    brokerHint: settings.getBrokerHint(),
    orderAttempts: orderAttemptsMod.list(),
    config: publicExecConfig(settings.getExecConfig()),
  });
});

app.post("/api/exec/config", (req, res) => {
  const body = req.body || {};
  const config = settings.setExecConfig(body);
  res.json({ ok: true, config: publicExecConfig(config), hint: settings.getExecHint() });
});

app.post("/api/exec/kill", (req, res) => {
  const reason = String((req.body && req.body.reason) || "switched off by hand").slice(0, 200);
  res.json({ ok: true, ...executor.kill(reason) });
});

app.post("/api/exec/revive", (_req, res) => {
  res.json({ ok: true, ...executor.revive() });
});

app.post("/api/exec/test-bridge", async (_req, res) => {
  try {
    res.json(await executor.testBridge());
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

/** Read the real Exness account through the bridge (read-only). */
/** Does the direct broker answer, and for which account? */
app.post("/api/exec/test-broker", async (_req, res) => {
  try {
    res.json(await executor.testBroker());
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

app.post("/api/exec/account", async (_req, res) => {
  try {
    res.json(await executor.syncAccount());
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

/* ------------------------- free EA bridge (MT5) ------------------------- */

/**
 * The EA on the MT5 terminal polls here with x-ea-token. It sends the account,
 * open positions and quotes, and receives the commands the app queued for it.
 * The routes check their own token because they sit outside the dashboard
 * password list on purpose: a terminal has no browser session.
 */
app.post("/api/ea/poll", (req, res) => {
  if (!eabridge.authorized(req)) {
    return res.status(403).json({ ok: false, error: "missing or wrong EA token" });
  }
  try {
    eabridge.ingest(req.body || {});
    const commands = eabridge.drainCommands();
    res.set("Cache-Control", "no-store");
    if (String(req.query.format || "") === "text") {
      // Plain lines keep the MQL5 side small: no JSON parser is needed there.
      const lines = ["OK"];
      for (const cmd of commands) {
        const p = cmd || {};
        if (p.type === "OPEN") {
          lines.push(`CMD|${p.id}|OPEN|${p.symbol}|${p.side}|${p.lots}|${p.sl}|${p.tp}`);
        } else if (p.type === "MODIFY") {
          lines.push(`CMD|${p.id}|MODIFY|${p.ticket}|${p.sl}|${p.tp != null ? p.tp : ""}`);
        } else if (p.type === "CLOSE") {
          lines.push(`CMD|${p.id}|CLOSE|${p.ticket}`);
        }
      }
      res.type("text/plain").send(lines.join("\n"));
      return;
    }
    res.json({
      ok: true,
      serverTime: Date.now(),
      symbols: atlaasBroker.APP_SYMBOLS.map((symbol) => atlaasBroker.symbolBase(symbol)),
      commands,
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post("/api/ea/result", (req, res) => {
  if (!eabridge.authorized(req)) {
    return res.status(403).json({ ok: false, error: "missing or wrong EA token" });
  }
  const body = req.body || {};
  const id = String(body.id || "");
  if (!id) return res.status(400).json({ ok: false, error: "result needs the command id" });
  const accepted = eabridge.finish(id, body);
  res.json({ ok: true, accepted });
});

app.get("/api/ea/status", (req, res) => {
  if (!eabridge.authorized(req)) {
    return res.status(403).json({ ok: false, error: "missing or wrong EA token" });
  }
  res.json({ ok: true, ...eabridge.status(), atlaas: atlaasBroker.feedStatus() });
});

/**
 * cTrader's OAuth round trip, run from the phone.
 *
 * The dashboard sends the browser here, cTrader shows its own consent page, and
 * the one-time code comes back to /callback in this process — no terminal, no
 * pasting, and the client secret never leaves the server. Sign-in codes die
 * after about a minute, which is why the browser is already open on the consent
 * page when the code is issued.
 */
const ctraderStates = new Map();
const CTRADER_STATE_MS = 10 * 60 * 1000;

/** The origin the browser used, so the redirect URI matches what was registered. */
function originOf(req) {
  const proto = String(req.headers["x-forwarded-proto"] || req.protocol || "https").split(",")[0].trim();
  const host = String(req.headers["x-forwarded-host"] || req.headers.host || "").split(",")[0].trim();
  return `${proto}://${host}`;
}

app.get("/api/exec/ctrader/start", (req, res) => {
  const direct = settings.getExecConfig().direct || {};
  const clientId = String(direct.clientId || "").trim();
  const clientSecret = String(direct.clientSecret || "").trim();
  if (!clientId || !clientSecret) {
    res.status(400).json({ ok: false, error: "Save the cTrader client ID and client secret first." });
    return;
  }
  const now = Date.now();
  for (const [key, value] of ctraderStates) if (value.expires < now) ctraderStates.delete(key);
  const redirectUri = `${originOf(req)}/api/exec/ctrader/callback`;
  const state = crypto.randomBytes(16).toString("hex");
  ctraderStates.set(state, { redirectUri, expires: now + CTRADER_STATE_MS });
  res.redirect(ctraderBroker.consentUrl({ clientId, redirectUri, state }));
});

app.get("/api/exec/ctrader/callback", async (req, res) => {
  const back = (params) => res.redirect(`/?${new URLSearchParams(params).toString()}`);
  const { code, state, error } = req.query || {};
  if (error) {
    back({ ctrader: "error", msg: String(error).slice(0, 200) });
    return;
  }
  const known = ctraderStates.get(String(state || ""));
  if (!known) {
    back({ ctrader: "error", msg: "That sign-in expired or did not start here. Press Connect cTrader again." });
    return;
  }
  ctraderStates.delete(String(state));
  if (!code) {
    back({ ctrader: "error", msg: "cTrader came back without a code." });
    return;
  }

  const direct = settings.getExecConfig().direct || {};
  const clientId = String(direct.clientId || "").trim();
  const clientSecret = String(direct.clientSecret || "").trim();
  const tokens = await ctraderBroker.exchangeCode({
    clientId,
    clientSecret,
    redirectUri: known.redirectUri,
    code: String(code),
  });
  if (!tokens.ok) {
    back({ ctrader: "error", msg: tokens.error });
    return;
  }

  // The token endpoint never says which account the token belongs to: that only
  // comes back over the trading socket, so ask each platform in turn.
  let environment = "";
  let accounts = [];
  for (const host of ["practice", "live"]) {
    const found = await ctraderBroker.listAccounts({
      direct: {
        provider: "ctrader",
        clientId,
        clientSecret,
        token: tokens.accessToken,
        refreshToken: tokens.refreshToken,
        environment: host,
      },
    });
    if (found.ok && found.accounts && found.accounts.length) {
      environment = host;
      accounts = found.accounts;
      break;
    }
  }

  if (!accounts.length) {
    // Keep the tokens regardless: they are the awkward part to obtain, and the
    // account id can be typed in once the demo account is sorted out.
    settings.setExecConfig({
      direct: {
        provider: "ctrader",
        environment: "practice",
        clientId,
        clientSecret,
        token: tokens.accessToken,
        refreshToken: tokens.refreshToken,
      },
    });
    back({
      ctrader: "partial",
      msg: "Tokens saved, but no account answered for them. Check the demo account exists, then press Read account.",
    });
    return;
  }

  const chosen = accounts[0];
  const accountId = String(chosen.accountId);
  settings.setExecConfig({
    direct: {
      provider: "ctrader",
      environment,
      clientId,
      clientSecret,
      token: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      accountId,
    },
  });
  back({
    ctrader: "ok",
    account: accountId,
    broker: String(chosen.broker || "cTrader"),
    env: environment === "live" ? "live" : "demo",
    more: accounts.length > 1 ? String(accounts.length) : "",
  });
});

/** Read the account's live spread per market from the bridge. */
app.post("/api/exec/spreads", async (_req, res) => {
  try {
    res.json(await executor.syncSpreads());
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

/**
 * Break-even after broker costs, per market.
 *
 * The stop distance is measured from the app's own closed signals where there
 * are any, then from the signals on the board right now, and only then from an
 * assumption — and the answer says which, because a break-even computed from a
 * guessed stop is a guess too.
 */
/** Recent gold candles for the read-only pre-trade check (15m momentum, 1d average range). */
app.get("/api/gold/candles", async (_req, res) => {
  try {
    const inst = market.instrumentList().find((i) => i.symbol === "XAUUSD");
    if (!inst) return res.json({ ok: false, error: "XAUUSD instrument is not configured" });
    const [intra, daily] = await Promise.all([
      candlesMod.getCandles(inst.candleSymbol, "15m", "5d").catch(() => []),
      candlesMod.getCandles(inst.candleSymbol, "1d", "1mo").catch(() => []),
    ]);
    const slim = (bars) =>
      (Array.isArray(bars) ? bars : []).slice(-120).map((b) => ({
        t: b.t,
        o: b.o,
        h: b.h,
        l: b.l,
        c: b.c,
      }));
    res.json({
      ok: true,
      symbol: "XAUUSD",
      candleSymbol: inst.candleSymbol,
      intraday: { interval: "15m", bars: slim(intra), feed: candlesMod.feedInfo(inst.candleSymbol, "15m") },
      daily: { interval: "1d", bars: slim(daily), feed: candlesMod.feedInfo(inst.candleSymbol, "1d") },
      at: new Date().toISOString(),
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.get("/api/costs/breakeven", (_req, res) => {
  try {
    const config = settings.getExecConfig();
    const spreadState = executor.status(priceMapNow());
    const history = tracker.load().history || [];
    const boardSignals = (snapshot && snapshot.signals) || [];

    const median = (values) => {
      const sorted = values.filter((v) => Number.isFinite(v) && v > 0).sort((a, b) => a - b);
      return sorted.length ? sorted[Math.floor(sorted.length / 2)] : null;
    };

    // Only the markets actually being watched: a break-even for a pair the
    // watcher is not scanning answers a question nobody is asking, and the
    // table is easiest to read as "what this watchlist has to beat".
    const watched = settings.getEnabledMarkets() || {};
    const markets = market.instrumentList()
      .filter((inst) => watched[inst.symbol] !== false)
      .map((inst) => {
      const closedStops = history
        .filter((h) => h.symbol === inst.symbol)
        .map((h) => Math.abs(Number(h.entry) - Number(h.stop)));
      let stopDistance = median(closedStops);
      let stopSource = stopDistance ? `median of ${closedStops.filter((v) => Number.isFinite(v) && v > 0).length} closed signal(s)` : null;

      if (!stopDistance) {
        const liveStops = boardSignals
          .filter((sig) => sig.symbol === inst.symbol)
          .map((sig) => Math.abs(Number(sig.entry) - Number(sig.stop)));
        stopDistance = median(liveStops);
        if (stopDistance) stopSource = "current signal stops";
      }

      if (!stopDistance && costsMod.DEFAULT_STOPS[inst.symbol]) {
        stopDistance = costsMod.DEFAULT_STOPS[inst.symbol];
        stopSource = "assumed default";
      }

      return {
        symbol: inst.symbol,
        label: inst.label,
        valuePerUnit: inst.valuePerPointPerLot,
        stopDistance,
        stopSource: stopSource || "unknown",
      };
    });

    const table = costsMod.breakEvenTable({
      markets,
      config,
      live: spreadState.spreads,
    });

    // The trim asked a question the model cannot answer: does this market's
    // measured gross R per trade actually cover its measured cost? Both sides
    // come from the tracker's own closed signals, so the answer is about this
    // book, not about a 40% reference win rate. Fewer than ten measured trades
    // is not an answer, and the row says so instead of pretending.
    const measured = new Map();
    for (const h of history) {
      if (!Number.isFinite(Number(h.costR)) || !Number.isFinite(Number(h.rMultiple))) continue;
      const row = measured.get(h.symbol) || { n: 0, gross: 0, cost: 0 };
      row.n++;
      row.gross += Number(h.rMultiple);
      row.cost += Number(h.costR);
      measured.set(h.symbol, row);
    }
    const MIN_MEASURED = 10;
    table.rows = table.rows.map((r) => {
      const m = measured.get(r.symbol);
      if (!m || !m.n) return { ...r, measured: null, keep: null, verdict: "no measured trades yet" };
      const grossR = Number((m.gross / m.n).toFixed(3));
      const costR = Number((m.cost / m.n).toFixed(3));
      if (m.n < MIN_MEASURED) {
        return {
          ...r,
          measured: { n: m.n, grossR, costR },
          keep: null,
          verdict: `only ${m.n} measured trade(s); ${MIN_MEASURED} needed`,
        };
      }
      return {
        ...r,
        measured: { n: m.n, grossR, costR },
        keep: grossR > costR,
        verdict: grossR > costR ? "gross covers the spread" : "spread exceeds measured gross",
      };
    });

    // v1 candidate session window, read from the same runtime rule string.
    const v1Rule = (shadowV1Mod && shadowV1Mod.RULE) || {};
    const windowText = String(v1Rule.entryWindowUtc || "");
    const windowMatch = windowText.match(/(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})/);
    const utcLabel = windowMatch
      ? `${windowMatch[1].padStart(2, "0")}:${windowMatch[2]}-${windowMatch[3].padStart(2, "0")}:${windowMatch[4]}`
      : null;
    res.json({
      ok: true,
      ...table,
      // The app's stop floors in spreads, read from their own runtime sources:
      // the live watcher/thinStop constant and the silent v1 candidate rule.
      minStop: {
        liveRule: {
          spreads: Number(liveRuleFor("XAUUSD").minStopSpreads) || Number(costsMod.MIN_STOP_SPREAD_MULTIPLE),
          source: "liverule.js MARKET_RULES (XAUUSD live rule)",
        },
        v1Candidate: {
          spreads: Number(shadowV1Mod.RULE && shadowV1Mod.RULE.minStopSpreads) || null,
          source: "shadowv1.js RULE.minStopSpreads (v1 candidate)",
        },
      },
      session: {
        v1Candidate: windowMatch
          ? {
              startUtc: `${windowMatch[1].padStart(2, "0")}:${windowMatch[2]}`,
              endUtc: `${windowMatch[3].padStart(2, "0")}:${windowMatch[4]}`,
              startMinutes: Number(windowMatch[1]) * 60 + Number(windowMatch[2]),
              endMinutes: Number(windowMatch[3]) * 60 + Number(windowMatch[4]),
              endExclusive: true,
              text: windowText,
              label: utcLabel,
              source: "shadowv1.js RULE.entryWindowUtc (v1 candidate)",
            }
          : null,
      },
      spreadSource: spreadState.spreadSource,
      // What the app's own quotes have measured, per market and UTC hour. The
      // guard uses it as its baseline when a bucket is full enough.
      spreadSamples: spreadstats.summary(),
      spreadReadAt: spreadState.spreads && Object.values(spreadState.spreads)[0]
        ? Object.values(spreadState.spreads)[0].at
        : null,
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

/**
 * TradingView alert receiver.
 *
 * TradingView has no order API; this is the only direction that exists. The
 * alert must carry ?token=… (or an x-tv-token header) matching the saved
 * secret, and TradingView alerts are off unless switched on.
 */
app.post("/api/tv/webhook", async (req, res) => {
  const config = settings.getExecConfig();
  if (!config.tv || !config.tv.enabled) {
    return res.status(403).json({
      ok: false,
      error: "TradingView alerts are switched off — enable them in Trading → Auto → TV",
    });
  }
  if (!tvMod.verify(req, config)) {
    return res.status(401).json({ ok: false, error: "bad or missing token" });
  }

  try {
    const alert = tvMod.parseAlert(req.body);
    if (alert.error) return res.status(400).json({ ok: false, error: alert.error });

    // A market paused by the edge test takes no new signal from any path,
    // including a TradingView webhook.
    const pause = labMod.edgePause(alert.symbol);
    if (pause.paused) {
      return res.status(422).json({
        ok: false,
        reason: pause.reason || "paused by the edge test",
        alert: { symbol: alert.symbol, side: alert.side },
      });
    }

    const snap =
      snapshot && Date.now() - snapshotAt < 60000 ? snapshot : await getSnapshot();
    const prices = new Map(((snap && snap.quotes) || []).map((q) => [q.symbol, q.price]));
    const result = await tvMod.place(alert, prices);

    res.status(result.ok ? 200 : 422).json({
      ok: result.ok,
      reason: result.reason || null,
      order: result.order || null,
      alert: { symbol: alert.symbol, side: alert.side },
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

/**
 * The journal: every alert, what it saw, and why it failed — plus the ledger,
 * which says how many trades each book holds so three panels cannot quietly
 * disagree about the same week.
 */
app.get("/api/journal", (req, res) => {
  const prices = priceMapNow();
  const audit = tracker.exitAudit();
  const allEntries = journal.readJournal().entries;
  const direct = executor.directBook();
  const execStatus = executor.status(prices);
  const exnessOrders = tradeSections.exnessSection(direct, execStatus.account || direct.account);
  const directOrders = [...(direct.open || []), ...(direct.closed || [])];
  const entries = allEntries.filter((e) => !tradeSections.matchesAnyOrder(e, directOrders));
  const exnessJournalEntries = allEntries.filter((e) => tradeSections.matchesAnyOrder(e, directOrders));
  const closedCount = entries.filter(
    (e) => e.status !== "held" && ["win", "loss", "breakeven"].includes(e.outcome)
  ).length;
  // The sample marker moves only on a request, and only when a rule changed.
  // Reading it must not write, so the write lives here rather than in summary().
  const sample = rulesample.track({ closed: closedCount });
  const experiments = shadowledger.report({
    table: refusalsMod.table({
      journal: entries,
      shadow: marketscope.filterBySymbol((shadowMod.readState() || {}).closed || []),
    }).rows,
    audit,
  });
  const labResults = Object.values((labMod.summary() || {}).results || {});
  const oldSummary = journal.summary({
    entries,
    sample,
    labCells: labResults.length,
    labPassing: labResults.filter((r) => r && r.tradable === true).length,
    promote: experiments.promote,
    // A read-only way to see the same book at another broker's published
    // average. It changes no stored row and no saved setting.
    costModel: req.query && req.query.costModel ? String(req.query.costModel) : undefined,
  });
  res.json({
    ok: true,
    // Legacy top-level fields describe Old trades only; the journal page reads
    // the two named sections so old rows and Exness orders never mix.
    ...oldSummary,
    oldTrades: tradeSections.oldSection(oldSummary),
    exnessOrders: {
      ...exnessOrders,
      closed: exnessOrders.closedOrders,
      open: exnessOrders.openOrders,
      journalRows: exnessJournalEntries,
    },
    // What the bots themselves posted: measurements, refusals, sends, results.
    notes: botNotes.list({ limit: 60 }),
    ledger: ledgerMod.reconcile({
      tracker: tracker.load(),
      journal: journal.readJournal().entries,
      executor: executor.status(prices),
      shadow: shadowMod.status(prices),
    }),
    // What the closed signals did on the way to their exit. Measurement only:
    // nothing here changes a signal, a stop or an order.
    exit: audit,
    // Every candidate rule change, with the sample and pass mark fixed before
    // its data. `pending` is not evidence either way.
    experiments,
    // Which execution policy produced these rows, separately from the rule list
    // (`LAB_RULES_VERSION`) that produced the measurements.
    policy: policyMod.describe(),
    // Why each market is or is not paused in the exploration lane, with the
    // rows that decided it. A brake nobody can see is a brake nobody can check.
    explorationBrake: explorationMod.brakeReport(
      journal.readJournal().entries,
      Date.now(),
      (settings.getExecConfig().exploration || {}).brake,
      marketscope.filterBySymbol((shadowMod.readState() || {}).closed || [])
    ),
    // The lane's own arithmetic, read-only: gross against net R (so the cost is
    // separated from the setups), win rate with a range, payoff, how fast the
    // sample arrives, what the whole-lane stop says, and what the brake's own
    // refusals would have paid.
    explorationLane: explorationMod.laneReport(
      journal.readJournal().entries,
      Date.now(),
      (settings.getExecConfig().exploration || {}).brake,
      { shadowRows: marketscope.filterBySymbol((shadowMod.readState() || {}).closed || []) }
    ),
  });
});

/**
 * One league table for every rule that holds a signal back: how many setups it
 * refused, and what the shadow book made of the ones it priced. Read-only.
 */
app.get("/api/refusals", (_req, res) => {
  try {
    res.json({
      ok: true,
      ...refusalsMod.table({
        journal: journal.readJournal().entries,
        shadow: marketscope.filterBySymbol((shadowMod.readState() || {}).closed || []),
      }),
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

/* ------------------------------------------------------------------ *
 * Bar replays: what a different exit would have paid, on the bars the trade
 * actually lived through. Both arms are walked, so the answer prices the
 * winners a tighter stop would have destroyed as well as the losers it saves.
 * Read-only; nothing here touches a signal, a stop or an order.
 * ------------------------------------------------------------------ */

// Ranges a replay may ask for, shallowest first. Which one is used is decided
// by the age of the oldest trade being priced, not by the live 5-day window: a
// bar array that starts after a trade opened cannot replay it, and those rows
// used to disappear into `skipped`.
const REPLAY_RANGES = ["1d", "5d", "7d", "1mo", "60d", "3mo", "6mo", "1y", "2y"];
// What each entry interval can actually be served. Yahoo caps intraday history
// at 60 days (7 for 1m) and refuses longer, so asking for a year of 15m on a
// Yahoo market would leave it with no bars at all rather than older ones.
const REPLAY_MAX_RANGE = { "1m": "7d", "5m": "60d", "15m": "60d", "30m": "60d", "1h": "2y", "4h": "2y" };

/** The deepest range every feed for this interval can serve, for these rows. */
function replayRangeFor(rows, plan) {
  const base = plan.entryRange || "5d";
  let earliest = null;
  for (const row of rows) {
    const t = Date.parse(row.openedAt || row.at || "");
    if (Number.isFinite(t) && (earliest == null || t < earliest)) earliest = t;
  }
  if (earliest == null) return base;
  const days = (Date.now() - earliest) / 86400000;
  const needed =
    days <= 5 ? "5d" : days <= 31 ? "1mo" : days <= 60 ? "60d" : days <= 92 ? "3mo" : days <= 183 ? "6mo" : "1y";
  const cap = REPLAY_MAX_RANGE[plan.timeframe] || base;
  const wanted = Math.max(REPLAY_RANGES.indexOf(base), REPLAY_RANGES.indexOf(needed));
  return REPLAY_RANGES[Math.min(wanted, REPLAY_RANGES.indexOf(cap))];
}

const TRUTHY = ["1", "true", "yes", "on"];
function truthyParam(value) {
  return TRUTHY.includes(String(value == null ? "" : value).trim().toLowerCase());
}

/** The symbol/sample filters shared by the two replay endpoints. */
function replayFilters(req) {
  return {
    symbol: String(req.query.symbol || "").trim().toUpperCase() || null,
    neverWorked: truthyParam(req.query.neverWorked),
    limit: Math.max(1, Math.min(400, Math.floor(Number(req.query.limit)) || 40)),
  };
}

/**
 * The market a replay was asked for, or null when there was none. An unknown
 * symbol answers 400 with the list rather than silently replaying nothing: a
 * typo that returns an empty study reads exactly like a market with no trades.
 */
function replaySymbol(req, res) {
  const symbol = String(req.query.symbol || "").trim().toUpperCase() || null;
  if (!symbol) return null;
  const symbols = market.instrumentList().map((i) => i.symbol);
  if (!symbols.includes(symbol)) {
    res.status(400).json({ ok: false, error: `Unknown market ${symbol}.`, symbols });
    return false;
  }
  return symbol;
}

async function barsForClosedRows(rows, limit, opts = {}) {
  const plan = timeframes.plan();
  const tickers = new Map(market.instrumentList().map((i) => [i.symbol, i.candleSymbol]));
  const closed = (rows || []).filter((h) => h && h.outcome).slice(-limit);
  // `deep` is opt-in so the experiments report keeps the range it always used;
  // the stop replay asks for enough history to cover its own oldest row.
  const range = opts.deep === true ? replayRangeFor(closed, plan) : plan.entryRange || "5d";
  const bars = new Map();
  for (const symbol of new Set(closed.map((r) => r.symbol))) {
    const ticker = tickers.get(symbol);
    if (!ticker) continue;
    try {
      bars.set(symbol, await candlesMod.getCandles(ticker, plan.timeframe, range));
    } catch {
      // A market whose feed is down is reported as skipped, not as a zero.
    }
  }
  return { rows: closed, range, barsFor: (symbol) => bars.get(symbol) || null };
}

app.get("/api/replay/stops", async (req, res) => {
  try {
    // Below 1 tightens the stop below the original risk; above 1 widens it,
    // which is what a volatility floor (stop ≥ k × ATR) would do.
    const multiple = replayMod.widthOf(req.query.multiple);
    const symbol = String(req.query.symbol || "").trim().toUpperCase() || null;
    const neverWorked = truthyParam(req.query.neverWorked);
    const limit = Math.max(1, Math.min(400, Math.floor(Number(req.query.limit)) || 40));

    if (symbol) {
      const symbols = market.instrumentList().map((i) => i.symbol);
      if (!symbols.includes(symbol)) {
        return res.status(400).json({ ok: false, error: `Unknown market ${symbol}.`, symbols });
      }
    }

    const selected = replayMod.selectRows(tracker.load().history, { symbol, neverWorked, limit });
    const src = await barsForClosedRows(selected.rows, selected.rows.length || 1, { deep: true });
    res.json({
      ok: true,
      ...replayMod.study({
        rows: src.rows,
        barsFor: src.barsFor,
        multiple,
        fixedRisk: truthyParam(req.query.fixedRisk),
        targetMultiple: Number(req.query.targetMultiple) || null,
        slipR: Number(req.query.slipR) || 0,
        fill: req.query.fill === "zone-edge" ? "zone-edge" : null,
        fillWindowMinutes: Number(req.query.fillWindowMinutes) || replayMod.DEFAULT_FILL_WINDOW_MINUTES,
      }),
      symbol,
      neverWorked,
      limit,
      barsRange: src.range,
      counts: selected.counts,
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

/**
 * Why the never-worked rows never worked.
 *
 * The stop replay answers "what would a different rule have paid". This answers
 * "which part of the entry is broken": stop width in ATR units, pay-up from the
 * zone edge, stop against the zone's own height, drift in the first five
 * minutes, when the stop fired, and whether the level was retested after it.
 * Same filters as the replay, same bars, read-only.
 */
app.get("/api/replay/census", async (req, res) => {
  try {
    const symbol = replaySymbol(req, res);
    if (symbol === false) return;
    const filters = replayFilters(req);
    const selected = replayMod.selectRows(tracker.load().history, {
      symbol: filters.symbol,
      neverWorked: filters.neverWorked,
      limit: filters.limit,
    });
    const src = await barsForClosedRows(selected.rows, selected.rows.length || 1, { deep: true });
    const census = neverworkedMod.census({
      rows: src.rows,
      barsFor: src.barsFor,
      retestWindowMinutes: Math.max(1, Math.min(1440, Number(req.query.retestWindowMinutes) || 60)),
    });
    res.json({
      ok: true,
      symbol: filters.symbol,
      neverWorked: filters.neverWorked,
      limit: filters.limit,
      barsRange: src.range,
      counts: selected.counts,
      ...census,
      strata: shadowledger.strataReport({ census }),
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.get("/api/experiments", async (_req, res) => {
  try {
    const audit = tracker.exitAudit();
    const src = await barsForClosedRows(tracker.load().history, 40);
    const geometry = replayMod.study({ rows: src.rows, barsFor: src.barsFor, multiple: 0.5 });
    res.json({
      ok: true,
      ...shadowledger.report({
        table: refusalsMod.table({
          journal: journal.readJournal().entries,
          shadow: marketscope.filterBySymbol((shadowMod.readState() || {}).closed || []),
        }).rows,
        audit,
        extra: { halfRStopReplay: geometry },
      }),
      geometry,
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

/** Read-only: what would the gate say about this market right now? */
app.get("/api/brain/gate", async (req, res) => {
  const symbol = String(req.query.symbol || "").toUpperCase();
  const inst = market.instrumentList().find((i) => i.symbol === symbol);
  if (!inst) return res.status(400).json({ ok: false, error: "Unknown market." });
  const verdict = await brainMod.gate(inst.symbol, inst.candleSymbol);
  res.json({ ok: true, enabled: settings.getBrainGate(), ...verdict });
});

app.post("/api/brain/run", async (req, res) => {
  const symbol = String((req.body && req.body.symbol) || "XAUUSD").toUpperCase();
  const inst = market.instrumentList().find((i) => i.symbol === symbol);
  if (!inst) return res.status(400).json({ ok: false, error: "Unknown market." });
  const result = await brainMod.runFor(inst.symbol, inst.candleSymbol);
  if (!result) return res.status(500).json({ ok: false, error: brainMod.summary().error });
  botNotes.measured(result, {
    trades: brainMod.MIN_TRADES,
    expectancy: brainMod.MIN_EXPECTANCY,
    tStat: brainMod.MIN_TSTAT,
    folds: brainMod.MIN_GOOD_FOLDS,
  });
  res.json({ ok: true, symbol, condition: result.current.label, champions: result.champions });
});

/**
 * Performance of every closed signal: cumulative R, drawdown, streaks.
 * Built from the same tracked trades the learner reads, so the two can never
 * disagree about what happened.
 */
app.get("/api/performance", (_req, res) => {
  const { history } = tracker.load();
  const direct = executor.directBook();
  const execStatus = executor.status(priceMapNow());
  const exnessOrders = tradeSections.exnessSection(direct, execStatus.account || direct.account);
  const directOrders = [...(direct.open || []), ...(direct.closed || [])];
  // Break-even is a closed trade worth 0R: it belongs in the sample and in the
  // equity curve, but not in the win count. Leaving it out would make the
  // average R describe only the trades that moved, which is the flattering half.
  const allClosed = history.filter(
    (h) => h.outcome === "win" || h.outcome === "loss" || h.outcome === "breakeven"
  );
  // Old trades kept whole, minus any signal that is now an Exness direct order,
  // so the same trade cannot be counted in both books.
  const oldClosed = allClosed
    .filter((h) => !tradeSections.matchesAnyOrder(h, directOrders))
    .sort((a, b) => new Date(a.closedAt) - new Date(b.closedAt));
  const oldEntries = journal
    .readJournal()
    .entries.filter((e) => !tradeSections.matchesAnyOrder(e, directOrders));
  const oldStats = tradeSections.summarizeClosed(oldClosed);
  const oldTrades = tradeSections.oldSection({
    ...oldStats,
    // The same closed old signals split by what became of the alert, so a
    // losing strategy can be told apart from a losing delivery filter.
    books: journal.deliverySplit(oldClosed, oldEntries),
  });

  res.json({
    ok: true,
    // Legacy top-level fields describe Old trades only; new readers use the two
    // named sections. The big headline in the app reads Exness orders only.
    ...oldTrades,
    oldTrades,
    exnessOrders,
    sections: { oldTrades, exnessOrders },
  });
});

/** Every closed signal as a spreadsheet, for your own review. */
app.get("/api/export/signals.csv", (_req, res) => {
  const { history } = tracker.load();
  // mfeR/maeR come with the row: without them a quick loss cannot be told
  // apart from a trade that went into profit and then gave it back.
  const cols = [
    "closedAt", "symbol", "side", "setup", "entry", "stop", "target",
    "outcome", "rMultiple", "heldMinutes", "exit", "mfeR", "maeR",
  ];
  const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const rows = history
    .filter(
      (h) =>
        h.outcome === "win" || h.outcome === "loss" || h.outcome === "breakeven" || h.outcome === "expired"
    )
    .map((h) =>
      [
        h.closedAt, h.symbol, h.side, h.confidence || "standard", h.entry, h.stop,
        h.target, h.outcome, h.rMultiple, h.heldMinutes, h.exit,
        // Blank when the row predates the exit audit, never 0: "never
        // measured" and "never worked" are different facts.
        Number.isFinite(Number(h.mfeR)) ? h.mfeR : "",
        Number.isFinite(Number(h.maeR)) ? h.maeR : "",
      ].map(esc).join(",")
    );

  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", 'attachment; filename="zone-watch-signals.csv"');
  res.send([cols.join(","), ...rows].join("\n"));
});

/** The learner: what the app has judged about its own past calls. */
/*
 * The audit report: one public, read-only answer to "is what I shipped actually
 * running, and what does the app think right now?". Built for checking a change
 * without a session: the build that is answering, what the brain has measured
 * and what it still owes, the lab's verdicts, both paper books, the gates, the
 * learner and the watcher's health. Nothing secret is published — settings are
 * assembled by whitelist and then walked by auditMod.redact as a second line.
 */
app.get("/api/audit", async (_req, res) => {
  const incomplete = [];
  const prices = priceMapNow();

  let account = null;
  let shadow = null;
  try {
    account = executor.status(prices);
    shadow = shadowMod.status(prices);
  } catch (err) {
    incomplete.push(`money: ${err.message}`);
  }

  let books = null;
  let bookCheck = null;
  if (account && shadow) {
    try {
      const reconciled = ledgerMod.reconcile({
        tracker: tracker.load(),
        journal: journal.readJournal().entries,
        executor: account,
        shadow,
      });
      books = reconciled.books;
      bookCheck = reconciled.bookCheck;
    } catch (err) {
      incomplete.push(`ledger: ${err.message}`);
    }
  }

  let snap = null;
  try {
    snap = await getSnapshot({ maxAgeMs: 15000 });
  } catch (err) {
    incomplete.push(`watch: ${err.message}`);
  }

  let lab = null;
  let labSymbols = null;
  try {
    const summary = labMod.summary();
    labSymbols = Object.keys(summary.results || {});
    // families() first: it is what records a newly nominated config, so the
    // standing list read after it includes everything this run promoted. The
    // ids are not published separately — lab.promotions carries each one with
    // the record behind it, and repeating them here only invited them to drift.
    labMod.families();
    let promotions = null;
    try {
      promotions = labMod.standingPromotions();
    } catch (err) {
      incomplete.push(`promotions: ${err.message}`);
    }
    lab = {
      updatedAt: summary.updatedAt,
      running: summary.running,
      lastRunAt: summary.lastRunAt,
      error: summary.error,
      // The sticky list: each rule, when it first earned its place, the unseen
      // record behind it, and whether today's lab run still nominates it.
      // Read-only.
      promotions,
      markets: Object.entries(summary.results || {}).map(([symbol, r]) => ({
        symbol,
        at: r.at,
        tradable: r.tradable === true,
        verdict: r.verdict,
        tStat: r.tStat,
        positiveFolds: r.positiveFolds,
        oos: r.oos ? { n: r.oos.n, expectancy: r.oos.expectancy, winrate: r.oos.winrate } : null,
      })),
    };
  } catch (err) {
    incomplete.push(`lab: ${err.message}`);
  }

  let journalSummary = null;
  try {
    // The sample marker travels with the audit too: a sample that mixed rule
    // sets is not one clean sample, and the audit is where it gets read.
    const entries = journal.readJournal().entries;
    const closedCount = entries.filter(
      (e) => e.status !== "held" && ["win", "loss", "breakeven"].includes(e.outcome)
    ).length;
    const sample = rulesample.track({ closed: closedCount });
    const labMarkets = Array.isArray(lab && lab.markets) ? lab.markets : [];
    // The book check travels with the journal summary so a reader can see how
    // many closed rows still have a tracked signal behind them, not just how
    // many closed.
    journalSummary = {
      ...journal.summary({
        sample,
        labCells: labMarkets.length,
        labPassing: labMarkets.filter((m) => m && m.tradable === true).length,
        promote: shadowledger.report({
          table: refusalsMod.table({
            journal: entries,
            shadow: marketscope.filterBySymbol((shadowMod.readState() || {}).closed || []),
          }).rows,
        }).promote,
      }),
      bookCheck,
      botNotes: botNotes.list({ limit: 1 }).length > 0,
    };
  } catch (err) {
    incomplete.push(`journal: ${err.message}`);
  }

  const execConfig = settings.getExecConfig();
  const aiStatus = aiMod.status();
  const dirStatus = stateDirMod.status();

  const report = auditMod.report({
    build: buildInfo.get(),
    state: {
      mode: dirStatus.mode,
      files: dirStatus.files,
      error: dirStatus.error,
      cloud: stateStore.status(),
    },
    // The lab's markets are the universe the coverage report checks: a promoted
    // rule the brain has no result for there was never measured, not a rule that
    // chose not to trade.
    brain: brainMod.status(labSymbols),
    lab,
    gates: snap
      ? {
          checkedAt: snap.checkedAt,
          blockReason: snap.blockReason || null,
          guard: (() => {
            if (!snap.guard) return null;
            // Which resolved signals the count came from, delivered or held, so
            // a stop is a named list rather than a bare number.
            const contributors = guardMod.contributors(
              tracker.load().history,
              new Date(),
              guardResetAt,
              journal.readJournal().entries
            );
            const counted = { delivered: 0, unsent: 0, withheld: 0, unknown: 0 };
            for (const c of contributors) {
              if (!c.counted) continue;
              if (c.delivery === "sent") counted.delivered += 1;
              else if (c.delivery === "held") counted.withheld += 1;
              else if (c.delivery === "approved") counted.unsent += 1;
              else counted.unknown += 1;
            }
            return {
              stop: Boolean(snap.guard.stop),
              reason: snap.guard.reason || null,
              // Whether the stop is armed at all. Off means both limits are
              // ignored, so a stop can never be reported while it is off.
              enabled: snap.guard.enabled !== false,
              state: snap.guard.state || null,
              // The policy the stop applies, stated in the output rather than
              // left to be inferred: withheld losses count toward the limit.
              basis: guardMod.BASIS,
              basisNote: guardMod.BASIS_NOTE,
              counted,
              contributors,
            };
          })(),
          blackout: snap.blackout ? { active: Boolean(snap.blackout.active) } : null,
          feed: snap.feed || null,
          signals: (snap.signals || []).length,
          held: snap.alertsHeldByBrain || [],
          rows: ((snap.locks && snap.locks.rows) || []).map((r) => ({
            symbol: r.symbol,
            state: r.state,
            stoppedBy: r.stoppedBy,
            headline: r.headline,
            openLocks: r.openLocks,
            totalLocks: r.totalLocks,
          })),
        }
      : null,
    money: {
      account: auditMod.bookTotals(account),
      shadow: auditMod.bookTotals(shadow),
      books,
    },
    journal: journalSummary,
    learning: (() => {
      try {
        const summary = learning.summary();
        return {
          lastRunAt: summary.lastRunAt,
          closedTrades: summary.closedTrades,
          totalR: summary.totalR,
          rows: summary.rows,
          thresholds: summary.thresholds,
        };
      } catch (err) {
        incomplete.push(`learning: ${err.message}`);
        return null;
      }
    })(),
    settings: {
      markets: settings.getEnabledMarkets(),
      brainGate: settings.getBrainGate(),
      alertOnlyWhenOpen: settings.getAlertOnlyWhenOpen(),
      unprovenMarkets: settings.getUnprovenMarkets(),
      quietHours: settings.getQuietHours(),
      autoZones: settings.getAutoZones(),
      signalAlerts: settings.getSignalAlerts(),
      // Named so the redaction pass in audit.js does not blank the one useful
      // bit of it: whether the write half of the app has a lock.
      locked: Boolean(settings.getAuth()),
      exec: {
        enabled: Boolean(execConfig.enabled),
        mode: execConfig.mode,
        accountBalance: execConfig.accountBalance,
        riskPct: execConfig.riskPct,
        maxPositions: execConfig.maxPositions,
        dailyStop: execConfig.dailyStop === true,
        maxDailyLossPct: execConfig.maxDailyLossPct,
        exploration: execConfig.exploration,
        liveEvidence: execConfig.liveEvidence,
      },
      assistant: { configured: Boolean(aiStatus.enabled), model: aiStatus.model },
      discord: { configured: discord.configured() },
      provider: market.providerInfo(),
    },
    health: (() => {
      const beat = heartbeatMod.read();
      const ageMs = beat && Number.isFinite(beat.at) ? Date.now() - beat.at : null;
      return {
        watcher: {
          intervalSeconds: Math.round(WATCH_INTERVAL_MS / 1000),
          lastCheck: beat ? beat.iso : null,
          ageSeconds: ageMs == null ? null : Math.round(ageMs / 1000),
          stale: ageMs == null ? true : ageMs > HEARTBEAT_WRITE_MS * 3,
        },
        uptimePing: { configured: Boolean(settings.getStatusPingUrl()), error: lastStatusPingError },
      };
    })(),
  });

  report.incomplete = incomplete;
  res.json(auditMod.redact(report));
});

app.get("/api/learning", (_req, res) => {
  // The scoreboard scores Old trades only; Exness orders have their own
  // scorecard section on /api/performance.
  const direct = executor.directBook();
  const directOrders = [...(direct.open || []), ...(direct.closed || [])];
  const { history } = tracker.load();
  const oldHistory = history.filter((h) => !tradeSections.matchesAnyOrder(h, directOrders));
  const learn = learning.summary(oldHistory);
  const lab = labMod.summary();
  const stats = tracker.stats();
  const exnessOrders = tradeSections.exnessSection(direct, executor.status(priceMapNow()).account || direct.account);

  const beatNow = heartbeatMod.read();
  const heartbeatAt = beatNow ? beatNow.iso || null : null;

  const deliveries = discord.getDeliveries ? discord.getDeliveries() : [];

  res.json({
    ok: true,
    ...learn,
    exnessOrders,
    tracker: {
      open: stats.open,
      wins: stats.wins,
      losses: stats.losses,
      expired: stats.expired,
      totalR: stats.totalR,
    },
    strategy: Object.fromEntries(
      Object.entries(lab.results || {}).map(([symbol, r]) => [
        symbol,
        { tradable: r.tradable === true, verdict: r.verdict, at: r.at, oos: r.oos },
      ])
    ),
    crew: [
      { id: "scout", name: "Scout", role: "watches prices and zone touches", last: heartbeatAt, busy: false },
      { id: "lab", name: "Lab", role: "re-tests the strategy on unseen data", last: lab.lastRunAt, busy: lab.running === true },
      { id: "brain", name: "Brain", role: "matches strategies to market conditions", last: brainMod.summary().lastRunAt, busy: brainMod.summary().running },
      { id: "learner", name: "Learner", role: "judges every closed trade", last: learn.lastRunAt, busy: false },
      { id: "courier", name: "Courier", role: "delivers to Discord", last: deliveries && deliveries[0] ? deliveries[0].at : null, busy: false },
    ],
  });
});

app.post("/api/lab/run", async (req, res) => {
  try {
    if (labMod.summary().running) {
      return res.status(409).json({
        ok: false,
        error: "The lab is already running — try again in a moment.",
      });
    }
    const body = req.body || {};
    const family = String(body.family || "").toLowerCase();
    const instruments = market.instrumentList();
    if (family) {
      if (family !== "orb") {
        return res.status(400).json({ ok: false, error: "Unknown research family" });
      }
      const target = instruments.find((i) => i.symbol === labMod.ORB_SYMBOL);
      if (!target) return res.status(400).json({ ok: false, error: "NASDAQ is not configured" });
      const result = await labMod.runOrbFor(target.candleSymbol);
      if (!result) {
        return res.status(500).json({
          ok: false,
          error: labMod.summary().researchError || "ORB test failed",
        });
      }
      return res.json({ ok: true, result });
    }

    const symbol = String(body.symbol || "").toUpperCase();
    const target = symbol
      ? instruments.find((i) => i.symbol === symbol)
      : instruments[0];
    if (!target) return res.status(400).json({ ok: false, error: "Unknown market" });
    const result = await labMod.runFor(target.symbol, target.candleSymbol);
    if (!result) return res.status(500).json({ ok: false, error: labMod.summary().error });
    res.json({ ok: true, result });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.get("/api/heartbeat", (_req, res) => {
  noteExternalCheck();
  const beat = heartbeatMod.read();
  const ageMs = beat && Number.isFinite(beat.at) ? Date.now() - beat.at : null;
  res.json({
    ok: true,
    lastBeat: beat ? beat.iso : null,
    ageSeconds: ageMs == null ? null : Math.round(ageMs / 1000),
    stale: ageMs == null ? true : ageMs > HEARTBEAT_WRITE_MS * 3,
  });
});

/**
 * Endpoint for an external uptime monitor.
 * 200 = alive and the watcher has checked the market recently.
 * 503 = the process answers but the watcher is stuck, which a plain ping misses.
 */
app.get("/healthz", (_req, res) => {
  noteExternalCheck();
  const beat = heartbeatMod.read();
  const ageMs = beat && Number.isFinite(beat.at) ? Date.now() - beat.at : null;
  // Three beats, and never less than the old ninety seconds: a watcher that is
  // stamping on schedule must pass even while the beat is at its oldest.
  const limitMs = Math.max(90 * 1000, HEARTBEAT_WRITE_MS * 3);
  const healthy = ageMs != null && ageMs < limitMs;

  res.status(healthy ? 200 : 503).json({
    ok: healthy,
    service: "zone-watch",
    lastCheck: beat ? beat.iso : null,
    checkAgeSeconds: ageMs == null ? null : Math.round(ageMs / 1000),
    limitSeconds: Math.round(limitMs / 1000),
    uptimeUrl: settings.getStatusPingUrl() ? "configured" : "not set",
    lastUptimePingError: lastStatusPingError,
    uptimePing: statusPingInfo(),
    externalChecks: externalCheckInfo(),
    ...(healthy ? {} : { error: "watcher has not checked the market recently" }),
  });
});

app.post("/api/status-ping/test", async (_req, res) => {
  if (!settings.getStatusPingUrl()) {
    return res.status(400).json({ ok: false, error: "Add an uptime URL first." });
  }
  const result = await pingStatus({ force: true });
  res.json({ ok: Boolean(result.ok), ...result });
});

/** Paper fills measured against what the backtest promised. */
app.get("/api/paper-review", (_req, res) => {
  res.json({
    ok: true,
    ...paperReviewMod.buildReview({
      exec: executor.status(priceMapNow()),
      brain: brainMod.summary(),
    }),
  });
});

/** What today's digest would say, without sending it. */
app.get("/api/digest", (_req, res) => {
  const j = journal.summary();
  const e = executor.status(priceMapNow());
  const proven = (brainMod.summary().conditions || [])
    .filter((r) => r.champion && r.champion.family)
    .map((r) => r.symbol);
  res.json({
    ok: true,
    text: digestMod.buildDigest({ journal: j, exec: e, proven }),
    wouldSend: digestMod.hasSomethingToReport({ journal: j, exec: e }),
    dueAt: "21:00 UTC",
  });
});

app.get("/api/recap", (_req, res) => {
  const recap = recapMod.buildRecap(tracker.load().history);
  res.json({
    ok: true,
    ...recap,
    due: recapMod.shouldSend(),
    lastSentWeek: recapMod.readState().lastSentWeek,
  });
});

app.post("/api/recap/send", async (_req, res) => {
  try {
    const recap = recapMod.buildRecap(tracker.load().history);
    await discord.sendWeeklyRecap(recap);
    recapMod.markSent();
    res.json({ ok: true, recap });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

/** What tonight's daily recap says, without sending it. */
app.get("/api/recap/daily", (req, res) => {
  const live = snapshot || {};
  const rec = dailyRecapMod.fromApp({
    journal: journal.summary(),
    exec: executor.status(priceMapNow()),
    history: tracker.load().history,
    openTrades: tracker.stats().open,
    proven: (brainMod.summary().conditions || [])
      .filter((r) => r.champion && r.champion.family)
      .map((r) => r.symbol),
    live: {
      zones: live.zones || [],
      nearest: live.nearest || {},
      brokenZones: live.brokenZones || [],
      quotes: live.quotes || [],
      feed: live.feed || {},
    },
  });
  res.json({
    ok: true,
    text: rec,
    due: dailyRecapMod.shouldSend(),
    lastSentDay: dailyRecapMod.readState().lastSentDay,
    channel: discord.channelConfigured("daily")
      ? "daily"
      : discord.channelConfigured("recap")
        ? "recap"
        : "alerts",
  });
});

app.post("/api/recap/daily/send", async (req, res) => {
  try {
    const rec = dailyRecapMod.fromApp({
      journal: journal.summary(),
      exec: executor.status(priceMapNow()),
      history: tracker.load().history,
      openTrades: tracker.stats().open,
      proven: (brainMod.summary().conditions || [])
        .filter((r) => r.champion && r.champion.family)
        .map((r) => r.symbol),
      live: {
        zones: (snapshot && snapshot.zones) || [],
        nearest: (snapshot && snapshot.nearest) || {},
        brokenZones: (snapshot && snapshot.brokenZones) || [],
        quotes: (snapshot && snapshot.quotes) || [],
        feed: (snapshot && snapshot.feed) || {},
      },
    });
    if (req.body && req.body.preview) {
      res.json({ ok: true, sent: false, text: rec });
      return;
    }
    await discord.post({ content: rec }, "daily");
    dailyRecapMod.markSent();
    res.json({ ok: true, sent: true, text: rec });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

/* The assistant's internet search key. Server-side only, masked in every reply. */
app.get("/api/websearch/status", (_req, res) => {
  res.json({ ok: true, ...websearchMod.status() });
});

app.post("/api/websearch/key", (req, res) => {
  const body = req.body || {};
  if (body.clear) {
    settings.clearWebSearchKey();
    res.json({ ok: true, ...websearchMod.status() });
    return;
  }
  const key = String(body.key || "").trim();
  if (!key) {
    res.status(400).json({ ok: false, error: "paste the Exa API key first" });
    return;
  }
  settings.setWebSearchKey(key);
  res.json({ ok: true, ...websearchMod.status() });
});

app.post("/api/websearch/test", async (req, res) => {
  const query = String((req.body && req.body.query) || "gold price today").slice(0, 200);
  const found = await websearchMod.search(query, { numResults: 3 });
  res.json({ ok: found.ok, query: found.query, results: found.results || [], error: found.error });
});

app.get("/api/alerts", (_req, res) => {
  res.json({ ok: true, alerts: zonesStore.loadAlerts().slice(-100).reverse() });
});

app.delete("/api/alerts", (_req, res) => {
  zonesStore.saveAlerts([]);
  res.json({ ok: true });
});

/* ---- Watch chart: candles, zones, trade markers and the owner's drawings ---- */
const CHART_TFS = { "5m": "5d", "15m": "5d", "1h": "1mo", "1d": "3mo" };

app.get("/api/chart", async (req, res) => {
  try {
    const symbol = String(req.query.symbol || "").toUpperCase();
    const inst = market.instrumentList().find((x) => x.symbol === symbol);
    if (!inst) {
      return res.status(400).json({
        ok: false,
        error: `Unknown market "${req.query.symbol || ""}". Known: ${market.instrumentList().map((i) => i.symbol).join(", ")}`,
      });
    }
    const askedTf = String(req.query.tf || "15m");
    const tf = CHART_TFS[askedTf] ? askedTf : "15m";
    const range = CHART_TFS[tf];
    let allBars = [];
    let candleError = null;
    try {
      allBars = await candlesMod.getCandles(inst.candleSymbol, tf, range);
    } catch (err) {
      candleError = err.message;
    }
    // The last 120 bars: enough for a phone screen and for the latest trades.
    const candles = (allBars || []).slice(-120).map((b) => ({ t: b.t, o: b.o, h: b.h, l: b.l, c: b.c }));

    // Zones: the same evaluated zones the Watch tab lists, nearest first.
    let zones = [];
    try {
      const snap = await getSnapshot();
      zones = (snap.zones || []).filter((z) => z.symbol === symbol && z.active !== false);
    } catch {}
    if (!zones.length) zones = zonesStore.loadZones().filter((z) => z.symbol === symbol && z.active !== false);
    zones = zones
      .slice()
      .sort((a, b) => Math.abs(Number(a.distance) || 0) - Math.abs(Number(b.distance) || 0))
      .slice(0, 12)
      .map((z) => ({
        id: z.id,
        symbol: z.symbol,
        type: z.type,
        low: z.low,
        high: z.high,
        state: z.state || null,
        label: z.label || "",
        source: z.source || "manual",
      }));

    // Trade markers: journal entries and Exness orders, each with entry/stop/target.
    const markers = [];
    const px = (v) => (v !== null && v !== undefined && v !== "" && Number.isFinite(Number(v)) ? Number(v) : null);
    try {
      for (const e of journal.readJournal().entries || []) {
        if (String(e.symbol || "").toUpperCase() !== symbol) continue;
        const entry = px(e.entry), stop = px(e.stop), target = px(e.target);
        if (entry == null || stop == null || target == null) continue;
        markers.push({
          id: e.id || null,
          source: "journal",
          at: e.at || e.closedAt || null,
          side: e.side || null,
          status: e.status || null,
          outcome: e.outcome || null,
          entry,
          stop,
          target,
        });
      }
    } catch {}
    try {
      const direct = executor.directBook();
      for (const o of [...(direct.open || []), ...(direct.closed || [])]) {
        if (!tradeSections.isExnessOrder(o)) continue;
        if (String(o.symbol || "").toUpperCase() !== symbol) continue;
        const entry = px(o.entry), stop = px(o.stop), target = px(o.target);
        if (entry == null || stop == null || target == null) continue;
        markers.push({
          id: o.id || null,
          source: "exness",
          at: o.signalAt || o.openedAt || o.closedAt || null,
          side: o.side || null,
          status: o.closedAt ? "closed" : "open",
          outcome: o.outcome || null,
          entry,
          stop,
          target,
        });
      }
    } catch {}
    const timeOf = (m) => {
      const t = Date.parse(m.at || "");
      return Number.isFinite(t) ? t : 0;
    };
    const journalMarkers = markers.filter((m) => m.source === "journal").sort((a, b) => timeOf(a) - timeOf(b)).slice(-15);
    const exnessMarkers = markers.filter((m) => m.source === "exness").sort((a, b) => timeOf(a) - timeOf(b)).slice(-15);
    const tradeMarkers = [...journalMarkers, ...exnessMarkers].sort((a, b) => timeOf(a) - timeOf(b));

    res.json({
      ok: true,
      symbol,
      label: inst.label,
      timeframe: tf,
      range,
      candles,
      candleError,
      zones,
      markers: tradeMarkers,
      drawings: drawingsMod.list(symbol),
      feed: candlesMod.feedInfo(inst.candleSymbol, tf),
      checkedAt: new Date().toISOString(),
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.get("/api/drawings", (req, res) => {
  const symbol = req.query && req.query.symbol ? String(req.query.symbol).toUpperCase() : null;
  res.json({ ok: true, drawings: drawingsMod.list(symbol) });
});

app.post("/api/drawings", (req, res) => {
  try {
    const drawing = drawingsMod.add(req.body || {});
    res.json({ ok: true, drawing });
  } catch (err) {
    res.status(err.status || 500).json({ ok: false, error: err.message });
  }
});

app.delete("/api/drawings/:id", (req, res) => {
  const result = drawingsMod.remove({ id: req.params.id });
  if (!result.ok) return res.status(404).json({ ok: false, error: result.error });
  res.json(result);
});

app.get("/api/zones", (_req, res) => {
  res.json({ ok: true, zones: zonesStore.loadZones() });
});

app.post("/api/zones", (req, res) => {
  try {
    const zone = zonesStore.normaliseZone(req.body || {});
    const zones = zonesStore.loadZones();
    zones.push(zone);
    zonesStore.saveZones(zones);
    lastStates.delete(zone.id);
    res.json({ ok: true, zone });
  } catch (err) {
    res.status(err.status || 500).json({ ok: false, error: err.message });
  }
});

app.put("/api/zones/:id", (req, res) => {
  try {
    const zones = zonesStore.loadZones();
    const index = zones.findIndex((z) => z.id === req.params.id);
    if (index === -1) return res.status(404).json({ ok: false, error: "Zone not found" });
    zones[index] = zonesStore.normaliseZone({ ...zones[index], ...req.body, id: zones[index].id });
    zonesStore.saveZones(zones);
    lastStates.delete(zones[index].id);
    res.json({ ok: true, zone: zones[index] });
  } catch (err) {
    res.status(err.status || 500).json({ ok: false, error: err.message });
  }
});

app.delete("/api/zones/:id", (req, res) => {
  const zones = zonesStore.loadZones();
  const next = zones.filter((z) => z.id !== req.params.id);
  if (next.length === zones.length) {
    return res.status(404).json({ ok: false, error: "Zone not found" });
  }
  zonesStore.saveZones(next);
  lastStates.delete(req.params.id);
  res.json({ ok: true, deleted: req.params.id });
});

/*
 * Forgive today's closed signals and let alerts resume.
 *
 * The guard counts every signal the tracker closed today, so one bad morning
 * blocked the rest of the day with no way back short of waiting for UTC
 * midnight. This only ignores those already-closed signals: anything that
 * closes after this instant counts again, so the limit still works.
 */
app.post("/api/guard/reset", (req, res) => {
  guardResetAt = new Date().toISOString();
  // Let a genuine limit hit later today send its Discord warning again.
  guardSentDay = null;
  snapshotAt = 0;
  persistState();
  res.json({ ok: true, resetAt: guardResetAt });
});

/*
 * Switch the daily loss guard on or off.
 *
 * One switch for both limits (loss count and R). Off is off: the guard stops
 * tripping, and nothing re-arms it on its own. The day's losses are still
 * counted and reported, so turning it back on reflects the same day honestly.
 * A body of `{ enabled: false }` turns it off; without one it flips.
 */
app.post("/api/guard/enabled", (req, res) => {
  const body = req.body || {};
  const current = settings.getTradingConfig();
  const next = settings.setTradingConfig({
    guardEnabled: body.enabled == null ? current.guardEnabled === false : Boolean(body.enabled),
  });
  // Re-arming after a limit hit must be able to warn again; disarming clears it.
  guardSentDay = null;
  snapshotAt = 0;
  persistState();
  res.json({ ok: true, enabled: next.guardEnabled, trading: next });
});

app.get("/api/news", async (_req, res) => {
  try {
    const summary = await news.getNewsSummary();
    summary.highImpactSoon = (summary.highImpactSoon || []).map((e) => newsevents.enrich(e));
    summary.alertEvents = (summary.alertEvents || []).map((e) => newsevents.enrich(e));
    summary.recent = (summary.recent || []).map((e) => newsevents.enrich(e));
    summary.upcoming = (summary.upcoming || []).map((e) => newsevents.enrich(e));
    let snap = null;
    try {
      snap = await getSnapshot();
    } catch {}
    const goldQuote = (snap && snap.quotes ? snap.quotes : []).find((q) => q.symbol === "XAUUSD");
    summary.playbooks = newsPlaybook.buildPlaybooks({
      events: summary.upcoming || [],
      price: goldQuote ? goldQuote.price : null,
      zones: (snap && snap.zones) || [],
    });
    res.json(summary);
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// Gold macro panel: read-only summary from free public sources (FRED, Yahoo,
// CFTC). Cached inside the module; never touches trading state.
app.get("/api/macro", async (_req, res) => {
  try {
    res.json(await macroMod.getMacro());
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// Order flow numbers from the free Swiftedge API. The server does every fetch
// and keeps a 60 minute cache per market and endpoint, so the browser never
// calls Swiftedge and the free daily limit is not spent by page loads.
app.get("/api/orderflow", async (req, res) => {
  const market = String(req.query.market || "").toLowerCase();
  if (!swiftedge.MARKETS[market]) {
    res.status(400).json({ ok: false, error: "market must be gold or btc" });
    return;
  }
  try {
    const data = await swiftedgeData.getOrderflow(market);
    res.set("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0");
    res.status(data.ok ? 200 : 502).json(data);
  } catch (err) {
    res.status(err.status || 502).json({ ok: false, error: err.message });
  }
});

app.get("/api/settings", (_req, res) => res.json({ ok: true, provider: fullInfo() }));

app.post("/api/settings", (req, res) => {
  const body = req.body || {};
  try {
    if (Object.prototype.hasOwnProperty.call(body, "twelveDataKey")) {
      const key = String(body.twelveDataKey || "").trim();
      if (key && key.length < 12) {
        return res.status(400).json({ ok: false, error: "That does not look like a full API key." });
      }
      if (key) settings.setKey(key);
      else settings.clearKey();
    }
    if (body.symbols && typeof body.symbols === "object") settings.setSymbols(body.symbols);
    if (body.providers && typeof body.providers === "object") settings.setProviders(body.providers);
    if (Object.prototype.hasOwnProperty.call(body, "candleProvider")) {
      const choice = String(body.candleProvider || "").toLowerCase();
      if (!["auto", "deriv", "yahoo", "oanda"].includes(choice)) {
        return res.status(400).json({
          ok: false,
          error: "candleProvider must be auto, deriv, yahoo or oanda",
        });
      }
      settings.setCandleProvider(choice);
      // Cached bars belong to the previous feed. A saved change must be the
      // next thing the app reads, not something that waits for a cache expiry.
      candlesMod.clearCache();
      snapshotAt = 0;
    }

    if (Object.prototype.hasOwnProperty.call(body, "discordWebhook")) {
      const url = String(body.discordWebhook || "").trim();
      if (url && !/^https?:\/\//i.test(url)) {
        return res.status(400).json({ ok: false, error: "Webhook must start with https://" });
      }
      settings.setDiscord(url);
    }
    if (body.discordChannels && typeof body.discordChannels === "object") {
      settings.setDiscordChannels(body.discordChannels);
    }
    if (Object.prototype.hasOwnProperty.call(body, "discordNews")) settings.setDiscordNews(body.discordNews);
    if (Object.prototype.hasOwnProperty.call(body, "autoZones")) {
      settings.setAutoZones(body.autoZones);
      autoZoneCache.clear();
    }
    if (Object.prototype.hasOwnProperty.call(body, "signalAlerts")) {
      settings.setSignalAlerts(body.signalAlerts);
    }
    if (Object.prototype.hasOwnProperty.call(body, "sessionAlerts")) {
      settings.setSessionAlerts(body.sessionAlerts);
    }
    if (Object.prototype.hasOwnProperty.call(body, "approachAlerts")) {
      settings.setApproachAlerts(body.approachAlerts);
    }
    if (Object.prototype.hasOwnProperty.call(body, "ivbAlerts")) {
      settings.setIvbAlerts(body.ivbAlerts);
    }
    if (Object.prototype.hasOwnProperty.call(body, "brainGate")) {
      settings.setBrainGate(Boolean(body.brainGate));
    }
    if (Object.prototype.hasOwnProperty.call(body, "statusPingUrl")) {
      const url = String(body.statusPingUrl || "").trim();
      if (url && !/^https?:\/\//i.test(url)) {
        return res.status(400).json({ ok: false, error: "Uptime URL must start with https://" });
      }
      settings.setStatusPingUrl(url);
    }
    if (Object.prototype.hasOwnProperty.call(body, "alertOnlyWhenOpen")) {
      settings.setAlertOnlyWhenOpen(body.alertOnlyWhenOpen);
    }
    if (Object.prototype.hasOwnProperty.call(body, "correlationEnabled")) {
      settings.setCorrelationEnabled(body.correlationEnabled);
    }
    if (Object.prototype.hasOwnProperty.call(body, "correlationGroups")) {
      if (body.correlationGroups == null) {
        settings.setCorrelationGroups(null);
      } else {
        // Drop anything that is not a watched market, so a typo cannot quietly
        // create a group that never matches.
        const known = new Set(market.instrumentList().map((i) => i.symbol));
        const ignored = new Set();
        const groups = (Array.isArray(body.correlationGroups) ? body.correlationGroups : [])
          .map((g) => (Array.isArray(g) ? g : []))
          .map((g) =>
            g
              .map((sym) => String(sym || "").toUpperCase().trim())
              .filter((sym) => {
                if (!sym) return false;
                if (known.has(sym)) return true;
                ignored.add(sym);
                return false;
              })
          )
          .filter((g) => g.length >= 2);
        settings.setCorrelationGroups(groups);
        if (ignored.size) {
          return res.json({
            ok: true,
            ignored: [...ignored],
            correlationGroups: settings.getCorrelationGroups(),
          });
        }
      }
    }
    if (body.trading && typeof body.trading === "object") {
      settings.setTradingConfig(body.trading);
    }
    if (body.markets && typeof body.markets === "object") {
      settings.setEnabledMarkets(body.markets);
    }
    if (body.quietHours && typeof body.quietHours === "object") {
      settings.setQuietHours(body.quietHours);
    }
    if (Array.isArray(body.unprovenMarkets)) {
      settings.setUnprovenMarkets(body.unprovenMarkets);
    }

    res.json({ ok: true, provider: fullInfo() });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post("/api/settings/test", async (_req, res) => {
  try {
    res.json({ ok: true, provider: fullInfo(), results: await market.testAll() });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

/**
 * The broker price feed: save an OANDA token and account number.
 *
 * The token goes into settings.json on the server (owner-only) and is never
 * sent back. Saving here does not switch auto-trading on or change its mode:
 * the credentials only let the app read a spread, which is a cost record, not
 * an order.
 */
app.post("/api/settings/broker", (req, res) => {
  const body = req.body || {};
  try {
    const patch = { direct: { provider: "oanda" } };
    if (body.environment !== undefined) {
      patch.direct.environment = body.environment === "live" ? "live" : "practice";
    }
    if (typeof body.accountId === "string") patch.direct.accountId = body.accountId.trim();
    if (typeof body.token === "string" && body.token.trim()) patch.direct.token = body.token.trim();
    if (body.clear === true) patch.direct.clearToken = true;
    settings.setExecConfig(patch);
    res.json({ ok: true, brokerFeed: liveprice.status() });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

/** Does the saved key work, in plain English, without placing anything? */
app.post("/api/settings/broker/test", async (_req, res) => {
  try {
    res.json(await liveprice.test());
  } catch (err) {
    res.json({ ok: false, plain: `Does not work: ${err.message}.`, error: err.message });
  }
});

/**
 * Which broker's published average spread prices a simulated trade.
 *
 * This is a setting, not a rule: it changes which cost a new trade records, not
 * when the app trades, its stop, its target or its gate.
 */
app.post("/api/settings/cost-model", (req, res) => {
  try {
    const chosen = String((req.body && req.body.model) || "").trim().toLowerCase();
    if (!brokerprofiles.KEYS.includes(chosen)) {
      return res.status(400).json({ ok: false, error: `cost model must be one of ${brokerprofiles.KEYS.join(", ")}` });
    }
    settings.setExecConfig({ costModel: chosen });
    res.json({ ok: true, costModel: brokerprofiles.info(chosen) });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post("/api/discord/test", async (req, res) => {
  try {
    const channel = req.body && req.body.channel ? String(req.body.channel) : null;
    if (channel) {
      await discord.sendTest(channel);
      return res.json({ ok: true, results: [{ channel, ok: true }], provider: fullInfo() });
    }
    const results = await discord.testAllChannels();
    res.json({ ok: results.every((r) => r.ok), results, provider: fullInfo() });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.get("/api/delivery", (_req, res) => res.json({ ok: true, deliveries: discord.getDeliveries() }));

/* ---- the /ask slash command ---- */

app.get("/api/discord/command", (_req, res) =>
  res.json({
    ok: true,
    ...settings.getDiscordCommandStatus(),
    gateway: discordGateway.status(),
    endpoint: "/api/discord/interactions",
  })
);

app.post("/api/discord/command", (req, res) => {
  settings.setDiscordCommand(req.body || {});
  const gateway = discordGateway.restart();
  res.json({ ok: true, ...settings.getDiscordCommandStatus(), gateway });
});

app.post("/api/discord/command/register", async (_req, res) => {
  try {
    const cfg = settings.getDiscordCommand();
    if (!cfg.appId || !cfg.botToken) {
      return res.status(400).json({ ok: false, error: "Save the application id and a bot token first" });
    }
    const out = await discordCommandMod.register(cfg);
    res.json({ ok: true, ...out, ...settings.getDiscordCommandStatus() });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

/**
 * Discord's interaction endpoint. Public by necessity — Discord cannot send the
 * dashboard cookie — so the Ed25519 signature and the owner's user id are the
 * whole access control. Never add anything secret to the responses here.
 */
app.post("/api/discord/interactions", async (req, res) => {
  const cfg = settings.getDiscordCommand();
  const signed = discordCommandMod.verify(
    cfg.publicKey,
    req.rawBody,
    req.get("X-Signature-Ed25519"),
    req.get("X-Signature-Timestamp")
  );
  if (!signed) return res.status(401).json({ error: "invalid request signature" });

  const body = req.body && typeof req.body === "object" ? req.body : {};
  if (body.type === 1) return res.json({ type: 1 }); // PING
  if (body.type !== 2) {
    return res.json({ type: 4, data: { content: "Only the /ask command is supported here.", flags: 64 } });
  }

  const user =
    (body.member && body.member.user && body.member.user.id) || (body.user && body.user.id) || "";
  if (!cfg.ownerId || user !== cfg.ownerId) {
    return res.json({ type: 4, data: { content: "This assistant only answers its owner.", flags: 64 } });
  }

  const option = ((body.data && body.data.options) || []).find((o) => o && o.name === "question");
  const question = option ? String(option.value || "").trim() : "";
  if (!question) {
    return res.json({
      type: 4,
      data: { content: "Ask a question: `/ask question: is gold near a zone?`", flags: 64 },
    });
  }

  // Discord allows three seconds; the assistant needs longer, so acknowledge
  // now and post the answer to the interaction token afterwards.
  res.json({ type: 5 });

  const reply = { applicationId: body.application_id, token: body.token };
  try {
    const snap = await getSnapshot();
    const result = await aiMod.ask(question, condense(snap));
    await discordCommandMod.followUp({ ...reply, content: result.answer || "(no answer)" });
  } catch (err) {
    console.error("discord /ask:", err.message);
    try {
      await discordCommandMod.followUp({ ...reply, content: `The assistant could not answer: ${err.message}` });
    } catch (postErr) {
      console.error("discord /ask follow-up:", postErr.message);
    }
  }
});

/* ---- journal ---- */

/*
 * The user's own trade log lives where every other state file lives, so it
 * survives a redeploy and can be written at all: the code directory is read-only
 * on a host with a mounted volume.
 */
const TRADES_FILE = require("./stateDir").file("trades.json");

app.get("/api/read-log", (_req, res) => {
  const logPath = fs.existsSync(TRADES_FILE) ? TRADES_FILE : path.join(WORKSPACE, "trades.json");
  try {
    if (!fs.existsSync(logPath)) return res.json({ ok: false, error: "No trades.json found" });
    res.json({ ok: true, data: JSON.parse(fs.readFileSync(logPath, "utf-8")) });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post("/api/save-log", (req, res) => {
  const jsonText = req.body.jsonText;
  if (!jsonText) return res.status(400).json({ ok: false, error: "No JSON text provided" });
  try {
    writeJson(TRADES_FILE, JSON.parse(jsonText), 2);
    res.json({ ok: true, message: "Saved trades.json" });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.get("/api/read-example", (_req, res) => {
  try {
    const data = JSON.parse(fs.readFileSync(path.join(WORKSPACE, "example_trades.json"), "utf-8"));
    res.json({ ok: true, data });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post("/api/analyze-json", (req, res) => {
  const jsonText = (req.body && req.body.jsonText) || "";
  if (!jsonText) return res.status(400).json({ ok: false, error: "No JSON text provided" });
  let raw;
  try {
    raw = JSON.parse(jsonText);
  } catch (err) {
    return res.status(400).json({ ok: false, error: `That is not valid JSON: ${err.message}` });
  }
  try {
    // No temp file and no python3: both were impossible on the deployed image.
    res.json({ ok: true, text: tradelog.review(raw, "pasted log") });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

/* ---- manual trades (screenshots) ---- */

// Tells the page whether the AI key can use an allowed vision model, before
// any screenshot is sent. No key value leaves this module.
app.get("/api/manual-trades/status", async (_req, res) => {
  try {
    res.json(await manualTradesMod.status());
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// Read MT5 screenshots into candidate rows. Writes nothing; the owner confirms
// and saves through POST /api/manual-trades.
app.post("/api/manual-trades/parse", async (req, res) => {
  try {
    res.json(await manualTradesMod.parseImages(req.body && req.body.images));
  } catch (err) {
    res.status(err.status || 500).json({ ok: false, error: err.message });
  }
});

// Saved manual rows live in manual-trades.json, apart from the bot journal.
app.get("/api/manual-trades", (_req, res) => {
  try {
    res.json(manualTradesMod.listManualTrades());
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post("/api/manual-trades", (req, res) => {
  try {
    res.json(manualTradesMod.saveTrades(req.body && req.body.trades));
  } catch (err) {
    res.status(err.status || 500).json({ ok: false, error: err.message });
  }
});

/* ------------------------------------------------------------------ *
 * Start
 * ------------------------------------------------------------------ */

async function start() {
  // Before anything reads a state file: on a host with no disk this is the step
  // that puts the real ledger back after a wipe. With STATE_STORE unset it
  // returns immediately and the local files are used as they are.
  if (stateStore.misconfigured) {
    console.error(
      "State store: STATE_STORE=supabase needs SUPABASE_URL and SUPABASE_SERVICE_KEY. " +
        "Starting with local files only."
    );
  }
  if (stateStore.enabled) {
    const restored = await stateStore.hydrate();
    if (restored.error) {
      console.error(`State store: restore incomplete (${restored.error}). Using what is on disk.`);
    }
    console.log(
      `State store: supabase ${stateStore.TABLE} — restored ${restored.restored}, ` +
        `kept local ${restored.keptLocal}, pushed ${restored.pushed}`
    );
  }

  // The owner's capital for the paper wallets, from `capital.json` in the
  // repository, applied once and recorded in the state folder.
  try {
    const capital = capitalMod.apply();
    if (capital.applied) {
      console.log(
        `[capital] paper wallets set to ${capital.balance}: ` +
          `executor ${capital.executor.before} -> ${capital.executor.balance}, ` +
          `shadow ${capital.shadow.before} -> ${capital.shadow.balance}`
      );
    } else {
      console.log(`[capital] ${capital.reason}`);
    }
  } catch (err) {
    console.error(`[capital] ${err.message}`);
  }

  // Results the tracker scored before the journal existed have no entry, which
  // is why the two panels reported different numbers of trades. Give them a row
  // on start-up: a result with no recorded context is still a result.
  try {
    const backfilled = journal.backfill(tracker.load().history);
    if (backfilled) console.log(`[journal] back-filled ${backfilled} tracked result(s) with no entry`);
  } catch (err) {
    console.error(`[journal] back-fill failed: ${err.message}`);
  }

  // A new build invalidates every stored measurement: the rules the numbers
  // came from are not the rules this process is running. The re-measure is
  // spread one market per watch cycle, so a deploy never blocks the watcher,
  // and the same build booting again does not repeat it.
  try {
    const marked = brainMod.markStale(buildInfo.marker());
    if (marked.changed) {
      console.log("[brain] new build — every market will be re-measured");
    } else {
      console.log(`[brain] measurements kept: ${marked.reason}`);
    }
  } catch (err) {
    console.error(`[brain] could not mark stale: ${err.message}`);
  }

  // Roll call: every market's bot says what it watches and where it stands,
  // once per day. Built from today's measurements, so a restart cannot flood
  // the journal, and a bot with no measurement says so instead of pretending.
  try {
    const posted = botNotes.rollCall({
      instruments: market.instrumentList(),
      rows: brainMod.summary().conditions || [],
      history: tracker.load().history,
      bar: {
        trades: brainMod.MIN_TRADES,
        expectancy: brainMod.MIN_EXPECTANCY,
        tStat: brainMod.MIN_TSTAT,
        folds: brainMod.MIN_GOOD_FOLDS,
      },
    });
    if (posted) console.log(`[bots] ${posted} market bot(s) posted their roll call in the journal`);
  } catch (err) {
    console.error(`[bots] roll call failed: ${err.message}`);
  }

  app.listen(PORT, () => {
    const info = fullInfo();
    console.log(`Zone Watch v4 running on port ${PORT}`);
    console.log(
      "Instruments: " +
        info.instruments.map((i) => `${i.symbol} via ${i.provider} (${i.providerSymbol})`).join(", ")
    );
    console.log(`Auto zones: ${info.autoZones ? "on" : "off"} | signals: on`);
    console.log(`Discord: ${info.discord.configured ? "on " + info.discord.hint : "not configured"}`);
    console.log(`Watching every ${Math.round(WATCH_INTERVAL_MS / 1000)}s`);

    // Open the bot's Gateway presence so Discord shows ZoneWatch as online.
    // Slash commands still arrive through /api/discord/interactions.
    try {
      const gateway = discordGateway.start();
      console.log(`Discord bot: ${gateway.status}`);
    } catch (err) {
      console.error(`Discord bot gateway failed to start: ${err.message}`);
    }

    getSnapshot({ maxAgeMs: 0 }).catch((err) => console.error("First watch failed:", err.message));
    setInterval(() => {
      runWatchCycle().catch((err) => console.error("Watch cycle failed:", err.message));
    }, WATCH_INTERVAL_MS).unref();
  });
}

start().catch((err) => {
  console.error(`Could not start: ${err.message}`);
  process.exit(1);
});
