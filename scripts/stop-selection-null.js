#!/usr/bin/env node
/**
 * Is the 10-spread stop floor's saving a cost effect, or just what happens when
 * you keep a smaller random handful of the same trades?
 *
 * The floor refuses setups; it never moves a stop or a target. So the trades it
 * keeps are (mostly) trades the live 4-spread walk also took, minus the ones
 * whose stop sat closer than the floor. If that removal is random with respect
 * to outcome, the floor's net expectancy should look like the net expectancy of
 * a random subset of the live trades of the same size. If the floor is doing
 * something — picking the trades with stops far from the spread, which also pay
 * a smaller spread in R terms — it should beat most random subsets.
 *
 *   node scripts/stop-selection-null.js --cuts 2026-04-02,2026-06-02,2026-08-02 \
 *     --symbols EURUSD,GBPUSD,USDCAD --floor 10 --draws 20000 --out /tmp/null.json
 *
 * Each cell is a second-half walk of the live 4-spread rule against the same
 * bars with the floor raised. The null draws same-size subsets of the live
 * trades without replacement, and the number that matters is how often a
 * random drop matches or beats the floor's net expectancy.
 *
 * It changes nothing: no setting moves, nothing is written to `results`, and the
 * gate is the live one, unchanged. Research only, like every variant script.
 */

const os = require("os");
const path = require("path");
const fs = require("fs");

// Same scratch state as the study script: a null test must never touch the
// app's ledger.
require("../server/stateDir").prepare({ dir: path.join(os.tmpdir(), "zw-tf-study") });

const lab = require("../server/lab");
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
  return raw.split(",").map((s) => s.trim()).filter(Boolean);
}

/** Seeded PRNG, so a reported draw count can be reproduced exactly. */
function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function mean(xs) {
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
}

