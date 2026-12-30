# Round 45 — Forward shadow run and ATR-above filter row

**Pre-registered 30 December 2026. Research and shadow only. No live rule, setting or trading path changed. Nothing goes to Exness. Nothing is posted to the Discord signal channel.**

## Part 1 — One more row: trailing strict pullback + ATR above its 50-bar median

Pre-registration: `scripts/rounds/round45-pullback-strict-trailing-vreg-above.json`, hash `6c1098a4c4e2`, written and hashed before any test ran. It is the Round 44 passing trailing rule with one extra filter: at the signal bar, ATR(14) must be strictly above the median of ATR(14) over the 50 bars before it (excluding the signal bar). Everything else is unchanged: strict 4h gold pullback entry, initial stop 2.0 × ATR(14) with fixed 0.88 floor, trailing 2.0 × ATR(14) behind the best close since entry, 20-bar time exit, Exness Standard costs, old data only (hold-out cut 2026-12-10T00:00:00Z).

The filter was chosen after Rounds 43 and 44 showed the above-median regime carried the edge on both entries. That makes it a possible fitted extra. It has to pass the full check set to count as more than that.

### Base rule (full sample, Standard costs)

| Trades | Gross R | Net R | t | Blocks | Avg cost R | Gate |
|---:|---:|---:|---:|---|---:|---|
| 229 | +0.132 | +0.112 | 1.43 | 2/3 | 0.0203 | **Fail** — t 1.43 (needs 2.0) |

Block net R: +0.299 / −0.056 / +0.111 (2 of 3 positive).

### Check 1 — Nine neighbour settings (EMA 10/20/30 × SMA 150/200/250, filter and trailing exit unchanged)

| EMA / SMA | Trades | Gross R | Net R | t | Blocks | Positive on net? | Passes full gate? |
|---|---:|---:|---:|---:|---|---|---|
| 10 / 150 | 481 | +0.115 | +0.095 | 1.65 | 2/3 | Yes | No (t) |
| 10 / 200 | 474 | +0.116 | +0.096 | 1.63 | 2/3 | Yes | No (t) |
| 10 / 250 | 460 | +0.107 | +0.087 | 1.49 | 2/3 | Yes | No (t) |
| 20 / 150 | 231 | +0.152 | +0.132 | 1.70 | 2/3 | Yes | No (t) |
| **20 / 200 (base)** | 229 | +0.132 | +0.112 | 1.43 | 2/3 | Yes | No (t) |
| 20 / 250 | 227 | +0.108 | +0.088 | 1.14 | 2/3 | Yes | No (t) |
| 30 / 150 | 177 | +0.161 | +0.141 | 1.60 | 3/3 | Yes | No (t) |
| 30 / 200 | 169 | +0.142 | +0.122 | 1.36 | 3/3 | Yes | No (t) |
| 30 / 250 | 170 | +0.112 | +0.092 | 1.06 | 3/3 | Yes | No (t) |

**Neighbour check: PASS** — all nine positive on net (+0.087R to +0.141R). None reaches t 2.0.

### Check 2 — Year by year

| Year | Trades | Gross R | Net R | t | Positive on net? |
|---|---:|---:|---:|---:|---|
| 2010 | 11 | +0.396 | +0.376 | 1.29 | Yes |
| 2011 | 14 | +0.557 | +0.542 | 1.34 | Yes |
| 2012 | 10 | -0.043 | -0.061 | -0.21 | No |
| 2013 | 13 | +0.422 | +0.404 | 0.88 | Yes |
| 2014 | 13 | +0.004 | -0.023 | -0.12 | No |
| 2015 | 20 | +0.145 | +0.120 | 0.49 | Yes |
| 2016 | 12 | -0.122 | -0.146 | -0.43 | No |
| 2017 | 16 | +0.001 | -0.028 | -0.12 | No |
| 2018 | 17 | -0.162 | -0.192 | -1.13 | No |
| 2019 | 6 | +1.003 | +0.976 | 1.18 | Yes |
| 2020 | 14 | -0.023 | -0.039 | -0.13 | No |
| 2021 | 14 | +0.276 | +0.257 | 0.78 | Yes |
| 2022 | 21 | +0.109 | +0.092 | 0.37 | Yes |
| 2023 | 14 | +0.140 | +0.121 | 0.45 | **Yes** |
| 2024 | 19 | +0.156 | +0.142 | 0.35 | **Yes** |
| 2025 | 15 | -0.169 | -0.178 | -0.96 | **No** |

