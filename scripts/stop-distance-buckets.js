#!/usr/bin/env node
/**
 * The null test said the stop floor selects on stop distance. This measures
 * that directly: take the live 4-spread trades, bucket them by how far the stop
 * sits from the entry in spreads, and read net expectancy per bucket.
 *
 *   node scripts/stop-distance-buckets.js \
 *     --symbols XAUUSD,EURUSD,GBPUSD,USDJPY,AUDUSD,USDCAD,USDCHF,AUDJPY,NZDJPY \
 *     --cuts 2026-04-02,2026-06-02,2026-08-02 --out /tmp/buckets.json
 *
 * Each market is walked once, over the whole history, with the live rule: 15m
 * entries, 24-hour hold, 2R target, the live checklist and the live 4-spread
 * refusal. Nothing is re-walked per half, so a trade the full walk took is not
 * lost to a window boundary. For each cut the same walk is then split by entry
 * date into the first half (from 2025-12-02 to the cut) and the second half
 * (the cut onward), and each half is bucketed on its own.
 *
 * Stop distance in spreads is `risk / spread`, the same ratio the thin-stop
 * refusal reads. It is a property of the setup at entry, so it is known before
 * the trade happens and cannot leak the outcome.
 *
 * The gradient is reported three ways per market and half: the bucket means,
 * a rank correlation between bucket order and bucket expectancy, and a
 * trade-level slope of R on stop distance with its t-stat. "Survives the other
 * half" is then a question with a visible answer: does the second half repeat
 * the first half's sign, and does the widest bucket still beat the tightest.
 *
 * The pooled block also prints everything the README table needs, so one rerun
 * regenerates it: net and gross expectancy per bucket, the modelled cost per
 * trade (gross minus net), the same buckets after subtracting each trade's own
 * market-half mean, and the "keep only stops wider than N spreads" row
 * (`--select`, default 12) pooled and within each market.
 *
 * It changes nothing. No setting moves, nothing is written to `results`, and
 * the gate is the live one, unchanged. Research only, like every variant script.
 */

const os = require("os");
const path = require("path");
const fs = require("fs");

// Same scratch state as the study script: a bucket readout must never touch the
// app's ledger.
require("../server/stateDir").prepare({ dir: path.join(os.tmpdir(), "zw-tf-study") });

const lab = require("../server/lab");
const market = require("../server/market");

const DEFAULT_FROM = "2025-12-02";
const DEFAULT_TO = "2026-12-02";
const DEFAULT_BUCKETS = "4,6,8,12,20";
const DEFAULT_SELECT = "12";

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

function mean(xs) {
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
}

function tStat(values) {
  const n = values.length;
  if (n < 2) return null;
  const m = mean(values);
  const variance = values.reduce((a, b) => a + (b - m) ** 2, 0) / (n - 1);
  const sd = Math.sqrt(variance);
  if (!sd) return null;
  return Number((m / (sd / Math.sqrt(n))).toFixed(2));
}

/** Average ranks, ties shared — Spearman on bucket order needs it. */
function ranks(values) {
  const order = values.map((v, i) => ({ v, i })).sort((a, b) => a.v - b.v);
  const out = new Array(values.length);
  let i = 0;
  while (i < order.length) {
    let j = i;
    while (j + 1 < order.length && order[j + 1].v === order[i].v) j++;
    const rank = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) out[order[k].i] = rank;
    i = j + 1;
  }
  return out;
}

function spearman(xs, ys) {
  if (xs.length < 3) return null;
  const rx = ranks(xs);
  const ry = ranks(ys);
  const mx = mean(rx);
  const my = mean(ry);
  let num = 0;
  let dx = 0;
  let dy = 0;
  for (let i = 0; i < rx.length; i++) {
    num += (rx[i] - mx) * (ry[i] - my);
    dx += (rx[i] - mx) ** 2;
    dy += (ry[i] - my) ** 2;
  }
  if (!dx || !dy) return null;
  return Number((num / Math.sqrt(dx * dy)).toFixed(2));
}

/**
 * Trade-level slope of R on stop distance, with its standard error. One number
 * per market and half: how much net expectancy each extra spread of stop is
 * worth, and whether that is larger than its own noise.
 */
