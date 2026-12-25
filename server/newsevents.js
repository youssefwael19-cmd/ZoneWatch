/**
 * Economic news helpers for alerts.
 *
 * This module is read-only: it classifies a calendar event, names the app
 * markets it can move, reads the surprise against forecast and turns a
 * released number into a plain suggestion for one market. It never places an
 * order and never changes a trading rule. Every idea it produces is a
 * suggestion only.
 */

const signals = require("./signals");

const MARKETS = [
  { symbol: "XAUUSD", label: "Gold (XAUUSD)", decimals: 2 },
  { symbol: "NASDAQ", label: "Nasdaq 100", decimals: 1 },
  { symbol: "BTCUSD", label: "Bitcoin (BTCUSD)", decimals: 1 },
];

const KIND_PATTERNS = [
  {
    kind: "fed",
    label: "Fed rates",
    big: true,
    test: /\b(fomc|federal funds|rate decision|fed interest|federal reserve|fed chair|powell|monetary policy)\b/i,
  },
  {
    kind: "inflation",
    label: "Inflation",
    big: true,
    test: /\b(cpi|consumer price|pce|ppi|producer price|inflation|price index)\b/i,
  },
  {
    kind: "jobs",
    label: "Jobs",
    big: true,
    test: /\b(non-?farm|nfp|payrolls|unemployment|jobless|claims|employment change|adp)\b/i,
  },
  {
    kind: "growth",
    label: "Growth",
    big: true,
    test: /\b(gdp|gross domestic|retail sales|ism|pmi|durable goods|industrial production)\b/i,
  },
];

const IMPACT_LINES = {
  inflation: {
    XAUUSD: "Hotter inflation usually lifts the dollar and yields and pushes gold down; cooler inflation can lift gold.",
    NASDAQ: "Hotter inflation usually pulls growth stocks down; cooler inflation can lift them.",
    BTCUSD: "Hotter inflation usually pressures bitcoin down with other risk assets; cooler inflation can lift it.",
  },
  jobs: {
    XAUUSD: "Stronger jobs usually lift the dollar and yields and push gold down; weaker jobs can lift gold.",
    NASDAQ: "Stronger jobs can lift yields and pressure Nasdaq; weaker jobs can support it.",
    BTCUSD: "Stronger jobs usually pressure bitcoin down; weaker jobs can support it.",
  },
  fed: {
    XAUUSD: "A hawkish Fed (higher rates or fewer cuts) usually pushes gold down; a dovish Fed can lift gold.",
    NASDAQ: "A hawkish Fed usually pressures Nasdaq; a dovish Fed can lift it.",
    BTCUSD: "A hawkish Fed usually pressures bitcoin; a dovish Fed can lift it.",
  },
  growth: {
    XAUUSD: "Stronger growth usually lifts the dollar and can push gold down; weaker growth can lift gold.",
    NASDAQ: "Stronger growth usually supports Nasdaq; weaker growth can pressure it.",
    BTCUSD: "Stronger growth usually supports bitcoin; weaker growth can pressure it.",
  },
  other: {
    XAUUSD: "This US release can move the dollar and yields, which usually moves gold the other way.",
    NASDAQ: "This US release can move yields and the dollar, which usually moves Nasdaq.",
    BTCUSD: "This US release can move the dollar and risk appetite, which usually moves bitcoin.",
  },
};

function classify(title) {
  const text = String(title || "");
  for (const pattern of KIND_PATTERNS) {
    if (pattern.test.test(text)) {
      return { kind: pattern.kind, label: pattern.label, big: pattern.big };
    }
  }
  return { kind: "other", label: "Other US data", big: false };
}

/** The three markets this event can move, with one plain line each. */
function marketImpacts(title) {
  const { kind } = classify(title);
  const lines = IMPACT_LINES[kind] || IMPACT_LINES.other;
  return MARKETS.map((m) => ({
    symbol: m.symbol,
    label: m.label,
    line: lines[m.symbol] || lines.XAUUSD,
  }));
}

function enrich(event) {
  const info = classify(event && event.title);
  return {
    ...event,
    newsKind: info.kind,
    newsKindLabel: info.label,
    bigEvent: info.big,
    markets: marketImpacts(event && event.title),
  };
}

/** Parse a calendar value such as "2.9%", "250K", "1.2M" into a number. */
function parseNumber(value) {
  if (value == null) return null;
  let text = String(value).trim().replace(/,/g, "").replace(/%/g, "");
  if (!text) return null;
  let scale = 1;
  const suffix = text.slice(-1).toUpperCase();
  if (suffix === "K") scale = 1e3;
  else if (suffix === "M") scale = 1e6;
  else if (suffix === "B") scale = 1e9;
  else if (suffix === "T") scale = 1e12;
  if (scale !== 1) text = text.slice(0, -1);
  const n = Number(text);
  if (!Number.isFinite(n)) return null;
  return n * scale;
}

/**
 * Read the release against the forecast.
 * Higher-than-forecast is stronger USD except for unemployment and jobless
 * claims, where a lower number is the strong reading.
 */
