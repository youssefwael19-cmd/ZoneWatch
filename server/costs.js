/**
 * Broker costs — what a trade pays before it can pay you.
 *
 * The app's own P&L used to ignore the broker entirely, which flatters every
 * result: a 2R winner is not 2R once the spread and commission are taken out,
 * and a market whose average winner is smaller than its spread can never be
 * worth trading no matter how good the win rate looks.
 *
 * Spread comes from two places, best first:
 *
 *   1. the bridge's live reading of the account's own spread (Exness, via MT5),
 *      when it is fresh — this is the real number, including news widening;
 *   2. the table below, in price units, so it scales correctly with lot size
 *      and contract size. It is a starting point, not a quote feed.
 *
 * Commission is per lot, round turn (zero on Exness standard accounts, a few
 * dollars on raw-spread accounts). Swap is per lot per night held; it is
 * instrument- and direction-dependent and sometimes a credit, so it defaults to
 * zero and is configured rather than guessed.
 *
 * Slippage is the third cost, and the one a backtest forgets. A market order
 * does not fill at the price the app was looking at: it fills at whatever the
 * book offers when it arrives, always against the trader. It is modelled as a
 * multiple of the spread (a quarter of it by default), which scales with the
 * market instead of being a fixed number of pips that is too big for gold and
 * too small for the Nasdaq. Per-symbol overrides are allowed the same way
 * spreads are.
 */

const SPREADS = {
  XAUUSD: 0.3, // 30 cents per ounce, typical standard-account gold spread
  NASDAQ: 1.5, // index points
  EURUSD: 0.00012, // 1.2 pips
  GBPUSD: 0.00014,
  USDJPY: 0.014,
  AUDUSD: 0.00016,
  USDCAD: 0.00018,
  USDCHF: 0.00018,
  AUDJPY: 0.02,
  NZDJPY: 0.02,
  // Bitcoin is quoted in dollars, so this is dollars per coin. It is the
  // widest spread here and widens further around news, which is why a stop
  // measured against it has to be correspondingly far away.
  BTCUSD: 25,
};

/**
 * Fallback stop distances, in price units, for the break-even table when there
 * is no closed or live signal to measure. Roughly a 20-point gold stop, a
 * 100-point index stop and a 20-pip FX stop — labelled as an assumption
 * wherever it is used.
 */
const DEFAULT_STOPS = {
  XAUUSD: 20,
  NASDAQ: 100,
  EURUSD: 0.002,
  GBPUSD: 0.002,
  USDJPY: 0.2,
  AUDUSD: 0.002,
  USDCAD: 0.002,
  USDCHF: 0.002,
  AUDJPY: 0.2,
  NZDJPY: 0.2,
  BTCUSD: 600,
};

const LIVE_MAX_AGE_MS = 15 * 60 * 1000;

// A stop closer than this many spreads is not a trade, it is a donation: the
// broker's own charge plus one ordinary tick reaches it before the setup has
// had a chance to work. Four is a floor, not a target — the EURUSD signal of
// 20 Nov risked 3.6 pips against a 1.2-pip spread and was stopped in three
// minutes.
const MIN_STOP_SPREAD_MULTIPLE = 4;

// How far a market fill may slip, as a fraction of the spread. A quarter is a
// deliberate middle: retail FX usually fills inside it, a stop order during a
// news spike can blow well past it, and a model that is right on average is
// more useful than one that is optimistic on every trade.
const SLIPPAGE_SPREAD_MULTIPLE = 0.25;

function costConfig(config) {
  const costs = (config && config.costs) || {};
  const multiple = Number(costs.slippageSpreadMultiple);
  return {
    spreads: costs.spreads && typeof costs.spreads === "object" ? costs.spreads : {},
    commissionPerLot: Number(costs.commissionPerLot) || 0,
    swapPerLotPerNight: Number(costs.swapPerLotPerNight) || 0,
    slippage: costs.slippage && typeof costs.slippage === "object" ? costs.slippage : {},
    slippageSpreadMultiple:
      Number.isFinite(multiple) && multiple >= 0 ? multiple : SLIPPAGE_SPREAD_MULTIPLE,
  };
}

