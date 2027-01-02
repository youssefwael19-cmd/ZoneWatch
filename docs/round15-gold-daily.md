# Round 15 — Gold daily: 15m-ATR dip, roll40 regime test, disaster caps

**Research only. No live rule changed, no demo rule changed, no API or setting changed, no deploy. The sealed hold-out was not read or touched.**

## Pre-registration

- Definition: `scripts/rounds/round15-gold-daily.json`; record: `scripts/rounds/round15-gold-daily.preregistration.json`.
- Registered before any Round 15 test ran: **2027-01-02T05:12:14.460Z**, SHA-256 hash **b25404efb4dca8b3fe2ba9ec76cb55ebe181069c26c4f8c1ea0fa57617b65e0c** (hash of the definition file bytes).
- New trials in this grid: **7** (3 dip multiples + 1 walk-forward roll selector + 3 disaster caps). Every new row is counted in N and in DSR variance, failures included.
- Prior trial count: **1075** (993 Round 11 + 69 Round 13 + 13 Round 14). Total N for DSR: **1082**.
- DSR: Bailey & Lopez de Prado DSR. Per-trade Sharpe = mean(R)/sd(R), annualised by sqrt(trades per year) with a fixed 16-year span. Trial variance V uses 82 prior counted trial Sharpes (69 Round 13 + 13 Round 14; the Round 14 zero-trade dip row counts as Sharpe 0) plus all 7 new Round 15 trial Sharpes. Blocks are three equal chronological calendar thirds of 2010-2025.

## Data and fixed method

- Data: `research/gold-long/xauusd-15m.json`, HistData XAUUSD 15m, **376837 bars**, 2010-01-03T23:00:00.000Z to 2025-12-31T21:45:00.000Z, strictly before the sealed hold-out cut 2026-12-10T00:00:00Z.
- Trading day starts 22:00 UTC; daily bars are built from 22:00 to 21:45 UTC. Drift sessions kept: only full 5-hour sessions ending at 02:45 UTC (16/19/20 bars).
- Entry/exit fills use 15m bars. A stop/cap is checked before a target when both are inside the same bar. Time exits use the close of the last bar before the exit time.
- Costs: USD/oz round trip at **0.20, 0.24, 0.30 and 0.45** (Exness Standard is 0.45). For plain drift, dip, walk-forward and cap rows, 1R is 1 USD/oz at 0.01 lot (1 oz), so net R equals net USD/oz. For the strong-day baseline, R is the stop distance.
- Gate at 0.45 cost: 100+ trades, net >= +0.08R, t >= 2, at least 2/3 blocks positive, DSR >= 0.95. The same gate is shown at each cost in the cost table.

### Trial variance and DSR count

| Cost | Prior Sharpes | Round 15 new Sharpes | Trial Sharpe SD | Trial variance V | N |
|---|---:|---:|---:|---:|---:|
| 0.20 | 82 | 7 | 0.3416 | 0.11670 | 1082 |
| 0.24 | 82 | 7 | 0.3165 | 0.10016 | 1082 |
| 0.30 | 82 | 7 | 0.2833 | 0.08028 | 1082 |
| 0.45 | 82 | 7 | 0.2377 | 0.05648 | 1082 |

All 7 new rows are in V and N. Prior Sharpes are 69 from Round 13 plus 13 from Round 14 (including the zero-trade Round 14 dip row as Sharpe 0).

## 1. 15m-ATR intraday dip inside 22:00–03:00 UTC

Daily filter chosen before testing: **prior completed daily close > SMA200** of daily closes. Entry: during 22:00–03:00 UTC, first 15m bar whose low reaches `priorClose - multiple x ATR15`. `ATR15` is the simple average true range over the last 14 completed 15m bars before 22:00 UTC. Buy at the band; if the bar opens below the band, fill at the bar open. One trade per day. Exit at the 03:00 UTC close. No stop. Three pre-registered multiples: 0.5, 1.0, 1.5. All three are new trials.

