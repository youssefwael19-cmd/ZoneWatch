/**
 * How many configurations have been tried, and how many still pass.
 *
 * A page that reports a best split and says nothing about how many splits it
 * looked at is telling half the story. If you try 40 variations at a 5% bar,
 * about two look good by luck alone; the honest question is not "is this row
 * positive?" but "is it positive out of how many tries?".
 *
 * This module counts the configurations the repository has actually measured,
 * from the source that registered each family. The counts are deliberately
 * conservative and listed with their source, so the total can be checked:
 *
 *   journal splits        the buckets `journal.summary()` reports
 *   registered candidates rule changes with a sample and a bar fixed in source
 *   entry strata          the geometry strata registered the same way
 *   live lab cells        one fixed rule per market, measured on unseen blocks
 *   brain cells           market × timeframe × condition cells (30 Nov 2026)
 *   edge search, pass 1   4 displacement × 3 entry × 3 stop × 5 filters, 2 markets
 *   edge search, pass 2   5 × 2 × 3 × (4 filters × 3 touches × 2 strength × 2 edge), 2 markets
 *   forward test          8 configs on 2 markets
 *   optimisation grids    6 + 10 + 4 named configs
 *
 * `passing` counts only the families that are re-measured on the live record:
 * a live lab market whose verdict is tradable after costs, and a registered
 * candidate that reached its sample and cleared its bar. It is not a count of
 * how many of the historical variants were positive — most of those studies
 * concluded "no edge" and are not re-read here.
 */

const { CANDIDATES, STRATA } = require("./shadowledger");

const HISTORICAL = [
  {
    id: "brain-cells",
    label: "Brain cells (market × timeframe × condition)",
    count: 76,
    source: "README.md, measured 30 Nov 2026",
  },
  {
    id: "edge-search-1",
    label: "Edge search, pass 1",
    count: 180 * 2,
    source: "research/edge_search.js: 4 × 3 × 3 × 5 configs on 2 markets",
  },
  {
    id: "edge-search-2",
    label: "Edge search, pass 2",
    count: 5 * 2 * 3 * 4 * 3 * 2 * 2 * 2,
    source: "research/edge_search2.js: 5 × 2 × 3 × 48 configs on 2 markets",
  },
  {
    id: "forward-test",
    label: "Old forward test",
    count: 8 * 2,
    source: "backtest_walkforward.js: 2 multipliers × 4 targets on 2 markets",
  },
  {
    id: "optimisation",
    label: "Old optimisation grids",
    count: 6 + 10 + 4,
    source: "backtest_optimize.js, backtest_optimize2.js, backtest_optimize3.js",
  },
];

/**
 * @param {object} args
 * @param {number} [args.splits]      how many splits journal.summary() reports
 * @param {number} [args.labCells]    live lab markets measured under the fixed rule
 * @param {number} [args.labPassing]  those whose verdict is tradable after costs
 * @param {number} [args.promote]     registered candidates that cleared their bar
 */
function report({ splits = 0, labCells = 0, labPassing = 0, promote = 0 } = {}) {
  const families = [
    {
      id: "journal-splits",
      label: "Journal splits (market, session, trend, zone, lane, …)",
      count: Math.max(0, Number(splits) || 0),
      source: "server/journal.js summary()",
    },
    {
      id: "registered-candidates",
      label: "Registered rule-change candidates",
      count: CANDIDATES.length,
      source: "server/shadowledger.js",
    },
    {
      id: "strata",
      label: "Entry-geometry strata",
      count: STRATA.length,
      source: "server/shadowledger.js",
    },
    {
      id: "live-lab",
      label: "Live-rule lab (one fixed rule per market)",
      count: Math.max(0, Number(labCells) || 0),
      source: "server/lab.js results",
    },
    ...HISTORICAL,
  ];
  const configurations = families.reduce((a, f) => a + f.count, 0);
  const passing = Math.max(0, Number(labPassing) || 0) + Math.max(0, Number(promote) || 0);
  return {
    configurations,
    passing,
    families,
    // At a 5% bar, one in twenty worthless variations looks positive. This is
    // the number to compare `passing` with, not zero.
    expectedByLuck: Math.round(configurations / 20),
    note:
      `${passing} passing out of ${configurations} tried is the number to trust. ` +
      "With this many comparisons, about one in twenty can look good from luck alone.",
  };
}

module.exports = { report, HISTORICAL };
