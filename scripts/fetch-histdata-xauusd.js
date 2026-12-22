#!/usr/bin/env node
/**
 * Build the 16-year XAUUSD 15m research series from free HistData.com yearly
 * 1-minute bid files (2010-2025, 376,837 bars) and write it to
 * research/gold-long/xauusd-15m.json.
 *
 * This is a data-only script: it fetches, converts New York local time to UTC
 * with US daylight saving, cuts the sealed hold-out and verifies the series.
 * It does not run any strategy test.
 *
 *   node scripts/fetch-histdata-xauusd.js
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zw-histdata-"));
process.env.STATE_DIR = dir;
process.env.CANDLE_PROVIDER = "auto";
process.env.CANDLE_HOLDOUT_CUT = process.env.CANDLE_HOLDOUT_CUT || "2026-12-10T00:00:00Z";
process.env.CANDLE_DISK_CACHE = "1";
process.env.CANDLE_CACHE_DIR = process.env.CANDLE_CACHE_DIR || path.join(__dirname, "..", ".candle-cache");
require("../server/stateDir").prepare({ dir, root: dir });

const candlecache = require("../server/candlecache");
const histdata = require("../server/histdata");

const OUT_DIR = path.join(__dirname, "..", "research", "gold-long");
const OUT_FILE = path.join(OUT_DIR, "xauusd-15m.json");

async function main() {
  const cutMs = candlecache.holdoutCutMs();
  const firstYear = histdata.DEFAULT_YEARS[0];
  const lastYear = histdata.DEFAULT_YEARS[histdata.DEFAULT_YEARS.length - 1];
  console.log(
    `HistData XAUUSD pull: years ${firstYear}-${lastYear}, hold-out cut ${new Date(cutMs).toISOString()}`
  );
  const started = Date.now();
  const older = await histdata.getHistDataXauusd15m({ cutMs });
  const bars = older.bars;
  console.log(
    `HistData 15m bars: ${bars.length} (cached=${older.cached}), ` +
      `first ${new Date(bars[0].t).toISOString()}, last ${new Date(bars[bars.length - 1].t).toISOString()}, ` +
      `took ${((Date.now() - started) / 1000).toFixed(1)}s`
  );
  if (older.stats) {
    const notCached = older.stats.periods.filter((p) => !p.cached).length;
    console.log(
      `HistData periods: ${older.stats.periods.length} (${notCached} downloaded now), M1 rows ${older.stats.m1Rows}`
    );
  }

  // Verify sorted, unique, on the 15m grid, and cut before the sealed hold-out.
  let duplicates = 0;
  let offGrid = 0;
  let holdout = 0;
  let gaps = 0;
  let maxGapMs = 0;
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    if (Number(b.t) % histdata.BAR_MS !== 0) offGrid += 1;
    if (Number(b.t) >= cutMs) holdout += 1;
    if (i > 0) {
      const gap = Number(b.t) - Number(bars[i - 1].t);
      if (gap === 0) duplicates += 1;
      if (gap < 0) throw new Error("bars are not sorted");
      if (gap > histdata.BAR_MS) {
        gaps += 1;
        if (gap > maxGapMs) maxGapMs = gap;
      }
    }
  }
  const zeroRange = bars.filter((b) => !(b.h > b.l)).length;
  console.log(
    `Checks: duplicates=${duplicates}, offGrid=${offGrid}, barsAtOrAfterHoldoutCut=${holdout}, ` +
      `gapsOver15m=${gaps} (max ${(maxGapMs / 3600000).toFixed(2)}h), zeroRange=${zeroRange}`
  );
  if (duplicates || offGrid || holdout) throw new Error("16-year series failed a check");

  fs.mkdirSync(OUT_DIR, { recursive: true });
  const payload = {
    symbol: "XAUUSD",
    timeframe: "15m",
    range: `${firstYear}-${lastYear}`,
    years: `${firstYear}-${lastYear}`,
    source: "HistData.com ASCII XAUUSD 1-minute bid bars",
    timezoneNote: "HistData stamps are New York local clock time (EST UTC-5 winter, EDT UTC-4 summer); converted to UTC.",
    holdoutCut: new Date(cutMs).toISOString(),
    generatedAt: new Date().toISOString(),
    bars,
  };
  fs.writeFileSync(OUT_FILE, JSON.stringify(payload));
  console.log(`wrote ${OUT_FILE} (${(fs.statSync(OUT_FILE).size / 1024 / 1024).toFixed(1)} MB, ${bars.length} bars)`);
}

main().catch((err) => {
  console.error(err.stack || err.message);
  process.exitCode = 1;
});
