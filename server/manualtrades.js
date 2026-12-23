/**
 * Manual trade journal imports from MT5 screenshots.
 *
 * Kept completely separate from the bot's journal (journal.json), signals
 * (signals.json) and the trade-review log (trades.json). Rows live in their
 * own state file, manual-trades.json, and every row carries book:"manual" and
 * a visible "Manual import" label so nothing can be mistaken for a bot signal.
 *
 * Screenshot reading uses the existing Groq key (AI_API_KEY or the saved AI
 * key) with the vision model on Groq's free plan, qwen/qwen3.8-27b. Before any
 * chat call the module asks Groq's /models endpoint what this key can use. If
 * no allowed vision model is on the account, it reports that plainly and does
 * not spend a chat request. Nothing is saved here until the owner confirms.
 */

const fs = require("fs");
const { writeJson } = require("./atomicWrite");
const settings = require("./settings");

const FILE = require("./stateDir").file("manual-trades.json");
const MAX_TRADES = 1000;
const MAX_IMAGES = 6;
const MAX_IMAGE_CHARS = 6 * 1024 * 1024;
const MODELS_TTL_MS = 10 * 60 * 1000;
const CHAT_TIMEOUT_MS = 90000;

// The vision model Groq's docs list under Free Plan Limits (December 2026).
// qwen/qwen3.8-27b accepts up to 3 images per request; we send one image per
// request to stay inside the free tokens-per-minute limit. An environment
// override only adds a model that must also be present on the key's /models.
const FREE_VISION_MODELS = ["qwen/qwen3.8-27b"];
const DEFAULT_VISION_MODEL = FREE_VISION_MODELS[0];

let modelsCache = { at: 0, key: "", ids: null, error: null };

function aiCreds() {
  let saved = { apiKey: "", baseUrl: "" };
  try {
    saved = settings.getAiConfig();
  } catch {}
  const key = saved.apiKey || process.env.AI_API_KEY || "";
  const baseUrl = (saved.baseUrl || process.env.AI_BASE_URL || "https://api.groq.com/openai/v1").replace(/\/$/, "");
  return { key, baseUrl };
}

function wantedModels() {
  const out = [];
  if (process.env.AI_VISION_MODEL) out.push(String(process.env.AI_VISION_MODEL).trim());
  for (const m of FREE_VISION_MODELS) out.push(m);
  return [...new Set(out.filter(Boolean))];
}

async function listAccountModels({ force = false } = {}) {
  const { key, baseUrl } = aiCreds();
  if (!key) {
    const err = new Error("AI_API_KEY is not set on the server.");
    err.code = "no_key";
    throw err;
  }
  const now = Date.now();
  if (!force && modelsCache.ids && modelsCache.key === key && now - modelsCache.at < MODELS_TTL_MS) {
    return modelsCache.ids;
  }
  const res = await fetch(`${baseUrl}/models`, {
    headers: { Authorization: `Bearer ${key}` },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`AI account check responded ${res.status}: ${body.slice(0, 180)}`);
  }
  const data = await res.json();
  const ids = (Array.isArray(data && data.data) ? data.data : [])
    .map((m) => String((m && m.id) || ""))
    .filter(Boolean);
  modelsCache = { at: now, key, ids, error: null };
  return ids;
}

/** Which allowed vision model this key can use right now. */
async function visionStatus({ force = false } = {}) {
  const { key } = aiCreds();
  const wanted = wantedModels();
  if (!key) {
    return {
      ok: true,
      keyConfigured: false,
      available: false,
      model: null,
      wanted,
      reason: "AI_API_KEY is not set on the server, so screenshot import is off.",
    };
  }
  try {
    const ids = await listAccountModels({ force });
    const have = new Set(ids.map((x) => String(x).toLowerCase()));
    const available = wanted.filter((m) => have.has(m.toLowerCase()));
    if (!available.length) {
      return {
        ok: true,
        keyConfigured: true,
        available: false,
        model: null,
        wanted,
        accountHasAny: ids.length,
        reason:
          `This AI key does not allow any Groq vision model this app can use ` +
          `(looked for ${wanted.join(", ")}). Screenshot import stays off and no key is spent.`,
      };
    }
    return {
      ok: true,
      keyConfigured: true,
      available: true,
      model: available[0],
      wanted,
      reason: null,
    };
  } catch (err) {
    return {
      ok: true,
      keyConfigured: true,
      available: false,
      model: null,
      wanted,
      reason: `Could not check the AI account: ${err.message}`,
    };
  }
}

