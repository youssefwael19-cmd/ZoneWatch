/*
 * Scratch check, not part of the app: does the read cache hold settings in
 * memory without ever serving a stale value, and does a save drop the per-cycle
 * cache so the next reader sees what was just written?
 *
 * The state files go to a temp directory: STATE_DIR is set and stateDir is
 * prepared before any module resolves a path, so this cannot touch the repo's
 * own ledger.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "cycle-cache-"));
process.env.STATE_DIR = TMP;

// Before the modules: counts the fs calls the checks below make.
const stateIO = require("../server/stateIO");
const stateDir = require("../server/stateDir");
stateDir.prepare();
const cycleCache = require("../server/cycleCache");
const { writeJson } = require("../server/atomicWrite");
const stateFiles = require("../server/stateFiles");
const settings = require("../server/settings");

let passed = 0;
let failed = 0;
function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(
    `${ok ? "PASS" : "FAIL"}  ${name} = ${JSON.stringify(actual)}${ok ? "" : "  expected " + JSON.stringify(expected)}`
  );
  if (ok) passed++;
  else failed++;
}

// A direct write is an edit from outside this process: the ten bundled ledgers
// hold their text in memory (stateFiles.js), so the bundle is told to read the
// files again before a section measures the reads the module itself makes.
// Without this the module would spend no folder read at all, which is the point
// of the bundle but not what these cache sections are measuring.
function coldWrite(file, value) {
  writeJson(file, value);
  stateFiles.reset();
}

function reads(name) {
  const row = stateIO.summary().files.find((entry) => entry.file === name);
  return row ? row.reads : 0;
}

/* ---------------- settings held in memory ---------------- */

settings.setKey("first-key");
const afterSet = reads("settings.json");
check("getKey after set", settings.getKey(), "first-key");
check("getKey reads once", reads("settings.json") - afterSet, 1);

const afterFirstGet = reads("settings.json");
check("second getKey", settings.getKey(), "first-key");
check("third getKey", settings.getKey(), "first-key");
check("later getters read nothing", reads("settings.json") - afterFirstGet, 0);

/* A write must invalidate: the next getter sees the new value. */
settings.setKey("second-key");
check("getKey after rewrite", settings.getKey(), "second-key");

/* A different getter sees the whole cached record, not just the key. */
settings.setTradingConfig({ mtfFilter: false });
check("trading config written", settings.getTradingConfig().mtfFilter, false);

/* After a save the record is cold: the first getter reads it, the rest do not. */
settings.setKey("third-key");
const beforeRead = reads("settings.json");
settings.getBrainGate();
settings.getQuietHours();
settings.getEnabledMarkets();
check("one read serves three getters", reads("settings.json") - beforeRead, 1);

/* ---------------- one read per cycle ---------------- */

const LAB = path.join(TMP, "lab.json");
writeJson(LAB, { v: 1 });
cycleCache.tick();
const load = () => JSON.parse(fs.readFileSync(LAB, "utf-8"));
const first = reads("lab.json");
check("first read in a cycle", cycleCache.get("lab.json", load).v, 1);
check("second ask uses the cache", cycleCache.get("lab.json", load).v, 1);
check("one file read for both asks", reads("lab.json") - first, 1);

/* A write in the same cycle must be visible to the next read. */
writeJson(LAB, { v: 2 });
check("save invalidates the cache", cycleCache.get("lab.json", load).v, 2);

/* The next cycle re-reads the folder rather than trusting last cycle. */
cycleCache.tick();
const beforeTickRead = reads("lab.json");
check("new cycle value", cycleCache.get("lab.json", load).v, 2);
check("new cycle reads the file", reads("lab.json") - beforeTickRead, 1);

/* A skipped save (identical bytes) must not break the cached value. */
writeJson(LAB, { v: 2 });
check("skip keeps the same value", cycleCache.get("lab.json", load).v, 2);

/* ---------------- a ttl survives the cycle boundary, but not forever ---------------- */

const BRAIN = path.join(TMP, "brain.json");
writeJson(BRAIN, { v: "one" });
const loadBrain = () => JSON.parse(fs.readFileSync(BRAIN, "utf-8"));
const TTL = 5 * 60 * 1000;

// A clock this check controls, so the window can be crossed without sleeping.
const realNow = Date.now;
let clock = realNow();
Date.now = () => clock;

