# Round 13 — Gold daily rule research

**Research only. No live rule changed, no demo rule changed, no deploy. The sealed hold-out was not read or touched.**

## Question

Youssef asked to keep researching the gold daily rules and make them better. Better means more trades per year at the same reliability, or the same trades with lower cost sensitivity, or a daily rule with a real stop that passes all gates.

## Data and fixed method

- Data: `research/gold-long/xauusd-15m.json`, HistData XAUUSD 15m, **376837 bars**, 2010-01-03T23:00:00.000Z to 2025-12-31T22:00:00.000Z, strictly before the sealed hold-out cut 2026-12-10T00:00:00Z.
- Trading day: starts 22:00 UTC (00:00 Cairo), ends 21:45 UTC. Daily bars: 4164.
- Entry/exit fills use 15m bars. A stop is checked before a target when both are inside the same bar (conservative). Time exits use the close of the last bar before the exit time. No slippage beyond the cost row, no commission.
- Costs: USD/oz round trip at **0.20, 0.24, 0.30 and 0.45** (Exness Standard is 0.45). For stop rules, cost in R is cost / stop distance. For no-stop drift rules, 1R is defined as 1 USD/oz at 0.01 lot (1 oz), so net R equals net USD/oz.
- Blocks: three equal chronological calendar thirds of 2010-2025. Gate: 100+ trades, net >= +0.08R, t >= 2.0, at least 2/3 blocks positive, DSR >= 0.95, measured at 0.45 cost.
- DSR: Bailey & Lopez de Prado DSR. Per-trade Sharpe = mean(R)/sd(R), annualised by sqrt(trades per year) with a fixed 16-year span. Trial variance V is measured across all 69 Round 13 new trials at each cost (failures included). N = 993 prior trials recorded for the Round 11 strong-day stream + 69 Round 13 new trials = 1062. Block split is three equal chronological calendar thirds of the 2010-2025 sample.
- Every new variant is a trial. **Round 13 new trials: 69** (3 stop + 26 filter + 4 exit + 36 breakout). Failures are included in N and in trial variance V. N = 993 prior + 69 = **1062**.

### Drift session data quality

Drift sessions are kept only when the 22:00-03:00 session is a full session (16 bars in winter or 19/20 bars in summer) and ends at the 02:45 UTC bar. Weekday sessions seen: 4134; kept: 3790; dropped as partial/short: 344. This reproduces the Round 12 sample closely (3790 trades vs 3814 recorded; net at 0.20 cost 0.541 USD/oz vs +0.542 recorded).

## Existing rules reproduced

| Test | Trades | /yr | Win % | Net 0.20 | t 0.20 | DSR 0.20 | Net 0.24 | t 0.24 | DSR 0.24 | Net 0.30 | t 0.30 | DSR 0.30 | Net 0.45 | t 0.45 | DSR 0.45 | Blocks @0.45 | Worst-case risk @0.01 lot | Gate @0.45 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---|---|
| Existing strong-day break same-day | 148 | 9.3 | 71.6 | 0.2606 | 6.84 | 0.9999 | 0.2565 | 6.73 | 1.0000 | 0.2503 | 6.57 | 1.0000 | 0.2347 | 6.16 | 1.0000 | 0.193 / 0.255 / 0.244 (3/3) | $56.83 stop (avg $12.34) | PASS |
| Existing everyday drift, plain | 3790 | 237 | 50.8 | 0.5413 | 5.00 | 1.0000 | 0.5013 | 4.63 | 1.0000 | 0.4413 | 4.07 | 1.0000 | 0.2913 | 2.69 | 0.0000 | -0.088 / -0.025 / 0.909 (1/3) | no stop; worst adverse $119.27 | FAIL |
| Existing everyday drift + roll40 filter | 2782 | 174 | 52.3 | 0.7484 | 5.53 | 1.0000 | 0.7084 | 5.24 | 1.0000 | 0.6484 | 4.79 | 1.0000 | 0.4984 | 3.68 | 1.0000 | -0.015 / 0.141 / 1.132 (2/3) | no stop; worst adverse $119.27 | PASS |

Notes: strong-day sample differs slightly from the fixed Round 11 record (142 trades, +0.2595R, t 6.96). On this data the same rule gives 148 trades and 0.2347R at 0.45 cost. The drift plain row matches the Round 12 record at 0.20 cost; at 0.45 cost it is positive but the t-stat is weaker.

## A. A stop for the drift rule

| Test | Trades | /yr | Win % | Net 0.20 | t 0.20 | DSR 0.20 | Net 0.24 | t 0.24 | DSR 0.24 | Net 0.30 | t 0.30 | DSR 0.30 | Net 0.45 | t 0.45 | DSR 0.45 | Blocks @0.45 | Worst-case risk @0.01 lot | Gate @0.45 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---|---|
| Drift + stop 1.0 x ATR14 (prior day) | 3783 | 236.6 | 50.8 | 0.0188 | 5.08 | 1.0000 | 0.0168 | 4.52 | 1.0000 | 0.0137 | 3.69 | 0.9916 | 0.0060 | 1.61 | 0.0000 | -0.009 / 0.000 / 0.024 (2/3) | $119.27 stop (avg $24.18) | FAIL |
| Drift + stop 2.0 x ATR14 (prior day) | 3783 | 236.6 | 50.8 | 0.0095 | 5.05 | 1.0000 | 0.0085 | 4.51 | 1.0000 | 0.0069 | 3.68 | 0.9726 | 0.0031 | 1.63 | 0.0000 | -0.005 / 0.000 / 0.012 (2/3) | $119.27 stop (avg $48.36) | FAIL |
| Drift + stop 3.0 x ATR14 (prior day) | 3783 | 236.6 | 50.8 | 0.0062 | 4.82 | 0.9998 | 0.0055 | 4.29 | 0.9952 | 0.0045 | 3.49 | 0.6016 | 0.0019 | 1.48 | 0.0000 | -0.003 / 0.000 / 0.008 (1/3) | $119.27 stop (avg $72.54) | FAIL |

Question: does an ATR-scaled stop only cut the fat tail, or does it kill the edge?

| Variant | Trades | Stopped | Avg stop USD | Worst stop USD | Max single loss USD (no stop = time exit) | Net @0.45 | t @0.45 | Worst adverse USD |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Existing everyday drift, plain | 3790 | 0 | n/a | n/a | 47.49 | 0.2913 | 2.69 | 119.27 |
| Drift + stop 1.0 x ATR14 (prior day) | 3783 | 14 | 24.18 | 132.26 | 114.53 | 0.0060 | 1.61 | 119.27 |
| Drift + stop 2.0 x ATR14 (prior day) | 3783 | 3 | 48.36 | 264.53 | 47.49 | 0.0031 | 1.63 | 119.27 |
| Drift + stop 3.0 x ATR14 (prior day) | 3783 | 2 | 72.54 | 396.79 | 59.30 | 0.0019 | 1.48 | 119.27 |

