/**
 * Gold macro panel data (read-only).
 *
 * Free, key-less public sources only:
 *   - FRED CSV graph endpoint: DFII10 (10-year real yield), VIXCLS (VIX)
 *   - Yahoo Finance chart endpoint: GC=F (gold futures), DX-Y.NYB (dollar index)
 *   - CFTC Public Reporting (Socrata): 72hh-3qpy (disaggregated COT, gold),
 *     managed-money long/short and total open interest
 *
 * Nothing here touches settings, rules, orders, the lab, the journal or the
 * hold-out. If a source fails or answers with too little history, its item is
 * reported as available:false and the panel shows "no data". A number is never
 * filled in or carried forward to hide a failed fetch.
 */

const CACHE_TTL_MS = 30 * 60 * 1000;
const ERROR_RETRY_MS = 5 * 60 * 1000;
const FETCH_TIMEOUT_MS = 15000;
const MIN_DAILY_POINTS = 60;
const MIN_COT_POINTS = 20;

const SOURCES = [
  { id: "fred", label: "FRED", url: "https://fred.stlouisfed.org/graph/fredgraph.csv" },
  { id: "yahoo", label: "Yahoo Finance", url: "https://query1.finance.yahoo.com/v8/finance/chart" },
  { id: "cftc", label: "CFTC Public Reporting", url: "https://publicreporting.cftc.gov/resource/72hh-3qpy.csv" },
];

const cache = new Map();

function log(...args) {
  console.log(new Date().toISOString(), "[macro]", ...args);
}

function todayKey() {
  return new Date().toISOString().slice(0, 10);
}

/**
 * Cache one source result. Success is held for 30 minutes. A failure is held
 * for 5 minutes and returns null, so a broken feed is not hammered and the
 * caller must show "no data" instead of using stale numbers.
 */
async function cached(key, fn) {
  const hit = cache.get(key);
  const now = Date.now();
  if (hit && now - hit.at < (hit.ok ? CACHE_TTL_MS : ERROR_RETRY_MS)) {
    return hit.ok ? hit.data : null;
  }
  try {
    const data = await fn();
    if (data == null) throw new Error("empty result");
    cache.set(key, { at: now, ok: true, data });
    return data;
  } catch (err) {
    log(`${key}: no data — ${err.message}`);
    cache.set(key, { at: now, ok: false, data: null, error: err.message });
    return null;
  }
}

async function fetchText(url) {
  const res = await fetch(url, {
    headers: { "User-Agent": "Mozilla/5.0 (compatible; ZoneWatch/1.0)" },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          quoted = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n") {
      row.push(field);
      field = "";
      rows.push(row);
      row = [];
    } else if (ch !== "\r") {
      field += ch;
    }
  }
  if (field.length || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.length && r.some((x) => x.trim() !== ""));
}

function fetchFredSeries(id) {
  return cached(`fred:${id}`, async () => {
    const text = await fetchText(`https://fred.stlouisfed.org/graph/fredgraph.csv?id=${encodeURIComponent(id)}`);
    const rows = parseCsv(text);
    if (rows.length < 3) throw new Error("FRED CSV too short");
    const out = [];
    for (let i = 1; i < rows.length; i++) {
      const date = String(rows[i][0] || "").trim();
      const raw = String(rows[i][1] == null ? "" : rows[i][1]).trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !raw || raw === ".") continue;
      const value = Number(raw);
      if (!Number.isFinite(value)) continue;
      out.push({ date, value });
    }
    if (!out.length) throw new Error("FRED CSV has no usable rows");
    out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    return out;
  });
}

function fetchYahooSeries(symbol, range = "1y") {
  return cached(`yahoo:${symbol}:${range}`, async () => {
    const url =
      `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}` +
      `?range=${encodeURIComponent(range)}&interval=1d`;
    const text = await fetchText(url);
    const json = JSON.parse(text);
    const result = json && json.chart && json.chart.result && json.chart.result[0];
    if (!result) throw new Error("Yahoo returned no chart result");
    const stamps = result.timestamp || [];
    const closes =
      (result.indicators && result.indicators.quote && result.indicators.quote[0] &&
        result.indicators.quote[0].close) ||
      [];
    const out = [];
    for (let i = 0; i < stamps.length; i++) {
      const close = Number(closes[i]);
      const t = Number(stamps[i]);
      // Drop missing and obviously bad prints (Yahoo sometimes returns a zero).
      if (!Number.isFinite(close) || !(close > 0) || !Number.isFinite(t)) continue;
      const date = new Date(t * 1000).toISOString().slice(0, 10);
      out.push({ date, value: close });
    }
    if (out.length < 10) throw new Error("Yahoo series too short");
    out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    return out;
  });
}