try {
  cycleCache.tick();
  const firstBrain = reads("brain.json");
  check("ttl first read", cycleCache.get("brain.json", loadBrain, { ttl: TTL }).v, "one");
  check("ttl first read hits the file", reads("brain.json") - firstBrain, 1);

  // Ten cycles at 10 s is well inside the window: not one of them may read.
  for (let i = 0; i < 10; i++) {
    clock += 10000;
    cycleCache.tick();
    cycleCache.get("brain.json", loadBrain, { ttl: TTL });
  }
  check("ten cycles inside the ttl read nothing", reads("brain.json") - firstBrain, 1);

  // A save lands in between: the next ask must see it, whatever the window says.
  writeJson(BRAIN, { v: "two" });
  const afterSave = reads("brain.json");
  check("save invalidates a ttl entry", cycleCache.get("brain.json", loadBrain, { ttl: TTL }).v, "two");
  check("save then read went to the file", reads("brain.json") - afterSave, 1);

  // Once the window is out the folder is asked again even without a save, so an
  // edit made on the host behind the app cannot be served indefinitely.
  clock += TTL + 1;
  writeJson(BRAIN, { v: "three" });
  fs.writeFileSync(BRAIN, JSON.stringify({ v: "edited-by-hand" }), "utf-8");
  const afterExpiry = reads("brain.json");
  check(
    "ttl expiry re-reads the folder",
    cycleCache.get("brain.json", loadBrain, { ttl: TTL }).v,
    "edited-by-hand"
  );
  check("ttl expiry took one read", reads("brain.json") - afterExpiry, 1);

  // A file cached per-cycle is still dropped at the boundary, while the ttl one
  // is the only thing that survives it.
  cycleCache.get("lab.json", load);
  cycleCache.tick();
  const names = cycleCache.stats().cached.map((e) => e.name);
  check("per-cycle entry dropped at tick", names.includes("lab.json"), false);
  check("ttl entry held through tick", names.includes("brain.json"), true);
} finally {
  Date.now = realNow;
}

/* ---------------- signals.json: held across cycles, copied on every load ---------------- */

const tracker = require("../server/signaltracker");
const SIGNALS = path.join(TMP, "signals.json");
coldWrite(SIGNALS, {
  open: [{ id: "s1", symbol: "XAUUSD", side: "BUY", entry: 2400, stop: 2390, target: 2420 }],
  history: [],
});

cycleCache.tick();
const firstSignals = reads("signals.json");
check("signals load sees the open row", tracker.load().open.length, 1);
cycleCache.tick();
check("signals load again after a tick", tracker.load().open.length, 1);
check("signals read once across two cycles", reads("signals.json") - firstSignals, 1);

// A caller's unsaved edit must not survive in a cache shared across cycles.
const leaked = tracker.load();
leaked.open.push({ id: "ghost" });
leaked.open[0].side = "SELL";
check("unsaved append is not cached", tracker.load().open.length, 1);
check("unsaved row edit is not cached", tracker.load().open[0].side, "BUY");

// A real save still wins over the cached copy.
writeJson(SIGNALS, { open: [], history: [] });
check("save invalidates signals", tracker.load().open.length, 0);

/* ---------------- promotions.json: one parse, not one per ask ---------------- */

const promotions = require("../server/promotions");
const { RULES_VERSION } = require("../server/strategies");
coldWrite(promotions.FILE, {
  rulesVersion: RULES_VERSION,
  at: null,
  configs: [{ id: "lab_old", cfg: { mult: 1, stopMode: "atr", rr: 1.5 } }],
});

cycleCache.tick();
const firstPromos = reads("promotions.json");
check("standing has the stored promotion", promotions.readStanding().configs.length, 1);
cycleCache.tick();
promotions.readStanding();
check("promotions read once across two cycles", reads("promotions.json") - firstPromos, 1);

// The cached document is re-normalised per call, so merge() cannot leave its
// fold-in inside the cache.
const handed = promotions.readStanding();
handed.configs[0].id = "hacked";
check("standing is copied per call", promotions.readStanding().configs[0].id, "lab_old");

// A newly promoted config is visible on the next ask, not five minutes later.
const merged = promotions.standings([
  { id: "lab_new", cfg: { mult: 2, stopMode: "atr", rr: 2 }, n: 30, expectancy: 0.2, markets: ["XAUUSD"] },
]);
check("merge promoted the new config", merged.length, 2);
check("save invalidates promotions", promotions.readStanding().configs.length, 2);

/* ---------------- lab.json: one parse, a copy per call ---------------- */

const lab = require("../server/lab");
const labFile = require("../server/stateDir").file("lab.json");
writeJson(labFile, { marker: "one", results: {} });

cycleCache.tick();
const firstLab = reads("lab.json");
check("lab raw parse", lab.readLabRaw().marker, "one");
cycleCache.tick();
check("lab raw again after a tick", lab.readLabRaw().marker, "one");
check("lab read once across two cycles", reads("lab.json") - firstLab, 1);