**Answer: the ATR stop kills most of the edge; it does not cleanly cut the fat tail.** Only 14 of 3,783 trades hit the 1.0 x ATR stop, 3 hit the 2.0 x ATR stop and 2 hit the 3.0 x ATR stop. The avg stop is $24.18 / $48.36 / $72.54, but the widest stops are $132.26 / $264.53 / $396.79, which is wider than the plain drift worst exit loss ($47.49) and worst adverse move ($119.27). In USD/oz at 0.45 cost, net per trade falls from about +$0.291 (plain) to +$0.145 / +$0.150 / +$0.138 with the stop. Net R at 0.45 is near zero, t is only 1.5-1.6 and DSR is 0. At 0.20 cost the stop rows are positive on net, but they still fail the +0.08R gate and the 0.45 gate. Do not add a stop to the drift rule on this evidence.

## B. Drift filters

Each row is one trial. Day-of-week names use the Cairo trading day (22:00 UTC start is 00:00 Cairo). Month is the UTC month of the 22:00 UTC start. **The `filter-roll40` row is the existing optional roll40 filter reproduced; it is already part of the demo rule, not a new rule.**

| Test | Trades | /yr | Win % | Net 0.20 | t 0.20 | DSR 0.20 | Net 0.24 | t 0.24 | DSR 0.24 | Net 0.30 | t 0.30 | DSR 0.30 | Net 0.45 | t 0.45 | DSR 0.45 | Blocks @0.45 | Worst-case risk @0.01 lot | Gate @0.45 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---|---|
| Drift filter: only Mon (UTC day-start Sun) | 816 | 51 | 49.1 | 0.3761 | 1.33 | 0.0000 | 0.3361 | 1.19 | 0.0000 | 0.2761 | 0.98 | 0.0000 | 0.1261 | 0.45 | 0.0000 | -0.256 / -0.193 / 0.840 (1/3) | no stop; worst adverse $92.40 | FAIL |
| Drift filter: only Tue (UTC day-start Mon) | 762 | 47.6 | 50.4 | 0.7088 | 3.16 | 0.0000 | 0.6688 | 2.99 | 0.0000 | 0.6088 | 2.72 | 0.0000 | 0.4588 | 2.05 | 0.0000 | 0.012 / -0.067 / 1.327 (2/3) | no stop; worst adverse $34.79 | FAIL |
| Drift filter: only Wed (UTC day-start Tue) | 745 | 46.6 | 52.9 | 0.6091 | 2.89 | 0.0000 | 0.5691 | 2.70 | 0.0000 | 0.5091 | 2.41 | 0.0000 | 0.3591 | 1.70 | 0.0000 | 0.045 / 0.081 / 0.865 (3/3) | no stop; worst adverse $119.27 | FAIL |
| Drift filter: only Thu (UTC day-start Wed) | 742 | 46.4 | 51.6 | 0.4413 | 1.88 | 0.0000 | 0.4013 | 1.71 | 0.0000 | 0.3413 | 1.46 | 0.0000 | 0.1913 | 0.82 | 0.0000 | -0.026 / 0.050 / 0.490 (2/3) | no stop; worst adverse $53.07 | FAIL |
| Drift filter: only Fri (UTC day-start Thu) | 725 | 45.3 | 50.1 | 0.5839 | 2.37 | 0.0000 | 0.5439 | 2.21 | 0.0000 | 0.4839 | 1.97 | 0.0000 | 0.3339 | 1.36 | 0.0000 | -0.171 / 0.016 / 1.022 (2/3) | no stop; worst adverse $52.67 | FAIL |
| Drift filter: only month 01 | 276 | 17.3 | 56.9 | 1.1262 | 4.16 | 0.5773 | 1.0862 | 4.01 | 0.7474 | 1.0262 | 3.79 | 0.8765 | 0.8762 | 3.24 | 0.6761 | 1.039 / 0.515 / 1.097 (3/3) | no stop; worst adverse $32.28 | FAIL |
| Drift filter: only month 02 | 245 | 15.3 | 54.3 | 0.8565 | 2.82 | 0.0000 | 0.8165 | 2.69 | 0.0001 | 0.7565 | 2.49 | 0.0006 | 0.6065 | 2.00 | 0.0000 | 1.047 / -0.179 / 1.059 (2/3) | no stop; worst adverse $20.64 | FAIL |
| Drift filter: only month 03 | 324 | 20.3 | 49.7 | 0.0688 | 0.23 | 0.0000 | 0.0288 | 0.09 | 0.0000 | -0.0312 | -0.10 | 0.0000 | -0.1812 | -0.60 | 0.0000 | 0.172 / -0.922 / 0.145 (2/3) | no stop; worst adverse $29.36 | FAIL |
| Drift filter: only month 04 | 330 | 20.6 | 46.7 | 0.4997 | 0.96 | 0.0000 | 0.4597 | 0.88 | 0.0000 | 0.3997 | 0.76 | 0.0000 | 0.2497 | 0.48 | 0.0000 | -0.740 / -0.361 / 2.075 (1/3) | no stop; worst adverse $56.50 | FAIL |
| Drift filter: only month 05 | 351 | 21.9 | 50.4 | 0.0293 | 0.08 | 0.0000 | -0.0107 | -0.03 | 0.0000 | -0.0707 | -0.19 | 0.0000 | -0.2207 | -0.61 | 0.0000 | -0.826 / 0.458 / -0.404 (1/3) | no stop; worst adverse $77.92 | FAIL |
| Drift filter: only month 06 | 338 | 21.1 | 45.3 | 0.3063 | 0.81 | 0.0000 | 0.2663 | 0.70 | 0.0000 | 0.2063 | 0.54 | 0.0000 | 0.0563 | 0.15 | 0.0000 | -0.610 / 0.740 / -0.090 (1/3) | no stop; worst adverse $38.93 | FAIL |
| Drift filter: only month 07 | 352 | 22 | 47.4 | 0.3432 | 1.19 | 0.0000 | 0.3032 | 1.05 | 0.0000 | 0.2432 | 0.84 | 0.0000 | 0.0932 | 0.32 | 0.0000 | 0.402 / -0.474 / 0.474 (2/3) | no stop; worst adverse $48.75 | FAIL |
| Drift filter: only month 08 | 352 | 22 | 46.9 | 0.0612 | 0.19 | 0.0000 | 0.0212 | 0.07 | 0.0000 | -0.0388 | -0.12 | 0.0000 | -0.1888 | -0.59 | 0.0000 | 0.391 / -0.375 / -0.530 (1/3) | no stop; worst adverse $92.40 | FAIL |
| Drift filter: only month 09 | 343 | 21.4 | 49.3 | 0.3540 | 1.19 | 0.0000 | 0.3140 | 1.05 | 0.0000 | 0.2540 | 0.85 | 0.0000 | 0.1040 | 0.35 | 0.0000 | -0.354 / -0.561 / 1.047 (1/3) | no stop; worst adverse $34.46 | FAIL |
| Drift filter: only month 10 | 354 | 22.1 | 51.4 | 0.7651 | 1.97 | 0.0000 | 0.7251 | 1.87 | 0.0000 | 0.6651 | 1.71 | 0.0000 | 0.5151 | 1.33 | 0.0000 | 0.086 / -0.121 / 1.423 (2/3) | no stop; worst adverse $119.27 | FAIL |
| Drift filter: only month 11 | 275 | 17.2 | 54.5 | 1.0884 | 2.16 | 0.0000 | 1.0484 | 2.08 | 0.0000 | 0.9884 | 1.96 | 0.0000 | 0.8384 | 1.66 | 0.0000 | -0.744 / 0.399 / 1.891 (2/3) | no stop; worst adverse $37.27 | FAIL |
| Drift filter: only month 12 | 250 | 15.6 | 62.8 | 1.5840 | 3.42 | 0.0346 | 1.5440 | 3.33 | 0.0966 | 1.4840 | 3.20 | 0.2445 | 1.3340 | 2.88 | 0.2354 | -0.387 / 0.695 / 2.310 (2/3) | no stop; worst adverse $67.20 | FAIL |
| Drift filter: high ATR regime | 1834 | 114.7 | 51.1 | 0.7235 | 3.63 | 0.0006 | 0.6835 | 3.42 | 0.0032 | 0.6235 | 3.12 | 0.0074 | 0.4735 | 2.37 | 0.0000 | 0.298 / -0.099 / 1.014 (2/3) | no stop; worst adverse $119.27 | FAIL |
| Drift filter: low ATR regime | 1740 | 108.8 | 50.8 | 0.4160 | 4.02 | 0.3422 | 0.3760 | 3.64 | 0.1611 | 0.3160 | 3.06 | 0.0054 | 0.1660 | 1.61 | 0.0000 | -0.370 / 0.040 / 0.763 (2/3) | no stop; worst adverse $92.40 | FAIL |
| Drift filter: previous-day range above 20-day average | 1566 | 97.9 | 51.1 | 0.6243 | 3.27 | 0.0000 | 0.5843 | 3.06 | 0.0000 | 0.5243 | 2.75 | 0.0000 | 0.3743 | 1.96 | 0.0000 | -0.369 / 0.094 / 1.237 (2/3) | no stop; worst adverse $119.27 | FAIL |
| Drift filter: previous-day range at or below 20-day average | 2212 | 138.3 | 50.6 | 0.4829 | 3.79 | 0.0319 | 0.4429 | 3.48 | 0.0161 | 0.3829 | 3.01 | 0.0007 | 0.2329 | 1.83 | 0.0000 | 0.103 / -0.108 / 0.673 (2/3) | no stop; worst adverse $53.07 | FAIL |
| Drift filter: roll20 average move >= 0 | 2576 | 161.1 | 51.7 | 0.6890 | 4.96 | 1.0000 | 0.6490 | 4.68 | 1.0000 | 0.5890 | 4.24 | 1.0000 | 0.4390 | 3.16 | 0.6612 | 0.132 / 0.064 / 0.963 (3/3) | no stop; worst adverse $119.27 | FAIL |
| Drift filter: roll40 average move >= 0 | 2782 | 174 | 52.3 | 0.7484 | 5.53 | 1.0000 | 0.7084 | 5.24 | 1.0000 | 0.6484 | 4.79 | 1.0000 | 0.4984 | 3.68 | 1.0000 | -0.015 / 0.141 / 1.132 (2/3) | no stop; worst adverse $119.27 | PASS |
| Drift filter: roll60 average move >= 0 | 2882 | 180.2 | 51.3 | 0.6198 | 4.65 | 0.9995 | 0.5798 | 4.35 | 0.9997 | 0.5198 | 3.90 | 0.9993 | 0.3698 | 2.77 | 0.0009 | -0.097 / 0.025 / 0.968 (2/3) | no stop; worst adverse $119.27 | FAIL |
| Drift filter: 22:00 UTC gap up | 1836 | 114.8 | 49.1 | 0.4619 | 2.91 | 0.0000 | 0.4219 | 2.66 | 0.0000 | 0.3619 | 2.28 | 0.0000 | 0.2119 | 1.33 | 0.0000 | 0.014 / -0.203 / 0.930 (2/3) | no stop; worst adverse $92.40 | FAIL |
| Drift filter: 22:00 UTC gap flat or down | 1953 | 122.1 | 52.4 | 0.6166 | 4.16 | 0.6390 | 0.5766 | 3.89 | 0.6926 | 0.5166 | 3.49 | 0.6094 | 0.3666 | 2.48 | 0.0000 | -0.170 / 0.219 / 0.893 (2/3) | no stop; worst adverse $119.27 | FAIL |

