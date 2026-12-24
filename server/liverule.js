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

/**
 * Temporary demo-trading window approved by Youssef on 23 December 2026.
 *
 * Demo auto-trading runs the current live rule (4 × spread minimum stop and
 * targetR 1) on the three app markets until the end of 9 January 2027 UTC.
 * Orders go to the Exness MT5 demo account through TickerAll (direct mode,
 * demo only). It is a fixed date window in code, not a saved setting: after
 * the window the normal settings and gates apply again. Daily limits are not
 * changed.
 */
const DEMO_WINDOW = {
  id: "demo-live-rule-until-2027-01-09",
  from: "2026-12-23T00:00:00.000Z",
  until: "2027-01-10T00:00:00.000Z",
  label: "Demo trading on the live rule until 9 January 2027",
  markets: ["XAUUSD", "NASDAQ", "BTCUSD"],
  minStopSpreads: 4,
  targetR: 1,
  mode: "direct",
  broker: "tickerall",
};

function demoWindow(now = Date.now()) {
  const at = Number(now);
  const fromMs = Date.parse(DEMO_WINDOW.from);
  const untilMs = Date.parse(DEMO_WINDOW.until);
  const active = Number.isFinite(at) && at >= fromMs && at < untilMs;
  return {
    ...DEMO_WINDOW,
    active,
    minutesLeft: active ? Math.ceil((untilMs - at) / 60000) : 0,
  };
}

module.exports = { LIVE_RULE, DEMO_WINDOW, demoWindow };