function surpriseOf(event) {
  const title = String((event && event.title) || "");
  const actual = parseNumber(event && event.actual);
  const forecast = parseNumber(event && event.forecast);
  if (actual == null || forecast == null) {
    return {
      known: false,
      surprise: "unknown",
      usdDirection: 0,
      actual,
      forecast,
      text: "The actual number is not available yet, so the surprise cannot be read.",
    };
  }
  const lowerIsStronger = /\b(unemployment|jobless|claims)\b/i.test(title);
  const diff = actual - forecast;
  if (Math.abs(diff) < 1e-9) {
    return {
      known: true,
      surprise: "inline",
      usdDirection: 0,
      actual,
      forecast,
      text: "The release matched the forecast.",
    };
  }
  const strongerUsd = lowerIsStronger ? diff < 0 : diff > 0;
  return {
    known: true,
    surprise: diff > 0 ? "beat" : "miss",
    usdDirection: strongerUsd ? 1 : -1,
    actual,
    forecast,
    text: strongerUsd
      ? "The release came in stronger than the market expected."
      : "The release came in weaker than the market expected.",
  };
}

/** Which side the news supports for one market. */
function sideForMarket(kind, symbol, usdDirection) {
  if (!usdDirection) return null;
  if (kind === "growth") {
    if (symbol === "XAUUSD") return usdDirection > 0 ? "SELL" : "BUY";
    return usdDirection > 0 ? "BUY" : "SELL";
  }
  return usdDirection > 0 ? "SELL" : "BUY";
}

function roundTo(value, decimals) {
  const f = 10 ** decimals;
  return Math.round(value * f) / f;
}

function decimalsFor(symbol) {
  const hit = MARKETS.find((m) => m.symbol === symbol);
  return hit ? hit.decimals : 2;
}

const MOVE_THRESHOLD_PCT = { XAUUSD: 0.05, NASDAQ: 0.08, BTCUSD: 0.1 };

function averageRange(bars, count = 14) {
  const slice = bars.slice(-Math.max(2, count));
  if (!slice.length) return 0;
  const sum = slice.reduce((a, b) => a + Math.abs(Number(b.h) - Number(b.l)), 0);
  return sum / slice.length;
}

function priceAtRelease(bars, eventMs) {
  if (!Array.isArray(bars) || !bars.length) return null;
  const barMs = 15 * 60 * 1000;
  const containing = bars.find((b) => Number(b.t) <= eventMs && eventMs < Number(b.t) + barMs);
  if (containing) return Number(containing.o);
  const after = bars.find((b) => Number(b.t) >= eventMs);
  if (after) return Number(after.o);
  return null;
}

function levelsFor({ symbol, side, bars, price }) {
  const decimals = decimalsFor(symbol);
  const recent = (bars || []).slice(-10);
  if (!recent.length || !Number.isFinite(price)) return null;
  const atr = averageRange(bars, 14) || Math.abs(price) * 0.001;
  const buffer = atr * 0.1;
  const highs = recent.map((b) => Number(b.h));
  const lows = recent.map((b) => Number(b.l));
  const swingHigh = Math.max(...highs);
  const swingLow = Math.min(...lows);
  let proof;
  let wrong;
  if (side === "BUY") {
    proof = swingHigh + buffer;
    wrong = swingLow - buffer;
    if (proof <= price + 0.3 * atr) proof = price + 1.5 * atr;
    if (wrong >= price - 0.3 * atr) wrong = price - atr;
  } else {
    proof = swingLow - buffer;
    wrong = swingHigh + buffer;
    if (proof >= price - 0.3 * atr) proof = price - 1.5 * atr;
    if (wrong <= price + 0.3 * atr) wrong = price + atr;
  }
  return {
    proof: roundTo(proof, decimals),
    wrong: roundTo(wrong, decimals),
    atr: roundTo(atr, decimals),
  };
}

/**
 * Build the 15-minute follow-up for a released big event.
 *
 * @returns {{outcome: "idea"|"no-clear-side"|"ignored", ...}}
 */
