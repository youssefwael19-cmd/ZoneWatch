/**
 * Two clear books for the scorecard and journal:
 *   Old trades   — every historical, backtest and test trade.
 *   Exness orders — only orders really sent to the Exness demo account through
 *                   the TickerAll direct API.
 *
 * Classification reads the executor's own order record. A direct order is only
 * written after the broker accepted it (see executor.place), so mode === "direct"
 * is the durable marker that an order really left the app. Paper, bridge and
 * shadow rows never match. Read-only: nothing here writes state or changes an
 * order.
 */

const marketscope = require("./marketscope");

const EXNESS_LABEL = "Exness orders";
const OLD_LABEL = "Old trades";

function isExnessOrder(order) {
  return Boolean(order && order.mode === "direct");
}

function orderR(order) {
  const pnl = Number(order && order.pnl);
  const risk = Number(order && order.riskMoney);
  if (Number.isFinite(pnl) && Number.isFinite(risk) && risk > 0) {
    return Number((pnl / risk).toFixed(4));
  }
  return 0;
}

function outcomeOf(order) {
  if (order && ["win", "loss", "breakeven"].includes(order.outcome)) return order.outcome;
  const r = orderR(order);
  return r > 0 ? "win" : r < 0 ? "loss" : "breakeven";
}

function rowTime(row) {
  if (!row) return NaN;
  // Journal and tracker ids end in the signal timestamp. That is the same
  // clock as the executor order's signalAt; openedAt can be the signal bar
  // time and must not be preferred over it.
  const id = String(row.id || "");
  const tail = id.split("|").pop();
  const fromId = new Date(tail).getTime();
  if (Number.isFinite(fromId)) return fromId;
  const direct = row.signalAt || row.at || row.openedAt;
  if (direct) {
    const t = new Date(direct).getTime();
    if (Number.isFinite(t)) return t;
  }
  return NaN;
}

function orderTime(order) {
  const t = new Date((order && (order.signalAt || order.openedAt)) || 0).getTime();
  return Number.isFinite(t) ? t : NaN;
}

/** Is this tracker/journal row the signal behind one of the Exness orders? */
function matchesAnyOrder(row, orders) {
  if (!row || !Array.isArray(orders)) return false;
  const rt = rowTime(row);
  if (!Number.isFinite(rt)) return false;
  for (const order of orders) {
    if (!isExnessOrder(order)) continue;
    if (String(row.symbol || "") !== String(order.symbol || "")) continue;
    if (String(row.side || "") !== String(order.side || "")) continue;
    const ot = orderTime(order);
    if (Number.isFinite(ot) && Math.abs(rt - ot) <= 120000) return true;
  }
  return false;
}

/** Statistics over closed rows, using net R (rNet) when present. */
function summarizeClosed(closedRows) {
  const closed = (Array.isArray(closedRows) ? closedRows : [])
    .filter((h) => h && ["win", "loss", "breakeven"].includes(h.outcome))
    .filter((h) => marketscope.isAppMarket(h.symbol))
    .slice()
    .sort((a, b) => new Date(a.closedAt || 0) - new Date(b.closedAt || 0));

  let running = 0;
  let peak = 0;
  let maxDrawdown = 0;
  let streak = 0;
  let worstStreak = 0;
  const series = [];
  const byMarket = new Map();

  for (const t of closed) {
    const r = Number(t.rNet != null ? t.rNet : t.rMultiple) || 0;
    running += r;
    peak = Math.max(peak, running);
    maxDrawdown = Math.min(maxDrawdown, running - peak);
    if (r > 0) streak = 0;
    else if (r < 0) {
      streak += 1;
      worstStreak = Math.max(worstStreak, streak);
    }
    series.push({ at: t.closedAt, r, cumulative: Number(running.toFixed(3)), symbol: t.symbol });
    const row = byMarket.get(t.symbol) || { symbol: t.symbol, n: 0, wins: 0, breakevens: 0, totalR: 0 };
    row.n += 1;
    if (r > 0) row.wins += 1;
    if (r === 0) row.breakevens += 1;
    row.totalR += r;
    byMarket.set(t.symbol, row);
  }

  const wins = closed.filter((h) => h.outcome === "win").length;
  const losses = closed.filter((h) => h.outcome === "loss").length;
  const breakevens = closed.filter((h) => h.outcome === "breakeven").length;

  return {
    count: closed.length,
    wins,
    losses,
    breakevens,
    winrate: closed.length ? Number(((wins / closed.length) * 100).toFixed(1)) : null,
    totalR: Number(running.toFixed(2)),
    avgR: closed.length ? Number((running / closed.length).toFixed(3)) : null,
    maxDrawdownR: Number(maxDrawdown.toFixed(2)),
    worstLosingStreak: worstStreak,
    series,
    byMarket: [...byMarket.values()]
      .map((m) => ({
        ...m,
        winrate: Number(((m.wins / m.n) * 100).toFixed(1)),
        totalR: Number(m.totalR.toFixed(2)),
      }))
      .sort((a, b) => b.totalR - a.totalR),
  };
}

