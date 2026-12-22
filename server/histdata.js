/**
 * HistData.com free forex 1-minute bars (16 years, no account or key).
 *
 * The research lab needs more 15m history than Deriv serves (about one year).
 * HistData publishes free ASCII M1 bid bars, one file per past year. This
 * module downloads the 2010-2025 yearly files for a pair (XAUUSD, EURUSD,
 * GBPUSD, USDJPY), cuts the sealed hold-out, converts the bars to 15m UTC
 * buckets and caches the result under the same persistent research cache.
 *
 * Time zone: the HistData CSV timestamps are New York local clock time. They
 * use EST (UTC-5) in winter and EDT (UTC-4) in summer. June 2026 data lines up
 * with Deriv only after a +4 hour shift, and December lines up after +5, so
 * this module converts with the US daylight-saving rule. Guessing a fixed
 * offset would shift summer bars by one hour.
 *
 * The module never invents a bar. A 15m bar is the open of the first minute,
 * the high/low of all minutes in the bucket and the close of the last minute.
 * Missing minutes stay missing. The caller stitches these bars to the current
 * feed by timestamp, so there are no duplicate bars.
 */
const fs = require("fs");
const zlib = require("zlib");
const candlecache = require("./candlecache");

const XAUUSD = "XAUUSD";
const SOURCE_URL = "https://www.histdata.com/download-free-forex-historical-data/";
const SUBMIT_URL = "https://www.histdata.com/get.php";
const USER_AGENT =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36";
const BAR_MS = 15 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const HOLD_CUT_MS = Date.parse("2026-12-10T00:00:00Z");

// The 16-year gold-long series: HistData 2010-2025 yearly files (376,837
// 15m bars). 2009 exists on HistData but is outside the 16-year window.
const DEFAULT_YEARS = Array.from({ length: 2025 - 2010 + 1 }, (_, i) => 2010 + i);
const DEFAULT_2026_MONTHS = [];
const EXTENDED_YEARS_TAG = "2010-2025";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** First Sunday (day of month) of a month, UTC-viewed. */
function firstSunday(year, month0) {
  const weekday = new Date(Date.UTC(year, month0, 1)).getUTCDay();
  return 1 + ((7 - weekday) % 7);
}

/**
 * Convert a New York local wall-clock time to UTC milliseconds.
 * DST starts on the second Sunday of March at 02:00 local (07:00 UTC) and ends
 * on the first Sunday of November at 02:00 local (06:00 UTC). The gold market
 * is closed in that hour, so the wall-clock comparison is unambiguous here.
 */
function newYorkToUtcMs(year, month0, day, hour, minute, second) {
  const localAsUtc = Date.UTC(year, month0, day, hour, minute, second);
  const dstStart = Date.UTC(year, 2, firstSunday(year, 2) + 7, 2, 0, 0);
  const dstEnd = Date.UTC(year, 10, firstSunday(year, 10), 2, 0, 0);
  const isDst = localAsUtc >= dstStart && localAsUtc < dstEnd;
  return localAsUtc + (isDst ? 4 : 5) * HOUR_MS;
}

/** Pull the one-time form token from the HistData download page. */
function pageToken(html) {
  const match = /name="tk"[^>]*value="([a-f0-9]+)"/i.exec(String(html || ""));
  return match ? match[1] : null;
}

/** Read the first .csv entry out of a single-file HistData zip. */
function firstCsvFromZip(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 22 || buf.readUInt32LE(0) !== 0x04034b50) {
    throw new Error("HistData answer was not a zip file");
  }
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("HistData zip has no end record");
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(off) !== 0x02014b50) throw new Error("HistData zip directory is damaged");
    const method = buf.readUInt16LE(off + 10);
    const compSize = buf.readUInt32LE(off + 20);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const localOff = buf.readUInt32LE(off + 42);
    const name = buf.slice(off + 46, off + 46 + nameLen).toString("utf8");
    off += 46 + nameLen + extraLen + commentLen;
    if (!/\.csv$/i.test(name)) continue;
    const localNameLen = buf.readUInt16LE(localOff + 26);
    const localExtraLen = buf.readUInt16LE(localOff + 28);
    const start = localOff + 30 + localNameLen + localExtraLen;
    const data = buf.slice(start, start + compSize);
    if (method === 0) return data.toString("utf8");
    if (method === 8) return zlib.inflateRawSync(data).toString("utf8");
    throw new Error(`HistData zip method ${method} is not supported`);
  }
  throw new Error("HistData zip has no csv file");
}

function pairOf(pair) {
  const p = String(pair || "").trim().toUpperCase();
  if (!/^[A-Z]{6}$/.test(p)) throw new Error(`HistData needs a 6-letter pair, got "${pair}"`);
  return p;
}

function urlForPeriod(pair, year, month) {
  const symbol = pairOf(pair).toLowerCase();
  const page =
    month == null
      ? `${SOURCE_URL}?/ascii/1-minute-bar-quotes/${symbol}/${year}`
      : `${SOURCE_URL}?/ascii/1-minute-bar-quotes/${symbol}/${year}/${String(month).padStart(2, "0")}`;
  return page;
}

