#!/usr/bin/env node
/**
 * Would a fixed ATR stop beat the app's own stop placement?
 *
 *   node scripts/stop-geometry-study.js --symbols XAUUSD,NASDAQ
 *   node scripts/stop-geometry-study.js --symbols EURUSD --stops 1,1.5,2,2.5
 *   node scripts/stop-geometry-study.js --symbols XAUUSD --range 6m --out /tmp/geometry.json
 *
 * The app puts its stop below the zone and the sweep that made it, with a
 * 0.5-ATR buffer (signals.js). That is a story about structure, and it has
 * never been measured against the simplest possible alternative: a fixed
 * number of ATRs from the entry, with the same 2R target for every family.
 *
 * `strategies.runFamily` already takes `{ stopAtr }`, and brain's walk-forward
 * folds pass it straight through, so this script runs the identical folds,
 * costs and gate bar over both geometries. Nothing is written to lab.json or
 * the brain, no setting moves, and no result here changes what the live
 * watcher does: a variant that clears the bar is a hypothesis about a
 * different rule, not evidence for the running one.
 *
 * The gate is the brain's own: 30 trades / +0.10R net / t >= 2.5 / 3 of 3
 * folds positive (LAB_RULES_VERSION untouched).
 */

const os = require("os");
const path = require("path");
const fs = require("fs");

// Brain resolves its state files when it loads; point them at a scratch folder
// so a study can never touch the app's brain.json.
require("../server/stateDir").prepare({ dir: path.join(os.tmpdir(), "zw-stop-geometry") });

const brain = require("../server/brain");
const market = require("../server/market");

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

function fmt(n, digits = 3) {
  return n == null || !Number.isFinite(Number(n)) ? "n/a" : Number(n).toFixed(digits);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * One geometry's cells, flattened to a comparable list. A cell is a condition
 * and a family: the same key exists in every geometry because the family's
 * entries are unchanged and only the stop differs.
 */
function cellsOf(result) {
  return Object.values(result.cells || {}).map((c) => ({
    key: `${c.condition}|${c.family}`,
    condition: c.condition,
    family: c.family,
    n: c.n,
    expectancy: c.expectancy,
    gross: c.gross ? c.gross.expectancy : null,
    tStat: c.tStat,
    goodFolds: c.goodFolds,
    proven: c.proven === true,
    totalR: c.totalR,
  }));
}

function cellLine(label, c) {
  return (
    `  ${String(label).padEnd(14)} ${String(c.family || "").padEnd(18)} ` +
    `${String(c.n).padStart(4)} trades  ${fmt(c.expectancy)}R net  ` +
    `(gross ${fmt(c.gross)})  t=${fmt(c.tStat, 2)}  ${c.goodFolds || 0}/3 folds` +
    `${c.proven ? "  GATE PASSED" : ""}`
  );
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const symbols = list(args.symbols, ["XAUUSD", "NASDAQ", "EURUSD"]);
  const stops = list(args.stops, ["1", "1.5", "2", "2.5"])
    .map(Number)
    .filter((n) => Number.isFinite(n) && n > 0);
  if (!stops.length) throw new Error(`no usable --stops in ${args.stops}`);
  const range = args.range && args.range !== "true" ? args.range : "1y";

  const instruments = market.instrumentList();
  const rows = [];

  console.log(
    `Stop geometry: ${symbols.join(", ")} on ${range} hourly history.` +
      ` Baseline is the app's own zone/sweep stop; variants are fixed ATR stops` +
      ` (${stops.join(", ")} ATR) with every other rule, cost and fold unchanged.` +
      ` Gate: ${brain.MIN_TRADES} trades, +${brain.MIN_EXPECTANCY}R net,` +
      ` t>=${brain.MIN_TSTAT}, ${brain.MIN_GOOD_FOLDS}/3 folds. Nothing here is live.`
  );

  for (const symbol of symbols) {
    const inst = instruments.find((item) => item.symbol === symbol);
    if (!inst) {
      console.log(`${symbol}: unknown symbol`);
      continue;
    }
    let base;
    try {
      base = await brain.evaluateMarket(symbol, inst.candleSymbol, { range });
    } catch (err) {
      console.log(`${symbol}: not measured — ${err.message}`);
      continue;
    }
    if (base.covered) {
      console.log(`\n${symbol}: ${base.bars} bars, ${base.covered.from} .. ${base.covered.to}`);
    } else {
      console.log(`\n${symbol}: ${base.bars} bars`);
    }

    const baseCells = new Map(cellsOf(base).map((c) => [c.key, c]));
    const baselineRows = [...baseCells.values()].filter((c) => c.n >= 10);
    console.log(`  baseline (zone/sweep stop): ${baselineRows.length} cell(s) with n >= 10`);
    for (const c of baselineRows.sort((a, b) => b.n - a.n)) {
      console.log(cellLine(c.condition, c));
      rows.push({ symbol, geometry: "zone", stopAtr: null, ...c });
    }

    for (const stopAtr of stops) {
      let result;
      try {
        result = await brain.evaluateMarket(symbol, inst.candleSymbol, { range, stopAtr });
      } catch (err) {
        console.log(`  ${stopAtr} ATR: not measured — ${err.message}`);
        continue;
      }
      const cells = cellsOf(result);
      console.log(`  fixed ${stopAtr} ATR stop:`);
      for (const c of cells.sort((a, b) => b.n - a.n)) {
        const baseCell = baseCells.get(c.key);
        // Only compare cells the baseline actually measured: a geometry that
        // invents a trade the app would never have taken is not a variant of
        // the app, it is a different strategy.
        if (!baseCell || baseCell.n < 10 || c.n < 10) continue;
        const delta = Number((c.expectancy - baseCell.expectancy).toFixed(3));
        console.log(cellLine(c.condition, c) + `  vs baseline ${fmt(baseCell.expectancy)}R (Δ ${fmt(delta)})`);
        rows.push({
          symbol,
          geometry: "fixed-atr",
          stopAtr,
          ...c,
          baselineExpectancy: baseCell.expectancy,
          deltaVsBaseline: delta,
        });
      }
      await sleep(1500);
    }
  }

  const passing = rows.filter((r) => r.geometry !== "zone" && r.proven);
  console.log(
    `\n${rows.length} cells measured, ${passing.length} fixed-stop cell(s) cleared the gate` +
      (passing.length
        ? `: ${passing.map((r) => `${r.symbol} ${r.condition} ${r.family} ${r.stopAtr} ATR`).join(", ")}`
        : "")
  );
  if (passing.length) {
    console.log(
      "  Clearing the bar is a hypothesis about a different rule, not a reason to" +
        " change the live one: the watcher's stop is part of LAB_RULES_VERSION."
    );
  }

  if (args.out) {
    fs.writeFileSync(
      path.resolve(args.out),
      JSON.stringify(
        {
          at: new Date().toISOString(),
          range,
          gate: {
            minTrades: brain.MIN_TRADES,
            minExpectancy: brain.MIN_EXPECTANCY,
            minTStat: brain.MIN_TSTAT,
            folds: brain.MIN_GOOD_FOLDS,
          },
          rows,
        },
        null,
        2
      )
    );
    console.log(`\nwrote ${rows.length} rows to ${path.resolve(args.out)}`);
  }
}

main().catch((err) => {
  console.error(err.stack || err.message);
  process.exitCode = 1;
});