function slope(trades) {
  const n = trades.length;
  if (n < 8) return { slope: null, tStat: null, n };
  const xs = trades.map((t) => t.stopSpreads);
  const ys = trades.map((t) => t.r);
  const mx = mean(xs);
  const my = mean(ys);
  let sxx = 0;
  let sxy = 0;
  for (let i = 0; i < n; i++) {
    sxx += (xs[i] - mx) ** 2;
    sxy += (xs[i] - mx) * (ys[i] - my);
  }
  if (!sxx) return { slope: null, tStat: null, n };
  const b = sxy / sxx;
  const a = my - b * mx;
  let sse = 0;
  for (let i = 0; i < n; i++) sse += (ys[i] - (a + b * xs[i])) ** 2;
  const se = Math.sqrt(sse / (n - 2) / sxx);
  return {
    slope: Number(b.toFixed(4)),
    tStat: se ? Number((b / se).toFixed(2)) : null,
    n,
  };
}

function bucketEdges(raw) {
  const edges = list(raw, DEFAULT_BUCKETS.split(","))
    .map((v) => Number(v))
    .filter((v) => Number.isFinite(v) && v > 0)
    .sort((a, b) => a - b);
  return edges.length >= 2 ? edges : [4, 6, 8, 12, 20];
}

function bucketLabel(edges, i) {
  if (i >= edges.length - 1) return `${edges[edges.length - 1]}+`;
  return `${edges[i]}–${edges[i + 1]}`;
}

function bucketOf(edges, stopSpreads) {
  for (let i = 0; i < edges.length - 1; i++) {
    if (stopSpreads < edges[i + 1]) return i;
  }
  return edges.length - 1;
}

function bucketRows(trades, edges) {
  const rows = [];
  for (let i = 0; i < edges.length; i++) {
    const slice = trades.filter((t) => bucketOf(edges, t.stopSpreads) === i);
    if (!slice.length) continue;
    const rs = slice.map((t) => t.r);
    const gross = slice.map((t) => t.grossR);
    // A few trades come back without a cost split; average the ones that have
    // it rather than letting one missing value poison the bucket mean.
    const costs = slice.map((t) => t.totalCostR).filter((c) => Number.isFinite(c));
    rows.push({
      bucket: bucketLabel(edges, i),
      from: edges[i],
      to: i >= edges.length - 1 ? null : edges[i + 1],
      index: i,
      n: slice.length,
      expectancy: Number(mean(rs).toFixed(3)),
      grossExpectancy: Number(mean(gross).toFixed(3)),
      avgCostR: costs.length ? Number(mean(costs).toFixed(3)) : null,
      costKnown: costs.length,
      winrate: Number(((rs.filter((r) => r > 0).length / rs.length) * 100).toFixed(1)),
      tStat: tStat(rs),
      medianStopSpreads: Number(slice.map((t) => t.stopSpreads).sort((a, b) => a - b)[Math.floor(slice.length / 2)].toFixed(1)),
    });
  }
  return rows;
}

/**
 * Each market's own mean in one half. Subtracting it turns a pooled bucket read
 * into "this bucket against the rest of its own market", which is the control
 * for the pooled table's confound: tight-stop markets are also the losing ones.
 */
function marketMeans(trades) {
  const groups = new Map();
  for (const t of trades) {
    if (!groups.has(t.symbol)) groups.set(t.symbol, []);
    groups.get(t.symbol).push(t.r);
  }
  const out = new Map();
  for (const [symbol, rs] of groups) out.set(symbol, mean(rs));
  return out;
}

function centredBucketRows(trades, edges) {
  const means = marketMeans(trades);
  const rows = [];
  for (let i = 0; i < edges.length; i++) {
    const slice = trades.filter((t) => bucketOf(edges, t.stopSpreads) === i);
    if (!slice.length) continue;
    const centred = slice.map((t) => t.r - means.get(t.symbol));
    rows.push({
      bucket: bucketLabel(edges, i),
      index: i,
      n: slice.length,
      centredExpectancy: Number(mean(centred).toFixed(3)),
      tStat: tStat(centred),
    });
  }
  return rows;
}

/**
 * The selection row: what the live trades look like if only stops at least N
 * spreads wide are kept. Pooled, plus the same cut against each market's own
 * half mean, so a saving that is only "which market" is visible as such.
 */