**Filter result:** only the existing roll40 filter passes every gate at 0.45 cost (2,782 trades, +0.4984R, t 3.68, 2/3 blocks, DSR 1.0000). The other rolling lookbacks (roll20, roll60) pass at 0.20/0.30 cost but fail DSR at 0.45 (0.6612 and 0.0009). Day-of-week and month filters are in-sample slices: month 12 (+1.334R, t 2.88) and month 01 (+0.876R, t 3.24) look strong but DSR is only 0.2354 and 0.6761, and each is one of 12 month trials. Vol-high passes net and t but DSR is 0; gap and previous-range splits also fail DSR. None of these is a reliable new filter.

## C. Exit variants inside the same session

| Test | Trades | /yr | Win % | Net 0.20 | t 0.20 | DSR 0.20 | Net 0.24 | t 0.24 | DSR 0.24 | Net 0.30 | t 0.30 | DSR 0.30 | Net 0.45 | t 0.45 | DSR 0.45 | Blocks @0.45 | Worst-case risk @0.01 lot | Gate @0.45 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---|---|
| Drift exit at 01:00 UTC | 3790 | 237 | 46.6 | 0.2168 | 2.85 | 0.0000 | 0.1768 | 2.33 | 0.0000 | 0.1168 | 1.54 | 0.0000 | -0.0332 | -0.44 | 0.0000 | -0.411 / -0.137 / 0.379 (1/3) | no stop; worst adverse $119.27 | FAIL |
| Drift exit at 03:00 UTC | 3790 | 237 | 50.8 | 0.5413 | 5.00 | 1.0000 | 0.5013 | 4.63 | 1.0000 | 0.4413 | 4.07 | 1.0000 | 0.2913 | 2.69 | 0.0000 | -0.088 / -0.025 / 0.909 (1/3) | no stop; worst adverse $119.27 | FAIL |
| Drift exit at 06:00 UTC | 3790 | 237 | 51.2 | 0.5687 | 4.29 | 0.8934 | 0.5287 | 3.99 | 0.8956 | 0.4687 | 3.53 | 0.7554 | 0.3187 | 2.40 | 0.0000 | 0.025 / 0.000 / 0.869 (2/3) | no stop; worst adverse $119.27 | FAIL |
| Drift trailing exit 1.0 x ATR14 | 3783 | 236.6 | 50.7 | 0.4817 | 4.24 | 0.7499 | 0.4417 | 3.89 | 0.6596 | 0.3817 | 3.36 | 0.3020 | 0.2317 | 2.04 | 0.0000 | -0.084 / -0.047 / 0.759 (1/3) | trail; worst adverse $119.27 | FAIL |

