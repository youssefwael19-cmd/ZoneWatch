# Round 14 — Gold daily stress test and untested families

**Research only. No live rule changed, no demo rule changed, no API or setting changed, no deploy. The sealed hold-out was not read or touched.**

## Pre-registration

- Definition: `scripts/rounds/round14-gold-daily.json`; record: `scripts/rounds/round14-gold-daily.preregistration.json`.
- Registered before any test ran: **2027-01-02T04:32:32.028Z**, hash **f56919ea37fc30a9cd1cd56282b43c66a87d3d93f553fdae31c79b00a48de074**.
- New trials in this grid: **13** (1 walk-forward filter + 3 tail cuts + 6 mean-reversion rows + 2 weekly rows + 1 intraday dip row). Every new row is counted as a trial.
- Prior trial count: 1062 (993 Round 11 + 69 Round 13). Total N for DSR: **1075**.
- DSR: Bailey & Lopez de Prado DSR. Per-trade Sharpe = mean(R)/sd(R), annualised by sqrt(trades per year) with a fixed 16-year span. Trial variance V is measured across all 82 counted trial rows at each cost (69 Round 13 new trials + 13 Round 14 new trials; failures included). N = 993 prior Round 11 trials + 69 Round 13 trials + 13 Round 14 trials = 1075. Blocks are three equal chronological calendar thirds of 2010-2025. Subperiod and rolling-year rows are diagnostics of the existing roll40 filter, not new trials.

## Data and fixed method

- Data: `research/gold-long/xauusd-15m.json`, HistData XAUUSD 15m, **376837 bars**, 2010-01-03T23:00:00.000Z to 2025-12-31T22:00:00.000Z, strictly before the sealed hold-out cut 2026-12-10T00:00:00Z.
- Trading day: starts 22:00 UTC (00:00 Cairo), ends 21:45 UTC. Daily bars: 4164.
- Entry/exit fills use 15m bars. A stop is checked before a target when both are inside the same bar. Time exits use the close of the last bar before the exit time.
- Costs: USD/oz round trip at **0.20, 0.24, 0.30 and 0.45** (Exness Standard is 0.45). For stop rules, cost in R is cost / stop distance. For drift, tail-cut, weekly and dip rows, 1R is defined as 1 USD/oz at 0.01 lot (1 oz), so net R equals net USD/oz.
- Drift sessions kept: 3790 of 4134 weekday sessions (full 16-bar winter or 19/20-bar summer session ending at 02:45 UTC).
- Gate at 0.45 cost: 100+ trades, net >= +0.08R, t >= 2.0, at least 2/3 blocks positive, DSR >= 0.95.

### Trial variance and DSR count

| Cost | Round 13 prior Sharpes | Round 14 new Sharpes | Trial Sharpe SD | Trial variance V | N |
|---|---:|---:|---:|---:|---:|
| 0.20 | 69 | 13 | 0.3312 | 0.10968 | 1075 |
| 0.24 | 69 | 13 | 0.3075 | 0.09454 | 1075 |
| 0.30 | 69 | 13 | 0.2769 | 0.07665 | 1075 |
| 0.45 | 69 | 13 | 0.2391 | 0.05719 | 1075 |

Every pre-registered new row is counted in N. The intraday dip row had 0 trades, so it has no Sharpe; it is counted as a trial with Sharpe 0 in V and still counts in N. All 13 new rows are in V and N.

## 1. Stability of the existing roll40 drift filter

All numbers below are net after 0.45 USD/oz cost, on the existing roll40 filter rule (not a new trial).

### Four-year subperiods

| Period | Trades | Trades/yr | Win % | Net expectancy | t | Total R |
|---|---:|---:|---:|---:|---:|---:|
| 2010-2013 | 507 | 126.8 | 52.9 | -0.0167 | -0.06 | -8.45 |
| 2014-2017 | 696 | 174 | 48.9 | 0.0408 | 0.29 | 28.39 |
| 2018-2021 | 791 | 197.8 | 51.6 | 0.2892 | 1.61 | 228.78 |
| 2022-2025 | 788 | 197 | 55.8 | 1.4439 | 3.74 | 1137.79 |

### Year by year

| Year | Trades | Net expectancy | t | Positive? |
|---|---:|---:|---:|---|
| 2010 | 111 | -0.1914 | -0.67 | No |
| 2011 | 161 | 0.3845 | 0.63 | Yes |
| 2012 | 121 | -0.1516 | -0.41 | No |
| 2013 | 114 | -0.2699 | -0.40 | No |
| 2014 | 133 | -0.2417 | -0.86 | No |
| 2015 | 195 | 0.0686 | 0.35 | Yes |
| 2016 | 182 | 0.2743 | 0.67 | Yes |
| 2017 | 186 | -0.0148 | -0.07 | No |
| 2018 | 151 | -0.0494 | -0.23 | No |
| 2019 | 183 | 0.1984 | 0.71 | Yes |
| 2020 | 212 | 0.5693 | 1.16 | Yes |
| 2021 | 245 | 0.3234 | 1.05 | Yes |
| 2022 | 145 | -0.3986 | -1.04 | No |
| 2023 | 218 | 0.8918 | 2.80 | Yes |
| 2024 | 218 | 0.6732 | 1.27 | Yes |
| 2025 | 207 | 4.1276 | 3.24 | Yes |

