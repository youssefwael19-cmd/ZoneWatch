/*
 * Scratch script, not part of the app: which items on the confluence checklist
 * actually pay?
 *
 * The checklist (signals.js) scores a setup on 1h trend, daily bias, volatility,
 * session and zone touches, and that score becomes every signal's `confidence`.
 * Nothing has ever measured whether agreeing with an item is worth R. This reads
 * the journal and answers that per item, net of spread where the row has it, with
 * the sample size next to every number.
 *
 * Read-only. Writes nothing.
 */
const stateDir = require("../server/stateDir");
const fs = require("fs");

const FILE = stateDir.file("journal.json");
let entries = [];
try {
  entries = JSON.parse(fs.readFileSync(FILE, "utf8")).entries || [];
} catch (err) {
  console.error(`could not read ${FILE}: ${err.message}`);
  process.exit(1);
}

const closed = entries.filter(
  (e) => e.status !== "held" && (e.outcome === "win" || e.outcome === "loss" || e.outcome === "breakeven")
);
const rOf = (e) => Number(e.rNet != null ? e.rNet : e.rMultiple) || 0;

function table(title, keyFn) {
  const groups = new Map();
  for (const e of closed) {
    const key = keyFn(e);
    if (key == null) continue;
    const g = groups.get(key) || { n: 0, wins: 0, r: 0 };
    g.n++;
    g.r += rOf(e);
    if (e.outcome === "win") g.wins++;
    groups.set(key, g);
  }
  const rows = [...groups.entries()]
    .map(([label, g]) => ({
      label,
      n: g.n,
      winrate: Number(((g.wins / g.n) * 100).toFixed(0)),
      expectancy: Number((g.r / g.n).toFixed(2)),
      totalR: Number(g.r.toFixed(1)),
    }))
    .sort((a, b) => b.n - a.n);
  console.log(`\n${title}`);
  for (const r of rows) {
    const flag = r.n < 10 ? "  (too few to judge)" : "";
    console.log(
      `  ${String(r.label).padEnd(22)} n=${String(r.n).padStart(3)}  win ${String(r.winrate).padStart(3)}%  ${r.expectancy
        .toFixed(2)
        .padStart(6)}R/trade  total ${r.totalR.toFixed(1)}R${flag}`
    );
  }
}

console.log(`closed trades in the journal: ${closed.length} (of ${entries.length} entries)`);

table("1h trend agreement", (e) => (e.features && e.features.htfAgrees === true ? "agrees" : e.features && e.features.htfAgrees === false ? "against" : null));
table("daily bias agreement", (e) => (e.features && e.features.dailyAgrees === true ? "agrees" : e.features && e.features.dailyAgrees === false ? "against" : null));
table("session", (e) => (e.features && e.features.session) || null);
table("volatility expanded", (e) => {
  const v = e.features && e.features.volatilityExpanded;
  return v === true ? "expanded" : v === false ? "quiet" : null;
});
table("zone touches before entry", (e) => {
  const t = e.features && e.features.zoneTouches;
  return Number.isFinite(Number(t)) ? (Number(t) === 0 ? "fresh (0)" : Number(t) === 1 ? "1" : "2+") : null;
});
table("confluence score", (e) => {
  const s = e.features && e.features.confluenceScore;
  return Number.isFinite(Number(s)) ? `${s}/5` : null;
});
table("proof source", (e) => (e.features && e.features.proofSource) || "gate");

console.log("\nA row with n < 10 is noise: the checklist should not be reweighted on it.");