**Exit result: none passes at 0.45.** The 03:00 UTC exit is the existing base. Moving the exit to 01:00 UTC turns net negative at 0.45 (-0.0332R, t -0.44). Moving to 06:00 UTC lifts gross/net slightly (+0.3187R, t 2.40) but blocks fall to 2/3 and DSR is 0 at 0.45; at 0.20 DSR is 0.8934, still below 0.95. The 1.0 x ATR trailing exit gives +0.2317R, t 2.04, but only 1/3 blocks are positive and DSR is 0. The short overnight-to-London window is the source of the edge; extending it or trailing it does not improve reliability.

## D. Higher-frequency daily breakout (20/30-day high)

Rule grid, fixed before the run: close > SMA200 and close > prior N-day high; buy next 22:00 UTC open; stop = 1.0 or 2.0 x ATR14; target 0.5, 0.75 or 1.0R; time exit at the close of holding day 1, 2 or 3; one open trade at a time. All 36 combinations are trials (one fixed grid, no follow-up tuning).

| Test | Trades | /yr | Win % | Net 0.20 | t 0.20 | DSR 0.20 | Net 0.24 | t 0.24 | DSR 0.24 | Net 0.30 | t 0.30 | DSR 0.30 | Net 0.45 | t 0.45 | DSR 0.45 | Blocks @0.45 | Worst-case risk @0.01 lot | Gate @0.45 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---|---|
| 20-day high, stop 1 ATR, target 0.5R, hold 1d | 194 | 12.1 | 62.4 | 0.0619 | 1.59 | 0.0000 | 0.0600 | 1.54 | 0.0000 | 0.0570 | 1.47 | 0.0000 | 0.0497 | 1.28 | 0.0000 | 0.043 / 0.116 / 0.005 (3/3) | $93.96 stop (avg $25.61) | FAIL |
| 20-day high, stop 1 ATR, target 0.5R, hold 2d | 178 | 11.1 | 68.5 | 0.0705 | 1.48 | 0.0000 | 0.0686 | 1.44 | 0.0000 | 0.0657 | 1.38 | 0.0000 | 0.0584 | 1.23 | 0.0000 | 0.017 / 0.127 / 0.029 (3/3) | $93.96 stop (avg $25.56) | FAIL |
| 20-day high, stop 1 ATR, target 0.5R, hold 3d | 176 | 11 | 71.6 | 0.0650 | 1.30 | 0.0000 | 0.0630 | 1.26 | 0.0000 | 0.0601 | 1.20 | 0.0000 | 0.0528 | 1.06 | 0.0000 | 0.020 / 0.084 / 0.047 (3/3) | $93.96 stop (avg $25.58) | FAIL |
| 20-day high, stop 1 ATR, target 0.75R, hold 1d | 194 | 12.1 | 56.7 | 0.0788 | 1.71 | 0.0000 | 0.0768 | 1.67 | 0.0000 | 0.0739 | 1.61 | 0.0000 | 0.0665 | 1.45 | 0.0000 | -0.055 / 0.140 / 0.082 (2/3) | $93.96 stop (avg $25.61) | FAIL |
| 20-day high, stop 1 ATR, target 0.75R, hold 2d | 174 | 10.9 | 61.5 | 0.1061 | 1.88 | 0.0000 | 0.1041 | 1.84 | 0.0000 | 0.1012 | 1.79 | 0.0000 | 0.0938 | 1.66 | 0.0000 | 0.039 / 0.155 / 0.077 (3/3) | $93.96 stop (avg $25.38) | FAIL |
| 20-day high, stop 1 ATR, target 0.75R, hold 3d | 171 | 10.7 | 60.8 | 0.0634 | 1.02 | 0.0000 | 0.0615 | 0.99 | 0.0000 | 0.0585 | 0.94 | 0.0000 | 0.0511 | 0.82 | 0.0000 | 0.055 / 0.008 / 0.081 (3/3) | $93.96 stop (avg $25.42) | FAIL |
| 20-day high, stop 1 ATR, target 1R, hold 1d | 194 | 12.1 | 55.2 | 0.1031 | 2.07 | 0.0000 | 0.1012 | 2.03 | 0.0000 | 0.0982 | 1.97 | 0.0000 | 0.0909 | 1.82 | 0.0000 | -0.040 / 0.188 / 0.094 (2/3) | $93.96 stop (avg $25.61) | FAIL |
| 20-day high, stop 1 ATR, target 1R, hold 2d | 172 | 10.8 | 58.1 | 0.1392 | 2.20 | 0.0000 | 0.1372 | 2.16 | 0.0000 | 0.1343 | 2.12 | 0.0000 | 0.1270 | 2.00 | 0.0004 | 0.075 / 0.258 / 0.061 (3/3) | $114.42 stop (avg $25.44) | FAIL |
| 20-day high, stop 1 ATR, target 1R, hold 3d | 162 | 10.1 | 59.3 | 0.1401 | 1.94 | 0.0000 | 0.1382 | 1.91 | 0.0000 | 0.1352 | 1.87 | 0.0000 | 0.1280 | 1.77 | 0.0000 | 0.098 / 0.181 / 0.104 (3/3) | $114.42 stop (avg $25.71) | FAIL |
| 20-day high, stop 2 ATR, target 0.5R, hold 1d | 194 | 12.1 | 55.2 | 0.0516 | 2.02 | 0.0000 | 0.0506 | 1.98 | 0.0000 | 0.0491 | 1.93 | 0.0000 | 0.0455 | 1.78 | 0.0000 | -0.022 / 0.102 / 0.042 (2/3) | $152.87 stop (avg $51.22) | FAIL |
| 20-day high, stop 2 ATR, target 0.5R, hold 2d | 172 | 10.8 | 60.5 | 0.0686 | 1.98 | 0.0000 | 0.0676 | 1.95 | 0.0000 | 0.0662 | 1.91 | 0.0000 | 0.0625 | 1.80 | 0.0002 | 0.036 / 0.141 / 0.020 (3/3) | $152.87 stop (avg $50.91) | FAIL |
| 20-day high, stop 2 ATR, target 0.5R, hold 3d | 161 | 10.1 | 61.5 | 0.0684 | 1.68 | 0.0000 | 0.0674 | 1.66 | 0.0000 | 0.0659 | 1.62 | 0.0000 | 0.0623 | 1.53 | 0.0000 | 0.074 / 0.094 / 0.033 (3/3) | $165.78 stop (avg $51.20) | FAIL |
| 20-day high, stop 2 ATR, target 0.75R, hold 1d | 194 | 12.1 | 53.6 | 0.0588 | 2.11 | 0.0000 | 0.0578 | 2.08 | 0.0000 | 0.0564 | 2.03 | 0.0000 | 0.0527 | 1.89 | 0.0000 | -0.017 / 0.095 / 0.062 (2/3) | $152.87 stop (avg $51.22) | FAIL |
| 20-day high, stop 2 ATR, target 0.75R, hold 2d | 166 | 10.4 | 59.0 | 0.1034 | 2.66 | 0.0001 | 0.1024 | 2.64 | 0.0008 | 0.1009 | 2.60 | 0.0115 | 0.0973 | 2.51 | 0.0509 | 0.078 / 0.204 / 0.033 (3/3) | $152.87 stop (avg $50.73) | FAIL |
| 20-day high, stop 2 ATR, target 0.75R, hold 3d | 152 | 9.5 | 58.6 | 0.1275 | 2.75 | 0.0003 | 0.1265 | 2.73 | 0.0028 | 0.1251 | 2.70 | 0.0273 | 0.1214 | 2.62 | 0.1021 | 0.112 / 0.195 / 0.075 (3/3) | $165.78 stop (avg $50.83) | FAIL |
| 20-day high, stop 2 ATR, target 1R, hold 1d | 194 | 12.1 | 53.1 | 0.0572 | 2.00 | 0.0000 | 0.0563 | 1.96 | 0.0000 | 0.0548 | 1.91 | 0.0000 | 0.0511 | 1.79 | 0.0000 | -0.006 / 0.099 / 0.048 (2/3) | $152.87 stop (avg $51.22) | FAIL |
| 20-day high, stop 2 ATR, target 1R, hold 2d | 164 | 10.3 | 58.5 | 0.1194 | 2.84 | 0.0002 | 0.1184 | 2.82 | 0.0025 | 0.1169 | 2.78 | 0.0298 | 0.1133 | 2.69 | 0.1179 | 0.076 / 0.245 / 0.042 (3/3) | $152.87 stop (avg $50.74) | FAIL |
| 20-day high, stop 2 ATR, target 1R, hold 3d | 147 | 9.2 | 58.5 | 0.1472 | 2.90 | 0.0006 | 0.1463 | 2.88 | 0.0062 | 0.1448 | 2.85 | 0.0546 | 0.1411 | 2.78 | 0.1862 | 0.129 / 0.230 / 0.085 (3/3) | $88.71 stop (avg $50.34) | FAIL |
| 30-day high, stop 1 ATR, target 0.5R, hold 1d | 165 | 10.3 | 66.7 | 0.0992 | 2.39 | 0.0000 | 0.0972 | 2.34 | 0.0003 | 0.0943 | 2.27 | 0.0027 | 0.0870 | 2.10 | 0.0071 | 0.050 / 0.140 / 0.070 (3/3) | $93.96 stop (avg $25.81) | FAIL |
| 30-day high, stop 1 ATR, target 0.5R, hold 2d | 154 | 9.6 | 70.1 | 0.0992 | 2.00 | 0.0000 | 0.0972 | 1.96 | 0.0000 | 0.0943 | 1.90 | 0.0001 | 0.0870 | 1.75 | 0.0004 | 0.019 / 0.103 / 0.111 (3/3) | $93.96 stop (avg $25.68) | FAIL |
| 30-day high, stop 1 ATR, target 0.5R, hold 3d | 153 | 9.6 | 73.2 | 0.0917 | 1.76 | 0.0000 | 0.0897 | 1.72 | 0.0000 | 0.0868 | 1.67 | 0.0000 | 0.0795 | 1.53 | 0.0000 | 0.027 / 0.082 / 0.105 (3/3) | $93.96 stop (avg $25.73) | FAIL |
| 30-day high, stop 1 ATR, target 0.75R, hold 1d | 165 | 10.3 | 60.0 | 0.1166 | 2.32 | 0.0000 | 0.1147 | 2.29 | 0.0000 | 0.1118 | 2.23 | 0.0006 | 0.1045 | 2.08 | 0.0027 | -0.057 / 0.160 / 0.154 (2/3) | $93.96 stop (avg $25.81) | FAIL |
| 30-day high, stop 1 ATR, target 0.75R, hold 2d | 152 | 9.5 | 62.5 | 0.1213 | 2.04 | 0.0000 | 0.1194 | 2.01 | 0.0000 | 0.1165 | 1.96 | 0.0000 | 0.1091 | 1.84 | 0.0003 | 0.025 / 0.100 / 0.159 (3/3) | $93.96 stop (avg $25.49) | FAIL |
| 30-day high, stop 1 ATR, target 0.75R, hold 3d | 149 | 9.3 | 62.4 | 0.0919 | 1.41 | 0.0000 | 0.0900 | 1.38 | 0.0000 | 0.0871 | 1.33 | 0.0000 | 0.0797 | 1.22 | 0.0000 | 0.060 / -0.003 / 0.152 (2/3) | $93.96 stop (avg $25.56) | FAIL |
| 30-day high, stop 1 ATR, target 1R, hold 1d | 165 | 10.3 | 58.2 | 0.1446 | 2.64 | 0.0000 | 0.1427 | 2.60 | 0.0004 | 0.1398 | 2.55 | 0.0061 | 0.1325 | 2.42 | 0.0253 | -0.031 / 0.214 / 0.165 (2/3) | $93.96 stop (avg $25.81) | FAIL |
| 30-day high, stop 1 ATR, target 1R, hold 2d | 151 | 9.4 | 58.3 | 0.1489 | 2.25 | 0.0000 | 0.1470 | 2.22 | 0.0000 | 0.1441 | 2.18 | 0.0002 | 0.1368 | 2.07 | 0.0018 | 0.052 / 0.188 / 0.144 (3/3) | $114.42 stop (avg $25.64) | FAIL |
| 30-day high, stop 1 ATR, target 1R, hold 3d | 142 | 8.9 | 60.6 | 0.1622 | 2.14 | 0.0000 | 0.1603 | 2.11 | 0.0000 | 0.1574 | 2.08 | 0.0001 | 0.1502 | 1.98 | 0.0011 | 0.065 / 0.186 / 0.167 (3/3) | $114.42 stop (avg $25.89) | FAIL |
| 30-day high, stop 2 ATR, target 0.5R, hold 1d | 165 | 10.3 | 58.2 | 0.0727 | 2.60 | 0.0000 | 0.0717 | 2.57 | 0.0006 | 0.0702 | 2.51 | 0.0071 | 0.0666 | 2.39 | 0.0266 | -0.018 / 0.116 / 0.078 (2/3) | $152.87 stop (avg $51.63) | FAIL |
| 30-day high, stop 2 ATR, target 0.5R, hold 2d | 151 | 9.4 | 59.6 | 0.0614 | 1.65 | 0.0000 | 0.0604 | 1.62 | 0.0000 | 0.0589 | 1.58 | 0.0000 | 0.0553 | 1.49 | 0.0000 | -0.017 / 0.097 / 0.063 (2/3) | $152.87 stop (avg $51.28) | FAIL |
| 30-day high, stop 2 ATR, target 0.5R, hold 3d | 142 | 8.9 | 62.0 | 0.0787 | 1.88 | 0.0000 | 0.0778 | 1.86 | 0.0000 | 0.0763 | 1.83 | 0.0000 | 0.0727 | 1.74 | 0.0004 | 0.045 / 0.087 / 0.076 (3/3) | $165.78 stop (avg $51.78) | FAIL |
| 30-day high, stop 2 ATR, target 0.75R, hold 1d | 165 | 10.3 | 57.6 | 0.0870 | 2.85 | 0.0002 | 0.0860 | 2.82 | 0.0027 | 0.0845 | 2.77 | 0.0287 | 0.0809 | 2.66 | 0.0975 | -0.012 / 0.139 / 0.091 (2/3) | $152.87 stop (avg $51.63) | FAIL |
| 30-day high, stop 2 ATR, target 0.75R, hold 2d | 146 | 9.1 | 58.2 | 0.0932 | 2.26 | 0.0000 | 0.0923 | 2.23 | 0.0000 | 0.0908 | 2.20 | 0.0006 | 0.0872 | 2.11 | 0.0045 | 0.026 / 0.174 / 0.060 (3/3) | $152.87 stop (avg $51.32) | FAIL |
| 30-day high, stop 2 ATR, target 0.75R, hold 3d | 132 | 8.3 | 60.6 | 0.1631 | 3.41 | 0.0594 | 0.1621 | 3.39 | 0.1715 | 0.1607 | 3.36 | 0.4213 | 0.1570 | 3.28 | 0.6524 | 0.076 / 0.257 / 0.131 (3/3) | $165.78 stop (avg $50.95) | FAIL |
| 30-day high, stop 2 ATR, target 1R, hold 1d | 165 | 10.3 | 57.0 | 0.0846 | 2.69 | 0.0000 | 0.0837 | 2.66 | 0.0003 | 0.0822 | 2.61 | 0.0063 | 0.0786 | 2.50 | 0.0325 | 0.001 / 0.145 / 0.075 (3/3) | $152.87 stop (avg $51.63) | FAIL |
| 30-day high, stop 2 ATR, target 1R, hold 2d | 143 | 8.9 | 58.0 | 0.1169 | 2.62 | 0.0000 | 0.1159 | 2.60 | 0.0006 | 0.1145 | 2.57 | 0.0088 | 0.1108 | 2.49 | 0.0452 | 0.023 / 0.250 / 0.066 (3/3) | $152.87 stop (avg $51.46) | FAIL |
| 30-day high, stop 2 ATR, target 1R, hold 3d | 126 | 7.9 | 61.9 | 0.2086 | 3.99 | 0.4010 | 0.2076 | 3.97 | 0.6524 | 0.2062 | 3.95 | 0.8812 | 0.2025 | 3.88 | 0.9653 | 0.091 / 0.336 / 0.174 (3/3) | $70.85 stop (avg $50.46) | PASS |

