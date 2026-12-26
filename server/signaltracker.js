/**
 * Tracks signals from the moment they are posted until they hit their target,
 * hit their stop, or expire.
 *
 * Resolution walks the candles a signal lived through, in order, and takes the
 * first level that was touched. Checking only the live price is not the same
 * thing: a trade that hit its stop on Tuesday and is beyond its target by
 * Thursday would be scored as a win, which is how a tracker reports a 100% win
 * rate it did not earn. When no candle history is available (a market with no
 * bars, or a gap in the feed) it falls back to the live price, and says so.
 *
 * A bar that touches both levels is scored as a loss: intrabar order is
 * unknown, and assuming the exit you wanted is how backtests lie to you.
 *
 * State is persisted to signals.json so a restart does not lose open trades.
 */

const { writeJson } = require("./atomicWrite");
const cycleCache = require("./cycleCache");
const stateFiles = require("./stateFiles");

const stopsMod = require("./stops");
const costsMod = require("./costs");
const brokerProfiles = require("./brokerprofiles");
const settings = require("./settings");
const marketscope = require("./marketscope");

const FILE = require("./stateDir").file("signals.json");

// Where a spread reading can come from. A live quote is an observation; the
// table in costs.js and a hand-set override are estimates. The distinction has
// to be made from the source the tracker stored, not from the number being
// positive: every known market has a model spread, so "positive" called every
// model-priced row observed and made the cost check compare the model with
// itself, reporting a ratio of 1.0 as if the two agreed.
const OBSERVED_SPREAD_SOURCES = new Set(["broker", "observed-hour"]);

function isObservedSpread(source) {
  return OBSERVED_SPREAD_SOURCES.has(String(source || ""));
}
const MAX_HISTORY = 200;
// The closed record: the part of history that the 200-row cap pushes out.
// Without it, a result measured before the cap came round has nothing left in
// signals.json to tie it to, and the book check could only call it a missing
// record. The archive keeps the fields a match needs (id, market, side, open
// time) plus the result, so an old journal row can still name its signal. It is
// longer than the journal's own retention on purpose; `archiveDropped` counts
// any row that fell off the end of it, so a gap is never silent.
const ARCHIVE_MAX = 4000;
const EXPIRY_MS = 24 * 60 * 60 * 1000; // a day without resolution = expired

/**
 * How long the parsed tracker state may be served before the folder is asked
 * again.
 *
 * One cycle was already better than one read per caller, but signals.json is
 * the largest state file left (~230 kB of history) and it is read for every
 * market's touch check on every cycle — ~1.7 GB/day of re-parsing bytes that
 * had not changed. Only this process writes it, and save() goes through
 * atomicWrite, which drops this entry, so a signal added or resolved here is
 * visible on the very next read. The window only bounds how long an edit made
 * outside this process could go unseen.
 */
const SIGNALS_REFRESH_MS = 5 * 60 * 1000;

/**
 * Expired rows written before expiries were pinned to 0R still carry the
 * floating R they happened to be worth when the clock ran out. Normalising on
 * read keeps those old rows from skewing totals R and expectancy.
 */
function stripExpiredR(h) {
  if (!h || h.outcome !== "expired" || h.markedToMarket === true || !h.rMultiple) return h;
  return { ...h, rMultiple: 0 };
}

/**
 * The tracker state, parsed at most once per SIGNALS_REFRESH_MS.
 *
 * Every caller — each market's zone touch, the resolution pass, the dashboard
 * summary — needs the same file, and it is only changed by save() below. The
 * parsed copy is shared across cycles now, so the rows are copied out on every
 * call: a caller that appends to the open list, or edits a row, without saving
 * cannot leave that edit where the next reader would find it.
 */
function loadRaw() {
  const state = cycleCache.get(
    "signals.json",
    () => {
      try {
        const raw = stateFiles.text("signals.json").trim();
        if (!raw) return { open: [], history: [], archive: [], archiveDropped: 0 };
        const parsed = JSON.parse(raw);
        return {
          open: Array.isArray(parsed.open) ? parsed.open : [],
          history: Array.isArray(parsed.history) ? parsed.history : [],
          archive: Array.isArray(parsed.archive) ? parsed.archive : [],
          archiveDropped: Number.isFinite(Number(parsed.archiveDropped)) ? Number(parsed.archiveDropped) : 0,
        };
      } catch {
        return { open: [], history: [], archive: [], archiveDropped: 0 };
      }
    },
    { ttl: SIGNALS_REFRESH_MS }
  );
  return {
    open: (state.open || []).map((row) => ({ ...row })),
    history: (state.history || []).map((row) => ({ ...stripExpiredR(row) })),
    archive: (state.archive || []).map((row) => ({ ...row })),
    archiveDropped: state.archiveDropped || 0,
  };
}

/**
 * The public view: only the three app markets are shown in open, closed
 * history and archive. Removed FX rows are filtered out here and from every
 * scorecard total. Writes use loadRaw() so the stored rows stay intact.
 */
function load() {
  const state = loadRaw();
  return {
    open: marketscope.filterBySymbol(state.open).map((row) => ({ ...row })),
    history: marketscope.filterBySymbol(state.history).map((row) => ({ ...row })),
    archive: marketscope.filterBySymbol(state.archive).map((row) => ({ ...row })),
    archiveDropped: state.archiveDropped || 0,
  };
}

/** The fields an archive row keeps. Enough to match a journal row, no more. */
function compactRow(row) {
  return {
    id: row.id,
    symbol: row.symbol || null,
    side: row.side || null,
    openedAt: row.openedAt || null,
    closedAt: row.closedAt || null,
    outcome: row.outcome || null,
  };
}

/**
 * The closed record plus whatever the cap just pushed out of history. One row
 * per id, oldest first, capped at ARCHIVE_MAX. Returns the rows and how many
 * oldest rows this save drops off the front of the archive.
 */
function withArchive(existing, evicted) {
  const seen = new Set();
  const rows = [];
  for (const row of [...existing, ...evicted]) {
    if (!row || !row.id || seen.has(row.id)) continue;
    seen.add(row.id);
    rows.push(compactRow(row));
  }
  const dropped = Math.max(0, rows.length - ARCHIVE_MAX);
  return { rows: dropped ? rows.slice(dropped) : rows, dropped };
}