// runOrbFor folds a verdict into the document it is handed before saving it.
const labHanded = lab.readLabRaw();
labHanded.results.USDJPY = { tradable: true };
check("unsaved lab edit is not cached", Boolean(lab.readLabRaw().results.USDJPY), false);

writeJson(labFile, { marker: "two", results: {} });
check("save invalidates lab", lab.readLabRaw().marker, "two");

/* ---------------- shadow.json: one parse, a copy per call ---------------- */

const shadow = require("../server/shadow");
const shadowFile = require("../server/stateDir").file("shadow.json");
coldWrite(shadowFile, { balance: 500, open: [{ id: "p1", symbol: "XAUUSD" }], closed: [] });

cycleCache.tick();
const firstShadow = reads("shadow.json");
check("shadow balance", shadow.readState().balance, 500);
cycleCache.tick();
check("shadow balance after a tick", shadow.readState().balance, 500);
check("shadow read once across two cycles", reads("shadow.json") - firstShadow, 1);

// A cycle advances the stop ladder in memory and only saves when dirty; that
// half-written state must not be what the next reader sees.
const shadowHanded = shadow.readState();
shadowHanded.open[0].stop = 1;
shadowHanded.balance = 999;
check("unsaved shadow edit is not cached", shadow.readState().balance, 500);
check("unsaved shadow row edit is not cached", shadow.readState().open[0].stop, undefined);

writeJson(shadowFile, { balance: 750, open: [], closed: [] });
check("save invalidates shadow", shadow.readState().balance, 750);

/* ---------------- alerts.json: one parse, a copy per call ---------------- */

const zones = require("../server/zones");
const alertsFile = require("../server/stateDir").file("alerts.json");
writeJson(alertsFile, [{ id: "a1", symbol: "XAUUSD", message: "first" }]);

cycleCache.tick();
const firstAlerts = reads("alerts.json");
check("alerts length", zones.loadAlerts().length, 1);
cycleCache.tick();
check("alerts length after a tick", zones.loadAlerts().length, 1);
check("alerts read once across two cycles", reads("alerts.json") - firstAlerts, 1);

// appendAlert pushes into what it was handed and then saves.
const alertsHanded = zones.loadAlerts();
alertsHanded.push({ id: "ghost" });
check("unsaved alert is not cached", zones.loadAlerts().length, 1);

// An append always changes the bytes, so its save skips the comparison read,
// and the array it wrote goes back into the cache: the read that follows costs
// nothing rather than re-reading what this process just saved.
const beforeAppend = { reads: reads("alerts.json"), writes: stateIO.summary().files.find((e) => e.file === "alerts.json").writes };
zones.appendAlert({ id: "a2", symbol: "EURUSD", message: "second" });
check("save invalidates alerts", zones.loadAlerts().length, 2);
check("an append costs no comparison read", reads("alerts.json") - beforeAppend.reads, 0);
check(
  "an append costs one write",
  stateIO.summary().files.find((e) => e.file === "alerts.json").writes - beforeAppend.writes,
  1
);

/* ---------------- newscalendar.json: saved when the rows move, not every fetch ---------------- */

const news = require("../server/news");
const calendarFile = require("../server/stateDir").file("newscalendar.json");
writeJson(calendarFile, { at: "2020-01-01T00:00:00.000Z", events: [] });

const events = [
  { title: "Non-Farm Payrolls", country: "USD", impact: "high", date: "2026-12-05T13:30:00.000Z", forecast: "", previous: "" },
];
const beforeCalWrites = writes("newscalendar.json");
const beforeCalReads = reads("newscalendar.json");
news.saveCalendar(events);
check("the first calendar save writes", writes("newscalendar.json") - beforeCalWrites, 1);
check("the calendar save compares nothing", reads("newscalendar.json") - beforeCalReads, 0);

// The weekly feed repeats itself for days: the same rows must not be rewritten
// on every ten-minute fetch, and must not cost a read to find that out.
const sameWrites = writes("newscalendar.json");
const sameReads = reads("newscalendar.json");
news.saveCalendar(events.map((e) => ({ ...e })));
check("the same rows write nothing", writes("newscalendar.json") - sameWrites, 0);
check("the same rows read nothing", reads("newscalendar.json") - sameReads, 0);