**Breakout result:** the 20-day high gives up to 12.1 trades/yr (one-day hold), more than the strong-day rule, but every 20-day combination fails: net is below +0.08R or t is below 2.0, and DSR is 0 or tiny. The 30-day high also gives about 10.3 trades/yr on one-day holds, but those rows fail t or DSR. Only `brk-30-s2-t1-h3` passes all gates at 0.45 cost, at 7.9 trades/yr. That is fewer than the 9.3/yr of the existing strong-day rule, so the breakout family does not meet the goal of clearly more trades a year.

## Combined equity curve of the two existing rules

Both rules trade 0.01 lot (1 oz). P&L in USD is summed per closed trade in exit-time order, after the stated cost. Max drawdown is closed-trade equity peak-to-trough in USD.

| Portfolio | Cost | Trades | Trades/yr | Win % | Expectancy USD/trade | t | Total USD | Max DD USD | 2023-2025 exp. USD/trade |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Strong-day + drift plain | 0.20 | 3938 | 246.3 | 54.5 | 0.642 | 6.00 | 2528.95 | -220.63 | 2.027 |
| Strong-day + drift plain | 0.24 | 3938 | 246.3 | 54.1 | 0.602 | 5.62 | 2371.43 | -223.27 | 1.987 |
| Strong-day + drift plain | 0.30 | 3938 | 246.3 | 53.6 | 0.542 | 5.06 | 2135.15 | -227.23 | 1.927 |
| Strong-day + drift plain | 0.45 | 3938 | 246.3 | 51.6 | 0.392 | 3.66 | 1544.45 | -300.98 | 1.777 |
| Strong-day + drift roll40 | 0.20 | 2930 | 183.2 | 56.2 | 0.874 | 6.59 | 2559.36 | -183.23 | 2.352 |
| Strong-day + drift roll40 | 0.24 | 2930 | 183.2 | 55.7 | 0.834 | 6.29 | 2442.16 | -184.55 | 2.312 |
| Strong-day + drift roll40 | 0.30 | 2930 | 183.2 | 55.2 | 0.774 | 5.84 | 2266.36 | -186.53 | 2.252 |
| Strong-day + drift roll40 | 0.45 | 2930 | 183.2 | 53.3 | 0.624 | 4.71 | 1826.86 | -191.48 | 2.102 |

