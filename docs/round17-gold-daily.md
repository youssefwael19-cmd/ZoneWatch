# Round 17 — Strong-day frequency without losing the edge

**Research only. No live rule changed, no demo rule changed, no API or setting changed, no deploy. The sealed hold-out was not read or touched.**

## Pre-registration

- Definition: `scripts/rounds/round17-gold-daily.json`; record: `scripts/rounds/round17-gold-daily.preregistration.json`.
- Registered before any Round 17 test ran: **2027-01-02T06:13:47.947Z**, SHA-256 hash **950ff6adb09fcd77660cb74e3062e2beaba1c5d7bc93d93f14cc05c640bae64d** (hash of definition file bytes).
- New trials: **6** (3 body-threshold rows + 1 two-day window + 2 lookback rows). Every new row is counted in N and DSR variance. Prior trial count: **1083** (993 Round 11 + 69 Round 13 + 13 Round 14 + 7 Round 15 + 1 Round 16). Total N for DSR: **1089**.
- Part 4 portfolio combinations with the drift rule are derived views of these same strong-day trials, not extra trials in N or DSR variance.

## Data, fixed method and gates

- Data: `research/gold-long/xauusd-15m.json`, **376837 bars**, 2010-01-03T23:00:00.000Z to 2025-12-31T21:45:00.000Z, strictly before the sealed hold-out cut 2026-12-10T00:00:00Z. Trading day starts 22:00 UTC.
- Current strong-day rule: completed daily bar with close > SMA200, close > highest high of prior 50 days, body (close - open) > 0.6 x daily ATR14. Buy next trading day 22:00 UTC open; stop 0.45 x signal-day ATR14; target 0.6R; time exit 06:00 UTC the same trading day. 0.01 lot (1 oz).
- For stop rules, R = stop distance, so cost in R is cost (USD/oz) divided by stop distance (USD/oz).
- Costs: USD/oz round trip at **0.20, 0.24, 0.30 and 0.45** (Exness Standard is 0.45). Gate at 0.45: 100+ trades, net >= +0.08R, t >= 2, at least 2/3 blocks positive, DSR >= 0.95.

### Trial variance and DSR count

| Cost | Prior Sharpes | Round 17 new Sharpes | Trial Sharpe SD | Trial variance V | N |
|---|---:|---:|---:|---:|---:|
| 0.20 | 90 | 6 | 0.3884 | 0.15088 | 1089 |
| 0.24 | 90 | 6 | 0.3686 | 0.13585 | 1089 |
| 0.30 | 90 | 6 | 0.3434 | 0.11791 | 1089 |
| 0.45 | 90 | 6 | 0.3119 | 0.09731 | 1089 |

Prior Sharpes are 69 Round 13 + 13 Round 14 + 7 Round 15 + 1 Round 16 = 90. All 6 new rows are in V and N.

## 1. Signal-day body threshold relaxation

SMA200 and prior 50-day high stay unchanged. Only the body threshold changes. “Body filter dropped” means no close-open body condition at all.

| Test | Trades | /yr | Extra trades vs base | Net 0.45 | t 0.45 | Blocks @0.45 | DSR 0.45 | t drop per extra trade | Gate @0.45 |
|---|---:|---:|---:|---:|---:|---|---:|---:|---|
| Current strong-day (baseline) | 148 | 9.3 | 0 | 0.2347 | 6.16 | 0.193 / 0.255 / 0.244 (3/3) | 0.9988 | n/a | PASS |
| Strong-day, body > 0.4 x ATR14 | 181 | 11.3 | +33 | 0.1830 | 4.95 | 0.101 / 0.190 / 0.221 (3/3) | 0.9485 | 0.0367 | FAIL |
| Strong-day, body > 0.2 x ATR14 | 194 | 12.1 | +46 | 0.1863 | 5.31 | 0.090 / 0.207 / 0.222 (3/3) | 0.9895 | 0.0185 | PASS |
| Strong-day, body filter dropped | 207 | 12.9 | +59 | 0.1681 | 4.85 | 0.066 / 0.188 / 0.206 (3/3) | 0.9429 | 0.0222 | FAIL |

