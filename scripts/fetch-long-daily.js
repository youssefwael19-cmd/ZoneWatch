#!/usr/bin/env node
/**
 * Fetch longer old daily history for XAUUSD, NASDAQ and BTCUSD from the public
 * Yahoo Finance chart endpoint (no key, no card). Every bar at or after the
 * sealed hold-out cut 2026-12-10T00:00:00Z is dropped before writing.
 *
 * Writes:
 *   research/gold-long/xauusd-1d-2000-2026.json
 *   research/nasdaq-long/ndx-1d-1985-2026.json
 *   research/btc-long/btcusd-1d-2014-2026.json
 */
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const CUT_MS = Date.parse("2026-12-10T00:00:00Z");
const SOURCES = [
  {
    symbol: "XAUUSD",
    yahoo: "GC=F",
    out: "research/gold-long/xauusd-1d-2000-2026.json",
    range: "2000-2026",
    label: "Gold futures GC=F daily",
  },
  {
    symbol: "NASDAQ",
    yahoo: "^NDX",
    out: "research/nasdaq-long/ndx-1d-1985-2026.json",
    range: "1985-2026",
    label: "Nasdaq 100 ^NDX daily",
  },
  {
    symbol: "BTCUSD",
    yahoo: "BTC-USD",
    out: "research/btc-long/btcusd-1d-2014-2026.json",
    range: "2014-2026",
    label: "Bitcoin BTC-USD daily",
  },
];

async function fetchOne(src) {
  const url =
    `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(src.yahoo)}` +
    `?period1=0&period2=${Math.floor(CUT_MS / 1000)}&interval=1d&events=history`;
  const res = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0" } });
  if (!res.ok) throw new Error(`${src.yahoo} HTTP ${res.status}`);
  const json = await res.json();
  const r = json && json.chart && json.chart.result && json.chart.result[0];
  if (!r || !r.timestamp || !r.indicators || !r.indicators.quote || !r.indicators.quote[0]) {
    throw new Error(`${src.yahoo}: no chart data`);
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
  if (!bars.length) throw new Error(`${src.yahoo}: no valid old bars`);
  const outPath = path.resolve(ROOT, src.out);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const payload = {
    source: `Yahoo Finance chart API, ${src.label} (${src.yahoo}), daily, cut before 2026-12-10T00:00:00Z`,
    symbol: src.symbol,
    providerSymbol: src.yahoo,
    range: src.range,
    cutMs: CUT_MS,
    bars,
  };
  fs.writeFileSync(outPath, JSON.stringify(payload));
  console.log(
    `${src.symbol} ${src.yahoo}: ${bars.length} bars, ${new Date(bars[0].t).toISOString()} -> ${new Date(
      bars[bars.length - 1].t
    ).toISOString()} -> ${src.out}`
  );
}

(async () => {
  for (const src of SOURCES) await fetchOne(src);
})().catch((err) => {
  console.error(err.stack || err.message);
  process.exitCode = 1;
});
