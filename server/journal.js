/**
 * The journal: what every alert looked like when it was sent, and how it ended.
 *
 * Meta-AI's advice was right about one thing above all: "that trade lost" is
 * useless data. The useful record is what the market looked like at the moment
 * of the decision, plus *why* it failed afterwards.
 *
 * So every signal — posted or held back — is written down with the features
 * the decision was made from: the higher-timeframe trend, the daily bias, the
 * zone's type and freshness, the session, the volatility condition, whether
 * news was near. When the trade closes, the reason it failed is classified
 * against exactly those features.
 *
 * What this is NOT: a machine-learning model. With a handful of closed trades
 * any model would memorise noise and look brilliant until it met new data.
 * This is the raw material a model would need, written down honestly from day
 * one, and readable as plain statistics until there is enough of it.
 */

const path = require("path");
const { writeJson } = require("./atomicWrite");
const stateFiles = require("./stateFiles");
const exposureMod = require("./exposure");
const costsMod = require("./costs");
const newsJoin = require("./newsjoin");
const proof = require("./proof");
const experimentsMod = require("./experiments");
const rulesample = require("./rulesample");
const brokerProfiles = require("./brokerprofiles");
const settings = require("./settings");
const marketscope = require("./marketscope");

const FILE = require("./stateDir").file("journal.json");
const MAX_ENTRIES = 3000;

// The FX rollover hour, UTC, when liquidity thins and spreads widen for a few
// minutes. Recorded on every entry so the journal can price entries taken in
// it; nothing is blocked on the clock — the spread guard is what refuses a
// quote that is actually wide.
const ROLLOVER_UTC_HOURS = new Set([20, 21, 22]);

// Markets that move together. Two trades from the same group are one bet, so
// the journal compares a trade taken alone with one taken next to a partner.
// Each remaining app market stands alone after the FX pairs were removed. The
// list still comes from the shared market constant so a future partner cannot
// drift away from it.
const CORRELATION_GROUPS = marketscope.APP_MARKETS.map((symbol) => [symbol]);

function groupOf(symbol) {
  const group = CORRELATION_GROUPS.find((list) => list.includes(symbol));
  return group ? group.join("/") : symbol;
}

/** Closed R after the broker, falling back to gross for rows scored before it. */
function netOf(entry) {
  return Number(entry && entry.rNet != null ? entry.rNet : entry && entry.rMultiple) || 0;
}

/**
 * The features a row was written with. A row without a `features` object — an
 * old entry, or one restored from a partial file — used to make `summary()`
 * throw and take the whole journal endpoint down with it. Every reader goes
 * through this, so a missing feature is a gap, never a crash.
 */
function featuresOf(entry) {
  return entry && entry.features && typeof entry.features === "object" ? entry.features : {};
}

/** The R the market gave, before the broker took its share. */
function grossOf(entry) {
  return Number(entry && entry.rMultiple) || 0;
}

/**
 * The cost that was written down when this trade closed, in R, or null.
 *
 * A row carries `costs` only if the tracker recorded it at resolution. The
 * spread must have been an observed quote taken at entry; the model table is an
 * estimate, not a record, and an old row that only has one is marked "cost not
 * recorded" rather than charged today's number. Swap and slippage are null
 * until something actually measures them, so a total here never silently
 * includes a guess.
 */
function recordedCostOf(entry) {
  const c = entry && entry.costs;
  if (!c || c.recorded !== true || c.spreadRecorded !== true) return null;
  const parts = [c.spreadR, c.swapR, c.slippageR]
    .map(Number)
    .filter((v) => Number.isFinite(v));
  return Number(parts.reduce((a, b) => a + b, 0).toFixed(4));
}

/** Gross R minus the recorded cost, or null when no cost was recorded. */
function netRecordedOf(entry) {
  const cost = recordedCostOf(entry);
  return cost == null ? null : Number((grossOf(entry) - cost).toFixed(4));
}

/**
 * What the closed book is worth after the costs that were actually written
 * down. Rows with no record are counted, named and left out of the total —
 * filling them with today's spread is the estimate this book refuses to make.
 */
function costBook(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const recorded = list.filter((e) => netRecordedOf(e) != null);
  const gross = recorded.reduce((a, e) => a + grossOf(e), 0);
  const net = recorded.reduce((a, e) => a + netRecordedOf(e), 0);
  const spread = recorded.reduce((a, e) => a + (Number(e.costs.spreadR) || 0), 0);
  const swapRows = recorded.filter((e) => e.costs.swapRecorded === true).length;
  const slippageRows = recorded.filter((e) => e.costs.slippageRecorded === true).length;
  // A recorded cost has two possible origins, counted apart: a quote seen at
  // entry, and a broker's published average copied at entry. The second is a
  // model, and the page must never present it as the first.
  const liveRows = recorded.filter((e) => e.costs.spreadSource === "observed-at-entry").length;
  const modelledRows = recorded.filter((e) => e.costs.spreadSource === "broker-published-average").length;
  return {
    closed: list.length,
    recordedN: recorded.length,
    notRecordedN: list.length - recorded.length,
    grossR: Number(gross.toFixed(2)),
    // The whole book's gross, recorded or not. Shown when no row carries a
    // recorded cost, so an empty net figure sits beside the gross it belongs
    // to instead of beside a zero that looks like a result.
    grossAllR: Number(list.reduce((a, e) => a + grossOf(e), 0).toFixed(2)),
    netR: Number(net.toFixed(2)),
    costR: Number((gross - net).toFixed(2)),
    spreadR: Number(spread.toFixed(2)),
    avgNetR: recorded.length ? Number((net / recorded.length).toFixed(3)) : null,
    // How many recorded rows came from a live quote, and how many from a
    // broker's published average. Old rows whose cost came from the plain table
    // at close are in neither count: they are not recorded.
    recordedLiveN: liveRows,
    recordedModelledN: modelledRows,
    // Every close carries one, so the net after recorded cost is the real
    // after-cost figure rather than a figure on a part of the book.
    complete: recorded.length > 0 && recorded.length === list.length,
    parts: { spread: recorded.length, swap: swapRows, slippage: slippageRows },
    note:
      recorded.length
        ? `${recorded.length} of ${list.length} closes carry a cost recorded at close; ${list.length - recorded.length} are marked cost not recorded and are left out of the net figure. Swap and slippage are reported only when a record has them.`
        : `no close carries a recorded cost yet, so net after recorded costs cannot be calculated; all ${list.length} are marked cost not recorded`,
  };
}