**Body answer:** baseline is 148 trades (9.3/yr), net 0.2347R, t 6.16, DSR 0.9988. The best body variant by net at 0.45 is `strong-body-0.2`: 194 trades (12.1/yr), net 0.1863R, t 5.31, DSR 0.9895. The t drop per extra trade is in the table; a positive number means lower t.

## 2. Two-day entry window

Current strong-day signals stay the same. After the normal entry, a second entry is allowed on the next day if the day after the signal closes above its prior 50-day high. The second entry uses that day's ATR14, same 0.45 ATR stop, 0.6R target and 06:00 UTC exit. If that next day is also a fresh strong-day signal, only one trade is taken on the entry day.

| Test | Trades | /yr | Extra trades vs base | Net 0.45 | t 0.45 | Blocks @0.45 | DSR 0.45 | t drop per extra trade | Gate @0.45 |
|---|---:|---:|---:|---:|---:|---|---:|---:|---|
| Current strong-day (baseline) | 148 | 9.3 | 0 | 0.2347 | 6.16 | 0.193 / 0.255 / 0.244 (3/3) | 0.9988 | n/a | PASS |
| Strong-day two-day entry window | 182 | 11.4 | +34 | 0.1921 | 5.28 | 0.093 / 0.203 / 0.235 (3/3) | 0.9860 | 0.0259 | PASS |

**Two-day answer:** 182 trades (11.4/yr), **34 extra trades** vs baseline; second-entry trades: 72, first-entry trades: 110. Net 0.1921R at 0.45, t 5.28, blocks 0.093 / 0.203 / 0.235 (3/3), DSR 0.9860. Gate: **PASS**.

## 3. Breakout lookback 30-day and 40-day high

Same body > 0.6 ATR14, SMA200, 0.45 ATR stop, 0.6R target and 06:00 UTC exit. Only the prior-high lookback changes from 50 days to 30 or 40 days.

| Test | Trades | /yr | Extra trades vs base | Net 0.45 | t 0.45 | Blocks @0.45 | DSR 0.45 | t drop per extra trade | Gate @0.45 |
|---|---:|---:|---:|---:|---:|---|---:|---:|---|
| Current strong-day (baseline) | 148 | 9.3 | 0 | 0.2347 | 6.16 | 0.193 / 0.255 / 0.244 (3/3) | 0.9988 | n/a | PASS |
| Strong-day, prior 30-day high | 171 | 10.7 | +23 | 0.1823 | 4.98 | 0.153 / 0.207 / 0.181 (3/3) | 0.9541 | 0.0513 | PASS |
| Strong-day, prior 40-day high | 154 | 9.6 | +6 | 0.2148 | 5.65 | 0.159 / 0.232 / 0.233 (3/3) | 0.9938 | 0.0850 | PASS |

**Lookback answer:** the better lookback row by net at 0.45 is `strong-lb40`: 154 trades (9.6/yr), net 0.2148R, t 5.65, DSR 0.9938, gate **PASS**.

## 4. Combination with the demo drift rule

Every new row with more trades than baseline (148) is combined with the demo drift rule: plain everyday drift + live 12% $120 disaster cap, 0.01 lot each, at 0.45 USD/oz cost. The drift cap fired 0 times in the sample.

