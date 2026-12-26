/**
 * The markets this app shows and trades.
 *
 * The list lives in public/markets.js so the server and the browser read the
 * same constant. Every other market (the FX pairs and anything else) is
 * removed from the app: signals, scan, journal and the markets list.
 */
const shared = require("../public/markets.js");

const APP_MARKETS = shared.APP_MARKETS;

function isAppMarket(symbol) {
  return shared.isAppMarket(symbol);
}

function filterBySymbol(rows) {
  return shared.filterBySymbol(rows);
}

module.exports = { APP_MARKETS, isAppMarket, filterBySymbol };
