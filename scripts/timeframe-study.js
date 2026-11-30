#!/usr/bin/env node
/**
 * Which entry timeframe, and how long a trade may stay open, would clear the
 * gate the live rule has to clear?
 *
 * The lab proves one rule: a zone entry with a higher-timeframe trend filter, a
 * 2R target, the live stop ladder, a 30-minute cooldown and a 24-hour expiry.
 * This script runs that same rule over other entry timeframes and, for the
 * slower ones, over longer hold clocks, and prints what each cell measured.
 *
 * It changes nothing. No setting moves, no verdict is written to lab.json: the
 * watcher expires its trades on the 24-hour clock and trades one timeframe, so
 * a variant result here is a hypothesis about a different rule, not evidence
 * for the live one. A cell only counts if it clears the same bar anyway — 100
 * trades, +0.08R net expectancy, t >= 2 and two of three folds positive — so a
 * wide sweep cannot make something look proven by being tried enough times.
 *
 * usage:
 *   node scripts/timeframe-study.js --symbols XAUUSD,EURUSD,USDJPY \
 *     --timeframes 15m,1h,4h --holds 24,120
 *
 * `--out file.json` also writes the rows, for a record of what was tested.
 */

const os = require("os");
const path = require("path");
const fs = require("fs");

// The lab resolves its state file when it loads, so point that at a scratch
// folder before requiring anything that reads state. A study must never touch
// the app's ledger.
require("../server/stateDir").prepare({ dir: path.join(os.tmpdir(), "zw-tf-study") });

const lab = require("../server/lab");
const market = require("../server/market");
const timeframes = require("../server/timeframes");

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

function list(value, fallback) {
  const raw = String(value || "").trim();
  if (!raw) return fallback;
  return raw
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function row(result) {
  const oos = result.oos || {};
  const gross = result.gross || {};
  return {
    symbol: result.symbol,
    timeframe: result.timeframe,
    holdHours: result.holdHours,
    trades: oos.n,
    winrate: oos.winrate,
    expectancy: oos.expectancy,
    grossExpectancy: gross.expectancy,
    tStat: result.tStat,
    positiveFolds: result.positiveFolds,
    folds: (result.blocks || []).map((b) => b.expectancy),
    avgCostR: result.cost ? result.cost.avgSpreadCommissionR : null,
    from: result.covered ? result.covered.from : null,
    to: result.covered ? result.covered.to : null,
    tradable: result.tradable,
    verdict: result.verdict,
  };
}

function line(r) {
  const folds = r.folds.map((f) => (f == null ? "n/a" : f.toFixed(3))).join("/");
  return [
    `${r.symbol.padEnd(8)} ${r.timeframe.padEnd(4)} hold ${String(r.holdHours).padStart(3)}h:`,
    `${String(r.trades).padStart(4)} trades,`,
    `${r.winrate == null ? "n/a" : r.winrate.toFixed(1)}% win,`,
    `${r.expectancy == null ? "n/a" : r.expectancy.toFixed(3)}R net`,
    `(gross ${r.grossExpectancy == null ? "n/a" : r.grossExpectancy.toFixed(3)}R,`,
    `cost ${r.avgCostR == null ? "n/a" : r.avgCostR.toFixed(3)}R),`,
    `t=${r.tStat == null ? "n/a" : r.tStat},`,
    `${r.positiveFolds}/3 folds (${folds})`,
    r.tradable ? "GATE PASSED" : "",
  ]
    .join(" ")
    .replace(/\s+/g, " ");
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const symbols = list(args.symbols, ["XAUUSD", "EURUSD", "USDJPY"]);
  const wanted = list(args.timeframes, ["15m", "1h", "4h"]);
  const tfs = wanted.map((tf) => timeframes.normalize(tf)).filter(Boolean);
  if (!tfs.length) throw new Error(`no usable timeframe in ${args.timeframes}`);
  const holds = list(args.holds, ["24"]).map(Number).filter((h) => h > 0);
  if (!holds.length) throw new Error(`no usable hold in ${args.holds}`);

  const instruments = market.instrumentList();
  const rows = [];

  console.log(
    `Studying ${symbols.join(", ")} on ${tfs.join(", ")} at ${holds.join(", ")}h holds.` +
      ` Gate: ${lab.MIN_TEST_TRADES} trades, +${lab.MIN_EXPECTANCY}R, t>=${lab.MIN_TSTAT},` +
      ` ${lab.MIN_POSITIVE_FOLDS}/3 folds.`
  );

  for (const tf of tfs) {
    for (const hold of holds) {
      for (const symbol of symbols) {
        const inst = instruments.find((item) => item.symbol === symbol);
        if (!inst) {
          console.log(`${symbol} ${tf} ${hold}h: unknown symbol`);
          continue;
        }
        const started = Date.now();
        try {
          const result = await lab.evaluateMarket(symbol, inst.candleSymbol, tf, {
            maxHoldHours: hold,
          });
          const r = row(result);
          rows.push(r);
          console.log(`${line(r)}  [${Math.round((Date.now() - started) / 1000)}s]`);
        } catch (err) {
          console.log(`${symbol} ${tf} ${hold}h: not measured — ${err.message}`);
        }
        // Long history pulls are throttled when they run back to back.
        await sleep(1500);
      }
    }
  }

  if (args.out) {
    fs.writeFileSync(
      path.resolve(args.out),
      JSON.stringify({ at: new Date().toISOString(), gate: lab.gateBar(), rows }, null, 2)
    );
    console.log(`\nwrote ${rows.length} rows to ${path.resolve(args.out)}`);
  }

  const passing = rows.filter((r) => r.tradable);
  console.log(
    `\n${rows.length} cells measured, ${passing.length} cleared the gate` +
      (passing.length ? `: ${passing.map((r) => `${r.symbol} ${r.timeframe} ${r.holdHours}h`).join(", ")}` : "")
  );
}

main().catch((err) => {
  console.error(err.stack || err.message);
  process.exitCode = 1;
});
