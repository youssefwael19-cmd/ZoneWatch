/**
 * The markets this app shows and trades.
 *
 * Youssef approved keeping only XAUUSD, Nasdaq and Bitcoin. Every other market
 * (the FX pairs and anything else) is removed from the app: signals, scan,
 * journal and the markets list. The lab's old research files can still hold
 * historical data, but nothing outside this list is shown in the app.
 */
const APP_MARKETS = Object.freeze(["XAUUSD", "NASDAQ", "BTCUSD"]);
const APP_MARKET_SET = new Set(APP_MARKETS);

function isAppMarket(symbol) {
  return APP_MARKET_SET.has(String(symbol || "").toUpperCase());
}

function filterBySymbol(rows) {
  return (Array.isArray(rows) ? rows : []).filter((row) => row && isAppMarket(row.symbol));
}

module.exports = { APP_MARKETS, isAppMarket, filterBySymbol };