function fetchGoldCot() {
  return cached("cftc:gold-disaggregated", async () => {
    const where = encodeURIComponent("market_and_exchange_names='GOLD - COMMODITY EXCHANGE INC.'");
    const url =
      "https://publicreporting.cftc.gov/resource/72hh-3qpy.csv" +
      `?$limit=60&$order=${encodeURIComponent("report_date_as_yyyy_mm_dd DESC")}&$where=${where}`;
    const text = await fetchText(url);
    const rows = parseCsv(text);
    if (rows.length < 3) throw new Error("CFTC CSV too short");
    const head = rows[0].map((h) => String(h).trim());
    const idx = (name) => head.indexOf(name);
    const iDate = idx("report_date_as_yyyy_mm_dd");
    const iLong = idx("m_money_positions_long_all");
    const iShort = idx("m_money_positions_short_all");
    const iOi = idx("open_interest_all");
    if (iDate < 0 || iLong < 0 || iShort < 0 || iOi < 0) {
      throw new Error("CFTC CSV missing expected columns");
    }
    const out = [];
    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      const date = String(r[iDate] || "").slice(0, 10);
      const long = Number(r[iLong]);
      const short = Number(r[iShort]);
      const oi = Number(r[iOi]);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
      if (![long, short, oi].every(Number.isFinite)) continue;
      out.push({ date, netLong: long - short, openInterest: oi });
    }
    if (out.length < 5) throw new Error("CFTC CSV has too few gold reports");
    // API returns newest first.
    out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    return out;
  });
}

function roundTo(value, decimals) {
  const f = 10 ** decimals;
  return Math.round(value * f) / f;
}

function signed(value, decimals = 2) {
  const n = roundTo(value, decimals);
  return `${n > 0 ? "+" : ""}${n.toFixed(decimals)}`;
}

function dailyWindow(series, days = 365) {
  if (!series || !series.length) return [];
  const latest = series[series.length - 1].date;
  const cutoff = new Date(`${latest}T00:00:00Z`);
  cutoff.setUTCDate(cutoff.getUTCDate() - days);
  const cutoffStr = cutoff.toISOString().slice(0, 10);
  const window = series.filter((p) => p.date >= cutoffStr && p.date <= latest);
  return window.length >= MIN_DAILY_POINTS ? window : [];
}

function weekAgo(series) {
  if (!series || series.length < 3) return null;
  const latest = series[series.length - 1];
  const target = new Date(`${latest.date}T00:00:00Z`);
  target.setUTCDate(target.getUTCDate() - 7);
  const targetStr = target.toISOString().slice(0, 10);
  let prior = null;
  for (const p of series) {
    if (p.date <= targetStr) prior = p;
    else break;
  }
  if (!prior) prior = series[0];
  if (prior === latest) return null;
  return prior;
}

function rangePosition(values, value) {
  const finite = values.filter((v) => Number.isFinite(v));
  if (finite.length < 2) return null;
  const low = Math.min(...finite);
  const high = Math.max(...finite);
  if (!(high > low)) return null;
  const pos = ((value - low) / (high - low)) * 100;
  return {
    position: Math.round(Math.max(0, Math.min(100, pos))),
    low,
    high,
  };
}

/**
 * Split gold's latest daily move into a real-yield part, a dollar part and a
 * remainder ("other"), using a two-factor regression fitted on the prior year
 * of common dates. Contributions are in percentage points of gold's move and
 * add up to gold's actual move. Only common dates are used so a lagging series
 * cannot be matched to the wrong day.
 */
