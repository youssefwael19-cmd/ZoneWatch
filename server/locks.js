/**
 * Why each market is quiet.
 *
 * Every gate in this app is silent by design: when nothing is proven, nothing
 * is sent, and when a market is held there is no message saying so. That is
 * the right behaviour and the wrong user experience — a working app and a
 * broken one both show an empty signal list.
 *
 * This turns the gates into one sentence per market: the first lock that would
 * stop a setup there, and the state of every lock behind it. It is a reading,
 * never a decision: it cannot approve or refuse anything, and it is computed
 * from the same stored state the gates themselves use.
 *
 * The order is the order the watcher applies them, so the first held lock is
 * the one that actually did the stopping. Three gates cannot be judged without
 * a setup in hand — the reaction confirmation, the thin-stop check and the
 * learner's mute all need a direction, an entry and a stop — so they are named
 * on the card but left out of the chain instead of being guessed at.
 */

const NAMES = {
  market: "Market hours",
  feed: "Live feed",
  news: "News blackout",
  guard: "Daily loss guard",
  lab: "Strategy lab",
  correlation: "Correlation",
  brain: "Proven rule",
  chop: "Chop rule",
  cooldown: "Cooldown",
};

/** Gates that only exist once there is a setup to judge. */
const PER_SETUP = ["Reaction confirmation", "Thin stop", "Learner mute"];

/* The sample the lab's own edge gate requires before a verdict can pause. */
const MIN_EDGE_PAUSE_TRADES = 100;

/** Only a full-sample lab rule can pause a market; daily-rule markets never do. */
function edgePauseHolds(facts = {}) {
  if (facts.dailyRule) return false;
  const p = facts.edgePause;
  if (!p || p.paused !== true) return false;
  return Number.isFinite(Number(p.n)) && Number(p.n) >= MIN_EDGE_PAUSE_TRADES;
}

/* The states a lock can be in, worst first. */
const HELD = "held"; // stops every setup in this market
const PARTIAL = "partial"; // stops some setups, named in the detail
const OPEN = "open"; // not in the way

