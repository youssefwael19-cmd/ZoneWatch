/**
 * Broker cost profiles: what each broker's own published average spread costs.
 *
 * The trades in this app are simulated. There is no broker account to read a
 * live quote from, so a cost has to come from somewhere honest. This module is
 * that place: the published average spread of the broker the owner actually
 * uses, for each market the app trades, with the source and the date beside
 * every number.
 *
 * The label matters as much as the number. A spread read from a live quote is
 * an observation; a spread copied from a published average is a model. The
 * book says which one every row is, and never calls the second the first.
 *
 * A broker with no published average for a market gets the worst published
 * figure of the brokers that do have one, marked "estimated". VCG Markets
 * publishes no average at all, so its whole column is the highest of the other
 * two and every row is marked estimated.
 */

// Every average below was read on this date. A published average is a snapshot,
// not a live quote: it is one number per market, not a spread at 09:41.
const CHECKED_AT = "2026-12-12";

const MARKETS = [
  "XAUUSD",
  "XAGUSD",
  "EURUSD",
  "GBPUSD",
  "USDJPY",
  "AUDUSD",
  "USDCAD",
  "USDCHF",
  "NZDJPY",
  "AUDJPY",
  "EURJPY",
  "GBPJPY",
  "BTCUSD",
];

// A pip is 0.0001 on a five-digit pair, 0.01 on a yen pair, and 0.01 on gold
// and silver. The user-facing figures are given in pips for exactly these, so
// the conversion is written down rather than left to a table of guesses.
const JPY_PAIRS = new Set(["USDJPY", "NZDJPY", "AUDJPY", "EURJPY", "GBPJPY"]);

function pipSize(symbol) {
  const key = String(symbol || "").toUpperCase();
  if (key === "BTCUSD") return 0.01; // "640 points" below, one point = 0.01 USD
  if (key === "XAUUSD" || key === "XAGUSD") return 0.01;
  return JPY_PAIRS.has(key) ? 0.01 : 0.0001;
}

/**
 * Exness Standard, average spread, no commission.
 * Given in pips except silver (published in dollars) and bitcoin (points).
 */
const EXNESS_PUBLISHED = {
  EURUSD: { pips: 0.8 },
  GBPUSD: { pips: 1.0 },
  USDJPY: { pips: 1.1 },
  AUDUSD: { pips: 0.9 },
  USDCAD: { pips: 1.6 },
  USDCHF: { pips: 1.3 },
  NZDJPY: { pips: 2.4 },
  AUDJPY: { pips: 1.1 },
  EURJPY: { pips: 1.6 },
  GBPJPY: { pips: 2.0 },
  XAUUSD: { pips: 22, text: "22 pips (0.22 USD)" },
  XAGUSD: { usd: 0.017, text: "0.017 USD" },
  BTCUSD: { points: 640, text: "640 points (6.40 USD)" },
};

/** JustMarkets Standard, average spread, no commission. */
const JUSTMARKETS_PUBLISHED = {
  EURUSD: { pips: 0.8 },
  GBPUSD: { pips: 1.1 },
  USDJPY: { pips: 1.4 },
  USDCAD: { pips: 1.5 },
  USDCHF: { pips: 1.4 },
  // Given as 3.0 pips, and the figure beside it (0.30 USD) is the one used:
  // 3.0 × 0.10 USD, the dollar size of a gold pip on this account.
  XAUUSD: { usd: 0.3, text: "3.0 pips (0.30 USD)" },
  XAGUSD: { pips: 3.1 },
};

const SOURCE = {
  exness: "Exness Standard account, average spread published by Exness",
  justmarkets: "JustMarkets Standard account, average spread published by JustMarkets",
  vcg: "VCG Markets publishes no average spread; this is the highest published figure of Exness Standard and JustMarkets Standard",
};

function unitsOf(symbol, published) {
  if (!published) return null;
  if (Number.isFinite(published.usd)) return Number(published.usd.toPrecision(10));
  if (Number.isFinite(published.points)) {
    const units = published.points * pipSize(symbol);
    return Number(units.toPrecision(10));
  }
  if (Number.isFinite(published.pips)) {
    const units = published.pips * pipSize(symbol);
    return Number(units.toPrecision(10));
  }
  return null;
}

/** What the published text says, for the line beside the number. */
function publishedText(symbol, published) {
  if (!published) return null;
  if (published.text) return published.text;
  if (Number.isFinite(published.pips)) return `${published.pips} pips`;
  return `${unitsOf(symbol, published)} price units`;
}

const EXNESS_UNITS = {};
for (const symbol of MARKETS) EXNESS_UNITS[symbol] = unitsOf(symbol, EXNESS_PUBLISHED[symbol]);
const JUSTMARKETS_UNITS = {};
for (const symbol of MARKETS) {
  JUSTMARKETS_UNITS[symbol] = unitsOf(symbol, JUSTMARKETS_PUBLISHED[symbol]);
}

function row(symbol, units, { source, published, estimated, note }) {
  return {
    symbol,
    units,
    source,
    published,
    estimated: estimated === true,
    note: note || null,
    checkedAt: CHECKED_AT,
    basis: "average spread, standard account, no commission",
  };
}