function save(state) {
  const history = Array.isArray(state.history) ? state.history : [];
  const kept = history.slice(-MAX_HISTORY);
  const evicted = history.slice(0, Math.max(0, history.length - MAX_HISTORY));
  const archive = withArchive(Array.isArray(state.archive) ? state.archive : [], evicted);
  const trimmed = {
    open: state.open,
    history: kept,
    archive: archive.rows,
    archiveDropped: (Number(state.archiveDropped) || 0) + archive.dropped,
  };
  try {
    writeJson(FILE, trimmed, 2);
  } catch {}
}

function makeId(signal) {
  return [signal.symbol, signal.side, signal.zone.low, signal.zone.high, signal.at].join("|");
}

/** Add a freshly posted signal to the open list. */
function add(signal, opts = {}) {
  if (!signal || !marketscope.isAppMarket(signal.symbol)) return [];
  const state = loadRaw();
  const id = makeId(signal);

  if (state.open.some((s) => s.id === id)) return state.open;
  if (state.history.some((s) => s.id === id)) return state.open;

  // One live signal per market and direction. Auto zones drift by a fraction
  // of a pip between cycles, so without this the same setup is posted again and
  // again and each copy is scored separately.
  if (state.open.some((s) => s.symbol === signal.symbol && s.side === signal.side)) {
    return state.open;
  }

  const pendingLimit = signal.pendingLimit === true || signal.limitEntry === true;
  const limitPrice = Number(signal.limitPrice ?? signal.entry);
  // Do not track something that is already past its target or stop. A pending
  // limit order is checked at its limit price, not at the live price: the
  // trade only begins when that limit fills.
  if (pendingLimit) {
    const risk = Math.abs(limitPrice - Number(signal.stop));
    const reward = Math.abs(Number(signal.target) - limitPrice);
    if (!(limitPrice > 0) || !(risk > 0) || !(reward > 0)) return state.open;
  } else if (signal.side === "BUY") {
    if (signal.price <= signal.stop || signal.price >= signal.target) return state.open;
  } else {
    if (signal.price >= signal.stop || signal.price <= signal.target) return state.open;
  }

  // The spread this signal was actually looking at, recorded when it opened.
  // Storing it means the result is charged the quote of the moment the trade
  // was taken rather than whatever the broker happens to quote 24 hours later,
  // which is the difference between an observed cost and a modelled one. The
  // watcher passes the bridge's live readings here; when there is no bridge the
  // fallback is the table in costs.js, and the recorded source says so.
  const execConfig = settings.getExecConfig();
  const spread = costsMod.spreadInfo(signal.symbol, execConfig, opts.live);
  let spreadUnits = Number.isFinite(Number(spread.units)) ? Number(spread.units) : null;
  let spreadSource = spreadUnits == null ? null : spread.source;
  let costLabel = isObservedSpread(spreadSource) ? "recorded from a live quote" : null;

  // No live quote, but a broker cost model is chosen: price the trade from that
  // broker's published average. This is a model, not an observation, and the
  // row says so. With the model set to none nothing is filled in, and the trade
  // keeps the plain table so it can still be measured — marked not recorded.
  if (!isObservedSpread(spreadSource)) {
    const published = brokerProfiles.spreadFor(execConfig.costModel, signal.symbol);
    if (published) {
      spreadUnits = published.units;
      spreadSource = "broker-published-average";
      costLabel = "modelled from broker published average";
    }
  }

  state.open.push({
    id,
    symbol: signal.symbol,
    side: signal.side,
    confidence: signal.confidence,
    entry: signal.entry,
    spreadUnits,
    spreadSource,
    // Where that cost came from, in the words a reader needs: a live quote is
    // an observation, a broker's published average is a model. The profile key
    // is kept so the row can still name its broker after a later change.
    costLabel,
    costProfile: spreadSource === "broker-published-average" ? execConfig.costModel : null,
    stop: signal.stop,
    target: signal.target,
    riskReward: signal.riskReward,
    zone: signal.zone,
    // Kept so the win/loss message can say what it was worth, not just R.
    sizing: signal.sizing || null,
    openedAt: signal.at || new Date().toISOString(),
    // The promoted live rule is a limit order at the far edge of the zone.
    // Until a later closed bar touches the limit, this row stays pending and
    // is not scored as a trade.
    pendingLimit,
    limitPrice: pendingLimit ? limitPrice : null,
    signalBarAt: signal.signalBarAt || null,
    expiresAt: signal.expiresAt || null,
    timeframe: signal.timeframe || null,
    rule: signal.rule || null,
  });

  save(state);
  return state.open;
}

/**
 * Did this signal's path touch its stop or its target first?
 *
 * Bars are walked oldest-first and only those at or after the signal's open are
 * used. Returns null when there is no history to judge from.
 */
function roundR(value) {
  // `Number(null)` is 0 and finite, which turned "no reading" into "exactly
  // zero R" — a drift that was never measured would have been averaged in as a
  // flat one. Null in, null out.
  if (value == null) return null;
  const n = Number(value);
  return Number.isFinite(n) ? Number(n.toFixed(4)) : null;
}