| Test | Trades | /yr | Win % | Net 0.45 | t 0.45 | DSR 0.45 | Blocks @0.45 | Worst-case risk @0.01 lot | Gate @0.45 |
|---|---:|---:|---:|---:|---:|---:|---|---|---|
| 15m-ATR dip 0.5x below prior close, SMA200 filter | 1804 | 112.8 | 50.0 | 0.3499 | 2.05 | 0.0000 | -0.035 / 0.136 / 0.690 (2/3) | no stop; worst adverse $115.24 | FAIL |
| 15m-ATR dip 1.0x below prior close, SMA200 filter | 1518 | 94.9 | 51.2 | 0.3096 | 1.76 | 0.0000 | 0.016 / 0.184 / 0.550 (3/3) | no stop; worst adverse $109.43 | FAIL |
| 15m-ATR dip 1.5x below prior close, SMA200 filter | 1252 | 78.3 | 51.7 | 0.4369 | 2.26 | 0.0000 | 0.289 / 0.248 / 0.661 (3/3) | no stop; worst adverse $103.61 | FAIL |

| Multiple | Eligible filter days | Signal days | Filled trades | Net 0.20 | t 0.20 | DSR 0.20 | Net 0.45 | t 0.45 | DSR 0.45 | Worst adverse USD |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 0.5 | 2269 | 1804 | 1804 | 0.5999 | 3.52 | 0.0000 | 0.3499 | 2.05 | 0.0000 | $115.24 |
| 1.0 | 2269 | 1518 | 1518 | 0.5596 | 3.18 | 0.0000 | 0.3096 | 1.76 | 0.0000 | $109.43 |
| 1.5 | 2269 | 1252 | 1252 | 0.6869 | 3.55 | 0.0000 | 0.4369 | 2.26 | 0.0000 | $103.61 |

**Dip answer:** the best dip row at 0.45 cost is `dip15-1.5`: 1252 trades (78.3/yr), net **0.4369R**, t **2.26**, 3/3 blocks, DSR **0.0000**, worst adverse **$103.61**. At 0.20 cost it is 0.6869R, t 3.55, DSR 0.0000. Pass at 0.45: none. Pass at 0.20: none.

## 2. Roll40 regime problem — honest answer

### 2a. What roll40 looks like in 2010–2021 alone

Roll40 net at 0.45 on **2010–2021 alone**: **1994 trades** (124.7/yr), win rate 51.0%, net expectancy **0.1247R**, t **1.13**, total 248.72R. Three equal chronological blocks of that 2010–2021 sample: -0.0457 / 0.0495 / 0.3708 (2/3 positive).
For comparison, the same roll40 rule on 2022–2025 was reported in Round 14 at +1.4439R (t 3.74) and it held most of the full-sample R. The honest reading: on 2010–2021 the net of 0.1247R is above +0.08R, but t 1.13 is below 2.0 and the sample fails the gate. The edge is not stable across the full 16 years.

### 2b. Rolling 3-year walk-forward selector among fixed menu 20/40/60

At the start of each UTC month from January 2013 to December 2025, the selector uses only drift days in the prior 36 months to compute net expectancy at 0.45 for lookbacks **20, 40, 60** with the rule “prior lookback average 22:00–03:00 move >= 0”. It picks the best training lookback (tie-break lower first) and applies it to the next month. The 20/40/60 lookbacks were already counted in Round 13; the new trial is the selector itself.

| Test | Trades | /yr | Win % | Net 0.45 | t 0.45 | DSR 0.45 | Blocks @0.45 | Worst-case risk @0.01 lot | Gate @0.45 |
|---|---:|---:|---:|---:|---:|---:|---|---|---|
| Rolling 3-year walk-forward selector among roll 20/40/60 | 2321 | 145.1 | 52.6 | 0.5486 | 3.64 | 0.9998 | 0.165 / 0.108 / 1.014 (3/3) | no stop; worst adverse $119.27 | PASS |

