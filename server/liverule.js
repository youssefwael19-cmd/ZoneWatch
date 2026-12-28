/**
 * The live rules per market.
 *
 * Fallback base rule: the old 15m zone rule from Round 4 — limit entry at the
 * zone far edge, 1.5×ATR stop, 1R target, 7-day hold, 4× spread floor. Kept
 * untouched in code so NASDAQ can switch back to it if the demo loses.
 *
 * XAUUSD and BTCUSD run the daily rules that passed the research gate on old
 * data (Youssef approved both on 25 December 2026). NASDAQ moved to its daily
 * momentum rule on 26 December 2026:
 *
 *   XAUUSD — daily SMA(200) trend v2 (Round 27) with the tested break-even
 *            stop (Round 31, approved by Youssef on 28 December 2026): BUY at
 *            the next daily open when the daily close is above SMA(200) and
 *            SMA(200) is above its value 20 daily bars ago; SELL is the mirror.
 *            Stop 2.0×ATR(14) with a 4× spread floor. Target 2R. Time exit at
 *            the close of the 20th daily bar. After a daily close at +1R or
 *            more, move the stop to break-even (entry plus 0.22 spread + 2 ×
 *            0.055 slippage for BUY; the mirror for SELL). 482 trades, +0.226R
 *            net, t 3.57, 3/3 blocks (+0.281 / +0.113 / +0.268), win rate
 *            41.9%, 215 trades moved to break-even. Replaced the old gold rule
 *            exit (+0.190R, t 3.51).
 *
 *   BTCUSD — daily 20-day closing breakout with 2.0×ATR trailing exit v1
 *            (Round 30, BTC test design): BUY at the next daily open when the
 *            daily close is above the highest high of the prior 20 daily bars
 *            and above SMA(200); SELL is the mirror. Stop 2.0×ATR(14) with a
 *            4× spread floor. Trail the stop 2.0×ATR behind the best close
 *            since entry. No fixed target. Safety time exit at the close of
 *            the 100th daily bar. 143 trades, +0.474R net, t 3.50, 3/3 blocks;
 *            both halves passed under the BTC design.
 *
 *   NASDAQ — daily 300-day time-series momentum long only v1 (Round 36,
 *            approved by Youssef on 28 December 2026): BUY at the next daily
 *            open when the daily close is above the close 300 days ago; no
 *            shorts. Initial stop 2.5×ATR(14) with a 4× spread floor. Trail
 *            the stop 3.6×ATR(14) behind the best close since entry, with the
 *            4× spread floor. Close at the daily close when momentum flips
 *            (close no longer above the close 300 days before). No fixed
 *            target and no time exit. 255 trades, +0.345R net, t 3.19, 3/3
 *            blocks (+0.406 / +0.071 / +0.509), worst drawdown 7.439R;
 *            coin flip 0/1000, sensitivity 100/100 above gate, 2010-2014
 *            +1.133R on 17 trades. Replaced the 250-day rule (+0.284R,
 *            t 2.95, drawdown 10.703R).
 *
 * These values are the single source of truth for the watcher and the executor.
 * Keep them equal to the tested variants.
 */
const LIVE_RULE = {
  id: "zone-limit-edge-wide-1r-7d",
  limitEntry: true,
  limitDepth: 0,
  wideStopAtr: 1.5,
  targetR: 1,
  holdHours: 168,
};

/** Owner-approved fixed order size per market, in lots. */
const APPROVED_LOTS = Object.freeze({ NASDAQ: 0.05 });

/** Daily rules that passed the research gate and are live now. */
const DAILY_RULES = {
  XAUUSD: {
    id: "daily-ma-trend-v2",
    name: "Daily SMA(200) trend v2",
    timeframe: "1d",
    maPeriod: 200,
    slopeLookback: 20,
    atrPeriod: 14,
    stopAtr: 2.0,
    minStopSpreads: 4,
    targetR: 2,
    maxHoldBars: 20,
    breakEvenAtR: 1,
    breakEvenSpread: 0.22,
    breakEvenSlippage: 0.055,
    entry: "next daily open",
    exit: "stop 2.0x ATR(14); move stop to break-even after a daily close at +1R (entry + 0.22 spread + 2 x 0.055 slippage for BUY, mirror for SELL); target 2R; close at the close of the 20th daily bar",
    test: { trades: 482, netR: 0.226, tStat: 3.57, blocks: "3/3", round: 31, winRate: 41.9, movedToBreakEven: 215 },
  },
  BTCUSD: {
    id: "daily-breakout-trail-v1",
    name: "Daily 20-day closing breakout with 2.0x ATR trailing exit v1",
    timeframe: "1d",
    lookback: 20,
    maPeriod: 200,
    atrPeriod: 14,
    stopAtr: 2.0,
    trailAtr: 2.0,
    minStopSpreads: 4,
    targetR: null,
    maxHoldBars: 100,
    entry: "next daily open",
    exit: "stop 2.0x ATR(14); trail 2.0x ATR behind the best close; no fixed target; safety time exit at the close of the 100th daily bar",
    test: { trades: 143, netR: 0.474, tStat: 3.5, blocks: "3/3", round: 30 },
  },
  NASDAQ: {
    id: "nasdaq-daily-momentum-300-v1",
    name: "Daily 300-day time-series momentum long only v1",
    timeframe: "1d",
    lookback: 300,
    atrPeriod: 14,
    stopAtr: 2.5,
    trailAtr: 3.6,
    trailMinSpreads: 4,
    minStopSpreads: 4,
    targetR: null,
    maxHoldBars: 0,
    longOnly: true,
    lots: APPROVED_LOTS.NASDAQ,
    minLots: APPROVED_LOTS.NASDAQ,
    entry: "next daily open",
    exit: "initial stop 2.5x ATR(14); trail 3.6x ATR(14) behind the best close with a 4x spread floor; close at the daily close when momentum flips (close no longer above the close 300 days before); no fixed target and no time exit",
    test: { trades: 255, netR: 0.345, tStat: 3.19, blocks: "3/3", round: 36, worstDrawdownR: 7.439 },
  },
};

