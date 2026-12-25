#!/usr/bin/env node
/**
 * Fetch Yahoo NQ=F daily futures as a second, independent Nasdaq series
 * (public Yahoo Finance chart endpoint, no key, no card). Every bar at or
 * after the sealed hold-out cut 2026-12-10T00:00:00Z is dropped before writing.
 *
 * Writes: research/nasdaq-long/nqf-1d-yahoo-2026.json
 */
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const CUT_MS = Date.parse("2026-12-10T00:00:00Z");
const OUT = "research/nasdaq-long/nqf-1d-yahoo-2026.json";
const YAHOO = "NQ=F";

(async () => {
  const url =
    `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(YAHOO)}` +
    `?period1=0&period2=${Math.floor(CUT_MS / 1000)}&interval=1d&events=history`;
  const res = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0" } });
  if (!res.ok) throw new Error(`${YAHOO} HTTP ${res.status}`);
  const json = await res.json();
  const r = json && json.chart && json.chart.result && json.chart.result[0];
  if (!r || !r.timestamp || !r.indicators || !r.indicators.quote || !r.indicators.quote[0]) {
    throw new Error(`${YAHOO}: no chart data`);
  }
  const q = r.indicators.quote[0];
  const byT = new Map();
  for (let i = 0; i < r.timestamp.length; i++) {
    const t = Number(r.timestamp[i]) * 1000;
    const o = Number(q.open[i]);
    const h = Number(q.high[i]);
    const l = Number(q.low[i]);
    const c = Number(q.close[i]);
    if (![t, o, h, l, c].every(Number.isFinite)) continue;
    if (!(o > 0 && h > 0 && l > 0 && c > 0)) continue;
    if (t >= CUT_MS) continue;
    byT.set(t, { t, o, h, l, c, v: Number(q.volume[i]) || 0 });
  }
  const bars = [...byT.values()].sort((a, b) => a.t - b.t);
  if (!bars.length) throw new Error(`${YAHOO}: no valid old bars`);
  for (let i = 1; i < bars.length; i++) {
    if (!(bars[i].t > bars[i - 1].t)) throw new Error("bars not strictly sorted");
  }
  const outPath = path.resolve(ROOT, OUT);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const payload = {
    source: `Yahoo Finance chart API, Nasdaq-100 futures NQ=F daily, cut before 2026-12-10T00:00:00Z`,
    symbol: "NASDAQ",
    providerSymbol: YAHOO,
    range: "yahoo-2026",
    cutMs: CUT_MS,
    bars,
  };
  fs.writeFileSync(outPath, JSON.stringify(payload));
  console.log(
    `NQ=F: ${bars.length} bars, ${new Date(bars[0].t).toISOString()} -> ${new Date(
      bars[bars.length - 1].t
    ).toISOString()} -> ${OUT}`
  );
})().catch((err) => {
  console.error(err.stack || err.message);
  process.exitCode = 1;
});