**Walk-forward answer:** out-of-sample **2013–2025** gives **2321 trades** (145.1/yr), net **0.5486R** at 0.45 cost, t **3.64**, 3/3 blocks, DSR **0.9998**. It does keep expectancy above 0.2R with t above 2. At 0.20 cost: 0.7986R, t 5.29, DSR 1.0000. Selected lookback counts over 156 months: 20=61, 40=91, 60=4.
The walk-forward period still depends on recent years: 2013–2021 out-of-sample is 0.1783R (t 1.53, 1540 trades), while 2022–2025 is 1.2787R (t 3.34, 781 trades). It does clear the 0.2R/t>2 question on the full out-of-sample period; the recent-year share is shown so the result is not read as fixed across all years.
Plainly: the selected filter clears the 0.2R and t>2 question on the 2013–2025 walk-forward. The full gate (blocks and DSR) also passes at 0.45, but the edge still sits mostly in 2022–2025.

## 3. Disaster cap for plain everyday drift

Tested account: **$1000**. Cap levels: **5%, 8%, 12%** = **$50 / $80 / $120** per trade at 0.01 lot. Rule: plain drift entries; close early only if the adverse move reaches the cap; otherwise exit 03:00 UTC. 1R = 1 USD/oz. All three caps are new trials.

| Test | Trades | /yr | Win % | Net 0.45 | t 0.45 | DSR 0.45 | Blocks @0.45 | Worst-case risk @0.01 lot | Gate @0.45 |
|---|---:|---:|---:|---:|---:|---:|---|---|---|
| Plain drift disaster cap 5% ($50) | 3790 | 237 | 50.8 | 0.2449 | 2.19 | 0.0000 | -0.097 / -0.025 / 0.786 (1/3) | $50.00 cap/stop (avg), worst $50.00 | FAIL |
| Plain drift disaster cap 8% ($80) | 3790 | 237 | 50.8 | 0.2572 | 2.29 | 0.0000 | -0.088 / -0.025 / 0.814 (1/3) | $80.00 cap/stop (avg), worst $80.00 | FAIL |
| Plain drift disaster cap 12% ($120) | 3790 | 237 | 50.8 | 0.2913 | 2.69 | 0.0000 | -0.088 / -0.025 / 0.909 (1/3) | $120.00 cap/stop (avg), worst $120.00 | FAIL |

| Cap | Cap USD | Triggered trades | Triggers/yr | Net 0.45 | Cost vs plain (R/trade) | t 0.45 | Blocks @0.45 | DSR 0.45 | Worst loss/trade with cap | Worst adverse before exit | Gate @0.45 |
|---|---:|---:|---:|---:|---:|---:|---|---:|---:|---:|---|
| 5% | $50 | 8 | 0.50 | 0.2449 | 0.0464 | 2.19 | -0.097 / -0.025 / 0.786 (1/3) | 0.0000 | $50.00 | $119.27 | FAIL |
| 8% | $80 | 2 | 0.13 | 0.2572 | 0.0341 | 2.29 | -0.088 / -0.025 / 0.814 (1/3) | 0.0000 | $80.00 | $119.27 | FAIL |
| 12% | $120 | 0 | 0.00 | 0.2913 | 0.0000 | 2.69 | -0.088 / -0.025 / 0.909 (1/3) | 0.0000 | $47.49 | $119.27 | FAIL |

**Cap answer:** at 0.45 cost plain drift has net 0.2913R and fails the gate on blocks/DSR. Pass at 0.45: none. Bigger caps trigger less and cost less expectancy in this sample.

## Gate passes and cost cliffs

### New trials passing all gates at 0.45 cost
- Rolling 3-year walk-forward selector among roll 20/40/60

### New trials passing all gates at 0.20 cost
- Rolling 3-year walk-forward selector among roll 20/40/60
- Plain drift disaster cap 12% ($120)

### Cost cliff for all new trials and key reference rows

