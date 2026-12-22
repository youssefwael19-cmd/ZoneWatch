#!/usr/bin/env node
/**
 * Edge lab: test a few declared rule changes with the app's own walk and the
 * unchanged gate. Nothing is written to lab.json and no setting moves.
 *
 *   node scripts/edge-lab.js --symbols XAUUSD,EURUSD --out /tmp/edge-lab.json
 *
 * Each cell is judged by the same gate as the live verdict: 100 or more trades,
 * more than 0.08R net per trade, t-stat 2 or more, and at least 2 of 3 blocks
 * positive. A variant that clears it is still research until it is promoted on
 * purpose; the stored live verdict always describes the live rule.
 *
 * Tests (one change each, against the live rule):
 *   baseline       live rule as the lab measures it (break-even at +1R, trail
 *                  above 1.5R, 1h trend must not point against, 2R target)
 *   a1-1h-agree    1h EMA 20/50 trend must point the same way as the signal
 *   a2-4h-agree    4h EMA 20/50 trend must point the same way as the signal
 *   b1-breakeven   stop moves to break-even at +1R (already in the live ladder;
 *                  this row is the baseline reading, kept for the record)
 *   b2-no-breakeven counterfactual: same ladder with the break-even step off
 *   b3-partial-1r  bank half at +1R, run the rest to target with the ladder
 *   c-session      entries only while London or New York is open
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zw-edge-lab-"));
process.env.STATE_DIR = dir;
// Auto matches the live lab: 15m FX/gold moves to Deriv for deep history,
// while NASDAQ/BTCUSD keep Yahoo's 60-day 15m series. The sealed hold-out is
// cut at the candle layer before any bar reaches a test.
process.env.CANDLE_PROVIDER = process.env.CANDLE_PROVIDER || "auto";
process.env.CANDLE_HOLDOUT_CUT = process.env.CANDLE_HOLDOUT_CUT || "2026-12-10T00:00:00Z";
process.env.CANDLE_DISK_CACHE = "1";
process.env.CANDLE_CACHE_DIR = process.env.CANDLE_CACHE_DIR || path.join(__dirname, "..", ".candle-cache");
require("../server/stateDir").prepare({ dir, root: dir });

const lab = require("../server/lab");
const market = require("../server/market");
const candles = require("../server/candles");
const timeframes = require("../server/timeframes");

const TESTS = [
  { id: "baseline", label: "Live rule (baseline)", opts: {} },
  { id: "a1-1h-agree", label: "a1: 1h trend must agree", opts: { requireTrend: "1h" } },
  { id: "a2-4h-agree", label: "a2: 4h trend must agree", opts: { requireTrend: "4h" } },
  { id: "b1-breakeven", label: "b1: break-even at +1R (live ladder)", opts: {} },
  { id: "b2-no-breakeven", label: "b2: counterfactual, no break-even step", opts: { breakeven: false } },
  { id: "b3-partial-1r", label: "b3: bank half at +1R", opts: { partialAtR: 1 } },
  { id: "c-session", label: "c: London and New York only", opts: { session: "london-ny" } },
  { id: "e1-sweep-1bar", label: "e1: sweep and close back, 1 bar", opts: { sweepBars: 1 } },
  { id: "e2-sweep-2bar", label: "e2: sweep and close back, 2 bars", opts: { sweepBars: 2 } },
  { id: "e3-4h-entry", label: "e3: 4h entry timeframe", opts: {}, timeframe: "4h" },
  { id: "e4-15m-in-4h-zone", label: "e4: 15m entry inside a 4h zone", opts: { require4hZone: true } },
  { id: "e5-limit-edge", label: "e5: limit at the zone edge", opts: { limitEntry: true } },
  { id: "f1-limit-25", label: "f1: limit 25% into the zone from the far edge", opts: { limitEntry: true, limitDepth: 0.25 } },
  { id: "f2-limit-mid", label: "f2: limit at the zone midpoint", opts: { limitEntry: true, limitDepth: 0.5 } },
  { id: "f5-limit-edge-wide", label: "f5: limit at zone edge + wide stop (1.5 ATR beyond far side)", opts: { limitEntry: true, wideStopAtr: 1.5 } },
  { id: "g1-exness-standard", label: "g1: f5 on Exness Standard", opts: { limitEntry: true, wideStopAtr: 1.5, cost: { broker: "exness-standard" } } },
  { id: "g2-justmarkets-standard", label: "g2: f5 on JustMarkets Standard", opts: { limitEntry: true, wideStopAtr: 1.5, cost: { broker: "justmarkets-standard" } } },
  { id: "g3-exness-raw", label: "g3: f5 on Exness Raw Spread", opts: { limitEntry: true, wideStopAtr: 1.5, cost: { broker: "exness-raw" } } },
  { id: "h1-hold7-exness-standard", label: "h1: f5, 7-day hold, Exness Standard", opts: { limitEntry: true, wideStopAtr: 1.5, maxHoldHours: 168, cost: { broker: "exness-standard" } } },
  { id: "h2-hold7-justmarkets", label: "h2: f5, 7-day hold, JustMarkets Standard", opts: { limitEntry: true, wideStopAtr: 1.5, maxHoldHours: 168, cost: { broker: "justmarkets-standard" } } },
  { id: "i1-target1r-hold7-exness-standard", label: "i1: f5, 1R target, 7-day hold, Exness Standard", opts: { limitEntry: true, wideStopAtr: 1.5, maxHoldHours: 168, targetR: 1, cost: { broker: "exness-standard" } } },
  { id: "i2-target1r-hold7-justmarkets", label: "i2: f5, 1R target, 7-day hold, JustMarkets Standard", opts: { limitEntry: true, wideStopAtr: 1.5, maxHoldHours: 168, targetR: 1, cost: { broker: "justmarkets-standard" } } },
];

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("--")) continue;
    const key = arg.slice(2);
    const value = argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[++i] : "true";
    out[key] = value;
  }
  return out;
}

function row(result, test) {
  const oos = result.oos || {};
  return {
    test: test.id,
    testLabel: test.label,
    symbol: result.symbol,
    timeframe: result.timeframe,
    n: oos.n,
    winrate: oos.winrate,
    expectancy: oos.expectancy,
    grossExpectancy: result.gross ? result.gross.expectancy : null,
    totalR: oos.totalR,
    tStat: result.tStat,
    positiveFolds: result.positiveFolds,
    folds: (result.blocks || []).map((b) => b.expectancy),
    tradable: result.tradable === true,
    pass: result.tradable === true,
    verdict: result.verdict,
    covered: result.covered || null,
    avgCostR: result.cost ? result.cost.avgSpreadCommissionR : null,
  };
}

function line(r) {
  const folds = (r.folds || []).map((f) => (f == null ? "n/a" : f.toFixed(2))).join("/");
  return (
    `${r.symbol.padEnd(8)} ${r.test.padEnd(18)} ` +
    `n=${String(r.n).padStart(3)} win=${r.winrate == null ? "n/a" : r.winrate.toFixed(1)}% ` +
    `net=${r.expectancy == null ? "n/a" : r.expectancy.toFixed(3)}R ` +
    `t=${r.tStat == null ? "n/a" : r.tStat} folds=${r.positiveFolds}/3 (${folds}) ` +
    (r.pass ? "PASS" : "fail")
  );
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const instruments = market.instrumentList();
  const wanted = String(args.symbols || "")
    .split(",")
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean);
  const symbols = wanted.length ? wanted : instruments.map((i) => i.symbol);
  const testIds = String(args.tests || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  let tests = testIds.length ? TESTS.filter((t) => testIds.includes(t.id)) : TESTS;
  if (args["variant-opts"]) {
    tests = [
      ...tests,
      {
        id: args["variant-id"] || "custom",
        label: args["variant-label"] || "custom variant",
        opts: JSON.parse(args["variant-opts"]),
        timeframe: args.timeframe || "15m",
      },
    ];
  }
  const rows = [];
  const out = args.out || path.join(os.tmpdir(), "edge-lab.json");
  const runStarted = Date.now();

  console.log(
    `Edge lab: ${symbols.length} markets × ${tests.length} tests. Gate: ${lab.MIN_TEST_TRADES} trades, ` +
      `>${lab.MIN_EXPECTANCY}R net, t>=${lab.MIN_TSTAT}, ${lab.MIN_POSITIVE_FOLDS}/3 blocks.`
  );

  for (const symbol of symbols) {
    const inst = instruments.find((item) => item.symbol === symbol);
    if (!inst) {
      console.log(`${symbol}: unknown symbol`);
      continue;
    }
    for (const test of tests) {
      const started = Date.now();
      try {
        const tf = test.timeframe || "15m";
        const plan = timeframes.plan(tf);
        // Reuse the shared persistent cache for deep broker series; the
        // evidence still records the same range the live lab asks for.
        const chosen = candles.sourceFor(inst.candleSymbol, tf);
        const opts = { ...test.opts };
        const entrySeries = await candles.getDeepSeries(inst.candleSymbol, tf, {
          range: chosen.source === "yahoo" ? plan.fallbackRange : plan.labRange,
          disk: true,
        });
        opts.entry = {
          bars: entrySeries.bars,
          range: entrySeries.range,
          info: entrySeries.info,
        };
        const dailySeries = await candles
          .getDeepSeries(inst.candleSymbol, "1d", { range: "10y", disk: true })
          .catch(() => null);
        if (dailySeries && dailySeries.bars) {
          opts.dailyBars = dailySeries.bars;
          opts.dailyInfo = dailySeries.info;
        }
        const result = await lab.evaluateMarket(symbol, inst.candleSymbol, tf, opts);
        const r = row(result, test);
        rows.push(r);
        console.log(`${line(r)}  [${Math.round((Date.now() - started) / 1000)}s]`);
      } catch (err) {
        console.log(`${symbol} ${test.id}: not measured — ${err.message} [${Math.round((Date.now() - started) / 1000)}s]`);
      }
      fs.writeFileSync(
        path.resolve(out),
        JSON.stringify({ at: new Date().toISOString(), gate: lab.gateBar(), rows }, null, 2)
      );
    }
  }

  const passing = rows.filter((r) => r.pass);
  const byTest = tests.map((t) => {
    const mine = rows.filter((r) => r.test === t.id);
    const total = mine.length;
    const wins = mine.filter((r) => r.pass).length;
    const avg = mine.length
      ? Number((mine.reduce((a, r) => a + (Number(r.expectancy) || 0), 0) / mine.length).toFixed(3))
      : null;
    return { test: t.id, label: t.label, measured: total, passed: wins, avgExpectancy: avg };
  });
  console.log(`\n${rows.length} cells measured, ${passing.length} passed the gate.`);
  for (const t of byTest) {
    console.log(`  ${t.test.padEnd(18)} measured ${t.measured}/${symbols.length}, passed ${t.passed}, mean net ${t.avgExpectancy}R`);
  }
  fs.writeFileSync(
    path.resolve(out),
    JSON.stringify({ at: new Date().toISOString(), gate: lab.gateBar(), rows, summary: byTest }, null, 2)
  );
  console.log(
    `${rows.length} cells in ${((Date.now() - runStarted) / 1000).toFixed(1)}s ` +
      `(${rows.length ? Math.round((Date.now() - runStarted) / rows.length) : 0} ms/cell average)`
  );
  console.log(`wrote ${path.resolve(out)}`);
}

main().catch((err) => {
  console.error(err.stack || err.message);
  process.exitCode = 1;
});