## Full gate detail for every survivor and near miss

### Gate passes at 0.45 cost

- `filter-roll40` — existing roll40 drift filter reproduced (not a new rule). Passes all gates at 0.45: 2,782 trades, 174/yr, +0.4984R, t 3.68, 2/3 blocks, DSR 1.0000. No stop; worst adverse move $119.27 at 0.01 lot.
- `brk-30-s2-t1-h3` — 30-day high, stop 2 ATR, target 1R, hold 3d (the only new rule that passes all gates at 0.45).

### Gate passes at 0.20 cost (lower-cost sensitivity check)

- `filter-roll20` — Drift filter: roll20 average move >= 0
- `filter-roll40` — Drift filter: roll40 average move >= 0
- `filter-roll60` — Drift filter: roll60 average move >= 0
- `exit-03utc` — Drift exit at 03:00 UTC

At 0.24 cost the pass list is the same as 0.20; at 0.30 it is also the same. The two new-rule pass rows at 0.45 are `filter-roll40` (existing filter) and `brk-30-s2-t1-h3`.

### Cost cliff for the survivors and key near misses

| Test | Cost | Trades | Net R | t | Blocks positive | DSR | Sharpe (ann.) | Max DD R | Gate |
|---|---:|---:|---:|---:|---|---:|---:|---:|---|
| Existing strong-day break same-day | 0.20 | 148 | 0.2606 | 6.84 | 3/3 | 0.9999 | 1.711 | -2.65 | PASS |
| Existing strong-day break same-day | 0.24 | 148 | 0.2565 | 6.73 | 3/3 | 1.0000 | 1.683 | -2.68 | PASS |
| Existing strong-day break same-day | 0.30 | 148 | 0.2503 | 6.57 | 3/3 | 1.0000 | 1.643 | -2.71 | PASS |
| Existing strong-day break same-day | 0.45 | 148 | 0.2347 | 6.16 | 3/3 | 1.0000 | 1.540 | -2.81 | PASS |
| Existing everyday drift, plain | 0.20 | 3790 | 0.5413 | 5.00 | 3/3 | 1.0000 | 1.249 | -220.64 | PASS |
| Existing everyday drift, plain | 0.24 | 3790 | 0.5013 | 4.63 | 3/3 | 1.0000 | 1.157 | -223.27 | PASS |
| Existing everyday drift, plain | 0.30 | 3790 | 0.4413 | 4.07 | 3/3 | 1.0000 | 1.019 | -227.23 | PASS |
| Existing everyday drift, plain | 0.45 | 3790 | 0.2913 | 2.69 | 1/3 | 0.0000 | 0.672 | -346.33 | FAIL |
| Existing everyday drift + roll40 filter | 0.20 | 2782 | 0.7484 | 5.53 | 3/3 | 1.0000 | 1.384 | -183.23 | PASS |
| Existing everyday drift + roll40 filter | 0.24 | 2782 | 0.7084 | 5.24 | 3/3 | 1.0000 | 1.310 | -184.55 | PASS |
| Existing everyday drift + roll40 filter | 0.30 | 2782 | 0.6484 | 4.79 | 3/3 | 1.0000 | 1.199 | -186.53 | PASS |
| Existing everyday drift + roll40 filter | 0.45 | 2782 | 0.4984 | 3.68 | 2/3 | 1.0000 | 0.921 | -191.48 | PASS |
| 30-day high, stop 2 ATR, target 1R, hold 3d | 0.20 | 126 | 0.2086 | 3.99 | 3/3 | 0.4010 | 0.998 | -4.75 | FAIL |
| 30-day high, stop 2 ATR, target 1R, hold 3d | 0.24 | 126 | 0.2076 | 3.97 | 3/3 | 0.6524 | 0.994 | -4.76 | FAIL |
| 30-day high, stop 2 ATR, target 1R, hold 3d | 0.30 | 126 | 0.2062 | 3.95 | 3/3 | 0.8812 | 0.987 | -4.78 | FAIL |
| 30-day high, stop 2 ATR, target 1R, hold 3d | 0.45 | 126 | 0.2025 | 3.88 | 3/3 | 0.9653 | 0.970 | -4.82 | PASS |
| 30-day high, stop 2 ATR, target 0.75R, hold 3d | 0.20 | 132 | 0.1631 | 3.41 | 3/3 | 0.0594 | 0.852 | -4.75 | FAIL |
| 30-day high, stop 2 ATR, target 0.75R, hold 3d | 0.24 | 132 | 0.1621 | 3.39 | 3/3 | 0.1715 | 0.847 | -4.76 | FAIL |
| 30-day high, stop 2 ATR, target 0.75R, hold 3d | 0.30 | 132 | 0.1607 | 3.36 | 3/3 | 0.4213 | 0.840 | -4.78 | FAIL |
| 30-day high, stop 2 ATR, target 0.75R, hold 3d | 0.45 | 132 | 0.1570 | 3.28 | 3/3 | 0.6524 | 0.821 | -4.82 | FAIL |
| 20-day high, stop 1 ATR, target 1R, hold 2d | 0.20 | 172 | 0.1392 | 2.20 | 3/3 | 0.0000 | 0.549 | -7.04 | FAIL |
| 20-day high, stop 1 ATR, target 1R, hold 2d | 0.24 | 172 | 0.1372 | 2.16 | 3/3 | 0.0000 | 0.541 | -7.09 | FAIL |
| 20-day high, stop 1 ATR, target 1R, hold 2d | 0.30 | 172 | 0.1343 | 2.12 | 3/3 | 0.0000 | 0.530 | -7.16 | FAIL |
| 20-day high, stop 1 ATR, target 1R, hold 2d | 0.45 | 172 | 0.1270 | 2.00 | 3/3 | 0.0004 | 0.501 | -7.34 | FAIL |
| Drift filter: roll20 average move >= 0 | 0.20 | 2576 | 0.6890 | 4.96 | 3/3 | 1.0000 | 1.241 | -256.58 | PASS |
| Drift filter: roll20 average move >= 0 | 0.24 | 2576 | 0.6490 | 4.68 | 3/3 | 1.0000 | 1.169 | -258.34 | PASS |
| Drift filter: roll20 average move >= 0 | 0.30 | 2576 | 0.5890 | 4.24 | 3/3 | 1.0000 | 1.061 | -260.98 | PASS |
| Drift filter: roll20 average move >= 0 | 0.45 | 2576 | 0.4390 | 3.16 | 3/3 | 0.6612 | 0.791 | -267.58 | FAIL |
| Drift filter: roll40 average move >= 0 | 0.20 | 2782 | 0.7484 | 5.53 | 3/3 | 1.0000 | 1.384 | -183.23 | PASS |
| Drift filter: roll40 average move >= 0 | 0.24 | 2782 | 0.7084 | 5.24 | 3/3 | 1.0000 | 1.310 | -184.55 | PASS |
| Drift filter: roll40 average move >= 0 | 0.30 | 2782 | 0.6484 | 4.79 | 3/3 | 1.0000 | 1.199 | -186.53 | PASS |
| Drift filter: roll40 average move >= 0 | 0.45 | 2782 | 0.4984 | 3.68 | 2/3 | 1.0000 | 0.921 | -191.48 | PASS |
| Drift filter: roll60 average move >= 0 | 0.20 | 2882 | 0.6198 | 4.65 | 3/3 | 0.9995 | 1.162 | -255.76 | PASS |
| Drift filter: roll60 average move >= 0 | 0.24 | 2882 | 0.5798 | 4.35 | 3/3 | 0.9997 | 1.087 | -258.48 | PASS |
| Drift filter: roll60 average move >= 0 | 0.30 | 2882 | 0.5198 | 3.90 | 3/3 | 0.9993 | 0.974 | -262.56 | PASS |
| Drift filter: roll60 average move >= 0 | 0.45 | 2882 | 0.3698 | 2.77 | 2/3 | 0.0009 | 0.693 | -272.76 | FAIL |
| Drift filter: only month 12 | 0.20 | 250 | 1.5840 | 3.42 | 2/3 | 0.0346 | 0.854 | -52.27 | FAIL |
| Drift filter: only month 12 | 0.24 | 250 | 1.5440 | 3.33 | 2/3 | 0.0966 | 0.832 | -53.23 | FAIL |
| Drift filter: only month 12 | 0.30 | 250 | 1.4840 | 3.20 | 2/3 | 0.2445 | 0.800 | -54.67 | FAIL |
| Drift filter: only month 12 | 0.45 | 250 | 1.3340 | 2.88 | 2/3 | 0.2354 | 0.719 | -58.27 | FAIL |
| Drift filter: only month 01 | 0.20 | 276 | 1.1262 | 4.16 | 3/3 | 0.5773 | 1.040 | -26.98 | FAIL |
| Drift filter: only month 01 | 0.24 | 276 | 1.0862 | 4.01 | 3/3 | 0.7474 | 1.003 | -27.18 | FAIL |
| Drift filter: only month 01 | 0.30 | 276 | 1.0262 | 3.79 | 3/3 | 0.8765 | 0.948 | -27.48 | FAIL |
| Drift filter: only month 01 | 0.45 | 276 | 0.8762 | 3.24 | 3/3 | 0.6761 | 0.809 | -31.10 | FAIL |
| Drift + stop 1.0 x ATR14 (prior day) | 0.20 | 3783 | 0.0188 | 5.08 | 3/3 | 1.0000 | 1.269 | -6.14 | FAIL |
| Drift + stop 1.0 x ATR14 (prior day) | 0.24 | 3783 | 0.0168 | 4.52 | 3/3 | 1.0000 | 1.131 | -7.69 | FAIL |
| Drift + stop 1.0 x ATR14 (prior day) | 0.30 | 3783 | 0.0137 | 3.69 | 2/3 | 0.9916 | 0.923 | -10.01 | FAIL |
| Drift + stop 1.0 x ATR14 (prior day) | 0.45 | 3783 | 0.0060 | 1.61 | 2/3 | 0.0000 | 0.403 | -18.36 | FAIL |
| Drift exit at 06:00 UTC | 0.20 | 3790 | 0.5687 | 4.29 | 3/3 | 0.8934 | 1.072 | -301.61 | FAIL |
| Drift exit at 06:00 UTC | 0.24 | 3790 | 0.5287 | 3.99 | 3/3 | 0.8956 | 0.997 | -303.45 | FAIL |
| Drift exit at 06:00 UTC | 0.30 | 3790 | 0.4687 | 3.53 | 3/3 | 0.7554 | 0.884 | -306.21 | FAIL |
| Drift exit at 06:00 UTC | 0.45 | 3790 | 0.3187 | 2.40 | 2/3 | 0.0000 | 0.601 | -313.11 | FAIL |