/**
 * Spread in price units, and where it came from.
 * @param {object} [live] map of symbol -> { price, at } read from the bridge
 */
function spreadInfo(symbol, config, live) {
  const reading = live && live[symbol];
  if (reading && Number.isFinite(Number(reading.price))) {
    const at = new Date(reading.at).getTime();
    if (Number.isFinite(at) && Date.now() - at <= LIVE_MAX_AGE_MS) {
      return { units: Number(reading.price), source: "broker" };
    }
  }

  const { spreads } = costConfig(config);
  const override = Number(spreads[symbol]);
  if (Number.isFinite(override) && override >= 0) return { units: override, source: "override" };

  const modelled = SPREADS[symbol];
  if (Number.isFinite(modelled)) return { units: modelled, source: "model" };
  return { units: null, source: "unknown" };
}

/** Spread in price units for a symbol. Kept for callers that want just the number. */
function spreadFor(symbol, config, live) {
  return spreadInfo(symbol, config, live).units;
}

/**
 * Is this stop too tight to survive the cost of opening the trade?
 *
 * Distance is measured from entry to stop, so it holds for both directions.
 * When the spread is unknown nothing is refused — an unknown cost is not
 * evidence of a thin stop.
 */
function thinStop({ symbol, entry, stop, config, live, multiple = MIN_STOP_SPREAD_MULTIPLE }) {
  const spread = spreadInfo(symbol, config, live);
  const distance = Math.abs(Number(stop) - Number(entry));
  const spreadUnits = Number(spread.units);
  if (!Number.isFinite(distance) || distance <= 0 || !Number.isFinite(spreadUnits) || spreadUnits <= 0) {
    return {
      thin: false,
      distance: null,
      spreadUnits: spread.units,
      spreadSource: spread.source,
      ratio: null,
      required: null,
      multiple,
    };
  }
  return {
    thin: distance < spreadUnits * multiple,
    distance,
    spreadUnits,
    spreadSource: spread.source,
    ratio: Number((distance / spreadUnits).toFixed(2)),
    required: Number((spreadUnits * multiple).toFixed(8)),
    multiple,
  };
}

/**
 * How far a market order fills past the price the app saw, in price units.
 *
 * Best first: an explicit per-symbol override, then the same fraction of the
 * spread the broker is actually quoting. With no spread known there is nothing
 * to scale against, so it returns zero rather than inventing a number — the
 * trade still pays the spread itself.
 */
function slippageInfo(symbol, config, live) {
  const { slippage, slippageSpreadMultiple } = costConfig(config);
  const override = Number(slippage[symbol]);
  if (Number.isFinite(override) && override >= 0) return { units: override, source: "override" };

  const spread = spreadInfo(symbol, config, live);
  if (Number.isFinite(spread.units)) {
    return {
      units: Number((spread.units * slippageSpreadMultiple).toFixed(8)),
      source: "model",
      multiple: slippageSpreadMultiple,
      spreadSource: spread.source,
    };
  }
  return { units: 0, source: "unknown", multiple: slippageSpreadMultiple };
}

/**
 * Is the broker quoting a spread far wider than this market's normal one?
 *
 * The table below is a constant, so it can describe a quiet afternoon but
 * never the 21:00 UTC rollover or a news spike, which is exactly when the
 * spread widens and the app would otherwise enter. Only a fresh live reading
 * can answer this: with no reading there is no evidence of a wide spread, and
 * the guard stays quiet rather than refusing on a guess.
 *
 * The baseline is the same fallback `spreadInfo` would use — a configured
 * per-symbol spread, else the modelled table — so the ratio compares the live
 * quote with what the app would otherwise have charged.
 */