| Test | Cost | Trades | Net R | t | Blocks positive | DSR | Sharpe (ann.) | Max DD R | Gate |
|---|---:|---:|---:|---:|---|---:|---:|---:|---|
| Existing strong-day break same-day | 0.20 | 148 | 0.2606 | 6.84 | 3/3 | 0.9994 | 1.711 | -2.65 | PASS |
| Existing strong-day break same-day | 0.24 | 148 | 0.2565 | 6.73 | 3/3 | 0.9998 | 1.683 | -2.68 | PASS |
| Existing strong-day break same-day | 0.30 | 148 | 0.2503 | 6.57 | 3/3 | 1.0000 | 1.643 | -2.71 | PASS |
| Existing strong-day break same-day | 0.45 | 148 | 0.2347 | 6.16 | 3/3 | 1.0000 | 1.540 | -2.81 | PASS |
| Existing everyday drift, plain | 0.20 | 3790 | 0.5413 | 5.00 | 3/3 | 0.9995 | 1.249 | -220.64 | PASS |
| Existing everyday drift, plain | 0.24 | 3790 | 0.5013 | 4.63 | 3/3 | 0.9994 | 1.157 | -223.27 | PASS |
| Existing everyday drift, plain | 0.30 | 3790 | 0.4413 | 4.07 | 3/3 | 0.9969 | 1.019 | -227.23 | PASS |
| Existing everyday drift, plain | 0.45 | 3790 | 0.2913 | 2.69 | 1/3 | 0.0000 | 0.672 | -346.33 | FAIL |
| Existing everyday drift + roll40 filter | 0.20 | 2782 | 0.7484 | 5.53 | 3/3 | 1.0000 | 1.384 | -183.23 | PASS |
| Existing everyday drift + roll40 filter | 0.24 | 2782 | 0.7084 | 5.24 | 3/3 | 1.0000 | 1.310 | -184.55 | PASS |
| Existing everyday drift + roll40 filter | 0.30 | 2782 | 0.6484 | 4.79 | 3/3 | 1.0000 | 1.199 | -186.53 | PASS |
| Existing everyday drift + roll40 filter | 0.45 | 2782 | 0.4984 | 3.68 | 2/3 | 1.0000 | 0.921 | -191.48 | PASS |
| 15m-ATR dip 0.5x below prior close, SMA200 filter | 0.20 | 1804 | 0.5999 | 3.52 | 3/3 | 0.0000 | 0.881 | -192.69 | FAIL |
| 15m-ATR dip 0.5x below prior close, SMA200 filter | 0.24 | 1804 | 0.5599 | 3.29 | 3/3 | 0.0000 | 0.822 | -193.77 | FAIL |
| 15m-ATR dip 0.5x below prior close, SMA200 filter | 0.30 | 1804 | 0.4999 | 2.94 | 3/3 | 0.0000 | 0.734 | -195.39 | FAIL |
| 15m-ATR dip 0.5x below prior close, SMA200 filter | 0.45 | 1804 | 0.3499 | 2.05 | 2/3 | 0.0000 | 0.514 | -200.81 | FAIL |
| 15m-ATR dip 1.0x below prior close, SMA200 filter | 0.20 | 1518 | 0.5596 | 3.18 | 3/3 | 0.0000 | 0.796 | -177.10 | FAIL |
| 15m-ATR dip 1.0x below prior close, SMA200 filter | 0.24 | 1518 | 0.5196 | 2.96 | 3/3 | 0.0000 | 0.739 | -178.37 | FAIL |
| 15m-ATR dip 1.0x below prior close, SMA200 filter | 0.30 | 1518 | 0.4596 | 2.61 | 3/3 | 0.0000 | 0.654 | -181.25 | FAIL |
| 15m-ATR dip 1.0x below prior close, SMA200 filter | 0.45 | 1518 | 0.3096 | 1.76 | 3/3 | 0.0000 | 0.440 | -188.45 | FAIL |
| 15m-ATR dip 1.5x below prior close, SMA200 filter | 0.20 | 1252 | 0.6869 | 3.55 | 3/3 | 0.0000 | 0.887 | -139.07 | FAIL |
| 15m-ATR dip 1.5x below prior close, SMA200 filter | 0.24 | 1252 | 0.6469 | 3.34 | 3/3 | 0.0000 | 0.835 | -139.91 | FAIL |
| 15m-ATR dip 1.5x below prior close, SMA200 filter | 0.30 | 1252 | 0.5869 | 3.03 | 3/3 | 0.0000 | 0.758 | -141.17 | FAIL |
| 15m-ATR dip 1.5x below prior close, SMA200 filter | 0.45 | 1252 | 0.4369 | 2.26 | 3/3 | 0.0000 | 0.564 | -144.32 | FAIL |
| Rolling 3-year walk-forward selector among roll 20/40/60 | 0.20 | 2321 | 0.7986 | 5.29 | 3/3 | 1.0000 | 1.324 | -249.35 | PASS |
| Rolling 3-year walk-forward selector among roll 20/40/60 | 0.24 | 2321 | 0.7586 | 5.03 | 3/3 | 1.0000 | 1.258 | -250.87 | PASS |
| Rolling 3-year walk-forward selector among roll 20/40/60 | 0.30 | 2321 | 0.6986 | 4.63 | 3/3 | 1.0000 | 1.158 | -253.15 | PASS |
| Rolling 3-year walk-forward selector among roll 20/40/60 | 0.45 | 2321 | 0.5486 | 3.64 | 3/3 | 0.9998 | 0.909 | -258.85 | PASS |
| Plain drift disaster cap 5% ($50) | 0.20 | 3790 | 0.4949 | 4.43 | 3/3 | 0.3758 | 1.107 | -232.89 | FAIL |
| Plain drift disaster cap 5% ($50) | 0.24 | 3790 | 0.4549 | 4.07 | 3/3 | 0.2976 | 1.017 | -235.53 | FAIL |
| Plain drift disaster cap 5% ($50) | 0.30 | 3790 | 0.3949 | 3.53 | 3/3 | 0.0854 | 0.883 | -239.49 | FAIL |
| Plain drift disaster cap 5% ($50) | 0.45 | 3790 | 0.2449 | 2.19 | 1/3 | 0.0000 | 0.548 | -356.25 | FAIL |
| Plain drift disaster cap 8% ($80) | 0.20 | 3790 | 0.5072 | 4.52 | 3/3 | 0.5862 | 1.130 | -220.64 | FAIL |
| Plain drift disaster cap 8% ($80) | 0.24 | 3790 | 0.4672 | 4.16 | 3/3 | 0.5320 | 1.041 | -223.27 | FAIL |
| Plain drift disaster cap 8% ($80) | 0.30 | 3790 | 0.4072 | 3.63 | 3/3 | 0.2906 | 0.907 | -227.23 | FAIL |
| Plain drift disaster cap 8% ($80) | 0.45 | 3790 | 0.2572 | 2.29 | 1/3 | 0.0000 | 0.573 | -346.33 | FAIL |
| Plain drift disaster cap 12% ($120) | 0.20 | 3790 | 0.5413 | 5.00 | 3/3 | 0.9995 | 1.249 | -220.64 | PASS |
| Plain drift disaster cap 12% ($120) | 0.24 | 3790 | 0.5013 | 4.63 | 3/3 | 0.9994 | 1.157 | -223.27 | PASS |
| Plain drift disaster cap 12% ($120) | 0.30 | 3790 | 0.4413 | 4.07 | 3/3 | 0.9969 | 1.019 | -227.23 | PASS |
| Plain drift disaster cap 12% ($120) | 0.45 | 3790 | 0.2913 | 2.69 | 1/3 | 0.0000 | 0.672 | -346.33 | FAIL |