## What failed and why

- **Cost is the main killer of high-frequency daily ideas.** The plain drift rule has a gross edge of about +0.741 USD/oz on full sessions and pays 0.45 USD/oz at Exness Standard, leaving +0.291 USD/oz net. At 0.45 cost the plain rule has only 1/3 positive blocks and DSR 0, so it fails the base-cost gate even though it passes at 0.20/0.24/0.30.
- **The ATR stop family failed.** The 1.0, 2.0 and 3.0 x ATR14 stops hit on only 14, 3 and 2 of 3,783 trades. They cut net USD/oz from +0.291 to about +$0.14-0.15 and cut net R to near zero (t 1.5-1.6, DSR 0 at 0.45). The worst stop ($132.26 / $264.53 / $396.79) is wider than the plain worst exit loss ($47.49), so the stop does not even bound the observed worst loss. It only cuts the fat tail in theory, not in this sample.
- **Day-of-week and month filters failed.** The 5 weekday and 12 month rows are in-sample slices. Month 12 (+1.334R, t 2.88) and month 01 (+0.876R, t 3.24) have high means but DSR 0.2354 and 0.6761, and each is one of 12 trials. Most other months fail net, t or blocks. No weekday survives DSR.
- **Volatility, previous-day range and gap filters failed.** Vol-high has net +0.4735R and t 2.37 but DSR 0 at 0.45 (DSR 0.0006 at 0.20). Previous-range and gap splits fail net, t, blocks or DSR. None is a new survivor.
- **Rolling-average filters: only the existing roll40 passes at 0.45.** Roll20 and roll60 pass at 0.20-0.30 cost but collapse at 0.45 (DSR 0.6612 and 0.0009). Roll40 is already the optional filter in the demo rule; it passes all gates at every cost tested, but it has no stop and a worst adverse move of $119.27.
- **Exit variants failed at 0.45.** 01:00 UTC is negative; 06:00 UTC has better mean but DSR 0 at 0.45; the 1.0 x ATR trailing exit has only 1/3 positive blocks and DSR 0. The edge belongs to the existing 22:00-03:00 UTC window.
- **Breakout family failed the frequency goal.** The 20-day high grid gives up to 12.1 trades/yr, but every 20-day row fails net, t or DSR. The 30-day high grid gives up to 10.3 trades/yr on one-day holds, but those rows fail t or DSR. The only new full-gate pass, `brk-30-s2-t1-h3`, has 7.9 trades/yr, fewer than the existing strong-day rule (9.3/yr), and its DSR falls to 0.401/0.652/0.881 at 0.20/0.24/0.30 cost because the 69-trial deflation bar is higher at lower cost.
- **DSR with every trial counted is strict here.** The 36 breakout, 26 filter, 3 stop and 4 exit rows raise N to 1,062 and raise trial variance V. Rows with attractive means but low DSR are not survivors.