/**
 * What a closed row would net if its broker's published average spread were
 * charged, in R. The stored row is not touched; this is a second reading of the
 * same gross result under one named cost model.
 */
function modelledNetOf(entry, key) {
  const cost = brokerProfiles.modelledCostR(key, {
    symbol: entry && entry.symbol,
    entry: entry && entry.entry,
    stop: entry && entry.stop,
  });
  return cost == null ? null : Number((grossOf(entry) - cost).toFixed(4));
}

/** The model the page is reading right now. */
function activeCostModel() {
  try {
    return brokerProfiles.normalise(settings.getExecConfig().costModel);
  } catch {
    return brokerProfiles.DEFAULT;
  }
}

/**
 * The same closed book, costed at one broker's published average.
 *
 * This is the column the 59 closes without a recorded cost can be read in: a
 * clearly separate second answer, computed from the table, never written onto
 * the rows. A row whose entry or stop is missing cannot be priced and is
 * counted, not guessed.
 */
function modelledBook(rows, key = activeCostModel()) {
  const list = Array.isArray(rows) ? rows : [];
  const info = brokerProfiles.info(key);
  const priced = list
    .map((e) => ({ e, net: modelledNetOf(e, info.key) }))
    .filter((p) => p.net != null);
  const gross = priced.reduce((a, p) => a + grossOf(p.e), 0);
  const net = priced.reduce((a, p) => a + p.net, 0);
  const estimated = priced.filter((p) => {
    const spread = brokerProfiles.spreadFor(info.key, p.e.symbol);
    return spread && spread.estimated === true;
  }).length;
  return {
    model: info.key,
    label: info.label,
    line: info.line,
    checkedAt: info.checkedAt,
    closed: list.length,
    n: priced.length,
    notPricedN: list.length - priced.length,
    grossR: Number(gross.toFixed(2)),
    netR: Number(net.toFixed(2)),
    costR: Number((gross - net).toFixed(2)),
    estimatedN: estimated,
    note:
      info.key === "none"
        ? "no broker cost model is selected, so there is no modelled net"
        : `${priced.length} of ${list.length} closes can be priced at ${info.label}'s published average; the stored rows are unchanged.`,
  };
}

function readJournalRaw() {
  try {
    const raw = stateFiles.text("journal.json").trim();
    if (!raw) return { entries: [] };
    const parsed = JSON.parse(raw);
    return { entries: Array.isArray(parsed.entries) ? parsed.entries : [] };
  } catch {
    return { entries: [] };
  }
}

/**
 * The public journal view: removed FX rows are hidden here, while writes use
 * readJournalRaw() so the stored rows stay intact.
 */
function readJournal() {
  const raw = readJournalRaw();
  return { entries: marketscope.filterBySymbol(raw.entries) };
}

function writeJournal(journal) {
  try {
    const entries = journal.entries.slice(-MAX_ENTRIES);
    writeJson(FILE, { entries }, 1);
  } catch {
    // A failed journal write must never stop an alert from going out.
  }
}

/** The share of the risk budget a signal asked for. No multiplier means full. */
function riskMultiplierOf(signal) {
  const n = Number(signal && signal.riskMultiplier);
  return n > 0 && n <= 1 ? n : 1;
}

function entryId(signal) {
  const zone = signal.zone || {};
  return [signal.symbol, signal.side, zone.low, zone.high, signal.at].join("|");
}

/**
 * Write down an alert at the moment of the decision.
 * @param {object} signal  the signal object
 * @param {object} extras  { status: "sent"|"held", heldReason, regime, atrPercentile, newsNear }
 */
