/**
 * Assistant: LLM, retrieval, and small agents.
 *
 * Provider is deliberately generic — anything that speaks the OpenAI chat
 * completions shape works (Z.ai, OpenAI, Groq, a local proxy). Configure:
 *
 *   AI_API_KEY   required to enable
 *   AI_BASE_URL  default https://api.z.ai/api/paas/v4
 *   AI_MODEL     default glm-4-flash
 *
 * Retrieval ("RAG") is local and dependency-free: the markdown knowledge base
 * is chunked, chunked text is scored against the question with a small BM25
 * style overlap score, and the best chunks are injected into the prompt. No
 * embedding service, no vector database, nothing to keep in sync.
 *
 * The agents are fixed, auditable pipelines: gather live state, retrieve
 * relevant knowledge, ask the model to summarise. The model never invents the
 * numbers — they are passed in.
 */

const fs = require("fs");
const path = require("path");

const KNOWLEDGE_FILES = [
  path.join(__dirname, "knowledge.md"),
  path.join(__dirname, "..", "README.md"),
];

const STOPWORDS = new Set(
  "the a an and or of to in for on with is are was were be been it this that as at by from will would can could should what which who how when where why my me i you your we our they their not no do does did than then there here about into over under more most less least".split(
    " "
  )
);

const store = require("./settings");
const labMod = require("./lab");
const brainMod = require("./brain");
const journalMod = require("./journal");
const learningMod = require("./learning");
const tracker = require("./signaltracker");
const market = require("./market");
const zonesStore = require("./zones");
const drawingsMod = require("./drawings");
const executor = require("./executor");
const discordMod = require("./discord");
const newsMod = require("./news");
const marketclock = require("./marketclock");
const dailyRecap = require("./dailyrecap");
const websearch = require("./websearch");

const PROVIDER_DEFS = {
  groq: {
    id: "groq",
    label: "Groq",
    baseUrl: "https://api.groq.com/openai/v1",
    model: "openai/gpt-oss-120b",
    thinking: false,
  },
  inferway: {
    id: "inferway",
    label: "Inferway",
    baseUrl: "https://api.inferway.ai/v1",
    model: "qwen/qwen4-35b-a3b-uncensored",
    thinking: true,
  },
  malibu: {
    id: "malibu",
    label: "Malibu",
    baseUrl: "https://api.malibu.tech/v1",
    model: "glm-5.3-flash-uncensored",
    thinking: true,
  },
};
const PROVIDER_ORDER = ["groq", "inferway", "malibu"];
const PROVIDER_CHOICES = ["auto", ...PROVIDER_ORDER];
// Thinking models spend output tokens before they write the answer.
const MIN_THINKING_TOKENS = 4096;

function providerLabel(id) {
  const key = String(id || "auto").trim().toLowerCase();
  if (key === "auto") return "Auto";
  return (PROVIDER_DEFS[key] && PROVIDER_DEFS[key].label) || key;
}

function keyHint(key) {
  return key ? "••••" + String(key).slice(-4) : "";
}

/**
 * Configuration resolves in this order: what you saved in the app, then env
 * vars for Groq. Inferway and Malibu always use their exact base URL and model.
 */
const settings = {
  saved() {
    try {
      const c = store.getAiConfig() || {};
      const provider = String(c.provider || "auto").trim().toLowerCase();
      return {
        apiKey: typeof c.apiKey === "string" ? c.apiKey : "",
        baseUrl: typeof c.baseUrl === "string" ? c.baseUrl : "",
        model: typeof c.model === "string" ? c.model : "",
        inferwayKey: typeof c.inferwayKey === "string" ? c.inferwayKey : "",
        malibuKey: typeof c.malibuKey === "string" ? c.malibuKey : "",
        provider: PROVIDER_CHOICES.includes(provider) ? provider : "auto",
      };
    } catch {
      return {
        apiKey: "",
        baseUrl: "",
        model: "",
        inferwayKey: "",
        malibuKey: "",
        provider: "auto",
      };
    }
  },
  provider() {
    return this.saved().provider || "auto";
  },
  groq() {
    const saved = this.saved();
    const apiKey = saved.apiKey || process.env.AI_API_KEY || "";
    const baseUrl = (saved.baseUrl || process.env.AI_BASE_URL || PROVIDER_DEFS.groq.baseUrl).replace(/\/$/, "");
    return {
      ...PROVIDER_DEFS.groq,
      apiKey,
      baseUrl,
      model: saved.model || process.env.AI_MODEL || PROVIDER_DEFS.groq.model,
      source: saved.apiKey ? "app" : process.env.AI_API_KEY ? "environment" : "none",
    };
  },
  inferway() {
    const apiKey = String(this.saved().inferwayKey || "").trim();
    return { ...PROVIDER_DEFS.inferway, apiKey, source: apiKey ? "app" : "none" };
  },
  malibu() {
    const apiKey = String(this.saved().malibuKey || "").trim();
    return { ...PROVIDER_DEFS.malibu, apiKey, source: apiKey ? "app" : "none" };
  },
  one(id) {
    return this[id]();
  },
  chain(selected = this.provider()) {
    const chosen = selected === "auto" ? PROVIDER_ORDER : [selected];
    return chosen.filter((id) => PROVIDER_DEFS[id]).map((id) => this.one(id));
  },
  active(selected = this.provider()) {
    return this.chain(selected).find((p) => p.apiKey) || null;
  },
  primary(selected = this.provider()) {
    const chain = this.chain(selected);
    return chain.find((p) => p.apiKey) || chain[0] || this.groq();
  },
  // Legacy getters stay Groq-only for the vision import and gold race.
  apiKey() {
    return this.groq().apiKey;
  },
  baseUrl() {
    return this.groq().baseUrl;
  },
  model() {
    return this.groq().model;
  },
  source() {
    return this.groq().source;
  },
};

function providerPublic(p) {
  return {
    id: p.id,
    label: p.label,
    model: p.model,
    baseUrl: p.baseUrl,
    configured: Boolean(p.apiKey),
    source: p.source,
    keyHint: keyHint(p.apiKey),
  };
}

/* --------------------------- retrieval --------------------------- */