// A release added, moved or dropped is saved at once, whatever the hour floor.
news.saveCalendar([...events, { title: "CPI", country: "USD", impact: "high", date: "2026-12-10T13:30:00.000Z", forecast: "", previous: "" }]);
check("a changed calendar writes at once", writes("newscalendar.json") - sameWrites, 1);
check("the saved calendar holds both events", JSON.parse(fs.readFileSync(calendarFile, "utf-8")).events.length, 2);
check("the stamp is refreshed with the save", JSON.parse(fs.readFileSync(calendarFile, "utf-8")).at > "2020-01-01", true);

/* ---------------- learning.json: parsed once, notes written on the gap ---------------- */

function writes(name) {
  const row = stateIO.summary().files.find((entry) => entry.file === name);
  return row ? row.writes : 0;
}

const learning = require("../server/learning");
const learningFile = require("../server/stateDir").file("learning.json");
writeJson(learningFile, { lastRunAt: null, muted: {}, mutedCount: 0, suppressed: [] });

cycleCache.tick();
const firstLearning = reads("learning.json");
check("learning summary is served", learning.summary().closedTrades, 0);
cycleCache.tick();
learning.summary();
check("learning read once across two cycles", reads("learning.json") - firstLearning, 1);

// The first note finds the write gap already open, so it saves; the second
// arrives inside the gap and must stay in memory instead of touching the folder.
learning.noteSuppressed({ symbol: "XAUUSD", side: "BUY", confidence: "standard" }, { reason: "first" });
const afterFirstNote = writes("learning.json");
check("first note is saved", afterFirstNote > 0, true);
learning.noteSuppressed({ symbol: "EURUSD", side: "SELL", confidence: "standard" }, { reason: "second" });
check("second note writes nothing", writes("learning.json") - afterFirstNote, 0);
check("held note is visible at once", learning.summary().suppressed[0].reason, "second");
check("both notes are listed", learning.summary().suppressed.length, 2);

// The next refresh is a save anyway, and must carry the held note to disk.
learning.refresh(true);
check("refresh writes the held note", writes("learning.json") - afterFirstNote, 1);
check("note survives on disk", learning.summary().suppressed[0].reason, "second");

/* ---------------- health.json: quiet cycles write nothing ---------------- */

const health = require("../server/health");
const healthFile = require("../server/stateDir").file("health.json");
writeJson(healthFile, {});

const okCycle = {
  feed: { marketOpen: true, checked: 5, stale: 0 },
  discord: { configured: true, failures: 0 },
};
const beforeHealth = writes("health.json");
health.observe({ ...okCycle, now: 1000 });
check("first observe saves", writes("health.json") - beforeHealth, 1);
const afterFirstObserve = writes("health.json");
health.observe({ ...okCycle, now: 2000 });
check("an unchanged cycle saves nothing", writes("health.json") - afterFirstObserve, 0);

// Two bad cycles confirm a component; the strike counter then stops climbing,
// so the third bad cycle is not a change either.
const bad = { feed: { marketOpen: true, checked: 5, stale: 1 }, discord: { configured: true, failures: 0 } };
health.observe({ ...bad, now: 3000 });
const firstBad = health.observe({ ...bad, now: 4000 });
check("second bad cycle confirms", firstBad.states.feed, "bad");
check("confirmation was announced", firstBad.actions.some((a) => a.component === "feed"), true);
const afterConfirm = writes("health.json");
const thirdBad = health.observe({ ...bad, now: 5000 });
check("third bad cycle writes nothing", writes("health.json") - afterConfirm, 0);
check("third bad cycle repeats no alert", thirdBad.actions.length, 0);

/* ---------------- the recap bookkeeping files: one read per window ---------------- */

const recap = require("../server/recap");
const dailyrecap = require("../server/dailyrecap");
const paperreview = require("../server/paperreview");
const recapFile = require("../server/stateDir").file("recap.json");
const dailyFile = require("../server/stateDir").file("dailyrecap.json");
const paperFile = require("../server/stateDir").file("paperreview.json");
coldWrite(recapFile, { lastSentWeek: "2026-11-30" });
coldWrite(dailyFile, { lastSentDay: "2026-12-03" });
coldWrite(paperFile, { lastSentWeek: "2026-11-30" });

cycleCache.tick();
const beforeRecapReads = reads("recap.json");
const beforeDailyReads = reads("dailyrecap.json");
const beforePaperReads = reads("paperreview.json");
check("recap week", recap.readState().lastSentWeek, "2026-11-30");
check("daily day", dailyrecap.readState().lastSentDay, "2026-12-03");
check("paper week", paperreview.readState().lastSentWeek, "2026-11-30");
cycleCache.tick();
cycleCache.tick();
recap.readState();
check("recap due on a new week", recap.shouldSend(new Date("2026-12-07T09:00:00Z")), true);
dailyrecap.readState();
dailyrecap.shouldSend(new Date("2026-12-04T22:00:00Z"));
paperreview.readState();
paperreview.shouldSend(new Date("2026-12-07T09:00:00Z"));
check("recap read once across three cycles", reads("recap.json") - beforeRecapReads, 1);
check("daily recap read once across three cycles", reads("dailyrecap.json") - beforeDailyReads, 1);
check("paper review read once across three cycles", reads("paperreview.json") - beforePaperReads, 1);

