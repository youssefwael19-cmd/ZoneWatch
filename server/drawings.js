/**
 * The owner's own drawings for the Watch chart.
 *
 * Three small kinds, one per market: a price level, a trendline between two
 * prices, and a zone between a low and a high. They live in drawings.json next
 * to the other state files, so a restart keeps them and the state store mirrors
 * them across a deploy. Nothing here touches trading rules, sizing, the guard
 * or market hours: these are lines on a chart.
 */

const fs = require("fs");
const crypto = require("crypto");
const stateDir = require("./stateDir");
const { writeJson: atomicWriteJson } = require("./atomicWrite");
const marketscope = require("./marketscope");

const FILE = "drawings.json";
const TYPES = ["level", "trendline", "zone"];
const MAX_DRAWINGS = 300;
const MAX_LABEL = 80;

function filePath() {
  return stateDir.file(FILE);
}

function readAll() {
  try {
    const raw = fs.readFileSync(filePath(), "utf-8").trim();
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((d) => d && d.id && marketscope.isAppMarket(d.symbol) && TYPES.includes(d.type));
  } catch {
    return [];
  }
}

function saveAll(drawings) {
  atomicWriteJson(filePath(), drawings.slice(-MAX_DRAWINGS), 2);
}

function list(symbol) {
  const wanted = symbol ? String(symbol).toUpperCase() : null;
  const rows = readAll();
  return wanted ? rows.filter((d) => d.symbol === wanted) : rows;
}

function isNum(value) {
  return Number.isFinite(Number(value)) && String(value).trim() !== "";
}

function normalise(input) {
  const src = input && typeof input === "object" ? input : {};
  const symbol = String(src.symbol || "").toUpperCase();
  const type = String(src.type || "").toLowerCase();
  const errors = [];

  if (!symbol) errors.push("symbol is required");
  else if (!marketscope.isAppMarket(symbol)) {
    errors.push(`${symbol} is not an app market. Allowed: ${marketscope.APP_MARKETS.join(", ")}`);
  }
  if (!TYPES.includes(type)) errors.push('type must be "level", "trendline" or "zone"');

  const drawing = {
    id: src.id || crypto.randomUUID(),
    symbol,
    type,
    label: String(src.label || "").trim().slice(0, MAX_LABEL),
    createdAt: src.createdAt || new Date().toISOString(),
    source: src.source === "assistant" ? "assistant" : "manual",
  };

  if (type === "level") {
    if (!isNum(src.price)) errors.push("price is required for a level");
    else drawing.price = Number(src.price);
    if (!drawing.label && Number.isFinite(drawing.price)) drawing.label = `Level ${drawing.price}`;
  } else if (type === "trendline") {
    const p1 = src.price1 !== undefined ? src.price1 : src.from !== undefined ? src.from : src.start;
    const p2 = src.price2 !== undefined ? src.price2 : src.to !== undefined ? src.to : src.end;
    if (!isNum(p1) || !isNum(p2)) errors.push("price1 and price2 are required for a trendline");
    else {
      drawing.price1 = Number(p1);
      drawing.price2 = Number(p2);
      if (!drawing.label) drawing.label = `Trendline ${drawing.price1} → ${drawing.price2}`;
    }
  } else if (type === "zone") {
    if (!isNum(src.low) || !isNum(src.high)) errors.push("low and high are required for a zone");
    else {
      drawing.low = Math.min(Number(src.low), Number(src.high));
      drawing.high = Math.max(Number(src.low), Number(src.high));
      if (!drawing.label) drawing.label = `Zone ${drawing.low}–${drawing.high}`;
    }
  }

  if (errors.length) {
    const err = new Error(errors.join("; "));
    err.status = 400;
    throw err;
  }
  return drawing;
}

function add(input) {
  const drawing = normalise(input);
  const all = readAll();
  all.push(drawing);
  saveAll(all);
  return drawing;
}

function remove(query) {
  const q = query && typeof query === "object" ? query : {};
  const all = readAll();
  const id = String(q.id || "").trim();
  const symbol = String(q.symbol || "").toUpperCase();
  const type = String(q.type || "").toLowerCase();
  const label = String(q.label || "").trim().toLowerCase();

  let index = -1;
  if (id) {
    index = all.findIndex((d) => d.id === id);
  } else if (symbol && (label || type)) {
    index = all.findIndex(
      (d) =>
        d.symbol === symbol &&
        (!type || d.type === type) &&
        (!label || String(d.label || "").toLowerCase() === label)
    );
  }
  if (index === -1) {
    const hint = id ? `no drawing with id "${id}"` : "give an id, or a symbol with a label or type";
    return { ok: false, error: hint, remaining: all.length };
  }
  const [removed] = all.splice(index, 1);
  saveAll(all);
  return { ok: true, removed, remaining: all.length };
}

module.exports = { FILE, TYPES, list, normalise, add, remove };