function diagnoseMarket(facts = {}) {
  const locks = [];
  const put = (id, state, detail) =>
    locks.push({ id, name: NAMES[id], state, detail: String(detail || "") });

  put(
    "market",
    facts.marketOpen === false ? HELD : OPEN,
    facts.marketOpen === false
      ? facts.marketReason || "the market is closed"
      : facts.marketNote || "open"
  );

  put(
    "feed",
    facts.feedStale ? HELD : OPEN,
    facts.feedStale
      ? facts.feedDetail || "the price feed has stopped ticking"
      : "prices ticking"
  );

  put(
    "news",
    facts.newsActive ? HELD : OPEN,
    facts.newsActive ? facts.newsDetail || "news blackout" : "no blackout"
  );

  put(
    "guard",
    facts.guardStop ? HELD : OPEN,
    facts.guardStop ? facts.guardReason || "daily loss limit" : "nothing hit today"
  );

  // The lab is the outermost lock that talks about the market itself: a market
  // it has measured as having no edge is silenced before any setup is looked
  // at. A market running a daily rule is traded by that rule, so the old zone
  // lab verdict is not a pause for it. An explicit override posts them
  // anyway, clearly labelled — that is a delivery promise, so it is reported
  // as partial rather than open.
  if (facts.dailyRule) {
    put("lab", OPEN, "daily rule live — lab pause does not apply");
  } else if (edgePauseHolds(facts)) {
    // Paused by the market's own edge test: "no edge" with negative net
    // expectancy. Hard stop, with the figure that caused it. A fresh test
    // that clears the gate lifts it without anyone editing a list.
    put(
      "lab",
      HELD,
      facts.edgePause.reason ||
        `paused by the edge test: ${facts.edgePause.expectancy}R per trade net`
    );
  } else if (facts.labTradable === true) {
    put("lab", OPEN, facts.labVerdict ? `edge: ${facts.labVerdict}` : "edge measured");
  } else if (facts.unproven) {
    // The explicit override is a delivery promise, even when the lab has no
    // verdict at all: the signal goes out labelled unproven.
    put("lab", PARTIAL, `${facts.labVerdict || "no measured edge"} — posted anyway, labelled unproven`);
  } else if (facts.exploreBrake && facts.exploreBrake.paused) {
    // The lane paused this market on its own record. That is a hard stop, and
    // the reason is the whole point: a market that stops exploring silently
    // looks the same as one the lab is still testing.
    put("lab", HELD, facts.exploreBrake.reason || "exploration is paused in this market");
  } else if (facts.exploreAvailable) {
    // The lab said no, or has not tested the market yet, but the exploration
    // budget is still open: the market is not silent, it is reduced to one
    // small evidence trade.
    put(
      "lab",
      PARTIAL,
      `${facts.labTradable == null ? "not tested yet" : facts.labVerdict || "no measured edge"} — exploration only: one quarter-size trade to gather evidence`
    );
  } else if (facts.labTradable == null) {
    // No verdict is not a licence to trade. The old card said "allowed until it
    // is"; that was the fail-open hole this gate exists to close.
    put("lab", HELD, "not tested yet — held until the lab measures it");
  } else {
    put("lab", HELD, facts.labVerdict || "no measured edge");
  }

  put(
    "correlation",
    facts.correlatedWith ? HELD : OPEN,
    facts.correlatedWith
      ? `${facts.correlatedWith} alerted in the same group minutes ago`
      : "no group member just alerted"
  );

  if (facts.dailyRule) {
    put("brain", OPEN, "daily rule live — not gated by the brain or exploration");
  } else if (facts.brainGateOn === false) {
    put("brain", OPEN, "gate switched off");
  } else if (facts.brainChampion) {
    put(
      "brain",
      OPEN,
      `${facts.brainChampion.name} is proven in ${facts.brainCondition}` +
        (facts.brainChampion.n ? ` (${facts.brainChampion.n} trades)` : "")
    );
  } else if (facts.brainAdjacent) {
    put(
      "brain",
      PARTIAL,
      `nothing proven in ${facts.brainCondition}; ${facts.brainAdjacent.name} next door buys half size`
    );
  } else if (facts.exploreBrake && facts.exploreBrake.paused) {
    // The lane is paused here, so the budget cannot rescue the market.
    put("brain", HELD, "exploration is paused in this market, so no small trade can gather evidence");
  } else if (facts.exploreAvailable) {
    // A refusal is still a refusal, but the exploration budget means the market
    // is not silent: one small evidence trade can still be taken, and the card
    // must not call that "held".
    put(
      "brain",
      PARTIAL,
      facts.brainCondition
        ? `no rule is proven in ${facts.brainCondition} — exploration can still take one quarter-size trade`
        : "this market has not been measured yet — exploration can still take one quarter-size trade"
    );
  } else {
    put(
      "brain",
      HELD,
      facts.brainCondition
        ? `no rule has been measured to work in ${facts.brainCondition}`
        : "this market has not been measured yet"
    );
  }

  put(
    "chop",
    facts.chopHeld ? PARTIAL : OPEN,
    facts.chopHeld
      ? "scalp setups are refused in a ranging-volatile tape; wider setups still get through"
      : "no scalp veto"
  );

  put(
    "cooldown",
    facts.cooldownMinutes != null ? HELD : OPEN,
    facts.cooldownMinutes != null
      ? `a signal went out ${facts.cooldownMinutes} min ago; the next can follow shortly`
      : "no recent signal"
  );

  const firstHeld = locks.find((l) => l.state === HELD) || null;
  const firstPartial = locks.find((l) => l.state === PARTIAL) || null;
  const state = firstHeld ? HELD : firstPartial ? PARTIAL : OPEN;

  return {
    symbol: facts.symbol,
    label: facts.label || facts.symbol,
    state,
    stoppedBy: firstHeld ? firstHeld.name : null,
    headline: firstHeld
      ? firstHeld.detail
      : firstPartial
        ? firstPartial.detail
        : "nothing is standing in the way",
    openLocks: locks.filter((l) => l.state === OPEN).length,
    totalLocks: locks.length,
    locks,
  };
}

/** One row per market, plus the counts the card shows above them. */
function explain(factsList = []) {
  const rows = (factsList || []).map(diagnoseMarket);
  return {
    rows,
    perSetup: PER_SETUP,
    open: rows.filter((r) => r.state === OPEN).length,
    partial: rows.filter((r) => r.state === PARTIAL).length,
    held: rows.filter((r) => r.state === HELD).length,
    at: new Date().toISOString(),
  };
}

module.exports = { diagnoseMarket, explain, PER_SETUP, NAMES, HELD, PARTIAL, OPEN };
