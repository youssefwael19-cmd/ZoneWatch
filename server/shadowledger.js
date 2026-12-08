/**
 * The shadow ledger: every candidate rule change, registered before its data.
 *
 * The book now prices five refusals at once and three exit counterfactuals on
 * the same closed sample. Picking whichever row looks best *after* seeing the
 * table is how a +0.04R/trade shadow edge gets promoted as if it were a law —
 * with four or five comparisons, the largest one is positive by construction
 * even when every rule is worthless.
 *
 * So each candidate is declared here, in source, with the sample it must reach
 * and the number it must beat. The data arrives afterwards. A candidate has
 * three answers, and no fourth:
 *
 *   pending  the sample is not there yet; nothing may be said about it
 *   promote  it reached its sample and cleared its bar
 *   retire   it reached its sample and did not; stop re-reading the row
 *
 * The sample sizes are deliberately round and small. This is a book with ~50
 * closed trades; a bar that takes a year to reach is the same as no bar.
 * Nothing in this file changes a setting. It reports what the evidence says,
 * so a change can be made deliberately rather than drift in.
 */

const REGISTERED_AT = "2026-12-07";

/**
 * `source: "shadow"` reads the refusal table (refused setups the shadow book
 * paper-traded). `source: "audit"` reads the exit counterfactuals, where the
 * unit is the delta between two arms on the same bars.
 */
const CANDIDATES = [
  {
    id: "chop-refusal",
    source: "shadow",
    rule: "chop",
    question: "Should scalps in a ranging-volatile tape be allowed through?",
    flips: "the chop filter",
    minN: 40,
    promoteAtR: 0.5,
  },
  {
    id: "confirmation-wait",
    source: "shadow",
    rule: "no confirmation",
    question: "Is waiting for a reaction after the zone touch worth its refusals?",
    flips: "the confirmation wait",
    minN: 40,
    promoteAtR: 1,
  },
  {
    id: "gate-refusal",
    source: "shadow",
    rule: "gate",
    question: "Is the proven-rule gate refusing setups that would have paid?",
    flips: "the brain gate (refusal side)",
    minN: 30,
    promoteAtR: 0,
  },
  {
    id: "thin-stop",
    source: "shadow",
    rule: "thin stop",
    question: "Are stops inside the spread actually a bad trade?",
    flips: "the thin-stop refusal",
    minN: 20,
    promoteAtR: 0,
  },
  {
    id: "exploration-lane",
    source: "shadow",
    rule: "exploration (shadow)",
    question: "Does the exploration lane produce anything worth paying for?",
    flips: "the exploration lane",
    minN: 30,
    promoteAtR: 0.5,
  },
  {
    id: "half-stop",
    source: "audit",
    metric: "geometry",
    key: "halfRStopReplay",
    question: "Is a 0.5R stop better than the stop the app places?",
    flips: "stop width",
    minN: 40,
    promoteAtR: 2,
  },
  {
    id: "breakeven-stop",
    source: "audit",
    metric: "breakeven",
    key: "deltaR",
    question: "Does moving the stop to break-even at +1R cost more than it saves?",
    flips: "the break-even step of the ladder",
    minN: 35,
    promoteAtR: 0,
  },
  {
    id: "partial-at-1R",
    source: "audit",
    metric: "partial",
    key: "deltaR",
    question: "Is banking half at +1R worth more than running the whole position?",
    flips: "the partial at +1R",
    minN: 40,
    promoteAtR: 0,
  },
];

/**
 * The entry-geometry strata, registered before their data.
 *
 * The same discipline as the candidates above, applied to the question "why did
 * these trades never work". Each stratum compares two buckets of the same
 * census, states the sample each cell must reach, and the gap in percentage
 * points that would count as an answer. A promoted stratum is evidence for a
 * direction, not a rule change: the settings stay off until the corresponding
 * shadow arm clears its own bar.
 */
const STRATA = [
  {
    id: "stop-width-floor",
    how: "byStopAtr",
    question: "Does the never-worked share fall as the stop widens in ATR units?",
    flips: "stop width / volatility floor",
    minCell: 12,
    promoteAtPp: -12,
    direction: "falls",
  },
  {
    id: "entry-payup",
    how: "byPayUp",
    question: "Are the never-worked stop-outs the paid-up entries?",
    flips: "entry price (limit at the zone edge)",
    minCell: 12,
    promoteAtPp: 12,
    direction: "worse",
  },
  {
    id: "stop-inside-level",
    how: "byZoneHeight",
    question: "Is the stop sitting inside the level's own height?",
    flips: "stop placement (beyond the zone)",
    minCell: 12,
    promoteAtPp: 12,
    direction: "worse",
  },
  {
    id: "retest-after-stop",
    how: "afterStop",
    question: "Was the level retested after the stop, i.e. did the stop sit inside noise?",
    flips: "stop width / placement",
    minCell: 20,
    promoteAtShare: 50,
    direction: "share",
  },
];

