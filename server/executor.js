/**
 * The executor: turns an alert into an order, with the guards that make it
 * survivable.
 *
 * Two modes:
 *   paper  — nothing leaves the app. Orders are filled at the signal price
 *            moved against the trade by slippage, resolved against live quotes
 *            and, when the market gaps through a stop, filled at the price it
 *            gapped to rather than at the stop. The whole chain (sizing,
 *            stops, limits, costs) can be proved before real money is involved.
 *   bridge — a POST to a small service running on the machine that has
 *            MetaTrader 5 open and logged in (see bridge/mt5_bridge.py). MT5
 *            has no public REST API and its Python package is Windows-only, so
 *            the terminal has to live somewhere and be spoken to. The terminal
 *            holds the stop and the target and fills them itself, so the app
 *            only settles a bridge position once the bridge reports it gone,
 *            at the price the terminal's deal history recorded.
 *   direct — the broker's own REST API (see server/brokers), for an account
 *            with no terminal at all. The app places the order from the cloud
 *            and the broker holds the stop and target, so nothing has to stay
 *            switched on at home. Same guards, same sizing, same ledger.
 *
 * The guards are deliberately absolute — every one of them can only ever
 * refuse an order, never invent one:
 *   - off by default
 *   - nothing at all while the brain gate is silent for that market
 *   - 0.5% of equity risked per trade, sized from the real stop distance
 *   - a hard daily loss limit, after which it stops for the rest of the day
 *   - a maximum number of open positions
 *   - one position per market at a time, checked against the app ledger and
 *     the broker's own open positions
 *   - a kill switch that survives restarts
 */

const { writeJson } = require("./atomicWrite");
const cycleCache = require("./cycleCache");
const stateFiles = require("./stateFiles");
const settings = require("./settings");
const exposureMod = require("./exposure");
const costsMod = require("./costs");
const spreadstats = require("./spreadstats");
const dailyRuleMod = require("./dailyrule");
const orderAttempts = require("./orderAttempts");
const labMod = require("./lab");
const marketCalendar = require("./marketCalendar");
const market = require("./market");
const brokers = require("./brokers");
const stopsMod = require("./stops");

const FILE = require("./stateDir").file("executor.json");

// Rough value of one unit of price for one lot, per instrument family. Used to
// convert a stop distance into a position size. Exness contract sizes vary by
// account type, so this is deliberately conservative and adjustable.
const VALUE_PER_UNIT = {
  XAUUSD: 100,
  GOLD: 100,
  NASDAQ: 1,
  US100: 1,
  USTEC: 1,
  // One lot of bitcoin is one coin, so a $1 move is $1 per lot.
  BTCUSD: 1,
};
const DEFAULT_VALUE_PER_UNIT = 1;

// Exness appends a suffix to instrument names (XAUUSDm, NAS100m ...) and calls
// the Nasdaq something else entirely. Overridable in settings.
const EXNESS_NAMES = { NASDAQ: "USTEC" };

// Demo-only rules that place real orders on the Exness demo account. They are
// separate from the live daily rules and keep their own 0.01-lot positions.
const DEMO_RULE_IDS = new Set([
  "gold-strong-day-break-sameday-v1",
  "gold-everyday-drift-v1",
]);

function isDemoRuleSignal(signal) {
  return Boolean(
    signal &&
      signal.demoOnly === true &&
      signal.source === "demo-rule" &&
      DEMO_RULE_IDS.has(String(signal.rule || ""))
  );
}

function isDemoRuleOrder(order) {
  return Boolean(order && order.demoRule && DEMO_RULE_IDS.has(String(order.rule || "")));
}

/*
 * The ledger is read several times inside one cycle (mark, trail, reconcile,
 * status) and only ever changed by this process. Re-parsing the same bytes each
 * time was most of what this file cost on a folder billed per operation.
 *
 * So the parse is held for five minutes like the other ledgers, and every save
 * drops it (atomicWrite.js), which is what keeps it honest: a fresh read after
 * this process writes always sees the new file, and a copy that is five minutes
 * old is byte-identical to disk because nothing else writes here. Each caller
 * gets its own deep copy, so a close recorded by one path can never leak into
 * another path's view of the book.
 *
 * The one thing this makes slower is a hand edit of executor.json: it is picked
 * up within five minutes rather than at the next cycle.
 */
const EXECUTOR_REFRESH_MS = 5 * 60 * 1000;