## Single best candidate

**30-day high, stop 2 ATR, target 1R, hold 3d** (`brk-30-s2-t1-h3`) — the only new rule that passes every hard gate at 0.45 cost.

- Exact rule: daily close > SMA200 and > prior 30-day high; buy next 22:00 UTC open; stop 2 x ATR14; target 1R; time exit close of day 3; one open trade.
- Sample: **126 trades** (7.9/yr), win 61.9%, net **0.2025R** at 0.45 cost, t **3.88**, blocks 0.091 / 0.336 / 0.174 (3/3 positive), DSR **0.9653**.
- Cost cliff: net/t/DSR at 0.20 = 0.2086R / 3.99 / 0.4010; at 0.24 = 0.2076R / 3.97 / 0.6524; at 0.30 = 0.2062R / 3.95 / 0.8812; at 0.45 = 0.2025R / 3.88 / 0.9653.
- Worst-case risk at 0.01 lot (1 oz): $70.85 stop (avg stop $50.46); deepest exit loss in sample $65.73.
- Gate at 0.45 cost: **PASS**. It has a real fixed stop, 3/3 positive blocks and 126 trades.
- **Does it beat the current two? No.** Against the strong-day rule (9.3/yr, 0.2347R at 0.45, t 6.16, DSR 1.0000) it has **fewer trades a year** (7.9 vs 9.3) and **lower net R** (0.2025 vs 0.2347). Against plain drift (237/yr, 0.2913R, t 2.69, 1/3 blocks, DSR 0 at 0.45) it passes the gate and has a stop, but only 7.9 trades/yr vs 237. Against the existing roll40 drift filter (174/yr, 0.4984R, t 3.68, DSR 1.0000 at 0.45) it has far fewer trades and lower net USD/trade. So it does not meet the goal of more trades at the same reliability.

## Honest answer for Youssef

The current two demo rules are already hard to beat on this old 2010-2025 data. The strong-day rule has a high per-trade edge but only about 9 trades a year. The plain drift rule has many trades but a small gross edge, so it is very sensitive to cost; at 0.45 cost it has only 1/3 positive blocks and DSR 0. This round tested 69 new variants (all counted). The only new rule that passes every gate at 0.45 cost is `brk-30-s2-t1-h3`, and it does not beat the current two: 7.9 trades/yr and +0.2025R vs the strong-day rule's 9.3 trades/yr and +0.2347R. The best overall tested variant is the existing roll40 drift filter (2,782 trades, 174/yr, +0.4984R, t 3.68, DSR 1.0000 at 0.45), but it is already available in the demo rule and still has no stop (worst adverse move $119.27). **No new rule found this round is better than the current two. Do not add a new demo rule from this round.** If Youssef wants more reliability on the drift rule, the evidence points to turning on the existing roll40 filter, but it keeps the uncapped no-stop risk.

## Files and checks

- Script: `scripts/round13-gold-daily.js`
- Results: `research/round13-gold-daily-results.json`
- This report: `docs/round13-gold-daily.md`
- No live rule, demo rule, API route, settings, journal, or sealed hold-out was changed. Nothing was deployed.