## What failed and why

- **15m-ATR dip 0.5x below prior close, SMA200 filter:** FAIL at 0.45. 1804 trades (112.8/yr), net 0.3499R, t 2.05, 2/3 blocks, DSR 0.0000, at 0.20 net 0.5999R, t 3.52, DSR 0.0000. Worst adverse $115.24.
- **15m-ATR dip 1.0x below prior close, SMA200 filter:** FAIL at 0.45. 1518 trades (94.9/yr), net 0.3096R, t 1.76, 3/3 blocks, DSR 0.0000, at 0.20 net 0.5596R, t 3.18, DSR 0.0000. Worst adverse $109.43.
- **15m-ATR dip 1.5x below prior close, SMA200 filter:** FAIL at 0.45. 1252 trades (78.3/yr), net 0.4369R, t 2.26, 3/3 blocks, DSR 0.0000, at 0.20 net 0.6869R, t 3.55, DSR 0.0000. Worst adverse $103.61.
- **Rolling 3-year walk-forward selector:** PASS at 0.45. 2321 trades, net 0.5486R, t 3.64, 3/3 blocks, DSR 0.9998; at 0.20 net 0.7986R, t 5.29, DSR 1.0000. It clears the 0.2R/t>2 question.
- **Plain drift disaster cap 5% ($50):** FAIL at 0.45. Triggered 8 times (0.50/yr), net 0.2449R vs plain 0.2913R (cost 0.0464R/trade), t 2.19, 1/3 blocks, DSR 0.0000, worst loss/trade $50.00.
- **Plain drift disaster cap 8% ($80):** FAIL at 0.45. Triggered 2 times (0.13/yr), net 0.2572R vs plain 0.2913R (cost 0.0341R/trade), t 2.29, 1/3 blocks, DSR 0.0000, worst loss/trade $80.00.
- **Plain drift disaster cap 12% ($120):** FAIL at 0.45. Triggered 0 times (0.00/yr), net 0.2913R vs plain 0.2913R (cost 0.0000R/trade), t 2.69, 1/3 blocks, DSR 0.0000, worst loss/trade $47.49.
- **Trial count:** all 7 new rows are counted in N and V, including failures; N = 1,082 and V uses 89 trial Sharpes (69 + 13 + 7), with the Round 14 zero-trade row counted as Sharpe 0.