function record(signal, extras = {}) {
  if (!marketscope.isAppMarket(signal && signal.symbol)) return null;
  const journal = readJournalRaw();
  const id = entryId(signal);
  // One row per signal, not one per status: an approved signal is written down
  // at the moment of the decision and upgraded to "sent" if a channel actually
  // delivers it. Recording the second status as a new row counted the same trade
  // twice and inflated every total on the page.
  const existing = journal.entries.find((e) => e.id === id);
  if (existing) {
    if (existing.status === extras.status) return null;
    existing.status = extras.status || existing.status;
    existing.heldReason = extras.heldReason ?? null;
    writeJournal(journal);
    return existing;
  }

  const checks = (signal.confluence && signal.confluence.checks) || [];
  const side = signal.side;
  const htf = signal.htfTrend || null;
  const bias = signal.dailyBias || null;

  const entry = {
    id,
    at: signal.at || new Date().toISOString(),
    symbol: signal.symbol,
    side,
    setup: signal.confidence || "standard",
    status: extras.status || "sent",
    heldReason: extras.heldReason || null,
    entry: signal.entry ?? signal.price ?? null,
    stop: signal.stop ?? null,
    target: signal.target ?? null,
    features: {
      zoneType: (signal.zone && signal.zone.type) || null,
      zoneTouches: Number.isFinite(signal.zone && signal.zone.touches) ? signal.zone.touches : null,
      zoneStrength: Number.isFinite(signal.zone && signal.zone.strength) ? signal.zone.strength : null,
      // How far past the zone the entry already was, in R. Recorded at decision
      // time so a chase filter can be priced against results later, not only
      // applied and trusted.
      chaseR: Number.isFinite(Number(signal.chaseR)) ? Number(signal.chaseR) : null,
      htfTrend: htf,
      htfAgrees: htf ? (side === "BUY" ? htf === "up" : htf === "down") : null,
      dailyBias: bias,
      dailyAgrees: bias ? (side === "BUY" ? bias === "up" : bias === "down") : null,
      session: checks.find((c) => c.name === "session")?.ok === true ? "london-or-ny" : "off-session",
      volatilityExpanded: checks.find((c) => c.name === "volatility")?.ok ?? null,
      confluenceScore: signal.confluence ? signal.confluence.score : null,
      confluenceTotal: signal.confluence ? signal.confluence.total : null,
      // A trade the app cut in half because its proof came from the
      // neighbouring condition is not the same bet as a full-size one. It is
      // recorded so the two can be scored apart instead of blending into one
      // number that describes neither.
      riskMultiplier: riskMultiplierOf(signal),
      // What the trade actually risked, after the broker's lot ladder rounded
      // the size up. R is a per-trade unit; money is not, and a 0.01-lot floor
      // on a small account can turn "half a percent" into nearly one.
      riskPercentActual: Number.isFinite(Number(signal.sizing && signal.sizing.riskPercentActual))
        ? Number(signal.sizing.riskPercentActual)
        : null,
      // Why this one was allowed at a fraction of the risk: a proof from the next
      // door, the market's own live book, or an exploration slot. A trade that
      // exists to gather evidence must never be read later as a proven setup.
      proofSource: signal.proofSource || null,
      exploration: signal.proofSource === "exploration",
      provenCondition: (signal.adjacentProof && signal.adjacentProof.provenIn) || null,
      regime: extras.regime || null,
      atrPercentile: Number.isFinite(extras.atrPercentile) ? extras.atrPercentile : null,
      newsNear: Boolean(extras.newsNear),
      rollover: ROLLOVER_UTC_HOURS.has(new Date(signal.at || Date.now()).getUTCHours()),
      dayOfWeek: new Date(signal.at || Date.now()).getUTCDay(),
    },
    outcome: null,
    rMultiple: null,
    failureReason: null,
    closedAt: null,
  };

  journal.entries.push(entry);
  writeJournal(journal);
  return entry;
}

/**
 * Why did it fail?
 *
 * The order matters: cause before symptom. News is nobody's fault and should
 * never be counted against the setup. Trading against the daily trend is the
 * one the app most wants to see, because it is entirely avoidable.
 */
function classifyFailure(resolved) {
  const features = resolved.features || {};
  if (features.newsNear) return "news_spike";
  if (features.dailyAgrees === false) return "against_daily_bias";
  if (features.htfAgrees === false) return "against_1h_trend";
  if (Number(features.zoneTouches) >= 2) return "zone_already_tested";
  if (features.session === "off-session") return "off_session";
  return "clean_stop";
}

/**
 * The closest entry for the same market and direction inside a window.
 * `want` chooses which side of the match to look at: an unresolved entry to
 * resolve, or an already-resolved one to recognise (so a back-fill does not
 * write a second row for a result that is already recorded under another id).
 */
const MATCH_WINDOW_MS = 15 * 60 * 1000;
function nearestEntry(entries, r, want = "open") {
  const at = new Date(r.openedAt || r.at || 0).getTime();
  let best = null;
  let bestGap = Infinity;
  for (const e of entries) {
    if (want === "open" && e.outcome != null) continue;
    if (want === "resolved" && e.outcome == null) continue;
    if (e.symbol !== r.symbol || e.side !== r.side) continue;
    const gap = Math.abs(new Date(e.at || 0).getTime() - at);
    if (gap <= MATCH_WINDOW_MS && gap < bestGap) {
      best = e;
      bestGap = gap;
    }
  }
  return best;
}

/**
 * Give a home to results the tracker scored before any journal entry existed.
 *
 * The first tracked signals predate the journal, and their results were only
 * ever in signals.json. Leaving them out means the dashboard shows fewer trades
 * than happened; inventing their features would be worse. They are written down
 * as what they are — a tracked result with no recorded context.
 */