**Last three years called out:** 2023 +0.121R, 2024 +0.142R, 2025 −0.178R. **Check: FAIL** — 2025 is negative. Overall 9 positive years and 7 negative years.

### Check 3 — Exit variants (base setting, Standard costs)

| Exit | Trades | Gross R | Net R | t | Blocks | Gate |
|---|---:|---:|---:|---:|---|---|
| 2R target | 223 | +0.170 | +0.151 | 1.88 | 2/3 | Fail (t) |
| 3R target | 222 | +0.177 | +0.158 | 1.85 | 2/3 | Fail (t) |
| Trailing stop (rule exit) | 229 | +0.132 | +0.112 | 1.43 | 2/3 | Fail (t) |

All three stay positive on net; none reaches t 2.0. The trailing exit is the weakest of the three under this filter.

### Check 4 — Costs

| Cost row | Spread | Slippage | Trades | Gross R | Net R | t | Blocks | Avg cost R | Gate |
|---|---:|---:|---:|---:|---:|---:|---|---:|---|
| Standard | 0.22 | 0.055 | 229 | +0.132 | +0.112 | 1.43 | 2/3 | 0.0203 | Fail (t) |
| 1.5× Standard | 0.33 | 0.0825 | 229 | +0.132 | +0.102 | 1.30 | 2/3 | 0.0304 | Positive net; fails t |
| 2× Standard | 0.44 | 0.11 | 229 | +0.132 | +0.091 | 1.17 | 2/3 | 0.0405 | Positive net; fails t |

**Cost check: PASS** on the kill rule (1.5× stays positive at +0.102R). Trade count is 229 in every row.

### Verdict for the filter row

**RESEARCH NOTE — nothing goes live.** Killed by the full-sample Standard gate on **t 1.43** and by the **last three years** check (2025 −0.178R). All nine neighbours are positive on net and 1.5× costs stay positive on net.

### Does the filter help, or is it a fitted extra?

**It hurts this rule. It is a fitted extra, not a help.**

| Measure | Round 44 trailing rule, no filter | Round 45 same rule + ATR above median | Change |
|---|---:|---:|---:|
| Trades | 455 | 229 | −226 (half the sample removed) |
| Gross R per trade | +0.161 | +0.132 | −0.029 |
| Net R per trade | +0.138 | +0.112 | −0.026 |
| t-stat | 2.26 | 1.43 | −0.83 |
| Blocks positive | 2/3 | 2/3 | same |
| Full Standard gate | Pass | Fail (t 1.43) | fails |
| Last three years | Pass (+0.558 / +0.276 / +0.132) | Fail (2025 −0.178) | fails |
| 1.5× costs net | +0.126 (t 2.07, pass) | +0.102 (t 1.30, fail) | weaker |
| 2× costs net | +0.114 (t 1.88) | +0.091 (t 1.17) | weaker |

The filter cuts trade count in half, lowers gross and net R on every row, and turns a passing rule into a failing one. It looked helpful only in the fixed-2R Round 44 filter row (net +0.151R); with the trailing exit it removes trades that carry the edge. The above-median regime finding does not transfer to the trailing rule. The passing rule stays the **unfiltered** Round 44 trailing strict pullback, now in the forward shadow run below.

## Part 2 — Forward shadow run for the passing trailing rule

Shadow rule: 4h XAUUSD strict pullback with the fixed 2.0 × ATR(14) trailing exit, exactly as pre-registered in Round 44 rule 2. It is the only rule in the shadow run.

- **Code:** `server/shadowr45.js` (log only; it never places an order, calls the broker, writes the live journal or signals tracker, reads/changes live settings, or posts to Discord).
- **State:** `shadow-r45.json` in the app's state folder (`/data/shadow-r45.json` on the host, added to `stateDir.FILES`, `Dockerfile` and `.gitignore`).
- **Watcher hook:** the live watch cycle fetches closed 4h gold bars (`candlesMod.getCandles(goldInst.candleSymbol, "4h", "1y")`) and passes them to `shadowR45Mod.cycle`.
- **Page for Youssef:** `/shadow-r45` on the app address — lists the open trade, every closed shadow trade, the running R and the progress to the sample size. Read-only, public, no controls.
- **JSON endpoint:** `/api/shadow-r45` (read-only) returns the rule, summary, open trade and the last 100 closed trades with cumulative R.

