/**
 * Which side of the dollar a position is on.
 *
 * Two markets in the same correlation group are one bet placed twice, and the
 * journal already counts that. Dollar direction is the coarser version of the
 * same fact: long EURUSD, short USDJPY and long XAUUSD are all one trade —
 * short dollars — whatever the pair names say. At 0.5% risk each, three of them
 * is 1.5% on a single move, which is exactly what a two-slot limit is supposed
 * to prevent and does not.
 *
 * This is measurement plus one optional cap. The cap is off at zero (the
 * default): the journal's own `byConcurrency` bucket says overlapping trades
 * made 0.00R against +0.04R for sole positions, which is a reason to look, not
 * yet a reason to refuse.
 *
 * Sign convention: +1 is long dollars, −1 is short dollars, 0 is a market with
 * no dollar leg (a cross like NZDJPY, or an index quoted in points).
 */

/** A 6-letter pair quotes BASE/QUOTE; the quote currency is the second half. */
const PAIR = /^[A-Z]{6}$/;

// Metals and crypto: quoted in dollars, so buying the thing sells the dollar.
const QUOTE_USD = new Set(["XAUUSD", "XAGUSD", "BTCUSD", "ETHUSD"]);

// Dollar-denominated indices. They have no FX leg to trade, but their risk is
// driven by the same US data that moves the dollar, so they are grouped in
// rather than silently dropped.
const USD_INDICES = new Set(["NASDAQ", "US30", "SPX500", "NAS100", "US500"]);

function usdSign(symbol, side) {
  const s = String(symbol || "").toUpperCase();
  const dir = side === "BUY" ? 1 : side === "SELL" ? -1 : 0;
  if (!dir) return 0;
  // Named markets first: "NASDAQ" is six letters and would otherwise be read
  // as a currency pair whose quote leg is "DAQ".
  if (USD_INDICES.has(s)) return dir; // treated as a dollar-risk proxy
  if (QUOTE_USD.has(s)) return -dir; // long gold is short dollars
  if (PAIR.test(s)) {
    if (s.slice(3) === "USD") return -dir; // EURUSD: buying euros sells dollars
    if (s.slice(0, 3) === "USD") return dir; // USDJPY: buying dollars
    return 0; // a cross: no dollar leg
  }
  return 0;
}

function signLabel(sign) {
  return sign > 0 ? "long USD" : sign < 0 ? "short USD" : "no dollar leg";
}

function money(n) {
  return Number((Number(n) || 0).toFixed(2));
}

/** Open risk, split by which way it is exposed to the dollar. */
function breakdown(open = []) {
  let longUsd = 0;
  let shortUsd = 0;
  let neutral = 0;
  for (const p of open) {
    const risk = Math.abs(Number(p && p.riskMoney) || 0);
    const sign = usdSign(p && p.symbol, p && p.side);
    if (sign > 0) longUsd += risk;
    else if (sign < 0) shortUsd += risk;
    else neutral += risk;
  }
  return {
    n: open.length,
    longUsd: money(longUsd),
    shortUsd: money(shortUsd),
    neutral: money(neutral),
    netUsd: money(longUsd - shortUsd),
    grossUsd: money(longUsd + shortUsd),
  };
}

/**
 * What one more order would add to the side it lands on.
 *
 * `riskMoney` is the risk of the candidate, which is only known after the
 * position is sized — so this is called from place(), not from the pre-sizing
 * refusal list.
 */
function sameSide({ open = [], symbol, side, riskMoney = 0 } = {}) {
  const sign = usdSign(symbol, side);
  const candidate = Math.abs(Number(riskMoney) || 0);
  if (!sign) {
    return { sign: 0, risk: money(candidate), existing: 0, partners: [], candidate: money(candidate) };
  }
  const partners = open.filter((p) => usdSign(p.symbol, p.side) === sign);
  const existing = partners.reduce((a, p) => a + Math.abs(Number(p.riskMoney) || 0), 0);
  return {
    sign,
    existing: money(existing),
    candidate: money(candidate),
    risk: money(existing + candidate),
    partners: partners.map((p) => p.symbol),
  };
}

/**
 * The optional cap, as a percentage of equity on one dollar side.
 *
 * Zero means off. It compares *risk*, not notional: 2% of the account on one
 * side is the number that decides whether a bad hour is survivable, and
 * notional at 1:2000 leverage says nothing about that.
 */
function capBreach({ open = [], symbol, side, riskMoney = 0, equity = null, config = null } = {}) {
  const pct = Number(config && config.maxCorrelatedRiskPct);
  const active = Number.isFinite(pct) && pct > 0;
  const eq = Number(equity);
  const cap = active && eq > 0 ? (eq * pct) / 100 : null;
  const sideRisk = sameSide({ open, symbol, side, riskMoney });
  if (!active || !(cap > 0)) {
    return { active: false, blocked: false, cap, ...sideRisk, reason: null };
  }
  if (!sideRisk.sign) {
    return { active: true, blocked: false, cap, ...sideRisk, reason: null };
  }
  const blocked = sideRisk.risk > cap + 1e-9;
  return {
    active: true,
    blocked,
    cap: money(cap),
    ...sideRisk,
    reason: blocked
      ? `same dollar side would carry $${sideRisk.risk.toFixed(2)} of risk against a $${cap.toFixed(2)} cap (${pct}% of equity; already ${sideRisk.partners.join(", ") || "none"})`
      : null,
  };
}

module.exports = { usdSign, signLabel, breakdown, sameSide, capBreach };