Positive years: **9 of 16 (56.3%)**.

### Rolling 3-year expectancy curve (trailing 3 calendar years)

| Window | Trades | Net expectancy | t | Positive? |
|---|---:|---:|---:|---|
| 2010-2012 | 393 | 0.0568 | 0.20 | Yes |
| 2011-2013 | 396 | 0.0323 | 0.10 | Yes |
| 2012-2014 | 368 | -0.2208 | -0.85 | No |
| 2013-2015 | 442 | -0.1121 | -0.53 | No |
| 2014-2016 | 510 | 0.0611 | 0.34 | Yes |
| 2015-2017 | 563 | 0.1075 | 0.66 | Yes |
| 2016-2018 | 519 | 0.0765 | 0.45 | Yes |
| 2017-2019 | 520 | 0.0502 | 0.37 | Yes |
| 2018-2020 | 546 | 0.2739 | 1.25 | Yes |
| 2019-2021 | 640 | 0.3691 | 1.71 | Yes |
| 2020-2022 | 602 | 0.2361 | 1.02 | Yes |
| 2021-2023 | 608 | 0.3550 | 1.84 | Yes |
| 2022-2024 | 581 | 0.4877 | 1.94 | Yes |
| 2023-2025 | 643 | 1.8594 | 4.01 | Yes |

**Stability answer:** the roll40 edge is not stable across the full 16 years. 2010-2013 is -0.0167R (t -0.06) and 2014-2017 is 0.0408R (t 0.29). 2018-2021 is 0.2892R (t 1.61), and 2022-2025 is 1.4439R (t 3.74). The 2022-2025 period holds **82.1%** of the total R (1137.79 of 1386.51R). Only **9/16 years (56.3%)** are positive. The rolling 3-year curve is near zero or negative before 2018 and positive in every window from 2018 onward, with 2023-2025 the strongest at 1.8594R (t 4.01).

### Walk-forward version vs in-sample roll40

The walk-forward filter uses only trading days strictly before the current trade day. It computes the rolling-40-day average 22:00-03:00 move from past days, takes the 50-day moving average of that rolling quantity, and trades only when this average is >= 0. The existing roll40 filter already uses only prior 40 days; this version adds a 50-day smoother.

| Test | Trades | /yr | Win % | Net 0.20 | t 0.20 | DSR 0.20 | Net 0.24 | t 0.24 | DSR 0.24 | Net 0.30 | t 0.30 | DSR 0.30 | Net 0.45 | t 0.45 | DSR 0.45 | Blocks @0.45 | Worst-case risk @0.01 lot | Gate @0.45 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---|---|
| Existing everyday drift + roll40 filter | 2782 | 174 | 52.3 | 0.7484 | 5.53 | 1.0000 | 0.7084 | 5.24 | 1.0000 | 0.6484 | 4.79 | 1.0000 | 0.4984 | 3.68 | 1.0000 | -0.015 / 0.141 / 1.132 (2/3) | no stop; worst adverse $119.27 | PASS |
| Walk-forward roll40 filter (50-day MA of rolling-40 quantity) | 2885 | 180.4 | 50.6 | 0.5765 | 4.30 | 0.4023 | 0.5365 | 4.00 | 0.4293 | 0.4765 | 3.55 | 0.2881 | 0.3265 | 2.44 | 0.0000 | -0.169 / -0.067 / 0.964 (1/3) | no stop; worst adverse $119.27 | FAIL |

**Walk-forward answer:** the walk-forward version gives **2885 trades** (180.4/yr), net **0.3265R**, t **2.44**, 1/3 blocks positive and DSR **0.0000** at 0.45 cost. The in-sample roll40 gives 2782 trades (174/yr), net 0.4984R, t 3.68, 2/3 blocks and DSR 1.0000. The walk-forward version **does not keep the full edge** at 0.45 cost: 1/3 blocks positive; DSR 0 (needs >= 0.95).

## 2. Cheap fixed USD/oz tail cuts for the drift rule

Plain drift with an early exit only when the adverse move from entry reaches the fixed USD/oz level. 1R = 1 USD/oz, same scale as the plain drift row. Net at 0.45 and full cost rows:

