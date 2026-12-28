/**
 * Durable record of every direct-order attempt, placed or skipped.
 *
 * The executor used to report a skipped order only to the console, so a restart
 * erased why a signal did not become an Exness order. This keeps the last 100
 * attempts in the app's own state folder. The file is mirrored by the state
 * store like every other state file, so a deploy does not erase it either.
 */

const fs = require("fs");
const { writeJson } = require("./atomicWrite");
const stateDir = require("./stateDir");

const FILE = stateDir.file("orderattempts.json");
const MAX_ROWS = 100;

function parse() {
  try {
    const raw = fs.readFileSync(FILE, "utf-8").trim();
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function read() {
  return parse().filter((row) => row && typeof row === "object").slice(-MAX_ROWS);
}

/**
 * Append one attempt and keep only the newest 100 rows. Returns the row that
 * was stored, or null when the write failed. A failed write must never break
 * an order or a watch cycle, so the error is swallowed and the row is still
 * returned in memory for this process.
 */
function record(entry) {
  const row = {
    symbol: entry.symbol || null,
    side: entry.side || null,
    ruleId: entry.ruleId || null,
    lots: entry.lots == null ? null : Number(entry.lots),
    riskMoney: entry.riskMoney == null ? null : Number(entry.riskMoney),
    percentOfEquity: entry.percentOfEquity == null ? null : Number(entry.percentOfEquity),
    at: entry.at || new Date().toISOString(),
    result: entry.result === "placed" ? "placed" : "skipped",
    brokerOrderId: entry.result === "placed" ? entry.brokerOrderId || null : null,
    reason: entry.result === "placed" ? null : String(entry.reason || "skipped"),
  };
  const rows = [...read(), row].slice(-MAX_ROWS);
  try {
    writeJson(FILE, rows, 0, { compare: false });
  } catch {
    /* visibility must not block trading */
  }
  return row;
}

/** Newest first, for the Trade tab table and /api/money. */
function list() {
  return read()
    .slice()
    .reverse();
}

module.exports = { record, list, FILE, MAX_ROWS };
