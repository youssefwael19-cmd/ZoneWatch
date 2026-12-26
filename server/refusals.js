/**
 * One league table for every rule that holds a signal back.
 *
 * Six filters now decide that a setup is not a trade: the proven-rule gate, the
 * daily-bias filter, the spread guard, the thin-stop refusal, the chop rule and
 * the confirmation wait. Each writes a held row to the journal; the ones that
 * reach the shadow book are also priced, because the shadow book takes the
 * gate's refusals and paper-trades them.
 *
 * Split across two panels, no single filter could be judged. Here they are side
 * by side: how many setups each held, and what the ones the shadow book took
 * would have made. A filter that holds setups the shadow book wins with is
 * costing the account money; one whose refusals lose is earning its keep.
 *
 * Read-only. Nothing here changes a signal or a setting.
 */

const marketscope = require("./marketscope");

const RULES = [
  { id: "daily bias", test: /daily bias/i },
  { id: "spread guard", test: /spread guard/i },
  { id: "thin stop", test: /stop too tight/i },
  { id: "thin edge", test: /inside .*round-trip cost|edge too small/i },
  { id: "chased entry", test: /chased the entry|already left the zone/i },
  { id: "chop", test: /ranging-volatile|scalp setup refused/i },
  { id: "no confirmation", test: /waiting for a reaction/i },
  // The exploration brake and the priority order hold setups of their own; the
  // shadow book prices them like any other refusal, so they get their own row
  // instead of hiding inside "gate".
  { id: "exploration brake", test: /exploration (brake|stopped)/i },
  { id: "exploration priority", test: /exploration priority/i },
  { id: "exploration (shadow)", test: /exploration is priced/i },
  { id: "capacity", test: /already holding|free margin|not enough/i },
  { id: "exploration cap", test: /exploration cap/i },
];

function category(reason) {
  const text = String(reason || "");
  if (!text) return "unrecorded";
  const hit = RULES.find((rule) => rule.test.test(text));
  return hit ? hit.id : "gate";
}

/** A shadow row's result in R, off the risk it actually reserved. */
function rOf(row) {
  const risk = Number(row && row.riskMoney);
  const pnl = Number(row && row.pnl);
  if (!(risk > 0) || !Number.isFinite(pnl)) return null;
  return pnl / risk;
}

/**
 * @param {object} args
 * @param {Array} args.journal  journal entries (held ones are counted)
 * @param {Array} args.shadow   the shadow book's closed rows (priced)
 */
function table({ journal = [], shadow = [] } = {}) {
  journal = marketscope.filterBySymbol(journal);
  shadow = marketscope.filterBySymbol(shadow);
  const map = new Map();
  const row = (id) => {
    if (!map.has(id)) {
      map.set(id, { rule: id, held: 0, shadowClosed: 0, wins: 0, losses: 0, totalR: 0 });
    }
    return map.get(id);
  };

  for (const entry of journal) {
    if (!entry || entry.status !== "held") continue;
    row(category(entry.heldReason)).held += 1;
  }

  for (const closed of shadow) {
    if (!closed) continue;
    if (closed.outcome !== "win" && closed.outcome !== "loss" && closed.outcome !== "breakeven") continue;
    const r = row(category(closed.heldReason));
    r.shadowClosed += 1;
    if (closed.outcome === "win") r.wins += 1;
    if (closed.outcome === "loss") r.losses += 1;
    const R = rOf(closed);
    if (R != null) r.totalR += R;
  }

  return {
    rows: [...map.values()]
      .map((r) => ({
        ...r,
        totalR: Number(r.totalR.toFixed(2)),
        avgR: r.shadowClosed ? Number((r.totalR / r.shadowClosed).toFixed(3)) : null,
        winrate: r.shadowClosed ? Number(((r.wins / r.shadowClosed) * 100).toFixed(1)) : null,
      }))
      .sort((a, b) => b.held - a.held),
    note:
      "Held counts cover every journal row; the priced column is the shadow book's own paper result for refusals it took. Read n before the R.",
  };
}

module.exports = { category, table };