let index = null;

function tokenise(text) {
  return String(text)
    .toLowerCase()
    .replace(/[^a-z0-9.\-]+/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 2 && !STOPWORDS.has(w));
}

function chunkText(text, maxChars = 700) {
  const blocks = String(text).split(/\n\s*\n/);
  const chunks = [];
  let current = "";

  for (const block of blocks) {
    const clean = block.trim();
    if (!clean) continue;
    if ((current + "\n\n" + clean).length > maxChars && current) {
      chunks.push(current.trim());
      current = clean;
    } else {
      current = current ? `${current}\n\n${clean}` : clean;
    }
  }
  if (current.trim()) chunks.push(current.trim());
  return chunks;
}

function buildIndex() {
  const chunks = [];
  for (const file of KNOWLEDGE_FILES) {
    let text = "";
    try {
      text = fs.readFileSync(file, "utf-8");
    } catch {
      continue;
    }
    for (const chunk of chunkText(text)) {
      const tokens = tokenise(chunk);
      const tf = new Map();
      for (const t of tokens) tf.set(t, (tf.get(t) || 0) + 1);
      chunks.push({ text: chunk, tf, length: tokens.length, source: path.basename(file) });
    }
  }
  const df = new Map();
  for (const c of chunks) for (const term of c.tf.keys()) df.set(term, (df.get(term) || 0) + 1);

  index = { chunks, df, total: chunks.length || 1 };
  return index;
}

