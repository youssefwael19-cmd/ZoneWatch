#!/usr/bin/env node
/**
 * Which entry timeframe, and how long a trade may stay open, would clear the
 * gate the live rule has to clear?
 *
 *   node scripts/timeframe-study.js --symbols XAUUSD,EURUSD,USDJPY \
 *     --timeframes 15m,1h,4h --holds 24,120
 *
 *   node scripts/timeframe-study.js --symbols XAUUSD --timeframes 15m \
 *     --targets 1,1.5,2,3 --confluence live,2,3
 *
 *   node scripts/timeframe-study.js --symbols XAUUSD,EURUSD,USDJPY --hourly \
 *     --out /tmp/tf-hours.json
 *
 *   node scripts/timeframe-study.js --symbols XAUUSD --skip-hours 0,1,2,21,22,23
 *
 *   node scripts/timeframe-study.js --symbols XAUUSD,EURUSD,USDJPY --hourly \
 *     --from 2025-11-30 --to 2026-05-31 --out /tmp/first-half.json
 *
 *   node scripts/timeframe-study.js --symbols XAUUSD,EURUSD \
 *     --cost-models live,tight,raw --out /tmp/cost.json
 *
 *   node scripts/timeframe-study.js --symbols XAUUSD,EURUSD \
 *     --min-stop-spreads 4,6,8,10 --out /tmp/stops.json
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

/**
 * The broker models a cell can be walked against. `live` is exactly what the
 * app's verdict pays now; the others are research hypotheses about a cheaper
 * account, pre-declared here rather than tuned per market.
 *
 *   tight — a cheap standard account: half the table's spread, no commission.
 *   raw   — a raw-spread/ECN account: ~40% of the spread plus a 7 USD
 *           round-turn commission per lot. Both numbers are assumptions about
 *           a broker, not quotes, and the result is labelled as such.
 */
const COST_MODELS = {
  live: { label: "live model", cost: {} },
  tight: { label: "half spread", cost: { spreadMultiple: 0.5 } },
  raw: {
    label: "40% spread + 7/lot comm",
    cost: { spreadMultiple: 0.4, commissionPerLot: 7 },
  },
};

function row(result, model = "live") {
  const minStopSpreads = result.minStopSpreads;
  const oos = result.oos || {};
  const gross = result.gross || {};
  return {
    symbol: result.symbol,
    timeframe: result.timeframe,
    holdHours: result.holdHours,
    targetR: result.targetR,
    minConfluence: result.minConfluence,
    hours: result.hours || null,
    window: result.window || null,
    hourly: result.hourly || [],
    trades: oos.n,
    winrate: oos.winrate,
    expectancy: oos.expectancy,
    grossExpectancy: gross.expectancy,
    tStat: result.tStat,
    positiveFolds: result.positiveFolds,
    folds: (result.blocks || []).map((b) => b.expectancy),
    avgCostR: result.cost ? result.cost.avgSpreadCommissionR : null,
    costModel: model,
    minStopSpreads,
    spreadMultiple: result.cost ? result.cost.spreadMultiple : null,
    commissionPerLot: result.cost ? result.cost.commissionPerLot : null,
    from: result.covered ? result.covered.from : null,
    to: result.covered ? result.covered.to : null,
    tradable: result.tradable,
    verdict: result.verdict,
  };
}

function hourlyLines(r) {
  return (r.hourly || []).map(
    (h) =>
      `    ${String(h.hour).padStart(2, "0")}:00 UTC ${String(h.n).padStart(4)} trades,` +
      ` ${h.winrate == null ? "n/a" : h.winrate.toFixed(1)}% win,` +
      ` ${h.expectancy == null ? "n/a" : h.expectancy.toFixed(3)}R net` +
      ` (gross ${h.gross && h.gross.expectancy != null ? h.gross.expectancy.toFixed(3) : "n/a"}R,` +
      ` cost ${h.avgCostR == null ? "n/a" : h.avgCostR.toFixed(3)}R)`
  );
}