| Strong variant | Total trades/yr | Total USD/yr | Worst single day USD | Max DD daily USD | Max DD trade USD | Daily P&L correlation | Both open days/yr |
|---|---:|---:|---:|---:|---:|---:|---:|
| Current strong-day + drift (reference) | 246.3 | 96.58 | -58.91 | -300.98 | -300.98 | 0.249 | 8.7 |
| Strong-day, body > 0.4 x ATR14 + drift | 248.3 | 98.92 | -58.91 | -318.03 | -318.03 | 0.265 | 10.8 |
| Strong-day, body > 0.2 x ATR14 + drift | 249.1 | 101.28 | -58.91 | -319.56 | -319.56 | 0.262 | 11.5 |
| Strong-day, body filter dropped + drift | 249.9 | 99.21 | -58.91 | -319.56 | -319.56 | 0.269 | 12.3 |
| Strong-day two-day entry window + drift | 248.4 | 100.13 | -58.91 | -307.23 | -307.23 | 0.261 | 10.8 |
| Strong-day, prior 30-day high + drift | 247.7 | 94.07 | -58.91 | -307.32 | -307.32 | 0.251 | 10.1 |
| Strong-day, prior 40-day high + drift | 246.6 | 96.00 | -58.91 | -307.32 | -307.32 | 0.250 | 9.1 |

## Cost cliff for all new trials and baseline

| Test | Cost | Trades | Net R | t | Blocks positive | DSR | Sharpe (ann.) | Max DD R | Gate |
|---|---:|---:|---:|---:|---|---:|---:|---:|---|
| Current strong-day (baseline) | 0.20 | 148 | 0.2606 | 6.84 | 3/3 | 0.9919 | 1.711 | -2.65 | PASS |
| Current strong-day (baseline) | 0.24 | 148 | 0.2565 | 6.73 | 3/3 | 0.9958 | 1.683 | -2.68 | PASS |
| Current strong-day (baseline) | 0.30 | 148 | 0.2503 | 6.57 | 3/3 | 0.9982 | 1.643 | -2.71 | PASS |
| Current strong-day (baseline) | 0.45 | 148 | 0.2347 | 6.16 | 3/3 | 0.9988 | 1.540 | -2.81 | PASS |
| Strong-day, body > 0.4 x ATR14 | 0.20 | 181 | 0.2089 | 5.65 | 3/3 | 0.8410 | 1.414 | -2.25 | FAIL |
| Strong-day, body > 0.4 x ATR14 | 0.24 | 181 | 0.2048 | 5.54 | 3/3 | 0.8987 | 1.385 | -2.28 | FAIL |
| Strong-day, body > 0.4 x ATR14 | 0.30 | 181 | 0.1986 | 5.37 | 3/3 | 0.9440 | 1.343 | -2.33 | FAIL |
| Strong-day, body > 0.4 x ATR14 | 0.45 | 181 | 0.1830 | 4.95 | 3/3 | 0.9485 | 1.237 | -2.47 | FAIL |
| Strong-day, body > 0.2 x ATR14 | 0.20 | 194 | 0.2121 | 6.05 | 3/3 | 0.9552 | 1.513 | -2.51 | PASS |
| Strong-day, body > 0.2 x ATR14 | 0.24 | 194 | 0.2080 | 5.93 | 3/3 | 0.9755 | 1.483 | -2.56 | PASS |
| Strong-day, body > 0.2 x ATR14 | 0.30 | 194 | 0.2018 | 5.75 | 3/3 | 0.9886 | 1.439 | -2.62 | PASS |
| Strong-day, body > 0.2 x ATR14 | 0.45 | 194 | 0.1863 | 5.31 | 3/3 | 0.9895 | 1.327 | -2.79 | PASS |
| Strong-day, body filter dropped | 0.20 | 207 | 0.1941 | 5.60 | 3/3 | 0.8390 | 1.401 | -3.17 | FAIL |
| Strong-day, body filter dropped | 0.24 | 207 | 0.1899 | 5.48 | 3/3 | 0.8991 | 1.371 | -3.21 | FAIL |
| Strong-day, body filter dropped | 0.30 | 207 | 0.1837 | 5.30 | 3/3 | 0.9448 | 1.325 | -3.28 | FAIL |
| Strong-day, body filter dropped | 0.45 | 207 | 0.1681 | 4.85 | 3/3 | 0.9429 | 1.212 | -3.45 | FAIL |
| Strong-day two-day entry window | 0.20 | 182 | 0.2176 | 5.99 | 3/3 | 0.9391 | 1.498 | -3.41 | FAIL |
| Strong-day two-day entry window | 0.24 | 182 | 0.2135 | 5.88 | 3/3 | 0.9656 | 1.469 | -3.45 | PASS |
| Strong-day two-day entry window | 0.30 | 182 | 0.2074 | 5.71 | 3/3 | 0.9836 | 1.427 | -3.51 | PASS |
| Strong-day two-day entry window | 0.45 | 182 | 0.1921 | 5.28 | 3/3 | 0.9860 | 1.321 | -3.67 | PASS |
| Strong-day, prior 30-day high | 0.20 | 171 | 0.2093 | 5.72 | 3/3 | 0.8664 | 1.431 | -2.79 | FAIL |
| Strong-day, prior 30-day high | 0.24 | 171 | 0.2050 | 5.60 | 3/3 | 0.9155 | 1.401 | -2.82 | FAIL |
| Strong-day, prior 30-day high | 0.30 | 171 | 0.1985 | 5.43 | 3/3 | 0.9531 | 1.357 | -2.86 | PASS |
| Strong-day, prior 30-day high | 0.45 | 171 | 0.1823 | 4.98 | 3/3 | 0.9541 | 1.246 | -2.97 | PASS |
| Strong-day, prior 40-day high | 0.20 | 154 | 0.2412 | 6.35 | 3/3 | 0.9705 | 1.589 | -2.79 | PASS |
| Strong-day, prior 40-day high | 0.24 | 154 | 0.2370 | 6.24 | 3/3 | 0.9835 | 1.561 | -2.82 | PASS |
| Strong-day, prior 40-day high | 0.30 | 154 | 0.2306 | 6.07 | 3/3 | 0.9922 | 1.519 | -2.86 | PASS |
| Strong-day, prior 40-day high | 0.45 | 154 | 0.2148 | 5.65 | 3/3 | 0.9938 | 1.413 | -2.97 | PASS |

