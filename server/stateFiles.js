/**
 * One folder read for the ten ledgers that are only ever looked at.
 *
 * /api/state-io showed the shape of the bill: every one of these ten files was
 * asked for on its own five-minute refresh, so a run paid ten reads to learn
 * that none of them had changed — nine hundred kilobyte-sized operations a day
 * for documents this process alone writes, and writes rarely.
 *
 * So they share one document. coldstate.json holds the text of all ten, and a
 * refresh reads that single file instead of the ten it describes. The member
 * files stay exactly what they were — the ledger a person opens, the file a
 * backup copies, the thing a restart reads — and this bundle is never a second
 * source of truth:
 *
 *   boot        the ten members are read once and the bundle is written from
 *               them, so a restart always starts from the real files
 *   text(name)  the first ask in a refresh window reads coldstate.json (one
 *               operation), every ask after it is served from memory
 *   noteWrite   atomicWrite.js reports every save of a member; the new text is
 *               held at once (so a reader after the save never sees the older
 *               copy) and the bundle is rewritten on the next refresh
 *
 * What this costs: a hand edit of one of these files is no longer picked up on
 * a five-minute tick, because the tick re-reads the bundle rather than the
 * member. They are internal ledgers — the paper book, the signals tracker, the
 * recaps, the health record — and the file a person edits is settings.json,
 * which is not in here. A restart reads every member again, so an edit at the
 * host is never lost, only late.
 */

const fs = require("fs");
const stateDir = require("./stateDir");

/** The bundle: one read replaces the ten below. */
const BUNDLE = "coldstate.json";

/** How long the bundle is served before the folder is asked again. */
const REFRESH_MS = 5 * 60 * 1000;

/**
 * The members. Ten files that are read on a schedule and written only when
 * something real happens: the executor's paper book, the shadow book, the
 * signals tracker, the standing promotions, the component health record, the
 * weekly and daily recaps, the paper review, and the two journals.
 */
const MEMBERS = [
  "executor.json",
  "shadow.json",
  "signals.json",
  "promotions.json",
  "health.json",
  "recap.json",
  "dailyrecap.json",
  "paperreview.json",
  "journal.json",
  "botjournal.json",
];
const MEMBER_SET = new Set(MEMBERS);

/* name -> text, and when that snapshot is due to be re-read. */
let held = null;
/** A member changed since the bundle on disk was last written. */
let dirty = false;

function memberPath(name) {
  return stateDir.file(name);
}

function bundlePath() {
  return stateDir.file(BUNDLE);
}

function readMember(name) {
  try {
    return fs.readFileSync(memberPath(name), "utf-8");
  } catch {
    // A member that has never been written is an empty document, exactly as it
    // read before this module existed.
    return "";
  }
}

/** The bundle as stored, or null when it is missing or not readable as one. */
function readBundle() {
  try {
    const raw = fs.readFileSync(bundlePath(), "utf-8").trim();
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    if (!parsed.files || typeof parsed.files !== "object") return null;
    return parsed.files;
  } catch {
    return null;
  }
}

/**
 * Write the bundle. Not through atomicWrite.js on purpose: this is a cache of
 * bytes that are also on disk under their own names, so it has no business in
 * the state mirror and its own save should not be reported as a member's.
 */
function saveBundle(text) {
  const target = bundlePath();
  const tmp = `${target}.${process.pid}.tmp`;
  try {
    const doc = { at: new Date().toISOString(), files: Object.fromEntries(text) };
    fs.writeFileSync(tmp, JSON.stringify(doc), "utf-8");
    fs.renameSync(tmp, target);
    dirty = false;
    return true;
  } catch {
    try {
      fs.unlinkSync(tmp);
    } catch {}
    return false;
  }
}

/** First read: the members are the truth, so start from them. */
function seed() {
  const text = new Map();
  for (const name of MEMBERS) text.set(name, readMember(name));
  held = { expiresAt: Date.now() + REFRESH_MS, text };
  saveBundle(text);
  return held;
}

/**
 * A window has run out: take the bundle as the new snapshot.
 *
 * If this process changed a member since the bundle was written, memory is the
 * newer copy — reading the older document back over it would undo a save. In
 * that case the bundle is rewritten from memory instead, and the window moves
 * on.
 */
function refresh() {
  if (!held) return seed();

  if (dirty) {
    saveBundle(held.text);
    held.expiresAt = Date.now() + REFRESH_MS;
    return held;
  }

  const files = readBundle();
  const text = new Map();
  let missing = !files;
  for (const name of MEMBERS) {
    const stored = files && typeof files[name] === "string" ? files[name] : null;
    if (stored == null) {
      // A bundle written before this file joined it. Read the member once and
      // fill the document in, so the next window is a single read again.
      missing = true;
      text.set(name, readMember(name));
    } else {
      text.set(name, stored);
    }
  }
  held = { expiresAt: Date.now() + REFRESH_MS, text };
  if (missing) saveBundle(text);
  return held;
}

/** The text of one member, as the file would have returned it. */
function text(name) {
  if (!MEMBER_SET.has(name)) throw new Error(`${name} is not a bundled state file`);
  if (!held || Date.now() >= held.expiresAt) refresh();
  return held.text.get(name) || "";
}

/**
 * A member has just been saved. Hold the new text so the next reader in this
 * process sees it without asking the folder, and let the next refresh put it in
 * the bundle — one write per window in which something actually changed, never
 * one per save.
 */
function noteWrite(name, value) {
  if (!MEMBER_SET.has(name) || !held) return;
  held.text.set(name, value);
  dirty = true;
}

/**
 * Forget the held copy, so the next ask reads the members from disk again. For
 * a test that writes a member file directly, which is what an edit made outside
 * this process looks like.
 */
function reset() {
  held = null;
  dirty = false;
}

/** What is held right now, for a test or a readout. */
function stats() {
  return {
    bundle: BUNDLE,
    members: MEMBERS,
    loaded: Boolean(held),
    dirty,
    expiresAt: held ? new Date(held.expiresAt).toISOString() : null,
    bytes: held
      ? [...held.text.values()].reduce((sum, value) => sum + Buffer.byteLength(value || ""), 0)
      : 0,
  };
}

module.exports = { BUNDLE, MEMBERS, REFRESH_MS, text, noteWrite, reset, stats };