async function resolveVisionModel() {
  const st = await visionStatus();
  if (!st.available) {
    const err = new Error(st.reason || "No allowed vision model is available.");
    err.status = 503;
    throw err;
  }
  return st.model;
}

function readManualTrades() {
  try {
    const raw = fs.readFileSync(FILE, "utf-8").trim();
    if (!raw) return { trades: [] };
    const parsed = JSON.parse(raw);
    return { trades: Array.isArray(parsed.trades) ? parsed.trades : [] };
  } catch {
    return { trades: [] };
  }
}

function writeManualTrades(doc) {
  writeJson(FILE, { trades: doc.trades.slice(-MAX_TRADES) }, 1);
}

function finiteOrNull(v) {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  const cleaned = String(v)
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06f0-\u06f9]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[,\s\u00a0]/g, "")
    .replace(/[−–—]/g, "-")
    .replace(/[^\d.+-]/g, "");
  if (!cleaned || cleaned === "-" || cleaned === "+") return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

function normaliseDate(v) {
  if (v == null) return "";
  const s = String(v).trim();
  if (!s) return "";
  // MT5 screenshots often use 2026.12.18 14:35 or 18.12.2026 14:35.
  const dotted = s.match(/^(\d{4})[.\-/](\d{1,2})[.\-/](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
  if (dotted) {
    const [, y, mo, d, hh, mm, ss] = dotted;
    const date = `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    return hh != null ? `${date} ${String(hh).padStart(2, "0")}:${mm}${ss ? ":" + ss : ""}` : date;
  }
  const dmy = s.match(/^(\d{1,2})[.\-/](\d{1,2})[.\-/](\d{4})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
  if (dmy) {
    const [, d, mo, y, hh, mm, ss] = dmy;
    const date = `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    return hh != null ? `${date} ${String(hh).padStart(2, "0")}:${mm}${ss ? ":" + ss : ""}` : date;
  }
  return s.slice(0, 40);
}

function normaliseSymbol(v) {
  const s = String(v == null ? "" : v).trim().toUpperCase();
  if (!s) return "";
  // XAU/USD -> XAUUSD, GOLD -> XAUUSD is not guessed; keep what the screenshot says.
  return s.replace(/[\s/]/g, "").slice(0, 20);
}

function normaliseDirection(v, raw) {
  const s = String(v == null ? "" : v).trim().toLowerCase();
  if (s === "buy" || s === "long" || s.includes("شراء")) return "BUY";
  if (s === "sell" || s === "short" || s.includes("بيع")) return "SELL";
  // Some MT5 history views only show the deal type on the row.
  const type = String((raw && raw.type) || "").toLowerCase();
  if (type.includes("buy")) return "BUY";
  if (type.includes("sell")) return "SELL";
  return "";
}

function normaliseTrade(raw) {
  const t = raw && typeof raw === "object" ? raw : {};
  return {
    date: normaliseDate(t.date || t.datetime || t.time),
    symbol: normaliseSymbol(t.symbol || t.instrument),
    direction: normaliseDirection(t.direction || t.side || t.type, t),
    entry: finiteOrNull(t.entry != null ? t.entry : t.openPrice != null ? t.openPrice : t.priceOpen),
    exit: finiteOrNull(t.exit != null ? t.exit : t.closePrice != null ? t.closePrice : t.priceClose),
    size: finiteOrNull(t.size != null ? t.size : t.volume != null ? t.volume : t.lots),
    profit: finiteOrNull(t.profit != null ? t.profit : t.pnl != null ? t.pnl : t.pl),
  };
}

function parseModelJson(text) {
  let s = String(text || "").trim();
  if (!s) throw new Error("The vision model returned an empty answer.");
  s = s.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  let parsed;
  try {
    parsed = JSON.parse(s);
  } catch {
    const a = s.indexOf("{");
    const b = s.lastIndexOf("}");
    const c = s.indexOf("[");
    const d = s.lastIndexOf("]");
    let chunk = null;
    if (a >= 0 && b > a && (c < 0 || a <= c)) chunk = s.slice(a, b + 1);
    else if (c >= 0 && d > c) chunk = s.slice(c, d + 1);
    if (!chunk) throw new Error("The vision model did not return JSON.");
    parsed = JSON.parse(chunk);
  }
  const list = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed && parsed.trades)
      ? parsed.trades
      : parsed && typeof parsed === "object" && (parsed.symbol || parsed.entry != null)
        ? [parsed]
        : [];
  return list.map(normaliseTrade).filter((t) => t.symbol || t.entry != null || t.exit != null || t.profit != null);
}

const VISION_SYSTEM =
  "You read MetaTrader 5 (MT5) screenshots and extract closed manual trades. " +
  "Answer with JSON only, no prose, no markdown. Never guess or invent a number: " +
  "if a field is not clearly visible, use null. Include only closed trade rows that " +
  "have a symbol; skip balance, deposit, withdrawal, credit, commission-only and " +
  "open-position summary rows. If one trade appears in a details panel, extract it. " +
  "Keep the date and time exactly as shown when possible.";

const VISION_PROMPT =
  "Return a JSON object of this shape:\n" +
  '{"trades":[{"date":"2026-12-18 14:35","symbol":"XAUUSD","direction":"BUY","entry":2650.50,"exit":2655.10,"size":0.10,"profit":46.00}]}\n' +
  "Rules:\n" +
  "- direction is BUY or SELL (translate Arabic شراء/بيع if needed).\n" +
  "- entry, exit, size and profit are numbers without currency symbols or thousands separators.\n" +
  "- profit keeps its sign (negative for a loss).\n" +
  "- date is YYYY-MM-DD or YYYY-MM-DD HH:MM (no timezone conversion).\n" +
  "- If there are no closed trades, return {\"trades\":[]}.\n" +
  "Extract every closed trade row visible in this screenshot.";

function validateImage(img) {
  if (!img || typeof img !== "object") throw new Error("Image data is missing.");
  const url = String(img.dataUrl || img.url || "");
  if (!/^data:image\/(png|jpe?g|webp);base64,/i.test(url)) {
    throw new Error("Each file must be a PNG, JPEG or WebP image.");
  }
  if (url.length > MAX_IMAGE_CHARS) throw new Error("One image is too large (max about 4.5 MB).");
  return { name: String(img.name || "screenshot").slice(0, 120), dataUrl: url };
}

async function chatVision(model, image) {
  const { key, baseUrl } = aiCreds();
  const payload = {
    model,
    temperature: 0,
    max_tokens: 1600,
    response_format: { type: "json_object" },
    messages: [
      { role: "system", content: VISION_SYSTEM },
      {
        role: "user",
        content: [
          { type: "text", text: VISION_PROMPT },
          { type: "image_url", image_url: { url: image.dataUrl } },
        ],
      },
    ],
  };
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(CHAT_TIMEOUT_MS),
    });
    if (res.ok) {
      const data = await res.json();
      const msg = (data && data.choices && data.choices[0] && data.choices[0].message) || {};
      return String(msg.content || "").trim();
    }
    const body = await res.text().catch(() => "");
    if (res.status === 429 && attempt < 2) {
      const after = Number(res.headers.get("retry-after"));
      const waitMs = Number.isFinite(after) && after > 0 ? Math.min(after * 1000, 30000) : 8000;
      await new Promise((r) => setTimeout(r, waitMs));
      continue;
    }
    if (res.status === 404 && /model|decommission|not found/i.test(body)) {
      // Model list may be stale; clear it so the next status check asks again.
      modelsCache = { at: 0, key: "", ids: null, error: null };
    }
    const err = new Error(`Vision model responded ${res.status}: ${body.slice(0, 220)}`);
    err.status = 502;
    err.rateLimited = res.status === 429;
    err.retryAfterMs = Number(res.headers.get("retry-after")) * 1000 || 0;
    throw err;
  }
  throw new Error("Vision model stayed busy after retries.");
}