function strataVerdict(c, census) {
  const pending = (note) => ({ verdict: "pending", note });
  if (!census) return pending("no census run yet");

  if (c.direction === "share") {
    const after = census.afterStop || {};
    const n = Number(after.n) || 0;
    const share = Number(after.share);
    if (n < c.minCell || !Number.isFinite(share)) {
      return pending(`${n} of ${c.minCell} stopped rows with a zone and bars; share unread`);
    }
    const detail = { n, share, sePp: after.sePp, medianMinutes: after.medianMinutes };
    return share >= c.promoteAtShare
      ? { verdict: "promote", detail, note: `${share}% of stops were retested within ${after.windowMinutes} min (bar ${c.promoteAtShare}%)` }
      : { verdict: "retire", detail, note: `${share}% retested, under the ${c.promoteAtShare}% bar` };
  }

  const rows = Array.isArray(census[c.how]) ? census[c.how] : [];
  // The two cells that carry the claim: the tightest/least and the widest/most.
  const first = rows[0];
  const last = rows[rows.length - 1];
  if (!first || !last) return pending("no strata in the census");
  if (first.n < c.minCell || last.n < c.minCell) {
    return pending(
      `${first.label} has ${first.n} of ${c.minCell}, ${last.label} has ${last.n} of ${c.minCell}; nothing may be said yet`
    );
  }
  const gap = Number((Number(last.share) - Number(first.share)).toFixed(1));
  const detail = {
    from: { label: first.label, n: first.n, share: first.share },
    to: { label: last.label, n: last.n, share: last.share },
    gapPp: gap,
  };
  const met = c.direction === "falls" ? gap <= c.promoteAtPp : gap >= c.promoteAtPp;
  return {
    verdict: met ? "promote" : "retire",
    detail,
    note: met
      ? `${last.label} is ${Math.abs(gap)}pp ${c.direction === "falls" ? "better" : "worse"} than ${first.label} (bar ${Math.abs(c.promoteAtPp)}pp)`
      : `${first.label} ${first.share}% vs ${last.label} ${last.share}%: the ${Math.abs(c.promoteAtPp)}pp gap is not there`,
  };
}

function strataReport({ census = null } = {}) {
  const rows = STRATA.map((c) => {
    const v = strataVerdict(c, census);
    return {
      id: c.id,
      question: c.question,
      flips: c.flips,
      minCell: c.minCell,
      bar: c.direction === "share" ? `>=${c.promoteAtShare}%` : `${Math.abs(c.promoteAtPp)}pp`,
      ...v,
    };
  });
  return {
    registeredAt: REGISTERED_AT,
    rows,
    note:
      "Registered before the census was read. A promoted stratum says the population behaves as the hypothesis predicts; it does not flip a setting, and the same multiple-comparison rule applies across these four.",
  };
}

function verdictOf({ n, minN, totalR, promoteAtR }) {
  const have = Number(n) || 0;
  const need = Number(minN) || 0;
  if (have < need) {
    return {
      verdict: "pending",
      remaining: need - have,
      note: `${have} of ${need} priced rows; nothing may be said yet`,
    };
  }
  const total = Number(totalR) || 0;
  const bar = Number(promoteAtR) || 0;
  if (total > 0 && total >= bar) {
    return { verdict: "promote", remaining: 0, note: `cleared its pre-registered bar (${total.toFixed(2)}R vs ${bar}R)` };
  }
  return { verdict: "retire", remaining: 0, note: `reached ${need} rows without clearing ${bar}R; stop re-reading it` };
}

/**
 * @param {object} args
 * @param {Array} [args.table]   refusals.table(...).rows
 * @param {object} [args.audit]  tracker.exitAudit()
 * @param {object} [args.extra]  { halfRStopReplay: replay.study(...) }
 */
function report({ table = [], audit = null, extra = {} } = {}) {
  const shadow = new Map((Array.isArray(table) ? table : []).map((r) => [r.rule, r]));
  const events = audit && audit.breakeven ? audit.breakeven : {};
  const partial = audit && audit.partial ? audit.partial : {};

  const rows = CANDIDATES.map((c) => {
    let n = 0;
    let totalR = 0;
    let detail = null;
    if (c.source === "shadow") {
      const r = shadow.get(c.rule);
      n = r ? r.shadowClosed : 0;
      totalR = r ? r.totalR : 0;
      detail = r ? { avgR: r.avgR, winrate: r.winrate } : null;
    } else if (c.metric === "geometry") {
      const g = extra && extra[c.key];
      n = g ? g.paired : 0;
      totalR = g ? g.deltaNetR : 0;
      detail = g
        ? { deltaGrossR: g.deltaGrossR, improved: g.improved, worsened: g.worsened }
        : { note: "priced by GET /api/experiments, which has the bars" };
    } else if (c.metric === "breakeven") {
      n = Number(events.pairs) || 0;
      totalR = Number(events[c.key]) || 0;
      detail = { engaged: Number(events.engaged) || 0 };
    } else if (c.metric === "partial") {
      n = Number(partial.pairs) || 0;
      totalR = Number(partial[c.key]) || 0;
      detail = { projected: partial.projected || null };
    }
    return {
      id: c.id,
      question: c.question,
      flips: c.flips,
      source: c.source,
      minN: c.minN,
      promoteAtR: c.promoteAtR,
      n,
      totalR: Number((Number(totalR) || 0).toFixed(2)),
      ...verdictOf({ n, minN: c.minN, totalR, promoteAtR: c.promoteAtR }),
      detail,
    };
  });

  return {
    registeredAt: REGISTERED_AT,
    rows,
    pending: rows.filter((r) => r.verdict === "pending").length,
    promote: rows.filter((r) => r.verdict === "promote").length,
    retire: rows.filter((r) => r.verdict === "retire").length,
    note:
      "Each candidate's sample size and pass mark were fixed in source before its data arrived. A pending row is not evidence in either direction.",
  };
}

module.exports = { report, strataReport, verdictOf, CANDIDATES, STRATA, REGISTERED_AT };
