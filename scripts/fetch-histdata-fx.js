#!/usr/bin/env node
/**
 * Build the 16-year EURUSD, GBPUSD and USDJPY 15m research series from free
 * HistData.com yearly 1-minute bid files (2010-2025) and write them to
 * research/fx-long/<pair>-15m.json, plus a summary of bar counts, date range
 * and quality checks in research/fx-long/summary.json.
 *
 * The series use the same conversion as the 16-year XAUUSD series: New York
 * local clock time converted to UTC with US daylight saving, cut before the
 * sealed hold-out. This is a data-only script; it runs no strategy test.
 *
 *   node scripts/fetch-histdata-fx.js
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zw-histdata-fx-"));
process.env.STATE_DIR = dir;
process.env.CANDLE_PROVIDER = "auto";
process.env.CANDLE_HOLDOUT_CUT = process.env.CANDLE_HOLDOUT_CUT || "2026-12-10T00:00:00Z";
process.env.CANDLE_DISK_CACHE = "1";
process.env.CANDLE_CACHE_DIR = process.env.CANDLE_CACHE_DIR || path.join(__dirname, "..", ".candle-cache");
require("../server/stateDir").prepare({ dir, root: dir });

const candlecache = require("../server/candlecache");
const histdata = require("../server/histdata");

const PAIRS = ["EURUSD", "GBPUSD", "USDJPY"];
const OUT_DIR = path.join(__dirname, "..", "research", "fx-long");

function checkSeries(bars, cutMs) {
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
  return {
    duplicates,
    offGrid,
    barsAtOrAfterHoldoutCut: holdout,
    gapsOver15m: gaps,
    maxGapHours: Number((maxGapMs / 3600000).toFixed(2)),
    zeroRange,
  };
}

async function buildPair(pair, cutMs, firstYear, lastYear) {
  const started = Date.now();
  const older = await histdata.getHistData15m(pair, { cutMs });
  const bars = older.bars;
  if (!bars.length) throw new Error(`${pair}: no bars returned`);
  const checks = checkSeries(bars, cutMs);
  const notCached = older.stats ? older.stats.periods.filter((p) => !p.cached).length : 0;
  console.log(
    `${pair}: ${bars.length} bars (cached=${older.cached}, periods downloaded now=${notCached}), ` +
      `first ${new Date(bars[0].t).toISOString()}, last ${new Date(bars[bars.length - 1].t).toISOString()}, ` +
      `took ${((Date.now() - started) / 1000).toFixed(1)}s`
  );
  console.log(
    `  checks ${pair}: duplicates=${checks.duplicates}, offGrid=${checks.offGrid}, ` +
      `barsAtOrAfterHoldoutCut=${checks.barsAtOrAfterHoldoutCut}, gapsOver15m=${checks.gapsOver15m} ` +
      `(max ${checks.maxGapHours}h), zeroRange=${checks.zeroRange}`
  );
  if (checks.duplicates || checks.offGrid || checks.barsAtOrAfterHoldoutCut) {
    throw new Error(`${pair}: 16-year series failed a check`);
  }

  const outFile = path.join(OUT_DIR, `${pair.toLowerCase()}-15m.json`);
  const payload = {
    symbol: pair,
    timeframe: "15m",
    range: `${firstYear}-${lastYear}`,
    years: `${firstYear}-${lastYear}`,
    source: `HistData.com ASCII ${pair} 1-minute bid bars`,
    timezoneNote:
      "HistData stamps are New York local clock time (EST UTC-5 winter, EDT UTC-4 summer); converted to UTC.",
    holdoutCut: new Date(cutMs).toISOString(),
    generatedAt: new Date().toISOString(),
    bars,
  };
  fs.writeFileSync(outFile, JSON.stringify(payload));
  console.log(`  wrote ${outFile} (${(fs.statSync(outFile).size / 1024 / 1024).toFixed(1)} MB)`);

  return {
    symbol: pair,
    file: path.relative(path.join(__dirname, ".."), outFile),
    years: `${firstYear}-${lastYear}`,
    bars: bars.length,
    firstBar: new Date(bars[0].t).toISOString(),
    lastBar: new Date(bars[bars.length - 1].t).toISOString(),
    holdoutCut: new Date(cutMs).toISOString(),
    m1Rows: older.stats ? older.stats.m1Rows : null,
    periods: older.stats ? older.stats.periods : null,
    checks,
  };
}

async function main() {
  const cutMs = candlecache.holdoutCutMs();
  const firstYear = histdata.DEFAULT_YEARS[0];
  const lastYear = histdata.DEFAULT_YEARS[histdata.DEFAULT_YEARS.length - 1];
  console.log(
    `HistData FX pull: ${PAIRS.join(", ")}, years ${firstYear}-${lastYear}, hold-out cut ${new Date(cutMs).toISOString()}`
  );
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const summary = {
    source: "HistData.com ASCII 1-minute bid bars",
    timeframe: "15m",
    years: `${firstYear}-${lastYear}`,
    holdoutCut: new Date(cutMs).toISOString(),
    generatedAt: new Date().toISOString(),
    markets: [],
  };
  for (const pair of PAIRS) {
    summary.markets.push(await buildPair(pair, cutMs, firstYear, lastYear));
  }
  const summaryFile = path.join(OUT_DIR, "summary.json");
  fs.writeFileSync(summaryFile, JSON.stringify(summary, null, 2));
  console.log(`wrote ${summaryFile}`);
}

main().catch((err) => {
  console.error(err.stack || err.message);
  process.exitCode = 1;
});
