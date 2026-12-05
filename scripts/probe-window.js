#!/usr/bin/env node
/**
 * Probe the brain's measurement window.
 *
 * Runs the real brain measurement, with the proof bar untouched, over a longer
 * range than the live app records, and prints the cells per market/condition so
 * a window change can be judged before it is adopted. It writes nothing: no
 * brain.json, no lab.json.
 *
 *   node scripts/probe-window.js XAUUSD USDJPY --range 2y
 */

const path = require("path");

process.chdir(path.join(__dirname, ".."));

const brain = require("../server/brain");

function parseArgs(argv) {
  const symbols = [];
  let range = "2y";
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--range") range = argv[++i];
    else if (arg.startsWith("--range=")) range = arg.slice(8);
    else symbols.push(arg);
  }
  return { symbols, range };
}

function fmt(value, digits = 3) {
  if (value == null || !Number.isFinite(Number(value))) return "—";
  return Number(value).toFixed(digits);
}

async function main() {
  const { symbols, range } = parseArgs(process.argv.slice(2));
  if (!symbols.length) {
    console.error("usage: node scripts/probe-window.js SYMBOL [SYMBOL...] [--range 2y]");
    process.exit(2);
  }

  for (const symbol of symbols) {
    const inst = require("../server/market")
      .instrumentList()
      .find((i) => i.symbol === symbol);
    if (!inst) {
      console.error(`${symbol}: unknown instrument`);
      continue;
    }
    console.log(`\n=== ${symbol} (${inst.candleSymbol}) @ 1h/${range} ===`);
    const started = Date.now();
    let result;
    try {
      result = await brain.evaluateMarket(symbol, inst.candleSymbol, { range });
    } catch (err) {
      console.error(`${symbol}: measurement failed: ${err.message}`);
      continue;
    }
    console.log(
      `bars ${result.bars}  covered ${result.covered && result.covered.from} → ${result.covered && result.covered.to}`
    );
    console.log(
      `provider ${result.series.provider || "?"} ${result.series.providerSymbol || ""}${
        result.series.fallback ? " (fallback)" : ""
      }  ${Math.round((Date.now() - started) / 1000)}s`
    );
    console.log(`current condition ${result.current && result.current.label}`);

    const cells = Object.values(result.cells).sort((a, b) => {
      if (b.n !== a.n) return b.n - a.n;
      return (b.expectancy || 0) - (a.expectancy || 0);
    });
    console.log("\n  condition            family      n    netR     t     folds  proven");
    for (const cell of cells) {
      console.log(
        `  ${cell.condition.padEnd(20)} ${cell.family.padEnd(10)} ${String(cell.n).padStart(4)}  ${fmt(
          cell.expectancy
        ).padStart(6)} ${fmt(cell.tStat, 2).padStart(6)}  ${`${cell.goodFolds}/${cell.foldTotals}`.padStart(
          5
        )}  ${cell.proven ? "YES" : ""}`
      );
    }
    console.log(`\n  ${cells.length} cells, ${cells.filter((c) => c.proven).length} proven`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
