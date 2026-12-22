/**
 * ZoneWatch EA adapter — the free path after the Atlaas trial.
 *
 * The EA running on the MT5 terminal polls /api/ea/poll and runs orders the
 * app queues through server/eabridge.js. This adapter gives the executor the
 * same shape as oanda.js, atlaas.js and ctrader.js, so setting
 * direct.provider = "ea" keeps every executor guard untouched.
 *
 * Demo only: NO write is sent unless the EA's latest account report says the
 * terminal is a DEMO account.
 */

const eabridge = require("../eabridge");
const atlaas = require("./atlaas");

const NAME = "ZoneWatch EA (MT5)";

function configured() {
  return eabridge.configured();
}

function appSymbol(terminalSymbol) {
  return atlaas.symbolForInstrument(String(terminalSymbol || "").toUpperCase());
}

function terminalSymbol(appSymbolName) {
  return atlaas.symbolBase(appSymbolName);
}

function mapPosition(row) {
  return {
    ticket: row.ticket,
    positionId: row.positionId || row.ticket,
    symbol: appSymbol(row.symbol),
    side: row.side,
    lots: row.lots,
    entry: row.entry,
    sl: row.sl,
    tp: row.tp,
    profit: row.profit,
    magic: row.magic,
  };
}

async function account() {
  if (!eabridge.configured()) return { ok: false, error: "no EA token configured" };
  if (!eabridge.online()) return { ok: false, error: "the EA has not polled recently" };
  const status = eabridge.status();
  const acc = status.account;
  if (!acc) return { ok: false, error: "the EA has not reported the account yet" };
  return {
    ok: true,
    account: {
      login: acc.login,
      server: acc.server,
      currency: acc.currency || "USD",
      balance: acc.balance,
      equity: acc.equity,
      demo: eabridge.demoConfirmed(),
      tradeMode: acc.tradeMode || null,
      positions: eabridge.status().account ? storePositions().slice(0, 25) : [],
    },
  };
}

function storePositions() {
  // eabridge keeps the raw array private to status(); read the same shape via
  // openTradesFor through a small accessor exposed below.
  return eabridge.__positions ? eabridge.__positions() : [];
}

async function openTrades() {
  if (!eabridge.configured()) return { ok: false, error: "no EA token configured" };
  return { ok: true, trades: storePositions().map(mapPosition) };
}

async function pricing(config, symbols) {
  if (!eabridge.configured()) return { ok: false, error: "no EA token configured" };
  const spreads = {};
  const missing = [];
  for (const symbol of symbols || []) {
    const q = eabridge.quote(terminalSymbol(symbol));
    if (!q) {
      missing.push(symbol);
      continue;
    }
    const bid = Number(q.bid);
    const ask = Number(q.ask);
    const ltp = Number(q.ltp);
    if (!Number.isFinite(bid) || !Number.isFinite(ask) || bid <= 0 || ask < bid) {
      missing.push(symbol);
      continue;
    }
    spreads[symbol] = {
      price: Number((ask - bid).toPrecision(10)),
      points: null,
      bid,
      ask,
      at: new Date(q.at).toISOString(),
    };
  }
  if (!Object.keys(spreads).length) return { ok: false, error: "no quotes came from the EA" };
  return { ok: true, spreads, missing };
}

function demoGate() {
  if (!eabridge.configured()) return { ok: false, error: "no EA token configured" };
  if (!eabridge.online()) return { ok: false, error: "the EA has not polled recently" };
  if (!eabridge.demoConfirmed()) {
    return { ok: false, error: "refusing to trade: the EA account is not a demo account" };
  }
  return { ok: true };
}

async function place(config, order) {
  const gate = demoGate();
  if (!gate.ok) return gate;
  const symbol = String(order.symbol || "").toUpperCase();
  const side = String(order.side || "").toUpperCase();
  const lots = Number(order.lots);
  const sl = Number(order.stop);
  const tp = Number(order.target);
  if (!["BUY", "SELL"].includes(side)) return { ok: false, error: "side must be BUY or SELL" };
  if (!(lots > 0)) return { ok: false, error: "lots must be positive" };
  if (!(sl > 0) || !(tp > 0)) {
    return { ok: false, error: "refusing to open a position without a stop loss and take profit" };
  }
  const result = await eabridge.send(
    "OPEN",
    { symbol: terminalSymbol(symbol), appSymbol: symbol, side, lots, sl, tp },
    { timeout: 15000 }
  );
  if (!result || result.ok !== true) {
    return { ok: false, error: (result && result.error) || "the EA refused the order" };
  }
  const ticket = result.ticket != null ? String(result.ticket) : null;
  return {
    ok: true,
    id: ticket,
    tradeId: ticket,
    price: Number.isFinite(Number(result.price)) ? Number(result.price) : null,
    lots,
  };
}

async function modifyStop(config, { positionId, tradeId, symbol, side, stop }) {
  const gate = demoGate();
  if (!gate.ok) return gate;
  const price = Number(stop);
  if (!(price > 0)) return { ok: false, error: "no stop price to send" };
  let ticket = tradeId != null && tradeId !== "" ? String(tradeId) : positionId != null && positionId !== "" ? String(positionId) : "";
  if (!ticket) {
    const hit = storePositions().find(
      (p) => appSymbol(p.symbol) === String(symbol || "").toUpperCase() && (!side || p.side === side)
    );
    if (!hit) return { ok: false, error: `no open ${symbol || "position"} at the EA to amend` };
    ticket = String(hit.ticket);
  }
  const result = await eabridge.send("MODIFY", { ticket, sl: price }, { timeout: 12000 });
  if (!result || result.ok !== true) {
    return { ok: false, error: (result && result.error) || "the EA refused the amendment" };
  }
  return { ok: true, tradeId: ticket, stop: Number.isFinite(Number(result.sl)) ? Number(result.sl) : price };
}

async function closeInstrument(config, symbol) {
  const gate = demoGate();
  if (!gate.ok) return gate;
  const wanted = String(symbol || "").toUpperCase();
  const positions = storePositions().filter((p) => appSymbol(p.symbol) === wanted);
  if (!positions.length) return { ok: false, error: `no open ${symbol} position at the EA` };
  const closed = [];
  const errors = [];
  for (const pos of positions) {
    const result = await eabridge.send("CLOSE", { ticket: String(pos.ticket) }, { timeout: 12000 });
    if (result && result.ok === true) closed.push(String(pos.ticket));
    else errors.push(`${pos.ticket}: ${(result && result.error) || "close failed"}`);
  }
  if (errors.length) return { ok: false, error: errors.join("; "), closed };
  return { ok: true, closed };
}

async function closeAll(config) {
  const open = await openTrades(config);
  if (!open.ok) return open;
  const results = [];
  for (const symbol of [...new Set(open.trades.map((t) => t.symbol).filter(Boolean))]) {
    results.push({ symbol, ...(await closeInstrument(config, symbol)) });
  }
  return { ok: true, results };
}

async function test() {
  return account();
}

module.exports = {
  name: NAME,
  environmentKey: "ea",
  configured,
  account,
  openTrades,
  pricing,
  place,
  modifyStop,
  closeInstrument,
  closeAll,
  test,
  unitsPerLot: () => null,
};