function selectionRows(trades, threshold) {
  const kept = trades.filter((t) => t.stopSpreads >= threshold);
  if (!kept.length) return { from: threshold, n: 0 };
  const means = marketMeans(trades);
  const deltas = [];
  let removedMarkets = 0;
  for (const [symbol, baseline] of means) {
    const own = trades.filter((t) => t.symbol === symbol);
    const sel = own.filter((t) => t.stopSpreads >= threshold);
    // A market the cut cannot bind on (gold: every stop is wider than 20) says
    // nothing about selection, so it is not averaged in as a zero.
    if (!sel.length || sel.length === own.length) continue;
    removedMarkets += 1;
    deltas.push(mean(sel.map((t) => t.r)) - baseline);
  }
  return {
    from: threshold,
    n: kept.length,
    share: Number(((kept.length / trades.length) * 100).toFixed(0)),
    expectancy: Number(mean(kept.map((t) => t.r)).toFixed(3)),
    grossExpectancy: Number(mean(kept.map((t) => t.grossR)).toFixed(3)),
    tStat: tStat(kept.map((t) => t.r)),
    markets: removedMarkets,
    marketDelta: deltas.length ? Number(mean(deltas).toFixed(3)) : null,
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function walk(symbol, candleSymbol) {
  return lab.evaluateMarket(symbol, candleSymbol, "15m", {
    maxHoldHours: 24,
    targetR: 2,
    from: DEFAULT_FROM_START,
    to: DEFAULT_TO_END,
    includeTrades: true,
    minStopSpreads: 4,
  });
}

// Filled from the args before any walk; the window is fixed for every market so
// the halves are the same calendar for all of them.
let DEFAULT_FROM_START = DEFAULT_FROM;
let DEFAULT_TO_END = DEFAULT_TO;

async function main() {
  const args = parseArgs(process.argv.slice(2));
  DEFAULT_FROM_START = args.from || DEFAULT_FROM;
  DEFAULT_TO_END = args.to || DEFAULT_TO;
  const symbols = list(args.symbols, [
    "XAUUSD",
    "EURUSD",
    "GBPUSD",
    "USDJPY",
    "AUDUSD",
    "USDCAD",
    "USDCHF",
    "AUDJPY",
    "NZDJPY",
  ]);
  const cuts = list(args.cuts, ["2026-04-02", "2026-06-02", "2026-08-02"]);
  const edges = bucketEdges(args.buckets);
  const selectAt = Number(args.select || DEFAULT_SELECT);
  const fromMs = Date.parse(DEFAULT_FROM_START);
  const toMs = Date.parse(DEFAULT_TO_END);
  const instruments = market.instrumentList();
  const markets = [];

  console.log(
    `Stop-distance buckets: live 4-spread trades, ${DEFAULT_FROM_START} → ${DEFAULT_TO_END}, ` +
      `buckets ${bucketLabel(edges, 0)}…${bucketLabel(edges, edges.length - 1)} spreads. Gate unchanged.\n`
  );

  for (const symbol of symbols) {
    const inst = instruments.find((i) => i.symbol === symbol);
    if (!inst) {
      console.log(`${symbol}: unknown symbol`);
      continue;
    }
    let result;
    try {
      result = await walk(symbol, inst.candleSymbol);
    } catch (err) {
      console.log(`${symbol}: not measured — ${err.message}`);
      await sleep(1200);
      continue;
    }
    await sleep(1200);

    const spreadUnits = Number(result.cost && result.cost.spreadUnits);
    if (!(spreadUnits > 0)) {
      console.log(`${symbol}: no spread model, cannot bucket in spreads`);
      continue;
    }
    const trades = (result.trades || [])
      .map((t) => ({
        ...t,
        atMs: Date.parse(t.at),
        stopSpreads: Number(t.risk) / spreadUnits,
      }))
      .filter((t) => Number.isFinite(t.stopSpreads) && t.atMs >= fromMs && t.atMs < toMs);

    if (!trades.length) {
      console.log(`${symbol}: no trades in the window`);
      continue;
    }

    const entry = {
      symbol,
      spreadUnits,
      covered: result.covered,
      trades: trades.map((t) => ({
        at: t.at,
        outcome: t.outcome,
        r: Number(t.r.toFixed(4)),
        grossR: Number(t.grossR.toFixed(4)),
        risk: t.risk,
        stopSpreads: Number(t.stopSpreads.toFixed(3)),
        spreadR: t.spreadR,
        totalCostR: t.totalCostR,
      })),
      cuts: [],
    };

    for (const cut of cuts) {
      const cutMs = Date.parse(cut);
      const first = trades.filter((t) => t.atMs < cutMs);
      const second = trades.filter((t) => t.atMs >= cutMs);
      const b1 = bucketRows(first, edges);
      const b2 = bucketRows(second, edges);
      const s1 = slope(first);
      const s2 = slope(second);
      const rho1 = spearman(b1.map((b) => b.index), b1.map((b) => b.expectancy));
      const rho2 = spearman(b2.map((b) => b.index), b2.map((b) => b.expectancy));

      // Widest bucket against tightest, in each half: the readable version of
      // "does the gradient point the same way twice".
      const spread1 = b1.length >= 2 ? b1[b1.length - 1].expectancy - b1[0].expectancy : null;
      const spread2 = b2.length >= 2 ? b2[b2.length - 1].expectancy - b2[0].expectancy : null;

      entry.cuts.push({
        cut,
        first: { n: first.length, expectancy: first.length ? Number(mean(first.map((t) => t.r)).toFixed(3)) : null, buckets: b1, ...s1, rho: rho1, widestMinusTightest: spread1 == null ? null : Number(spread1.toFixed(3)) },
        second: { n: second.length, expectancy: second.length ? Number(mean(second.map((t) => t.r)).toFixed(3)) : null, buckets: b2, ...s2, rho: rho2, widestMinusTightest: spread2 == null ? null : Number(spread2.toFixed(3)) },
      });

      const fmt = (h) =>
        `${String(h.n).padStart(3)} trades, ${h.expectancy == null ? "n/a" : h.expectancy.toFixed(3)}R, ` +
        `rho ${h.rho == null ? "n/a" : h.rho}, slope ${h.slope == null ? "n/a" : h.slope}, ` +
        `widest−tightest ${h.widestMinusTightest == null ? "n/a" : h.widestMinusTightest}`;
      const bar = (h) =>
        h.buckets.map((b) => `${b.bucket} ${b.n}·${b.expectancy.toFixed(2)}`).join("  ");
      console.log(
        `${symbol.padEnd(7)} ${cut}  first: ${bar(entry.cuts[entry.cuts.length - 1].first)}\n` +
          `${"".padEnd(15)} ${cut} second: ${bar(entry.cuts[entry.cuts.length - 1].second)}\n` +
          `${"".padEnd(15)} ${cut}  first ${fmt(entry.cuts[entry.cuts.length - 1].first)}\n` +
          `${"".padEnd(15)} ${cut} second ${fmt(entry.cuts[entry.cuts.length - 1].second)}`
      );
    }
    markets.push(entry);
  }

  if (!markets.length) {
    console.log("\nnothing measured");
    return;
  }

  // Pooled read: one trade is one observation, each market equally weighted per
  // trade, in R so the currencies are comparable. Reported per half, because a
  // pooled gradient that only exists in one half is not a gradient.
  const pooled = [];
  for (const cut of cuts) {
    const cutMs = Date.parse(cut);
    const all = markets.flatMap((m) =>
      m.trades.map((t) => ({ ...t, atMs: Date.parse(t.at), symbol: m.symbol }))
    );
    const first = all.filter((t) => t.atMs < cutMs);
    const second = all.filter((t) => t.atMs >= cutMs);
    const b1 = bucketRows(first, edges);
    const b2 = bucketRows(second, edges);
    const row = {
      cut,
      first: {
        n: first.length,
        expectancy: Number(mean(first.map((t) => t.r)).toFixed(3)),
        buckets: b1,
        centred: centredBucketRows(first, edges),
        widestMinusTightest: b1.length >= 2 ? Number((b1[b1.length - 1].expectancy - b1[0].expectancy).toFixed(3)) : null,
        selection: selectionRows(first, selectAt),
        ...slope(first),
        rho: spearman(b1.map((b) => b.index), b1.map((b) => b.expectancy)),
      },
      second: {
        n: second.length,
        expectancy: Number(mean(second.map((t) => t.r)).toFixed(3)),
        buckets: b2,
        centred: centredBucketRows(second, edges),
        widestMinusTightest: b2.length >= 2 ? Number((b2[b2.length - 1].expectancy - b2[0].expectancy).toFixed(3)) : null,
        selection: selectionRows(second, selectAt),
        ...slope(second),
        rho: spearman(b2.map((b) => b.index), b2.map((b) => b.expectancy)),
      },
    };
    pooled.push(row);
    const bar = (h) => h.buckets.map((b) => `${b.bucket} ${b.n}·${b.expectancy.toFixed(2)}`).join("  ");
    const fixed = (v) => (v == null ? "n/a" : v.toFixed(3));
    const table = (h) =>
      h.buckets
        .map(
          (b) =>
            `    ${b.bucket.padEnd(6)} ${String(b.n).padStart(4)}  net ${fixed(b.expectancy).padStart(6)}  ` +
            `gross ${fixed(b.grossExpectancy).padStart(6)}  ` +
            // The bill the bucket pays is what gross loses to net; the stored
            // totalCostR is only the part the cost model itemises.
            `cost ${fixed(b.grossExpectancy - b.expectancy).padStart(5)}`
        )
        .join("\n");
    const centred = (h) =>
      h.centred.map((c) => `${c.bucket} ${fixed(c.centredExpectancy)}R`).join("  ");
    const sel = (h) =>
      `≥${h.selection.from} spreads: ${h.selection.n} trades (${h.selection.share}%), ` +
      `net ${fixed(h.selection.expectancy)}R (t ${h.selection.tStat}), ` +
      `gross ${fixed(h.selection.grossExpectancy)}R, ` +
      `within-market ${fixed(h.selection.marketDelta)}R over ${h.selection.markets} markets`;
    console.log(
      `\nPOOLED ${cut} first:  ${bar(row.first)}\n` +
        `POOLED ${cut} second: ${bar(row.second)}\n` +
        `POOLED ${cut} first n ${row.first.n} ${row.first.expectancy}R rho ${row.first.rho} ` +
        `slope ${row.first.slope} (t=${row.first.tStat})\n` +
        `${table(row.first)}\n` +
        `    widest−tightest ${fixed(row.first.widestMinusTightest)}R\n` +
        `    centred ${centred(row.first)}\n` +
        `    ${sel(row.first)}\n` +
        `POOLED ${cut} second n ${row.second.n} ${row.second.expectancy}R rho ${row.second.rho} ` +
        `slope ${row.second.slope} (t=${row.second.tStat})\n` +
        `${table(row.second)}\n` +
        `    widest−tightest ${fixed(row.second.widestMinusTightest)}R\n` +
        `    centred ${centred(row.second)}\n` +
        `    ${sel(row.second)}`
    );
  }

  // How often the second half repeats the first half's direction, market by
  // market: the only question the split is there to ask.
  let sameSign = 0;
  let compared = 0;
  const repeats = [];
  for (const m of markets) {
    for (const c of m.cuts) {
      if (c.first.slope == null || c.second.slope == null) continue;
      compared += 1;
      const agreed = Math.sign(c.first.slope) === Math.sign(c.second.slope);
      if (agreed) sameSign += 1;
      repeats.push({ symbol: m.symbol, cut: c.cut, agreed, first: c.first.slope, second: c.second.slope });
    }
  }
  console.log(
    `\nSlope sign repeats in the second half in ${sameSign} of ${compared} market-cuts. ` +
      `Pooled rho: ${pooled.map((p) => `${p.cut} ${p.first.rho}→${p.second.rho}`).join(", ")}.`
  );

  if (args.out) {
    fs.writeFileSync(
      path.resolve(args.out),
      JSON.stringify(
        {
          at: new Date().toISOString(),
          from: DEFAULT_FROM_START,
          to: DEFAULT_TO_END,
          buckets: edges,
          gate: lab.gateBar(),
          method: "one live 4-spread walk per market, trades split by entry date at each cut",
          markets,
          pooled,
          repeats,
        },
        null,
        2
      )
    );
    console.log(`wrote ${markets.length} markets and ${pooled.length} pooled cuts to ${path.resolve(args.out)}`);
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err.stack || err.message);
    process.exitCode = 1;
  });
}

// Exported so the evidence check can hold the bucket edges to the live refusal
// floor without walking any market.
module.exports = { bucketEdges, bucketOf, bucketLabel, spearman, slope, defaultEdges: DEFAULT_BUCKETS };