/**
 * Read one or more image files and return editable candidate trades. Does not
 * write anything; the caller shows the rows for review and saves later.
 */
async function parseImages(images) {
  if (!Array.isArray(images) || !images.length) {
    const err = new Error("Pick at least one screenshot.");
    err.status = 400;
    throw err;
  }
  if (images.length > MAX_IMAGES) {
    const err = new Error(`Pick at most ${MAX_IMAGES} screenshots at a time.`);
    err.status = 400;
    throw err;
  }
  const files = images.map(validateImage);
  const model = await resolveVisionModel();
  const trades = [];
  const warnings = [];
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    try {
      const content = await chatVision(model, file);
      const rows = parseModelJson(content);
      for (const row of rows) {
        trades.push({ ...row, sourceImage: file.name });
      }
    } catch (err) {
      warnings.push(`${file.name}: ${err.message}`);
    }
  }
  if (!trades.length && warnings.length) {
    const err = new Error(`Could not read the screenshot: ${warnings[0]}`);
    err.status = 502;
    throw err;
  }
  return {
    ok: true,
    model,
    trades,
    warnings,
    count: trades.length,
    message: trades.length
      ? `Found ${trades.length} trade${trades.length === 1 ? "" : "s"}. Check and edit the fields, then confirm to save.`
      : "No closed trades were found in the screenshot. Check the image and try again, or edit a row by hand.",
  };
}

