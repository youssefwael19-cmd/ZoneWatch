#!/usr/bin/env node
/**
 * Fair AI race on old XAUUSD 15m candles.
 *
 * Two Groq models get identical windows of old candles, the same fixed rules
 * and the same scoring as a normal round. The race is separate from v1 and
 * never reads the sealed hold-out.
 *
 * Uses the same key as the in-app assistant: the saved AI key, or AI_API_KEY
 * from the server environment. GROQ_API_KEY is still accepted as a fallback,
 * but a separate project key is not needed. The key value is never logged.
 *
 *   node scripts/ai-race-gold.js
 * Optional:
 *   --dry-run  checks data, points and prompts without calling the API.
 *   --out PATH writes the result JSON somewhere else.
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const ROOT = path.resolve(__dirname, "..");
const DEF_PATH = path.join(__dirname, "rounds", "ai-race-gold.json");

function hashOf(obj) {
  return crypto.createHash("sha256").update(JSON.stringify(obj)).digest("hex");
}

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

function atrSeries(bars, period) {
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

function loadData(def) {
  const cutMs = Date.parse(def.holdoutCut);
  const raw = JSON.parse(fs.readFileSync(path.join(ROOT, def.data), "utf-8"));
  const bars = (raw.bars || [])
    .filter((b) => Number.isFinite(Number(b.t)) && Number(b.t) < cutMs)
    .map((b) => ({ t: Number(b.t), o: Number(b.o), h: Number(b.h), l: Number(b.l), c: Number(b.c) }))
    .filter((b) => [b.o, b.h, b.l, b.c].every(Number.isFinite))
    .sort((a, b) => a.t - b.t);
  return bars;
}

function buildPoints(bars, def) {
  const first = def.warmupBars + def.windowBars;
  const last = bars.length - def.rules.maxHoldBars - 2;
  const span = Math.max(1, last - first);
  const points = [];
  for (let n = 0; n < def.decisionPoints; n++) {
    const i = Math.round(first + (span * (n + 0.5)) / def.decisionPoints);
    const clamped = Math.max(first, Math.min(last, i));
    points.push({ id: n, i: clamped, at: bars[clamped].t });
  }
  return points;
}

function windowFor(bars, point, def) {
  const start = point.i - def.windowBars + 1;
  return bars.slice(start, point.i + 1).map((b, idx) => ({
    n: idx + 1,
    t: new Date(b.t).toISOString(),
    o: round(b.o, 2),
    h: round(b.h, 2),
    l: round(b.l, 2),
    c: round(b.c, 2),
  }));
}

function buildPrompt(def, batch, bars) {
  const system =
    "You are one trader in a fair, pre-registered research race. " +
    "You see only old XAUUSD 15m candles and fixed rules. Do not guess future prices. " +
    "For each window choose exactly one: BUY, SELL or NO TRADE. " +
    "Entry is the next bar open. Stop is max(1.5 x ATR14, 4 x spread 0.22). Target is 2R. " +
    "A 7-day time exit applies. Only choose BUY or SELL when the window gives a clear reason. " +
    "Reply with strict JSON only, no markdown, in this exact shape: " +
    '{"decisions":[{"id":0,"decision":"BUY"}]}';
  const user =
    `There are ${batch.length} windows. Each window has ${def.windowBars} closed 15m bars (oldest to newest). ` +
    "Decide for every id in order.\n" +
    JSON.stringify(
      batch.map((b) => ({
        id: b.id,
        bars: b.bars.map((x) => [x.t, x.o, x.h, x.l, x.c]),
      }))
    );
  return [
    { role: "system", content: system },
    { role: "user", content: user },
  ];
}

function parseDecisions(text, ids) {
  const cleaned = String(text || "")
    .replace(/```json/gi, "")
    .replace(/```/g, "")
    .trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  let parsed = null;
  if (start >= 0 && end > start) {
    try {
      parsed = JSON.parse(cleaned.slice(start, end + 1));
    } catch {}
  }
  const raw = Array.isArray(parsed && parsed.decisions)
    ? parsed.decisions
    : Array.isArray(parsed)
      ? parsed
      : [];
  const byId = new Map();
  for (const row of raw) {
    const id = Number(row && row.id);
    const decision = String((row && row.decision) || "").toUpperCase().trim();
    if (!Number.isFinite(id)) continue;
    byId.set(id, ["BUY", "SELL", "NO TRADE"].includes(decision) ? decision : "NO TRADE");
  }
  return ids.map((id) => ({ id, decision: byId.get(id) || "NO TRADE" }));
}

async function callGroq({ baseUrl, key, model, messages, temperature, maxTokens }) {
  let lastErr;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const res = await fetch(`${baseUrl.replace(/\/$/, "")}/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
        body: JSON.stringify({
          model,
          messages,
          temperature,
          max_tokens: maxTokens,
          response_format: { type: "json_object" },
        }),
        signal: AbortSignal.timeout(90000),
      });
      if (!res.ok) {
        const body = await res.text().catch(() => "");
        const err = new Error(`model ${model} responded ${res.status}: ${body.slice(0, 240)}`);
        err.status = res.status;
        if (res.status === 429 || res.status === 503) {
          const after = Number(res.headers.get("retry-after"));
          err.retryAfterMs = Number.isFinite(after) && after > 0 ? Math.min(after * 1000, 65000) : 8000;
          throw err;
        }
        throw Object.assign(err, { fatal: true });
      }
      const data = await res.json();
      const content = data && data.choices && data.choices[0] && data.choices[0].message
        ? data.choices[0].message.content
        : "";
      return String(content || "");
    } catch (err) {
      lastErr = err;
      if (err.fatal || attempt === 3) break;
      await new Promise((r) => setTimeout(r, err.retryAfterMs || 3000));
    }
  }
  throw lastErr;
}

function scoreDecisions(bars, points, decisions, def) {
  const atr = atrSeries(bars, def.rules.atrBars);
  const costs = def.costs;
  const spreadFloor = costs.spread * def.rules.minStopSpreads;
  const trades = [];
  for (const point of points) {
    const choice = decisions.get(point.id) || "NO TRADE";
    if (choice !== "BUY" && choice !== "SELL") continue;
    const next = bars[point.i + 1];
    if (!next && !(point.i + 1 < bars.length)) continue;
    const a = atr[point.i];
    if (!(a > 0)) continue;
    const entry = next.o;
    const risk = Math.max(a * def.rules.stopAtr, spreadFloor);
    if (!(risk > 0)) continue;
    const buy = choice === "BUY";
    const stop = buy ? entry - risk : entry + risk;
    const target = buy ? entry + risk * def.rules.targetR : entry - risk * def.rules.targetR;
    const half = costs.spread / 2;
    const slip = Math.min(costs.slippage, risk * 0.25);
    const entryFill = buy ? entry + half + slip : entry - half - slip;
    const end = Math.min(point.i + def.rules.maxHoldBars, bars.length - 1);
    let outcome = "expire";
    let exitFill = null;
    let grossR = null;
    for (let j = point.i + 1; j <= end; j++) {
      const b = bars[j];
      const hitStop = buy ? b.l <= stop : b.h >= stop;
      const hitTarget = buy ? b.h >= target : b.l <= target;
      if (hitStop) {
        const gapped = buy ? b.o <= stop : b.o >= stop;
        const base = gapped ? b.o : stop;
        exitFill = buy ? base - half - (gapped ? 0 : slip) : base + half + (gapped ? 0 : slip);
        outcome = "loss";
        grossR = (buy ? base - entry : entry - base) / risk;
        break;
      }
      if (hitTarget) {
        exitFill = buy ? target - half : target + half;
        outcome = "win";
        grossR = def.rules.targetR;
        break;
      }
    }
    if (exitFill == null) {
      const last = bars[end];
      exitFill = buy ? last.c - half : last.c + half;
      grossR = (buy ? last.c - entry : entry - last.c) / risk;
    }
    const r = Number(((buy ? exitFill - entryFill : entryFill - exitFill) / risk).toFixed(3));
    const t = {
      id: point.id,
      side: choice,
      pointIndex: point.i,
      entryAt: bars[point.i + 1].t,
      riskSpreads: round(risk / costs.spread, 1),
      outcome,
      r,
      grossR: Number(grossR.toFixed(3)),
    };
    trades.push(t);
  }
  // Three chronological blocks over the full sampled decision range.
  const first = points[0].i;
  const last = points[points.length - 1].i;
  const span = Math.max(1, last - first);
  for (const t of trades) {
    t.block = Math.min(2, Math.max(0, Math.floor(((t.pointIndex - first) / span) * 3)));
  }
  const net = trades.map((t) => t.r);
  const closed = trades.filter((t) => t.outcome === "win" || t.outcome === "loss");
  const wins = closed.filter((t) => t.outcome === "win").length;
  const expectancy = trades.length ? round(mean(net), 4) : null;
  const t = tStat(net);
  const blocks = [0, 1, 2].map((block) => {
    const rows = trades.filter((x) => x.block === block);
    return {
      block: block + 1,
      n: rows.length,
      expectancy: rows.length ? round(mean(rows.map((x) => x.r)), 3) : null,
    };
  });
  const positiveBlocks = blocks.filter((b) => b.expectancy != null && b.expectancy > 0).length;
  const reasons = [];
  if (trades.length < def.gate.minTrades) reasons.push(`trades ${trades.length} < ${def.gate.minTrades}`);
  if (expectancy == null || expectancy <= def.gate.minExpectancyR)
    reasons.push(`expectancy ${expectancy}R <= ${def.gate.minExpectancyR}R`);
  if (t == null || t < def.gate.minTStat) reasons.push(`t ${t ?? "n/a"} < ${def.gate.minTStat}`);
  if (positiveBlocks < def.gate.minPositiveBlocks)
    reasons.push(`positive blocks ${positiveBlocks} < ${def.gate.minPositiveBlocks}`);
  return {
    decisions: decisions.size,
    tradesTaken: trades.length,
    wins,
    losses: closed.length - wins,
    expired: trades.filter((x) => x.outcome === "expire" || x.outcome === "expired" || x.outcome === "close").length,
    winrate: closed.length ? round((wins / closed.length) * 100, 1) : null,
    expectancyR: expectancy,
    totalR: round(net.reduce((a, b) => a + b, 0), 2),
    tStat: t,
    blocks,
    positiveBlocks,
    pass: reasons.length === 0,
    failReasons: reasons,
    verdict: reasons.length === 0
      ? `PASS: ${trades.length} trades, ${expectancy}R net, t ${t}, ${positiveBlocks}/3 blocks positive`
      : `FAIL: ${reasons.join("; ")}`,
    trades,
  };
}

/** Hide the key if a provider error ever repeats it. */
function redact(text, key) {
  const value = String(text == null ? "" : text);
  return key ? value.split(String(key)).join("[redacted]") : value;
}

