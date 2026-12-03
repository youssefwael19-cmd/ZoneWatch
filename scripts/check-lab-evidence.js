#!/usr/bin/env node
/**
 * Quick check for the lab's evidence gate.
 *
 * A verdict is only reusable while the exact inputs it was measured with still
 * hold. These cases build one honest record and then change a single input at a
 * time; every change must make the record untested. No candles, settings or
 * state files are touched.
 */

const lab = require("../server/lab");

let failures = 0;

function check(name, fn) {
  try {
    fn();
    console.log(`ok   ${name}`);
  } catch (err) {
    failures += 1;
    console.log(`FAIL ${name}\n     ${err.message}`);
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

const BASE = {
  rulesVersion: lab.LAB_RULES_VERSION,
  timeframe: "15m",
  rules: { mtfFilter: true, minConfluence: 2 },
  gate: lab.gateBar(),
  cost: {
    spread: 0.0002,
    slippage: 0.00005,
    commissionPerLot: 3.5,
    valuePerUnit: 100000,
    spreadKnown: true,
    spreadSource: "model",
    slippageSource: "model",
  },
  entry: {
    ticker: "EURUSD=X",
    interval: "15m",
    range: "1y",
    configuredProvider: "deriv",
    configuredSymbol: "frxEURUSD",
    provider: "deriv",
    providerSymbol: "frxEURUSD",
    fallback: false,
    depthFallback: false,
    actualKnown: true,
    bars: 24000,
  },
  daily: {
    ticker: "EURUSD=X",
    interval: "1d",
    range: "10y",
    configuredProvider: "deriv",
    configuredSymbol: "frxEURUSD",
    provider: "deriv",
    providerSymbol: "frxEURUSD",
    fallback: false,
    depthFallback: false,
    actualKnown: true,
    bars: 3000,
  },
};

function variant(section, key, value) {
  const copy = clone(BASE);
  if (section) copy[section][key] = value;
  else copy[key] = value;
  return copy;
}

function variantMany(section, patch) {
  const copy = clone(BASE);
  Object.assign(copy[section], patch);
  return copy;
}

/** A stored lab result: the evidence plus the fields the file keeps beside it. */
function record(evidence, extra = {}) {
  return { timeframe: "15m", at: new Date().toISOString(), evidence, ...extra };
}

/** A record passes only when it still matches itself exactly. */
function accepted(stored) {
  return lab.sameEvidence(stored, BASE);
}

check("gate bar names the live thresholds", () => {
  const gate = lab.gateBar();
  assert(gate.trades === lab.MIN_TEST_TRADES, "trade minimum drifted from the gate");
  assert(gate.expectancy === lab.MIN_EXPECTANCY, "expectancy bar drifted from the gate");
  assert(gate.tStat === lab.MIN_TSTAT, "t-stat bar drifted from the gate");
  assert(gate.positiveFolds === lab.MIN_POSITIVE_FOLDS, "fold bar drifted from the gate");
  assert(gate.blocks === 3, "block count drifted from the split");
});

check("a verdict with matching evidence is reused", () => {
  assert(accepted(BASE), "identical evidence was rejected");
});

check("a missing or unreadable record is untested", () => {
  assert(!accepted(null), "missing evidence was accepted");
  assert(!accepted({}), "empty record was accepted");
  assert(!accepted({ ...clone(BASE), cost: null }), "missing cost model was accepted");
});

check("an older rule version is untested", () => {
  assert(!accepted(variant(null, "rulesVersion", "live-rules-v1")), "old version was accepted");
});

check("a different entry timeframe is untested", () => {
  assert(!accepted(variant(null, "timeframe", "5m")), "other timeframe was accepted");
  assert(!accepted(variant("entry", "interval", "5m")), "entry interval changed but passed");
});

check("a changed live filter is untested", () => {
  assert(!accepted(variant("rules", "mtfFilter", false)), "HTF filter change was accepted");
  assert(!accepted(variant("rules", "minConfluence", 3)), "confluence change was accepted");
});

check("each cost input invalidates the verdict", () => {
  assert(!accepted(variant("cost", "spread", 0.0003)), "spread change was accepted");
  assert(!accepted(variant("cost", "slippage", 0.0001)), "slippage change was accepted");
  assert(!accepted(variant("cost", "commissionPerLot", 0)), "commission change was accepted");
  assert(!accepted(variant("cost", "valuePerUnit", 1)), "contract value change was accepted");
  assert(!accepted(variant("cost", "spreadKnown", false)), "unknown spread was accepted");
  assert(!accepted(variant("cost", "spreadSource", "override")), "spread source change was accepted");
  assert(!accepted(variant("cost", "slippageSource", "override")), "slippage source change was accepted");
});

check("an entry series from another provider, symbol or range is untested", () => {
  assert(!accepted(variant("entry", "configuredProvider", "oanda")), "provider change was accepted");
  assert(!accepted(variant("entry", "configuredSymbol", "EUR_USD")), "symbol change was accepted");
  assert(!accepted(variant("entry", "range", "60d")), "range change was accepted");
  assert(!accepted(variant("entry", "ticker", "GBPUSD=X")), "ticker change was accepted");
});

check("an entry series that fell back is untested", () => {
  assert(!accepted(variant("entry", "fallback", true)), "feed fallback was accepted");
  assert(!accepted(variant("entry", "depthFallback", true)), "depth fallback on entries was accepted");
  assert(!accepted(variant("entry", "actualKnown", false)), "unknown actual source was accepted");
  assert(!accepted(variant("entry", "bars", 0)), "empty entry series was accepted");
  assert(!accepted(variant("entry", "bars", lab.MIN_TEST_TRADES)), "short entry series was accepted");
});

check("a daily series from another provider or symbol is untested", () => {
  assert(!accepted(variant("daily", "configuredProvider", "oanda")), "daily provider change was accepted");
  assert(!accepted(variant("daily", "configuredSymbol", "EUR_USD")), "daily symbol change was accepted");
  assert(!accepted(variant("daily", "range", "2y")), "daily range change was accepted");
  assert(!accepted(variant("daily", "fallback", true)), "daily feed fallback was accepted");
  assert(!accepted(variant("daily", "actualKnown", false)), "unknown daily source was accepted");
});

check("the daily depth fallback is allowed only when recorded", () => {
  const yahooDaily = variantMany("daily", {
    provider: "yahoo",
    providerSymbol: "EURUSD=X",
    depthFallback: true,
  });
  assert(accepted(yahooDaily), "recorded Yahoo daily depth fallback was rejected");
  const silent = variantMany("daily", { provider: "yahoo", providerSymbol: "EURUSD=X" });
  assert(!accepted(silent), "unrecorded Yahoo daily series was accepted");
  const confused = variantMany("daily", { provider: "deriv", depthFallback: true });
  assert(!accepted(confused), "depth fallback without Yahoo was accepted");
});

check("a changed gate threshold is untested", () => {
  assert(!accepted(variant("gate", "trades", 50)), "trade minimum change was accepted");
  assert(!accepted(variant("gate", "expectancy", 0.05)), "expectancy change was accepted");
  assert(!accepted(variant("gate", "tStat", 1.5)), "t-stat change was accepted");
  assert(!accepted(variant("gate", "positiveFolds", 1)), "fold change was accepted");
  assert(!accepted(variant("gate", "blocks", 4)), "block change was accepted");
});

check("a market with no usable verdict is stale, a fresh one is not", () => {
  const now = Date.now();
  const fresh = { timeframe: "15m", at: new Date(now - 1000).toISOString() };
  const old = { timeframe: "15m", at: new Date(now - lab.RESULT_TTL_MS - 1000).toISOString() };
  assert(!lab.isStale({ results: { EURUSD: fresh } }, { symbol: "EURUSD" }, "15m", now), "a fresh verdict was called stale");
  assert(lab.isStale({ results: {} }, { symbol: "EURUSD" }, "15m", now), "a missing verdict was called fresh");
  assert(lab.isStale({ results: { EURUSD: old } }, { symbol: "EURUSD" }, "15m", now), "an expired verdict was called fresh");
  assert(
    lab.isStale({ results: { EURUSD: { ...fresh, timeframe: "5m" } } }, { symbol: "EURUSD" }, "15m", now),
    "a verdict from another timeframe was called fresh"
  );
});

check("a provider switch changes the entry-series signature", () => {
  const deriv = [{ symbol: "EURUSD", provider: "deriv", providerSymbol: "frxEURUSD" }];
  const yahoo = [{ symbol: "EURUSD", provider: "yahoo", providerSymbol: "EURUSD=X" }];
  assert(
    lab.seriesSignature(deriv) !== lab.seriesSignature(yahoo),
    "switching the feed left the signature unchanged, so no market would re-measure"
  );
  assert(
    lab.seriesSignature(deriv) === lab.seriesSignature([...deriv]),
    "the same inputs produced a different signature"
  );
});

check("a result records the window its bars actually cover", () => {
  const candles = require("../server/candles");
  const bar = (t) => ({ t, o: 1, h: 1, l: 1, c: 1 });

  assert(candles.coverageOf([]) === null, "an empty series reported coverage");
  assert(candles.coverageOf(null) === null, "a missing series reported coverage");

  const span = candles.coverageOf([bar(3000), bar(1000), bar(2000)]);
  assert(span && span.bars === 3, "the bar count was wrong");
  assert(span.from === new Date(1000).toISOString(), `from was ${span.from}`);
  assert(span.to === new Date(3000).toISOString(), `to was ${span.to}`);
  assert(
    candles.coverageOf([bar(1000), { t: "x" }, bar(4000)]).to === new Date(4000).toISOString(),
    "an unreadable timestamp widened the span"
  );
});

check("a live filter or cost change changes the lab signature", () => {
  const inst = [{ symbol: "EURUSD", provider: "deriv", providerSymbol: "frxEURUSD" }];
  const gate = lab.gateBar();
  const sig = (rules, costs) => lab.seriesSignature(inst, { rules, gate, costs });
  const base = sig({ mtfFilter: true, minConfluence: 0 }, { EURUSD: "1,1,1,1" });

  assert(
    base === sig({ mtfFilter: true, minConfluence: 0 }, { EURUSD: "1,1,1,1" }),
    "the same inputs produced a different signature"
  );
  assert(
    base !== sig({ mtfFilter: false, minConfluence: 0 }, { EURUSD: "1,1,1,1" }),
    "a live-filter change would not re-arm the lab"
  );
  assert(
    base !== sig({ mtfFilter: true, minConfluence: 2 }, { EURUSD: "1,1,1,1" }),
    "a confluence change would not re-arm the lab"
  );
  assert(
    base !== sig({ mtfFilter: true, minConfluence: 0 }, { EURUSD: "9,1,1,1" }),
    "a spread change would not re-arm the lab"
  );
  assert(
    base !== sig({ mtfFilter: true, minConfluence: 0 }, { EURUSD: "1,1,3,1" }),
    "a commission change would not re-arm the lab"
  );
});

check("an unmeasured market names the input that moved", () => {
  const expected = clone(BASE);
  const base = { expected, rulesVersion: lab.LAB_RULES_VERSION, timeframe: "15m" };

  assert(
    lab.whyUnmeasured({ ...base, stored: record(BASE), kept: record(BASE) }) === null,
    "a usable verdict was reported as pending"
  );
  assert(
    lab.whyUnmeasured({ ...base, stored: null, kept: null }) === "never measured",
    "a market that was never measured got another reason"
  );
  assert(
    /rules changed/.test(
      lab.whyUnmeasured({ ...base, stored: record(BASE), kept: null, rulesVersion: "live-rules-v1" })
    ),
    "a rules bump was not named"
  );
  assert(
    /measured on 5m/.test(
      lab.whyUnmeasured({ ...base, stored: record(BASE, { timeframe: "5m" }), kept: null })
    ),
    "a verdict from another timeframe was not named"
  );

  const rangeChanged = lab.whyUnmeasured({
    ...base,
    stored: record(variant("entry", "range", "60d")),
    kept: null,
  });
  assert(/entry series changed/.test(rangeChanged), `range change reason was ${rangeChanged}`);
  assert(/60d/.test(rangeChanged) && /1y/.test(rangeChanged), `reason did not name both ranges: ${rangeChanged}`);

  const feedChanged = lab.whyUnmeasured({
    ...base,
    stored: record(variant("entry", "configuredProvider", "yahoo")),
    kept: null,
  });
  assert(/entry series changed/.test(feedChanged), `feed change reason was ${feedChanged}`);
  assert(/yahoo/.test(feedChanged), `reason did not name the old feed: ${feedChanged}`);

  assert(
    lab.whyUnmeasured({ ...base, stored: record(variant("cost", "spread", 0.0009)), kept: null }) ===
      "cost model changed",
    "a cost change was not named"
  );
  assert(
    lab.whyUnmeasured({ ...base, stored: record(variant("rules", "mtfFilter", false)), kept: null }) ===
      "live filters changed",
    "a live-filter change was not named"
  );
  assert(
    lab.whyUnmeasured({ ...base, stored: record(variant("gate", "tStat", 1.5)), kept: null }) ===
      "gate thresholds changed",
    "a gate change was not named"
  );

  const expired = lab.whyUnmeasured({
    ...base,
    stored: record(BASE),
    kept: record(BASE, { at: new Date(Date.now() - lab.RESULT_TTL_MS - 3600000).toISOString() }),
  });
  assert(/h old/.test(expired), `an expired verdict got reason ${expired}`);
});

check("an entry-hour variant is built from the hours named, and only those", () => {
  assert(lab.researchHours() === null, "no hours produced a filter");
  assert(lab.researchHours([], []) === null, "empty lists produced a filter");
  assert(lab.researchHours("7,8").join(",") === "7,8", "a CSV of hours was not read");
  assert(lab.researchHours([9, 7, 7]).join(",") === "7,9", "hours were not sorted and deduped");
  assert(lab.researchHours("0,24,99").join(",") === "0", "an impossible hour was kept");

  const skip = lab.researchHours(null, [0, 1, 2]);
  assert(skip.length === 21 && !skip.includes(0) && !skip.includes(2), "skip hours was not applied");
  assert(skip.includes(3) && skip.includes(23), "skipping dropped a kept hour");

  assert(
    lab.researchHours("7,8,9", [9]).join(",") === "7,8",
    "kept and skipped hours were not intersected"
  );
  assert(
    lab.researchHours(null, [...Array(24).keys()]).length === 0,
    "excluding all 24 hours did not leave an empty variant"
  );
});

check("the hourly breakdown buckets trades by entry hour", () => {
  const trade = (hour, r) => ({
    at: new Date(Date.UTC(2026, 0, 5, hour, 15)).toISOString(),
    r,
    grossR: r + 0.05,
    totalCostR: 0.05,
  });
  const rows = lab.hourlyBreakdown([
    trade(3, 2),
    trade(3, -1),
    trade(14, -1),
    trade(14, -1),
  ]);
  assert(rows.length === 2, `expected two hours, got ${rows.length}`);
  assert(rows[0].hour === 3 && rows[0].n === 2, "the first bucket was wrong");
  assert(rows[0].expectancy === 0.5, `bucket expectancy was ${rows[0].expectancy}`);
  assert(rows[1].hour === 14 && rows[1].expectancy === -1, "the second bucket was wrong");
  assert(lab.hourlyBreakdown([]).length === 0, "no trades still produced buckets");
});

check("an entry window is a research date range or nothing at all", () => {
  assert(lab.entryWindow() === null, "no dates produced an entry window");
  assert(lab.entryWindow("", " ") === null, "blank dates produced an entry window");
  const w = lab.entryWindow("2025-01-01", "2025-07-01");
  assert(
    w.fromMs === Date.parse("2025-01-01") && w.toMs === Date.parse("2025-07-01"),
    "the window dates were not read"
  );
  assert(lab.entryWindow("2025-01-01").toMs === null, "an open end was not kept open");
  assert(lab.entryWindow(undefined, "2025-07-01").fromMs === null, "an open start was not kept open");
  assert(
    lab.entryWindow(undefined, "2025-07-01").fromMs !== Date.parse("2025-07-01"),
    "a missing start collapsed onto the end"
  );
  try {
    lab.entryWindow("2025-07-01", "2025-01-01");
    throw new Error("a backwards window was accepted");
  } catch (err) {
    assert(/end after it starts/.test(err.message), `backwards window error was ${err.message}`);
  }
  try {
    lab.entryWindow("not-a-date");
    throw new Error("a typo was accepted as a date");
  } catch (err) {
    assert(/not a date/.test(err.message), `typo error was ${err.message}`);
  }
});

check("a cheaper cost model is a label, not a silent change to the live rule", () => {
  const live = {
    spread: 0.00012,
    slippage: 0.00003,
    commissionPerLot: 0,
    valuePerUnit: 100000,
    spreadKnown: true,
    spreadSource: "model",
    slippageSource: "model",
  };
  const same = lab.researchCostModel(live, {});
  assert(same.spread === live.spread, "the live spread moved with no override");
  assert(same.slippage === live.slippage, "the live slippage moved with no override");
  assert(same.commissionPerLot === 0, "the live commission moved with no override");
  assert(same.spreadMultiple === 1, `the live multiple was ${same.spreadMultiple}`);

  const raw = lab.researchCostModel(live, { spreadMultiple: 0.4, commissionPerLot: 7 });
  assert(raw.spread === 0.000048, `the scaled spread was ${raw.spread}`);
  // Slippage is modelled as a fraction of the spread, so it has to move with it.
  assert(raw.slippage === 0.000012, `the scaled slippage was ${raw.slippage}`);
  assert(raw.commissionPerLot === 7, "the commission override was lost");
  assert(raw.valuePerUnit === live.valuePerUnit, "the contract size moved");

  // An explicit slippage number is the caller's own, not a fraction of the
  // spread, so it must not be scaled.
  const fixed = lab.researchCostModel(
    { ...live, slippage: 0.00002, slippageSource: "override" },
    { spreadMultiple: 0.5 }
  );
  assert(fixed.slippage === 0.00002, `an override slippage was scaled to ${fixed.slippage}`);
});

check("a minimum stop distance is a refusal floor, not a moved stop", () => {
  const costs = require("../server/costs");
  const distance = 5 * 0.00012; // five EURUSD spreads of risk
  const atLive = costs.thinStop({
    symbol: "EURUSD",
    entry: 1.1,
    stop: 1.1 - distance,
    config: null,
  });
  assert(atLive.thin === false, "a five-spread stop was refused at the live floor of four");
  const stricter = costs.thinStop({
    symbol: "EURUSD",
    entry: 1.1,
    stop: 1.1 - distance,
    config: null,
    multiple: 8,
  });
  assert(stricter.thin === true, "a five-spread stop was accepted under an eight-spread floor");
  assert(stricter.distance === atLive.distance, "the filter moved the stop instead of refusing it");
  assert(costs.MIN_STOP_SPREAD_MULTIPLE === 4, "the live refusal floor is no longer four spreads");
});

check("a per-trade list is a readout, not part of the verdict", () => {
  // The null test needs individual R values, which is why evaluateMarket can
  // return them. They are a readout of the walk, so asking for them must not
  // make a stored verdict look stale, and not asking must not either.
  const listed = { ...clone(BASE), trades: [{ entryIndex: 3, r: 2, risk: 0.0012 }] };
  assert(
    lab.sameEvidence(listed, BASE) === true,
    "a per-trade list made a matching verdict look stale"
  );
  assert(
    lab.sameEvidence(BASE, listed) === true,
    "a missing per-trade list made a fresh verdict look stale"
  );
  assert(lab.sameEvidence(BASE, clone(BASE)) === true, "the base record stopped matching itself");
});

check("a stop-distance bucket starts at the live floor and is entry-time only", () => {
  // The bucket readout is the null test's next question: where in the live
  // trades does the floor's selection live? Its edges must begin at the live
  // refusal floor, so a bucket cannot quietly start above the rule it is meant
  // to describe, and a stop exactly on an edge belongs to the wider bucket.
  const costs = require("../server/costs");
  const buckets = require("./stop-distance-buckets");
  const edges = buckets.bucketEdges(buckets.defaultEdges);
  assert(edges[0] === costs.MIN_STOP_SPREAD_MULTIPLE, `the first edge was ${edges[0]}`);
  assert(
    edges.every((edge, i) => i === 0 || edge > edges[i - 1]),
    `the edges are not increasing: ${edges.join(",")}`
  );
  assert(buckets.bucketOf(edges, 4) === 0, "a four-spread stop did not start in the first bucket");
  assert(buckets.bucketOf(edges, 6) === 1, "a stop on an edge stayed in the narrower bucket");
  assert(
    buckets.bucketOf(edges, 1000) === edges.length - 1,
    "a very wide stop fell outside the last bucket"
  );
  // A monotone gradient must read as +1, a monotone decline as -1, and a flat
  // one as null rather than as perfect agreement.
  assert(buckets.spearman([1, 2, 3, 4], [0.1, 0.2, 0.3, 0.4]) === 1, "an increasing gradient did not read +1");
  assert(buckets.spearman([1, 2, 3, 4], [0.4, 0.3, 0.2, 0.1]) === -1, "a falling gradient did not read -1");
  assert(buckets.spearman([1, 2, 3, 4], [0.2, 0.2, 0.2, 0.2]) === null, "a flat readout got a direction");
});

if (failures) {
  console.log(`\n${failures} check${failures === 1 ? "" : "s"} failed`);
  process.exitCode = 1;
} else {
  console.log("\nall lab evidence checks passed");
}