function pathOutcome(s, bars, openedAtMs, opts = {}) {
  if (!Array.isArray(bars) || !bars.length) return null;

  // The stop ladder the live book runs (stops.js): break-even at 1R, then 0.5R
  // behind the best price. The tracker has to score the exit the bot would have
  // taken, otherwise its win rate describes a trade nobody placed.
  const entry = Number(s.entry ?? s.price);
  const openedWith = Number(s.stop);
  const risk = Math.abs(entry - openedWith);
  const canTrail = Number.isFinite(entry) && risk > 0;
  const targetR = canTrail && Number.isFinite(Number(s.target)) ? Math.abs(Number(s.target) - entry) / risk : null;
  let stop = openedWith;
  let peakR = 0;
  // Worst excursion since entry, in R. Negative means it went against the
  // trade; zero means the entry was never breached. Stored so an exit can be
  // judged on the whole path, not only on where it happened to end.
  let troughR = 0;
  let first1RAt = null;
  // When the trade first went half an R against, and when it first earned half
  // an R. Stored so a loss can be judged on its order, not only its extremes:
  // "dipped half an R, then never worked" and "worked, then gave it back" are
  // different problems and the stop cannot fix the first one.
  let firstHalfDownAt = null;
  let firstHalfUpAt = null;
  let trailed = false;
  // Half the position is banked at +1R. With `{ partial: false }` the same
  // path is replayed under the old rule, which is the counterfactual the audit
  // compares against — never the number the signal is scored by.
  const withPartial = opts.partial !== false;
  // The break-even step of the ladder is the audit's dial, never the scoring's:
  // the live call passes nothing, so `breakeven` stays true here.
  const breakevenOn = opts.breakeven !== false;
  let breakevenUsed = false;
  const rules = stopsMod.partialRules(opts);
  let partialTaken = false;
  let bankedR = 0;
  let weight = 1;
  const bank = () => {
    if (!withPartial || partialTaken || !canTrail) return;
    partialTaken = true;
    bankedR = rules.fraction * rules.atR;
    weight = 1 - rules.fraction;
  };

  for (const bar of bars) {
    const at = Number(bar.t) < 1e12 ? Number(bar.t) * 1000 : Number(bar.t);
    if (!Number.isFinite(at) || at + 60 * 1000 < openedAtMs) continue;
    const high = Number(bar.h);
    const low = Number(bar.l);
    if (!Number.isFinite(high) || !Number.isFinite(low)) continue;

    const hitStop = s.side === "BUY" ? low <= stop : high >= stop;
    const hitTarget = s.side === "BUY" ? high >= s.target : low <= s.target;

    // Both inside one bar: the order inside the bar is unknown, so take the
    // pessimistic reading. Anything else flatters the strategy.
    if (hitStop) {
      // Labelled by what the exit actually did. A stop trailed past entry has
      // not lost, and one filled exactly at entry has neither won nor lost —
      // counting that as a win inflates the win rate the dashboard reports.
      const better = s.side === "BUY" ? stop > entry : stop < entry;
      const outcome = !canTrail ? "loss" : stop === entry ? "breakeven" : better ? "win" : "loss";
      const stopR = canTrail ? (s.side === "BUY" ? stop - entry : entry - stop) / risk : -1;
      return {
        outcome,
        exit: stop,
        barAt: at,
        trailed,
        mfeR: roundR(peakR),
        maeR: roundR(Math.min(troughR, stopR, 0)),
        targetHit: false,
        breakevenUsed,
        first1RAt,
        firstHalfDownAt,
        firstHalfUpAt,
        bankedR: roundR(bankedR),
        weight,
        partialTaken,
      };
    }
    if (hitTarget) {
      // A target at 2R is only reachable through 1R, so the partial was taken
      // on the way. A bar that touches both the stop and the target was already
      // settled as a loss above, so this is the favourable branch only.
      bank();
      return {
        outcome: "win",
        exit: s.target,
        barAt: at,
        trailed,
        mfeR: roundR(Math.max(peakR, targetR || 0)),
        maeR: roundR(Math.min(troughR, 0)),
        targetHit: true,
        breakevenUsed,
        // A bar that reaches the target crossed +1R too, even if the high was
        // only sampled once in that bar. The delay is the same bar's close.
        first1RAt: first1RAt == null ? at : first1RAt,
        firstHalfDownAt,
        firstHalfUpAt,
        bankedR: roundR(bankedR),
        weight,
        partialTaken,
      };
    }

    if (canTrail) {
      const favourable = s.side === "BUY" ? (high - entry) / risk : (entry - low) / risk;
      const adverse = s.side === "BUY" ? (low - entry) / risk : (entry - high) / risk;
      peakR = Math.max(peakR, favourable);
      troughR = Math.min(troughR, adverse);
      if (first1RAt == null && peakR >= 1) first1RAt = at;
      if (firstHalfDownAt == null && troughR <= -0.5) firstHalfDownAt = at;
      if (firstHalfUpAt == null && peakR >= 0.5) firstHalfUpAt = at;
      if (peakR >= stopsMod.BREAKEVEN_AT_R) breakevenUsed = true;
      if (peakR >= rules.atR) bank();
      const next = stopsMod.protect({
        side: s.side,
        entry,
        stop,
        peakR,
        initialStop: openedWith,
        breakeven: breakevenOn,
      });
      if (next !== stop) trailed = true;
      stop = next;
    }
  }
  // No exit inside the bars seen, but the excursion is still evidence: an
  // expiry or a still-open trade has a best and worst point too.
  return {
    outcome: null,
    mfeR: roundR(peakR),
    maeR: roundR(Math.min(troughR, 0)),
    targetHit: false,
    breakevenUsed,
    trailed,
    first1RAt,
    firstHalfDownAt,
    firstHalfUpAt,
    bankedR: roundR(bankedR),
    weight,
    partialTaken,
  };
}

/**
 * The same signal with its stop left where it opened — the counterfactual that
 * says what the trail was worth. The target and the initial stop are the same
 * levels, so the pair differs in exactly one rule.
 */
function fixedPath(s, bars, openedAtMs) {
  if (!Array.isArray(bars) || !bars.length) return null;
  const entry = Number(s.entry ?? s.price);
  const initialStop = Number(s.stop);
  const risk = Math.abs(entry - initialStop);
  if (!(risk > 0) || !Number.isFinite(Number(s.target))) return null;
  const targetR = Math.abs(Number(s.target) - entry) / risk;

  for (const bar of bars) {
    const at = Number(bar.t) < 1e12 ? Number(bar.t) * 1000 : Number(bar.t);
    if (!Number.isFinite(at) || at + 60 * 1000 < openedAtMs) continue;
    const high = Number(bar.h);
    const low = Number(bar.l);
    if (!Number.isFinite(high) || !Number.isFinite(low)) continue;

    const hitStop = s.side === "BUY" ? low <= initialStop : high >= initialStop;
    const hitTarget = s.side === "BUY" ? high >= s.target : low <= s.target;
    // A bar that touches both is a loss here too, for the same reason.
    if (hitStop) return { outcome: "loss", exit: initialStop, barAt: at, r: -1 };
    if (hitTarget) return { outcome: "win", exit: s.target, barAt: at, r: roundR(targetR) };
  }
  return null;
}

/**
 * The R a replayed path paid, in the same units the live score uses: the part
 * still open at the exit plus whatever was banked at +1R. Used only for the
 * audit's counterfactual pairs, never for the signal's own score.
 */
function pathR(s, path, entry, risk) {
  if (!path || !Number.isFinite(Number(path.exit)) || !(risk > 0)) return null;
  const openLeg =
    ((s.side === "BUY" ? Number(path.exit) - entry : entry - Number(path.exit)) / risk) *
    (Number.isFinite(Number(path.weight)) ? Number(path.weight) : 1);
  const banked = Number.isFinite(Number(path.bankedR)) ? Number(path.bankedR) : 0;
  return Number((openLeg + banked).toFixed(2));
}