| Test | Trades | /yr | Win % | Net 0.20 | t 0.20 | DSR 0.20 | Net 0.24 | t 0.24 | DSR 0.24 | Net 0.30 | t 0.30 | DSR 0.30 | Net 0.45 | t 0.45 | DSR 0.45 | Blocks @0.45 | Worst-case risk @0.01 lot | Gate @0.45 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---|---|
| Existing everyday drift, plain | 3790 | 237 | 50.8 | 0.5413 | 5.00 | 1.0000 | 0.5013 | 4.63 | 1.0000 | 0.4413 | 4.07 | 0.9997 | 0.2913 | 2.69 | 0.0000 | -0.088 / -0.025 / 0.909 (1/3) | no stop; worst adverse $119.27 | FAIL |
| Drift fixed cut 40 USD/oz | 3790 | 237 | 50.8 | 0.4967 | 4.48 | 0.8257 | 0.4567 | 4.12 | 0.7411 | 0.3967 | 3.58 | 0.3424 | 0.2467 | 2.22 | 0.0000 | -0.109 / -0.035 / 0.811 (1/3) | $40.00 stop/cut (avg $40.00) | FAIL |
| Drift fixed cut 60 USD/oz | 3790 | 237 | 50.8 | 0.5057 | 4.52 | 0.8590 | 0.4657 | 4.16 | 0.8048 | 0.4057 | 3.63 | 0.5023 | 0.2557 | 2.29 | 0.0000 | -0.088 / -0.025 / 0.809 (1/3) | $60.00 stop/cut (avg $60.00) | FAIL |
| Drift fixed cut 80 USD/oz | 3790 | 237 | 50.8 | 0.5072 | 4.52 | 0.8308 | 0.4672 | 4.16 | 0.7785 | 0.4072 | 3.63 | 0.5022 | 0.2572 | 2.29 | 0.0000 | -0.088 / -0.025 / 0.814 (1/3) | $80.00 stop/cut (avg $80.00) | FAIL |

| Variant | Trades | Trades cut | Net @0.45 | t @0.45 | Blocks @0.45 | DSR @0.45 | Worst exit loss USD | Worst adverse USD before exit | Worst stop USD |
|---|---:|---:|---:|---:|---|---:|---:|---:|---:|
| Existing everyday drift, plain | 3790 | 0 | 0.2913 | 2.69 | -0.088 / -0.025 / 0.909 (1/3) | 0.0000 | 47.49 | 119.27 | n/a |
| Drift fixed cut 40 USD/oz | 3790 | 13 | 0.2467 | 2.22 | -0.109 / -0.035 / 0.811 (1/3) | 0.0000 | 40.00 | 119.27 | 40.00 |
| Drift fixed cut 60 USD/oz | 3790 | 4 | 0.2557 | 2.29 | -0.088 / -0.025 / 0.809 (1/3) | 0.0000 | 60.00 | 119.27 | 60.00 |
| Drift fixed cut 80 USD/oz | 3790 | 2 | 0.2572 | 2.29 | -0.088 / -0.025 / 0.814 (1/3) | 0.0000 | 80.00 | 119.27 | 80.00 |

**Tail-cut answer:** the 40 / 60 / 80 USD/oz cuts hit only **13 / 4 / 2** of 3790 trades. They cap the modelled exit loss at $40 / $60 / $80, but they lower net at 0.45 from 0.2913R (t 2.69) to 0.2467R (t 2.22) / 0.2557R (t 2.29) / 0.2572R (t 2.29). Blocks stay at 1/3 and DSR is 0 at 0.45 for all three; at 0.20 DSR is 0.8257 / 0.8590 / 0.8308 (all below 0.95). The worst intrabar low seen before exit is still $119.27 in one 15m bar where the cut filled; the modelled exit loss is capped at the cut level, but a fast bar can still trade far below it. The cuts fail the gate at every cost and do not improve the rule.

## 3. Families Round 13 did not test

### 3a. Mean reversion (daily close below prior day low / prior 5-day low)

Buy next 22:00 UTC open, stop 1 x ATR14, time exit at the close of holding day 1, 2 or 3; one open trade at a time. All 6 rows are trials.

