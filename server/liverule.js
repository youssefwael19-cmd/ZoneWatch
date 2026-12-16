/**
 * The live 15m zone rule.
 *
 * Round 4 of the edge lab (16 December 2026) tested the best limit entry with a
 * wider stop, a 1R target and a 7-day hold. GBPUSD cleared the unchanged gate
 * on unseen data (+0.305R net on Exness Standard, t=3.21, 3/3 blocks, 100
 * trades), so that variant is the live rule. Every other market is still
 * measured by the lab, and the gate still decides which markets may trade.
 *
 * These values are the single source of truth for the lab, the watcher and
 * the signal tracker. Keep them equal to the tested variant.
 */
const LIVE_RULE = {
  id: "zone-limit-edge-wide-1r-7d",
  limitEntry: true,
  limitDepth: 0,
  wideStopAtr: 1.5,
  targetR: 1,
  holdHours: 168,
};

module.exports = { LIVE_RULE };