function spreadGuard({ symbol, config, live, multiple = null, baseline = null } = {}) {
  const guard = (config && config.spreadGuard) || {};
  // `Number(null)` and `Number(undefined)` are 0/NaN, and a zero multiple
  // would block every quote: only a positive, finite override counts.
  const explicit = Number(multiple);
  const configured = Number(guard.maxMultiple);
  const maxMultiple =
    Number.isFinite(explicit) && explicit > 0
      ? explicit
      : Number.isFinite(configured) && configured > 0
        ? configured
        : 3;
  const enabled = guard.enabled !== false;

  const reading = live && live[symbol];
  const at = reading ? new Date(reading.at).getTime() : NaN;
  const fresh = Number.isFinite(at) && Date.now() - at <= LIVE_MAX_AGE_MS;
  const liveUnits = reading && fresh && Number.isFinite(Number(reading.price)) ? Number(reading.price) : null;

  const { spreads } = costConfig(config);
  const override = Number(spreads[symbol]);
  // Best baseline: what this market usually quotes at this hour (observed),
  // then a configured override, then the modelled table. The observed value
  // makes "wide" mean wide for this hour rather than wide for the market.
  const observed = Number(baseline);
  const baselineUnits =
    Number.isFinite(observed) && observed > 0
      ? observed
      : Number.isFinite(override) && override > 0
        ? override
        : SPREADS[symbol];

  if (!enabled || liveUnits == null || !(Number(baselineUnits) > 0)) {
    return {
      blocked: false,
      active: enabled,
      liveUnits,
      baselineUnits: Number.isFinite(baselineUnits) ? baselineUnits : null,
      ratio: null,
      maxMultiple,
      reason: null,
    };
  }

  const ratio = Number((liveUnits / baselineUnits).toFixed(2));
  const blocked = ratio >= maxMultiple;
  return {
    blocked,
    active: true,
    liveUnits,
    baselineUnits,
    ratio,
    maxMultiple,
    reason: blocked
      ? `spread is ${ratio}× its normal quote (${liveUnits} live vs ${baselineUnits} baseline, guard ${maxMultiple}×)`
      : null,
  };
}

/**
 * Cost charged when the position opens: the half-spread on entry plus the
 * round-turn commission. The exit half of the spread is charged on close.
 *
 * @param {{symbol: string, lots: number, valuePerUnit: number, config?: object, live?: object}} args
 */
function entryCost({ symbol, lots, valuePerUnit, config, live }) {
  const spread = spreadInfo(symbol, config, live);
  const { commissionPerLot } = costConfig(config);
  const halfSpread = Number.isFinite(spread.units) ? (spread.units / 2) * lots * valuePerUnit : 0;
  const commission = commissionPerLot * lots;
  return {
    spreadUnits: spread.units,
    spreadSource: spread.source,
    spread: Number(halfSpread.toFixed(2)),
    commission: Number(commission.toFixed(2)),
    total: Number((halfSpread + commission).toFixed(2)),
    known: Number.isFinite(spread.units),
  };
}

/** The other half of the spread, plus swap for however many nights it slept. */
function exitCost({ symbol, lots, valuePerUnit, nights = 0, config, live }) {
  const spread = spreadInfo(symbol, config, live);
  const { swapPerLotPerNight } = costConfig(config);
  const halfSpread = Number.isFinite(spread.units) ? (spread.units / 2) * lots * valuePerUnit : 0;
  const swap = swapPerLotPerNight * lots * Math.max(0, nights);
  return {
    spread: Number(halfSpread.toFixed(2)),
    swap: Number(swap.toFixed(2)),
    total: Number((halfSpread + swap).toFixed(2)),
  };
}

function money(n) {
  return Number((Number(n) || 0).toFixed(2));
}

/**
 * Today's closed trades, split into what the market gave and what the broker
 * took. The question it answers is the one that matters: does a typical winner
 * still win after the broker is paid?
 */
