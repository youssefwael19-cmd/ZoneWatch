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
 * Per-market live-rule changes that passed the unchanged lab gate on old data.
 *
 * XAUUSD: stop floor 24× spread (Round C v2: 327 trades, +0.152R net, t 2.77,
 * 3/3 blocks), entries only 07:00–21:00 UTC (Round L v1: 276 trades,
 * +0.190R net, t 3.19, 3/3 blocks), and the v1 volatility-scaled target at
 * 2.0× ATR(14) from the limit fill instead of fixed 1R (Round 21 v1: 275
 * trades, +0.168R net, t 2.57, 3/3 blocks). NASDAQ and BTCUSD keep the base
 * rule.
 */
const MARKET_RULES = {
  XAUUSD: {
    minStopSpreads: 24,
    hours: [7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20],
    entryWindowUtc: "07:00-21:00",
    targetAtr: 2,
  },
};

function liveRuleFor(symbol) {
  const key = String(symbol || "").toUpperCase();
  const extra = MARKET_RULES[key] || null;
  return extra ? { ...LIVE_RULE, ...extra } : { ...LIVE_RULE };
}

/**
 * Temporary demo-trading window approved by Youssef on 23 December 2026.
 *
 * Demo auto-trading runs the current live rule (base: 4 × spread minimum stop
 * and targetR 1; XAUUSD keeps its 24× floor, 07:00–21:00 UTC window and
 * 2.0× ATR(14) target) on the three app markets until the end of 9 January 2027
 * UTC. Orders go to the Exness MT5 demo account through TickerAll (direct mode,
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
  marketRules: {
    XAUUSD: { minStopSpreads: 24, entryWindowUtc: "07:00-21:00", targetAtr: 2 },
  },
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

module.exports = { LIVE_RULE, MARKET_RULES, liveRuleFor, DEMO_WINDOW, demoWindow };