| Test | Trades | /yr | Win % | Net 0.20 | t 0.20 | DSR 0.20 | Net 0.24 | t 0.24 | DSR 0.24 | Net 0.30 | t 0.30 | DSR 0.30 | Net 0.45 | t 0.45 | DSR 0.45 | Blocks @0.45 | Worst-case risk @0.01 lot | Gate @0.45 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---|---|
| Mean reversion: close below prior day low, hold 1d | 673 | 42.1 | 52.3 | 0.0108 | 0.46 | 0.0000 | 0.0087 | 0.37 | 0.0000 | 0.0057 | 0.24 | 0.0000 | -0.0020 | -0.09 | 0.0000 | -0.053 / 0.016 / 0.024 (2/3) | $127.18 stop/cut (avg $23.95) | FAIL |
| Mean reversion: close below prior day low, hold 2d | 596 | 37.3 | 52.3 | 0.0588 | 1.71 | 0.0000 | 0.0567 | 1.65 | 0.0000 | 0.0537 | 1.56 | 0.0000 | 0.0460 | 1.34 | 0.0000 | -0.037 / 0.055 / 0.108 (2/3) | $127.18 stop/cut (avg $24.00) | FAIL |
| Mean reversion: close below prior day low, hold 3d | 533 | 33.3 | 50.8 | 0.0931 | 2.03 | 0.0000 | 0.0911 | 1.99 | 0.0000 | 0.0880 | 1.92 | 0.0000 | 0.0804 | 1.76 | 0.0000 | 0.027 / 0.024 / 0.182 (3/3) | $127.18 stop/cut (avg $24.24) | FAIL |
| Mean reversion: close below prior 5-day low, hold 1d | 309 | 19.3 | 52.8 | 0.0324 | 0.88 | 0.0000 | 0.0302 | 0.82 | 0.0000 | 0.0270 | 0.74 | 0.0000 | 0.0190 | 0.52 | 0.0000 | 0.068 / 0.006 / -0.019 (2/3) | $127.18 stop/cut (avg $22.65) | FAIL |
| Mean reversion: close below prior 5-day low, hold 2d | 283 | 17.7 | 53.0 | 0.0603 | 1.25 | 0.0000 | 0.0582 | 1.20 | 0.0000 | 0.0550 | 1.14 | 0.0000 | 0.0470 | 0.97 | 0.0000 | 0.034 / 0.029 / 0.080 (3/3) | $127.18 stop/cut (avg $22.51) | FAIL |
| Mean reversion: close below prior 5-day low, hold 3d | 255 | 15.9 | 49.4 | 0.0268 | 0.43 | 0.0000 | 0.0247 | 0.40 | 0.0000 | 0.0215 | 0.35 | 0.0000 | 0.0136 | 0.22 | 0.0000 | 0.078 / -0.080 / 0.048 (2/3) | $127.18 stop/cut (avg $22.85) | FAIL |

**Mean-reversion answer:** none of the 6 rows passes. The best at 0.45 is `mr-prevlow-h3` with 533 trades (33.3/yr), net **0.0804R**, t **1.76**, 3/3 blocks and DSR **0.0000**. At 0.20 it is 0.0931R, t 2.03, DSR 0.0000. All 6 rows have DSR 0 at 0.20 and 0.45. The bounce after a weak close is too small to pay the cost and pass the 1 x ATR stop risk.

### 3b. Weekly rule (Monday 22:00 UTC to Friday 20:00 UTC)

Buy first bar at/after Monday 22:00 UTC, exit last bar before Friday 20:00 UTC; with and without the SMA200 daily trend filter. Both rows are trials.

| Test | Trades | /yr | Win % | Net 0.20 | t 0.20 | DSR 0.20 | Net 0.24 | t 0.24 | DSR 0.24 | Net 0.30 | t 0.30 | DSR 0.30 | Net 0.45 | t 0.45 | DSR 0.45 | Blocks @0.45 | Worst-case risk @0.01 lot | Gate @0.45 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---|---|
| Weekly: Monday 22:00 -> Friday 20:00, no filter | 831 | 52 | 54.6 | 2.9738 | 2.46 | 0.0000 | 2.9338 | 2.42 | 0.0000 | 2.8738 | 2.37 | 0.0000 | 2.7238 | 2.25 | 0.0000 | -0.894 / 2.098 / 6.950 (2/3) | no stop; worst adverse $351.40 | FAIL |
| Weekly: Monday 22:00 -> Friday 20:00, SMA200 filter | 496 | 31 | 54.8 | 4.2159 | 2.36 | 0.0000 | 4.1759 | 2.34 | 0.0000 | 4.1159 | 2.31 | 0.0000 | 3.9659 | 2.22 | 0.0001 | -0.925 / 2.699 / 7.713 (2/3) | no stop; worst adverse $351.40 | FAIL |

**Weekly answer:** both weekly rows fail DSR. No filter: 831 trades (52/yr), net **2.7238R** (USD/oz), t 2.25, 2/3 blocks, DSR **0.0000**. With SMA200: 496 trades (31/yr), net **3.9659R**, t 2.22, 2/3 blocks, DSR **0.0001**. The mean looks large in USD/oz, but the weekly return is very volatile: the annualised Sharpe is only about 0.56 / 0.56 against a deflation bar near 0.8, and the worst adverse move is $351.40 with no stop. DSR is 0 at 0.20, 0.24 and 0.30 for both.

### 3c. Intraday dip inside the drift window

If the 22:00 UTC 15m bar closes more than 0.5 x prior-day ATR14 below its open, buy at that close; exit 03:00 UTC; no stop. Only days with an exact 22:00 UTC bar are eligible (winter days starting at 23:00 UTC do not have that bar). This is one trial.

| Test | Trades | /yr | Win % | Net 0.20 | t 0.20 | DSR 0.20 | Net 0.24 | t 0.24 | DSR 0.24 | Net 0.30 | t 0.30 | DSR 0.30 | Net 0.45 | t 0.45 | DSR 0.45 | Blocks @0.45 | Worst-case risk @0.01 lot | Gate @0.45 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---|---|
| Intraday dip: 22:00 bar closes >0.5 ATR below open | 0 | 0 | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a / n/a / n/a (0/3) | no stop; worst adverse $n/a | FAIL |