/** Same credential order as the in-app assistant: saved key, then AI_API_KEY in the server env. */
function resolveCredentials() {
  let saved = { apiKey: "", baseUrl: "", model: "" };
  try {
    saved = require("../server/settings").getAiConfig() || saved;
  } catch {}
  const envKey = process.env.AI_API_KEY || process.env.GROQ_API_KEY || "";
  const key = saved.apiKey || envKey;
  const source = saved.apiKey
    ? "app"
    : process.env.AI_API_KEY
      ? "AI_API_KEY"
      : process.env.GROQ_API_KEY
        ? "GROQ_API_KEY"
        : "none";
  const baseUrl = (
    process.env.GROQ_BASE_URL ||
    (saved.apiKey ? saved.baseUrl : "") ||
    process.env.AI_BASE_URL ||
    saved.baseUrl ||
    "https://api.groq.com/openai/v1"
  ).replace(/\/$/, "");
  return { key, baseUrl, source };
}

/**
 * Run the pre-registered race with a caller-supplied credential. Used by the
 * CLI and by the in-app route, so both take the app key from the server env.
 * The key is never written to the output or to the log lines.
 */
async function runRace({ key, baseUrl, outPath = null, log = console.log } = {}) {
  const safeLog = (line) => log(redact(line, key));
  const def = JSON.parse(fs.readFileSync(DEF_PATH, "utf-8"));
  const hash = hashOf(def);
  const recordPath = DEF_PATH.replace(/\.json$/i, "") + ".preregistration.json";
  if (fs.existsSync(recordPath)) {
    const old = JSON.parse(fs.readFileSync(recordPath, "utf-8"));
    if (old.definitionHash !== hash) throw new Error("AI race definition changed after registration");
  } else {
    fs.writeFileSync(
      recordPath,
      JSON.stringify(
        {
          type: "zonewatch-ai-race-preregistration",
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

  if (!key) {
    throw new Error(
      "No AI key configured. Set AI_API_KEY in the server environment (the same key the in-app assistant uses). " +
        "Nothing was sent and no key was written down."
    );
  }
  const url = (baseUrl || "https://api.groq.com/openai/v1").replace(/\/$/, "");
  const bars = loadData(def);
  const points = buildPoints(bars, def);
  const windows = points.map((p) => ({ ...p, bars: windowFor(bars, p, def) }));
  safeLog(`Loaded ${bars.length} old bars, ${points.length} decision points, ${def.windowBars}-bar windows.`);
  const modelResults = {};

  for (const model of def.models) {
    const decisions = new Map();
    const raw = [];
    const errors = [];
    for (let start = 0; start < windows.length; start += def.batchSize) {
      const batch = windows.slice(start, start + def.batchSize);
      const messages = buildPrompt(def, batch, bars);
      try {
        const text = await callGroq({
          baseUrl: url,
          key,
          model: model.id,
          messages,
          temperature: def.temperature,
          maxTokens: def.maxOutputTokens,
        });
        const rows = parseDecisions(text, batch.map((b) => b.id));
        for (const row of rows) decisions.set(row.id, row.decision);
        raw.push({ ids: batch.map((b) => b.id), text });
      } catch (err) {
        errors.push({ ids: batch.map((b) => b.id), error: redact(err.message, key) });
        for (const b of batch) decisions.set(b.id, "NO TRADE");
      }
      safeLog(`${model.label}: batch ${Math.floor(start / def.batchSize) + 1}/${Math.ceil(windows.length / def.batchSize)} done.`);
      await new Promise((r) => setTimeout(r, 250));
    }
    const scored = scoreDecisions(bars, points, decisions, def);
    const buys = [...decisions.values()].filter((d) => d === "BUY").length;
    const sells = [...decisions.values()].filter((d) => d === "SELL").length;
    modelResults[model.id] = {
      label: model.label,
      model: model.id,
      buys,
      sells,
      noTrade: decisions.size - buys - sells,
      errors,
      ...scored,
    };
    safeLog(`${model.label}: ${scored.verdict} (BUY ${buys}, SELL ${sells})`);
  }

  const out = {
    round: def.round,
    ranAt: new Date().toISOString(),
    definitionHash: hash,
    holdoutCut: def.holdoutCut,
    barCount: bars.length,
    decisionPoints: points.length,
    liveChanged: false,
    models: modelResults,
  };
  if (outPath) {
    fs.writeFileSync(outPath, JSON.stringify(out, null, 2));
    safeLog(`Wrote ${outPath}`);
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args["dry-run"]) {
    const def = JSON.parse(fs.readFileSync(DEF_PATH, "utf-8"));
    const bars = loadData(def);
    const points = buildPoints(bars, def);
    const windows = points.map((p) => ({ ...p, bars: windowFor(bars, p, def) }));
    console.log(`Loaded ${bars.length} old bars, ${points.length} decision points, ${def.windowBars}-bar windows.`);
    const batch = windows.slice(0, def.batchSize);
    const messages = buildPrompt(def, batch, bars);
    console.log(`Dry run: first batch has ${batch.length} windows, prompt chars ${messages.reduce((n, m) => n + m.content.length, 0)}.`);
    console.log(`First point: ${new Date(points[0].at).toISOString()}, last point: ${new Date(points[points.length - 1].at).toISOString()}.`);
    return;
  }
  const creds = resolveCredentials();
  if (!creds.key) {
    console.error(
      "No AI key found. Set AI_API_KEY in the app environment (the same key the in-app assistant uses) and run again. " +
        "Nothing was sent and no key was written down."
    );
    process.exitCode = 2;
    return;
  }
  await runRace({
    key: creds.key,
    baseUrl: creds.baseUrl,
    outPath: args.out || "/tmp/ai-race-gold.results.json",
    log: console.log,
  });
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  });
}

module.exports = {
  loadData,
  buildPoints,
  windowFor,
  buildPrompt,
  parseDecisions,
  scoreDecisions,
  runRace,
  resolveCredentials,
  redact,
  buildConfig: () => JSON.parse(fs.readFileSync(DEF_PATH, "utf-8")),
};
