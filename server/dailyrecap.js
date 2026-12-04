/**
 * The daily recap: one Discord message a day that says where the app stands.
 *
 * Distinct from the weekly recap (a record of closed signals) and from the old
 * conditional digest: this one is sent every day at the same time whether or not
 * anything happened, because "nothing happened, here is why" is the answer to
 * the question you actually ask at the end of a trading day. The text is built
 * from summaries passed in, so it can be tested without a running app.
 */

const fs = require("fs");
const path = require("path");
const { writeJson } = require("./atomicWrite");
const cycleCache = require("./cycleCache");

const FILE = require("./stateDir").file("dailyrecap.json");
const SEND_HOUR_UTC = 21;
const MAX_CHARS = 1900;

// Asked once every watch cycle and changed once a day, so the parse is held for
// five minutes; a save drops it, so a day that was just marked sent is never
// served as unsent.
const SAVED_REFRESH_MS = 5 * 60 * 1000;

function parseSaved() {
  try {
    const raw = fs.readFileSync(FILE, "utf-8").trim();
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function readState() {
  const saved = cycleCache.get("dailyrecap.json", parseSaved, { ttl: SAVED_REFRESH_MS });
  return { lastSentDay: saved.lastSentDay || null };
}

function writeState(state) {
  try {
    writeJson(FILE, state, 2);
  } catch {}
}

function dayKey(date = new Date()) {
  return date.toISOString().slice(0, 10);
}

/** Due once a day, at or after the send hour, and never twice. */
function shouldSend(now = new Date()) {
  if (readState().lastSentDay === dayKey(now)) return false;
  return now.getUTCHours() >= SEND_HOUR_UTC;
}

function markSent(now = new Date()) {
  writeState({ lastSentDay: dayKey(now) });
}

function money(value) {
  const n = Number(value) || 0;
  return `${n < 0 ? "-" : ""}$${Math.abs(n).toFixed(2)}`;
}

/** The same money format, with a leading + when it is a gain. */
function signed(value) {
  const n = Number(value) || 0;
  return `${n > 0 ? "+" : ""}${money(n)}`;
}

function startOfDayUtc(now) {
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
}

/** Trades that closed since midnight UTC, and what they were worth. */
function closedToday(history, now) {
  const from = startOfDayUtc(now);
  const rows = (Array.isArray(history) ? history : []).filter((h) => {
    if (!h.closedAt) return false;
    const at = new Date(h.closedAt).getTime();
    return Number.isFinite(at) && at >= from;
  });
  const wins = rows.filter((h) => h.outcome === "win").length;
  const losses = rows.filter((h) => h.outcome === "loss").length;
  const expired = rows.filter((h) => h.outcome === "expired").length;
  const totalR = rows.reduce((sum, h) => sum + (Number(h.rMultiple) || 0), 0);
  return { rows, wins, losses, expired, totalR: Number(totalR.toFixed(2)) };
}

/** Distance to the nearest zone, phrased for a human reading a phone. */
function describeNearest(row) {
  if (!row) return null;
  const side = row.inZone ? "inside" : `${row.distance} away`;
  return `${row.symbol} ${side} of ${row.type} ${row.low}–${row.high}`;
}

function buildRecap({
  journal = {},
  exec = {},
  shadow = null,
  history = [],
  openTrades = 0,
  nearest = [],
  proven = [],
  feed = {},
  quotes = [],
  zoneCount = 0,
  autoZoneCount = 0,
  brokenCount = 0,
  now = new Date(),
}) {
  const lines = [];
  const day = now.toUTCString().slice(0, 16);
  lines.push(`**Zone Watch · daily recap · ${day} UTC**`);

  const stale = feed && feed.stale;
  lines.push(
    `Feed: ${quotes.length} market${quotes.length === 1 ? "" : "s"} · ${zoneCount} zone${
      zoneCount === 1 ? "" : "s"
    } (${autoZoneCount} auto)${stale ? ` · **stale${feed.ageMinutes ? ` ${feed.ageMinutes}m` : ""}**` : " · live"}.`
  );

  const sent = Number(journal.sent) || 0;
  const held = Number(journal.held) || 0;
  lines.push(
    `Alerts: ${sent} sent${held ? `, ${held} held by a gate` : ""}${brokenCount ? ` · ${brokenCount} zone${brokenCount === 1 ? "" : "s"} broke` : ""}.`
  );

  const today = closedToday(history, now);
  const record = [];
  record.push(`${today.wins}W/${today.losses}L`);
  if (today.expired) record.push(`${today.expired} expired`);
  if (today.rows.length) record.push(`${today.totalR > 0 ? "+" : ""}${today.totalR}R`);
  lines.push(
    `Signals: ${today.rows.length} closed today (${record.join(", ")}) · ${openTrades} open now.`
  );

  if (exec.enabled) {
    const pnl = Number(exec.dayRealized) || 0;
    // Wins and losses in money, not R: the paper account is the thing being
    // judged, so the day's record belongs on the same line as its equity.
    const tradeRecord = Number(exec.dayClosed)
      ? ` · ${exec.dayWins || 0}W/${exec.dayLosses || 0}L${
          exec.dayBest == null
            ? ""
            : ` (best ${signed(exec.dayBest)}, worst ${signed(exec.dayWorst)})`
        }`
      : " · no closed trades";
    lines.push(
      `Auto-trading (${exec.mode}): equity ${exec.equity == null ? "—" : money(exec.equity)} · today ${signed(pnl)}${tradeRecord} · ${
        exec.openCount || 0
      } open, ${exec.closedCount || 0} closed all time${exec.killSwitch ? ` · **stopped: ${exec.killReason || "by hand"}**` : ""}.`
    );
  } else {
    lines.push("Auto-trading: off.");
  }

  // Stops that disagree between the app and the broker. This is the one thing
  // that is invisible in the money: a trade can look protected in the app while
  // the account holds nothing, so it belongs in the daily record next to the
  // equity rather than only in the Trading panel.
  const drift = Array.isArray(exec.stopDrift) ? exec.stopDrift : [];
  const repairs = Array.isArray(exec.stopRepairs) ? exec.stopRepairs : [];
  if (drift.length || repairs.length) {
    const parts = [];
    if (drift.length) {
      const shown = drift.slice(0, 3).map((d) => {
        const broker = d.brokerStop == null ? "no stop" : d.brokerStop;
        return `${d.symbol} ${d.side} (broker ${broker}, app ${d.appStop})`;
      });
      const more = drift.length > shown.length ? ` +${drift.length - shown.length} more` : "";
      parts.push(`**${drift.length} mismatch${drift.length === 1 ? "" : "es"}** — ${shown.join(", ")}${more}`);
    }
    const resent = repairs.filter((r) => r.action !== "adopted" && r.ok).length;
    if (resent) parts.push(`${resent} stop${resent === 1 ? "" : "s"} re-sent to the broker`);
    // A correction the app made by taking the broker's tighter stop is still a
    // correction: the position is now protected where the terminal says it is,
    // and saying nothing would make the app's stop look like it never changed.
    const adopted = repairs.filter((r) => r.action === "adopted");
    if (adopted.length) {
      const shown = adopted.slice(0, 2).map((r) => `${r.symbol} ${r.side} ${r.to} tighter than ${r.from}`);
      const more = adopted.length > shown.length ? ` +${adopted.length - shown.length} more` : "";
      parts.push(`${adopted.length} stop${adopted.length === 1 ? "" : "s"} adopted from the broker (${shown.join(", ")}${more})`);
    }
    const refused = repairs.filter((r) => r.action !== "adopted" && !r.ok);
    if (refused.length) {
      parts.push(
        `**${refused.length} re-send${refused.length === 1 ? "" : "s"} refused** (${refused[0].symbol || "?"}: ${
          refused[0].reason || "no reason given"
        })`
      );
    }
    lines.push(`Stops: ${parts.join(" · ")}.`);
  }

  // The experiment on the other side of the gate, in the same money and the
  // same units, so holding a setup back can be judged rather than assumed.
  if (shadow && shadow.enabled && (shadow.closedCount || shadow.openCount || shadow.refusedToday)) {
    const shadowPnl = Number(shadow.dayRealized) || 0;
    const shadowRecord = Number(shadow.dayClosed)
      ? ` · ${shadow.dayWins || 0}W/${shadow.dayLosses || 0}L${
          shadow.dayBest == null
            ? ""
            : ` (best ${signed(shadow.dayBest)}, worst ${signed(shadow.dayWorst)})`
        }`
      : " · no closed trades";
    // Setups too wide to size never became trades, so without this the daily
    // record silently reads as everything the book saw.
    const skipped = Number(shadow.refusedToday) || 0;
    const skipNote = skipped
      ? ` · ${skipped} setup${skipped === 1 ? "" : "s"} skipped by sizing`
      : "";
    lines.push(
      `Shadow, gate-rejected: equity ${shadow.equity == null ? "—" : money(shadow.equity)} · today ${signed(shadowPnl)}${shadowRecord} · ${
        shadow.openCount || 0
      } open, ${shadow.closedCount || 0} closed all time${skipNote}${shadow.killSwitch ? ` · **stopped: ${shadow.killReason || "by hand"}**` : ""}.`
    );
  }

  lines.push(
    proven.length
      ? `Gate: ${proven.length} market${proven.length === 1 ? "" : "s"} cleared (${proven.join(", ")}).`
      : "Gate: nothing cleared — the app is staying quiet."
  );

  const closest = nearest.map(describeNearest).filter(Boolean).slice(0, 3);
  if (closest.length) lines.push(`Closest to a zone: ${closest.join(" · ")}.`);

  const text = lines.join("\n");
  return text.length > MAX_CHARS ? `${text.slice(0, MAX_CHARS - 1)}…` : text;
}

/**
 * Build from the app's own objects, so the scheduler and the assistant's preview
 * cannot drift apart and describe the same day differently.
 */
function fromApp({ journal, exec, shadow = null, history = [], openTrades = 0, proven = [], live = {} }) {
  const zones = Array.isArray(live.zones) ? live.zones : [];
  return buildRecap({
    journal,
    exec,
    shadow,
    history,
    openTrades,
    proven,
    nearest: Object.values(live.nearest || {}),
    feed: live.feed,
    quotes: live.quotes || [],
    zoneCount: zones.length,
    autoZoneCount: zones.filter((z) => z.source === "auto").length,
    brokenCount: (live.brokenZones || []).length,
  });
}

module.exports = {
  buildRecap,
  fromApp,
  shouldSend,
  markSent,
  dayKey,
  readState,
  closedToday,
  SEND_HOUR_UTC,
};