function summarize(closed = [], config = null, live = null, now = new Date()) {
  const today = now.toISOString().slice(0, 10);
  const rows = (closed || []).filter((c) => String(c.closedAt || "").slice(0, 10) === today);

  const wins = rows.filter((c) => c.outcome === "win");
  const losses = rows.filter((c) => c.outcome === "loss");

  const gross = money(rows.reduce((a, c) => a + Number(c.grossPnl != null ? c.grossPnl : c.pnl), 0));
  const cost = money(rows.reduce((a, c) => a + Number(c.cost || 0), 0));
  const net = money(rows.reduce((a, c) => a + Number(c.pnl || 0), 0));

  const winGross = money(wins.reduce((a, c) => a + Number(c.grossPnl != null ? c.grossPnl : c.pnl), 0));
  const winCost = money(wins.reduce((a, c) => a + Number(c.cost || 0), 0));
  const lossGross = money(losses.reduce((a, c) => a + Number(c.grossPnl != null ? c.grossPnl : c.pnl), 0));
  const lossCost = money(losses.reduce((a, c) => a + Number(c.cost || 0), 0));

  // Slippage never appears in `cost` — it is already inside the fill prices —
  // so it is summed separately to show how much of a result the fill assumed.
  const slippage = money(rows.reduce((a, c) => a + Number(c.slippageMoney || 0) + Number(c.gapMoney || 0), 0));

  const avgCost = rows.length ? money(cost / rows.length) : null;
  const avgWinGross = wins.length ? money(winGross / wins.length) : null;
  const avgWinNet = wins.length ? money((winGross - winCost) / wins.length) : null;

  // The specific question: can the winners pay the broker on their own?
  const winnersCoverBroker = wins.length ? money(winGross - winCost) > 0 : null;
  const winnersCoverEverything = wins.length ? money(winGross - cost) > 0 : null;

  return {
    date: today,
    trades: rows.length,
    wins: wins.length,
    losses: losses.length,
    gross,
    cost,
    slippage,
    net,
    winGross,
    winCost,
    lossGross,
    lossCost,
    avgCost,
    avgWinGross,
    avgWinNet,
    // Did the winners, after their own costs, still make money?
    winnersCoverBroker,
    // Did the winners pay for every trade taken today, winners and losers?
    winnersCoverEverything,
    model: costConfig(config),
  };
}

/**
 * Break-even table: for each market, the spread expressed in R (lots cancel
 * out, so it depends only on the stop distance), the win rate needed to cover
 * costs at a target R multiple, and the expectancy at a reference win rate.
 *
 * @param {object} args
 * @param {Array<{symbol: string, label?: string, valuePerUnit: number, stopDistance: number|null, stopSource: string}>} args.markets
 * @param {object} args.config exec config
 * @param {object} [args.live] live spreads from the bridge
 * @param {number} [args.targetR] reward multiple (default 2)
 * @param {number} [args.referenceWinRate] win rate to project at (default 0.40)
 *   A round sensitivity reference, not a measured edge. The lab is the source of
 *   measured win rates; this column only answers "what would this cost at 40%?".
 */