**Intraday dip answer:** this trial produced **0 trades** and fails the 100-trade gate. Of 2700 full drift days with an exact 22:00 UTC bar, the largest 22:00 bar drop from open to close was **$25.60/oz**, below the 0.5 x prior-day daily ATR14 threshold on every day. The condition never triggers with daily ATR14. A 15m ATR14 version would trigger, but that is a different rule and is not tested this round.

## 4. Portfolio view: strong-day + drift with roll40 on

Both rules trade 0.01 lot (1 oz). P&L is in USD per closed trade at each cost. Daily P&L is grouped by trading day (22:00 UTC start), with missing days set to 0 for the correlation. Max drawdown is shown on daily equity and on trade-by-trade closed equity. 'Both open' counts days when both rules have a trade in the same session; both are long at the same time from 22:00 to 03:00 UTC.

| Portfolio | Cost | Trades | Trades/yr | Expectancy USD/trade | t | Total USD | USD/yr | Max DD daily USD | Max DD trade USD | Correlation daily P&L | Days both open/yr | Worst single day USD |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Strong-day + drift roll40 | 0.20 | 2930 | 183.2 | 0.874 | 6.59 | 2559.36 | 160.04 | -183.23 | -183.23 | 0.249 | 7.8 | -58.41 |
| Strong-day + drift roll40 | 0.24 | 2930 | 183.2 | 0.834 | 6.29 | 2442.16 | 152.71 | -184.55 | -184.55 | 0.249 | 7.8 | -58.49 |
| Strong-day + drift roll40 | 0.30 | 2930 | 183.2 | 0.774 | 5.84 | 2266.36 | 141.72 | -186.53 | -186.53 | 0.249 | 7.8 | -58.61 |
| Strong-day + drift roll40 | 0.45 | 2930 | 183.2 | 0.624 | 4.71 | 1826.86 | 114.24 | -191.48 | -191.48 | 0.249 | 7.8 | -58.91 |
| Strong-day + drift plain | 0.20 | 3938 | 246.3 | 0.642 | 6.00 | 2528.95 | 158.14 | -220.63 | -220.63 | 0.250 | 8.7 | -58.41 |
| Strong-day + drift plain | 0.24 | 3938 | 246.3 | 0.602 | 5.62 | 2371.43 | 148.29 | -223.27 | -223.27 | 0.250 | 8.7 | -58.49 |
| Strong-day + drift plain | 0.30 | 3938 | 246.3 | 0.542 | 5.06 | 2135.15 | 133.52 | -227.23 | -227.23 | 0.250 | 8.7 | -58.61 |
| Strong-day + drift plain | 0.45 | 3938 | 246.3 | 0.392 | 3.66 | 1544.45 | 96.58 | -300.98 | -300.98 | 0.249 | 8.7 | -58.91 |

### Portfolio at 0.45 cost (the base question)

- Strong-day + drift roll40: **183.2 trades/yr**, expectancy **$0.624/trade**, t **4.71**, total **$1826.86**, **$114.24/yr**, daily-equity deepest drawdown **$-191.48**, trade-by-trade max drawdown **$-191.48**.
- Daily P&L correlation: **0.249** across trading days with either rule; correlation on overlap days only is 0.636 (125 overlap days, **7.8 days/yr** when both are open).
- Worst single combined day: **$-58.91** on 2025-12-28T22:00:00.000Z.
- For comparison, strong-day + plain drift at 0.45: 246.3 trades/yr, $0.392/trade, t 3.66, $96.58/yr, daily-equity max drawdown $-300.98.

## Gate passes and cost cliffs

### New trials passing all gates at 0.45 cost
No new Round 14 trial passed every gate at 0.45 cost.

### New trials passing all gates at 0.20 cost (cost-sensitivity check)
No new Round 14 trial passed every gate at 0.20 cost.

### Cost cliff for the new trials and key reference rows

