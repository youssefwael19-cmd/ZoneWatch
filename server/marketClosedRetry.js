/**
 * Retry a daily-rule order refused with MARKET_CLOSED (retcode 10018).
 *
 * One Discord signal per bar stays the rule. If the broker refuses the order
 * because its market is still closed, the daily bar is kept and the order is
 * tried once at the next real Exness open. The retry only runs inside a short
 * window after that open, and only when the open is close enough to wait for.
 */
const RETRY_WINDOW_MS = 15 * 60 * 1000;
const MAX_OPEN_WAIT_MS = 2 * 60 * 60 * 1000;

const MARKET_CLOSED_RE = /\bMARKET_CLOSED\b|retcode\s*10018|\(10018\)|\b10018\b/i;

function isMarketClosedRefusal(reason) {
  return MARKET_CLOSED_RE.test(String(reason || ""));
}

/**
 * Build a pending retry, or null when it should not be scheduled.
 *
 * refusedAtMs  time the broker refused the order
 * nextOpenMs   next full-open minute (at or after refusedAtMs)
 * openedAtMs   when the current open session started, when market was open
 */
function planRetry({ symbol, signal, refusedAtMs, nextOpenMs, openedAtMs = null }) {
  if (!symbol || !signal || !Number.isFinite(refusedAtMs)) return null;
  const openAtMs = Number.isFinite(openedAtMs) ? openedAtMs : nextOpenMs;
  if (!Number.isFinite(openAtMs)) return null;
  const waitMs = Math.max(0, openAtMs - refusedAtMs);
  if (waitMs > MAX_OPEN_WAIT_MS) return null;
  const retryFromMs = Number.isFinite(nextOpenMs) ? Math.max(refusedAtMs, nextOpenMs) : refusedAtMs;
  if (retryFromMs - openAtMs > RETRY_WINDOW_MS) return null;
  return {
    key: `${symbol}|${signal.signalBarAt || ""}`,
    symbol,
    signal,
    refusedAt: new Date(refusedAtMs).toISOString(),
    openAt: new Date(openAtMs).toISOString(),
    retryFromMs,
    openAtMs,
    expiresAtMs: openAtMs + RETRY_WINDOW_MS,
  };
}

function dueAction(pending, nowMs = Date.now()) {
  if (!pending || !Number.isFinite(pending.retryFromMs) || !Number.isFinite(pending.expiresAtMs)) {
    return "expire";
  }
  if (nowMs < pending.retryFromMs) return "wait";
  if (nowMs > pending.expiresAtMs) return "expire";
  return "retry";
}

/**
 * Take the retries that are due now. A due retry is removed before it is
 * returned, so one bar can only be retried once. Expired retries are dropped.
 */
function dueEntries(map, nowMs = Date.now()) {
  const due = [];
  if (!map || typeof map.entries !== "function") return due;
  for (const [key, pending] of [...map.entries()]) {
    const action = dueAction(pending, nowMs);
    if (action === "expire") {
      map.delete(key);
    } else if (action === "retry") {
      map.delete(key);
      due.push(pending);
    }
  }
  return due;
}

module.exports = {
  RETRY_WINDOW_MS,
  MAX_OPEN_WAIT_MS,
  isMarketClosedRefusal,
  planRetry,
  dueAction,
  dueEntries,
};
