#!/usr/bin/env node
/**
 * Round 44: 4h gold volatility-regime variants of Donchian 55 and strict
 * pullback, plus the strict pullback with a fixed trailing exit as its own
 * pre-registered rule.
 *
 *   node scripts/round44-lab.js --register <comma-separated prereg files> --register-only
 *   node scripts/round44-lab.js --register <same comma list> --out scripts/rounds/round44-results.json
 *
 * All pre-registrations are written and hashed before any test runs. Old data
 * only: every bar at or after 2026-12-10T00:00:00Z is refused. No live rule,
 * setting or trading path is changed; results are written to disk only.
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const base = require("./timeframe-edge-lab");
const r39 = require("./round39-lab");
const r42 = require("./round42-lab");
const { CUT_MS, WARMUP, loadBars, resample, atrSeries, smaSeries, tStat, summarise } = base;

const ROOT = path.resolve(__dirname, "..");

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("--")) continue;
    const key = arg.slice(2);
    const value = argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[++i] : "true";
    out[key] = value;
  }
  return out;
}

function hashOf(obj) {
  return crypto.createHash("sha256").update(JSON.stringify(obj)).digest("hex");
}

function preregister(def, registerFile) {
  const basePath = path.resolve(ROOT, registerFile).replace(/\.json$/i, "");
  const recordPath = basePath + ".preregistration.json";
  const hash = hashOf(def);
  if (fs.existsSync(recordPath)) {
    const existing = JSON.parse(fs.readFileSync(recordPath, "utf-8"));
    if (existing.definitionHash !== hash) {
      throw new Error("round definition changed after registration; start a new round file");
    }
    return existing;
  }
  const record = {
    type: def.type || "zonewatch-round44-preregistration",
    round: def.round,
    registeredAt: new Date().toISOString(),
    definitionHash: hash,
    gate: {
      trades: 100,
      expectancy: 0.08,
      tStat: 2.0,
      positiveFolds: 2,
      blocks: 3,
    },
    holdoutStart: new Date(CUT_MS).toISOString(),
    definition: def,
  };
  fs.writeFileSync(recordPath, JSON.stringify(record, null, 2));
  return record;
}

function tradeFrom(bars, entryIdx, resolved) {
  return {
    entryIndex: entryIdx,
    exitIndex: resolved.exitIdx,
    at: new Date(bars[entryIdx].t).toISOString(),
    side: resolved.side,
    entry: resolved.entry,
    stop: resolved.stop,
    target: resolved.target,
    risk: resolved.risk,
    outcome: resolved.outcome,
    r: resolved.r,
    grossR: resolved.grossR,
    bars: Math.max(1, resolved.exitIdx - entryIdx + 1),
    totalCostR: resolved.totalCostR,
  };
}

function atrMedianSeries(atr, lookback = 50) {
  const n = atr.length;
  const out = new Array(n).fill(null);
  for (let i = lookback; i < n; i++) {
    const vals = [];
    let ok = true;
    for (let k = i - lookback; k < i; k++) {
      const v = atr[k];
      if (!Number.isFinite(v)) {
        ok = false;
        break;
      }
      vals.push(v);
    }
    if (!ok) continue;
    vals.sort((a, b) => a - b);
    const mid = Math.floor(vals.length / 2);
    out[i] = vals.length % 2 === 1 ? vals[mid] : (vals[mid - 1] + vals[mid]) / 2;
  }
  return out;
}

function regimeAllows(rule, atrVal, medianVal) {
  if (!rule.regime) return true;
  if (!Number.isFinite(medianVal)) return false;
  if (rule.regime === "above") return atrVal > medianVal;
  if (rule.regime === "below") return atrVal < medianVal;
  throw new Error(`unknown regime ${rule.regime}`);
}

function simulateRule(bars, atr, atrMedian, cost, rule, exitMode) {
  const n = bars.length;
  const closes = bars.map((b) => b.c);
  const sma = smaSeries(closes, rule.trendMaPeriod);
  const floorSpread = Number(cost.floorSpread) > 0 ? Number(cost.floorSpread) : cost.spread;
  const floor = rule.minStopSpreads * floorSpread;
  const trades = [];
  const stats = { signalsSeen: 0, trendBlocked: 0, regimeBlocked: 0 };
  let nextAllowed = WARMUP;
  let ema = null;
  let start = Math.max(WARMUP, rule.trendMaPeriod);

  if (rule.entryType === "donchian") {
    start = Math.max(start, rule.lookbackBars + 1);
  } else if (rule.entryType === "pullback-strict") {
    ema = r39.emaSeries(closes, rule.emaPeriod);
    start = Math.max(start, rule.emaPeriod + 1, 2);
  } else {
    throw new Error(`unknown entryType ${rule.entryType}`);
  }

  for (let i = start; i < n - 1; i++) {
    if (i < nextAllowed) continue;
    const a = atr[i];
    if (!(a > 0) || !Number.isFinite(sma[i])) continue;
    let side = null;
    if (rule.entryType === "donchian") {
      const N = rule.lookbackBars;
      let priorHigh = -Infinity;
      let priorLow = Infinity;
      for (let k = i - N; k < i; k++) {
        if (bars[k].h > priorHigh) priorHigh = bars[k].h;
        if (bars[k].l < priorLow) priorLow = bars[k].l;
      }
      const c = Number(closes[i]);
      const rawSide = c > priorHigh ? "BUY" : c < priorLow ? "SELL" : null;
      if (!rawSide) continue;
      const trendOk = rawSide === "BUY" ? c > sma[i] : c < sma[i];
      if (!trendOk) {
        stats.trendBlocked += 1;
        continue;
      }
      side = rawSide;
    } else {
      if (!Number.isFinite(ema[i]) || !Number.isFinite(ema[i - 1])) continue;
      const c = Number(closes[i]);
      const prev = bars[i - 1];
      const cur = bars[i];
      const longBase =
        c > sma[i] &&
        Number(closes[i - 1]) > ema[i - 1] &&
        cur.l <= ema[i] &&
        c > ema[i];
      const shortBase =
        c < sma[i] &&
        Number(closes[i - 1]) < ema[i - 1] &&
        cur.h >= ema[i] &&
        c < ema[i];
      if (longBase && (!rule.strict || c > Number(prev.h))) side = "BUY";
      else if (shortBase && (!rule.strict || c < Number(prev.l))) side = "SELL";
      if (!side) {
        if (longBase || shortBase) stats.trendBlocked += 1;
        continue;
      }
    }
    if (!regimeAllows(rule, a, atrMedian[i])) {
      stats.regimeBlocked += 1;
      continue;
    }
    stats.signalsSeen += 1;
    const entryIdx = i + 1;
    const entry = Number(bars[entryIdx].o);
    const risk = Math.max(rule.stopAtr * a, floor);
    if (!(risk > 0)) continue;
    const stop = side === "BUY" ? entry - risk : entry + risk;
    const lastIdx = Math.min(n - 1, entryIdx + rule.maxHoldBars - 1);
    let resolved;
    if (exitMode === "trailing") {
      resolved = r42.resolveTrailing({
        bars,
        entryIdx,
        side,
        stop,
        trailDistance: Math.max(rule.trailAtr * a, floor),
        lastIdx,
        cost,
      });
    } else {
      const targetR = rule.targetR == null ? 2 : rule.targetR;
      const target = side === "BUY" ? entry + targetR * risk : entry - targetR * risk;
      resolved = r39.resolveFixed({ bars, entryIdx, side, stop, target, lastIdx, cost });
    }
    if (!resolved) continue;
    trades.push(tradeFrom(bars, entryIdx, resolved));
    nextAllowed = resolved.exitIdx + 1;
  }
  return { trades, stats };
}

function rowFor(rule, bars, trades, cost, meta) {
  return r39.rowFrom({
    market: "XAUUSD",
    timeframe: rule.timeframe || "4h",
    ruleId: rule.id,
    bars,
    trades,
    meta,
    cost,
  });
}

function neighbourSettings(rule) {
  if (rule.neighbourSet === "donchian") {
    return [
      { label: "len40-sma200", lookbackBars: 40, trendMaPeriod: 200 },
      { label: "len55-sma200", lookbackBars: 55, trendMaPeriod: 200 },
      { label: "len70-sma200", lookbackBars: 70, trendMaPeriod: 200 },
      { label: "len55-sma150", lookbackBars: 55, trendMaPeriod: 150 },
      { label: "len55-sma250", lookbackBars: 55, trendMaPeriod: 250 },
    ];
  }
  const out = [];
  for (const emaPeriod of [10, 20, 30]) {
    for (const smaPeriod of [150, 200, 250]) {
      out.push({ label: `ema${emaPeriod}-sma${smaPeriod}`, emaPeriod, trendMaPeriod: smaPeriod });
    }
  }
  return out;
}

function runRobustness({ rule, bars, atr, atrMedian, meta, def, baseRow, baseSim, exitMode }) {
  const stdCost = def.standardCost;
  const neighbourMode = exitMode === "trailing" ? "trailing" : "fixed";

  const neighbours = neighbourSettings(rule).map((cfg) => {
    const vRule = { ...rule, ...cfg, id: `${rule.id}-${cfg.label}` };
    const sim = simulateRule(bars, atr, atrMedian, stdCost, vRule, neighbourMode);
    const row = rowFor(vRule, bars, sim.trades, stdCost, meta);
    return {
      label: cfg.label,
      emaPeriod: vRule.emaPeriod == null ? null : vRule.emaPeriod,
      lookbackBars: vRule.lookbackBars == null ? null : vRule.lookbackBars,
      trendMaPeriod: vRule.trendMaPeriod,
      n: row.n,
      grossExpectancy: row.grossExpectancy,
      netExpectancy: row.expectancy,
      tStat: row.tStat,
      blocks: row.blocks.map((b) => ({ fold: b.fold, n: b.n, expectancy: b.expectancy })),
      positiveFolds: row.positiveFolds,
      pass: row.pass,
      positiveNet: row.expectancy != null && row.expectancy > 0,
    };
  });
  const neighboursPositive = neighbours.every((x) => x.positiveNet === true);

  const firstYear = new Date(bars[0].t).getUTCFullYear();
  const lastYear = new Date(bars[bars.length - 1].t).getUTCFullYear();
  const yearly = [];
  for (let y = firstYear; y <= lastYear; y++) {
    const ts = baseSim.trades.filter((t) => new Date(t.at).getUTCFullYear() === y);
    const values = ts.map((t) => t.r);
    const s = summarise(values);
    yearly.push({
      year: y,
      n: values.length,
      grossExpectancy: ts.length
        ? Number((ts.reduce((a, t) => a + (Number(t.grossR) || 0), 0) / ts.length).toFixed(3))
        : null,
      netExpectancy: s.expectancy,
      tStat: tStat(values),
      positiveNet: values.length > 0 && (s.expectancy || 0) > 0,
    });
  }
  const lastThreeYears = def.robustness.lastThreeYears || [2023, 2024, 2025];
  const lastThreePositive = lastThreeYears.every((y) => {
    const yr = yearly.find((x) => x.year === y);
    return yr && yr.positiveNet === true;
  });

  const exits = [];
  if (def.robustness.exitVariants) {
    const variants = [
      { name: "2R target", rule: { ...rule, targetR: 2 }, mode: "fixed" },
      { name: "3R target", rule: { ...rule, targetR: 3 }, mode: "fixed" },
      { name: "trailing stop", rule: { ...rule }, mode: "trailing" },
    ];
    for (const v of variants) {
      if (exitMode === "trailing" && v.name === "2R target" && !String(def.rule.id).includes("vreg")) continue;
      const sim = simulateRule(bars, atr, atrMedian, stdCost, v.rule, v.mode);
      const row = rowFor({ ...v.rule, id: `${rule.id}-${v.name.replace(/\s+/g, "-")}` }, bars, sim.trades, stdCost, meta);
      exits.push({
        variant: v.name,
        n: row.n,
        grossExpectancy: row.grossExpectancy,
        netExpectancy: row.expectancy,
        tStat: row.tStat,
        blocks: row.blocks.map((b) => ({ fold: b.fold, n: b.n, expectancy: b.expectancy })),
        positiveFolds: row.positiveFolds,
        pass: row.pass,
        reasons: row.reasons,
      });
    }
  }

  const costRuns = [
    { label: "standard", cost: stdCost },
    { label: "1.5x", cost: def.cost1_5x },
    { label: "2x", cost: def.cost2x },
  ].map(({ label, cost }) => {
    const sim = simulateRule(bars, atr, atrMedian, cost, rule, exitMode);
    if (sim.trades.length !== baseSim.trades.length) {
      throw new Error(`${rule.id}: trade count changed at cost ${label}`);
    }
    const row = rowFor({ ...rule, id: `${rule.id}-cost-${label}` }, bars, sim.trades, cost, meta);
    return {
      label,
      spread: cost.spread,
      slippage: cost.slippage,
      n: row.n,
      grossExpectancy: row.grossExpectancy,
      netExpectancy: row.expectancy,
      tStat: row.tStat,
      blocks: row.blocks.map((b) => ({ fold: b.fold, n: b.n, expectancy: b.expectancy })),
      positiveFolds: row.positiveFolds,
      avgCostR: row.avgCostR,
      pass: row.pass,
      reasons: row.reasons,
    };
  });
  const cost15 = costRuns.find((c) => c.label === "1.5x");
  const survives15 = cost15 && cost15.netExpectancy != null && cost15.netExpectancy > 0;

  const fullGatePass = baseRow.pass === true;
  const killReasons = [];
  if (!fullGatePass) killReasons.push(`full-sample Standard gate (${baseRow.reasons.join("; ")})`);
  if (!neighboursPositive) {
    const neg = neighbours.filter((x) => !x.positiveNet).map((x) => x.label);
    killReasons.push(`neighbours not all positive on net (${neg.join(", ")})`);
  }
  if (!lastThreePositive) killReasons.push("last three years not all positive on net");
  if (!survives15) killReasons.push("1.5x costs not positive on net");
  const real = killReasons.length === 0;

  return {
    neighbours,
    neighboursPositive,
    yearly,
    lastThreePositive,
    exits,
    costs: costRuns,
    survives15,
    verdict: {
      real,
      fullGatePass,
      checks: {
        fullSampleStandardGatePass: fullGatePass,
        allNeighboursPositiveNet: neighboursPositive,
        lastThreeYearsPositiveNet: lastThreePositive,
        survives1_5xCostsNetPositive: survives15 === true,
      },
      killReasons,
      text: real
        ? "REAL by the pre-registered verdict rule"
        : `RESEARCH NOTE — killed by: ${killReasons.join("; ")}; nothing goes live`,
    },
  };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.register) {
    console.error(
      "usage: node scripts/round44-lab.js --register <comma-separated prereg files> [--register-only] [--out file]"
    );
    process.exitCode = 1;
    return;
  }
  const registerFiles = String(args.register)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const expectedGate = JSON.stringify({
    trades: 100,
    expectancyAbove: 0.08,
    tStat: 2.0,
    positiveBlocks: 2,
    blocks: 3,
  });

  // Register and hash every rule before any test runs.
  const defs = registerFiles.map((file) => {
    const def = JSON.parse(fs.readFileSync(path.resolve(ROOT, file), "utf-8"));
    if (!def.gate || JSON.stringify(def.gate) !== expectedGate) {
      throw new Error(`${file}: gate is fixed and cannot be changed`);
    }
    const record = preregister(def, file);
    console.log(`Registered ${def.rule.id}: hash ${record.definitionHash.slice(0, 12)} at ${record.registeredAt}`);
    return { file, def, record };
  });
  if (args["register-only"] === "true") return;

  const sourceFile = defs[0].def.rule.dataFile;
  const loaded = loadBars(sourceFile);
  const bars = resample(loaded.bars, "4h");
  const atr = atrSeries(bars, 14);
  const atrMedian = atrMedianSeries(atr, 50);
  const meta = {
    source: `${loaded.meta.source} (resampled to 4h)`,
    range: loaded.meta.range,
    bars: bars.length,
    from: new Date(bars[0].t).toISOString(),
    to: new Date(bars[bars.length - 1].t).toISOString(),
    file: sourceFile,
    timeframe: "4h",
  };

  const rulesOut = [];
  for (const { file, def, record } of defs) {
    const rule = def.rule;
    const isTrailingRule = rule.exitMode === "trailing";
    const exitMode = isTrailingRule ? "trailing" : "fixed";
    const out = {
      ruleId: rule.id,
      entryType: rule.entryType,
      regime: rule.regime,
      exitMode,
      secondBite: isTrailingRule,
      registrationFile: file,
      registrationHash: record.definitionHash,
      grossExpectancy: null,
      grossPrefilterPass: null,
      n: null,
      netExpectancy: null,
      netTStat: null,
      netPositiveFolds: null,
      pass: null,
      verdict: null,
    };

    let stdSim = null;
    let baseRow = null;

    if (isTrailingRule) {
      // Part 2: no gross prefilter; Standard gate on this one setting directly.
      stdSim = simulateRule(bars, atr, atrMedian, def.standardCost, rule, exitMode);
      baseRow = rowFor(rule, bars, stdSim.trades, def.standardCost, meta);
      out.grossExpectancy = baseRow.grossExpectancy;
      out.grossTStat = baseRow.tStat;
      out.grossBlocks = baseRow.blocks.map((b) => ({ fold: b.fold, n: b.n, expectancy: b.expectancy }));
      out.n = baseRow.n;
      out.netExpectancy = baseRow.expectancy;
      out.netTStat = baseRow.tStat;
      out.netBlocks = baseRow.blocks.map((b) => ({ fold: b.fold, n: b.n, expectancy: b.expectancy }));
      out.netPositiveFolds = baseRow.positiveFolds;
      out.avgCostR = baseRow.avgCostR;
      out.pass = baseRow.pass;
      out.netReasons = baseRow.reasons;
      out.grossPrefilterPass = true;
      out.stats = stdSim.stats;
      console.log(
        `TRAILING ${rule.id.padEnd(40)} n=${baseRow.n} gross=${baseRow.grossExpectancy}R net=${baseRow.expectancy}R ` +
          `t=${baseRow.tStat} blocks=${baseRow.positiveFolds}/3 ${baseRow.pass ? "PASS" : "fail"}`
      );
    } else {
      // Part 1: gross stage first, zero costs.
      const grossCost = def.grossPrefilter.grossCost;
      const grossSim = simulateRule(bars, atr, atrMedian, grossCost, rule, exitMode);
      const grossRow = rowFor(rule, bars, grossSim.trades, grossCost, meta);
      const gross = grossRow.grossExpectancy;
      const n = grossRow.n;
      const grossPrefilterPass =
        n >= 100 && gross != null && gross > def.grossPrefilter.thresholdR;
      out.grossExpectancy = gross;
      out.grossTStat = grossRow.tStat;
      out.grossBlocks = grossRow.blocks.map((b) => ({ fold: b.fold, n: b.n, expectancy: b.expectancy }));
      out.grossPositiveFolds = grossRow.positiveFolds;
      out.grossPrefilterPass = grossPrefilterPass;
      out.n = n;
      out.stats = grossSim.stats;
      console.log(
        `GROSS ${rule.id.padEnd(40)} n=${String(n).padStart(5)} gross=${gross >= 0 ? "+" : ""}${gross.toFixed(3)}R ` +
          `t=${grossRow.tStat} blocks=${grossRow.positiveFolds}/3 -> ${grossPrefilterPass ? "SURVIVED" : "REJECTED"}`
      );
      if (!grossPrefilterPass) {
        out.verdict =
          n < 100
            ? `REJECTED at gross prefilter (${n} trades, needs 100)`
            : `REJECTED at gross prefilter (gross ${gross.toFixed(3)}R <= +0.080R)`;
        rulesOut.push(out);
        continue;
      }
      stdSim = simulateRule(bars, atr, atrMedian, def.standardCost, rule, exitMode);
      if (stdSim.trades.length !== grossSim.trades.length) {
        throw new Error(`${rule.id}: trade count changed between gross and Standard`);
      }
      baseRow = rowFor(rule, bars, stdSim.trades, def.standardCost, meta);
      out.n = baseRow.n;
      out.netExpectancy = baseRow.expectancy;
      out.netTStat = baseRow.tStat;
      out.netBlocks = baseRow.blocks.map((b) => ({ fold: b.fold, n: b.n, expectancy: b.expectancy }));
      out.netPositiveFolds = baseRow.positiveFolds;
      out.avgCostR = baseRow.avgCostR;
      out.pass = baseRow.pass;
      out.netReasons = baseRow.reasons;
      console.log(
        `STD   ${rule.id.padEnd(40)} n=${baseRow.n} gross=${baseRow.grossExpectancy}R net=${baseRow.expectancy}R ` +
          `t=${baseRow.tStat} blocks=${baseRow.positiveFolds}/3 ${baseRow.pass ? "PASS" : "fail"}`
      );
    }

    // Full robustness set on anything that reached Standard costs.
    out.robustness = runRobustness({
      rule,
      bars,
      atr,
      atrMedian,
      meta,
      def,
      baseRow,
      baseSim: stdSim,
      exitMode,
    });
    out.verdict = out.robustness.verdict.text;
    rulesOut.push(out);
  }

  const output = {
    round: "Round 44 — 4h gold volatility-regime rules and strict pullback trailing rule",
    registrations: defs.map(({ def, record, file }) => ({ file, ruleId: def.rule.id, registration: record })),
    finishedAt: new Date().toISOString(),
    gate: defs[0].record.gate,
    series: meta,
    rules: rulesOut,
  };
  const outPath = args.out || path.join(ROOT, "scripts", "rounds", "round44-results.json");
  fs.writeFileSync(path.resolve(ROOT, outPath), JSON.stringify(output, null, 2));
  console.log(`\nwrote ${path.resolve(ROOT, outPath)}`);
  const survivors = rulesOut.filter((r) => r.grossPrefilterPass && !r.secondBite);
  console.log(
    `Gross prefilter survivors (part 1): ${survivors.length ? survivors.map((r) => r.ruleId).join(", ") : "none"}`
  );
  for (const r of rulesOut) console.log(`VERDICT ${r.ruleId}: ${r.verdict}`);
}

main();