function retrieve(question, limit = 4) {
  if (!index) buildIndex();
  if (!index.chunks.length) return [];

  const terms = tokenise(question);
  const scored = index.chunks.map((chunk) => {
    let score = 0;
    for (const term of terms) {
      const tf = chunk.tf.get(term);
      if (!tf) continue;
      const idf = Math.log(1 + index.total / (1 + (index.df.get(term) || 1)));
      score += (tf / (tf + 1.2)) * idf;
    }
    // Mild preference for shorter, denser chunks.
    score = score / Math.sqrt(Math.max(chunk.length, 20) / 120);
    return { ...chunk, score };
  });

  return scored
    .filter((c) => c.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

/* ----------------------------- the model ---------------------------- */

// The free AI plan (Groq) allows only a small number of tokens per minute, and
// one question with its notes can spend most of that on its own. Long
// Retry-After sleeps and a chain of retries used to leave the panel stuck on
// "Thinking" for minutes. Every question now has a hard deadline, and a rate
// limit fails fast with a message the owner can act on.
const CALL_TIMEOUT_MS = 25000;
// Keep a single call under the host's request timeout so the user gets a plain error.
const THINKING_CALL_TIMEOUT_MS = 25000;
const ASK_BUDGET_MS = 80000;
const RATE_LIMIT_MAX_WAIT_MS = 5000;
const RATE_LIMIT_RETRIES = 1;
const BUSY_MESSAGE = "The free AI plan is busy right now. Try again in a minute.";
const SLOW_MESSAGE = "The assistant ran out of time. Try again, or ask a shorter question.";

function timeUp(message = SLOW_MESSAGE) {
  const err = new Error(message);
  err.status = 504;
  return err;
}

/**
 * One provider round-trip. Returns the assistant message verbatim, including
 * any tool calls, because the caller decides whether to run them.
 */
function textContent(message) {
  const raw = message && message.content;
  if (Array.isArray(raw)) {
    return raw
      .map((part) => (typeof part === "string" ? part : part && typeof part.text === "string" ? part.text : ""))
      .join("");
  }
  return typeof raw === "string" ? raw : "";
}

/** Keep the final answer only: drop inline reasoning tags from content. */
function stripReasoning(text) {
  let out = String(text == null ? "" : text);
  out = out.replace(/<(think|thinking|reasoning)>[\s\S]*?<\/\1>/gi, "");
  // A stray closing tag means the text before it was reasoning.
  out = out.replace(/^[\s\S]*?<\/(think|thinking|reasoning)>/gi, "");
  out = out.replace(/<(think|thinking|reasoning)>[\s\S]*$/gi, "");
  out = out.replace(/<\/?(think|thinking|reasoning)>/gi, "");
  return out.trim();
}

/**
 * One provider round-trip. Returns the assistant message verbatim, including
 * any tool calls, because the caller decides whether to run them.
 */
async function chatOnce(messages, { temperature = 0.2, maxTokens = 700, tools = null, deadline = 0 } = {}, provider = null) {
  const p = provider || settings.primary();
  const key = p.apiKey;
  if (!key) {
    const err = new Error(`No key is configured for ${p.label}. Add the key in Settings or choose Auto.`);
    err.status = 503;
    err.providerId = p.id;
    err.providerLabel = p.label;
    err.noKey = true;
    throw err;
  }

  const callTimeout = p.thinking ? THINKING_CALL_TIMEOUT_MS : CALL_TIMEOUT_MS;
  const left = deadline ? deadline - Date.now() : callTimeout;
  if (left <= 500) throw timeUp();

  const payload = {
    model: p.model,
    messages,
    temperature,
    max_tokens: p.thinking ? Math.max(Number(maxTokens) || 0, MIN_THINKING_TOKENS) : maxTokens,
  };
  if (tools && tools.length) {
    payload.tools = tools;
    payload.tool_choice = "auto";
  }

  let res;
  try {
    res = await fetch(`${p.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(Math.min(callTimeout, left)),
    });
  } catch (cause) {
    const timedOut = cause && (cause.name === "TimeoutError" || cause.name === "AbortError");
    const err = new Error(
      timedOut
        ? `${p.label} did not answer in time. Try again in a minute.`
        : `Could not reach ${p.label}: ${(cause && cause.message) || "network error"}`
    );
    err.status = 504;
    err.providerStatus = "network";
    err.providerId = p.id;
    err.providerLabel = p.label;
    err.detail = (cause && cause.message) || "";
    throw err;
  }

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    if (res.status === 429) {
      const after = Number(res.headers.get("retry-after"));
      const remainingRaw = res.headers.get("x-ratelimit-remaining");
      const remaining = remainingRaw == null || remainingRaw === "" ? null : Number(remainingRaw);
      const lower = String(body || "").toLowerCase();
      const dailyLimit =
        /daily|per day|quota|limit[^\n]*day|day[^\n]*limit|tokens[^\n]*(exceeded|limit)|free[^\n]*limit/.test(lower) ||
        (Number.isFinite(remaining) && remaining <= 0);
      let message;
      if (dailyLimit) {
        message = `The free daily limit for ${p.label} is reached. Try again after 00:00 UTC, or choose Auto.`;
      } else if (p.id === "groq") {
        message = BUSY_MESSAGE;
      } else {
        message = `${p.label} is busy right now. Try again in a minute, or choose Auto.`;
      }
      const err = new Error(message);
      err.status = 429;
      err.rateLimited = true;
      err.dailyLimit = dailyLimit;
      err.providerStatus = 429;
      err.providerId = p.id;
      err.providerLabel = p.label;
      err.retryAfterMs = Number.isFinite(after) && after > 0 ? after * 1000 : 8000;
      err.detail = body.slice(0, 200);
      throw err;
    }
    const err = new Error(`AI provider ${p.label} responded ${res.status}: ${body.slice(0, 200)}`);
    err.status = 502;
    err.providerStatus = res.status;
    err.providerId = p.id;
    err.providerLabel = p.label;
    err.detail = body.slice(0, 200);
    throw err;
  }

  let data;
  try {
    data = await res.json();
  } catch (cause) {
    const err = new Error("The AI provider sent an unreadable answer. Try again.");
    err.status = 502;
    err.providerStatus = "bad-json";
    err.providerId = p.id;
    err.providerLabel = p.label;
    err.detail = (cause && cause.message) || "";
    throw err;
  }
  const message =
    (data && data.choices && data.choices[0] && data.choices[0].message) || {};
  return {
    content: stripReasoning(textContent(message)),
    toolCalls: Array.isArray(message.tool_calls) ? message.tool_calls : [],
    provider: { id: p.id, label: p.label, model: p.model, baseUrl: p.baseUrl },
  };
}

/**
 * Groq's gpt-oss sometimes emits a tool call whose arguments are cut off, and
 * the provider rejects the whole generation with tool_use_failed ("Failed to
 * parse tool call arguments as JSON", "Tool choice is none, but model called a
 * tool"). Which call trips over is random, so the same request normally works
 * on the next attempt; losing the owner's answer to it is not worth it.
 */
const TOOL_CALL_FAILURE = /tool_use_failed|tool call|tool_choice/i;

async function chatWithProvider(provider, messages, opts = {}, auto = false) {
  let lastErr;
  let rateLimitWaits = 0;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await chatOnce(messages, opts, provider);
    } catch (err) {
      lastErr = err;
      if (auto) {
        // In Auto, 429 and ordinary failures fall through to the next provider.
        if (err.rateLimited || !TOOL_CALL_FAILURE.test(String(err.message || ""))) throw err;
        const left = opts.deadline ? opts.deadline - Date.now() : CALL_TIMEOUT_MS;
        if (attempt >= 2 || left < 3000) throw err;
        await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)));
        continue;
      }
      if (err.status === 503) throw err;
      if (err.rateLimited) {
        // A daily limit cannot improve by waiting; a busy provider can.
        if (err.dailyLimit) throw err;
        // Wait a little at most once, and only while the question has time.
        const left = opts.deadline ? opts.deadline - Date.now() : CALL_TIMEOUT_MS;
        const wait = Math.min(err.retryAfterMs || 8000, RATE_LIMIT_MAX_WAIT_MS);
        if (rateLimitWaits >= RATE_LIMIT_RETRIES || wait > left - 1500) throw err;
        rateLimitWaits++;
        await new Promise((resolve) => setTimeout(resolve, wait));
        continue;
      }
      if (!TOOL_CALL_FAILURE.test(String(err.message || ""))) throw err;
      const left = opts.deadline ? opts.deadline - Date.now() : CALL_TIMEOUT_MS;
      if (attempt >= 2 || left < 3000) throw err;
      await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)));
    }
  }
  throw lastErr;
}

async function chat(messages, opts = {}) {
  const selected = settings.provider();
  const auto = selected === "auto";
  const chain = settings.chain(selected);
  const candidates = chain.filter((p) => p.apiKey);
  if (!candidates.length) {
    const first = chain[0] || settings.groq();
    const err = new Error(
      auto
        ? "No AI provider has a key configured. Add a key in Settings."
        : `No key is configured for ${first.label}. Add the key in Settings or choose Auto.`
    );
    err.status = 503;
    err.providerId = first.id;
    err.providerLabel = first.label;
    err.noKey = true;
    throw err;
  }

  const failures = [];
  for (const p of candidates) {
    if (opts.deadline && opts.deadline - Date.now() < 1500) {
      failures.push(timeUp());
      break;
    }
    try {
      return await chatWithProvider(p, messages, opts, auto);
    } catch (err) {
      failures.push(err);
      if (!auto) throw err;
    }
  }

  const anyLimited = failures.some((err) => err && (err.rateLimited || err.status === 429));
  const anyDaily = failures.some((err) => err && err.dailyLimit);
  const allLimited = failures.length > 0 && failures.every((err) => err && (err.rateLimited || err.status === 429));
  const err = new Error(
    anyDaily
      ? "All AI providers failed or reached their daily free limit. Try again after 00:00 UTC (midnight), or tomorrow."
      : allLimited
        ? "All AI providers are busy right now. Try again in a minute."
        : "All AI providers failed to answer. Check the provider keys and try again."
  );
  err.status = anyLimited ? 429 : 502;
  err.providerStatus = "all-failed";
  err.failures = failures.map((f) => ({
    provider: f && f.providerId,
    status: f && (f.providerStatus || f.status),
    rateLimited: Boolean(f && f.rateLimited),
  }));
  throw err;
}

/** Text-only reply, for the planner and the connection test. */
async function complete(messages, opts = {}) {
  return (await chat(messages, opts)).content;
}

/* ------------------------------ tools ------------------------------ *
 *
 * The assistant can look things up instead of being handed a summary and
 * asked to be clever with it. Every tool reads the app's own files and live
 * snapshot: no tool invents anything, and a failed tool reports its error
 * back to the model rather than throwing the whole answer away.
 */

const MAX_TOOL_ROUNDS = 2;

/**
 * Appended on the last allowed round. The tool definitions stay in the request
 * because some providers reject a whole generation with a hard 400 when the
 * model asks for a tool and none were declared ("Tool choice is none, but the
 * model called a tool"); asking for prose is what actually stops the loop.
 */
const FINAL_ROUND_NOTE = {
  role: "system",
  content:
    "No more lookups: answer now in plain text from what you already have, and name anything you could not look up.",
};
const MAX_TOOL_RESULT_CHARS = 4000;

const TOOLS = [
  {
    type: "function",
    function: {
      name: "market_state",
      description:
        "Live prices, zones, signals and gate flags. Pass a symbol for one market, or nothing for all of them.",
      parameters: {
        type: "object",
        properties: { symbol: { type: "string", description: "e.g. NASDAQ or XAUUSD" } },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "lab_verdict",
      description:
        "The strategy lab's out-of-sample verdict per market: unseen trades, win rate, expectancy, t-stat, and why it passed or failed.",
      parameters: {
        type: "object",
        properties: { symbol: { type: "string" } },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "brain_status",
      description:
        "The brain's per-market reading: current market condition and the proven rule for it, if any.",
      parameters: {
        type: "object",
        properties: { symbol: { type: "string" } },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "brain_gate",
      description:
        "Ask the brain whether signals for one market are allowed right now, with its exact reason. Slow: it re-reads candles.",
      parameters: {
        type: "object",
        properties: { symbol: { type: "string" } },
        required: ["symbol"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "journal_summary",
      description:
        "What the app sent and held back: closed trades, win rate, expectancy, failure reasons and the split by trend/bias/session/condition.",
      parameters: {
        type: "object",
        properties: { symbol: { type: "string" } },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "learning_summary",
      description:
        "The learner's verdicts per market+side+setup, which setups it has muted, and what it held back recently.",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "signal_results",
      description:
        "Tracked signals: open count, wins, losses, expiries, win rate, total R and the most recent closes.",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "search_notes",
      description:
        "Search the project notes (knowledge.md, README) for measured results, thresholds and documented limits.",
      parameters: {
        type: "object",
        properties: { query: { type: "string" } },
        required: ["query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "zones_state",
      description:
        "Every active supply/demand zone with its state (inside, approaching, near, far), distance, touches and source. Filter by symbol or ask for all.",
      parameters: {
        type: "object",
        properties: {
          symbol: { type: "string" },
          limit: { type: "integer", description: "maximum rows, default 40" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "add_drawing",
      description:
        "Save a drawing on the Watch chart for one market: a price level, a trendline or a zone. Only call this when the owner asks you to add or draw something.",
      parameters: {
        type: "object",
        properties: {
          symbol: { type: "string", description: "XAUUSD, NASDAQ or BTCUSD" },
          type: { type: "string", enum: ["level", "trendline", "zone"] },
          label: { type: "string", description: "short name for the drawing" },
          price: { type: "number", description: "level only: the price" },
          price1: { type: "number", description: "trendline only: start price" },
          price2: { type: "number", description: "trendline only: end price" },
          low: { type: "number", description: "zone only: lower price" },
          high: { type: "number", description: "zone only: upper price" },
        },
        required: ["symbol", "type"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "remove_drawing",
      description:
        "Delete one of the owner's saved chart drawings by id, or by symbol with a label or type. Only call this when the owner asks you to remove a drawing.",
      parameters: {
        type: "object",
        properties: {
          id: { type: "string" },
          symbol: { type: "string" },
          type: { type: "string", enum: ["level", "trendline", "zone"] },
          label: { type: "string" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "alerts_today",
      description: "Alerts sent and held back today, plus the most recent zone alerts.",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "auto_trading_status",
      description:
        "The auto-trading executor: on/off, mode, kill switch, equity, today's realised P&L, open and closed counts, and its risk settings. Never contains secrets.",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "news_outlook",
      description: "Upcoming high-impact economic events and whether the news blackout is active.",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "market_hours",
      description: "Whether the market is open, which session is running, and any session events today.",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "discord_activity",
      description: "Discord configuration (masked) and the latest deliveries, including failures.",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "app_settings",
      description:
        "The app's configuration: enabled markets, trading rules, quiet hours, broker mode and cost settings. Secrets are never included.",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "daily_recap_preview",
      description: "The exact text today's daily Discord recap would contain, without sending it.",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "send_discord",
      description:
        "Post a message to one of the owner's Discord channels. Only call this when the owner explicitly asks you to send or post something.",
      parameters: {
        type: "object",
        properties: {
          channel: { type: "string", enum: ["alerts", "news", "recap"] },
          message: { type: "string" },
        },
        required: ["message"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "web_search",
      description:
        "Search the live internet for news, releases or facts the app does not hold. Returns titles, URLs and snippets; cite the URL when you use one.",
      parameters: {
        type: "object",
        properties: { query: { type: "string" } },
        required: ["query"],
      },
    },
  },
];

const TOOL_NAMES = TOOLS.map((t) => t.function.name);

function pickLab(result) {
  if (!result) return null;
  return {
    testedAt: result.at,
    tradable: result.tradable === true,
    verdict: result.verdict,
    unseenTrades: result.oos ? result.oos.n : null,
    winrate: result.oos ? result.oos.winrate : null,
    expectancy: result.oos ? result.oos.expectancy : null,
    tStat: result.tStat,
    positiveFolds: result.positiveFolds,
    required: result.bar,
  };
}

const TOOL_IMPLS = {
  market_state({ symbol } = {}, live) {
    const state = live || {};
    if (!symbol) return state;
    const s = String(symbol).toUpperCase();
    return {
      symbol: s,
      quote: (state.quotes || []).find((q) => q.symbol === s) || null,
      zones: (state.zones || []).filter((z) => z.symbol === s),
      signals: (state.signals || []).filter((x) => x.symbol === s),
      labAllowed: state.labGate ? state.labGate[s] : undefined,
      brain: (state.brain || []).find((b) => b.symbol === s) || null,
      marketOpen: state.marketOpen,
      feed: state.feed,
    };
  },

  lab_verdict({ symbol } = {}) {
    const results = labMod.summary().results || {};
    if (symbol) {
      const s = String(symbol).toUpperCase();
      return { symbol: s, verdict: pickLab(results[s]), tested: Boolean(results[s]) };
    }
    return {
      markets: Object.fromEntries(Object.entries(results).map(([k, v]) => [k, pickLab(v)])),
      neverTested: Object.keys(results).length === 0 ? "nothing tested yet" : undefined,
    };
  },

  brain_status({ symbol } = {}) {
    const conditions = brainMod.summary().conditions || [];
    const rows = conditions.map((c) => ({
      symbol: c.symbol,
      condition: c.condition,
      testedAt: c.at,
      rule: c.champion
        ? {
            name: c.champion.name,
            trades: c.champion.n,
            expectancy: c.champion.expectancy,
            winrate: c.champion.winrate,
            tStat: c.champion.tStat,
            goodFolds: c.champion.goodFolds,
          }
        : null,
    }));
    if (!symbol) return { updatedAt: brainMod.summary().updatedAt, markets: rows };
    const s = String(symbol).toUpperCase();
    return { symbol: s, reading: rows.find((r) => r.symbol === s) || null };
  },

  async brain_gate({ symbol } = {}) {
    const s = String(symbol || "").toUpperCase();
    const inst = market.instrumentList().find((i) => i.symbol === s);
    if (!inst) return { error: `Unknown market "${symbol}". Known: ${market.instrumentList().map((i) => i.symbol).join(", ")}` };
    return brainMod.gate(inst.symbol, inst.candleSymbol);
  },

  journal_summary({ symbol } = {}) {
    const j = journalMod.summary();
    const s = symbol ? String(symbol).toUpperCase() : null;
    return {
      ...j,
      recent: (j.recent || [])
        .filter((e) => !s || e.symbol === s)
        .slice(0, 5)
        .map((e) => ({
          at: e.at,
          symbol: e.symbol,
          side: e.side,
          setup: e.setup,
          status: e.status,
          heldReason: e.heldReason,
          outcome: e.outcome,
          features: e.features,
        })),
      byMarket: s ? (j.byMarket || []).filter((r) => r.label === s) : j.byMarket,
    };
  },

  learning_summary() {
    const l = learningMod.summary();
    return {
      closedTrades: l.closedTrades,
      totalR: l.totalR,
      mutedCount: l.mutedCount,
      muted: l.muted,
      rows: (l.rows || []).map((r) => ({
        symbol: r.symbol,
        side: r.side,
        setup: r.setup,
        n: r.n,
        winrate: r.winrate,
        expectancy: r.expectancy,
        tStat: r.tStat,
        status: r.status,
        note: r.note,
      })),
      suppressed: l.suppressed,
      thresholds: l.thresholds,
    };
  },

  signal_results() {
    const st = tracker.stats();
    return {
      open: st.open,
      wins: st.wins,
      losses: st.losses,
      expired: st.expired,
      winrate: st.winrate,
      totalR: st.totalR,
      recent: (st.recent || []).slice(0, 5).map((h) => ({
        symbol: h.symbol,
        side: h.side,
        outcome: h.outcome,
        rMultiple: h.rMultiple,
        closedAt: h.closedAt,
      })),
    };
  },

  search_notes({ query } = {}) {
    if (!query) return { error: "query is required" };
    return retrieve(query, 4).map((c) => ({ source: c.source, text: c.text }));
  },

  zones_state({ symbol, limit } = {}, live) {
    const state = live || {};
    const source = Array.isArray(state.zones) && state.zones.length ? state.zones : zonesStore.loadZones();
    const wanted = symbol ? String(symbol).toUpperCase() : null;
    const rows = source
      .filter((z) => z.active !== false && (!wanted || z.symbol === wanted))
      .slice(0, Math.min(Math.max(Number(limit) || 40, 1), 80))
      .map((z) => ({
        symbol: z.symbol,
        type: z.type,
        low: z.low,
        high: z.high,
        state: z.state,
        distance: z.distance,
        touches: z.touches,
        strength: z.strength,
        source: z.source || "manual",
        label: z.label,
      }));
    return { count: rows.length, totalZones: source.length, zones: rows };
  },

  add_drawing(args = {}) {
    try {
      const drawing = drawingsMod.add({ ...args, source: "assistant" });
      return { ok: true, drawing };
    } catch (err) {
      return { error: err.message };
    }
  },

  remove_drawing(args = {}) {
    const result = drawingsMod.remove(args);
    if (!result.ok) return { error: result.error, remaining: result.remaining };
    return { ok: true, removed: result.removed, remaining: result.remaining };
  },

  alerts_today() {
    const j = journalMod.summary();
    const alerts = (zonesStore.loadAlerts() || []).slice(-10).map((a) => ({
      at: a.at,
      symbol: a.symbol,
      message: a.message,
      kind: a.kind || a.state,
    }));
    return { sent: j.sent, held: j.held, heldByGate: j.heldByGate, recentAlerts: alerts };
  },

  auto_trading_status() {
    const e = executor.status(new Map());
    const cfg = store.getExecConfig();
    const direct = cfg.direct || {};
    return {
      enabled: e.enabled,
      mode: e.mode,
      killSwitch: e.killSwitch,
      killReason: e.killReason,
      equity: e.equity,
      dayRealized: e.dayRealized,
      dayRealizedPct: e.dayRealizedPct,
      openCount: e.openCount,
      closedCount: e.closedCount,
      riskPct: cfg.riskPct,
      maxPositions: cfg.maxPositions,
      maxDailyLossPct: cfg.maxDailyLossPct,
      broker: direct.provider,
      environment: direct.environment,
      accountId: direct.accountId || "",
      brokerConfigured: e.direct ? Boolean(e.direct.configured) : undefined,
      bridgeConfigured: e.bridgeConfigured,
      costs: e.costs || null,
    };
  },

  async news_outlook() {
    try {
      const summary = await newsMod.getNewsSummary();
      return {
        risk: summary.newsRisk,
        upcoming: (summary.highImpactSoon || []).slice(0, 5),
        headlines: (summary.headlines || []).slice(0, 6),
      };
    } catch (err) {
      return { error: `news feed unavailable: ${err.message}` };
    }
  },

  market_hours(_args, live) {
    const state = live || {};
    let clock = null;
    try {
      clock = marketclock.check();
    } catch (err) {
      clock = { error: err.message };
    }
    return {
      marketOpen: state.marketOpen,
      sessions: state.sessions,
      sessionEvents: state.sessionEvents,
      clock,
    };
  },

  discord_activity() {
    return {
      status: discordMod.status(),
      deliveries: (discordMod.getDeliveries() || []).slice(-8),
    };
  },

  app_settings() {
    const cfg = store.getExecConfig();
    return {
      markets: store.getEnabledMarkets() || "all",
      trading: store.getTradingConfig(),
      quietHours: store.getQuietHours(),
      autoZones: store.getAutoZones(),
      signalAlerts: store.getSignalAlerts(),
      sessionAlerts: store.getSessionAlerts(),
      approachAlerts: store.getApproachAlerts(),
      correlation: { enabled: store.getCorrelationEnabled(), groups: store.getCorrelationGroups() },
      brokers: {
        mode: cfg.mode,
        provider: cfg.direct.provider,
        environment: cfg.direct.environment,
        bridgeConfigured: Boolean(cfg.bridgeUrl && cfg.bridgeSecret),
        directConfigured: Boolean(cfg.direct.accountId),
      },
      costs: cfg.costs,
      tradingView: { enabled: cfg.tv.enabled, requireGate: cfg.tv.requireGate },
      ai: { model: settings.model(), baseUrl: settings.baseUrl(), search: websearch.status() },
    };
  },

  daily_recap_preview(_args, live) {
    // The recap counts markets and zones from the live snapshot. Without one,
    // it would report "0 markets · 0 zones" and read as if the feed were empty
    // rather than as if the snapshot were missing, which is a different fact.
    const state = live || {};
    if (!Array.isArray(state.quotes) || !state.quotes.some((q) => Number.isFinite(Number(q.price)))) {
      return {
        error:
          "there is no live price snapshot in this cycle yet, so a recap now would wrongly say 0 markets; ask again after the next watch cycle (about 20 seconds)",
      };
    }
    const stats = tracker.stats();
    const proven = (brainMod.summary().conditions || [])
      .filter((c) => c.champion && c.champion.family)
      .map((c) => c.symbol);
    return {
      text: dailyRecap.fromApp({
        journal: journalMod.summary(),
        exec: executor.status(new Map()),
        history: tracker.load().history,
        openTrades: stats.open,
        proven,
        live: live || {},
      }),
    };
  },

  async send_discord({ channel = "alerts", message } = {}) {
    const text = String(message || "").trim();
    if (!text) return { error: "message is required" };
    if (text.length > 1900) return { error: "Discord caps a message at 2000 characters; shorten it" };
    const target = ["alerts", "news", "recap"].includes(channel) ? channel : "alerts";
    if (!discordMod.configured()) return { error: "no Discord webhook is configured" };
    if (!discordMod.channelConfigured(target)) {
      return { error: `no webhook is set for the ${target} channel; set one in Settings` };
    }
    await discordMod.post({ content: text }, target);
    return { ok: true, channel: target, characters: text.length };
  },

  async web_search({ query } = {}) {
    if (!query) return { error: "query is required" };
    const found = await websearch.search(query, { numResults: 5 });
    if (!found.ok) return { error: found.error, configured: websearch.status().configured };
    return { query: found.query, results: found.results };
  },
};

async function executeTool(name, args, live) {
  const impl = TOOL_IMPLS[name];
  if (!impl) return { error: `Unknown tool "${name}". Available: ${TOOL_NAMES.join(", ")}` };
  try {
    return await impl(args || {}, live);
  } catch (err) {
    return { error: `${name} failed: ${err.message}` };
  }
}

/**
 * The answer loop: let the model call tools until it stops asking for them.
 *
 * If the provider rejects tool calls outright (some models behind these base
 * URLs do), retry once as plain text rather than failing the question. A tool
 * that throws comes back as an error the model can read and work around.
 */
async function answerWithTools({ messages, live, temperature = 0.3, maxTokens = 900, deadline = 0 }) {
  const msgs = [...messages];
  const used = [];
  let answeredBy = null;
  // Thinking providers answer from the supplied context; skipping tool schemas
  // keeps them fast and keeps one request inside the host timeout.
  const allowTools = !settings.primary().thinking;
  const toolSchemas = allowTools ? TOOLS : null;
  const rounds = allowTools ? MAX_TOOL_ROUNDS : 0;

  for (let round = 0; round <= rounds; round++) {
    if (deadline && deadline - Date.now() < 1500) throw timeUp();
    const lastRound = allowTools && round === rounds;
    const turn = lastRound ? [...msgs, FINAL_ROUND_NOTE] : msgs;
    let reply;
    try {
      reply = await chat(turn, { temperature, maxTokens, tools: toolSchemas, deadline });
    } catch (err) {
      // Only a provider that rejects tool calls outright is worth a plain-text
      // retry. A busy plan, a timeout or a missing key will not improve.
      if (round === 0 && err.status !== 503 && err.status !== 429 && err.status !== 504 && !err.rateLimited) {
        reply = await chat([...msgs, FINAL_ROUND_NOTE], { temperature, maxTokens, deadline });
      } else {
        throw err;
      }
    }
    if (reply.provider) answeredBy = reply.provider;

    if (!reply.toolCalls.length) {
      return { answer: reply.content, toolsUsed: used, provider: answeredBy || reply.provider };
    }

    if (lastRound) {
      return {
        answer:
          reply.content ||
          "I could not finish that within the lookup budget. Ask a narrower question and I will try again.",
        toolsUsed: used,
        provider: answeredBy || reply.provider,
      };
    }

    msgs.push({ role: "assistant", content: reply.content || "", tool_calls: reply.toolCalls });
    for (const call of reply.toolCalls) {
      const fn = call.function || {};
      let args = {};
      try {
        args = JSON.parse(fn.arguments || "{}");
      } catch {
        args = {};
      }
      const result = await executeTool(fn.name, args, live);
      const resultText = JSON.stringify(result).slice(0, MAX_TOOL_RESULT_CHARS);
      used.push(fn.name);
      msgs.push({
        role: "tool",
        tool_call_id: call.id || fn.name,
        content: resultText,
      });
    }
  }

  return {
    answer: "I could not finish that within the lookup budget. Ask a narrower question and I will try again.",
    toolsUsed: used,
    provider: answeredBy,
  };
}

const SYSTEM = [
  "You are the assistant inside Zone Watch, a personal gold, Nasdaq and Bitcoin monitoring app. You are talking with its owner, who wants a real conversation, not a canned summary.",
  "Rules you must follow:",
  "- Use the CONTEXT and LIVE STATE for every fact and number. Never invent prices, trades or results.",
  "- The PLAN is your own earlier reasoning, made before you saw the full context. Follow it, and correct it where the CONTEXT shows it was wrong.",
  "- Answer the question that was actually asked, in the first sentence. Then give the why, with the specific numbers that support it.",
  "- Length follows the question: one line for a simple lookup, a few short paragraphs for an analysis. No filler, no motivational padding.",
  "- If the data needed is missing, name exactly what is missing and what would answer it, instead of guessing.",
  "- If the question is ambiguous in a way that changes the answer, ask one short clarifying question and still give the best partial answer you can.",
  "- Earlier turns in this conversation are context. Use them for follow-ups and do not repeat what you already said unless asked.",
  "- Be honest about uncertainty. This app's own testing found no reliable edge; never imply otherwise.",
  "- Never give financial advice or predict prices. Describe what the data shows.",
  "- Name the gates and numbers the app actually uses (lab verdicts, brain gate, feed, sessions) when they are what explains the answer.",
  "- You have tools that read this app's own files and live snapshot. Call one when the answer needs a number the summary above does not contain. Prefer a lookup over a guess, do not call the same tool twice for the same thing, and say plainly if a tool came back empty.",
  "- web_search reaches the live internet. Use it for news, releases or anything the app does not hold, and cite the source URL you used. If it is not configured, say that instead of answering from memory as if you had checked.",
  "- send_discord posts a real message to the owner's Discord. Call it only when the owner explicitly asks you to send or post something, and never as a way to show an answer.",
].join("\n");

/**
 * The reasoning pass. Runs before the answer and is not shown to the model as
 * prose it must repeat: it is a plan. Two calls instead of one, but a model
 * that has worked out what is being asked — and what it must not claim — stops
 * producing the one-line, half-informed answers a single shot gives.
 */
const PLANNER = [
  "You are the reasoning stage of Zone Watch's assistant. You do not talk to the user; you write the plan the answer stage will follow.",
  "Given the question, the recent conversation, the live app state and retrieved notes, write at most six short lines:",
  "1. What is actually being asked, resolving pronouns and follow-ups from the conversation.",
  "2. Which live-state fields or numbers answer it.",
  "3. Which notes are relevant, or 'none'.",
  "4. What the state and notes do NOT establish, and what must therefore not be claimed.",
  "5. The shape of the best answer: direct answer first, then the why, then at most one next step.",
  "No preamble, no restating the question, no final answer.",
].join("\n");

/* -------------------------- conversation -------------------------- */

// One owner, one conversation. Kept in memory only: it is a train of thought,
// not a record, so a restart should not resurrect stale chatter.
const MAX_TURNS = 8;
const conversation = [];

function remember(role, content) {
  if (!content) return;
  conversation.push({ role, content: String(content).slice(0, 2500) });
  while (conversation.length > MAX_TURNS) conversation.shift();
}

function resetConversation() {
  conversation.length = 0;
}

function recentConversation() {
  return conversation.slice(-MAX_TURNS);
}

function formatContext(chunks) {
  if (!chunks.length) return "(no relevant notes found)";
  return chunks.map((c, i) => `[${i + 1}] ${c.text}`).join("\n\n");
}

/** Merge retrieval results for two queries, keeping the best score per chunk. */
function mergeChunks(a, b, limit) {
  const best = new Map();
  for (const chunk of [...a, ...b]) {
    const seen = best.get(chunk.text);
    if (!seen || chunk.score > seen.score) best.set(chunk.text, chunk);
  }
  return [...best.values()].sort((x, y) => y.score - x.score).slice(0, limit);
}

/**
 * Stage one: think. The plan is returned to the caller so the reasoning is
 * visible and auditable rather than hidden inside a single opaque reply.
 */
async function deliberate(question, stateSummary, context, history = [], deadline = 0) {
  const transcript = history.length
    ? history.map((m) => `${m.role === "user" ? "Owner" : "You"}: ${m.content}`).join("\n")
    : "(this is the first question)";

  try {
    const plan = await complete(
      [
        { role: "system", content: PLANNER },
        {
          role: "user",
          content:
            `CONVERSATION SO FAR:\n${transcript}\n\n` +
            `QUESTION: ${question}\n\n` +
            `LIVE STATE (current app data):\n${stateSummary}\n\n` +
            `RETRIEVED NOTES:\n${context}`,
        },
      ],
      { temperature: 0.1, maxTokens: 200, deadline }
    );
    return plan;
  } catch (err) {
    // A missing key must still be reported as missing; any other planning
    // failure should degrade to a direct answer, not a blank screen.
    if (err.status === 503) throw err;
    console.error(`[ai] planner skipped (${err.status || "error"}): ${String(err.message || "").slice(0, 200)}`);
    return "";
  }
}

/**
 * Free-form question: deliberate first, retrieve again using what the planning
 * pass worked out, then answer with the conversation as context.
 *
 * One deadline covers the whole question, so the panel always ends with an
 * answer or a clear error inside ASK_BUDGET_MS.
 */
async function ask(question, liveState) {
  const deadline = Date.now() + ASK_BUDGET_MS;
  const initial = settings.primary();
  // One call and a smaller prompt keep a slow thinking provider inside the host timeout.
  const promptLimit = initial.thinking ? 2000 : 3500;
  const stateSummary = liveState ? JSON.stringify(liveState).slice(0, promptLimit) : "{}";
  const history = recentConversation();

  const firstPass = retrieve(question, 4);
  const plan = initial.thinking
    ? ""
    : await deliberate(question, stateSummary, formatContext(firstPass).slice(0, 3500), history, deadline);
  const chunks = mergeChunks(firstPass, retrieve(`${question} ${plan}`, 5), 4);
  const contextText = formatContext(chunks).slice(0, promptLimit);

  remember("user", question);

  const { answer, toolsUsed, provider } = await answerWithTools({
    live: liveState,
    temperature: 0.3,
    maxTokens: 800,
    deadline,
    messages: [
      { role: "system", content: SYSTEM },
      ...history,
      {
        role: "user",
        content:
          `CONTEXT (project notes):\n${contextText}\n\n` +
          `LIVE STATE (current app data):\n${stateSummary}\n\n` +
          (plan ? `PLAN (your own earlier reasoning):\n${plan}\n\n` : "") +
          `QUESTION: ${question}\n\n` +
          (initial.thinking
            ? "Answer from the CONTEXT and LIVE STATE above. Do not guess."
            : "Look anything else up with the tools instead of guessing."),
      },
    ],
  });

  remember("assistant", answer);
  const answered = provider || settings.primary();
  return {
    answer,
    thinking: plan,
    sources: chunks.map((c) => c.source),
    tools: toolsUsed,
    provider: answered.id,
    providerLabel: answered.label,
    model: answered.model,
  };
}

/* ------------------------------ agents ------------------------------ */

const AGENTS = {
  briefing: {
    title: "Market briefing",
    instruction:
      "Summarise what matters right now: which markets are near a zone, any active signals, the news blackout or guard status, and which markets the lab currently allows. Three short paragraphs, no preamble.",
  },
  risk: {
    title: "Risk check",
    instruction:
      "Assess current risk posture from the state: open signals, today's closed results against the daily guard, quiet hours, and any markets blocked by the lab. Point out anything that should stop trading. Be brief and direct.",
  },
  coach: {
    title: "Trade coach",
    instruction:
      "Using the measured results in the context, tell the user what their own testing implies about what to focus on. Be blunt about what has no evidence, and name the one or two things most worth trying next. No motivational filler.",
  },
};

async function runAgent(name, liveState) {
  const agent = AGENTS[name];
  if (!agent) {
    const err = new Error(`Unknown agent. Available: ${Object.keys(AGENTS).join(", ")}`);
    err.status = 400;
    throw err;
  }

  const deadline = Date.now() + ASK_BUDGET_MS;
  const initial = settings.primary();
  const promptLimit = initial.thinking ? 2000 : 3000;
  const chunks = retrieve(`${agent.title} signals zones risk results evidence`, 3);
  const stateSummary = JSON.stringify(liveState || {}).slice(0, promptLimit);
  const plan = initial.thinking
    ? ""
    : await deliberate(agent.instruction, stateSummary, formatContext(chunks).slice(0, 3000), [], deadline);

  const target = mergeChunks(chunks, retrieve(`${agent.instruction} ${plan}`, 4), 3);

  const { answer, toolsUsed, provider } = await answerWithTools({
    live: liveState,
    temperature: 0.3,
    maxTokens: 700,
    deadline,
    messages: [
      { role: "system", content: SYSTEM },
      {
        role: "user",
        content:
          `CONTEXT (project notes and measured results):\n${formatContext(target).slice(0, promptLimit)}\n\n` +
          `LIVE STATE:\n${stateSummary}\n\n` +
          (plan ? `PLAN (your own earlier reasoning):\n${plan}\n\n` : "") +
          `TASK: ${agent.instruction}\n\n` +
          (initial.thinking
            ? "Answer from the CONTEXT and LIVE STATE above. Do not guess."
            : "Look anything else up with the tools instead of guessing."),
      },
    ],
  });

  const answered = provider || settings.primary();
  return {
    agent: name,
    title: agent.title,
    answer,
    thinking: plan,
    tools: toolsUsed,
    provider: answered.id,
    providerLabel: answered.label,
    model: answered.model,
  };
}

/** A tiny round-trip so the user can prove the key works before relying on it. */
async function testConnection() {
  const reply = await chat(
    [
      { role: "system", content: "Reply with exactly: OK" },
      { role: "user", content: "Connection test." },
    ],
    { temperature: 0, maxTokens: 16 }
  );
  const p = reply.provider || settings.primary();
  return {
    reply: reply.content,
    provider: p.id,
    providerLabel: p.label,
    model: p.model,
    baseUrl: p.baseUrl,
  };
}

/** Server-only credentials for in-app jobs; never send this object to the browser. */
function serverCredentials() {
  const p = settings.groq();
  return { apiKey: p.apiKey, baseUrl: p.baseUrl, source: p.source };
}

function status() {
  if (!index) buildIndex();
  const selected = settings.provider();
  const active = settings.active(selected);
  const primary = active || settings.primary(selected);
  const all = PROVIDER_ORDER.map((id) => {
    const p = settings.one(id);
    return { ...providerPublic(p), active: Boolean(active && active.id === id), selected: selected === id };
  });
  return {
    enabled: Boolean(active),
    provider: selected,
    providerLabel: providerLabel(selected),
    activeProvider: active ? active.id : "",
    activeProviderLabel: active ? active.label : "",
    model: primary.model,
    baseUrl: primary.baseUrl,
    source: active ? active.source : "none",
    keyHint: keyHint(active ? active.apiKey : ""),
    providers: all,
    knowledgeChunks: index ? index.chunks.length : 0,
    tools: TOOL_NAMES,
    webSearch: websearch.status(),
    agents: Object.entries(AGENTS).map(([id, a]) => ({ id, title: a.title })),
  };
}

module.exports = {
  ask,
  runAgent,
  status,
  serverCredentials,
  retrieve,
  buildIndex,
  testConnection,
  resetConversation,
  AGENTS,
};
