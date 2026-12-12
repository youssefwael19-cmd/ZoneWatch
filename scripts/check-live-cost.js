/*
 * Fixed-fixture checks for the live broker price feed and the cost it records.
 *
 * Not part of the app: it builds its own temporary state folder, so no live
 * ledger is read or changed. Three questions, exactly the ones the feature
 * promises: does a bid/ask become the right cost in R, does a failed fetch stay
 * "cost not recorded", and does a second fetch ever overwrite a recorded cost?
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zw-livecost-"));
process.env.STATE_DIR = dir;
require("../server/stateDir").prepare({ dir, root: dir });

const tracker = require("../server/signaltracker");
const liveprice = require("../server/liveprice");
const settings = require("../server/settings");

let passed = 0;
let failed = 0;
function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name} = ${JSON.stringify(actual)}${ok ? "" : "  expected " + JSON.stringify(expected)}`);
  if (ok) passed++;
  else failed++;
}
function checkThat(name, condition, detail) {
  console.log(`${condition ? "PASS" : "FAIL"}  ${name}${condition ? "" : "  " + JSON.stringify(detail)}`);
  if (condition) passed++;
  else failed++;
}

const CFG = { provider: "oanda", environment: "practice", token: "fixture-token", accountId: "101-001-0000000-001", base: "https://api-fxpractice.oanda.com" };

// ---- spread to R --------------------------------------------------------
check("gold spread in price units", liveprice.spreadUnits({ bid: 2000.1, ask: 2000.42 }), 0.32);
check(
  "gold spread in R against a 20-dollar stop",
  liveprice.spreadR({ bid: 2000.1, ask: 2000.42, entry: 2000.42, stop: 1980.42 }),
  0.016
);
check("EURUSD spread in R against a 20-pip stop", liveprice.spreadR({ bid: 1.095, ask: 1.09512, entry: 1.09512, stop: 1.09312 }), 0.06);
check("no spread from a missing ask", liveprice.spreadUnits({ bid: 1.1, ask: null }), null);
check("no spread when ask is below bid", liveprice.spreadUnits({ bid: 1.2, ask: 1.1 }), null);
check("no R without a stop distance", liveprice.spreadR({ bid: 2000.1, ask: 2000.42, entry: 2000.42, stop: 2000.42 }), null);

// ---- one quote, from a fixed OANDA body --------------------------------
const priceBody = {
  prices: [
    { instrument: "XAU_USD", time: "2026-12-12T10:00:00.000Z", bids: [{ price: "2000.10" }], asks: [{ price: "2000.42" }] },
  ],
};
function fakeFetch({ fail = null } = {}) {
  return async () => {
    if (fail === "network") throw new Error("connect ECONNREFUSED");
    if (fail === "http") return { ok: false, status: 401, json: async () => ({ errorMessage: "Invalid token" }) };
    return { ok: true, status: 200, json: async () => priceBody };
  };
}

(async () => {
  const good = await liveprice.quote("XAUUSD", { fetchImpl: fakeFetch(), cfg: CFG });
  check("a real bid/ask is read", [good.ok, good.bid, good.ask, good.units], [true, 2000.1, 2000.42, 0.32]);

  const refused = await liveprice.quote("XAUUSD", { fetchImpl: fakeFetch({ fail: "http" }), cfg: CFG });
  check("a refused request is a failure, not a number", [refused.ok, refused.units], [false, undefined]);
  checkThat("the refusal keeps the broker's own reason", /Invalid token/.test(refused.error || ""), refused);

  const offline = await liveprice.quote("XAUUSD", { fetchImpl: fakeFetch({ fail: "network" }), cfg: CFG });
  check("a dead network is a failure, not a number", [offline.ok, offline.units], [false, undefined]);

  const noKey = await liveprice.quote("XAUUSD", { fetchImpl: fakeFetch(), cfg: { ...CFG, token: "" } });
  check("no key means no quote", [noKey.ok, noKey.error], [false, "no broker key saved"]);

  // The plain-English test button: one for a broken account, one for a working
  // one, using the same fixed bodies.
  const testFail = await liveprice.test({
    cfg: CFG,
    symbol: "XAUUSD",
    fetchImpl: async () => ({ ok: false, status: 401, json: async () => ({ errorMessage: "Invalid token" }) }),
  });
  checkThat("the test says it does not work, in plain words", testFail.ok === false && /Does not work/.test(testFail.plain), testFail);

  const testOk = await liveprice.test({
    cfg: CFG,
    symbol: "XAUUSD",
    fetchImpl: async (url) =>
      /summary/.test(url)
        ? { ok: true, status: 200, json: async () => ({ account: { id: CFG.accountId, alias: "fixture", currency: "USD", balance: "1000.00" } }) }
        : { ok: true, status: 200, json: async () => priceBody },
  });
  checkThat("the test says it works, in plain words", testOk.ok === true && /Works\./.test(testOk.plain), testOk);
  check("the test reports the live spread it saw", testOk.quote && testOk.quote.units, 0.32);

  // ---- a failed fetch leaves "cost not recorded" ------------------------
  // With the broker cost model off, a live-quote failure has nothing to fall
  // back to, so the close must say the cost was not recorded. The broker model
  // has its own checks in check-broker-cost.js.
  settings.setExecConfig({ costModel: "none" });
  const t0 = Date.UTC(2026, 11, 12, 9, 0, 0);
  const signalA = {
    symbol: "XAUUSD",
    side: "BUY",
    price: 2000,
    entry: 2000,
    stop: 1980,
    target: 2040,
    confidence: "signal",
    riskReward: 2,
    at: new Date(t0).toISOString(),
    zone: { low: 1999, high: 2001, type: "demand" },
  };
  // No live reading at all: the trade keeps the model spread and the close must
  // say cost not recorded.
  tracker.add(signalA, { live: {} });
  const openA = tracker.load().open.find((s) => s.symbol === "XAUUSD" && s.side === "BUY");
  check("a failed fetch stores a modelled spread", [openA.spreadSource, openA.spreadUnits], ["model", 0.3]);
  const closedA = tracker.update(new Map([["XAUUSD", 2041]]), t0 + 5 * 60 * 1000, {});
  const rowA = closedA.resolved.find((r) => r.symbol === "XAUUSD");
  check("the close marks the cost not recorded", [rowA.costDetail.recorded, rowA.costDetail.spreadRecorded, rowA.costDetail.totalR], [false, false, null]);

  // ---- an observed quote at entry is recorded --------------------------
  const signalB = {
    ...signalA,
    symbol: "EURUSD",
    price: 1.1,
    entry: 1.10012,
    stop: 1.09812,
    target: 1.10412,
    at: new Date(t0 + 60 * 60 * 1000).toISOString(),
    zone: { low: 1.0999, high: 1.1001, type: "demand" },
  };
  const observed = { price: 0.00012, bid: 1.1, ask: 1.10012, at: new Date(t0 + 60 * 60 * 1000).toISOString() };
  tracker.add(signalB, { live: { EURUSD: observed } });
  const openB = tracker.load().open.find((s) => s.symbol === "EURUSD" && s.side === "BUY");
  check("an observed quote at entry is stored", [openB.spreadSource, openB.spreadUnits], ["broker", 0.00012]);
  const closedB = tracker.update(new Map([["EURUSD", 1.1042]]), t0 + 65 * 60 * 1000, {});
  const rowB = closedB.resolved.find((r) => r.symbol === "EURUSD");
  check("the close records that cost in R", [rowB.costDetail.recorded, rowB.costDetail.spreadR], [true, 0.06]);

  // ---- a second fetch never overwrites the first -----------------------
  // Same trade, same id, but the market now quotes a much wider spread. The
  // recorded cost must stay the quote the trade actually paid.
  tracker.add(signalB, { live: { EURUSD: { price: 0.0009, bid: 1.0993, ask: 1.1002, at: new Date().toISOString() } } });
  const again = tracker.load().history.filter((s) => s.id === openB.id);
  check("a second fetch adds no second row", again.length, 1);
  check("a second fetch leaves the recorded spread alone", [again[0].spreadSource, again[0].spreadUnits], ["broker", 0.00012]);

  // ---- the key is saved on the server and never shown ------------------
  settings.setExecConfig({ direct: { provider: "oanda", environment: "practice", accountId: CFG.accountId, token: CFG.token } });
  const status = liveprice.status();
  check("saved key makes the feed configured", [status.configured, status.accountId], [true, CFG.accountId]);
  checkThat("the status never carries the token", !JSON.stringify(status).includes(CFG.token), status);
  checkThat("the status shows only a masked tail", String(status.keyHint).startsWith("••••"), status.keyHint);

  settings.setExecConfig({ direct: { clearToken: true } });
  check("removing the key turns the feed off", liveprice.configured(), false);

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