function backfill(resolvedSignals) {
  const journal = readJournalRaw();
  let added = 0;
  for (const r of resolvedSignals || []) {
    if (!r || r.outcome == null) continue;
    const known =
      journal.entries.some((e) => e.id === r.id) ||
      nearestEntry(journal.entries, r, "open") != null ||
      nearestEntry(journal.entries, r, "resolved") != null;
    if (known) continue;
    journal.entries.push({
      id: r.id,
      at: r.openedAt || r.closedAt || new Date().toISOString(),
      symbol: r.symbol,
      side: r.side,
      setup: r.confidence || "standard",
      status: "sent",
      heldReason: null,
      entry: r.entry ?? null,
      stop: r.stop ?? null,
      target: r.target ?? null,
      features: { backfilled: true },
      outcome: r.outcome,
      rMultiple: Number(r.rMultiple) || 0,
      failureReason: r.outcome === "loss" ? "clean_stop" : null,
      closedAt: r.closedAt || null,
      heldMinutes: r.heldMinutes ?? null,
    });
    added++;
  }
  if (added) writeJournal(journal);
  return added;
}

/**
 * Attach the result to its journal entry. Called when a tracked signal closes.
 * Ids match the tracker's, so no lookup table is needed.
 */
function resolve(resolvedSignals) {
  const journal = readJournalRaw();
  let changed = 0;

  for (const r of resolvedSignals) {
    // Match on the id the tracker and the journal share. When the id misses —
    // zone prices rounded differently when the entry was written, or the
    // tracker was holding a signal from before the journal existed — fall back
    // to the same market and direction opening at the same moment. Without the
    // fallback the result closes in the tracker and never lands here, which is
    // how the two panels came to disagree.
    const entry =
      journal.entries.find((e) => e.id === r.id && e.outcome == null) ||
      nearestEntry(journal.entries, r, "open");
    if (!entry) continue;
    entry.outcome = r.outcome;
    entry.rMultiple = r.rMultiple;
    // What the same trade was worth after the broker. Rows scored before the
    // cost model existed have no rNet and keep their gross figure.
    entry.rNet = r.rNet != null ? r.rNet : null;
    // What the broker took, and whether that was a quote observed at the entry
    // or the model read at scoring time. Kept on the journal row so the totals
    // can be split by cost source without re-reading the tracker.
    entry.costR = r.costR != null ? r.costR : entry.costR ?? null;
    // The cost record written at close: spread in R with its source, plus swap
    // and slippage when they exist. Copied whole, so a later reader can tell a
    // recorded cost from a model without re-reading the tracker.
    // A recorded cost is never replaced. A later resolution cannot rewrite what
    // the trade already paid; only a row with no record takes the new one.
    entry.costs =
      entry.costs && entry.costs.recorded === true
        ? entry.costs
        : r.costDetail || entry.costs || null;
    // Whether this expiry's R was actually measured at the market. Without the
    // flag copied across, every expiry looked like a legacy 0R row and the
    // expiry total was permanently zero.
    entry.markedToMarket = r.markedToMarket === true;
    entry.spreadSource = r.spreadSource || entry.spreadSource || null;
    // The path, so the loss buckets can tell an entry problem from an exit
    // problem without re-reading the tracker.
    entry.mfeR = r.mfeR != null ? r.mfeR : entry.mfeR ?? null;
    entry.maeR = r.maeR != null ? r.maeR : entry.maeR ?? null;
    entry.adverseHalfBeforeOneR =
      r.adverseHalfBeforeOneR != null ? r.adverseHalfBeforeOneR : entry.adverseHalfBeforeOneR ?? null;
    entry.closedAt = r.closedAt || new Date().toISOString();
    entry.heldMinutes = r.heldMinutes ?? null;
    entry.failureReason =
      r.outcome === "loss" ? classifyFailure({ features: entry.features }) : null;
    changed++;
  }

  if (changed) writeJournal(journal);
  return changed;
}

// The model a split is costed at. Set for the length of one summary() call so
// every split uses the same model as the headline; outside a summary it reads
// the saved setting.
let bucketCostModel = null;

function bucket(entries, keyFn) {
  const map = new Map();
  for (const e of entries) {
    const key = keyFn(e);
    if (key == null) continue;
    const row = map.get(key) || { label: key, items: [] };
    row.items.push(e);
    map.set(key, row);
  }
  return [...map.values()]
    .filter((r) => r.items.length > 0)
    .map((r) => {
      const n = r.items.length;
      const wins = r.items.filter((e) => e.outcome === "win").length;
      const totalR = r.items.reduce((a, e) => a + netOf(e), 0);
      const grossR = r.items.reduce((a, e) => a + grossOf(e), 0);
      // The split's own sample-size check, from its own edge and dispersion.
      // A split with +0.30R over 12 trades is not better evidence than the
      // headline; it is a smaller sample of the same thing.
      const p = proof.proofOf(r.items, netOf);
      const recorded = r.items.filter((e) => netRecordedOf(e) != null);
      // The same split costed at the selected broker's published average. A
      // separate column, not a replacement for the stored result.
      const modelKey = bucketCostModel || activeCostModel();
      const modelled = r.items.map((e) => modelledNetOf(e, modelKey)).filter((v) => v != null);
      return {
        label: r.label,
        n,
        winrate: Number(((wins / n) * 100).toFixed(1)),
        // Net, after the broker. The gross figure travels beside it so the two
        // can never be confused for one another on the page.
        totalR: Number(totalR.toFixed(2)),
        expectancy: Number((totalR / n).toFixed(2)),
        grossR: Number(grossR.toFixed(2)),
        costR: Number((grossR - totalR).toFixed(2)),
        // Same split, costed only from rows with a recorded cost.
        netRecordedR: recorded.length
          ? Number(recorded.reduce((a, e) => a + netRecordedOf(e), 0).toFixed(2))
          : null,
        recordedN: recorded.length,
        notRecordedN: n - recorded.length,
        netModelledR: modelled.length
          ? Number(modelled.reduce((a, v) => a + v, 0).toFixed(2))
          : null,
        modelledN: modelled.length,
        sdR: p.sdR,
        needed: p.needed,
      };
    })
    .sort((a, b) => b.n - a.n);
}