## Honest summary

Question: does a version keep **t > 4** and **DSR > 0.95** while trading **at least twice as often** as baseline (baseline 148 trades, 9.3/yr, so at least 296 trades / about 18.6/yr)?

**No.** No Round 17 strong-day version keeps t above 4 and DSR above 0.95 while trading at least twice as often.
Rows that keep t > 4 and DSR > 0.95 but do not reach twice the trade count: strong-body-0.2 (194 trades, t 5.31, DSR 0.9895); strong-window2 (182 trades, t 5.28, DSR 0.9860); strong-lb30 (171 trades, t 4.98, DSR 0.9541); strong-lb40 (154 trades, t 5.65, DSR 0.9938).

Plainly: **9 trades a year is the price of that edge.** Loosening the body, adding a second day or shortening the lookback adds trades, but the extra trades do not hold the same t and DSR level at twice the frequency.

Single next test: **test the two-day window combined with the body > 0.2 threshold** as one pre-registered strong-day trial. Body > 0.2 is the best gate-passing body row (194 trades, t 5.31, DSR 0.9895); the two-day window also passes (182 trades, t 5.28, DSR 0.9860). Combining them is the direct next step to see if trade count can rise further while keeping the 200-day SMA, 50-day high, stop, target and exit unchanged.

## Files and checks

- Pre-registration: `scripts/rounds/round17-gold-daily.json`, `scripts/rounds/round17-gold-daily.preregistration.json`
- Script: `scripts/round17-gold-daily.js`
- Results: `research/round17-gold-daily-results.json`
- This report: `docs/round17-gold-daily.md`
- No live rule, demo rule, API route, setting, journal, or sealed hold-out was changed. Nothing was deployed.