function line(r) {
  const folds = r.folds.map((f) => (f == null ? "n/a" : f.toFixed(3))).join("/");
  return [
    `${r.symbol.padEnd(8)} ${r.timeframe.padEnd(4)} hold ${String(r.holdHours).padStart(3)}h` +
      ` t${String(r.targetR)}R conf${String(r.minConfluence)}` +
      `${r.hours ? ` hours ${r.hours.join(",")}` : ""}` +
      `${r.window ? ` win ${(r.window.from || "start").slice(0, 10)}..${(r.window.to || "end").slice(0, 10)}` : ""}` +
      `${r.costModel && r.costModel !== "live" ? ` cost ${r.costModel}` : ""}` +
      `${r.minStopSpreads && r.minStopSpreads !== 4 ? ` min stop ${r.minStopSpreads} spreads` : ""}:`,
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
  const targets = list(args.targets, ["2"]).map(Number).filter((t) => t > 0);
  if (!targets.length) throw new Error(`no usable target multiple in ${args.targets}`);
  // "live" keeps whatever confluence setting the app runs; a number overrides
  // it for this cell only.
  const confs = list(args.confluence, ["live"])
    .map((v) => (v === "live" ? null : Number(v)))
    .filter((v) => v === null || (Number.isFinite(v) && v >= 0 && v <= 5));
  if (!confs.length) throw new Error(`no usable confluence in ${args.confluence}`);
  // Entry-hour variants: `--hours 8,9,10` keeps only those UTC hours, while
  // `--skip-hours 0,1,2` drops those. Both are research only — the live watcher
  // enters whenever the setup fires.
  const hours = list(args.hours, []).map(Number).filter((h) => Number.isInteger(h) && h >= 0 && h <= 23);
  const skipHours = list(args["skip-hours"], [])
    .map(Number)
    .filter((h) => Number.isInteger(h) && h >= 0 && h <= 23);
  const hourOpts = hours.length
    ? { hours }
    : skipHours.length
      ? { skipHours }
      : {};
  const hourly = args.hourly === "true" || args.hourly === "1";
  // Broker models: each cell is walked once per model, against the same bars,
  // so the only thing that changes is what the trade pays.
  const models = list(args["cost-models"], ["live"]).map((m) => m.toLowerCase());
  // Minimum stop distance in spreads: 4 is what the live watcher already
  // refuses below, so 4 is the baseline and anything larger is a research
  // filter that removes trades rather than moving stops.
  const stopSpreads = list(args["min-stop-spreads"], ["4"])
    .map(Number)
    .filter((n) => Number.isFinite(n) && n > 0);
  if (!stopSpreads.length) throw new Error(`no usable --min-stop-spreads in ${args["min-stop-spreads"]}`);
  const unknownModel = models.find((m) => !COST_MODELS[m]);
  if (unknownModel) {
    throw new Error(
      `unknown cost model ${unknownModel}; available: ${Object.keys(COST_MODELS).join(", ")}`
    );
  }
  // Research-only entry window, in dates: a split-half study runs the first half
  // to choose the hours and the second half to test them, so the second half is
  // a walk of its own rather than a filter over the whole history.
  const windowOpts = {};
  if (args.from && args.from !== "true") windowOpts.from = args.from;
  if (args.to && args.to !== "true") windowOpts.to = args.to;
  // Refuse a typo now rather than measuring the whole history by accident.
  lab.entryWindow(windowOpts.from, windowOpts.to);

  const instruments = market.instrumentList();
  const rows = [];

  console.log(
    `Studying ${symbols.join(", ")} on ${tfs.join(", ")} at ${holds.join(", ")}h holds,` +
      ` ${targets.join("/")}R targets, confluence ${confs.map((c) => (c === null ? "live" : c)).join("/")}.` +
      (windowOpts.from || windowOpts.to
        ? ` Entries ${windowOpts.from || "start"} to ${windowOpts.to || "now"}.`
        : "") +
      (hours.length
        ? ` Entry hours kept: ${hours.join(",")} UTC.`
        : skipHours.length
          ? ` Entry hours skipped: ${skipHours.join(",")} UTC.`
          : "") +
      ` Cost models: ${models.map((m) => `${m} (${COST_MODELS[m].label})`).join(", ")}.` +
      ` Minimum stop: ${stopSpreads.map((n) => `${n} spreads`).join("/")}.` +
      ` Gate: ${lab.MIN_TEST_TRADES} trades, +${lab.MIN_EXPECTANCY}R, t>=${lab.MIN_TSTAT},` +
      ` ${lab.MIN_POSITIVE_FOLDS}/3 folds.`
  );

  for (const tf of tfs) {
    for (const hold of holds) {
      for (const target of targets) {
        for (const conf of confs) {
          for (const symbol of symbols) {
            const inst = instruments.find((item) => item.symbol === symbol);
            if (!inst) {
              console.log(`${symbol} ${tf} ${hold}h: unknown symbol`);
              continue;
            }
            for (const model of models) {
              for (const minStop of stopSpreads) {
                const started = Date.now();
                try {
                  const result = await lab.evaluateMarket(symbol, inst.candleSymbol, tf, {
                    maxHoldHours: hold,
                    targetR: target,
                    ...(conf === null ? {} : { minConfluence: conf }),
                    ...hourOpts,
                    ...windowOpts,
                    cost: COST_MODELS[model].cost,
                    minStopSpreads: minStop,
                  });
                  const r = row(result, model);
                  rows.push(r);
                  console.log(`${line(r)}  [${Math.round((Date.now() - started) / 1000)}s]`);
                  if (hourly) for (const l of hourlyLines(r)) console.log(l);
                } catch (err) {
                  console.log(
                    `${symbol} ${tf} ${hold}h t${target}R conf${conf} ${model} stop${minStop}: not measured — ${err.message}`
                  );
                }
                // Long history pulls are throttled when they run back to back.
                await sleep(1500);
              }
            }
          }
        }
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
      (passing.length
        ? `: ${passing
            .map(
              (r) =>
                `${r.symbol} ${r.timeframe} ${r.holdHours}h ${r.targetR}R conf${r.minConfluence}` +
                `${r.costModel && r.costModel !== "live" ? ` ${r.costModel}` : ""}` +
                `${r.minStopSpreads && r.minStopSpreads !== 4 ? ` stop${r.minStopSpreads}` : ""}`
            )
            .join(", ")}`
        : "")
  );
}

main().catch((err) => {
  console.error(err.stack || err.message);
  process.exitCode = 1;
});