/**
 * How far the market had moved, in R, five and fifteen minutes after the
 * signal. Positive means it went with the trade.
 *
 * If the app is systematically late — the zone was right but price had already
 * left it by the time the alert existed — the drift is negative and the fix is
 * an entry at the level rather than at the market. Without this, "the zone
 * failed" and "we arrived after the move" look the same in the journal.
 */
function latenessR(s, bars, openedAtMs) {
  if (!Array.isArray(bars) || !bars.length) return { at5: null, at15: null };
  const entry = Number(s.entry ?? s.price);
  const risk = Math.abs(entry - Number(s.stop));
  if (!(risk > 0) || !Number.isFinite(entry)) return { at5: null, at15: null };

  const moveAt = (minutes) => {
    const target = openedAtMs + minutes * 60000;
    for (const bar of bars) {
      const at = Number(bar.t) < 1e12 ? Number(bar.t) * 1000 : Number(bar.t);
      if (!Number.isFinite(at) || at < target) continue;
      const close = Number(bar.c);
      if (!Number.isFinite(close)) return null;
      return (s.side === "BUY" ? close - entry : entry - close) / risk;
    }
    return null;
  };

  return { at5: roundR(moveAt(5)), at15: roundR(moveAt(15)) };
}

/**
 * Check open signals against current prices and the bars they lived through.
 * @param {Map|object} priceBySymbol
 * @param {number} now
 * @param {{barsFor?: (symbol: string) => Array}} [options]
 * @returns {{resolved: Array, open: Array}}
 */
