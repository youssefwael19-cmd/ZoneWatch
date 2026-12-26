/**
 * Pips.
 *
 * Raw price distance is hard to read on its own: "1.7" on gold is a different
 * trade from "1.7" on another market. Every signal, result and alert message
 * carries pips next to the price.
 *
 * Gold uses 10 cents a pip. Nasdaq and bitcoin are quoted in points/dollars, so
 * their "pip" is one unit and messages label it "pts" to avoid pretending
 * otherwise.
 */

const PIP_SIZE = {
  XAUUSD: 0.1,
  NASDAQ: 1,
  // Bitcoin is quoted in dollars per coin, so one point is one dollar. Calling
  // that a "pip" would be wrong, and unitLabel already prints "pts".
  BTCUSD: 1,
};

function key(symbol) {
  return String(symbol == null ? "" : symbol)
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
}

/** How much price one pip is worth on this instrument. */
function pipSize(symbol) {
  const k = key(symbol);
  if (PIP_SIZE[k]) return PIP_SIZE[k];
  if (k.startsWith("NAS")) return 1;
  if (k === "GOLD" || k === "XAU") return 0.1;
  return 1;
}

/** Points is the honest word for an index; everything else is pips. */
function unitLabel(symbol) {
  return pipSize(symbol) === 1 ? "pts" : "pips";
}

function round1(value) {
  return Math.round(value * 10) / 10;
}

/** A raw price distance, converted to pips. Null when the input is unusable. */
function pipsOf(symbol, distance) {
  const n = Number(distance);
  if (!Number.isFinite(n)) return null;
  return round1(n / pipSize(symbol));
}

/** Signed pips from one price to another. */
function pipsBetween(symbol, from, to) {
  const a = Number(from);
  const b = Number(to);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return round1((b - a) / pipSize(symbol));
}

/**
 * "+12.4 pips" for a result, "12.4 pips" for a size that has no direction.
 * Pass { signed: false } for risk and reward, where a plus sign would only
 * clutter the message.
 */
function pipsLabel(symbol, pips, opts = {}) {
  const n = Number(pips);
  if (!Number.isFinite(n)) return "—";
  const rounded = round1(n);
  const signed = opts.signed !== false;
  const sign = signed && rounded > 0 ? "+" : "";
  return `${sign}${rounded} ${unitLabel(symbol)}`;
}

module.exports = { pipSize, unitLabel, pipsOf, pipsBetween, pipsLabel };