function breakEvenTable({
  markets = [],
  config = null,
  live = null,
  targetR = 2,
  referenceWinRate = 0.4,
} = {}) {
  const { commissionPerLot } = costConfig(config);

  const rows = markets.map((m) => {
    const spread = spreadInfo(m.symbol, config, live);
    const stop = Number(m.stopDistance);
    const perUnit = Number(m.valuePerUnit);

    if (!Number.isFinite(stop) || stop <= 0 || !Number.isFinite(perUnit) || perUnit <= 0) {
      return {
        symbol: m.symbol,
        label: m.label || m.symbol,
        stopDistance: null,
        stopSource: m.stopSource,
        spreadUnits: spread.units,
        spreadSource: spread.source,
        costR: null,
        breakEvenWinRate: null,
        expectancy: null,
      };
    }

    // Cost in R: the spread is (spreadUnits × lots × valuePerUnit), risk is
    // (stop × lots × valuePerUnit), so lots and value cancel out entirely.
    const spreadR = Number.isFinite(spread.units) ? spread.units / stop : 0;
    const commissionR = commissionPerLot / (stop * perUnit);
    const costR = spreadR + commissionR;

    // p·targetR − (1−p)·1 − costR = 0  →  p = (1 + costR) / (1 + targetR)
    const breakEvenWinRate = (1 + costR) / (1 + targetR);
    const expectancy = referenceWinRate * targetR - (1 - referenceWinRate) - costR;

    return {
      symbol: m.symbol,
      label: m.label || m.symbol,
      stopDistance: stop,
      stopSource: m.stopSource,
      spreadUnits: spread.units,
      spreadSource: spread.source,
      costR: Number(costR.toFixed(4)),
      breakEvenWinRate: Number((breakEvenWinRate * 100).toFixed(2)),
      expectancy: Number(expectancy.toFixed(3)),
      expectancyGross: Number((referenceWinRate * targetR - (1 - referenceWinRate)).toFixed(3)),
    };
  });

  return {
    targetR,
    referenceWinRate,
    commissionPerLot,
    rows,
    note:
      "Cost is charged in R, so lot size cancels out: a tighter stop makes the same spread a bigger share of the risk. Break-even assumes the app's 1:2 target and stops winning full R.",
  };
}

/**
 * Is the target big enough to pay for the round trip?
 *
 * The spread is a fixed cost in price units, so in R it grows as the stop
 * tightens and as the target shrinks. BTCUSD's modelled cost is 0.061R against
 * a measured 0.06R gross — a market that is at break-even before anything else
 * goes wrong. This makes that comparison explicit and refusable, at a multiple
 * the owner sets. Zero means off: the observation that would choose a number
 * (a real bid/ask spread) is still missing, so nothing is refused on a model.
 *
 * @param {object} o
 * @param {string} o.symbol
 * @param {number} o.entry
 * @param {number} o.stop
 * @param {number} o.target
 * @param {object} o.config
 * @param {object} [o.live]  live spreads, if the executor has them
 */
function edgeGuard({ symbol, entry, stop, target, config, live = null } = {}) {
  const multiple = Number(config && config.minEdgeCostMultiple);
  const active = Number.isFinite(multiple) && multiple > 0;
  const risk = Math.abs(Number(entry) - Number(stop));
  const targetR =
    risk > 0 && Number.isFinite(Number(target))
      ? Math.abs(Number(target) - Number(entry)) / risk
      : null;
  const spread = spreadInfo(symbol, config, live);
  const costR = risk > 0 && Number.isFinite(Number(spread.units)) ? Number(spread.units) / risk : null;
  const requiredR = active && costR != null ? multiple * costR : null;
  if (!active || targetR == null || costR == null) {
    return { active, blocked: false, targetR, costR, requiredR, multiple: active ? multiple : null, reason: null };
  }
  const blocked = targetR < requiredR;
  return {
    active,
    blocked,
    multiple,
    targetR: Number(targetR.toFixed(3)),
    costR: Number(costR.toFixed(4)),
    requiredR: Number(requiredR.toFixed(4)),
    reason: blocked
      ? `edge too small: target ${targetR.toFixed(2)}R is inside ${multiple}× the round-trip cost (${costR.toFixed(3)}R)`
      : null,
  };
}

module.exports = {
  SPREADS,
  DEFAULT_STOPS,
  LIVE_MAX_AGE_MS,
  SLIPPAGE_SPREAD_MULTIPLE,
  MIN_STOP_SPREAD_MULTIPLE,
  spreadInfo,
  spreadFor,
  thinStop,
  slippageInfo,
  spreadGuard,
  edgeGuard,
  entryCost,
  exitCost,
  summarize,
  breakEvenTable,
  costConfig,
};