function update(priceBySymbol, now = Date.now(), options = {}) {
  const barsFor = typeof options.barsFor === "function" ? options.barsFor : null;
  const state = loadRaw();
  const stillOpen = [];
  const resolved = [];
  // The exit rule the executor is running. The partial at +1R belongs to paper
  // only — bridge and direct never split a position — so a real-broker mode is
  // scored at full size even when the partial switch is on. With the partial
  // switched off the tracker must score the full-size rule too, or the two
  // books describe different bots.
  const execConfig = settings.getExecConfig();
  const withPartial = stopsMod.partialActive(execConfig);
  const partialRules = stopsMod.partialRules(execConfig);
  const costConfig = execConfig;
  let dirty = false;

  for (const s of state.open) {
    const price = priceBySymbol instanceof Map ? priceBySymbol.get(s.symbol) : priceBySymbol[s.symbol];
    const bars = barsFor ? barsFor(s.symbol) : null;

    if (s.pendingLimit === true) {
      const limit = Number(s.limitPrice ?? s.entry);
      const signalBarAtMs = Number(s.signalBarAt) || new Date(s.openedAt).getTime();
      const pendingExpiry = Number.isFinite(new Date(s.expiresAt).getTime())
        ? new Date(s.expiresAt).getTime()
        : signalBarAtMs + 7 * 24 * 60 * 60 * 1000;
      const tf = String(s.timeframe || "15m");
      const tfMs = tf === "1h" ? 3600000 : tf === "4h" ? 14400000 : tf === "1d" ? 86400000 : tf === "5m" ? 300000 : 900000;
      let fill = null;
      if (Array.isArray(bars)) {
        for (const b of bars) {
          const at = Number(b.t) < 1e12 ? Number(b.t) * 1000 : Number(b.t);
          if (!Number.isFinite(at) || at <= signalBarAtMs) continue;
          if (at + tfMs > now) continue; // only closed bars can fill a limit
          if (at >= pendingExpiry) break;
          const touched = s.side === "BUY" ? Number(b.l) <= limit : Number(b.h) >= limit;
          if (touched) {
            fill = at;
            break;
          }
        }
      } else if (!Array.isArray(bars) && Number.isFinite(price) && now > signalBarAtMs) {
        const touched = s.side === "BUY" ? price <= limit : price >= limit;
        if (touched) fill = now;
      }
      if (fill == null) {
        if (now >= pendingExpiry) {
          // The limit was never touched inside the hold window: cancel it. An
          // unfilled limit is not a trade and must not enter the history.
          dirty = true;
          continue;
        }
        stillOpen.push(s);
        continue;
      }
      s.pendingLimit = false;
      s.entry = limit;
      s.openedAt = new Date(fill).toISOString();
      s.pendingFilledAt = s.openedAt;
      dirty = true;
    }

    if (!Number.isFinite(price)) {
      stillOpen.push(s);
      continue;
    }

    let outcome = null;
    let exit = null;
    let barAt = null;

    const openedAtMs = new Date(s.openedAt).getTime();
    const expiresMs = Number.isFinite(new Date(s.expiresAt).getTime())
      ? new Date(s.expiresAt).getTime()
      : openedAtMs + EXPIRY_MS;
    const heldBars = s.expiresAt && Array.isArray(bars)
      ? bars.filter((b) => {
          const at = Number(b.t) < 1e12 ? Number(b.t) * 1000 : Number(b.t);
          return Number.isFinite(at) && at <= expiresMs;
        })
      : bars;
    const path = heldBars
      ? pathOutcome(s, heldBars, openedAtMs, {
          partial: withPartial,
          partialFraction: partialRules.fraction,
          partialAtR: partialRules.atR,
        })
      : null;
    // The same path under the full-size rule: the audit's counterfactual, never
    // the number the signal is scored by.
    const fullPath = heldBars ? pathOutcome(s, heldBars, openedAtMs, { partial: false }) : null;
    // The same trade with the stop left at its opening level. Only used for the
    // audit; it can never change how this signal is scored.
    const fixed = path ? fixedPath(s, heldBars, openedAtMs) : null;
    // The same path with the break-even step removed: the trail above 1.5R still
    // runs, the stop just no longer jumps to entry at 1R. That is the pair that
    // says what the break-even rule was worth — the trail's own pair already
    // exists (`noTrailR`) and measures something else.
    const noBreakevenPath = heldBars
      ? pathOutcome(s, heldBars, openedAtMs, {
          partial: withPartial,
          partialFraction: partialRules.fraction,
          partialAtR: partialRules.atR,
          breakeven: false,
        })
      : null;

    if (path && path.outcome) {
      outcome = path.outcome;
      exit = path.exit;
      barAt = path.barAt;
    } else if (s.side === "BUY") {
      if (price <= s.stop) {
        outcome = "loss";
        exit = s.stop;
      } else if (price >= s.target) {
        outcome = "win";
        exit = s.target;
      }
    } else {
      if (price >= s.stop) {
        outcome = "loss";
        exit = s.stop;
      } else if (price <= s.target) {
        outcome = "win";
        exit = s.target;
      }
    }

    const age = now - openedAtMs;
    if (!outcome && now > expiresMs) {
      outcome = "expired";
      exit = price;
    }

    if (outcome) {
      // The R is what the exit actually paid, not what a full target would have
      // paid. With a stop ladder running, a winner that closed at +0.6R must not
      // be booked as the full 2R — that inflates expectancy the same way a
      // break-even counted as a win inflates the win rate.
      const entry = Number(s.entry ?? s.price);
      const risk = Math.abs(entry - Number(s.stop));
      // Only the part of the position still open at the exit earns the exit R;
      // the part banked at +1R already earned its half.
      const openWeight = path && Number.isFinite(Number(path.weight)) ? Number(path.weight) : 1;
      const banked = path && Number.isFinite(Number(path.bankedR)) ? Number(path.bankedR) : 0;
      // What the part still open at the exit earned, on its own.
      const openLegR =
        risk > 0 && Number.isFinite(exit)
          ? ((s.side === "BUY" ? Number(exit) - entry : entry - Number(exit)) / risk) * openWeight
          : null;
      const actualR = openLegR == null ? null : openLegR + banked;
      const drift = bars ? latenessR(s, bars, openedAtMs) : null;
      // The same trade with the whole position still on, for the audit.
      const fullR =
        risk > 0 && fullPath && Number.isFinite(Number(fullPath.exit))
          ? (s.side === "BUY" ? Number(fullPath.exit) - entry : entry - Number(fullPath.exit)) / risk
          : null;
      // What the broker takes, in R: the round trip is one full spread, and lots
      // cancel out, so a market's cost is its spread divided by the stop
      // distance. This is the same cost model the brain's cells are measured
      // with, in the unit the tracker scores in.
      // The spread recorded when the signal opened, when there is one. A live
      // quote read at scoring time describes the hours after the trade, not the
      // moment it paid to get in, and a signal that expired at the rollover
      // would otherwise be charged a spread it never crossed.
      const observed = Number(s.spreadUnits);
      const hasObserved =
        isObservedSpread(s.spreadSource) && Number.isFinite(observed) && observed > 0;
      // A spread copied from the broker's published average at entry is a
      // recorded cost too, but it is a model: never called an observation.
      const hasPublished =
        s.spreadSource === "broker-published-average" && Number.isFinite(observed) && observed > 0;
      const modelSpread = costsMod.spreadInfo(s.symbol, costConfig).units;
      const spread = hasObserved || hasPublished ? observed : modelSpread;
      const costSource = hasObserved
        ? "observed-at-entry"
        : hasPublished
          ? "broker-published-average"
          : "model-at-close";
      const costR =
        risk > 0 && Number.isFinite(Number(spread)) ? Number((Number(spread) / risk).toFixed(4)) : null;
      // An expiry is not a trade result: nothing was closed for a reason, and
      // the floating R at the moment the clock ran out is not something the
      // signal earned. The half banked at +1R *was* closed, though, so that much
      // is real and stays.
      // An expiry is a time stop: the position was closed at the market when
      // the clock ran out, so what it was worth then is what it paid. Booking
      // only the banked half turned every expiry into 0R and made the book look
      // calmer than it was. Old rows without `markedToMarket` keep the 0R
      // reading — they were never measured this way.
      const rMultiple =
        outcome === "expired"
          ? Number((banked + (openLegR || 0)).toFixed(2))
          : actualR != null
            ? Number(actualR.toFixed(2))
            : outcome === "win"
              ? Number(s.riskReward ?? 0.6)
              : outcome === "loss"
                ? -1
                : 0;
      const rNet = costR != null && rMultiple != null ? Number((rMultiple - costR).toFixed(2)) : null;
      // What the same path would have paid with no break-even step. Same partial
      // rule, same bars, one rule different.
      const noBreakevenR = pathR(s, noBreakevenPath, entry, risk);
      // Excursion at the closing price, for the price-based fallback where no
      // candle path was available. It is a one-point measurement, not a path.
      const runningR =
        risk > 0 && Number.isFinite(Number(price))
          ? (s.side === "BUY" ? Number(price) - entry : entry - Number(price)) / risk
          : null;
      resolved.push({
        ...s,
        outcome,
        // Two decimals erased a tight stop (1.095 became 1.1); ten
        // significant digits keep every market's own precision.
        exit: Number(Number(exit).toPrecision(10)),
        priceAtClose: Number(Number(price).toPrecision(10)),
        rMultiple,
        // The same result after the broker is paid. The dashboard, the learner
        // and the gate's live-evidence lane read this; rMultiple is kept so the
        // gross figure and the old rows stay comparable.
        rNet,
        costR,
        // Where that cost came from: a quote recorded at entry, or the model
        // read at scoring time. The audit counts them apart.
        spreadUnits: Number.isFinite(Number(spread)) ? Number(spread) : null,
        spreadSource: s.spreadSource || (hasObserved ? "observed" : "model"),
        costSource,
        // The cost record this close leaves behind, in R. Only an observed
        // quote at entry counts as recorded; the model table is an estimate and
        // says so here. Swap and slippage stay null until something measures
        // them, so a later net figure can never quietly include a guess.
        costDetail: {
          spreadR: costR != null ? costR : null,
          spreadSource: costSource,
          spreadRecorded: hasObserved || hasPublished,
          // Was this an actual quote, or a broker's published average? The
          // page and the book both read this, so a model can never be shown
          // under the words "from a live quote".
          observed: hasObserved,
          costProfile: hasPublished ? s.costProfile || null : null,
          label: hasObserved
            ? "recorded from a live quote"
            : hasPublished
              ? "modelled from broker published average"
              : "cost not recorded",
          swapR: null,
          slippageR: null,
          swapRecorded: false,
          slippageRecorded: false,
          totalR: (hasObserved || hasPublished) && costR != null ? costR : null,
          recorded: hasObserved || hasPublished,
        },
        // Which partial rule this path was scored under, so the audit can price
        // an alternative fraction without re-walking bars it no longer has.
        partialFraction: withPartial ? partialRules.fraction : null,
        partialAtR: withPartial ? partialRules.atR : null,
        markedToMarket: outcome === "expired",
        // Same path, whole position still on: what the partial was worth.
        rFullNoPartial: fullR == null ? null : Number(fullR.toFixed(2)),
        partialTaken: Boolean(path && path.partialTaken),
        // The path, not just the ending: best and worst excursion in R, whether
        // the target itself was touched, whether the stop ladder moved, and how
        // long it took to get 1R. Exits can only be judged from these.
        mfeR: path ? path.mfeR : roundR(runningR == null ? null : Math.max(0, runningR)),
        maeR: path ? path.maeR : roundR(runningR == null ? null : Math.min(0, runningR)),
        targetHit: path ? path.targetHit === true : outcome === "win",
        trailMoved: Boolean(path && path.trailed),
        minutesTo1R:
          path && path.first1RAt ? Math.max(0, Math.round((path.first1RAt - openedAtMs) / 60000)) : null,
        // Same signal, stop never moved. Null when that path never resolved in
        // the bars seen, in which case there is no honest pair to compare.
        noTrailOutcome: fixed ? fixed.outcome : null,
        noTrailR: fixed && Number.isFinite(fixed.r) ? fixed.r : null,
        // The break-even pair. Null when the alternative path never resolved.
        noBreakevenR,
        breakevenUsed: Boolean(path && path.breakevenUsed),
        // The modelled spread this row would have been charged, kept beside the
        // observed one so the cost model can be checked against reality instead
        // of only being used.
        spreadModelUnits: Number.isFinite(Number(modelSpread)) ? Number(modelSpread) : null,
        // Path order, not just the extremes: did it go half an R against
        // before it ever gave half an R back?
        adverseHalfBeforeOneR:
          path == null
            ? null
            : path.firstHalfDownAt != null &&
              (path.first1RAt == null || path.firstHalfDownAt < path.first1RAt),
        adverseHalfBeforeFavourableHalf:
          path == null
            ? null
            : path.firstHalfDownAt != null &&
              (path.firstHalfUpAt == null || path.firstHalfDownAt < path.firstHalfUpAt),
        // Where the market was five and fifteen minutes after the signal.
        drift5mR: drift ? drift.at5 : null,
        drift15mR: drift ? drift.at15 : null,
        resolution: path ? "candles" : "price",
        touchedAt: barAt ? new Date(barAt).toISOString() : null,
        closedAt: new Date(now).toISOString(),
        heldMinutes: Math.round((barAt ? barAt - openedAtMs : age) / 60000),
      });
    } else {
      stillOpen.push(s);
    }
  }

  if (resolved.length || dirty) {
    state.history.push(...resolved);
    state.open = stillOpen;
    save(state);
  }

  return { resolved, open: stillOpen };
}

