/**
 * Small persistent state for the watcher.
 *
 * Without this, every deploy resets the "already alerted" memory and the same
 * zone alerts fire again. That was showing up as duplicate Discord messages
 * after each restart.
 *
 * This file is rewritten by the watch cycle and almost never actually changes:
 * the memo is the last alert per market, and a quiet cycle produces the same
 * JSON as the one before it. On a folder billed per operation the save itself
 * was the cost, so two things here are cheap on purpose. The parsed copy is held
 * for five minutes like the other read-only-ish ledgers (a save drops it, so
 * nothing this process writes is ever hidden), and a save whose bytes match the
 * last ones this process wrote never reaches the folder at all — not even as the
 * comparison read atomicWrite.js would otherwise spend to find that out.
 */

const cycleCache = require("./cycleCache");
const { writeJson } = require("./atomicWrite");

const FILE = require("./stateDir").file("state.json");

const STATE_REFRESH_MS = 5 * 60 * 1000;

function parse() {
  try {
    const fs = require("fs");
    const raw = fs.readFileSync(FILE, "utf-8").trim();
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

/** A copy per caller: a cancelled map here must never become the cache. */
function load() {
  return structuredClone(cycleCache.get("state.json", parse, { ttl: STATE_REFRESH_MS }));
}

// The bytes this process last wrote. A cycle that produces the same memo is not
// a change, and the folder does not need to hear about it.
let lastText = null;

function save(state) {
  const text = JSON.stringify(state, null, 0);
  if (text === lastText) {
    cycleCache.drop("state.json");
    return false;
  }
  try {
    writeJson(FILE, state, 0);
    lastText = text;
    return true;
  } catch {
    return false;
  }
}

module.exports = { load, save, FILE };