/**
 * How wide the stop was, in spreads.
 *
 * A stop two spreads wide cannot survive the broker's charge, whatever the
 * setup looks like. The ratio is a property of the entry, so it is known before
 * the outcome and can be read against it. Modelled spreads are used, not live
 * ones: this is the comparison across markets, so it must be one basis.
 */
function stopSpreadsOf(entry) {
  const entryPx = Number(entry && entry.entry);
  const stopPx = Number(entry && entry.stop);
  if (!Number.isFinite(entryPx) || !Number.isFinite(stopPx)) return null;
  const distance = Math.abs(stopPx - entryPx);
  if (!(distance > 0)) return null;
  const spread = Number(costsMod.spreadFor(entry.symbol, {}));
  if (!Number.isFinite(spread) || spread <= 0) return null;
  return Number((distance / spread).toFixed(2));
}

/** Which lane took the trade, and at what size. */
function laneOf(entry) {
  const f = (entry && entry.features) || {};
  if (f.proofSource === "exploration") return "exploration (quarter size, not proof)";
  if (f.proofSource === "live") return "live evidence (half size)";
  if (f.proofSource === "adjacent") return "adjacent proof (half size)";
  const m = Number(f.riskMultiplier);
  return m > 0 && m < 1 ? "reduced size (reason not recorded)" : "full size";
}

/**
 * Did this trade share its time on the books with a correlated partner?
 *
 * Two markets in the same group are one bet placed twice. Overlap is measured
 * from the journal's own open and close clocks, so it answers the question the
 * two-slot limit raises rather than the one the correlation switch raises.
 */
function concurrencyBook(entries) {
  const rows = entries.map((e) => {
    const start = new Date(e.at || 0).getTime();
    const end = e.closedAt
      ? new Date(e.closedAt).getTime()
      : start + (Number(e.heldMinutes) || 0) * 60000;
    return { e, start, end: Math.max(start, end), group: groupOf(e.symbol) };
  });
  const overlapped = new Set();
  for (const a of rows) {
    for (const b of rows) {
      if (a === b || a.group !== b.group || a.e.symbol === b.e.symbol) continue;
      if (a.start < b.end && b.start < a.end) {
        overlapped.add(a.e);
        overlapped.add(b.e);
        break;
      }
    }
  }
  return bucket(entries, (e) =>
    overlapped.has(e) ? "overlapped a correlated slot" : "sole position"
  );
}

/**
 * Did this trade share its time on the books with a position on the same side
 * of the dollar? Two different dollar-exposed markets held together are one
 * directional bet. This is the same overlap test as `concurrencyBook`, grouped
 * by currency exposure rather than by instrument.
 */
function usdBook(entries) {
  const rows = entries
    .map((e) => {
      const start = new Date(e.at || 0).getTime();
      const end = e.closedAt ? new Date(e.closedAt).getTime() : start + (Number(e.heldMinutes) || 0) * 60000;
      return { e, start, end: Math.max(start, end), sign: exposureMod.usdSign(e.symbol, e.side) };
    })
    .filter((r) => r.sign !== 0);
  const overlapped = new Set();
  for (const a of rows) {
    for (const b of rows) {
      if (a === b || a.sign !== b.sign || a.e.symbol === b.e.symbol) continue;
      if (a.start < b.end && b.start < a.end) {
        overlapped.add(a.e);
        overlapped.add(b.e);
        break;
      }
    }
  }
  return bucket(rows.map((r) => r.e), (e) =>
    overlapped.has(e) ? "held a same-dollar-direction partner" : "sole dollar exposure"
  );
}

/**
 * Can a 100-trade sample resolve +0.08R at t≥2?
 *
 * With the dispersion this book actually has, the standard error at n=100 is
 * around 0.09R — the bar sits inside one standard error of its own sample. This
 * reports the arithmetic. It does not change the gate: the bar, the trade count
 * and the fold rule are exactly what they were.
 */