/**
 * The exit audit: what the closed signals did on the way to their exit.
 *
 * It answers two questions the win rate cannot: how often a trade got to +1R
 * before it ended, and what the stop trail was worth compared with leaving the
 * stop where it opened. The trail comparison is paired — same signal, same
 * bars, only the stop rule differs — and only rows where both paths resolved
 * are counted, so a one-sided sample cannot flatter it.
 *
 * Rows written before this audit existed have no excursion fields. They are
 * counted as excluded, never as zeroes, because "never reached 1R" and "never
 * measured" are different facts.
 */
/**
 * What a different partial fraction would have paid on the same exits.
 *
 * The path is not stored, but it does not need to be for this question. For a
 * trade that banked `f0` of the position at `atR`, the rest earned
 * (r − f0·atR) / (1 − f0) per unit, and a different fraction `f` would have
 * earned f·atR + (1−f)·that. The stop ladder does not depend on how much was
 * banked, so the unchanged remainder exit is the right counterfactual here.
 * The assumptions are stated rather than hidden: only rows that actually took
 * the partial are priced, and their exit is held fixed.
 */
function partialAlternatives(rows) {
  const fractions = [0.25, 0.33, 0.5, 0.67, 0.75];
  let base = 0;
  const totals = fractions.map(() => 0);
  let n = 0;
  for (const h of rows) {
    const f0 = Number.isFinite(Number(h.partialFraction)) ? Number(h.partialFraction) : 0.5;
    const atR = Number.isFinite(Number(h.partialAtR)) ? Number(h.partialAtR) : 1;
    const r = Number(h.rMultiple);
    if (!(f0 > 0) || f0 >= 1 || !Number.isFinite(r)) continue;
    const rest = (r - f0 * atR) / (1 - f0);
    if (!Number.isFinite(rest)) continue;
    n++;
    base += r;
    fractions.forEach((f, i) => {
      totals[i] += f * atR + (1 - f) * rest;
    });
  }
  return fractions.map((fraction, i) => ({
    fraction,
    n,
    totalR: n ? Number(totals[i].toFixed(2)) : null,
    expectancy: n ? Number((totals[i] / n).toFixed(3)) : null,
    deltaVsActual: n ? Number((totals[i] - base).toFixed(2)) : null,
  }));
}

