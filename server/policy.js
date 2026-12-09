/**
 * What the app does with a signal, versioned separately from what it believes.
 *
 * Two different things change the record, and they were sharing one identity:
 *
 *   - the rule list (`LAB_RULES_VERSION` in strategies.js) — the families, the
 *     stop ladder, the cost model. A change here invalidates every measured
 *     cell and must be visible.
 *   - the execution policy — which extra filters hold a signal, how much is
 *     banked at 1R, whether exploration risks money. A change here does not
 *     change what a cell measured, only which signals reach the account.
 *
 * Keeping one number for both meant a filter tweak looked like a rule change
 * (and, worse, a rule change could hide behind an unchanged number). This is
 * the second number. It is reported with the journal so a row can always be
 * read against the policy that produced it.
 *
 * Bump this when a guard is added, removed or switched by default — not when
 * it is merely available and off.
 */
const POLICY_VERSION = 6;

const POLICIES = [
  {
    id: "partial",
    note: "half the position banked at +1R, paper only",
    since: 1,
  },
  {
    id: "daily-bias-filter",
    note: "a setup against the daily bias is held, journaled and shadow-priced",
    since: 1,
  },
  {
    id: "spread-guard",
    note: "an entry is refused when the live quote is 3x this market's normal spread",
    since: 1,
  },
  {
    id: "session-scoring",
    note: "the session is reported but no longer buys a confluence point",
    since: 2,
  },
  {
    id: "observed-cost",
    note: "a tracked signal is charged the spread it saw at entry, not the quote at exit",
    since: 2,
  },
  {
    id: "exploration-cap",
    note: "at most one exploration position open at a time (0 disables the cap)",
    since: 3,
  },
  {
    id: "exploration-brake",
    note: "a market whose last three exploration trades net −1.2R or worse, or whose last three all lost, stops exploring for two weeks",
    since: 5,
  },
  {
    id: "exploration-lane-stop",
    note: "the whole lane stops when its last ten closes net −4.0R or worse, or when thirty closes still fall short of the gate's +0.08R bar",
    since: 6,
  },
  {
    id: "exploration-priced",
    note: "a setup held only by the exploration brake or its priority order is labelled that way and priced by the shadow book",
    since: 6,
  },
  {
    id: "exploration-resume",
    note: "a paused market can resume early when the brake's own priced refusals net 0R or better (off by default)",
    since: 6,
  },
  {
    id: "exploration-priority",
    note: "the day's exploration slots can go to the markets with the least evidence (off by default)",
    since: 6,
  },
  {
    id: "sell-partial-level",
    note: "a short's partial is taken at its own +1R, below the entry, not above it",
    since: 3,
  },
];

function describe() {
  return { version: POLICY_VERSION, policies: POLICIES };
}

module.exports = { POLICY_VERSION, POLICIES, describe };