function mapOrder(order, open) {
  const r = orderR(order);
  return {
    id: order.id || null,
    at: order.signalAt || order.openedAt || null,
    openedAt: order.openedAt || null,
    closedAt: order.closedAt || null,
    symbol: order.symbol || null,
    brokerSymbol: order.brokerSymbol || null,
    side: order.side || null,
    lots: order.lots != null ? order.lots : null,
    entry: order.entry != null ? order.entry : null,
    exit: order.exit != null ? order.exit : null,
    stop: order.stop != null ? order.stop : null,
    target: order.target != null ? order.target : null,
    pnl: order.pnl != null ? Number(order.pnl) : null,
    riskMoney: order.riskMoney != null ? Number(order.riskMoney) : null,
    rNet: open ? null : r,
    rMultiple: open ? null : r,
    outcome: open ? null : outcomeOf(order),
    status: open ? "open" : "closed",
    mode: order.mode || null,
    brokerOrderId: order.brokerOrderId || null,
    brokerTradeId: order.brokerTradeId || null,
    source: order.source || null,
  };
}

/**
 * Build the Exness orders section from the executor's direct book.
 * `account` is the broker account snapshot (balance/equity) if available.
 */
function exnessSection(book, account) {
  const openRaw = ((book && book.open) || []).filter(isExnessOrder).filter((o) => marketscope.isAppMarket(o.symbol));
  const closedRaw = ((book && book.closed) || []).filter(isExnessOrder).filter((o) => marketscope.isAppMarket(o.symbol));
  const closedMapped = closedRaw
    .map((o) => mapOrder(o, false))
    .filter((o) => ["win", "loss", "breakeven"].includes(o.outcome));
  const stats = summarizeClosed(closedMapped);

  const dayStart = Date.UTC(
    new Date().getUTCFullYear(),
    new Date().getUTCMonth(),
    new Date().getUTCDate()
  );
  const dayClosed = closedRaw.filter((o) => {
    const t = new Date(o.closedAt || 0).getTime();
    return Number.isFinite(t) && t >= dayStart;
  });

  const acct = account || (book && book.account) || null;
  const balance = acct && Number.isFinite(Number(acct.balance)) ? Number(acct.balance) : null;
  const equity = acct && Number.isFinite(Number(acct.equity)) ? Number(acct.equity) : balance;

  return {
    label: EXNESS_LABEL,
    description: "Only orders really sent to the Exness demo account via TickerAll direct orders.",
    ...stats,
    balance,
    equity,
    balanceOwner: EXNESS_LABEL,
    openCount: openRaw.length,
    openOrders: openRaw.map((o) => mapOrder(o, true)),
    closedOrders: closedMapped.slice().reverse(),
    dayRealized: Number(dayClosed.reduce((a, o) => a + (Number(o.pnl) || 0), 0).toFixed(2)),
    dayClosed: dayClosed.length,
    dayWins: dayClosed.filter((o) => outcomeOf(o) === "win").length,
    dayLosses: dayClosed.filter((o) => outcomeOf(o) === "loss").length,
  };
}

function oldSection(summary) {
  return {
    ...summary,
    label: OLD_LABEL,
    description: "All historical, backtest and test trades.",
  };
}

module.exports = {
  EXNESS_LABEL,
  OLD_LABEL,
  isExnessOrder,
  matchesAnyOrder,
  orderR,
  summarizeClosed,
  exnessSection,
  oldSection,
};