function gatePower(rows) {
  const values = rows.map(netOf).filter((v) => Number.isFinite(v));
  const n = values.length;
  if (n < 2) return { n, sigmaR: null, seAt100: null, neededFor008: null, gateUnchanged: true };
  const mean = values.reduce((a, b) => a + b, 0) / n;
  const variance = values.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1);
  const sigma = Math.sqrt(variance);
  const seNow = sigma / Math.sqrt(n);
  return {
    n,
    meanR: Number(mean.toFixed(3)),
    sigmaR: Number(sigma.toFixed(3)),
    seNow: Number(seNow.toFixed(3)),
    tNow: seNow > 0 ? Number((mean / seNow).toFixed(2)) : null,
    seAt100: Number((sigma / 10).toFixed(3)),
    // What a two-sigma result would need to be at n=100, for comparison with
    // the +0.08R the gate asks for.
    detectableAt100: Number(((2 * sigma) / 10).toFixed(3)),
    neededFor008: sigma > 0 ? Math.ceil(((2 * sigma) / 0.08) ** 2) : null,
    targetR: 0.08,
    gateUnchanged: true,
    note: "arithmetic on the closed net R: the gate's bar and sample are unchanged, but a +0.08R bar cannot be resolved by 100 trades at this dispersion",
  };
}

/**
 * Plain statistics, not a model: does the app do better when the daily bias
 * agrees, when the zone is fresh, in session, and so on. Every row carries its
 * own sample size so a two-trade "100% win rate" can be read as what it is.
 */