// A save has to invalidate, or a recap could send twice in the same window.
recap.markSent(new Date("2026-12-07T09:00:00Z"));
check("save invalidates recap", recap.readState().lastSentWeek, "2026-12-07");
dailyrecap.markSent(new Date("2026-12-04T22:00:00Z"));
check("save invalidates daily recap", dailyrecap.readState().lastSentDay, "2026-12-04");
paperreview.markSent(new Date("2026-12-07T09:00:00Z"));
check("save invalidates paper review", paperreview.readState().lastSentWeek, "2026-W50");

/* ---------------- executor.json: one read per cycle, a copy per caller ---------------- */

const executor = require("../server/executor");
const executorFile = require("../server/stateDir").file("executor.json");
coldWrite(executorFile, { balance: 1000, open: [], closed: [{ id: "t1", pnl: 5 }], spreads: {} });

cycleCache.tick();
const beforeExecReads = reads("executor.json");
check("executor balance", executor.status({}).balance, 1000);
cycleCache.tick();
cycleCache.tick();
executor.status({});
executor.liveSpreads();
check("executor read once across three cycles", reads("executor.json") - beforeExecReads, 1);

// The ledger is mutated by its readers; that must never reach the cache.
const killedBy = executor.kill("checked by the cache script");
check("kill switch is on", killedBy.killSwitch, true);
check("kill survives a re-read", executor.status({}).killSwitch, true);
const revived = executor.revive();
check("revive clears the switch", revived.killSwitch, false);
check("revive survives a re-read", executor.status({}).killSwitch, false);

/* ---------------- heartbeat.json: stamped into the cache, never re-read ---------------- */

const heartbeat = require("../server/heartbeat");
const beatFile = require("../server/stateDir").file("heartbeat.json");
writeJson(beatFile, { at: 1000, iso: new Date(1000).toISOString() });

cycleCache.tick();
const beforeBeatReads = reads("heartbeat.json");
check("beat is read", heartbeat.read().at, 1000);
cycleCache.tick();
cycleCache.tick();
check("beat held across cycles", heartbeat.read().at, 1000);
check("beat read once across three cycles", reads("heartbeat.json") - beforeBeatReads, 1);

// A beat is what /healthz sees next, and it must not cost a disk read.
const beforeBeatWrite = reads("heartbeat.json");
const writtenBeat = heartbeat.write({ force: true });
// Nor a comparison read in the writer: a stamp carrying the current millisecond
// cannot equal the one on disk, so the beat is exactly a write and a rename.
check("a beat costs no comparison read", reads("heartbeat.json") - beforeBeatWrite, 0);
const afterBeatWrite = reads("heartbeat.json");
const afterBeatWrites = writes("heartbeat.json");
check("beat write stamps now", Number.isFinite(writtenBeat.at), true);
check("write puts the new stamp in the cache", heartbeat.read().at, writtenBeat.at);
check("that read went to the cache, not the folder", reads("heartbeat.json") - afterBeatWrite, 0);
check("the stamp is on disk", JSON.parse(fs.readFileSync(beatFile, "utf-8")).at, writtenBeat.at);

// The liveness check must not be able to see a stale stamp, nor change it: the
// reader gets a copy, and the writer is the only thing that moves the stamp.
const handedBeat = heartbeat.read();
handedBeat.at = 1;
check("beat is copied per read", heartbeat.read().at, writtenBeat.at);

// Beating inside the interval is the whole point: it may not touch the folder.
const beforeThrottled = reads("heartbeat.json");
check("a beat inside the interval writes nothing", heartbeat.write({ everyMs: 60 * 1000 }), null);
check("a throttled beat touches no file", reads("heartbeat.json") - beforeThrottled, 0);
check("a throttled beat keeps the last stamp", heartbeat.read().at, writtenBeat.at);

// Even without a beat, the window still expires so a hand edit is picked up.
fs.writeFileSync(beatFile, JSON.stringify({ at: 42, iso: new Date(42).toISOString() }), "utf-8");
cycleCache.drop("heartbeat.json");
check("a hand edit is seen after the entry is dropped", heartbeat.read().at, 42);

fs.rmSync(TMP, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
