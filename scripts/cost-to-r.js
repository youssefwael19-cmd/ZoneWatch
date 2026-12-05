/*
 * Scratch script, not part of the app: what each market costs, in R, and whether
 * its own history can pay a 2R target at all.
 *
 * Two questions, one table:
 *   1. costR — the round-trip spread divided by the stop distance. Lots cancel
 *      out, so this is the share of 1R the broker takes before the trade starts.
 *      A market where costR is large needs a much higher win rate to break even.
 *   2. geometry — the median best excursion (MFE) in R. If a market's typical
 *      best is under 1R, the 2R target is not a target, it is a lottery ticket,
 *      and the exit rule (not the entry) is what has to change.
 *
 * Read-only. Writes nothing.
 */
const fs = require("fs");
const stateDir = require("../server/stateDir");
const costs = require("../server/costs");

const FILE = stateDir.file("signals.json");
let history = [];
try {
  history = JSON.parse(fs.readFileSync(FILE, "utf8")).history || [];
} catch (err) {
  console.error(`could not read ${FILE}: ${err.message}`);
  process.exit(1);
}

const closed = history.filter(
  (h) => h.outcome === "win" || h.outcome === "loss" || h.outcome === "breakeven" || h.outcome === "expired"
);

const median = (xs) => {
  const v = xs.map(Number).filter(Number.isFinite).sort((a, b) => a - b);
  if (!v.length) return null;
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
};

const bySymbol = new Map();
for (const h of closed) {
  const entry = Number(h.entry ?? h.price);
  const risk = Math.abs(entry - Number(h.stop));
  if (!(risk > 0)) continue;
  const g = bySymbol.get(h.symbol) || { n: 0, risks: [], mfe: [], to1r: [], r: 0, wins: 0, reached1: 0 };
  g.n++;
  g.risks.push(risk);
  g.r += Number(h.rNet != null ? h.rNet : h.rMultiple) || 0;
  if (h.outcome === "win") g.wins++;
  if (Number.isFinite(Number(h.mfeR))) {
    g.mfe.push(Number(h.mfeR));
    if (Number(h.mfeR) >= 1) g.reached1++;
  }
  if (Number.isFinite(Number(h.minutesTo1R))) g.to1r.push(Number(h.minutesTo1R));
  bySymbol.set(h.symbol, g);
}

const rows = [];
for (const [symbol, g] of bySymbol) {
  const stop = median(g.risks);
  const spread = costs.spreadInfo(symbol, null).units;
  const costR = Number.isFinite(Number(spread)) && stop > 0 ? Number(spread) / stop : null;
  const breakEven =
    costR == null ? null : Number((((1 + costR) / (1 + 2)) * 100).toFixed(1));
  rows.push({
    symbol,
    n: g.n,
    winrate: Number(((g.wins / g.n) * 100).toFixed(0)),
    expectancy: Number((g.r / g.n).toFixed(2)),
    stop,
    spread,
    costR: costR == null ? null : Number(costR.toFixed(4)),
    breakEven,
    medMfe: median(g.mfe),
    reached1: g.mfe.length ? Math.round((g.reached1 / g.mfe.length) * 100) : null,
    medTo1r: median(g.to1r),
  });
}

rows.sort((a, b) => (b.costR ?? -1) - (a.costR ?? -1));
console.log(`closed signals: ${closed.length}\n`);
console.log("symbol      n  win%   expR   stopDist      spread   costR  b/e%   medMFE  1R%  medMin1R");
for (const r of rows) {
  console.log(
    [
      r.symbol.padEnd(9),
      String(r.n).padStart(3),
      String(r.winrate).padStart(4),
      String(r.expectancy).padStart(6),
      (r.stop == null ? "—" : r.stop.toPrecision(4)).padStart(10),
      (r.spread == null ? "—" : String(r.spread)).padStart(9),
      (r.costR == null ? "—" : r.costR.toFixed(4)).padStart(7),
      (r.breakEven == null ? "—" : `${r.breakEven}`).padStart(6),
      (r.medMfe == null ? "—" : r.medMfe.toFixed(2)).padStart(7),
      (r.reached1 == null ? "—" : `${r.reached1}`).padStart(4),
      (r.medTo1r == null ? "—" : String(Math.round(r.medTo1r))).padStart(8),
    ].join(" ")
  );
}

const withMfe = rows.filter((r) => r.medMfe != null);
if (withMfe.length) {
  const under1 = withMfe.filter((r) => r.medMfe < 1).map((r) => r.symbol);
  console.log(
    `\nmarkets whose median best excursion never reached 1R: ${under1.length ? under1.join(", ") : "none"}`
  );
  console.log(
    "A median MFE under 2R means the 2R target is only paid on the tail; the exit rule, not the entry, is what has to change there."
  );
}
