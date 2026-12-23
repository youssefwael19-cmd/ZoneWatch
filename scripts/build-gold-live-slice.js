#!/usr/bin/env node
/**
 * Build the Round K 2026 XAUUSD live-feed slice.
 *
 * Source is the Deriv 15m XAUUSD series ZoneWatch already has in its candle
 * cache (frxXAUUSD, the same live candle feed the app uses). The stored series
 * is already 15m, so no 5m -> 15m aggregation is needed.
 *
 * The slice keeps only bars from 2026-01-01T00:00:00Z up to (but not
 * including) the sealed hold-out cut 2026-12-10T00:00:00Z.
 */
const fs = require("fs");
const path = require("path");

const root = path.resolve(__dirname, "..");
const cacheDir = path.join(root, ".candle-cache");
const outFile = path.join(root, "research", "gold-live-2026", "xauusd-15m.json");
const START_MS = Date.parse("2026-01-01T00:00:00Z");
const CUT_MS = Date.parse("2026-12-10T00:00:00Z");

const candidates = fs
  .readdirSync(cacheDir)
  .filter(
    (name) =>
      /^deep_deriv_frxXAUUSD_GC_F_15m_3y_cut_.*\.json$/.test(name) &&
      !/_ext_/.test(name)
  );
if (candidates.length !== 1) {
  throw new Error(`expected one stored Deriv XAUUSD 15m cache, found ${candidates.length}`);
}
const cacheFile = candidates[0];
const raw = JSON.parse(fs.readFileSync(path.join(cacheDir, cacheFile), "utf8"));
const sourceBars = Array.isArray(raw) ? raw : raw.bars;
if (!Array.isArray(sourceBars) || !sourceBars.length) {
  throw new Error(`no bars in ${cacheFile}`);
}
if (!raw.info || raw.info.provider !== "deriv") {
  throw new Error(`stored series is not the Deriv live feed: ${JSON.stringify(raw.info || null)}`);
}

const bars = [];
let prev = -Infinity;
for (const b of sourceBars) {
  const t = Number(b && b.t);
  if (!Number.isFinite(t)) throw new Error("bad bar timestamp");
  if (t >= CUT_MS) throw new Error(`stored series has a bar at or after the hold-out cut: ${new Date(t).toISOString()}`);
  if (t < START_MS) continue;
  if (t <= prev) throw new Error("bars are not strictly sorted and unique");
  if (t % 900000 !== 0) throw new Error(`bar is not on the 15m grid: ${new Date(t).toISOString()}`);
  prev = t;
  bars.push({ t, o: b.o, h: b.h, l: b.l, c: b.c });
}
if (!bars.length) throw new Error("2026 slice has no bars");
if (bars[bars.length - 1].t >= CUT_MS) throw new Error("slice crosses the hold-out cut");

const payload = {
  symbol: "XAUUSD",
  timeframe: "15m",
  range: "2026-01-01..2026-12-09",
  source: "deriv-live-feed",
  provider: raw.info.provider,
  providerSymbol: raw.info.providerSymbol,
  storedTimeframe: raw.info.interval,
  aggregation: "none (stored live series was already 15m)",
  sourceFile: cacheFile,
  sourceSavedAt: raw.savedAt || null,
  holdoutCut: new Date(CUT_MS).toISOString(),
  firstBar: new Date(bars[0].t).toISOString(),
  lastBar: new Date(bars[bars.length - 1].t).toISOString(),
  bars,
};

fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, JSON.stringify(payload));
console.log(
  `wrote ${path.relative(root, outFile)}: ${bars.length} bars, ${payload.firstBar} -> ${payload.lastBar}, source ${cacheFile} (Deriv 15m, no aggregation)`
);