function validateForSave(t) {
  const n = normaliseTrade(t);
  const problems = [];
  if (!n.date) problems.push("date");
  if (!n.symbol) problems.push("symbol");
  if (!n.direction) problems.push("direction");
  if (!(n.entry > 0)) problems.push("entry");
  if (!(n.exit > 0)) problems.push("exit");
  if (!(n.size > 0)) problems.push("size");
  if (n.profit == null) problems.push("profit");
  return { trade: n, problems };
}

/** Append confirmed manual rows to manual-trades.json, never to the bot journal. */
function saveTrades(rawTrades) {
  if (!Array.isArray(rawTrades) || !rawTrades.length) {
    const err = new Error("No trades to save.");
    err.status = 400;
    throw err;
  }
  if (rawTrades.length > 200) {
    const err = new Error("Too many trades in one save (max 200).");
    err.status = 400;
    throw err;
  }
  const doc = readManualTrades();
  const now = new Date().toISOString();
  const saved = [];
  for (let i = 0; i < rawTrades.length; i++) {
    const raw = rawTrades[i];
    const { trade, problems } = validateForSave(raw);
    if (problems.length) {
      const err = new Error(`Row ${i + 1} is missing or has a bad value for: ${problems.join(", ")}.`);
      err.status = 400;
      throw err;
    }
    const row = {
      id: `manual-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 7)}`,
      book: "manual",
      source: "screenshot",
      label: "Manual import",
      labelAr: "استيراد يدوي",
      date: trade.date,
      symbol: trade.symbol,
      direction: trade.direction,
      entry: Number(trade.entry),
      exit: Number(trade.exit),
      size: Number(trade.size),
      profit: Number(trade.profit),
      sourceImage: String((raw && raw.sourceImage) || "").slice(0, 120) || null,
      createdAt: now,
    };
    doc.trades.push(row);
    saved.push(row);
  }
  writeManualTrades(doc);
  return { ok: true, saved, count: saved.length, total: readManualTrades().trades.length };
}

function listManualTrades() {
  const trades = readManualTrades().trades;
  const wins = trades.filter((t) => Number(t.profit) > 0).length;
  const totalProfit = trades.reduce((a, t) => a + (Number(t.profit) || 0), 0);
  return {
    ok: true,
    book: "manual",
    label: "Manual import",
    trades,
    count: trades.length,
    wins,
    totalProfit: Number(totalProfit.toFixed(2)),
  };
}

module.exports = {
  status: visionStatus,
  parseImages,
  saveTrades,
  listManualTrades,
  normaliseTrade,
  parseModelJson,
  FREE_VISION_MODELS,
  DEFAULT_VISION_MODEL,
};