function exitAudit(state = load()) {
  const history = Array.isArray(state.history) ? state.history : [];
  const closed = history.filter(
    (h) => h.outcome === "win" || h.outcome === "loss" || h.outcome === "breakeven" || h.outcome === "expired"
  );
  // `Number(null)` is 0, so an old row with no excursion would otherwise be
  // measured as a trade that never ran — exactly the fact this audit must not
  // invent. Only an actual number counts.
  const hasNumber = (value) => value != null && Number.isFinite(Number(value));
  const measured = closed.filter((h) => hasNumber(h.mfeR));
  const reached1 = measured.filter((h) => Number(h.mfeR) >= 1);
  const targetHit = measured.filter((h) => h.targetHit === true);

  const after1R = { target: 0, trailedWin: 0, breakeven: 0, stopped: 0, expired: 0 };
  for (const h of reached1) {
    if (h.targetHit) after1R.target += 1;
    else if (h.outcome === "win") after1R.trailedWin += 1;
    else if (h.outcome === "breakeven") after1R.breakeven += 1;
    else if (h.outcome === "expired") after1R.expired += 1;
    else after1R.stopped += 1;
  }

  const avg = (values) =>
    values.length ? Number((values.reduce((a, b) => a + b, 0) / values.length).toFixed(2)) : null;
  const pct = (n) => (measured.length ? Number(((n / measured.length) * 100).toFixed(1)) : null);

  // Only rows with both outcomes are a pair. A trail that kept a trade open
  // past the bars we have has no fixed-stop answer, so it cannot vote.
  const trailRows = measured.filter((h) => h.trailMoved === true);
  const paired = measured.filter((h) => hasNumber(h.noTrailR) && hasNumber(h.rMultiple));
  const deltas = paired.map((h) => Number(h.rMultiple) - Number(h.noTrailR));
  const helped = deltas.filter((d) => d > 0.005).length;
  const hurt = deltas.filter((d) => d < -0.005).length;
  const actualR = Number(paired.reduce((a, h) => a + Number(h.rMultiple), 0).toFixed(2));
  const noTrailR = Number(paired.reduce((a, h) => a + Number(h.noTrailR), 0).toFixed(2));

  // What the partial at +1R was worth: same signal, same bars, one rule
  // different. Only rows scored after the rule existed carry the pair.
  const partialRows = measured.filter((h) => h.partialTaken === true);
  // Only rows that actually banked half are a pair. Every row carries the
  // full-size counterfactual, and in bridge and direct mode the two numbers are
  // equal by construction — counting those as "what the partial was worth"
  // would report a comparison between a rule and itself.
  const partialPaired = partialRows.filter((h) => hasNumber(h.rFullNoPartial) && hasNumber(h.rMultiple));
  const partialActualR = Number(partialPaired.reduce((a, h) => a + Number(h.rMultiple), 0).toFixed(2));
  const partialFullR = Number(partialPaired.reduce((a, h) => a + Number(h.rFullNoPartial), 0).toFixed(2));
  // What the break-even step of the ladder was worth. Paired: the same path
  // with the trail still running but the stop left below entry until 1.5R. The
  // trail's pair (`noTrailR`) cannot answer this, because it removes both
  // steps at once.
  const breakevenPairs = measured.filter(
    (h) => hasNumber(h.noBreakevenR) && hasNumber(h.rMultiple)
  );
  const breakevenActualR = Number(
    breakevenPairs.reduce((a, h) => a + Number(h.rMultiple), 0).toFixed(2)
  );
  const breakevenOffR = Number(
    breakevenPairs.reduce((a, h) => a + Number(h.noBreakevenR), 0).toFixed(2)
  );

  // The broker is paid either way; this says what is left after the spread, in
  // the same R the rest of the page reports.
  const netR = measured.filter((h) => hasNumber(h.rNet)).reduce((a, h) => a + Number(h.rNet), 0);
  const grossR = measured.filter((h) => hasNumber(h.rNet)).reduce((a, h) => a + Number(h.rMultiple), 0);

  // Losses by their path, which says what to fix: a loss that never worked
  // (−0.2R or worse at its best) is an entry problem; one that gave back a
  // profit is an exit problem; one between the two is both.
  const losses = measured.filter((h) => h.outcome === "loss");
  const lossPath = {
    neverWorked: losses.filter((h) => Number(h.mfeR) < 0.2).length,
    workedThenLost: losses.filter((h) => Number(h.mfeR) >= 0.2 && Number(h.mfeR) < 1).length,
    gaveBackProfit: losses.filter((h) => Number(h.mfeR) >= 1).length,
    n: losses.length,
  };

  // How far losers ran against the trade. If p90 is well inside −1R, the stop
  // is wider than the market needs and a tighter one would buy R per trade.
  const maeSorted = measured
    .map((h) => Number(h.maeR))
    .filter((v) => Number.isFinite(v))
    .sort((a, b) => a - b);
  const percentile = (p) =>
    maeSorted.length
      ? Number(maeSorted[Math.min(maeSorted.length - 1, Math.floor(p * maeSorted.length))].toFixed(2))
      : null;
  // A lower bound on what a 0.5R stop would have changed, counting only trades
  // that lost and never gave half an R back: those would have exited at −0.5
  // instead of wherever they did. Trades that reached +0.5R before dipping are
  // reported as "at risk" rather than priced, because the bars are gone and the
  // tighter stop would have stopped some of them too.
  const halfStopDelta = measured
    .filter((h) => hasNumber(h.maeR) && hasNumber(h.mfeR) && Number(h.maeR) <= -0.5 && Number(h.mfeR) < 0.5)
    .reduce((a, h) => a + (-0.5 - Number(h.rMultiple)), 0);
  const stops = {
    maeP50: percentile(0.5),
    maeP75: percentile(0.75),
    maeP90: percentile(0.9),
    halfRStop: {
      affected: measured.filter(
        (h) => hasNumber(h.maeR) && hasNumber(h.mfeR) && Number(h.maeR) <= -0.5 && Number(h.mfeR) < 0.5
      ).length,
      deltaR: Number(halfStopDelta.toFixed(2)),
      atRisk: measured.filter(
        (h) => hasNumber(h.maeR) && hasNumber(h.mfeR) && Number(h.maeR) <= -0.5 && Number(h.mfeR) >= 0.5
      ).length,
    },
  };

  // What the partial would have been worth on rows that reached +1R but were
  // scored before the partial existed. Banked half at the level and the same
  // remainder path: 0.5·1 + 0.5·r − r = 0.5·(1 − r). Exact for these rows under
  // the stored path; not a promise about a different one.
  const projectedRows = measured.filter(
    (h) =>
      h.partialTaken !== true &&
      hasNumber(h.mfeR) &&
      Number(h.mfeR) >= 1 &&
      hasNumber(h.rMultiple) &&
      (h.outcome === "win" || h.outcome === "loss" || h.outcome === "breakeven")
  );
  const projectedDelta = projectedRows.reduce((a, h) => a + 0.5 * (1 - Number(h.rMultiple)), 0);

  // How long the trade lived, and what each length of life paid. The average
  // held time says nothing about whether the edge decays; this does.
  const holdBuckets = [
    { label: "under 30 min", max: 30 },
    { label: "30-60 min", max: 60 },
    { label: "1-2 hours", max: 120 },
    { label: "2-4 hours", max: 240 },
    { label: "4-8 hours", max: 480 },
    { label: "8 hours and up", max: Infinity },
  ];
  const holdCurve = holdBuckets.map((b, i) => {
    const lower = i === 0 ? -Infinity : holdBuckets[i - 1].max;
    const rows = measured.filter((h) => {
      const m = Number(h.heldMinutes);
      return Number.isFinite(m) && m > lower && m <= b.max;
    });
    const total = rows.reduce((a, h) => a + (hasNumber(h.rNet) ? Number(h.rNet) : Number(h.rMultiple)), 0);
    const wins = rows.filter((h) => h.outcome === "win").length;
    return {
      label: b.label,
      n: rows.length,
      totalR: Number(total.toFixed(2)),
      avgR: rows.length ? Number((total / rows.length).toFixed(3)) : null,
      winrate: rows.length ? Number(((wins / rows.length) * 100).toFixed(1)) : null,
    };
  });

  const driftRows = measured.filter((h) => hasNumber(h.drift5mR));
  const avgOf = (values) =>
    values.length ? Number((values.reduce((a, b) => a + b, 0) / values.length).toFixed(2)) : null;
  const lateness = {
    n: driftRows.length,
    avg5mR: avgOf(driftRows.map((h) => Number(h.drift5mR))),
    avg15mR: avgOf(
      driftRows.map((h) => Number(h.drift15mR)).filter((v) => Number.isFinite(v))
    ),
    chased: driftRows.filter((h) => Number(h.drift5mR) <= -0.1).length,
    // Does the drift separate the results? Three buckets, net R, sample sizes
    // attached: if the chased bucket is not negative, the entry-timing story is
    // wrong and no chase filter is justified.
    expectancy: [
      { label: "chased (≤ −0.1R)", test: (v) => v <= -0.1 },
      { label: "flat (−0.1 to +0.1R)", test: (v) => v > -0.1 && v < 0.1 },
      { label: "with the trade (≥ +0.1R)", test: (v) => v >= 0.1 },
    ].map((b) => {
      const rows = driftRows.filter((h) => b.test(Number(h.drift5mR)));
      const total = rows.reduce((a, h) => a + (hasNumber(h.rNet) ? Number(h.rNet) : Number(h.rMultiple)), 0);
      const wins = rows.filter((h) => h.outcome === "win").length;
      return {
        label: b.label,
        n: rows.length,
        totalR: Number(total.toFixed(2)),
        avgR: rows.length ? Number((total / rows.length).toFixed(3)) : null,
        winrate: rows.length ? Number(((wins / rows.length) * 100).toFixed(1)) : null,
      };
    }),
    note: "drift is the move in R from the signal price to the close five (and fifteen) minutes later; negative means price was already leaving",
  };

  return {
    closed: closed.length,
    measured: measured.length,
    excluded: closed.length - measured.length,
    reached1R: { n: reached1.length, pct: pct(reached1.length) },
    after1R,
    target: { n: targetHit.length, pct: pct(targetHit.length) },
    neverReached1R: measured.length - reached1.length,
    avgMfeR: avg(measured.map((h) => Number(h.mfeR))),
    avgMaeR: avg(measured.map((h) => Number(h.maeR))),
    avgTimeToExitMinutes: avg(
      measured.map((h) => Number(h.heldMinutes)).filter((n) => Number.isFinite(n))
    ),
    trail: {
      engaged: trailRows.length,
      pairs: paired.length,
      helped,
      hurt,
      same: paired.length - helped - hurt,
      actualR,
      noTrailR,
      deltaR: Number((actualR - noTrailR).toFixed(2)),
    },
    partial: {
      taken: partialRows.length,
      pairs: partialPaired.length,
      actualR: partialActualR,
      fullR: partialFullR,
      deltaR: Number((partialActualR - partialFullR).toFixed(2)),
      // Same exits, other fractions. A measurement, not a proposed change.
      alternatives: partialAlternatives(partialPaired),
      // What the rule would have been worth on the older rows it never scored:
      // the biggest lever the book has, priced rather than asserted.
      projected: {
        n: projectedRows.length,
        deltaR: Number(projectedDelta.toFixed(2)),
        perTrade: projectedRows.length
          ? Number((projectedDelta / projectedRows.length).toFixed(3))
          : null,
      },
    },
    lossPath,
    breakeven: {
      pairs: breakevenPairs.length,
      engaged: breakevenPairs.filter((h) => h.breakevenUsed === true).length,
      actualR: breakevenActualR,
      noBreakevenR: breakevenOffR,
      deltaR: Number((breakevenActualR - breakevenOffR).toFixed(2)),
      note: "paired on the same bars: the stop left below entry until 1.5R instead of moving to break-even at 1R",
    },
    holdCurve,
    stops,
    lateness,
    cost: {
      paid: Number((grossR - netR).toFixed(2)),
      avgCostR:
        measured.filter((h) => hasNumber(h.costR)).length > 0
          ? Number(
              (
                measured.filter((h) => hasNumber(h.costR)).reduce((a, h) => a + Number(h.costR), 0) /
                measured.filter((h) => hasNumber(h.costR)).length
              ).toFixed(3)
            )
          : null,
      grossR: Number(grossR.toFixed(2)),
      netR: Number(netR.toFixed(2)),
      observedSpreadRows: measured.filter((h) => isObservedSpread(h.spreadSource)).length,
      modelledSpreadRows: measured.filter((h) => !isObservedSpread(h.spreadSource)).length,
      // Does the model agree with the quotes the app actually saw? Without this,
      // every net R figure is the model grading its own homework.
      observedVsModel: (() => {
        const rows = measured.filter(
          (h) =>
            isObservedSpread(h.spreadSource) &&
            hasNumber(h.spreadUnits) &&
            hasNumber(h.spreadModelUnits) &&
            Number(h.spreadModelUnits) > 0 &&
            Number(h.spreadUnits) > 0
        );
        if (!rows.length) {
          return {
            n: 0,
            avgObserved: null,
            avgModel: null,
            ratio: null,
            note: "no row has a spread observed from a live quote yet — a model or override spread is not a measurement of the market",
          };
        }
        const observed = rows.reduce((a, h) => a + Number(h.spreadUnits), 0) / rows.length;
        const modelled = rows.reduce((a, h) => a + Number(h.spreadModelUnits), 0) / rows.length;
        return {
          n: rows.length,
          avgObserved: Number(observed.toFixed(6)),
          avgModel: Number(modelled.toFixed(6)),
          ratio: modelled > 0 ? Number((observed / modelled).toFixed(2)) : null,
          note: "ratio above 1 means the book was charged less than the model would have charged; below 1 means net R is optimistic",
        };
      })(),
    },
  };
}

function stats() {
  const state = load();
  const closed = state.history.filter((h) => h.outcome === "win" || h.outcome === "loss");
  const wins = closed.filter((h) => h.outcome === "win").length;
  const losses = closed.filter((h) => h.outcome === "loss").length;
  const totalR = state.history.reduce((a, h) => a + (h.rMultiple || 0), 0);

  return {
    open: state.open.length,
    wins,
    losses,
    expired: state.history.filter((h) => h.outcome === "expired").length,
    winrate: closed.length ? Number(((wins / closed.length) * 100).toFixed(1)) : null,
    totalR: Number(totalR.toFixed(2)),
    recent: state.history.slice(-10).reverse(),
    openTrades: state.open,
  };
}

module.exports = { add, update, stats, load, loadRaw, exitAudit, isObservedSpread };