function summary(extra = {}) {
  // One model for the headline and every split in this response.
  bucketCostModel = extra.costModel || activeCostModel();
  const rawEntries = Array.isArray(extra.entries) ? extra.entries : readJournal().entries;
  const entries = marketscope.filterBySymbol(rawEntries);
  const sent = entries.filter((e) => e.status !== "held");
  // Break-even is a closed trade, not a win: it belongs in the sample (it is a
  // real 0R outcome) and out of the win count, so neither the win rate nor the
  // expectancy is flattered by stops trailed back to entry.
  const closed = sent.filter(
    (e) => e.outcome === "win" || e.outcome === "loss" || e.outcome === "breakeven"
  );
  const wins = closed.filter((e) => e.outcome === "win").length;

  // Two books, named apart: what a channel actually delivered, and what was
  // approved with nothing to carry it. Optimising the blended number can be
  // right about a population the owner never traded.
  const deliveredClosed = closed.filter((e) => e.status === "sent");
  const unsentClosed = closed.filter((e) => e.status !== "sent");
  // Time stops written before expiries were marked to market carry a fixed 0R
  // that was never measured. Counting them in the expiry total would book a
  // result the book does not have.
  const expiredSent = sent.filter((e) => e.outcome === "expired");
  const expiredMeasured = expiredSent.filter((e) => e.markedToMarket === true);
  const bookNetR = closed.reduce((a, e) => a + netOf(e), 0);
  const riskRows = closed.filter((e) =>
    Number.isFinite(Number(e.features && e.features.riskPercentActual))
  );
  const riskPercentTotal = riskRows.reduce(
    (a, e) => a + Number(e.features.riskPercentActual),
    0
  );
  const heldMinutes = closed
    .map((e) => Number(e.heldMinutes))
    .filter((n) => Number.isFinite(n) && n >= 0);
  const positionHours = heldMinutes.reduce((a, n) => a + n, 0) / 60;

  const failureCounts = new Map();
  for (const e of closed) {
    if (e.outcome !== "loss") continue;
    const key = e.failureReason || "unclassified";
    failureCounts.set(key, (failureCounts.get(key) || 0) + 1);
  }

  const out = {
    logged: entries.length,
    // "approved" is a decision that no channel delivered; "sent" is one that
    // left the building. Both are signals the app meant to trade.
    delivered: entries.filter((e) => e.status === "sent").length,
    sent: sent.length,
    held: entries.length - sent.length,
    closed: closed.length,
    // Results that belong to held-back signals: counted, but never mixed into
    // the delivered record, because the owner was never sent those trades.
    heldResolved: entries.filter((e) => e.status === "held" && e.outcome != null && e.outcome !== "expired")
      .length,
    open: sent.filter((e) => e.outcome == null).length,
    wins,
    losses: closed.filter((e) => e.outcome === "loss").length,
    breakeven: closed.filter((e) => e.outcome === "breakeven").length,
    // Expiries are time stops: the position was closed at the market. They are
    // counted apart from wins and losses so the win rate keeps its meaning, but
    // their marked-to-market R is what the book actually paid.
    expired: expiredSent.length,
    expiredR: Number(expiredMeasured.reduce((a, e) => a + netOf(e), 0).toFixed(2)),
    // Old expiries with no marked-to-market reading. They are counted, named,
    // and left out of every total rather than silently booked as 0R.
    expiredLegacy: expiredSent.length - expiredMeasured.length,
    winrate: closed.length ? Number(((wins / closed.length) * 100).toFixed(1)) : null,
    // The headline is net of the broker: a 2R winner is not 2R once the spread
    // is paid. Gross travels beside it so the two are never confused.
    expectancy: closed.length
      ? Number((closed.reduce((a, e) => a + netOf(e), 0) / closed.length).toFixed(2))
      : null,
    expectancyGross: closed.length
      ? Number((closed.reduce((a, e) => a + grossOf(e), 0) / closed.length).toFixed(2))
      : null,
    netR: Number(closed.reduce((a, e) => a + netOf(e), 0).toFixed(2)),
    grossR: Number(closed.reduce((a, e) => a + grossOf(e), 0).toFixed(2)),
    costR: Number(
      closed.reduce((a, e) => a + (grossOf(e) - netOf(e)), 0).toFixed(2)
    ),
    // Same sample plus the time stops, for a total that includes every exit.
    expectancyAll: closed.length + expiredMeasured.length
      ? Number(
          (
            [...closed, ...expiredMeasured].reduce((a, e) => a + netOf(e), 0) /
            (closed.length + expiredMeasured.length)
          ).toFixed(2)
        )
      : null,
    failureReasons: [...failureCounts.entries()]
      .map(([reason, n]) => ({ reason, n }))
      .sort((a, b) => b.n - a.n),
    byDailyBiasAgreement: bucket(closed, (e) =>
      featuresOf(e).dailyAgrees === true ? "daily bias agrees" : featuresOf(e).dailyAgrees === false ? "daily bias against" : null
    ),
    byHtfAgreement: bucket(closed, (e) =>
      featuresOf(e).htfAgrees === true ? "1h trend agrees" : featuresOf(e).htfAgrees === false ? "1h trend against" : null
    ),
    byZoneFreshness: bucket(closed, (e) => {
      const t = featuresOf(e).zoneTouches;
      if (!Number.isFinite(t)) return null;
      return t <= 1 ? "fresh zone (0-1 touches)" : "tested zone (2+)";
    }),
    bySession: bucket(closed, (e) => featuresOf(e).session),
    // Is the score the app puts on a setup real? Compare the confluence it
    // counted with what actually happened. No model, no recalibration — just
    // the honest pairing of stated quality and result.
    byConfluence: bucket(closed, (e) => {
      const score = featuresOf(e).confluenceScore;
      const total = featuresOf(e).confluenceTotal;
      if (!Number.isFinite(score) || !Number.isFinite(total) || !total) return null;
      // The session point is reported but no longer scores, so a new row is out
      // of 4 and a legacy row out of 5. Each is bucketed against its own total
      // rather than relabelled after the fact.
      if (total >= 5) {
        return score >= 4 ? "4-5 of 5 checks" : score === 3 ? "3 of 5 checks" : "0-2 of 5 checks";
      }
      return score >= 3 ? "3-4 of 4 checks" : score === 2 ? "2 of 4 checks" : "0-1 of 4 checks";
    }),
    byCondition: bucket(closed, (e) => featuresOf(e).regime),
    // Did the half-size trades behave like half-size trades should? Entries
    // logged before the multiplier existed were full size, hence the default.
    bySize: bucket(closed, (e) => {
      const source = featuresOf(e).proofSource;
      if (source === "exploration") return "exploration size (unproven, gathering evidence)";
      if (source === "live") return "half size (market's own live book)";
      if (source === "adjacent") return "half size (proof from the next-door condition)";
      return Number(featuresOf(e).riskMultiplier) > 0 && Number(featuresOf(e).riskMultiplier) < 1
        ? "reduced size (reason not recorded)"
        : "full size";
    }),
    byMarket: bucket(closed, (e) => e.symbol),
    // Who took the trade: a full-size proven entry, the half-size live and
    // adjacent lanes, or the quarter-size exploration lane. Net R is what each
    // lane actually earned, which is the only way to tell whether the half-size
    // paths are paying for the evidence they were built to gather.
    byLane: bucket(closed, laneOf),
    // The lane and the market together: "exploration lost 4.79R" says where the
    // leak is, but not which market is leaking. This does.
    byLaneMarket: bucket(closed, (e) => `${e.symbol} · ${laneOf(e)}`),
    // Is the stop wide enough to survive the spread? A thin stop is refused at
    // four spreads, but the refusal is a floor, not proof that six is enough.
    // Bucketed in spreads so the answer is a gradient, not an opinion.
    byStopSpreads: bucket(closed, (e) => {
      const ratio = stopSpreadsOf(e);
      if (ratio == null) return null;
      if (ratio < 6) return "stop under 6 spreads";
      if (ratio < 10) return "stop 6-10 spreads";
      if (ratio < 16) return "stop 10-16 spreads";
      return "stop 16+ spreads";
    }),
    // Entries taken in the rollover hour, priced without blocking the clock.
    byRollover: bucket(closed, (e) =>
      e.features && e.features.rollover === true
        ? "rollover hour (20-22 UTC)"
        : e.features && e.features.rollover === false
          ? "outside rollover"
          : null
    ),
    // Was the second slot a second bet, or the same one twice?
    byConcurrency: concurrencyBook(closed),
    // The coarser version: two different pairs on the same side of the dollar.
    byUsdExposure: usdBook(closed),
    // Losses by their path: an entry problem and an exit problem need
    // different fixes, and the features cannot tell them apart.
    byLossPath: bucket(
      closed.filter((e) => e.outcome === "loss"),
      (e) => {
        const mfe = Number(e.mfeR);
        if (!Number.isFinite(mfe)) return null;
        return mfe < 0.2
          ? "never worked (<0.2R)"
          : mfe < 1
            ? "worked, then lost (0.2-1R)"
            : "gave back a profit (1R+)";
      }
    ),
    // What was actually delivered, as its own book.
    deliveredBook: book(deliveredClosed),
    deliveredExpectancy: deliveredClosed.length
      ? Number((deliveredClosed.reduce((a, e) => a + netOf(e), 0) / deliveredClosed.length).toFixed(2))
      : null,
    unsentClosed: unsentClosed.length,
    unsentBook: book(unsentClosed),
    // R per percent of account risked. A trade that risked 0.9% of the account
    // is not the same bet as one that risked 0.5%, even when both are "1R".
    riskPercentTotal: Number(riskPercentTotal.toFixed(2)),
    rPerRiskPercent:
      riskRows.length && riskPercentTotal > 0
        ? Number(
            (riskRows.reduce((a, e) => a + netOf(e), 0) / riskPercentTotal).toFixed(3)
          )
        : null,
    // Capacity: with two slots, R per position-hour is the number a hold rule
    // can actually be judged on. An expiry ties a slot up for a day.
    positionHours: Number(positionHours.toFixed(1)),
    rPerPositionHour:
      positionHours > 0 && heldMinutes.length
        ? Number((bookNetR / positionHours).toFixed(3))
        : null,
    // Markets ranked by net R shrunk toward zero by ten trades, so six trades at
    // +0.36R cannot outrank forty at +0.10R on noise alone.
    marketRanking: bucket(closed, (e) => e.symbol)
      .map((row) => ({ ...row, shrunkExpectancy: Number((row.totalR / (row.n + 10)).toFixed(3)) }))
      .sort((a, b) => b.shrunkExpectancy - a.shrunkExpectancy)
      .map((row, i) => ({ rank: i + 1, ...row })),
    // Was any of this near a high-impact release? A join, not a filter.
    news: newsJoin.correlate({ trades: closed }),
    // What the sample can and cannot resolve. Read-only arithmetic; the gate
    // itself is untouched.
    gatePower: gatePower(closed),
    recent: [...entries].slice(-8).reverse(),
    // How far this edge is from being believable, and what it paid after the
    // costs that were actually written down.
    proof: proof.proofOf(closed, netOf),
    costs: costBook(closed),
    // The same book at the selected broker's published average, kept clearly
    // apart from the recorded-cost figure above.
    modelled: modelledBook(closed, extra.costModel || activeCostModel()),
    note:
      "Every count here is a live record of what the app actually sent. Nothing is simulated, and small samples say nothing — read the n column first.",
  };

  // How many of these comparisons were looked at, and how many still pass. The
  // count of splits comes from the object itself, so adding a split cannot
  // leave the false-discovery line out of date.
  const splits = Object.keys(out).filter((k) => k.startsWith("by")).length;
  out.discovery =
    extra.discovery !== undefined
      ? extra.discovery
      : experimentsMod.report({
          splits,
          labCells: extra.labCells || 0,
          labPassing: extra.labPassing || 0,
          promote: extra.promote || 0,
        });
  // The sample marker is read-only here; writing it is done on a request, so a
  // page render never changes the ledger.
  out.sample = extra.sample !== undefined ? extra.sample : rulesample.status({ closed: closed.length });
  bucketCostModel = null;
  return out;
}

