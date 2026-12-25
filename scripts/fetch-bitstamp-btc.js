#!/usr/bin/env node
/**
 * Fetch longer old BTCUSD daily history from the public Bitstamp OHLC API
 * (no key, no card). Every bar at or after the sealed hold-out cut
 * 2026-12-10T00:00:00Z is dropped before writing.
 *
 * Writes: research/btc-long/btcusd-1d-2011-2026.json
 */
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const CUT_MS = Date.parse("2026-12-10T00:00:00Z");
const CUT_SEC = Math.floor(CUT_MS / 1000);
const OUT = "research/btc-long/btcusd-1d-2011-2026.json";
const START_SEC = 1300000000; // 2011-03-13, before Bitstamp's first daily bar

async function fetchPage(start) {
  const url = `https://www.bitstamp.net/api/v2/ohlc/btcusd/?step=86400&limit=1000&start=${start}`;
  const res = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0" } });
  if (!res.ok) throw new Error(`Bitstamp HTTP ${res.status}`);
  const json = await res.json();
  const rows = json && json.data && json.data.ohlc;
  if (!Array.isArray(rows)) throw new Error("Bitstamp: no ohlc array");
  return rows;
}

(async () => {
  const byT = new Map();
  let start = START_SEC;
  let pages = 0;
  let maxSeen = 0;
  while (pages < 20) {
    const rows = await fetchPage(start);
    pages += 1;
    if (!rows.length) break;
    for (const r of rows) {
      const tSec = Number(r.timestamp);
      const t = tSec * 1000;
      const o = Number(r.open);
      const h = Number(r.high);
      const l = Number(r.low);
      const c = Number(r.close);
      if (![t, o, h, l, c].every(Number.isFinite)) continue;
      if (!(o > 0 && h > 0 && l > 0 && c > 0)) continue;
      maxSeen = Math.max(maxSeen, tSec);
      if (t >= CUT_MS) continue;
      byT.set(t, { t, o, h, l, c, v: Number(r.volume) || 0 });
    }
    if (maxSeen >= CUT_SEC) break;
    const next = maxSeen + 86400;
    if (next <= start) break;
    start = next;
  }
  const bars = [...byT.values()].sort((a, b) => a.t - b.t);
  if (!bars.length) throw new Error("Bitstamp: no valid old bars");
  // Strict sort and unique check before writing.
  for (let i = 1; i < bars.length; i++) {
    if (!(bars[i].t > bars[i - 1].t)) throw new Error("bars not strictly sorted");
  }
  const outPath = path.resolve(ROOT, OUT);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const payload = {
    source:
      "Bitstamp public OHLC API (BTC/USD daily, step 86400, no key), cut before 2026-12-10T00:00:00Z",
    symbol: "BTCUSD",
    providerSymbol: "bitstamp:btcusd",
    range: "2011-2026",
    cutMs: CUT_MS,
    bars,
  };
  fs.writeFileSync(outPath, JSON.stringify(payload));
  console.log(
    `BTCUSD bitstamp:btcusd: ${bars.length} bars, ${new Date(bars[0].t).toISOString()} -> ${new Date(
      bars[bars.length - 1].t
    ).toISOString()}, pages=${pages} -> ${OUT}`
  );
})().catch((err) => {
  console.error(err.stack || err.message);
  process.exitCode = 1;
});