function quantile(sorted, p) {
  if (!sorted.length) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.round((sorted.length - 1) * p)));
  return sorted[idx];
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function walk(symbol, candleSymbol, from, opts) {
  return lab.evaluateMarket(symbol, candleSymbol, "15m", {
    maxHoldHours: 24,
    targetR: 2,
    ...(from ? { from } : {}),
    includeTrades: true,
    ...opts,
  });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const symbols = list(args.symbols, ["EURUSD", "GBPUSD", "USDCAD"]);
  const cuts = list(args.cuts, ["2026-04-02", "2026-06-02", "2026-08-02"]);
  const floor = Number(args.floor) || 10;
  const draws = Math.max(200, Math.min(200000, Number(args.draws) || 20000));
  const seed = Number(args.seed) || 20261202;
  const instruments = market.instrumentList();
  const rows = [];

  console.log(
    `Null test: the ${floor}-spread floor against ${draws} random same-size subsets of the live\n` +
      `4-spread trades, second halves of ${cuts.join(", ")}. Seed ${seed}. Gate unchanged.\n`
  );

  for (const cut of cuts) {
    for (const symbol of symbols) {
      const inst = instruments.find((i) => i.symbol === symbol);
      if (!inst) {
        console.log(`${symbol}: unknown symbol`);
        continue;
      }
      let live;
      let floored;
      try {
        live = await walk(symbol, inst.candleSymbol, cut, { minStopSpreads: 4 });
        await sleep(1200);
        floored = await walk(symbol, inst.candleSymbol, cut, { minStopSpreads: floor });
      } catch (err) {
        console.log(`${symbol} ${cut}: not measured — ${err.message}`);
        await sleep(1200);
        continue;
      }
      await sleep(1200);

      const liveR = live.trades.map((t) => t.r);
      const floorR = floored.trades.map((t) => t.r);
      const k = floorR.length;
      const n = liveR.length;
      if (!k || !n) {
        console.log(`${symbol} ${cut}: no trades`);
        continue;
      }

      const liveMean = mean(liveR);
      const floorMean = mean(floorR);
      const saving = floorMean - liveMean;

      // Are the floor's trades actually a subset of the live walk's? A refusal
      // frees the slot, so a walk with a higher floor can enter a bar the live
      // walk skipped while it was in a trade. Report it rather than assume it.
      const liveEntries = new Set(live.trades.map((t) => t.entryIndex));
      const shared = floored.trades.filter((t) => liveEntries.has(t.entryIndex)).length;

      const rng = mulberry32(seed + k * 7919 + Math.round(cut.replace(/-/g, "") / 100));
      const idx = Array.from({ length: n }, (_, i) => i);
      const means = new Array(draws);
      const sample = new Array(k);
      for (let d = 0; d < draws; d++) {
        // Partial Fisher-Yates: k distinct indices, uniform without replacement.
        for (let j = 0; j < k; j++) {
          const pick = j + Math.floor(rng() * (n - j));
          const tmp = idx[j];
          idx[j] = idx[pick];
          idx[pick] = tmp;
          sample[j] = liveR[idx[j]];
        }
        means[d] = mean(sample);
        // Restore the permutation for the next draw by resetting cheaply: the
        // array stays a permutation either way, so no reset is needed.
      }
      means.sort((a, b) => a - b);
      const beat = means.filter((m) => m >= floorMean).length;

      const row = {
        cut,
        symbol,
        liveTrades: n,
        floorTrades: k,
        keptPct: Number(((k / n) * 100).toFixed(0)),
        liveMean: Number(liveMean.toFixed(4)),
        floorMean: Number(floorMean.toFixed(4)),
        saving: Number(saving.toFixed(4)),
        randomMean: Number(mean(means).toFixed(4)),
        p05: Number(quantile(means, 0.05).toFixed(4)),
        p50: Number(quantile(means, 0.5).toFixed(4)),
        p95: Number(quantile(means, 0.95).toFixed(4)),
        max: Number(quantile(means, 1).toFixed(4)),
        beatPct: Number(((beat / draws) * 100).toFixed(1)),
        percentile: Number(((100 * (draws - beat)) / draws).toFixed(1)),
        sharedEntries: shared,
        // What each walk paid per trade, and the series it was served: a null
        // test is only quotable with the window it actually covered.
        liveCostR: live.cost.avgSpreadCommissionR,
        floorCostR: floored.cost.avgSpreadCommissionR,
        coveredFrom: floored.covered.from,
        coveredTo: floored.covered.to,
      };
      rows.push(row);
      console.log(
        `${cut} ${symbol.padEnd(7)} ${String(k).padStart(2)}/${String(n).padStart(3)} trades kept, ` +
          `live ${liveMean.toFixed(3)}R → floor ${floorMean.toFixed(3)}R (saving ${saving >= 0 ? "+" : ""}${saving.toFixed(3)}R)\n` +
          `   random subsets of size ${k}: mean ${row.randomMean.toFixed(3)}R, 5–95% ${row.p05.toFixed(3)}..${row.p95.toFixed(3)}R, ` +
          `best ${row.max.toFixed(3)}R\n` +
          `   cost ${row.liveCostR.toFixed(3)}R → ${row.floorCostR.toFixed(3)}R per trade · ` +
          `random matched or beat the floor in ${row.beatPct}% of ${draws} draws (floor at the ${row.percentile}th percentile) · ` +
          `${shared}/${k} of its entries are trades the live walk also took`
      );
    }
  }

  if (!rows.length) {
    console.log("\nnothing measured");
    return;
  }

  const beatAll = rows.reduce((a, r) => a + r.beatPct, 0) / rows.length;
  const matched = rows.filter((r) => r.beatPct >= 50).length;
  console.log(
    `\n${rows.length} cells: a random same-size drop beat the floor in ${matched} of them. ` +
      `Mean beat rate ${beatAll.toFixed(1)}%.`
  );

  if (args.out) {
    fs.writeFileSync(
      path.resolve(args.out),
      JSON.stringify({ at: new Date().toISOString(), floor, draws, seed, gate: lab.gateBar(), rows }, null, 2)
    );
    console.log(`wrote ${rows.length} rows to ${path.resolve(args.out)}`);
  }
}

main().catch((err) => {
  console.error(err.stack || err.message);
  process.exitCode = 1;
});