| Test | Cost | Trades | Net R | t | Blocks positive | DSR | Sharpe (ann.) | Max DD R | Gate |
|---|---:|---:|---:|---:|---|---:|---:|---:|---|
| Existing strong-day break same-day | 0.20 | 148 | 0.2606 | 6.84 | 3/3 | 0.9997 | 1.711 | -2.65 | PASS |
| Existing strong-day break same-day | 0.24 | 148 | 0.2565 | 6.73 | 3/3 | 0.9999 | 1.683 | -2.68 | PASS |
| Existing strong-day break same-day | 0.30 | 148 | 0.2503 | 6.57 | 3/3 | 1.0000 | 1.643 | -2.71 | PASS |
| Existing strong-day break same-day | 0.45 | 148 | 0.2347 | 6.16 | 3/3 | 1.0000 | 1.540 | -2.81 | PASS |
| Existing everyday drift, plain | 0.20 | 3790 | 0.5413 | 5.00 | 3/3 | 1.0000 | 1.249 | -220.64 | PASS |
| Existing everyday drift, plain | 0.24 | 3790 | 0.5013 | 4.63 | 3/3 | 1.0000 | 1.157 | -223.27 | PASS |
| Existing everyday drift, plain | 0.30 | 3790 | 0.4413 | 4.07 | 3/3 | 0.9997 | 1.019 | -227.23 | PASS |
| Existing everyday drift, plain | 0.45 | 3790 | 0.2913 | 2.69 | 1/3 | 0.0000 | 0.672 | -346.33 | FAIL |
| Existing everyday drift + roll40 filter | 0.20 | 2782 | 0.7484 | 5.53 | 3/3 | 1.0000 | 1.384 | -183.23 | PASS |
| Existing everyday drift + roll40 filter | 0.24 | 2782 | 0.7084 | 5.24 | 3/3 | 1.0000 | 1.310 | -184.55 | PASS |
| Existing everyday drift + roll40 filter | 0.30 | 2782 | 0.6484 | 4.79 | 3/3 | 1.0000 | 1.199 | -186.53 | PASS |
| Existing everyday drift + roll40 filter | 0.45 | 2782 | 0.4984 | 3.68 | 2/3 | 1.0000 | 0.921 | -191.48 | PASS |
| Walk-forward roll40 filter (50-day MA of rolling-40 quantity) | 0.20 | 2885 | 0.5765 | 4.30 | 3/3 | 0.4023 | 1.075 | -220.64 | FAIL |
| Walk-forward roll40 filter (50-day MA of rolling-40 quantity) | 0.24 | 2885 | 0.5365 | 4.00 | 3/3 | 0.4293 | 1.001 | -223.27 | FAIL |
| Walk-forward roll40 filter (50-day MA of rolling-40 quantity) | 0.30 | 2885 | 0.4765 | 3.55 | 2/3 | 0.2881 | 0.889 | -255.95 | FAIL |
| Walk-forward roll40 filter (50-day MA of rolling-40 quantity) | 0.45 | 2885 | 0.3265 | 2.44 | 1/3 | 0.0000 | 0.609 | -354.95 | FAIL |
| Drift fixed cut 40 USD/oz | 0.20 | 3790 | 0.4967 | 4.48 | 3/3 | 0.8257 | 1.120 | -224.55 | FAIL |
| Drift fixed cut 40 USD/oz | 0.24 | 3790 | 0.4567 | 4.12 | 3/3 | 0.7411 | 1.030 | -227.19 | FAIL |
| Drift fixed cut 40 USD/oz | 0.30 | 3790 | 0.3967 | 3.58 | 3/3 | 0.3424 | 0.894 | -231.15 | FAIL |
| Drift fixed cut 40 USD/oz | 0.45 | 3790 | 0.2467 | 2.22 | 1/3 | 0.0000 | 0.556 | -383.31 | FAIL |
| Drift fixed cut 60 USD/oz | 0.20 | 3790 | 0.5057 | 4.52 | 3/3 | 0.8590 | 1.131 | -233.14 | FAIL |
| Drift fixed cut 60 USD/oz | 0.24 | 3790 | 0.4657 | 4.16 | 3/3 | 0.8048 | 1.041 | -235.78 | FAIL |
| Drift fixed cut 60 USD/oz | 0.30 | 3790 | 0.4057 | 3.63 | 3/3 | 0.5023 | 0.907 | -239.74 | FAIL |
| Drift fixed cut 60 USD/oz | 0.45 | 3790 | 0.2557 | 2.29 | 1/3 | 0.0000 | 0.572 | -346.33 | FAIL |
| Drift fixed cut 80 USD/oz | 0.20 | 3790 | 0.5072 | 4.52 | 3/3 | 0.8308 | 1.130 | -220.64 | FAIL |
| Drift fixed cut 80 USD/oz | 0.24 | 3790 | 0.4672 | 4.16 | 3/3 | 0.7785 | 1.041 | -223.27 | FAIL |
| Drift fixed cut 80 USD/oz | 0.30 | 3790 | 0.4072 | 3.63 | 3/3 | 0.5022 | 0.907 | -227.23 | FAIL |
| Drift fixed cut 80 USD/oz | 0.45 | 3790 | 0.2572 | 2.29 | 1/3 | 0.0000 | 0.573 | -346.33 | FAIL |
| Mean reversion: close below prior day low, hold 1d | 0.20 | 673 | 0.0108 | 0.46 | 2/3 | 0.0000 | 0.115 | -18.66 | FAIL |
| Mean reversion: close below prior day low, hold 1d | 0.24 | 673 | 0.0087 | 0.37 | 2/3 | 0.0000 | 0.093 | -19.05 | FAIL |
| Mean reversion: close below prior day low, hold 1d | 0.30 | 673 | 0.0057 | 0.24 | 2/3 | 0.0000 | 0.061 | -19.63 | FAIL |
| Mean reversion: close below prior day low, hold 1d | 0.45 | 673 | -0.0020 | -0.09 | 2/3 | 0.0000 | -0.021 | -21.08 | FAIL |
| Mean reversion: close below prior day low, hold 2d | 0.20 | 596 | 0.0588 | 1.71 | 2/3 | 0.0000 | 0.428 | -21.79 | FAIL |
| Mean reversion: close below prior day low, hold 2d | 0.24 | 596 | 0.0567 | 1.65 | 2/3 | 0.0000 | 0.413 | -22.02 | FAIL |
| Mean reversion: close below prior day low, hold 2d | 0.30 | 596 | 0.0537 | 1.56 | 2/3 | 0.0000 | 0.391 | -22.36 | FAIL |
| Mean reversion: close below prior day low, hold 2d | 0.45 | 596 | 0.0460 | 1.34 | 2/3 | 0.0000 | 0.335 | -23.22 | FAIL |
| Mean reversion: close below prior day low, hold 3d | 0.20 | 533 | 0.0931 | 2.03 | 3/3 | 0.0000 | 0.509 | -24.28 | FAIL |
| Mean reversion: close below prior day low, hold 3d | 0.24 | 533 | 0.0911 | 1.99 | 3/3 | 0.0000 | 0.498 | -24.82 | FAIL |
| Mean reversion: close below prior day low, hold 3d | 0.30 | 533 | 0.0880 | 1.92 | 3/3 | 0.0000 | 0.481 | -25.62 | FAIL |
| Mean reversion: close below prior day low, hold 3d | 0.45 | 533 | 0.0804 | 1.76 | 3/3 | 0.0000 | 0.439 | -27.63 | FAIL |
| Mean reversion: close below prior 5-day low, hold 1d | 0.20 | 309 | 0.0324 | 0.88 | 2/3 | 0.0000 | 0.221 | -7.42 | FAIL |
| Mean reversion: close below prior 5-day low, hold 1d | 0.24 | 309 | 0.0302 | 0.82 | 2/3 | 0.0000 | 0.206 | -7.52 | FAIL |
| Mean reversion: close below prior 5-day low, hold 1d | 0.30 | 309 | 0.0270 | 0.74 | 2/3 | 0.0000 | 0.184 | -7.67 | FAIL |
| Mean reversion: close below prior 5-day low, hold 1d | 0.45 | 309 | 0.0190 | 0.52 | 2/3 | 0.0000 | 0.130 | -8.05 | FAIL |
| Mean reversion: close below prior 5-day low, hold 2d | 0.20 | 283 | 0.0603 | 1.25 | 3/3 | 0.0000 | 0.312 | -10.30 | FAIL |
| Mean reversion: close below prior 5-day low, hold 2d | 0.24 | 283 | 0.0582 | 1.20 | 3/3 | 0.0000 | 0.301 | -10.39 | FAIL |
| Mean reversion: close below prior 5-day low, hold 2d | 0.30 | 283 | 0.0550 | 1.14 | 3/3 | 0.0000 | 0.284 | -10.53 | FAIL |
| Mean reversion: close below prior 5-day low, hold 2d | 0.45 | 283 | 0.0470 | 0.97 | 3/3 | 0.0000 | 0.243 | -11.24 | FAIL |
| Mean reversion: close below prior 5-day low, hold 3d | 0.20 | 255 | 0.0268 | 0.43 | 2/3 | 0.0000 | 0.108 | -25.43 | FAIL |
| Mean reversion: close below prior 5-day low, hold 3d | 0.24 | 255 | 0.0247 | 0.40 | 2/3 | 0.0000 | 0.100 | -25.70 | FAIL |
| Mean reversion: close below prior 5-day low, hold 3d | 0.30 | 255 | 0.0215 | 0.35 | 2/3 | 0.0000 | 0.087 | -26.09 | FAIL |
| Mean reversion: close below prior 5-day low, hold 3d | 0.45 | 255 | 0.0136 | 0.22 | 2/3 | 0.0000 | 0.055 | -27.08 | FAIL |
| Weekly: Monday 22:00 -> Friday 20:00, no filter | 0.20 | 831 | 2.9738 | 2.46 | 2/3 | 0.0000 | 0.614 | -744.14 | FAIL |
| Weekly: Monday 22:00 -> Friday 20:00, no filter | 0.24 | 831 | 2.9338 | 2.42 | 2/3 | 0.0000 | 0.606 | -752.90 | FAIL |
| Weekly: Monday 22:00 -> Friday 20:00, no filter | 0.30 | 831 | 2.8738 | 2.37 | 2/3 | 0.0000 | 0.594 | -766.04 | FAIL |
| Weekly: Monday 22:00 -> Friday 20:00, no filter | 0.45 | 831 | 2.7238 | 2.25 | 2/3 | 0.0000 | 0.563 | -798.89 | FAIL |
| Weekly: Monday 22:00 -> Friday 20:00, SMA200 filter | 0.20 | 496 | 4.2159 | 2.36 | 2/3 | 0.0000 | 0.591 | -429.20 | FAIL |
| Weekly: Monday 22:00 -> Friday 20:00, SMA200 filter | 0.24 | 496 | 4.1759 | 2.34 | 2/3 | 0.0000 | 0.585 | -430.48 | FAIL |
| Weekly: Monday 22:00 -> Friday 20:00, SMA200 filter | 0.30 | 496 | 4.1159 | 2.31 | 2/3 | 0.0000 | 0.577 | -432.40 | FAIL |
| Weekly: Monday 22:00 -> Friday 20:00, SMA200 filter | 0.45 | 496 | 3.9659 | 2.22 | 2/3 | 0.0001 | 0.556 | -437.20 | FAIL |
| Intraday dip: 22:00 bar closes >0.5 ATR below open | 0.20 | 0 | n/a | n/a | 0/3 | n/a | n/a | 0.00 | FAIL |
| Intraday dip: 22:00 bar closes >0.5 ATR below open | 0.24 | 0 | n/a | n/a | 0/3 | n/a | n/a | 0.00 | FAIL |
| Intraday dip: 22:00 bar closes >0.5 ATR below open | 0.30 | 0 | n/a | n/a | 0/3 | n/a | n/a | 0.00 | FAIL |
| Intraday dip: 22:00 bar closes >0.5 ATR below open | 0.45 | 0 | n/a | n/a | 0/3 | n/a | n/a | 0.00 | FAIL |