function followUp({ event, barsBySymbol = {}, prices = {}, now = Date.now() } = {}) {
  const title = String(event && event.title);
  const info = classify(title);
  const surprise = surpriseOf(event);
  const eventMs = new Date(event.date).getTime();

  if (!info.big) {
    return {
      outcome: "no-clear-side",
      event,
      text: "This is a small event, so no trade idea is given. The alert only named what it can move.",
      openIdea: false,
    };
  }
  if (!Number.isFinite(eventMs)) {
    return { outcome: "no-clear-side", event, text: "The release time is missing, so no idea can be built.", openIdea: false };
  }
  if (!surprise.known) {
    return { outcome: "no-clear-side", event, surprise, text: surprise.text, openIdea: false };
  }
  if (!surprise.usdDirection) {
    return { outcome: "no-clear-side", event, surprise, text: surprise.text + " No clear side.", openIdea: false };
  }

  const candidates = [];
  let anyMoved = false;
  const reasons = [];
  for (const market of MARKETS) {
    const bars = barsBySymbol[market.symbol] || [];
    const price = Number(prices[market.symbol]);
    const releasePrice = priceAtRelease(bars, eventMs);
    if (!Number.isFinite(price) || !Number.isFinite(releasePrice) || !bars.length) {
      reasons.push(`${market.symbol}: no 15m price data`);
      continue;
    }
    const movePct = ((price - releasePrice) / releasePrice) * 100;
    const threshold = MOVE_THRESHOLD_PCT[market.symbol] || 0.08;
    const moved = Math.abs(movePct) >= threshold;
    if (moved) anyMoved = true;
    const side = sideForMarket(info.kind, market.symbol, surprise.usdDirection);
    const trend = signals.trendOf(bars);
    if (!side) {
      reasons.push(`${market.symbol}: news gives no side`);
      continue;
    }
    const trendAgrees = (side === "BUY" && trend === "up") || (side === "SELL" && trend === "down");
    const moveAgrees = side === "BUY" ? movePct > 0 : movePct < 0;
    if (!moved) {
      reasons.push(`${market.symbol}: price barely moved (${movePct.toFixed(2)}%)`);
      continue;
    }
    if (!moveAgrees) {
      reasons.push(`${market.symbol}: price moved against the news side (${movePct.toFixed(2)}%)`);
      continue;
    }
    if (!trendAgrees) {
      reasons.push(`${market.symbol}: 15m trend is ${trend || "unclear"}, not ${side === "BUY" ? "up" : "down"}`);
      continue;
    }
    candidates.push({ symbol: market.symbol, side, trend, movePct, price, bars, releasePrice });
  }

  if (!anyMoved) {
    return {
      outcome: "ignored",
      event,
      surprise,
      text:
        `The market ignored the news: ${title} released, but none of XAUUSD, NASDAQ or BTCUSD ` +
        `moved enough after the release. No idea.`,
      openIdea: false,
    };
  }

  if (!candidates.length) {
    return {
      outcome: "no-clear-side",
      event,
      surprise,
      text: `No clear side. ${reasons.slice(0, 3).join("; ")}.`,
      openIdea: false,
    };
  }

  candidates.sort((a, b) => Math.abs(b.movePct) - Math.abs(a.movePct));
  const best = candidates[0];
  const levels = levelsFor({ symbol: best.symbol, side: best.side, bars: best.bars, price: best.price });
  if (!levels) {
    return {
      outcome: "no-clear-side",
      event,
      surprise,
      text: "No clear side: the levels for the best market could not be read.",
      openIdea: false,
    };
  }

  const label = (MARKETS.find((m) => m.symbol === best.symbol) || {}).label || best.symbol;
  const why =
    `${surprise.text} That points ${best.side === "BUY" ? "up" : "down"} for ${label}. ` +
    `The 15m trend is ${best.trend}, and price has moved ${best.movePct >= 0 ? "+" : ""}${best.movePct.toFixed(2)}% since the release.`;
  return {
    outcome: "idea",
    event,
    surprise,
    symbol: best.symbol,
    label,
    side: best.side,
    why,
    proof: levels.proof,
    wrong: levels.wrong,
    price: best.price,
    movePct: best.movePct,
    trend: best.trend,
    openIdea: true,
  };
}

/** What an event means for open trades. Put this first in the alert. */
function openTradeLines(openPositions = [], event, surprise = null) {
  const positions = Array.isArray(openPositions) ? openPositions : [];
  if (!positions.length) return [];
  const info = classify(event && event.title);
  const lines = [];
  for (const pos of positions) {
    const symbol = String(pos.symbol || "").toUpperCase();
    if (!MARKETS.some((m) => m.symbol === symbol)) continue;
    const side = String(pos.side || "").toUpperCase();
    let meaning;
    if (surprise && surprise.known) {
      if (!surprise.usdDirection) {
        meaning = "The release matched forecast, so the news gives no clear push either way.";
      } else {
        const newsSide = sideForMarket(info.kind, symbol, surprise.usdDirection);
        const withNews = newsSide === side;
        meaning = withNews
          ? "This release supports the direction of your trade."
          : "This release goes against the direction of your trade.";
      }
    } else {
      const hot = info.kind === "fed" ? "hawkish" : "stronger than forecast";
      const cool = info.kind === "fed" ? "dovish" : "weaker than forecast";
      if (info.kind === "growth" && symbol !== "XAUUSD") {
        meaning = `A stronger number usually supports this market and a weaker number usually pressures it.`;
      } else if (side === "BUY") {
        meaning = `A ${hot} number usually pushes ${symbol} down against this long; a ${cool} number can help it.`;
      } else if (side === "SELL") {
        meaning = `A ${hot} number usually pushes ${symbol} down, which helps this short; a ${cool} number can hurt it.`;
      } else {
        meaning = `Watch the release: a surprise can move ${symbol} quickly.`;
      }
    }
    lines.push(`Your open ${side || ""} ${symbol}: ${meaning}`.replace(/\s+/g, " ").trim());
  }
  return lines;
}

module.exports = {
  MARKETS,
  classify,
  marketImpacts,
  enrich,
  parseNumber,
  surpriseOf,
  sideForMarket,
  followUp,
  openTradeLines,
};