function parseState() {
  try {
    const raw = stateFiles.text("executor.json").trim();
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function readState() {
  const saved = cycleCache.get("executor.json", parseState, { ttl: EXECUTOR_REFRESH_MS });
  return { ...fresh(), ...structuredClone(saved) };
}

function fresh() {
  return {
    balance: null,
    open: [],
    closed: [],
    dayKey: null,
    dayRealized: 0,
    // Realised P&L is folded into the balance, so this stays zero; it exists
    // because equity() adds it and an undefined here used to make equity NaN,
    // which reached the recap as "equity —" before the first trade.
    dayRealizedTotal: 0,
    killedAt: null,
    killReason: null,
    lastError: null,
    lastOrderAt: null,
    // Last real account snapshot read from Exness through the bridge.
    account: null,
    // Live spreads read from the broker: symbol -> { price, points, at }.
    spreads: {},
    // Highest demo-account realised balance seen, for the tested-drawdown guard.
    equityPeak: null,
    // Set when the tested-drawdown guard stopped the demo account.
    drawdownStop: null,
  };
}

function writeState(state) {
  try {
    writeJson(FILE, state, 1);
  } catch (err) {
    state.lastError = `could not save executor state: ${err.message}`;
  }
}

function todayKey(now = new Date()) {
  return now.toISOString().slice(0, 10);
}

function equity(state, priceBySymbol) {
  const config = settings.getExecConfig();
  // In bridge mode the broker's own equity is the truth, so it wins whenever we
  // have a recent reading. Everything else is the app's own ledger.
  if (config.mode === "bridge" || config.mode === "direct") {
    const broker = brokerEquity(state);
    if (broker != null) return Number(broker.toFixed(2));
  }
  const start = Number(state.balance ?? config.accountBalance) || 0;
  let floating = 0;
  for (const pos of state.open) {
    const price = priceOf(priceBySymbol, pos.symbol);
    if (!Number.isFinite(price)) continue;
    floating += pnlOf(pos, price) - (pos.cost || 0);
  }
  return Number((start + (Number(state.dayRealizedTotal) || 0) + floating).toFixed(2));
}

/**
 * Closed-trade balance for the tested-drawdown guard: realised money only.
 * The broker's balance when we have a demo reading, else the app's own ledger
 * balance. Floating P&L on open positions is left out on purpose, so a paper
 * loss that has not closed can never latch the kill switch.
 */
function realisedBalance(state, config) {
  if (config && (config.mode === "direct" || config.mode === "bridge")) {
    const broker = state.account && state.account.balance;
    if (broker != null && Number.isFinite(Number(broker))) return Number(Number(broker).toFixed(2));
  }
  const start = Number(state.balance ?? (config && config.accountBalance));
  return Number.isFinite(start) ? Number(start.toFixed(2)) : 0;
}

function priceOf(priceBySymbol, symbol) {
  if (!priceBySymbol) return NaN;
  return priceBySymbol instanceof Map ? priceBySymbol.get(symbol) : priceBySymbol[symbol];
}

function valuePerUnit(symbol, config = settings.getExecConfig()) {
  const override = config.valuePerUnit && config.valuePerUnit[symbol];
  if (Number.isFinite(override)) return override;
  if (VALUE_PER_UNIT[symbol]) return VALUE_PER_UNIT[symbol];
  return DEFAULT_VALUE_PER_UNIT;
}

/*
 * Margin.
 *
 * A real account cannot open a position without reserving margin for it. Paper
 * trading has no broker to say no, so it models the same limit here: the
 * notional of an order is lots × contract units × price, converted to USD, and
 * it reserves notional / leverage of equity. An order that would need more than
 * the free margin is refused instead of filled, so a $200 account cannot paper
 * its way into a position the same account could never hold at that leverage.
 *
 * VALUE_PER_UNIT is the contract size for every symbol the app watches: 100 oz
 * of gold, one Nasdaq contract unit and one bitcoin. All three are dollar
 * markets, so notional is simply units × lots × price.
 */
const DEFAULT_LEVERAGE = 2000;

function leverageOf(config) {
  const n = Number(config && config.leverage);
  if (!Number.isFinite(n) || n < 1) return DEFAULT_LEVERAGE;
  return Math.min(3000, Math.floor(n));
}

function notionalUsd(symbol, lots, price) {
  const units = valuePerUnit(symbol);
  if (!(units > 0) || !(Number(lots) > 0) || !Number.isFinite(price)) return NaN;
  return units * lots * price;
}

/** Notional and the margin it reserves at the configured leverage. */
function marginFor(symbol, lots, price, priceBySymbol, config = settings.getExecConfig()) {
  const notional = notionalUsd(symbol, lots, price, priceBySymbol);
  if (!Number.isFinite(notional)) return null;
  const leverage = leverageOf(config);
  return {
    notional: Number(notional.toFixed(2)),
    leverage,
    margin: Number((notional / leverage).toFixed(2)),
  };
}

/** Margin already reserved by open positions. */
function stopOutPercent(config) {
  const n = Number(config && config.stopOutPct);
  if (!Number.isFinite(n)) return 100;
  return Math.min(100, Math.max(0, n));
}

function marginUsed(state, priceBySymbol = null, config = settings.getExecConfig()) {
  let used = 0;
  let notional = 0;
  for (const pos of state.open || []) {
    if (Number.isFinite(Number(pos.margin))) used += Number(pos.margin);
    else {
      const info = marginFor(pos.symbol, pos.lots, Number(pos.entry), priceBySymbol, config);
      if (info) used += info.margin;
    }
    if (Number.isFinite(Number(pos.notional))) notional += Number(pos.notional);
  }
  return { used: Number(used.toFixed(2)), notional: Number(notional.toFixed(2)) };
}

function pnlOf(pos, price) {
  const move = pos.side === "BUY" ? price - pos.entry : pos.entry - price;
  return move * pos.lots * pos.valuePerUnit;
}

/**
 * Exness instrument name for an app symbol.
 *
 * Exness names carry an account-type suffix (XAUUSDm, NAS100m). Overrides give
 * the base name only, and the suffix is applied to those too — a name that
 * already ends with the suffix is left alone, so a fully qualified name like
 * "USTEC.cash" is not mangled.
 */
function brokerSymbol(symbol) {
  const config = settings.getExecConfig();
  const overrides = config.symbolOverrides || {};
  const suffix = config.symbolSuffix ?? "";
  const base = overrides[symbol] || EXNESS_NAMES[symbol] || symbol;
  // A qualified name (anything with a dot, e.g. USTEC.cash) is used verbatim.
  if (!suffix || base.includes(".") || base.endsWith(suffix)) return base;
  return `${base}${suffix}`;
}

/**
 * Why an order must not be sent. Returns a reason string, or null if it may.
 * Order matters: the cheapest and most absolute checks come first.
 */
/** Does a broker position belong to the app market the new order is for? */
function brokerSymbolMatches(trade, appSymbol) {
  const norm = (v) => String(v || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  const targets = [norm(appSymbol), norm(brokerSymbol(appSymbol))].filter(Boolean);
  const names = [trade && trade.symbol, trade && trade.brokerSymbol].map(norm).filter(Boolean);
  return names.some((name) => targets.some((target) => name === target || name.startsWith(target) || target.startsWith(name)));
}

/**
 * Refuse a new order when the broker itself already holds a position on that
 * symbol. state.open only counts the app's own orders, so a trade opened by
 * hand in MT5 would slip past the "already holding" check. Reads the same
 * openTrades source as reconcile(). If the positions cannot be read, the order
 * keeps the current behaviour and the skip is logged.
 */
async function brokerPositionGuard(signal, config) {
  if (config.mode !== "direct" && config.mode !== "bridge") return { blocked: false };
  let live;
  if (config.mode === "bridge") {
    live = await bridgeOpenPositions(config);
  } else {
    const provider = brokers.get(config);
    if (!provider) {
      console.warn(`broker position check skipped for ${signal.symbol}: no direct broker configured`);
      return { blocked: false, skipped: true };
    }
    live = await provider.openTrades(config);
  }
  if (!live || live.ok !== true) {
    console.warn(
      `broker position check skipped for ${signal.symbol}: ${(live && live.error) || "broker positions could not be read"}`
    );
    return { blocked: false, skipped: true };
  }
  const trades = Array.isArray(live.trades) ? live.trades : [];
  const match = trades.find((trade) => brokerSymbolMatches(trade, signal.symbol));
  if (!match) return { blocked: false };
  const ticket = match.ticket != null ? ` (ticket ${match.ticket})` : "";
  return { blocked: true, reason: `broker already has an open ${signal.symbol} position${ticket}` };
}

function refusal(signal, state, priceBySymbol) {
  const config = settings.getExecConfig();
  const demoRule = isDemoRuleSignal(signal);

  if (!config.enabled) return "auto-trading is switched off";
  if (state.killedAt) return `kill switch is on${state.killReason ? `: ${state.killReason}` : ""}`;
  if (!signal || !signal.symbol) return "no signal";
  if (!["BUY", "SELL"].includes(signal.side)) return "signal has no direction";

  // The broker's own Exness hours for this symbol. A closed market refuses the
  // order here; the daily-rule bar is kept for a retry at the next open.
  const calendar = marketCalendar.status(signal.symbol, new Date());
  if (!calendar.open) {
    return `MARKET_CLOSED — the Exness market is closed (${calendar.reason || "closed"})`;
  }

  const entry = Number(signal.entry ?? signal.price);
  const stop = Number(signal.stop);
  const target = Number(signal.target);
  const noStop = signal.noStop === true;
  const noTarget = signal.noTarget === true || noStop;
  if (
    !Number.isFinite(entry) ||
    (!noStop && !Number.isFinite(stop)) ||
    (!noTarget && !Number.isFinite(target))
  ) {
    return "signal is missing entry, stop or target";
  }
  if (!noStop && entry === stop) return "stop equals entry";

  // The gate is re-checked here on purpose: a signal reaching the executor by
  // any other path still cannot bypass "is there a proven rule right now".
  // A TradingView alert carries no measured rule, so it is the one case with
  // its own switch — and that switch defaults to requiring the gate anyway.
  if (config.requireGate && !demoRule) {
    const tvBypass =
      signal.source === "tradingview" && config.tv && config.tv.requireGate === false;
    if (!tvBypass) {
      const gate = signal.gate;
      if (!gate || gate.blocked) return "brain gate has not approved this market";
    }
  }

  // The broker's own quote, when it is fresh and far wider than this market's
  // normal spread, is the rollover or a news spike. The entry would pay it and
  // the stop would sit inside it. No live reading means no refusal: an unknown
  // cost is not evidence of a wide one.
  const hourBaseline = spreadstats.hourBaseline(
    signal.symbol,
    new Date().getUTCHours()
  );
  if (!demoRule) {
    const guard = costsMod.spreadGuard({
      symbol: signal.symbol,
      config,
      live: state.spreads,
      baseline: hourBaseline ? hourBaseline.units : null,
    });
    if (guard.blocked) return `spread guard — ${guard.reason}`;
  }

  if (!demoRule && state.open.length >= (config.maxPositions || 2)) {
    return `already holding ${state.open.length} position(s)`;
  }
  // The exploration lane is there to produce evidence, not to hold positions.
  // It lost 0.25R over 19 paper trades while it was unlimited, so the cap is
  // one at a time; zero means no cap.
  const exploreCap = Math.round(Number(config.maxOpenExploration) || 0);
  if (!demoRule && exploreCap > 0 && signal.proofSource === "exploration") {
    const explorationOpen = state.open.filter((p) => p.proofSource === "exploration").length;
    if (explorationOpen >= exploreCap) {
      return `exploration cap: ${explorationOpen} exploration position(s) already open (cap ${exploreCap})`;
    }
  }
  if (state.open.some((p) => p.symbol === signal.symbol && (!demoRule || p.rule === signal.rule))) {
    return demoRule ? `already holding ${signal.symbol} for ${signal.rule}` : `already holding ${signal.symbol}`;
  }

  // Correlation is not diversification. Two markets in the same group are one
  // bet placed twice, and at 0.5% each the account risks 1% on a single move.
  // The alert path already holds a duplicate in the same group for 45 minutes;
  // this is the executor refusing to hold both at once.
  if (!demoRule && settings.getCorrelationEnabled()) {
    const group = settings.getCorrelationGroups().find((g) => g.includes(signal.symbol));
    if (group) {
      const partner = state.open.find((p) => p.symbol !== signal.symbol && group.includes(p.symbol));
      if (partner) {
        return `already holding ${partner.symbol}, correlated with ${signal.symbol}`;
      }
    }
  }

  // Re-entering the zone that just stopped the trade out. Off at zero, and
  // only a losing exit in an overlapping zone starts the clock.
  const cooldownMin = Number(config.zoneCooldownMinutes);
  if (!demoRule && cooldownMin > 0) {
    const since = Date.now() - cooldownMin * 60000;
    const zone = signal.zone || null;
    const recent = (state.closed || []).find((h) => {
      if (h.symbol !== signal.symbol || Number(h.pnl) >= 0) return false;
      const at = new Date(h.closedAt || 0).getTime();
      if (!(at >= since)) return false;
      if (!zone || !h.zone) return true;
      return Number(h.zone.low) <= Number(zone.high) && Number(zone.low) <= Number(h.zone.high);
    });
    if (recent) {
      const waited = Math.round((Date.now() - new Date(recent.closedAt).getTime()) / 60000);
      return `re-entering a zone stopped out ${waited} min ago (cooldown ${cooldownMin}m)`;
    }
  }

  // The daily stop is off unless the owner switched it on: it was removed for
  // now, and the manual kill switch below is unaffected either way.
  if (config.dailyStop === true) {
    const limit = Number(config.maxDailyLossPct || 2);
    const startEquity = Number(state.balance ?? config.accountBalance) || 1;
    const lossPct = (-state.dayRealized / startEquity) * 100;
    if (lossPct >= limit) return `daily loss limit reached (${lossPct.toFixed(2)}%)`;
  }

  if (!Number.isFinite(priceOf(priceBySymbol, signal.symbol))) {
    // Paper fills are honest about this: without a current price there is no
    // fill to record.
    return "no current price for this market";
  }

  return null;
}

/**
 * The paper entry fill: the signal price moved against the trade by the
 * modelled slippage, in price units.
 *
 * Capped at a quarter of the stop distance. Past that, the fill is so far from
 * the setup the app approved that the order is no longer the same trade, and a
 * paper result depending on it would be measuring the model, not the strategy.
 */
function paperFill(signal, signalEntry, config, state, lots) {
  const reading = costsMod.slippageInfo(signal.symbol, config, state.spreads);
  const stopDistance = Math.abs(signalEntry - Number(signal.stop));
  const units = Math.min(Number(reading.units) || 0, stopDistance * 0.25);
  if (!(units > 0)) {
    return { price: signalEntry, slippage: 0, money: 0, units: 0, source: reading.source };
  }
  // Against the trade, always: a buyer pays up, a seller gets less.
  const adverse = signal.side === "BUY" ? units : -units;
  return {
    price: Number((signalEntry + adverse).toFixed(6)),
    slippage: Number(adverse.toFixed(6)),
    money: Number((units * lots * valuePerUnit(signal.symbol)).toFixed(2)),
    units: Number(units.toFixed(8)),
    source: reading.source,
  };
}

/**
 * What a stop really fills at. A stop is a market order once it triggers, so it
 * fills at the stop plus slippage — and at the observed price when the market
 * gapped straight through both. That is the one place a paper ledger must not
 * be generous: a stop that only ever fills at the stop makes a gap look like a
 * neat, planned loss.
 */
function stopFill(pos, price, config, state) {
  const units = Number(costsMod.slippageInfo(pos.symbol, config, state.spreads).units) || 0;
  const withSlip = pos.side === "BUY" ? pos.stop - units : pos.stop + units;
  const exit = pos.side === "BUY" ? Math.min(price, withSlip) : Math.max(price, withSlip);
  const gap = Math.abs(Number((exit - withSlip).toFixed(8)));
  return {
    exit: Number(exit.toFixed(6)),
    slippageUnits: Number(units.toFixed(8)),
    gap,
    gapMoney: Number((gap * pos.lots * pos.valuePerUnit).toFixed(2)),
    fillModel: "stop-market",
  };
}

/** Position size from the risk budget and the real stop distance. */
function sizeFor(signal, equityNow) {
  const config = settings.getExecConfig();
  // A signal can ask for a smaller share of the risk budget than the settings
  // allow — the brain gate does this when its proof comes from the neighbouring
  // condition rather than this one. It can never ask for more.
  const multiplier = Number(signal.riskMultiplier);
  const scale = multiplier > 0 && multiplier <= 1 ? multiplier : 1;
  const riskPct = Number(((Number(config.riskPct ?? 0.5)) * scale).toFixed(3));
  const riskAmount = (equityNow * riskPct) / 100;

  const entry = Number(signal.entry ?? signal.price);
  const stop = Number(signal.stop);
  const perUnit = valuePerUnit(signal.symbol);
  const requestedFixed = Number(signal.fixedLots) > 0 ? Number(signal.fixedLots) : 0;
  if (signal.noStop === true) {
    if (!(requestedFixed > 0)) return { refused: "a no-stop demo rule needs a fixed lot size" };
    return {
      lots: requestedFixed,
      fixedLots: true,
      riskAmount: 0,
      riskMoney: null,
      riskPctActual: null,
      riskMultiplier: scale,
      stopDistance: 0,
    };
  }
  const stopDistance = Math.abs(entry - stop);
  if (!(stopDistance > 0) || !(perUnit > 0)) return null;

  const rawLots = riskAmount / (stopDistance * perUnit);
  const approvedLots = Number((config.symbolLots || {})[signal.symbol]);
  const fixedLots =
    requestedFixed > 0
      ? requestedFixed
      : config.mode === "direct" && approvedLots > 0
        ? approvedLots
        : 0;
  let lots;
  if (fixedLots > 0) {
    // Youssef approved this fixed size for the market (NASDAQ 0.05 lots on
    // TickerAll). It can sit above the 0.5% budget, so the real risk is
    // reported below rather than refused. Gold and BTC keep the risk sizing.
    lots = fixedLots;
  } else if (settings.getExecConfig().mode === "paper") {
    // Paper sizes fractionally, down to a ten-thousandth of a lot. A small
    // balance with a 0.01 floor risked ten times the cap on gold, so the lot
    // minimum — not the percentage — decided the risk of every trade. These
    // sizes are not broker-legal; the point is to test decisions at the risk
    // the settings promise, and the README says so.
    const step = 0.0001;
    lots = Number((Math.floor(rawLots / step) * step).toFixed(4));
    if (lots < step) {
      const smallest = Number((stopDistance * perUnit * step).toFixed(2));
      const pct = Number(((smallest / equityNow) * 100).toFixed(2));
      return {
        refused: `smallest lot would risk ${smallest} (${pct}% of equity), above the ${riskPct}% limit`,
      };
    }
  } else {
    // 0.01 is the smallest size most retail accounts accept.
    lots = Math.max(0.01, Math.floor(rawLots * 100) / 100);
  }

  // A direct API fills in units, not lots, and a fraction of its minimum is
  // simply rejected. Refuse here instead of rounding up: rounding up would
  // quietly multiply the risk this limit exists to cap.
  if (settings.getExecConfig().mode === "direct" && !(fixedLots > 0)) {
    const perLot = brokers.unitsPerLot(signal.symbol, settings.getExecConfig());
    const minLots = perLot > 0 ? 1 / perLot : 0;
    if (minLots > 0 && lots < minLots) {
      const riskAtMin = Number((stopDistance * perUnit * minLots).toFixed(2));
      const pct = Number(((riskAtMin / equityNow) * 100).toFixed(2));
      const riskAtLots = Number((stopDistance * perUnit * lots).toFixed(2));
      return {
        refused: `broker minimum is ${minLots} lots (${riskAtMin} of risk, ${pct}% of equity), above the ${riskPct}% limit`,
        lots,
        riskMoney: riskAtLots,
        riskPctActual: Number(((riskAtLots / equityNow) * 100).toFixed(2)),
      };
    }
  }
  const riskMoney = Number((stopDistance * perUnit * lots).toFixed(2));
  const riskPctActual = Number(((riskMoney / equityNow) * 100).toFixed(2));

  return {
    lots,
    fixedLots: fixedLots > 0,
    riskAmount: Number(riskAmount.toFixed(2)),
    riskMoney,
    riskPctActual,
    riskMultiplier: scale,
    stopDistance,
  };
}

/**
 * The account's own equity, when the broker has told us. Sizing off the real
 * balance is the whole point of reading the account: a 0.5% risk on a demo
 * figure is not the same trade as 0.5% of what is actually there.
 */
const ACCOUNT_FRESH_MS = 15 * 60 * 1000;
const ACCOUNT_SYNC_MS = 5 * 60 * 1000;
let lastSyncAt = 0;

function brokerEquity(state) {
  const account = state.account;
  if (!account || !Number.isFinite(account.equity) || !account.syncedAt) return null;
  // A stale reading is worse than no reading: sizing off an old balance is
  // exactly the kind of quiet error this app is supposed to refuse.
  if (Date.now() - new Date(account.syncedAt).getTime() > ACCOUNT_FRESH_MS) return null;
  return account.equity;
}

function expectedRiskPct(signal, config) {
  const multiplier = Number(signal && signal.riskMultiplier);
  const scale = multiplier > 0 && multiplier <= 1 ? multiplier : 1;
  return Number(((Number(config.riskPct ?? 0.5)) * scale).toFixed(3));
}

/**
 * The goal test is per market in the lab; the demo account is one equity pot,
 * so the tightest rule threshold across the live markets is the safe one to
 * enforce. No stored lab tests means no threshold yet (fail open on visibility,
 * not on the existing order guards).
 */
function drawdownThreshold() {
  try {
    return labMod.drawdownThreshold();
  } catch {
    return null;
  }
}

function drawdownGuardInfo(state, config) {
  const threshold = drawdownThreshold();
  // TickerAll is demo-only; before the first account sync its demo flag is not
  // known yet, so the provider name is enough to keep the guard on.
  const demo = state.account
    ? state.account.demo === true
    : Boolean(config.direct && config.direct.provider === "tickerall");
  if (config.mode !== "direct" || !threshold || !demo) {
    return {
      active: false,
      demo,
      threshold: threshold || null,
      stopped: Boolean(state.drawdownStop),
    };
  }
  // Closed trades only: floating P&L on open positions is not part of this.
  const equityNow = realisedBalance(state, config);
  const storedPeak = Number(state.equityPeak) > 0 ? Number(state.equityPeak) : null;
  const peak = Math.max(storedPeak == null ? equityNow : storedPeak, equityNow);
  const thresholdPct = Number(threshold.thresholdPct);
  const drawdownMoney = Math.max(0, Number((peak - equityNow).toFixed(2)));
  const drawdownPct = peak > 0 ? Number(((drawdownMoney / peak) * 100).toFixed(3)) : 0;
  const thresholdMoney = Number(((peak * thresholdPct) / 100).toFixed(2));
  const distanceMoney = Number((thresholdMoney - drawdownMoney).toFixed(2));
  const distancePct = Number((thresholdPct - drawdownPct).toFixed(3));
  return {
    active: true,
    demo,
    thresholdPct,
    thresholdMoney,
    peakEquity: Number(peak.toFixed(2)),
    equity: Number(equityNow.toFixed(2)),
    drawdownMoney,
    drawdownPct,
    distanceMoney,
    distancePct,
    breached: drawdownPct >= thresholdPct,
    stopped: Boolean(state.drawdownStop),
    controllingSymbol: threshold.controllingSymbol || null,
    worstDrawdownR: threshold.worstDrawdownR,
    riskPct: threshold.riskPct,
    thresholdMultiple: threshold.thresholdMultiple || 1.5,
    markets: threshold.markets || [],
    stoppedAt: state.drawdownStop ? state.drawdownStop.at : null,
  };
}

/** Update the high-water mark and latch the stop when the threshold is hit. */
function touchDrawdownGuard(state, config) {
  const beforePeak = state.equityPeak;
  const beforeKilled = state.killedAt;
  const beforeStop = state.drawdownStop;
  const info = drawdownGuardInfo(state, config);
  if (!info.active) return { info, changed: false };
  if (info.peakEquity > 0) state.equityPeak = info.peakEquity;
  else if (Number.isFinite(Number(info.equity)) && Number(info.equity) > 0) state.equityPeak = Number(info.equity);
  if (!state.killedAt && info.breached) {
    const at = new Date().toISOString();
    state.killedAt = at;
    state.killReason =
      `tested-drawdown guard: closed-trade balance fell ${info.drawdownPct.toFixed(2)}% from peak, ` +
      `at or past the ${info.thresholdPct.toFixed(2)}% threshold ` +
      `(1.5 × ${info.worstDrawdownR}R worst tested drawdown, ${info.controllingSymbol || "lab"})`;
    state.drawdownStop = {
      at,
      peakEquity: info.peakEquity,
      equity: info.equity,
      drawdownMoney: info.drawdownMoney,
      drawdownPct: info.drawdownPct,
      thresholdPct: info.thresholdPct,
      thresholdMoney: info.thresholdMoney,
      worstDrawdownR: info.worstDrawdownR,
      controllingSymbol: info.controllingSymbol,
      reason: state.killReason,
    };
    info.stopped = true;
    info.stoppedAt = at;
    info.breached = true;
  }
  const changed =
    state.equityPeak !== beforePeak || state.killedAt !== beforeKilled || state.drawdownStop !== beforeStop;
  return { info, changed };
}

/**
 * Place an order for a signal. Returns { ok, reason, order }.
 * Nothing is recorded in the order book unless the order genuinely succeeded.
 */
async function placeCore(signal, priceBySymbol) {
  const config = settings.getExecConfig();
  const state = readState();
  rollDay(state);

  const requestedPct = expectedRiskPct(signal, config);
  const startEquity = equity(state, priceBySymbol);
  const baseMeta = {
    lots: null,
    riskMoney: Number(((startEquity * requestedPct) / 100).toFixed(2)),
    riskPct: requestedPct,
  };
  const guardMove = touchDrawdownGuard(state, config);
  if (guardMove.changed) writeState(state);

  const block = refusal(signal, state, priceBySymbol);
  if (block) return { ok: false, reason: block, mode: config.mode, ...baseMeta };

  // Ask the broker too: it can hold a position the app ledger does not know
  // about (opened by hand in MT5). A refused order returns here and place()
  // records the reason in the order attempts.
  const demoRule = isDemoRuleSignal(signal);
  const brokerBlock = demoRule ? { blocked: false } : await brokerPositionGuard(signal, config);
  if (brokerBlock.blocked) return { ok: false, reason: brokerBlock.reason, mode: config.mode, ...baseMeta };

  if (state.balance == null) state.balance = Number(config.accountBalance) || 1000;
  const equityNow = equity(state, priceBySymbol);
  const size = sizeFor(signal, equityNow);
  if (!size) return { ok: false, reason: "could not size the position", mode: config.mode, ...baseMeta };
  if (size.refused) {
    return {
      ok: false,
      reason: size.refused,
      mode: config.mode,
      lots: size.lots == null ? baseMeta.lots : size.lots,
      riskMoney: size.riskMoney == null ? baseMeta.riskMoney : size.riskMoney,
      riskPct: size.riskPctActual == null ? baseMeta.riskPct : size.riskPctActual,
    };
  }
  const sized = {
    lots: size.lots,
    riskMoney: size.riskMoney,
    riskPct: size.riskPctActual,
  };

  const signalEntry = Number(signal.entry ?? signal.price);

  // Risk on one side of the dollar, once the size is known. The two-slot limit
  // counts positions; this counts what the positions add up to. Off at zero.
  const usdCap = demoRule
    ? { blocked: false }
    : exposureMod.capBreach({
        open: state.open,
        symbol: signal.symbol,
        side: signal.side,
        riskMoney: size.riskMoney,
        equity: equityNow,
        config,
      });
  if (usdCap.blocked) {
    return { ok: false, reason: usdCap.reason, mode: config.mode, ...sized };
  }

  // Margin is reserved before the order exists. Only paper enforces it: with a
  // real broker the broker's own free margin decides, and refusing on our
  // approximation could block a trade the account could actually hold.
  const marginInfo = marginFor(signal.symbol, size.lots, signalEntry, priceBySymbol, config);
  if (config.mode === "paper") {
    if (!marginInfo) {
      return { ok: false, reason: "could not work out the margin for this order", mode: config.mode, ...sized };
    }
    const held = marginUsed(state, priceBySymbol, config).used;
    const free = Number((equityNow - held).toFixed(2));
    if (marginInfo.margin > free) {
      return {
        ok: false,
        mode: config.mode,
        reason: `not enough free margin at 1:${marginInfo.leverage}: needs $${marginInfo.margin.toFixed(2)} for $${marginInfo.notional.toFixed(2)} notional, free $${free.toFixed(2)}`,
        ...sized,
      };
    }
  }
  // Paper does not fill at the price the app happened to see: a market order
  // crosses the spread and pays for whatever the book moved by while it
  // arrived. Both are charged here, so a paper winner is one the same trade
  // could plausibly have been live.
  const fill = config.mode === "paper" ? paperFill(signal, signalEntry, config, state, size.lots) : null;

  const order = {
    id: demoRule
      ? `${signal.symbol}-${signal.rule}-${Date.now()}`
      : `${signal.symbol}-${Date.now()}`,
    symbol: signal.symbol,
    brokerSymbol: brokerSymbol(signal.symbol),
    side: signal.side,
    lots: size.lots,
    entry: fill ? fill.price : signalEntry,
    signalEntry,
    slippage: fill ? fill.slippage : 0,
    slippageMoney: fill ? fill.money : 0,
    fillModel: fill ? "paper-market" : "broker",
    stop: signal.noStop ? null : Number(signal.stop),
    // Kept so the risk unit never changes when the stop is moved. Without it a
    // break-even stop would make every later measurement divide by a distance
    // that had already been redefined.
    initialStop: signal.noStop ? null : Number(signal.stop),
    noStop: signal.noStop === true,
    peak: null,
    trail: [],
    target: signal.noStop || signal.noTarget ? null : Number(signal.target),
    noTarget: signal.noStop || signal.noTarget === true,
    // Live daily rules carry their own exit management and are not run through
    // the generic zone stop ladder.
    rule: signal.rule || null,
    dailyRule: signal.dailyRule || null,
    demoRule: signal.demoRule || null,
    demoOnly: demoRule,
    signalBarAt: signal.signalBarAt || null,
    signalBarT: signal.signalBarT || null,
    riskMoney: size.riskMoney,
    riskPct: size.riskPctActual,
    riskMultiplier: size.riskMultiplier,
    notional: marginInfo ? marginInfo.notional : null,
    margin: marginInfo ? marginInfo.margin : null,
    leverage: marginInfo ? marginInfo.leverage : null,
    valuePerUnit: valuePerUnit(signal.symbol),
    mode: config.mode,
    openedAt: new Date().toISOString(),
    signalAt: signal.at || null,
    condition: (signal.gate && signal.gate.condition) || null,
    family: (signal.gate && signal.gate.verdict && signal.gate.verdict.family) || null,
    source: signal.source || "zone-watch",
    // Which lane opened this: proven, adjacent, live or exploration. The
    // exploration cap and the journal's lane split both read it.
    proofSource: signal.proofSource || null,
    // Kept so a re-entry can be compared with the zone that stopped it out,
    // and so a position's own cost can be traced to the quote it paid.
    zone: signal.zone || null,
    spreadUnits:
      Number.isFinite(Number(costsMod.spreadInfo(signal.symbol, config, state.spreads).units))
        ? Number(costsMod.spreadInfo(signal.symbol, config, state.spreads).units)
        : null,
    spreadSource: costsMod.spreadInfo(signal.symbol, config, state.spreads).source,
  };

  // The broker is paid before the trade can pay you: entry half-spread plus
  // round-turn commission. Charged on the order, so equity reflects it at once.
  const entryCost = costsMod.entryCost({
    symbol: order.symbol,
    lots: order.lots,
    valuePerUnit: order.valuePerUnit,
    config,
    live: state.spreads,
  });
  order.cost = entryCost.total;
  order.costDetail = entryCost;

  if (config.mode === "bridge") {
    const sent = await sendToBridge(order);
    if (!sent.ok) {
      state.lastError = sent.reason;
      writeState(state);
      return { ok: false, reason: sent.reason, mode: config.mode, ...sized };
    }
    // MT5 returns an *order* ticket from order_send and a different *position*
    // ticket from positions_get. Amendments act on the position and
    // reconciliation asks whether the position still exists, so both are kept
    // and the position ticket is the one used when it is known.
    order.bridgeOrderTicket = sent.ticket || null;
    order.bridgePositionTicket = sent.position != null ? String(sent.position) : null;
    order.bridgeTicket = order.bridgePositionTicket || order.bridgeOrderTicket;
  }

  if (config.mode === "direct") {
    const sent = await sendToBroker(order);
    if (!sent.ok) {
      state.lastError = sent.reason;
      writeState(state);
      return { ok: false, reason: sent.reason, mode: config.mode, ...sized };
    }
    order.brokerOrderId = sent.id || null;
    // A stop amendment acts on the broker's trade, not on the order that opened
    // it, and some brokers (OANDA) use different ids for the two.
    order.brokerTradeId = sent.tradeId != null ? String(sent.tradeId) : null;
    order.brokerFillPrice = Number.isFinite(sent.price) ? sent.price : null;
  }
  // Paper fills at the signal price and pays the modelled broker costs, so it
  // is not flattered by an impossible fill or by free trading.

  state.open.push(order);
  state.lastOrderAt = order.openedAt;
  state.lastError = null;
  writeState(state);
  return { ok: true, order, mode: config.mode };
}

/**
 * Every direct-order attempt is recorded, placed or skipped, with the exact
 * reason. Other modes keep the old console-only behaviour.
 */
async function place(signal, priceBySymbol) {
  const config = settings.getExecConfig();
  if (config.mode !== "direct") return placeCore(signal, priceBySymbol);
  let result;
  try {
    result = await placeCore(signal, priceBySymbol);
  } catch (err) {
    orderAttempts.record({
      symbol: signal && signal.symbol,
      side: signal && signal.side,
      ruleId: signal && (signal.rule || (signal.dailyRule && signal.dailyRule.id)),
      lots: null,
      riskMoney: null,
      percentOfEquity: null,
      at: new Date().toISOString(),
      result: "skipped",
      reason: err.message || String(err),
    });
    throw err;
  }
  const order = result.ok ? result.order : null;
  orderAttempts.record({
    symbol: (signal && signal.symbol) || (order && order.symbol),
    side: (signal && signal.side) || (order && order.side),
    ruleId:
      (signal && (signal.rule || (signal.dailyRule && signal.dailyRule.id))) ||
      (order && (order.rule || (order.dailyRule && order.dailyRule.id))) ||
      null,
    lots: order ? order.lots : result.lots == null ? null : result.lots,
    riskMoney: order ? order.riskMoney : result.riskMoney == null ? null : result.riskMoney,
    percentOfEquity: order ? order.riskPct : result.riskPct == null ? null : result.riskPct,
    at: new Date().toISOString(),
    result: result.ok ? "placed" : "skipped",
    brokerOrderId: result.ok ? order.brokerOrderId || order.id || null : null,
    reason: result.ok ? null : result.reason || "skipped",
  });
  return result;
}

async function sendToBroker(order) {
  const config = settings.getExecConfig();
  const provider = brokers.get(config);
  if (!provider) return { ok: false, reason: "no direct broker configured" };
  const result = await provider.place(config, {
    symbol: order.symbol,
    side: order.side,
    lots: order.lots,
    stop: order.stop,
    ...(order.noStop ? { noStop: true } : {}),
    ...(order.demoOnly ? { demoOnly: true } : {}),
    ...(order.noTarget ? { noTarget: true } : { target: order.target }),
  });
  if (!result.ok) return { ok: false, reason: `broker refused: ${result.error}` };
  return { ok: true, id: result.id, tradeId: result.tradeId, price: result.price };
}

async function sendToBridge(order) {
  const config = settings.getExecConfig();
  if (!config.bridgeUrl) return { ok: false, reason: "no bridge URL configured" };
  if (!config.bridgeSecret) return { ok: false, reason: "no bridge secret configured" };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const res = await fetch(`${config.bridgeUrl.replace(/\/$/, "")}/order`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-bridge-token": config.bridgeSecret,
      },
      body: JSON.stringify({
        symbol: order.brokerSymbol,
        side: order.side,
        lots: order.lots,
        sl: order.stop,
        tp: order.target,
        comment: "zone-watch",
      }),
      signal: controller.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.ok !== true) {
      return { ok: false, reason: `bridge refused: ${data.error || res.status}` };
    }
    return {
      ok: true,
      ticket: data.ticket || null,
      position: data.position != null ? data.position : null,
    };
  } catch (err) {
    return { ok: false, reason: `bridge unreachable: ${err.message}` };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Move a stop at the bridge (MetaTrader 5).
 *
 * The bridge exposes /modify, which sends TRADE_ACTION_SLTP for the position
 * holding this market. The bridge holds one position per symbol by design, so a
 * symbol is enough to name the position; the broker ticket is sent too when we
 * have one.
 */
async function modifyAtBridge(pos, stop) {
  const config = settings.getExecConfig();
  if (!config.bridgeUrl) return { ok: false, reason: "no bridge URL configured" };
  if (!config.bridgeSecret) return { ok: false, reason: "no bridge secret configured" };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const res = await fetch(`${config.bridgeUrl.replace(/\/$/, "")}/modify`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-bridge-token": config.bridgeSecret,
      },
      body: JSON.stringify({
        symbol: pos.brokerSymbol,
        ticket: pos.bridgePositionTicket || pos.bridgeTicket || null,
        sl: stop,
        tp: pos.target,
      }),
      signal: controller.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.ok !== true) {
      return { ok: false, reason: `bridge refused: ${data.error || res.status}` };
    }
    return { ok: true, stop: Number.isFinite(Number(data.sl)) ? Number(data.sl) : stop };
  } catch (err) {
    return { ok: false, reason: `bridge unreachable: ${err.message}` };
  } finally {
    clearTimeout(timer);
  }
}

/** Move a stop at the broker's own API (direct mode). */
async function modifyAtBroker(pos, stop) {
  const config = settings.getExecConfig();
  const provider = brokers.get(config);
  if (!provider) return { ok: false, reason: "no direct broker configured" };
  if (typeof provider.modifyStop !== "function") {
    return { ok: false, reason: `${provider.name || "this broker"} cannot move a stop through its API` };
  }
  const result = await provider.modifyStop(config, {
    positionId: pos.brokerOrderId,
    tradeId: pos.brokerTradeId,
    symbol: pos.symbol,
    side: pos.side,
    stop,
  });
  if (!result.ok) return { ok: false, reason: result.error || "the broker refused the amendment" };
  return { ok: true, stop: Number.isFinite(Number(result.stop)) ? Number(result.stop) : stop };
}

/**
 * Walk the stop ladder for positions whose stop lives on the broker's books.
 *
 * Paper's trailing stop is arithmetic in this process, and mark() applies it. An
 * account at a real broker needs the same ladder, but a stop moved here and not
 * at the broker is protection the account does not have: the app would close a
 * trade at break-even on its own numbers while the broker still held the
 * original stop. So the move is only recorded once the broker confirms it, and
 * a refusal leaves the stop where it was and reports why.
 *
 * One modification per move, never per tick: the ladder only changes the stop
 * at 1R and then every half R, so a quiet market sends nothing.
 */
async function trailStops(priceBySymbol) {
  const config = settings.getExecConfig();
  if (config.mode === "paper") return { moved: [], errors: [] };

  const state = readState();
  if (!state.open.length) return { moved: [], errors: [] };

  const moved = [];
  const errors = [];
  let dirty = false;

  for (const pos of state.open) {
    // A live daily rule has its own exit (manageDailyRules); the generic zone
    // ladder must never move its stop.
    if (pos.dailyRule || pos.demoRule) continue;
    const price = priceOf(priceBySymbol, pos.symbol);
    if (!Number.isFinite(price)) continue;

    const step = stopsMod.advance({
      side: pos.side,
      entry: pos.entry,
      initialStop: pos.initialStop ?? pos.stop,
      stop: pos.stop,
      peak: pos.peak,
      price,
    });
    if (step.peak !== pos.peak) {
      pos.peak = step.peak;
      dirty = true;
    }
    if (!step.moved) continue;

    const sent = config.mode === "bridge" ? await modifyAtBridge(pos, step.stop) : await modifyAtBroker(pos, step.stop);
    if (!sent.ok) {
      // The stop on the books stays as it is, so the app never believes in a
      // stop the broker does not hold. The next cycle tries again.
      pos.trailError = sent.reason;
      errors.push({ symbol: pos.symbol, stop: step.stop, reason: sent.reason });
      dirty = true;
      continue;
    }

    pos.stop = sent.stop;
    pos.trailError = null;
    pos.trail = [
      ...(pos.trail || []),
      { at: new Date().toISOString(), stop: pos.stop, protectsR: step.protectsR, via: config.mode },
    ];
    moved.push({ symbol: pos.symbol, side: pos.side, stop: pos.stop, protectsR: step.protectsR });
    dirty = true;
  }

  if (dirty) {
    state.lastError = errors.length ? `stop trail: ${errors[0].symbol} — ${errors[0].reason}` : null;
    writeState(state);
  }
  return { moved, errors };
}

/**
 * Record a position as closed at `exit`, charging the exit half of the spread
 * and any swap. Shared by the app's own stop/target resolution (paper, bridge)
 * and by reconciliation after a broker closed the trade itself (direct), so a
 * position costs the same whichever path closed it.
 */
function settle(state, pos, exit, outcome, note, extra) {
  const config = settings.getExecConfig();
  const grossPnl = Number(pnlOf(pos, exit).toFixed(2));
  const heldMs = Date.now() - new Date(pos.openedAt).getTime();
  const nights = Number.isFinite(heldMs) ? Math.max(0, Math.floor(heldMs / 86400000)) : 0;
  const exitCost = costsMod.exitCost({
    symbol: pos.symbol,
    lots: pos.lots,
    valuePerUnit: pos.valuePerUnit,
    nights,
    config,
    live: state.spreads,
  });
  const cost = Number(((pos.cost || 0) + exitCost.total).toFixed(2));
  const pnl = Number((grossPnl - cost).toFixed(2));
  state.dayRealized += pnl;

  const record = {
    ...pos,
    exit,
    grossPnl,
    cost,
    costDetail: { ...(pos.costDetail || {}), exit: exitCost },
    nights,
    pnl,
    // Exactly break-even is its own outcome. Calling it a win would put a 0.00
    // into the win column and quietly inflate the rate the dashboard reports.
    outcome: outcome || (pnl > 0 ? "win" : pnl < 0 ? "loss" : "breakeven"),
    closedAt: new Date().toISOString(),
    ...(extra || {}),
  };
  if (note) record.note = note;
  return record;
}

/**
 * Equity and reserved margin for a set of open positions.
 *
 * `realized` is P&L this pass has already closed but not yet folded into the
 * balance, so a stop-out can decide the next step on the money that is really
 * left rather than on a figure the caller is about to write.
 */
function marginSnapshot(state, open, priceBySymbol, realized = 0) {
  let floating = 0;
  let used = 0;
  for (const pos of open) {
    const price = priceOf(priceBySymbol, pos.symbol);
    if (Number.isFinite(price)) floating += pnlOf(pos, price) - (pos.cost || 0);
    if (Number.isFinite(Number(pos.margin))) used += Number(pos.margin);
    else {
      const info = marginFor(pos.symbol, pos.lots, Number(pos.entry), priceBySymbol);
      if (info) used += info.margin;
    }
  }
  const balance = Number(state.balance);
  return {
    equity: Number(((Number.isFinite(balance) ? balance : 0) + realized + floating).toFixed(2)),
    used: Number(used.toFixed(2)),
  };
}

/**
 * A margin call.
 *
 * When equity no longer covers the margin the open positions reserved, a broker
 * stops positions out at market until it does. This does the same, worst
 * floating loss first — the order most retail brokers use, and the one that
 * gets the account back above its margin fastest.
 *
 * It closes at the current price, not at the planned stop: a stop-out is a
 * market order that arrives after the account has already run out of room, so
 * booking it at the stop would flatter the result. A position with no live
 * price is left alone rather than marked out at an invented one.
 */
function stopOut(open, priceBySymbol, state) {
  const closed = [];
  const config = settings.getExecConfig();
  const pct = stopOutPercent(config);
  const leverage = leverageOf(config);
  // The stop-out level is a margin level: equity as a percentage of the margin
  // used. 100 closes as soon as the account no longer covers its margin, 50 at
  // the level most retail brokers use.
  const breached = (level) => level.used > 0 && level.equity < (level.used * pct) / 100;
  let realized = 0;
  let level = marginSnapshot(state, open, priceBySymbol, realized);

  while (open.length && breached(level)) {
    let worst = -1;
    let worstFloating = Infinity;
    open.forEach((pos, i) => {
      const price = priceOf(priceBySymbol, pos.symbol);
      if (!Number.isFinite(price)) return;
      const floating = pnlOf(pos, price) - (pos.cost || 0);
      if (floating < worstFloating) {
        worst = i;
        worstFloating = floating;
      }
    });
    if (worst === -1) break;

    const pos = open[worst];
    const price = priceOf(priceBySymbol, pos.symbol);
    open.splice(worst, 1);
    const record = settle(state, pos, price, null, "closed by margin call", {
      marginCall: true,
      fillModel: "stop-out-market",
      closeReason: `margin call: equity $${level.equity.toFixed(2)} below ${pct}% of margin used $${level.used.toFixed(2)} at 1:${leverage}`,
      stopOutPct: pct,
    });
    closed.push(record);
    realized += record.pnl;
    level = marginSnapshot(state, open, priceBySymbol, realized);
  }

  return closed;
}

/**
 * Take half the position off at +1R.
 *
 * The fill is the 1R level, not the tick that crossed it: the partial is a
 * resting limit, and booking it at a better price than it could have filled at
 * would flatter every trade. Only the remaining part keeps the entry, the
 * initial stop and therefore the R the trade opened with — only its size
 * changes, and with it the margin it reserves.
 *
 * Returns the closed leg (it is realised money, so it goes in the book), or
 * null when there is nothing sensible to split.
 */
function takePartial(state, pos) {
  const lots = Number(pos.lots);
  const part = Number((lots * stopsMod.PARTIAL_FRACTION).toFixed(4));
  if (!(part > 0) || part >= lots) return null;
  const level = stopsMod.partialLevel({
    entry: pos.entry,
    initialStop: pos.initialStop ?? pos.stop,
    side: pos.side,
  });
  if (!Number.isFinite(level)) return null;

  const share = part / lots;
  const legPos = {
    ...pos,
    lots: part,
    // The entry cost was paid once on the whole position. The half that is gone
    // takes its share with it, so the remaining leg is not charged twice.
    cost: Number(((pos.cost || 0) * share).toFixed(2)),
  };
  const leg = settle(
    state,
    legPos,
    level,
    "partial",
    `half the position banked at +1R (${level})`,
    {
      partial: true,
      partialOf: pos.id,
      partialAtR: stopsMod.PARTIAL_AT_R,
      fillModel: "partial-limit",
    }
  );

  pos.lots = Number((lots - part).toFixed(4));
  pos.cost = Number(((pos.cost || 0) - legPos.cost).toFixed(2));
  if (Number.isFinite(Number(pos.riskMoney))) {
    pos.riskMoney = Number((Number(pos.riskMoney) * (1 - share)).toFixed(2));
  }
  if (Number.isFinite(Number(pos.margin))) {
    pos.margin = Number((Number(pos.margin) * (1 - share)).toFixed(2));
  }
  if (Number.isFinite(Number(pos.notional))) {
    pos.notional = Number((Number(pos.notional) * (1 - share)).toFixed(2));
  }
  // Named so the remainder's own close record does not inherit a truthy
  // `partial` field: that would make the final exit read as a second partial.
  pos.partialTakenAt = new Date().toISOString();
  pos.partialInfo = { lots: part, level, r: stopsMod.PARTIAL_AT_R, pnl: leg.pnl };
  return leg;
}

/**
 * Mark open positions against live quotes. Stop wins ties, as everywhere else
 * in this app.
 *
 * In direct mode the broker holds the stop and the target, so this only
 * refreshes the floating figure — closing a position here could sell something
 * already closed, or keep something the broker has already flattened.
 * reconcile() is what notices those.
 */
function mark(priceBySymbol) {
  const state = readState();
  const config = settings.getExecConfig();
  rollDay(state);
  if (!state.open.length) return { closed: [] };

  // Only paper settles here. At a real broker the stop and the target live on
  // the broker's books: the position has ended when the broker says it has, at
  // the price the broker filled. Closing on a local quote could sell something
  // already closed, or keep something the broker has flattened — and book a
  // fill the account never got. reconcile() is what notices those.
  const local = config.mode === "paper";
  const stillOpen = [];
  const closed = [];

  for (const pos of state.open) {
    const price = priceOf(priceBySymbol, pos.symbol);
    if (!Number.isFinite(price)) {
      stillOpen.push(pos);
      continue;
    }

    if (local) {
      // A live daily rule manages its own exit (2.0x ATR trail for BTCUSD, fixed
      // stop and 2R target for XAUUSD) and never uses the generic zone ladder.
      const ruleManaged = Boolean(pos.dailyRule || pos.demoRule);
      if (!ruleManaged) {
        // Stop management runs before the stop is tested, so a position that has
        // reached 1R and come back to entry closes at break-even rather than at
        // the original loss. Paper only here: in bridge and direct mode the stop
        // lives on the broker's books, so the ladder is applied by trailStops()
        // and only recorded once the broker has taken the new stop.
        const moved = stopsMod.advance({
          side: pos.side,
          entry: pos.entry,
          initialStop: pos.initialStop ?? pos.stop,
          stop: pos.stop,
          peak: pos.peak,
          price,
        });
        pos.peak = moved.peak;
        if (moved.moved) {
          pos.stop = moved.stop;
          pos.trail = [
            ...(pos.trail || []),
            { at: new Date().toISOString(), stop: moved.stop, protectsR: moved.protectsR },
          ];
        }

        // Half the position comes off at +1R (stops.js). Measured: 41.6% of
        // signals reached 1R, 6.7% reached the 2R target, and 29 of the 74 that
        // reached 1R ended at exactly 0R. Banking half converts those zeros into
        // +0.5R and costs 0.5R on each target hit.
        if (stopsMod.partialActive(config) && !pos.partialTakenAt && moved.peakR >= stopsMod.PARTIAL_AT_R) {
          const leg = takePartial(state, pos);
          if (leg) closed.push(leg);
        }
      }

      const hitStop = pos.side === "BUY" ? price <= pos.stop : price >= pos.stop;
      const hasTarget = Number(pos.target) > 0 && Number.isFinite(Number(pos.target));
      const hitTarget = hasTarget && (pos.side === "BUY" ? price >= pos.target : price <= pos.target);
      if (hitStop) {
        const stop = stopFill(pos, price, config, state);
        // A stop that had already been moved past entry is not a loss of the
        // whole risk, so the net result decides the label.
        const protectedStop = pos.side === "BUY" ? pos.stop >= pos.entry : pos.stop <= pos.entry;
        closed.push(settle(state, pos, stop.exit, protectedStop ? undefined : "loss", null, {
          slippageUnits: stop.slippageUnits,
          gap: stop.gap,
          gapMoney: stop.gapMoney,
          fillModel: stop.fillModel,
          protectedStop,
        }));
        continue;
      }
      if (hitTarget) {
        // The target is left at the target on purpose: a gap that runs past it
        // is not booked as a better fill than the one that was planned.
        closed.push(settle(state, pos, pos.target, "win"));
        continue;
      }

      // A day is the horizon the signal was measured on. Past it the setup is
      // no longer the one that was taken, and the position is holding one of the
      // two slots a live setup could use. `maxHoldMinutes` can tighten it
      // further; zero leaves the daily horizon in charge.
      const maxHoldMs = Number(config.maxHoldHours) > 0 ? Number(config.maxHoldHours) * 3600000 : 0;
      const capMinutes = Number(config.maxHoldMinutes);
      const capMs = Number.isFinite(capMinutes) && capMinutes > 0 ? capMinutes * 60000 : 0;
      const holdMs = capMs > 0 ? (maxHoldMs > 0 ? Math.min(maxHoldMs, capMs) : capMs) : maxHoldMs;
      const heldMs = Date.now() - new Date(pos.openedAt || 0).getTime();
      if (!pos.dailyRule && !pos.demoRule && holdMs > 0 && Number.isFinite(heldMs) && heldMs > holdMs) {
        const label = capMs > 0 && (maxHoldMs <= 0 || capMs <= maxHoldMs) ? `${Math.round(capMs / 60000)}m` : `${config.maxHoldHours}h`;
        closed.push(
          settle(state, pos, price, null, `time stop: held past ${label}`, {
            closeReason: "time stop",
            fillModel: "time-stop-market",
          })
        );
        continue;
      }
    }

    stillOpen.push({
      ...pos,
      lastPrice: price,
      floating: Number((pnlOf(pos, price) - (pos.cost || 0)).toFixed(2)),
    });
  }

  // Margin call. Only paper decides this itself: in bridge mode the terminal
  // stops positions out on its own margin (usually at 50%), and in direct mode
  // the broker does. Closing here would fight a stop-out that already happened.
  if (local && stillOpen.length) {
    closed.push(...stopOut(stillOpen, priceBySymbol, state));
  }

  if (closed.length) {
    state.open = stillOpen;
    state.closed.push(...closed);
    // Realised profit is folded straight into the balance, so equity stays a
    // single number rather than a pile of running totals.
    state.dayRealizedTotal = 0;
    state.balance = Number((state.balance + closed.reduce((a, c) => a + c.pnl, 0)).toFixed(2));
    writeState(state);

    if (state.closed.length > 500) state.closed = state.closed.slice(-500);
  } else if (stillOpen.some((p) => p.floating != null)) {
    state.open = stillOpen;
    writeState(state);
  }

  const limit = config.dailyStop === true ? Number(config.maxDailyLossPct || 2) : null;
  const startEquity = Number(state.balance ?? config.accountBalance) || 1;
  if (limit != null && (state.dayRealized / startEquity) * 100 <= -limit && !state.killedAt) {
    state.killedAt = new Date().toISOString();
    state.killReason = `daily loss limit reached (${((state.dayRealized / startEquity) * 100).toFixed(2)}%)`;
    writeState(state);
  }

  return { closed };
}

/**
 * Ask the broker whether it still holds each of our positions.
 *
 * At a real broker — the terminal through the bridge, or the REST API directly
 * — the broker is the one that closes stops and targets, so the app cannot know
 * a trade ended until it asks. A local position the broker no longer holds is
 * settled at the price the broker recorded when it closed it, which is the fill
 * the account actually got; when the terminal's deal history is unavailable it
 * falls back to the current quote, labelled so the journal does not pretend the
 * exit was a precise tick.
 */
async function reconcile(priceBySymbol) {
  const config = settings.getExecConfig();
  if (config.mode !== "direct" && config.mode !== "bridge") return { closed: [] };

  const state = readState();
  rollDay(state);
  if (!state.open.length) return { closed: [] };

  let live;
  if (config.mode === "bridge") {
    live = await bridgeOpenPositions(config);
  } else {
    const provider = brokers.get(config);
    if (!provider) return { closed: [], error: "no direct broker configured" };
    live = await provider.openTrades(config);
  }
  if (!live.ok) {
    // An unreachable broker proves nothing about the position, so nothing is
    // closed on a guess. The next cycle asks again.
    state.lastError = live.error;
    writeState(state);
    return { closed: [], error: live.error };
  }

  // Brokers rename markets (NASDAQ is US100 at cTrader, NAS100_USD at OANDA,
  // XAUUSDm at the MT5 terminal), so a position is matched by the broker's own
  // ticket first and only then by a normalised symbol. Matching on the app's
  // symbol alone would declare a live trade closed the moment the names differ.
  const trades = live.trades || [];
  const byTicket = new Map();
  const bySymbol = new Map();
  for (const trade of trades) {
    const id = trade.positionId != null ? trade.positionId : trade.ticket != null ? trade.ticket : trade.id;
    if (id != null && id !== "") byTicket.set(String(id), trade);
    const key = marketKey(trade.symbol);
    if (key && !bySymbol.has(key)) bySymbol.set(key, trade);
  }
  const heldFor = (pos) => {
    const tickets = [pos.bridgePositionTicket, pos.bridgeTicket, pos.brokerOrderId]
      .filter((t) => t != null && t !== "")
      .map(String);
    for (const ticket of tickets) {
      const trade = byTicket.get(ticket);
      if (trade) return trade;
    }
    for (const symbol of [pos.brokerSymbol, pos.symbol].filter(Boolean).map(marketKey)) {
      const trade = bySymbol.get(symbol);
      if (trade) return trade;
    }
    return null;
  };

  const stillOpen = [];
  const gone = [];
  let dirty = false;

  for (const pos of state.open) {
    const trade = heldFor(pos);
    if (!trade) {
      gone.push(pos);
      continue;
    }

    // The broker holds the position and the stop that will actually close it,
    // so every pass writes down what it holds next to what this app thinks. A
    // difference is a trail that did not land, and it belongs on the panel
    // rather than in a log line nobody reads.
    if (isDemoRuleOrder(pos)) {
      pos.brokerStop =
        trade.sl != null && Number.isFinite(Number(trade.sl)) && Number(trade.sl) > 0 ? Number(trade.sl) : null;
      pos.stopMismatch = null;
      stillOpen.push(pos);
      continue;
    }
    const brokerStop =
      trade.sl != null && Number.isFinite(Number(trade.sl)) && Number(trade.sl) > 0 ? Number(trade.sl) : null;
    const mismatch = stopCheck(pos, trade);
    if ((pos.brokerStop ?? null) !== brokerStop || JSON.stringify(pos.stopMismatch || null) !== JSON.stringify(mismatch)) {
      pos.brokerStop = brokerStop;
      pos.stopMismatch = mismatch;
      dirty = true;
    }
    // A difference is not left standing as a warning. The app's stop is sent
    // again here, so by the end of the cycle the account holds the protection
    // the app reports instead of the two disagreeing until someone looks.
    if (pos.stopMismatch && (await fixStop(state, pos, pos.stopMismatch, config))) dirty = true;
    stillOpen.push(pos);
  }

  const closed = [];
  if (gone.length) {
    // The terminal keeps every closing deal. Asking for them turns "the
    // position is gone" into "it closed here, at this price, for this reason" —
    // the difference between booking the account's fill and inventing one.
    let deals = null;
    if (config.mode === "bridge") {
      const opened = gone
        .map((pos) => new Date(pos.openedAt || 0).getTime())
        .filter((at) => Number.isFinite(at));
      const hours = opened.length
        ? Math.min(168, Math.max(1, Math.ceil((Date.now() - Math.min(...opened)) / 3600000) + 1))
        : 24;
      const history = await bridgeClosedDeals(config, hours);
      if (history.ok) deals = history.deals;
    }

    for (const pos of gone) {
      const deal = deals ? matchCloseDeal(deals, pos) : null;
      const price = priceOf(priceBySymbol, pos.symbol);
      const exit =
        deal && Number.isFinite(Number(deal.price)) && Number(deal.price) > 0
          ? Number(deal.price)
          : Number.isFinite(price)
            ? price
            : Number.isFinite(pos.lastPrice)
              ? pos.lastPrice
              : pos.entry;
      const extra = {
        brokerClosed: true,
        exitSource: deal ? "broker-deal" : "quote",
      };
      if (deal) {
        extra.brokerDeal = {
          ticket: deal.ticket != null ? deal.ticket : null,
          position: deal.position != null ? deal.position : null,
          price: Number(deal.price),
          profit: Number.isFinite(Number(deal.profit)) ? Number(deal.profit) : null,
          reason: deal.reason || null,
          at: deal.time || null,
        };
      }
      closed.push(
        settle(
          state,
          pos,
          exit,
          null,
          deal
            ? `closed at the broker (${deal.reason || "stop or target"})`
            : "closed at the broker (stop or target)",
          extra
        )
      );
    }
  }

  if (closed.length) {
    state.open = stillOpen;
    state.closed.push(...closed);
    state.dayRealizedTotal = 0;
    state.balance = Number((state.balance + closed.reduce((a, c) => a + c.pnl, 0)).toFixed(2));
    if (state.closed.length > 500) state.closed = state.closed.slice(-500);
    writeState(state);
  } else if (dirty) {
    writeState(state);
  }

  return { closed, stopDrift: stillOpen.filter((pos) => pos.stopMismatch).length };
}

/**
 * The terminal's closing deal for a position we believe we held.
 *
 * Matched by the position ticket first, because that is the same number on both
 * sides. The symbol fallback exists for positions opened before the app knew to
 * keep the position ticket: the bridge holds one position per symbol, so a
 * closing deal on that symbol after the position opened can only be ours.
 */
function matchCloseDeal(deals, pos) {
  const wanted = [pos.bridgePositionTicket, pos.bridgeTicket, pos.brokerOrderId]
    .filter((t) => t != null && t !== "")
    .map(String);
  let byTicket = null;
  for (const deal of deals) {
    if (deal.position == null || !wanted.includes(String(deal.position))) continue;
    if (!byTicket || Date.parse(deal.time || 0) >= Date.parse(byTicket.time || 0)) byTicket = deal;
  }
  if (byTicket) return byTicket;

  const symbol = marketKey(pos.brokerSymbol || pos.symbol);
  if (!symbol) return null;
  const openedAt = new Date(pos.openedAt || 0).getTime() - 60000;
  let bySymbol = null;
  for (const deal of deals) {
    if (marketKey(deal.symbol) !== symbol) continue;
    const at = Date.parse(deal.time || 0);
    if (Number.isFinite(at) && at < openedAt) continue;
    if (!bySymbol || at >= Date.parse(bySymbol.time || 0)) bySymbol = deal;
  }
  return bySymbol;
}

/** One read-only call to the bridge, with its token and a timeout. */
async function bridgeGet(config, path) {
  if (!config.bridgeUrl) return { ok: false, error: "no bridge URL configured" };
  if (!config.bridgeSecret) return { ok: false, error: "no bridge secret configured" };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const res = await fetch(`${config.bridgeUrl.replace(/\/$/, "")}${path}`, {
      headers: { "x-bridge-token": config.bridgeSecret },
      signal: controller.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.ok !== true) {
      return { ok: false, error: data.error || `bridge returned ${res.status}` };
    }
    return { ok: true, data };
  } catch (err) {
    return { ok: false, error: `bridge unreachable: ${err.message}` };
  } finally {
    clearTimeout(timer);
  }
}

/** The positions the terminal itself holds right now. */
async function bridgeOpenPositions(config) {
  const res = await bridgeGet(config, "/positions");
  if (!res.ok) return res;
  const trades = Array.isArray(res.data.positions) ? res.data.positions : [];
  return { ok: true, trades };
}

/** Closing deals from the terminal's own history, newest last. */
async function bridgeClosedDeals(config, hours) {
  const res = await bridgeGet(config, `/closed?hours=${hours}`);
  if (!res.ok) return res;
  const deals = Array.isArray(res.data.deals) ? res.data.deals : [];
  return { ok: true, deals };
}

function marketKey(name) {
  return String(name || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

/**
 * The broker's stop for one of our positions, compared with the one this app
 * believes protects it.
 *
 * The trailing stop is executed at the broker and only recorded here once the
 * broker confirms it, so the two numbers should agree. They can still drift: an
 * amendment can land on another position, a terminal can restore the old stop,
 * or the bridge can be mid-restart. Nothing else compares the two sides, so a
 * trail that silently failed would leave the app reporting protection the
 * account does not have.
 *
 * Returns null when the stops agree, otherwise what each side holds.
 */
function stopCheck(pos, trade) {
  const appStop = Number(pos.stop);
  const rawBrokerStop = trade && trade.sl != null ? Number(trade.sl) : null;
  // MT5 and OANDA both report 0 (or nothing) for a position with no stop: that
  // is the widest mismatch of all, not a missing measurement.
  const brokerStop = Number.isFinite(rawBrokerStop) && rawBrokerStop > 0 ? rawBrokerStop : null;
  const at = new Date().toISOString();

  if (brokerStop == null || !Number.isFinite(appStop)) {
    return { app: Number.isFinite(appStop) ? appStop : null, broker: brokerStop, diff: null, direction: "none", at };
  }
  // A broker rounds a stop to the symbol's digits, so a difference far below a
  // tick is the same stop rather than a trail that failed.
  const tolerance = Math.max(Math.abs(appStop) * 1e-6, 1e-6);
  if (Math.abs(brokerStop - appStop) <= tolerance) return null;
  const looser = pos.side === "BUY" ? brokerStop < appStop : brokerStop > appStop;
  return {
    app: appStop,
    broker: brokerStop,
    diff: Number((brokerStop - appStop).toFixed(8)),
    direction: looser ? "behind" : "ahead",
    at,
  };
}

/**
 * Make the broker's stop agree with the app's, instead of only reporting it.
 *
 * A stop behind the app's is the dangerous direction: the trade would close
 * later than designed, at a worse price than the app's bookkeeping says. So the
 * app's stop is sent to the broker again, and the position only counts as
 * protected once the broker confirms holding it.
 *
 * A stop ahead of the app's is adopted rather than pushed back. The broker's
 * number is the one that will actually close the trade, and replacing a tighter
 * stop with a looser one would give away protection to make two records match.
 *
 * Returns true when it wrote anything to the position.
 */
async function fixStop(state, pos, mismatch, config) {
  const at = new Date().toISOString();

  if (mismatch.direction === "ahead") {
    const previous = pos.stop;
    pos.stop = mismatch.broker;
    pos.trail = [
      ...(pos.trail || []),
      { at, stop: pos.stop, via: "broker", note: `broker held a tighter stop than ${previous}` },
    ];
    pos.stopMismatch = null;
    pos.stopFixError = null;
    pos.stopRepair = { at, action: "adopted", from: previous, to: pos.stop };
    rememberRepair(state, { symbol: pos.symbol, side: pos.side, ...pos.stopRepair });
    return true;
  }

  // Nothing to send when the app has no stop of its own: the trade was opened
  // without one, so the mismatch stands and says so.
  if (!Number.isFinite(Number(pos.stop)) || Number(pos.stop) <= 0) return false;

  const sent = config.mode === "bridge" ? await modifyAtBridge(pos, pos.stop) : await modifyAtBroker(pos, pos.stop);
  const repair = {
    at,
    action: "resent",
    from: mismatch.broker,
    to: Number(pos.stop),
    ok: Boolean(sent.ok),
    reason: sent.ok ? null : sent.reason,
  };
  pos.stopRepair = repair;
  rememberRepair(state, { symbol: pos.symbol, side: pos.side, ...repair });

  if (!sent.ok) {
    // The broker still holds the old stop, so the mismatch stays on the panel —
    // now with the reason the correction did not land. The next cycle tries
    // again; nothing here records a stop the broker refused.
    pos.stopFixError = sent.reason;
    pos.stopMismatch = { ...mismatch, at, repairError: sent.reason };
    return true;
  }

  pos.brokerStop = Number.isFinite(Number(sent.stop)) ? Number(sent.stop) : pos.stop;
  pos.stopMismatch = null;
  pos.stopFixError = null;
  return true;
}

/** Today's stop corrections, for the recap: the last 50 are kept. */
function rememberRepair(state, record) {
  state.stopRepairs = [...(state.stopRepairs || []), record].slice(-50);
}

function rollDay(state) {
  const key = todayKey();
  if (state.dayKey !== key) {
    state.dayKey = key;
    state.dayRealized = 0;
    state.dayRealizedTotal = 0;
  }
  return state;
}

function kill(reason = "switched off by hand") {
  const state = readState();
  state.killedAt = new Date().toISOString();
  state.killReason = reason;
  writeState(state);
  return status();
}

function revive() {
  const state = readState();
  const wasDrawdown = Boolean(state.drawdownStop);
  state.killedAt = null;
  state.killReason = null;
  state.drawdownStop = null;
  // Youssef said so: start measuring the tested-drawdown guard again from the
  // current equity instead of immediately re-tripping on the old peak.
  if (wasDrawdown) state.equityPeak = null;
  writeState(state);
  return status();
}

function status(priceBySymbol) {
  const state = readState();
  const config = settings.getExecConfig();
  const startEquity = Number(state.balance ?? config.accountBalance) || 0;
  const eq = equity(state, priceBySymbol);
  const dayPct = ((state.dayRealized + 0) / (startEquity || 1)) * 100;
  // Today's paper record, so a recap can say "3W/2L" next to the money instead
  // of leaving the reader to infer it from a total.
  const now = new Date();
  const dayStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  // A banked half is realised money but not a closed trade: counting it as one
  // would make the day's win/loss line describe two trades where there was one.
  const dayClosed = state.closed.filter((c) => {
    if (c.partial) return false;
    const at = new Date(c.closedAt || 0).getTime();
    return Number.isFinite(at) && at >= dayStart;
  });
  // With a real broker the balance is the broker's, not the app's running
  // ledger: the broker already applied the fills and the P&L.
  const brokerBalance =
    (config.mode === "direct" || config.mode === "bridge") &&
    state.account &&
    Number.isFinite(Number(state.account.balance))
      ? Number(state.account.balance)
      : null;

  return {
    enabled: Boolean(config.enabled),
    mode: config.mode,
    demoWindow: config.demoWindow || null,
    riskPct: config.riskPct,
    dailyStop: config.dailyStop === true,
    maxDailyLossPct: config.maxDailyLossPct,
    maxPositions: config.maxPositions,
    partialExit: config.partialExit !== false,
    maxHoldHours: Number(config.maxHoldHours) || 0,
    killSwitch: Boolean(state.killedAt),
    killReason: state.killReason,
    drawdownGuard: drawdownGuardInfo(state, config),
    balance:
      brokerBalance != null
        ? Number(brokerBalance.toFixed(2))
        : state.balance == null
          ? null
          : Number(state.balance.toFixed(2)),
    equity: eq,
    dayRealized: Number(state.dayRealized.toFixed(2)),
    dayRealizedPct: Number(dayPct.toFixed(2)),
    dayClosed: dayClosed.length,
    dayWins: dayClosed.filter((c) => c.outcome === "win").length,
    dayLosses: dayClosed.filter((c) => c.outcome === "loss").length,
    dayBest: dayClosed.length
      ? Number(Math.max(...dayClosed.map((c) => Number(c.pnl) || 0)).toFixed(2))
      : null,
    dayWorst: dayClosed.length
      ? Number(Math.min(...dayClosed.map((c) => Number(c.pnl) || 0)).toFixed(2))
      : null,
    costs: costsMod.summarize(state.closed, config, state.spreads),
    margin: (() => {
      const held = marginUsed(state, priceBySymbol, config);
      return {
        leverage: leverageOf(config),
        stopOutPct: stopOutPercent(config),
        used: held.used,
        notional: held.notional,
        free: Number((eq - held.used).toFixed(2)),
        usedPct: eq > 0 ? Number(((held.used / eq) * 100).toFixed(1)) : 0,
      };
    })(),
    open: state.open,
    // Every open position whose stop the broker does not match. The broker owns
    // the stop, so this is the panel that says whether the protection the app
    // reports is the protection the account has.
    stopDrift: state.open
      .filter((pos) => pos.stopMismatch)
      .map((pos) => ({
        symbol: pos.symbol,
        side: pos.side,
        appStop: pos.stopMismatch.app,
        brokerStop: pos.stopMismatch.broker,
        diff: pos.stopMismatch.diff,
        direction: pos.stopMismatch.direction,
        checkedAt: pos.stopMismatch.at,
        trailError: pos.trailError || null,
        repairError: pos.stopFixError || pos.stopMismatch.repairError || null,
      })),
    // Stops the app re-sent to the broker today, so the daily recap can say the
    // correction happened instead of only listing what is still wrong.
    stopRepairs: (state.stopRepairs || []).filter((r) => String(r.at || "").slice(0, 10) === todayKey()),
    openCount: state.open.length,
    closedCount: state.closed.length,
    closed: state.closed.slice(-20).reverse(),
    lastOrderAt: state.lastOrderAt,
    lastError: state.lastError,
    bridgeUrl: config.bridgeUrl ? `${config.bridgeUrl.replace(/\/$/, "")}` : "",
    bridgeConfigured: Boolean(config.bridgeUrl && config.bridgeSecret),
    account: state.account || null,
    accountSource: state.account ? "exness-mt5" : "app",
    spreads: state.spreads || {},
    spreadSource: Object.keys(state.spreads || {}).length ? "broker" : "model",
    tv: {
      enabled: Boolean(config.tv && config.tv.enabled),
      secretConfigured: Boolean(config.tv && config.tv.secret),
      requireGate: config.tv ? config.tv.requireGate !== false : true,
      endpoint: "/api/tv/webhook",
    },
    broker: config.mode === "direct" ? (brokers.get(config) || {}).name || "direct API" : "Exness (MT5)",
    direct: {
      provider: (config.direct || {}).provider || "",
      environment: (config.direct || {}).environment || "",
      accountId: (config.direct || {}).accountId || "",
      configured: brokers.configured(config),
      providers: brokers.list(),
    },
    warning:
      "Auto-trading can lose real money. It places orders the app believes in, and the app can be wrong. Keep it on a demo account until the journal has enough closed trades to argue otherwise.",
  };
}

/** Is the bridge alive and logged into the account? */
async function testBridge() {
  const config = settings.getExecConfig();
  if (!config.bridgeUrl) return { ok: false, error: "no bridge URL configured" };
  if (!config.bridgeSecret) return { ok: false, error: "no bridge secret configured" };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const res = await fetch(`${config.bridgeUrl.replace(/\/$/, "")}/health`, {
      headers: { "x-bridge-token": config.bridgeSecret },
      signal: controller.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, error: `bridge returned ${res.status}` };
    return { ok: true, bridge: data };
  } catch (err) {
    return { ok: false, error: `bridge unreachable: ${err.message}` };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Read the real account from Exness through the bridge: balance, equity,
 * currency, demo flag and the broker's own open positions.
 *
 * Deliberately read-only. It does not adopt the broker's positions into the
 * app's ledger, because two owners of the same position is how the daily loss
 * cap silently stops meaning anything. The app tracks what it opened; the
 * broker's list is what you check it against.
 */
async function syncAccount() {
  const config = settings.getExecConfig();

  if (config.mode === "direct") {
    const provider = brokers.get(config);
    if (!provider) return { ok: false, error: "no direct broker configured" };
    const result = await provider.account(config);
    if (!result.ok) return { ok: false, error: result.error, account: readState().account };
    const state = readState();
    state.account = { ...result.account, syncedAt: new Date().toISOString() };
    touchDrawdownGuard(state, config);
    writeState(state);
    lastSyncAt = Date.now();
    return { ok: true, account: state.account };
  }

  if (!config.bridgeUrl) return { ok: false, error: "no bridge URL configured" };
  if (!config.bridgeSecret) return { ok: false, error: "no bridge secret configured" };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const res = await fetch(`${config.bridgeUrl.replace(/\/$/, "")}/health`, {
      headers: { "x-bridge-token": config.bridgeSecret },
      signal: controller.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.ok !== true) {
      return {
        ok: false,
        error: data.error || `bridge returned ${res.status}`,
        account: readState().account,
      };
    }

    const state = readState();
    state.account = {
      login: data.login ?? null,
      server: data.server ?? null,
      currency: data.currency ?? null,
      balance: Number.isFinite(data.balance) ? data.balance : null,
      equity: Number.isFinite(data.equity) ? data.equity : null,
      demo: data.demo === true,
      positions: Array.isArray(data.positions) ? data.positions.slice(0, 25) : [],
      syncedAt: new Date().toISOString(),
    };
    writeState(state);
    lastSyncAt = Date.now();
    return { ok: true, account: state.account };
  } catch (err) {
    return { ok: false, error: `bridge unreachable: ${err.message}`, account: readState().account };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Read the account's live spread per market from the bridge. The broker's own
 * number beats the table in costs.js, which cannot know that gold spread has
 * tripled around a news release.
 */
async function syncSpreads() {
  const config = settings.getExecConfig();

  if (config.mode === "direct") {
    const provider = brokers.get(config);
    if (!provider) return { ok: false, error: "no direct broker configured" };
    const symbols = market.instrumentList().map((inst) => inst.symbol);
    const result = await provider.pricing(config, symbols);
    if (!result.ok) return { ok: false, error: result.error };
    const state = readState();
    state.spreads = result.spreads;
    writeState(state);
    return { ok: true, spreads: result.spreads, at: new Date().toISOString() };
  }

  if (!config.bridgeUrl) return { ok: false, error: "no bridge URL configured" };
  if (!config.bridgeSecret) return { ok: false, error: "no bridge secret configured" };

  const pairs = market.instrumentList().map((inst) => [inst.symbol, brokerSymbol(inst.symbol)]);
  const query = encodeURIComponent(pairs.map(([, name]) => name).join(","));

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const res = await fetch(`${config.bridgeUrl.replace(/\/$/, "")}/spreads?symbols=${query}`, {
      headers: { "x-bridge-token": config.bridgeSecret },
      signal: controller.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.ok !== true) {
      return { ok: false, error: data.error || `bridge returned ${res.status}` };
    }

    const state = readState();
    const at = data.at || new Date().toISOString();
    const spreads = {};
    for (const [symbol, name] of pairs) {
      const row = data.spreads && data.spreads[name];
      if (row && Number.isFinite(Number(row.spread))) {
        spreads[symbol] = {
          price: Number(row.spread),
          points: Number.isFinite(Number(row.points)) ? Number(row.points) : null,
          at,
        };
      }
    }
    state.spreads = spreads;
    writeState(state);
    return { ok: true, spreads, at };
  } catch (err) {
    return { ok: false, error: `bridge unreachable: ${err.message}` };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Keep the account reading fresh while auto-trading is in bridge mode, at most
 * once every five minutes, so sizing is based on the real equity rather than a
 * figure someone typed in months ago, and costs on the real spread. Failures
 * are silent here: the status panel and the buttons are where errors surface.
 */
async function maybeSyncAccount() {
  const config = settings.getExecConfig();
  const usable =
    config.mode === "direct"
      ? brokers.configured(config)
      : config.mode === "bridge" && config.bridgeUrl && config.bridgeSecret;
  if (!usable) return null;
  if (Date.now() - lastSyncAt < ACCOUNT_SYNC_MS) return null;
  lastSyncAt = Date.now();
  try {
    const account = await syncAccount();
    await syncSpreads().catch(() => null);
    return account;
  } catch {
    return null;
  }
}

/** Does the configured direct broker answer, and for which account? */
async function testBroker() {
  const config = settings.getExecConfig();
  const provider = brokers.get(config);
  if (!provider) return { ok: false, error: "no direct broker configured" };
  const result = await provider.test(config);
  if (!result.ok) return { ok: false, error: result.error };
  const acc = result.broker || {};
  return {
    ok: true,
    broker: {
      login: acc.login,
      server: acc.server,
      demo: acc.demo === true,
      balance: acc.balance,
      equity: acc.equity,
      currency: acc.currency,
      positions: (acc.positions || []).length,
    },
  };
}

/** The broker's own spread per symbol, when it has been synced recently. */
function liveSpreads() {
  return readState().spreads || {};
}

/**
 * Set the paper ledger's capital to a new figure, keeping the closed record.
 *
 * Sizing reads the configured balance, so a capital change has to move the
 * ledger and the setting together or every later risk number describes an
 * account that no longer exists. Only the paper ledger can be re-based: with a
 * real broker the balance is the broker's and the app must not invent one.
 */
function rebase(balance) {
  const amount = Number(balance);
  if (!(amount > 0)) return { ok: false, reason: "the balance must be positive" };
  if (settings.getExecConfig().mode !== "paper") {
    return { ok: false, reason: "the broker holds this balance" };
  }
  const state = readState();
  const before = state.balance == null ? null : Number(state.balance.toFixed(2));
  state.balance = Number(amount.toFixed(2));
  writeState(state);
  return { ok: true, before, balance: state.balance };
}

/**
 * Walk the live daily rules on open positions.
 *
 * Each position opened by a daily rule carries its rule parameters and the ATR
 * measured at its signal bar. The BTCUSD rule trails its stop 2.0×ATR behind the
 * best completed daily close since entry and has a safety time exit at the
 * close of the 100th daily bar. The XAUUSD rule starts with its 2.0×ATR stop,
 * moves that stop to break-even after a completed daily bar closes at +1R or
 * better, keeps its 2R target and time exit at the close of the 20th daily bar.
 * The NASDAQ rule trails its stop 3.6×ATR (with the 4× spread floor) behind the
 * best completed close and closes at the daily close when the 300-day momentum
 * flips off. A paper position is settled here; a direct position has its stop
 * amended at the broker and its exit closed at the broker, with the ledger
 * settled by the normal reconcile.
 */
async function manageDailyRules(priceBySymbol, dailyBySymbol) {
  const config = settings.getExecConfig();
  const state = readState();
  if (!state.open.some((p) => p.dailyRule)) return { moved: [], closed: [], errors: [] };

  const now = Date.now();
  const moved = [];
  const closed = [];
  const closedIds = new Set();
  const errors = [];
  let dirty = false;

  for (const pos of state.open) {
    const rule = pos.dailyRule;
    if (!rule) continue;
    const bars = dailyBySymbol && dailyBySymbol[pos.symbol];
    if (!Array.isArray(bars) || !bars.length) continue;
    const done = dailyRuleMod.completedBars(bars, now);
    if (!done.length) continue;

    const signalT = Number(pos.signalBarT || Date.parse(pos.signalBarAt || pos.openedAt || 0));
    if (!Number.isFinite(signalT)) continue;
    const afterEntry = done.filter((b) => Number(b.t) > signalT);

    // Safety time exit at the close of the rule's last daily bar.
    const maxHold = Number(rule.maxHoldBars) || 0;
    if (maxHold > 0 && afterEntry.length >= maxHold && !pos.timeExitRequestedAt) {
      const note = `time exit: close of the ${maxHold}th daily bar (${rule.id})`;
      if (config.mode === "paper") {
        const price = priceOf(priceBySymbol, pos.symbol);
        if (Number.isFinite(price)) {
          const record = settle(state, pos, price, null, note, {
            closeReason: "time exit",
            fillModel: "time-exit-market",
          });
          closed.push(record);
          closedIds.add(pos.id);
          dirty = true;
        }
      } else if (config.mode === "direct") {
        const provider = brokers.get(config);
        if (provider && typeof provider.closeInstrument === "function") {
          const res = await provider.closeInstrument(config, pos.symbol);
          if (res.ok) {
            pos.timeExitRequestedAt = new Date().toISOString();
            moved.push({ symbol: pos.symbol, side: pos.side, closed: "time-exit" });
            dirty = true;
          } else {
            errors.push({ symbol: pos.symbol, reason: res.error || "close refused" });
          }
        }
      }
      continue;
    }

    // NASDAQ long-only momentum: close at the daily close when the close is no
    // longer above the close 300 days before (or 250 days for a position still
    // carrying the old rule). One exit request is enough while a direct broker
    // close is waiting for reconcile.
    const flip = dailyRuleMod.momentumFlipped({ bars, rule, at: now });
    if (flip) {
      if (!pos.flipExitRequestedAt) {
        const note = `momentum flip: daily close ${flip.close} <= close ${flip.lookback} days ago ${flip.refClose} (${rule.id})`;
        if (config.mode === "paper") {
          const price = priceOf(priceBySymbol, pos.symbol);
          if (Number.isFinite(price)) {
            const record = settle(state, pos, price, null, note, {
              closeReason: "momentum flip",
              fillModel: "momentum-flip-market",
            });
            closed.push(record);
            closedIds.add(pos.id);
            dirty = true;
          }
        } else if (config.mode === "direct") {
          const provider = brokers.get(config);
          if (provider && typeof provider.closeInstrument === "function") {
            const res = await provider.closeInstrument(config, pos.symbol);
            if (res.ok) {
              pos.flipExitRequestedAt = new Date().toISOString();
              moved.push({ symbol: pos.symbol, side: pos.side, closed: "momentum flip", rule: rule.id });
              dirty = true;
            } else {
              errors.push({ symbol: pos.symbol, reason: res.error || "close refused" });
            }
          }
        }
      }
      continue;
    }

    // XAUUSD break-even stop: once any completed daily bar closes at +1R or
    // better, move the stop to entry plus the cost buffer (spread + 2×slippage)
    // for BUY, or the mirror for SELL. It applies from the next bar and never
    // loosens a stop that is already tighter. If that bar also touched the
    // target, the target counts first, so it does not trigger this move.
    const breakEvenAtR = Number(rule.breakEvenAtR) || 0;
    if (breakEvenAtR > 0) {
      const entry = Number(pos.entry);
      const risk = Math.abs(entry - Number(pos.initialStop ?? pos.stop));
      const buy = pos.side === "BUY";
      if (entry > 0 && risk > 0) {
        const target = Number(pos.target);
        const trigger = afterEntry.find((b) => {
          const close = Number(b.c);
          if (!Number.isFinite(close)) return false;
          const reached = buy
            ? close >= entry + risk * breakEvenAtR
            : close <= entry - risk * breakEvenAtR;
          if (!reached) return false;
          if (Number.isFinite(target) && target > 0) {
            if (buy && Number(b.h) >= target) return false;
            if (!buy && Number(b.l) <= target) return false;
          }
          return true;
        });
        if (trigger) {
          const spread =
            Number.isFinite(Number(rule.breakEvenSpread)) && Number(rule.breakEvenSpread) >= 0
              ? Number(rule.breakEvenSpread)
              : pos.symbol === "XAUUSD"
                ? 0.22
                : 0;
          const slippage =
            Number.isFinite(Number(rule.breakEvenSlippage)) && Number(rule.breakEvenSlippage) >= 0
              ? Number(rule.breakEvenSlippage)
              : pos.symbol === "XAUUSD"
                ? 0.055
                : 0;
          const buffer = spread + 2 * slippage;
          const beStop = Number((buy ? entry + buffer : entry - buffer).toFixed(6));
          const currentStop = Number(pos.stop);
          const improves = buy ? beStop > currentStop + 1e-9 : beStop < currentStop - 1e-9;
          if (improves) {
            const at = new Date().toISOString();
            const logEntry = {
              at,
              stop: beStop,
              rule: rule.id,
              breakEven: true,
              breakEvenAtR,
              triggerBarAt: trigger.t != null ? new Date(Number(trigger.t)).toISOString() : null,
              triggerClose: Number(trigger.c),
            };
            if (config.mode === "paper") {
              pos.stop = beStop;
              pos.trailError = null;
              pos.breakEven = logEntry;
              pos.trail = [...(pos.trail || []), { ...logEntry, via: "paper" }];
              moved.push({
                symbol: pos.symbol,
                side: pos.side,
                stop: pos.stop,
                rule: rule.id,
                breakEven: true,
              });
              dirty = true;
            } else {
              const sent =
                config.mode === "bridge"
                  ? await modifyAtBridge(pos, beStop)
                  : await modifyAtBroker(pos, beStop);
              if (!sent.ok) {
                pos.trailError = sent.reason;
                errors.push({ symbol: pos.symbol, stop: beStop, reason: sent.reason });
                dirty = true;
                continue;
              }
              pos.stop = Number(sent.stop);
              pos.trailError = null;
              logEntry.stop = pos.stop;
              pos.breakEven = logEntry;
              pos.trail = [...(pos.trail || []), { ...logEntry, via: config.mode }];
              moved.push({
                symbol: pos.symbol,
                side: pos.side,
                stop: pos.stop,
                rule: rule.id,
                breakEven: true,
              });
              dirty = true;
            }
            continue;
          }
        }
      }
    }

    // Trailing stop: behind the best close since entry. Default 2.0x ATR(14 at
    // signal); the NASDAQ rule also applies its tested 4x spread floor.
    const trailAtr = Number(rule.trailAtr) || 0;
    if (!(trailAtr > 0)) continue;
    const closes = afterEntry.map((b) => Number(b.c)).filter(Number.isFinite);
    if (!closes.length) continue;
    const best = pos.side === "BUY" ? Math.max(...closes) : Math.min(...closes);
    const trailFloor =
      Number(rule.trailMinSpreads) > 0 && Number(rule.spread) > 0
        ? Number(rule.trailMinSpreads) * Number(rule.spread)
        : 0;
    const dist = Math.max(trailAtr * Number(rule.atr), trailFloor);
    if (!(dist > 0)) continue;
    const desired = pos.side === "BUY" ? best - dist : best + dist;
    const improves = pos.side === "BUY" ? desired > Number(pos.stop) : desired < Number(pos.stop);
    if (!improves) continue;

    if (config.mode === "paper") {
      pos.stop = Number(desired.toFixed(6));
      pos.trail = [
        ...(pos.trail || []),
        { at: new Date().toISOString(), stop: pos.stop, rule: rule.id, via: "paper" },
      ];
      moved.push({ symbol: pos.symbol, side: pos.side, stop: pos.stop, rule: rule.id });
      dirty = true;
    } else {
      const sent =
        config.mode === "bridge" ? await modifyAtBridge(pos, desired) : await modifyAtBroker(pos, desired);
      if (!sent.ok) {
        pos.trailError = sent.reason;
        errors.push({ symbol: pos.symbol, stop: desired, reason: sent.reason });
        dirty = true;
        continue;
      }
      pos.stop = Number(sent.stop);
      pos.trailError = null;
      pos.trail = [
        ...(pos.trail || []),
        { at: new Date().toISOString(), stop: pos.stop, rule: rule.id, via: config.mode },
      ];
      moved.push({ symbol: pos.symbol, side: pos.side, stop: pos.stop, rule: rule.id });
      dirty = true;
    }
  }

  if (closed.length) {
    state.open = state.open.filter((p) => !closedIds.has(p.id));
    state.closed.push(...closed);
    state.balance = Number((state.balance + closed.reduce((a, c) => a + c.pnl, 0)).toFixed(2));
    dirty = true;
  }
  if (dirty) {
    if (errors.length && !state.lastError) {
      state.lastError = `daily rule: ${errors[0].symbol} — ${errors[0].reason}`;
    }
    writeState(state);
  }
  return { moved, closed, errors };
}

/**
 * Close one demo-rule position by its own order id. Direct mode closes the
 * exact broker ticket so the other gold rule's position stays open. Paper is
 * settled locally. Used by the demo-rule time exits.
 */
async function closePosition(orderId, priceBySymbol) {
  const config = settings.getExecConfig();
  const state = readState();
  const pos = state.open.find((p) => p.id === orderId);
  if (!pos) return { ok: false, reason: "position is no longer open" };
  if (config.mode === "direct") {
    const provider = brokers.get(config);
    if (!provider) return { ok: false, reason: "no direct broker configured" };
    const ticket = pos.brokerTradeId || pos.brokerOrderId || null;
    let res;
    if (typeof provider.closePosition === "function") {
      res = await provider.closePosition(config, {
        positionId: ticket,
        tradeId: ticket,
        symbol: pos.symbol,
        side: pos.side,
      });
    } else if (typeof provider.closeInstrument === "function") {
      res = await provider.closeInstrument(config, pos.symbol);
    } else {
      res = { ok: false, error: "broker cannot close a position" };
    }
    if (!res || !res.ok) return { ok: false, reason: (res && res.error) || "close refused" };
    pos.closeRequestedAt = new Date().toISOString();
    writeState(state);
    return { ok: true, ticket: ticket || null };
  }
  if (config.mode === "paper") {
    const price = priceOf(priceBySymbol, pos.symbol);
    if (!Number.isFinite(price)) return { ok: false, reason: "no current price for this market" };
    const record = settle(state, pos, price, null, `demo rule time exit (${pos.rule})`, {
      closeReason: "time exit",
      fillModel: "time-exit-market",
    });
    state.open = state.open.filter((p) => p.id !== pos.id);
    state.closed.push(record);
    state.balance = Number((state.balance + record.pnl).toFixed(2));
    writeState(state);
    return { ok: true, record };
  }
  return { ok: false, reason: `close not supported in ${config.mode} mode` };
}

/** Read-only view of the executor book for the Old trades / Exness orders split. */
function directBook() {
  const state = readState();
  return {
    open: Array.isArray(state.open) ? state.open : [],
    closed: Array.isArray(state.closed) ? state.closed : [],
    account: state.account || null,
  };
}

module.exports = {
  maybeSyncAccount,
  directBook,
  liveSpreads,
  reconcile,
  testBroker,
  place,
  mark,
  trailStops,
  manageDailyRules,
  closePosition,
  isDemoRuleSignal,
  DEMO_RULE_IDS,
  status,
  kill,
  revive,
  rebase,
  testBridge,
  syncAccount,
  syncSpreads,
  brokerSymbol,
  valuePerUnit,
  sizeFor,
  refusal,
};