### What each shadow trade records

Entry time, side, raw entry and entry fill, initial stop, current/trailed stop, every trail update (time, new stop, best close), ATR at signal, risk, bars held, exit time, exit reason (`trailing-stop` or `time`), raw exit and fill exit, gross R, cost R, net R after Exness Standard costs (spread 0.22, slippage 0.055, commission 0), and running cumulative R. One open shadow trade at a time; a new signal can form only on a bar after the exit bar. Only 4h bars that close after the logger starts are processed; there is no backfill.

### Verification

The shadow module was replayed on the old 4h gold research series (25,550 bars, 2010–2025) with a fresh state folder. It produced exactly the Round 44 backtest result: **455 closed trades, running +62.7R, average +0.138R, t 2.26, 188 wins and 267 losses, 2/3 blocks positive**. The first trade and last trade records include full trail-update lists. This checks the shadow arithmetic against the pre-registered result; it does not backfill the live shadow file.

### Sample needed and what counts as a pass

At the tested rate of **455 trades over 16 years = about 28 trades a year**:

- **Time to the minimum sample:** 100 trades ÷ 28 per year = 3.57 years = **about 43 months (3.6 years)** of forward 4h data. Before 100 closed shadow trades, nothing may be called a pass or a fail; the running R is only a progress number.
- **Pass rule (same pre-registered gate):** at least **100 closed shadow trades**, **net above +0.08R per trade** after Exness Standard costs, **t-stat 2.0 or more**, and **2 of 3 chronological blocks positive**.
- **Plain warning on what that means:** with the spread seen in the Round 44 sample (per-trade standard deviation about 1.30R), hitting t ≥ 2.0 at 100 trades needs a net edge of about **+0.26R per trade**. At the tested edge of +0.138R, t ≥ 2.0 needs about **356 trades, or roughly 12.7 years** at 28 trades a year. So 43 months is the earliest the 100-trade count can be met, not a promise that t will clear at that time. The shadow run should be read at 100 trades against the pass rule above and continued for longer if t is still below 2.0.

### Deployment status (corrected)

- **Live host:** `https://zonewatch.de.deplexo.com` on Deplexo. `zonewatch.productecho.com` is a dead host (503) and is not the live site.
- **Code on main:** commits `ca9b53c` (shadow code) and `5cfebb8` (report) are on `origin/main`. `server/index.js` on main imports `./shadowr45` and registers `/api/shadow-r45` and `/shadow-r45`; `server/shadowr45.js` and `public/shadow-r45.html` are on main.
- **Rebuild triggered:** Deplexo CLI, `deplexo --insecure-storage --json deploy --app 642a517a-6ab4-44c2-9966-1a14bb250bd9`. Deployment `de3649fb-97db-4f36-b4cd-a9d35bc9e261` was created 04:33:11 UTC and reached `success` at 04:34:38 UTC on 30 December 2026.
- **Live checks after rebuild:** `GET /api/health` → 200, `ok: true`, build `5c9b8859e1`; `GET /api/shadow-r45` → 200 JSON; `GET /shadow-r45` → 200 HTML (the Shadow Run page). The build id stays `5c9b8859e1` because it is the sha1 of `public/index.html`, which this round did not change.
- **Shadow start:** `startedAt` 2026-12-30T04:34:36.291Z. It is waiting for the first closed 4h gold bar after start (the 04:00–08:00 UTC bar closes at 08:00 UTC). No backfill; `barsSeen: 0`, `closed: 0` at the first check.
- **Manual fallback:** in the Deplexo dashboard the action is **Rebuild** (or the CLI command above).

## Files

- Pre-registration: `scripts/rounds/round45-pullback-strict-trailing-vreg-above.json` and `.preregistration.json`
- Results: `scripts/rounds/round45-results.json`
- Script patch: `scripts/round44-lab.js` (round-45 type and exit-variant support)
- Shadow code: `server/shadowr45.js`; route hook in `server/index.js`; page `public/shadow-r45.html`; state registration in `server/stateDir.js`, `Dockerfile`, `.gitignore`
- Report: `docs/round45-shadow-and-filter.md`