/** Download one year or one month from HistData and return its csv text. */
async function downloadCsv(pair, year, month) {
  const asset = pairOf(pair);
  const pageUrl = urlForPeriod(asset, year, month);
  let lastError = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await sleep(1500 * attempt);
    try {
      const pageRes = await fetch(pageUrl, {
        headers: { "User-Agent": USER_AGENT },
        signal: AbortSignal.timeout(30000),
      });
      if (!pageRes.ok) throw new Error(`page HTTP ${pageRes.status}`);
      const html = await pageRes.text();
      const tk = pageToken(html);
      if (!tk) throw new Error("download token not found on page");
      const datemonth = month == null ? String(year) : `${year}${String(month).padStart(2, "0")}`;
      const body = new URLSearchParams({
        tk,
        date: String(year),
        datemonth,
        platform: "ASCII",
        timeframe: "M1",
        fxpair: asset,
      });
      const res = await fetch(SUBMIT_URL, {
        method: "POST",
        headers: {
          "User-Agent": USER_AGENT,
          Referer: pageUrl,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: body.toString(),
        signal: AbortSignal.timeout(90000),
      });
      if (!res.ok) throw new Error(`get.php HTTP ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      return firstCsvFromZip(buf);
    } catch (err) {
      lastError = err;
    }
  }
  throw new Error(
    `HistData ${asset} ${month == null ? year : `${year}-${String(month).padStart(2, "0")}`}: ${lastError && lastError.message}`
  );
}

/** Parse HistData M1 csv text into 15m UTC bars, with the hold-out cut. */
function csvTo15m(csvText, cutMs) {
  const byBucket = new Map();
  let rows = 0;
  let skipped = 0;
  for (const rawLine of String(csvText || "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const p = line.split(";");
    if (p.length < 5 || !/^\d{8} \d{6}$/.test(p[0])) {
      skipped += 1;
      continue;
    }
    const s = p[0];
    const o = Number(p[1]);
    const h = Number(p[2]);
    const l = Number(p[3]);
    const c = Number(p[4]);
    if (![o, h, l, c].every(Number.isFinite) || !(h >= l)) {
      skipped += 1;
      continue;
    }
    const t = newYorkToUtcMs(
      Number(s.slice(0, 4)),
      Number(s.slice(4, 6)) - 1,
      Number(s.slice(6, 8)),
      Number(s.slice(9, 11)),
      Number(s.slice(11, 13)),
      Number(s.slice(13, 15))
    );
    if (Number.isFinite(cutMs) && t >= cutMs) continue;
    rows += 1;
    const bucket = Math.floor(t / BAR_MS) * BAR_MS;
    const cur = byBucket.get(bucket);
    if (!cur) {
      byBucket.set(bucket, { t: bucket, o, h, l, c, v: 0 });
    } else {
      if (h > cur.h) cur.h = h;
      if (l < cur.l) cur.l = l;
      cur.c = c;
    }
  }
  const bars = [...byBucket.values()].sort((a, b) => a.t - b.t);
  return { bars, m1Rows: rows, skipped };
}

function periodKey(pair, year, month, cutMs) {
  const label = month == null ? String(year) : `${year}-${String(month).padStart(2, "0")}`;
  return `histdata|${pairOf(pair)}|15m|${label}|cut=${cutMs}`;
}

/** One period, from the persistent cache when possible. */
async function periodBars(pair, year, month, cutMs) {
  const asset = pairOf(pair);
  const key = periodKey(asset, year, month, cutMs);
  const cached = candlecache.load(key, { ttl: -1 });
  if (cached && Array.isArray(cached.bars) && cached.bars.length) {
    return { bars: cached.bars, cached: true, m1Rows: cached.m1Rows || null };
  }
  const csv = await downloadCsv(asset, year, month);
  const parsed = csvTo15m(csv, cutMs);
  if (!parsed.bars.length) {
    throw new Error(`HistData ${asset} ${year}${month == null ? "" : "-" + month} returned no bars`);
  }
  candlecache.save(key, { bars: parsed.bars, m1Rows: parsed.m1Rows, skipped: parsed.skipped });
  return { bars: parsed.bars, cached: false, m1Rows: parsed.m1Rows, skipped: parsed.skipped };
}

/**
 * HistData 15m bars for one pair (default 2010-2025 yearly files), sorted,
 * unique, cut before the sealed hold-out.
 */
async function getHistData15m(pair, opts = {}) {
  const asset = pairOf(pair);
  const cutMs = Number.isFinite(Number(opts.cutMs))
    ? Number(opts.cutMs)
    : candlecache.holdoutCutMs() || HOLD_CUT_MS;
  const years = Array.isArray(opts.years) ? opts.years : DEFAULT_YEARS;
  const months2026 = Array.isArray(opts.months2026) ? opts.months2026 : DEFAULT_2026_MONTHS;
  const yearsTag = `${years[0]}-${years[years.length - 1]}`;
  const cacheKey = `histdata|${asset}|15m|${yearsTag}|cut=${cutMs}`;
  const cached = candlecache.load(cacheKey, { ttl: -1 });
  if (cached && Array.isArray(cached.bars) && cached.bars.length) {
    return {
      bars: cached.bars,
      source: "histdata",
      pair: asset,
      years: yearsTag,
      months2026,
      cached: true,
      stats: cached.stats || null,
    };
  }

  const byTime = new Map();
  const periods = [];
  let m1Rows = 0;
  for (const year of years) {
    const got = await periodBars(asset, year, null, cutMs);
    for (const b of got.bars) byTime.set(b.t, b);
    m1Rows += got.m1Rows || 0;
    periods.push({ period: String(year), bars: got.bars.length, cached: got.cached });
  }
  for (const month of months2026) {
    const got = await periodBars(asset, 2026, month, cutMs);
    for (const b of got.bars) byTime.set(b.t, b);
    m1Rows += got.m1Rows || 0;
    periods.push({ period: `2026-${String(month).padStart(2, "0")}`, bars: got.bars.length, cached: got.cached });
  }
  const bars = [...byTime.values()].sort((a, b) => a.t - b.t);
  const stats = {
    source: `HistData.com ASCII ${asset} 1-minute bid bars`,
    timezone: "New York local clock (EST UTC-5 winter, EDT UTC-4 summer)",
    m1Rows,
    bars: bars.length,
    firstBar: bars.length ? bars[0].t : null,
    lastBar: bars.length ? bars[bars.length - 1].t : null,
    periods,
  };
  candlecache.save(cacheKey, { bars, stats });
  return {
    bars,
    source: "histdata",
    pair: asset,
    years: yearsTag,
    months2026,
    cached: false,
    stats,
  };
}

/**
 * HistData XAUUSD 15m bars for 2010-2025 (16 yearly files), sorted, unique,
 * cut before the hold-out.
 */
async function getHistDataXauusd15m(opts = {}) {
  return getHistData15m(XAUUSD, opts);
}

/**
 * Stitch the older HistData bars with the current feed's recent bars.
 * The current feed (Deriv) wins when both have the same bar timestamp; the
 * older feed fills earlier history and any timestamp the current feed lacks.
 * No duplicate timestamps are kept and every bar is cut before the hold-out.
 */
function stitchXauusdBars(recentBars, olderBars, cutMs) {
  const recent = Array.isArray(recentBars) ? recentBars : [];
  const older = Array.isArray(olderBars) ? olderBars : [];
  const recentByTime = new Map();
  for (const b of recent) {
    const t = Number(b && b.t);
    if (!Number.isFinite(t)) continue;
    if (Number.isFinite(cutMs) && t >= cutMs) continue;
    recentByTime.set(t, b);
  }
  const olderByTime = new Map();
  for (const b of older) {
    const t = Number(b && b.t);
    if (!Number.isFinite(t)) continue;
    if (Number.isFinite(cutMs) && t >= cutMs) continue;
    olderByTime.set(t, b);
  }
  const recentFirst = recent.length ? Math.min(...[...recentByTime.keys()]) : Infinity;
  const recentLast = recent.length ? Math.max(...[...recentByTime.keys()]) : -Infinity;
  let duplicatesDropped = 0;
  let filledFromOlder = 0;
  let olderBeforeRecent = 0;
  const merged = new Map();
  for (const [t, b] of olderByTime) {
    if (recentByTime.has(t)) {
      duplicatesDropped += 1;
      continue;
    }
    if (t >= recentFirst && t <= recentLast) filledFromOlder += 1;
    else if (t < recentFirst) olderBeforeRecent += 1;
    merged.set(t, b);
  }
  for (const [t, b] of recentByTime) {
    if (merged.has(t)) duplicatesDropped += 0;
    merged.set(t, b);
  }
  const bars = [...merged.values()].sort((a, b) => a.t - b.t);
  if (Number.isFinite(cutMs)) {
    const bad = bars.filter((b) => Number(b.t) >= cutMs);
    if (bad.length) throw new Error("hold-out cut failed in stitched XAUUSD series");
  }
  return {
    bars,
    stats: {
      recentBars: recentByTime.size,
      olderBars: olderByTime.size,
      duplicatesDropped,
      filledFromOlder,
      olderBeforeRecent,
      finalBars: bars.length,
      firstBar: bars.length ? bars[0].t : null,
      lastBar: bars.length ? bars[bars.length - 1].t : null,
    },
  };
}

module.exports = {
  XAUUSD,
  DEFAULT_YEARS,
  DEFAULT_2026_MONTHS,
  EXTENDED_YEARS_TAG,
  HOLD_CUT_MS,
  BAR_MS,
  newYorkToUtcMs,
  csvTo15m,
  getHistData15m,
  getHistDataXauusd15m,
  stitchXauusdBars,
};