## What failed and why

- **Roll40 stability failed the broad-sample test.** 2010-2013 is -0.0167R (t -0.06) and 2014-2017 is 0.0408R (t 0.29). 2018-2021 is 0.2892R (t 1.61) and 2022-2025 is 1.4439R (t 3.74). The last four years hold 82.1% of all R, and only 9/16 years are positive. The edge lives mostly in recent years.
- **Walk-forward roll40 failed.** It gives 2885 trades (180.4/yr), net 0.3265R, t 2.44, 1/3 blocks and DSR 0.0000 at 0.45. It lowers net from 0.4984R and loses 2/3 blocks and DSR. The extra 50-day smoothing and 90-day warmup add weaker trades; the walk-forward version does not keep the full edge.
- **Fixed tail cuts failed.** The 40 / 60 / 80 cuts hit only 13 / 4 / 2 trades. Net at 0.45 falls from the plain drift's 0.2913R to 0.2467 / 0.2557 / 0.2572R, t falls to 2.22 / 2.29 / 2.29, blocks stay 1/3 and DSR is 0 at 0.45 (0.8257 / 0.8590 / 0.8308 at 0.20, still below 0.95). They cap the modelled exit loss at $40 / $60 / $80, but one 15m bar still shows a $119.27 intrabar low, and the cuts remove bounce-back days that carry the mean.
- **Mean reversion failed.** All 6 rows have DSR 0 at every cost. Best at 0.45 is `mr-prevlow-h3`: 0.0804R, t 1.76, 3/3 blocks. It just clears +0.08R but misses t 2.0 and DSR 0.95. The 5-day-low rows are weaker. The bounce after a weak close is too small to pay 0.45 cost and the 1 x ATR stop risk.
- **Weekly rule failed DSR.** No filter: 2.7238R (USD/oz), t 2.25, 2/3 blocks, DSR 0.0000. SMA200 filter: 3.9659R, t 2.22, 2/3 blocks, DSR 0.0001. The mean looks high, but the annualised Sharpe is only about 0.56 / 0.56 against a deflation bar near 0.8, and the worst adverse move is $351.40 with no stop. Both fail at 0.20, 0.24 and 0.30 too.
- **Intraday dip failed by sample size.** With daily ATR14 the condition never triggers: 0 trades out of 2,700 eligible days with a 22:00 UTC bar; the largest 22:00 bar drop from open to close was $25.60/oz. It fails the 100-trade gate. A 15m ATR14 threshold is a different rule and was not tested.
- **DSR with every row counted:** V and N include all 13 new rows and the 69 Round 13 rows. N = 1,075. One zero-trade row is counted with Sharpe 0. Attractive means with low DSR are not survivors.

## Plain-language answer: is anything here better than the two demo rules?

**No.** No new Round 14 row passes every gate at 0.45 cost; none passes at 0.20 either. The strong-day rule is still the only high-reliability daily rule, at 148 trades (9.3/yr), +0.2347R, t 6.16 and DSR 1.0000 at 0.45. The roll40 drift filter is the strongest variant, but its edge is concentrated in 2022-2025 (1.4439R there vs -0.0167R in 2010-2013), it has no stop, and the walk-forward version fails the gate. The combined strong-day + roll40 setup makes $114.24/yr at 0.45 cost, has a deepest drawdown of $-191.48, a worst single day of $-58.91, daily P&L correlation 0.249, and both rules are open together 7.8 days a year. Nothing from this round should replace or be added to the two demo rules.

## Files and checks

- Pre-registration: `scripts/rounds/round14-gold-daily.json`, `scripts/rounds/round14-gold-daily.preregistration.json`
- Script: `scripts/round14-gold-daily.js`
- Results: `research/round14-gold-daily-results.json`
- This report: `docs/round14-gold-daily.md`
- No live rule, demo rule, API route, setting, journal, or sealed hold-out was changed. Nothing was deployed.