function splitGoldMove(goldSeries, yieldSeries, dollarSeries) {
  if (!goldSeries || !yieldSeries || !dollarSeries) {
    return { available: false, reason: "not enough data" };
  }
  const yMap = new Map(yieldSeries.map((p) => [p.date, p.value]));
  const dMap = new Map(dollarSeries.map((p) => [p.date, p.value]));
  const common = [];
  for (const g of goldSeries) {
    if (!yMap.has(g.date) || !dMap.has(g.date)) continue;
    common.push({ date: g.date, g: g.value, y: yMap.get(g.date), d: dMap.get(g.date) });
  }
  common.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  if (common.length < 120) return { available: false, reason: "not enough common dates" };

  const last = common.length - 1;
  const latest = common[last];
  const prev = common[last - 1];

  // Observations before the latest day, up to one year of changes.
  const start = Math.max(1, last - 252);
  const obs = [];
  for (let i = start; i < last; i++) {
    const a = common[i - 1];
    const b = common[i];
    if (!(a.g > 0) || !(a.d > 0)) continue;
    obs.push({
      rg: b.g / a.g - 1,
      dy: b.y - a.y,
      rd: b.d / a.d - 1,
    });
  }
  if (obs.length < 60) return { available: false, reason: "not enough history" };

  // OLS with intercept: rg = a + by*dy + bd*rd.
  let n = obs.length;
  let sy = 0;
  let sx1 = 0;
  let sx2 = 0;
  let sxx11 = 0;
  let sxx12 = 0;
  let sxx22 = 0;
  let sxy1 = 0;
  let sxy2 = 0;
  for (const o of obs) {
    sy += o.rg;
    sx1 += o.dy;
    sx2 += o.rd;
    sxx11 += o.dy * o.dy;
    sxx12 += o.dy * o.rd;
    sxx22 += o.rd * o.rd;
    sxy1 += o.dy * o.rg;
    sxy2 += o.rd * o.rg;
  }
  const mY = sy / n;
  const m1 = sx1 / n;
  const m2 = sx2 / n;
  const c11 = sxx11 - n * m1 * m1;
  const c12 = sxx12 - n * m1 * m2;
  const c22 = sxx22 - n * m2 * m2;
  const b1num = sxy1 - n * m1 * mY;
  const b2num = sxy2 - n * m2 * mY;
  const det = c11 * c22 - c12 * c12;
  if (!(Math.abs(det) > 1e-18)) return { available: false, reason: "cannot fit model" };
  const by = (b1num * c22 - b2num * c12) / det;
  const bd = (b2num * c11 - b1num * c12) / det;
  if (!Number.isFinite(by) || !Number.isFinite(bd)) {
    return { available: false, reason: "cannot fit model" };
  }

  const todayGold = latest.g / prev.g - 1;
  const todayDy = latest.y - prev.y;
  const todayDollar = latest.d / prev.d - 1;

  const yieldPp = by * todayDy * 100;
  const dollarPp = bd * todayDollar * 100;
  const goldPct = todayGold * 100;
  const otherPp = goldPct - yieldPp - dollarPp;

  const parts = [
    { id: "realYield", label: "US 10-year real yield", pp: roundTo(yieldPp, 3) },
    { id: "dollar", label: "Dollar index", pp: roundTo(dollarPp, 3) },
    { id: "other", label: "Other factors", pp: roundTo(otherPp, 3) },
  ];
  const largest = parts
    .slice()
    .sort((a, b) => Math.abs(b.pp) - Math.abs(a.pp))[0];
  const sentence =
    Math.abs(goldPct) < 0.05
      ? `Gold barely moved on ${latest.date}.`
      : `${largest.label === "Other factors" ? "Other factors" : "The " + largest.label.toLowerCase()} did most of the work in gold's move on ${latest.date}.`;

  return {
    available: true,
    date: latest.date,
    goldPct: roundTo(goldPct, 3),
    parts,
    largest: largest.id,
    sentence,
    otherPct: roundTo(goldPct, 3),
    model: { observations: obs.length, yieldBeta: roundTo(by * 100, 3), dollarBeta: roundTo(bd, 3) },
  };
}

function dailyThermometer({ id, label, series, format, source, explain, asOfNote }) {
  if (!series || series.length < 2) {
    return { id, label, available: false, reason: "no data", source, explain };
  }
  const window = dailyWindow(series, 365);
  if (!window.length) {
    return { id, label, available: false, reason: "no data", source, explain };
  }
  const latest = series[series.length - 1];
  const prior = weekAgo(series);
  if (!prior) {
    return { id, label, available: false, reason: "no data", source, explain };
  }
  const range = rangePosition(
    window.map((p) => p.value),
    latest.value
  );
  if (!range) {
    return { id, label, available: false, reason: "no data", source, explain };
  }
  const change = latest.value - prior.value;
  return {
    id,
    label,
    available: true,
    value: roundTo(latest.value, 4),
    valueText: format(latest.value),
    weekChange: roundTo(change, 4),
    weekChangeText: signed(change, 2),
    position: range.position,
    low: roundTo(range.low, 4),
    high: roundTo(range.high, 4),
    lowText: format(range.low),
    highText: format(range.high),
    asOf: latest.date,
    asOfNote: asOfNote || null,
    source,
    explain,
  };
}