/** One closed book: the counts a win rate is made of, plus the R it earned. */
function book(rows) {
  const totalR = rows.reduce((a, h) => a + netOf(h), 0);
  const totalGrossR = rows.reduce((a, h) => a + grossOf(h), 0);
  const wins = rows.filter((h) => h.outcome === "win").length;
  const losses = rows.filter((h) => h.outcome === "loss").length;
  const breakevens = rows.filter((h) => h.outcome === "breakeven").length;
  return {
    count: rows.length,
    wins,
    losses,
    breakevens,
    winrate: rows.length ? Number(((wins / rows.length) * 100).toFixed(1)) : null,
    // Net of the broker, like the headline. Gross is kept for the comparison.
    totalR: Number(totalR.toFixed(2)),
    totalGrossR: Number(totalGrossR.toFixed(2)),
    avgR: rows.length ? Number((totalR / rows.length).toFixed(3)) : null,
    avgGrossR: rows.length ? Number((totalGrossR / rows.length).toFixed(3)) : null,
  };
}

/**
 * The track record split by what became of the alert.
 *
 * `delivered` is what a channel actually sent; `withheld` is what a gate held
 * back; `unsent` is approved with no channel to carry it; `unknown` is older
 * than the journal and cannot be attributed either way. Keeping them separate
 * is the difference between "the strategy loses" and "the filter loses": a
 * held-back signal was never a trade the owner could have taken.
 */
function deliverySplit(history = [], entries = readJournal().entries) {
  const byId = new Map(
    (Array.isArray(entries) ? entries : []).filter((e) => e && e.id).map((e) => [e.id, e])
  );
  const closed = (Array.isArray(history) ? history : []).filter(
    (h) => h && (h.outcome === "win" || h.outcome === "loss" || h.outcome === "breakeven")
  );
  const buckets = { delivered: [], withheld: [], unsent: [], unknown: [] };
  for (const h of closed) {
    const entry = byId.get(h.id);
    if (!entry) buckets.unknown.push(h);
    else if (entry.status === "sent") buckets.delivered.push(h);
    else if (entry.status === "held") buckets.withheld.push(h);
    else buckets.unsent.push(h);
  }
  return {
    delivered: book(buckets.delivered),
    withheld: book(buckets.withheld),
    unsent: book(buckets.unsent),
    unknown: book(buckets.unknown),
  };
}

module.exports = {
  record,
  resolve,
  backfill,
  summary,
  classifyFailure,
  readJournal,
  deliverySplit,
  costBook,
  recordedCostOf,
  netRecordedOf,
  modelledBook,
  modelledNetOf,
  activeCostModel,
};