## Plain-language answer and next step

**Does any row beat the two demo rules? No — no single new row beats both.** One new row, the **rolling 3-year walk-forward selector**, passes all gates at 0.45 and 0.20 cost: 2321 trades (145.1/yr), net **0.5486R**, t **3.64**, 3/3 blocks, DSR **0.9998**. It improves the drift filter itself: net 0.5486R vs roll40 0.4984R and 3/3 vs 2/3 blocks. But it does **not** beat the strong-day rule: t 3.64 vs 6.16, DSR 0.9998 vs 1.0000, and it has no stop (worst adverse $119.27 vs strong-day stop risk $36.92, 148 trades). It is a better drift filter, not a better replacement for both demo rules.

**Disaster cap choice:** choose the **12% ($120) cap** for the demo drift rule. It triggered 0 times (0.00/yr) and kept net at 0.2913R versus 0.2913R plain; its worst actual loss in the sample was $47.49 and the cap limits any future loss to at most $120.00 if filled at the cap. The 5% cap triggered 8 times (0.50/yr) and cost 0.0464R/trade; the 8% cap triggered 2 times (0.13/yr) and cost 0.0341R/trade. The 12% cap is above the worst adverse move seen ($119.27), so it never interfered in 16 years; it is free insurance for a future extreme, not a fix for plain drift's 1/3 blocks or DSR 0.0000 at 0.45.

**Single next thing to test:** test the 12% disaster cap on the walk-forward-selected roll filter as one pre-registered trial, because that is the only new passing row and the cap that did not cut its historical edge.

## Files and checks

- Pre-registration: `scripts/rounds/round15-gold-daily.json`, `scripts/rounds/round15-gold-daily.preregistration.json`
- Script: `scripts/round15-gold-daily.js`
- Results: `research/round15-gold-daily-results.json`
- This report: `docs/round15-gold-daily.md`
- No live rule, demo rule, API route, setting, journal, or sealed hold-out was changed. Nothing was deployed.