/** Fallback only: the old 15m zone rule, kept ready to switch back. */
const BASE_MARKET_RULE = {
  id: LIVE_RULE.id,
  name: "Base zone rule",
  timeframe: "15m",
  limitEntry: LIVE_RULE.limitEntry,
  wideStopAtr: LIVE_RULE.wideStopAtr,
  targetR: LIVE_RULE.targetR,
  holdHours: LIVE_RULE.holdHours,
  minStopSpreads: 4,
};

/**
 * Per-market live-rule changes. A market with a daily rule trades that daily
 * rule only; its old 15m zone signals are not used.
 */
const MARKET_RULES = {
  XAUUSD: { daily: DAILY_RULES.XAUUSD },
  BTCUSD: { daily: DAILY_RULES.BTCUSD },
  NASDAQ: { daily: DAILY_RULES.NASDAQ },
};

function liveRuleFor(symbol) {
  const key = String(symbol || "").toUpperCase();
  const extra = MARKET_RULES[key] || null;
  const rule = extra ? { ...LIVE_RULE, ...extra } : { ...LIVE_RULE };
  // Expose the daily rule's spread floor at the top level too, so cost checks
  // read the floor that is actually live.
  if (rule.daily) {
    rule.minStopSpreads = rule.daily.minStopSpreads;
    rule.targetR = rule.daily.targetR == null ? rule.targetR : rule.daily.targetR;
  }
  // Any market without a daily rule keeps the base rule.
  return rule;
}

/** Plain view of the live rules for the watcher and the money strip. */
function liveRulesSummary() {
  const daily = {};
  for (const [symbol, rule] of Object.entries(DAILY_RULES)) daily[symbol] = { ...rule };
  return {
    riskPct: 0.5,
    demoOnly: true,
    approvedLots: { ...APPROVED_LOTS },
    sizing: { NASDAQ: { lots: APPROVED_LOTS.NASDAQ, minLots: APPROVED_LOTS.NASDAQ } },
    markets: {
      XAUUSD: { ...daily.XAUUSD },
      BTCUSD: { ...daily.BTCUSD },
      NASDAQ: { ...daily.NASDAQ, lots: APPROVED_LOTS.NASDAQ, minLots: APPROVED_LOTS.NASDAQ },
    },
    daily,
  };
}

/**
 * Temporary demo-trading window approved by Youssef on 23 December 2026 and
 * re-approved on 25 December 2026 to run the passing daily rules now.
 * NASDAQ moved to its daily momentum rule on 26 December 2026. Demo
 * auto-trading runs the live rule for the three app
 * markets: XAUUSD daily SMA(200) trend v2, BTCUSD daily 20-day breakout with
 * 2.0×ATR trailing exit, and NASDAQ daily 300-day momentum long only v1.
 * Orders go to the Exness MT5 demo account through TickerAll (direct mode,
 * demo only). Live risk stays 0.5% per trade. Daily limits are not changed.
 */
const DEMO_WINDOW = {
  id: "demo-live-rules-2026-12-25",
  from: "2026-12-23T00:00:00.000Z",
  until: null,
  label: "Demo trading on the live rules (gold SMA200 v2, Bitcoin breakout, Nasdaq 300-day momentum)",
  markets: ["XAUUSD", "NASDAQ", "BTCUSD"],
  riskPct: 0.5,
  minStopSpreads: 4,
  targetR: 1,
  marketRules: {
    XAUUSD: { ...DAILY_RULES.XAUUSD },
    BTCUSD: { ...DAILY_RULES.BTCUSD },
    NASDAQ: { ...DAILY_RULES.NASDAQ },
  },
  mode: "direct",
  broker: "tickerall",
};

function demoWindow(now = Date.now()) {
  const at = Number(now);
  const fromMs = Date.parse(DEMO_WINDOW.from);
  const untilMs = DEMO_WINDOW.until ? Date.parse(DEMO_WINDOW.until) : null;
  const active =
    Number.isFinite(at) && at >= fromMs && (untilMs == null || at < untilMs);
  return {
    ...DEMO_WINDOW,
    active,
    minutesLeft: active && untilMs != null ? Math.ceil((untilMs - at) / 60000) : null,
  };
}

module.exports = {
  LIVE_RULE,
  BASE_MARKET_RULE,
  APPROVED_LOTS,
  DAILY_RULES,
  MARKET_RULES,
  liveRuleFor,
  liveRulesSummary,
  DEMO_WINDOW,
  demoWindow,
};
