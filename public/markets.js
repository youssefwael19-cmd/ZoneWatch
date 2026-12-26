/**
 * The single list of markets the app shows and trades.
 *
 * Server modules load this file through server/marketscope.js and the browser
 * loads it as /markets.js, so every dropdown, filter, lab row and market list
 * reads the same three symbols. Only XAUUSD, NASDAQ and BTCUSD are approved.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.AppMarkets = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  var APP_MARKETS = Object.freeze(["XAUUSD", "NASDAQ", "BTCUSD"]);
  var APP_MARKET_SET = new Set(APP_MARKETS);
  function isAppMarket(symbol) {
    return APP_MARKET_SET.has(String(symbol || "").toUpperCase());
  }
  function filterBySymbol(rows) {
    return (Array.isArray(rows) ? rows : []).filter(function (row) {
      return row && isAppMarket(row.symbol);
    });
  }
  return { APP_MARKETS: APP_MARKETS, isAppMarket: isAppMarket, filterBySymbol: filterBySymbol };
});