function cotThermometer({ id, label, reports, pick, format, source, explain }) {
  if (!reports || reports.length < 2) {
    return { id, label, available: false, reason: "no data", source, explain };
  }
  const recent = reports.slice(-53);
  const series = recent.map((r) => ({ date: r.date, value: pick(r) }));
  const window = series.length >= MIN_COT_POINTS ? series : reports;
  if (window.length < 2) {
    return { id, label, available: false, reason: "no data", source, explain };
  }
  const latest = series[series.length - 1];
  const prior = series[series.length - 2];
  const range = rangePosition(
    window.map((p) => p.value),
    latest.value
  );
  if (!range) {
    return { id, label, available: false, reason: "no data", source, explain };
  }
  const change = latest.value - prior.value;
  return {
    id,
    label,
    available: true,
    value: latest.value,
    valueText: format(latest.value),
    weekChange: change,
    weekChangeText: signed(change, 0),
    position: range.position,
    low: range.low,
    high: range.high,
    lowText: format(range.low),
    highText: format(range.high),
    asOf: latest.date,
    asOfNote: "CFTC report date (usually Tuesday, published Friday)",
    source,
    explain,
  };
}

function fmtNumber(value, decimals) {
  return Number(value).toLocaleString("en-US", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

function fmtContracts(value) {
  const n = Number(value);
  const sign = n > 0 ? "+" : "";
  return `${sign}${Math.round(n).toLocaleString("en-US")}`;
}

async function getMacro() {
  const [goldSeries, yieldSeries, dollarSeries, vixSeries, cot] = await Promise.all([
    cached(`yahoo:GC=F:1y`, () => fetchYahooSeries("GC=F", "1y")),
    fetchFredSeries("DFII10"),
    cached(`yahoo:DX-Y.NYB:1y`, () => fetchYahooSeries("DX-Y.NYB", "1y")),
    fetchFredSeries("VIXCLS"),
    fetchGoldCot(),
  ]);

  const goldMove = splitGoldMove(goldSeries, yieldSeries, dollarSeries);

  const thermometers = [
    dailyThermometer({
      id: "realYield",
      label: "US 10-year real yield",
      series: yieldSeries,
      format: (v) => `${fmtNumber(v, 2)}%`,
      source: "FRED · DFII10",
      explain:
        "The interest rate you get on a 10-year US bond after expected inflation. Higher real yields make gold cost more to hold, so they often pull gold down.",
    }),
    dailyThermometer({
      id: "dollar",
      label: "Dollar index",
      series: dollarSeries,
      format: (v) => fmtNumber(v, 2),
      source: "Yahoo Finance · DX-Y.NYB",
      explain:
        "How strong the US dollar is against a basket of other currencies. Gold is priced in dollars, so a stronger dollar usually makes gold more expensive for buyers abroad.",
    }),
    dailyThermometer({
      id: "vix",
      label: "VIX",
      series: vixSeries,
      format: (v) => fmtNumber(v, 2),
      source: "FRED · VIXCLS",
      explain:
        "The stock market's fear gauge. High readings mean investors expect big swings and often buy gold as a safe place; low readings mean markets feel calm.",
    }),
    cotThermometer({
      id: "managedMoney",
      label: "CFTC managed-money net long gold",
      reports: cot,
      pick: (r) => r.netLong,
      format: (v) => fmtContracts(v),
      source: "CFTC · disaggregated COT, gold",
      explain:
        "How many more gold futures hedge funds and CTAs hold long than short. Very high readings show crowded optimism; very low readings show heavy pessimism.",
    }),
    cotThermometer({
      id: "openInterest",
      label: "Gold open interest",
      reports: cot,
      pick: (r) => r.openInterest,
      format: (v) => Math.round(v).toLocaleString("en-US"),
      source: "CFTC · disaggregated COT, gold",
      explain:
        "The number of gold futures contracts still open. Rising open interest means new money is entering the market; falling open interest means positions are being closed.",
    }),
  ];

  return {
    ok: true,
    checkedAt: new Date().toISOString(),
    cacheTtlMs: CACHE_TTL_MS,
    dayKey: todayKey(),
    sources: SOURCES,
    goldMove,
    thermometers,
    note: "Free public data, cached for 30 minutes. Attribution is a simple one-year regression of daily gold moves on the 10-year real yield and the dollar index; it describes co-movement, not cause. Data edits on the source side can change historical values.",
  };
}

module.exports = { getMacro, splitGoldMove, CACHE_TTL_MS };
