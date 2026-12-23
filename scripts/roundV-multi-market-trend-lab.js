#!/usr/bin/env node
/**
 * Round V: daily EMA20/50 pullback continuation on XAUUSD, NASDAQ and BTCUSD.
 *
 * Old cached daily data only. The hold-out cut is applied to every bar before
 * any test runs. Nothing here reads or writes live state, settings, lab.json,
 * signals or the executor.
 *
 *   node scripts/roundV-multi-market-trend-lab.js
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const ROOT = path.resolve(__dirname, "..");
const DEF_PATH = path.join(__dirname, "rounds", "roundV-multi-market-trend.json");
const OUT_PATH = process.env.ROUND_V_OUT || "/tmp/roundV-multi-market-trend.results.json";

function hashOf(obj) {
  return crypto.createHash("sha256").update(JSON.stringify(obj)).digest("hex");
}

function ema(values, period) {
  const k = 2 / (period + 1);
  const out = new Array(values.length);
  let prev = values[0];
  out[0] = prev;
  for (let i = 1; i < values.length; i++) {
    prev = values[i] * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

function atr(bars, period) {
  const tr = bars.map((b, i) => {
    if (i === 0) return b.h - b.l;
    const prev = bars[i - 1].c;
    return Math.max(b.h - b.l, Math.abs(b.h - prev), Math.abs(b.l - prev));
  });
  const out = new Array(bars.length).fill(null);
  let sum = 0;
  for (let i = 0; i < bars.length; i++) {
    sum += tr[i];
    if (i >= period) sum -= tr[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

function mean(values) {
  return values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
}

function tStat(values) {
  const n = values.length;
  if (n < 2) return null;
  const m = mean(values);
  const variance = values.reduce((sum, x) => sum + (x - m) ** 2, 0) / (n - 1);
  const sd = Math.sqrt(variance);
  if (!(sd > 0)) return null;
  return Number((m / (sd / Math.sqrt(n))).toFixed(2));
}

function round(value, digits = 4) {
  return value == null || !Number.isFinite(value) ? null : Number(value.toFixed(digits));
}

function runMarket(symbol, cfg, def) {
  const cutMs = Date.parse(def.holdoutCut);
  const raw = JSON.parse(fs.readFileSync(path.join(ROOT, cfg.file), "utf-8"));
  const bars = (raw.bars || [])
    .filter((b) => Number.isFinite(Number(b.t)) && Number(b.t) < cutMs)
    .map((b) => ({ t: Number(b.t), o: Number(b.o), h: Number(b.h), l: Number(b.l), c: Number(b.c) }))
    .filter((b) => [b.o, b.h, b.l, b.c].every(Number.isFinite))
    .sort((a, b) => a.t - b.t);

  const closes = bars.map((b) => b.c);
  const fast = ema(closes, def.rule.fastEma);
  const slow = ema(closes, def.rule.slowEma);
  const atr14 = atr(bars, def.rule.atrBars);
  const warmup = Math.max(def.rule.slowEma, def.rule.atrBars) + 1;
  const cost = def.costs[symbol];
  const costPrice =
    cost.spread * (1 + def.rule.minStopSpreads * 0) +
    cost.spread * 2 * cost.slippageMultiple +
    cost.commissionPrice;
  const spreadFloor = cost.spread * def.rule.minStopSpreads;

  const trades = [];
  let open = null;
  for (let i = warmup; i < bars.length; i++) {
    const bar = bars[i];
    if (open) {
      const hitStop = open.side === "BUY" ? bar.l <= open.stop : bar.h >= open.stop;
      const hitTarget = open.side === "BUY" ? bar.h >= open.target : bar.l <= open.target;
      if (hitStop) {
        open.exit = open.side === "BUY" ? Math.min(open.stop, bar.o) : Math.max(open.stop, bar.o);
        open.outcome = "loss";
        open.grossR = -1;
        open.closedAt = bar.t;
        trades.push(open);
        open = null;
      } else if (hitTarget) {
        open.exit = open.target;
        open.outcome = "win";
        open.grossR = def.rule.targetR;
        open.closedAt = bar.t;
        trades.push(open);
        open = null;
      } else if (i - open.entryIndex >= def.rule.maxHoldBars) {
        open.exit = bar.c;
        open.grossR = (open.side === "BUY" ? bar.c - open.entry : open.entry - bar.c) / open.risk;
        open.outcome = "expired";
        open.closedAt = bar.t;
        trades.push(open);
        open = null;
      }
      if (open) continue;
    }

    // Signal is read on the prior closed bar i-1; entry is at this bar's open.
    const s = i - 1;
    if (!(fast[s] > slow[s])) {
      // Short mirror needs EMA20 < EMA50, handled below.
    }
    const prev = bars[s];
    const upTrend = prev.c > slow[s] && fast[s] > slow[s];
    const downTrend = prev.c < slow[s] && fast[s] < slow[s];
    const pullbackLong = prev.l <= fast[s] && prev.c > fast[s];
    const pullbackShort = prev.h >= fast[s] && prev.c < fast[s];
    const side = upTrend && pullbackLong ? "BUY" : downTrend && pullbackShort ? "SELL" : null;
    if (!side) continue;
    if (!(atr14[s] > 0)) continue;

    const entry = bar.o;
    const rawRisk = atr14[s] * def.rule.stopAtr;
    const risk = Math.max(rawRisk, spreadFloor);
    if (!(risk > 0)) continue;
    const stop = side === "BUY" ? entry - risk : entry + risk;
    const target = side === "BUY" ? entry + risk * def.rule.targetR : entry - risk * def.rule.targetR;
    open = {
      symbol,
      side,
      entryIndex: i,
      entryAt: bar.t,
      entry,
      stop,
      target,
      risk,
      riskSpreads: risk / cost.spread,
      costPrice,
      costR: costPrice / risk,
      signalAt: prev.t,
    };
  }

  // Close any trade still open at the end of old data at the last close.
  if (open) {
    const last = bars[bars.length - 1];
    open.exit = last.c;
    open.grossR = (open.side === "BUY" ? last.c - open.entry : open.entry - last.c) / open.risk;
    open.outcome = "expired";
    open.closedAt = last.t;
    trades.push(open);
  }

  // Blocks: three equal chronological thirds of the bars after warmup.
  const start = warmup;
  const span = Math.max(1, bars.length - start);
  for (const t of trades) {
    const block = Math.min(2, Math.max(0, Math.floor(((t.entryIndex - start) / span) * 3)));
    t.block = block;
    t.netR = round(t.grossR - t.costR, 4);
  }
  const net = trades.map((t) => t.netR);
  const gross = trades.map((t) => round(t.grossR, 4));
  const closed = trades.filter((t) => t.outcome === "win" || t.outcome === "loss");
  const wins = closed.filter((t) => t.outcome === "win").length;
  const blocks = [0, 1, 2].map((block) => {
    const rows = trades.filter((t) => t.block === block);
    return {
      block: block + 1,
      n: rows.length,
      expectancy: rows.length ? round(mean(rows.map((t) => t.netR)), 3) : null,
    };
  });
  const positiveBlocks = blocks.filter((b) => b.expectancy != null && b.expectancy > 0).length;
  const expectancy = trades.length ? round(mean(net), 4) : null;
  const t = tStat(net);
  const reasons = [];
  if (trades.length < def.gate.minTrades) reasons.push(`trades ${trades.length} < ${def.gate.minTrades}`);
  if (expectancy == null || expectancy <= def.gate.minExpectancyR)
    reasons.push(`expectancy ${expectancy}R <= ${def.gate.minExpectancyR}R`);
  if (t == null || t < def.gate.minTStat) reasons.push(`t ${t ?? "n/a"} < ${def.gate.minTStat}`);
  if (positiveBlocks < def.gate.minPositiveBlocks)
    reasons.push(`positive blocks ${positiveBlocks} < ${def.gate.minPositiveBlocks}`);

  return {
    symbol,
    providerSymbol: cfg.providerSymbol,
    file: cfg.file,
    bars: bars.length,
    firstBar: bars.length ? new Date(bars[0].t).toISOString() : null,
    lastBar: bars.length ? new Date(bars[bars.length - 1].t).toISOString() : null,
    warmup,
    trades: trades.length,
    wins,
    losses: closed.length - wins,
    expired: trades.filter((t) => t.outcome === "expired").length,
    winrate: closed.length ? round((wins / closed.length) * 100, 1) : null,
    expectancyR: expectancy,
    totalR: round(net.reduce((a, b) => a + b, 0), 2),
    grossExpectancyR: gross.length ? round(mean(gross), 4) : null,
    avgCostR: trades.length ? round(mean(trades.map((t) => t.costR)), 4) : null,
    avgRiskSpreads: trades.length ? round(mean(trades.map((t) => t.riskSpreads)), 1) : null,
    tStat: t,
    blocks,
    positiveBlocks,
    pass: reasons.length === 0,
    failReasons: reasons,
    verdict: reasons.length === 0
      ? `PASS: ${trades.length} trades, ${expectancy}R net, t ${t}, ${positiveBlocks}/3 blocks positive`
      : `FAIL: ${reasons.join("; ")}`,
    tradeList: process.env.ROUND_V_TRADES === "1" ? trades : undefined,
  };
}

function main() {
  const def = JSON.parse(fs.readFileSync(DEF_PATH, "utf-8"));
  const hash = hashOf(def);
  const recordPath = DEF_PATH.replace(/\.json$/i, "") + ".preregistration.json";
  if (fs.existsSync(recordPath)) {
    const old = JSON.parse(fs.readFileSync(recordPath, "utf-8"));
    if (old.definitionHash !== hash) throw new Error("Round V definition changed after registration");
  } else {
    fs.writeFileSync(
      recordPath,
      JSON.stringify(
        {
          type: "zonewatch-round-preregistration",
          round: def.round,
          registeredAt: new Date().toISOString(),
          definitionHash: hash,
          holdoutCut: def.holdoutCut,
          definition: def,
        },
        null,
        2
      )
    );
  }
  const results = {};
  for (const symbol of ["XAUUSD", "NASDAQ", "BTCUSD"]) {
    results[symbol] = runMarket(symbol, def.data[symbol], def);
  }
  const out = {
    round: def.round,
    ranAt: new Date().toISOString(),
    definitionHash: hash,
    holdoutCut: def.holdoutCut,
    liveChanged: false,
    results,
  };
  fs.writeFileSync(OUT_PATH, JSON.stringify(out, null, 2));
  for (const [symbol, r] of Object.entries(results)) {
    console.log(`${symbol}: ${r.verdict} | bars ${r.bars} | avg risk ${r.avgRiskSpreads} spreads | blocks ${r.blocks.map((b) => `${b.n}@${b.expectancy}R`).join(" / ")}`);
  }
  console.log(`Wrote ${OUT_PATH}`);
}

main();