const TABLES = {
  "exness-standard": () => {
    const rows = {};
    for (const symbol of MARKETS) {
      const units = EXNESS_UNITS[symbol];
      if (!Number.isFinite(units)) continue;
      rows[symbol] = row(symbol, units, {
        source: SOURCE.exness,
        published: publishedText(symbol, EXNESS_PUBLISHED[symbol]),
        estimated: false,
      });
    }
    return rows;
  },
  "justmarkets-standard": () => {
    const rows = {};
    for (const symbol of MARKETS) {
      const own = JUSTMARKETS_UNITS[symbol];
      if (Number.isFinite(own)) {
        rows[symbol] = row(symbol, own, {
          source: SOURCE.justmarkets,
          published: publishedText(symbol, JUSTMARKETS_PUBLISHED[symbol]),
          estimated: false,
        });
        continue;
      }
      // No published figure: take the worst (highest) figure of the brokers
      // that do publish this market, and say it is an estimate.
      const worst = EXNESS_UNITS[symbol];
      if (!Number.isFinite(worst)) continue;
      rows[symbol] = row(symbol, worst, {
        source: SOURCE.exness,
        published: publishedText(symbol, EXNESS_PUBLISHED[symbol]),
        estimated: true,
        note: "JustMarkets publishes no average for this market; this is the worst published figure",
      });
    }
    return rows;
  },
  "vcg-standard": () => {
    const rows = {};
    for (const symbol of MARKETS) {
      const exness = EXNESS_UNITS[symbol];
      const just = JUSTMARKETS_UNITS[symbol];
      const worst = Math.max(
        Number.isFinite(exness) ? exness : 0,
        Number.isFinite(just) ? just : 0
      );
      if (!(worst > 0)) continue;
      const from = Number.isFinite(just) && just > exness ? "JustMarkets" : "Exness";
      rows[symbol] = row(symbol, worst, {
        source: SOURCE.vcg,
        published: `${worst} price units (highest of the two, from ${from})`,
        estimated: true,
        note: "VCG Markets publishes no average; every row here is the highest of the other two",
      });
    }
    return rows;
  },
  none: () => ({}),
};

const PROFILES = {
  "exness-standard": {
    key: "exness-standard",
    label: "Exness Standard",
    checkedAt: CHECKED_AT,
    description: "published average spread, standard account, no commission",
  },
  "justmarkets-standard": {
    key: "justmarkets-standard",
    label: "JustMarkets Standard",
    checkedAt: CHECKED_AT,
    description: "published average spread, standard account, no commission",
  },
  "vcg-standard": {
    key: "vcg-standard",
    label: "VCG Markets Standard",
    checkedAt: CHECKED_AT,
    description: "no published average: highest of the other two, every row estimated",
  },
  none: {
    key: "none",
    label: "None",
    checkedAt: null,
    description: "no broker cost is charged; trades are marked cost not recorded",
  },
};

const DEFAULT = "exness-standard";
const KEYS = Object.keys(PROFILES);

function normalise(key) {
  const value = String(key || "").trim().toLowerCase();
  return KEYS.includes(value) ? value : DEFAULT;
}

/** The whole selected table, built once per call from fixed constants. */
function tableFor(key) {
  const chosen = normalise(key);
  const build = TABLES[chosen] || TABLES[DEFAULT];
  return build();
}

/** One market's published average, in the instrument's own price units. */
function spreadFor(key, symbol) {
  const chosen = normalise(key);
  if (chosen === "none") return null;
  const row = tableFor(chosen)[String(symbol || "").toUpperCase()];
  if (!row || !(row.units > 0)) return null;
  return { ...row, profile: chosen };
}

/**
 * The modelled cost of one trade in R: the published spread over the stop
 * distance. Lots and contract size cancel out, as they do for every cost here.
 */
function modelledCostR(key, { symbol, entry, stop } = {}) {
  const spread = spreadFor(key, symbol);
  const risk = Math.abs(Number(entry) - Number(stop));
  if (!spread || !(risk > 0)) return null;
  return Number((spread.units / risk).toFixed(4));
}

/** Everything a screen needs to name the model and its source. */
function info(key) {
  const chosen = normalise(key);
  const profile = PROFILES[chosen];
  const rows = tableFor(chosen);
  const estimated = Object.values(rows).filter((r) => r.estimated).map((r) => r.symbol);
  return {
    ...profile,
    key: chosen,
    markets: Object.keys(rows).length,
    estimated,
    line:
      chosen === "none"
        ? "Cost model: None · no broker spread is charged, so new trades are marked cost not recorded"
        : `Cost model: ${profile.label} · spreads from published averages, checked ${profile.checkedAt}`,
  };
}

module.exports = {
  CHECKED_AT,
  DEFAULT,
  KEYS,
  PROFILES,
  MARKETS,
  pipSize,
  unitsOf,
  publishedText,
  normalise,
  tableFor,
  spreadFor,
  modelledCostR,
  info,
};
