# Round 18 — Strong-day two-day entry window with body > 0.2

**Research only. No live rule changed, no demo rule changed, no API or setting changed, no deploy. The sealed hold-out was not read or touched.**

## Pre-registration

- Definition: `scripts/rounds/round18-gold-daily.json`; record: `scripts/rounds/round18-gold-daily.preregistration.json`.
- Registered before the Round 18 test ran: **2027-01-02T06:33:56.029Z**, SHA-256 hash **68a905d127dd0fbc2dc981f387747e2dbf137932970d31b900a2c959c25f693a** (hash of definition file bytes).
- New trials: **1** (`strong-window2-body-0.2`). It is counted in N and in DSR variance whether it passes or fails. Prior trial count: **1089** (993 Round 11 + 69 Round 13 + 13 Round 14 + 7 Round 15 + 1 Round 16 + 6 Round 17). Total N for DSR: **1090**; counted trial Sharpes: **97** (96 prior + 1 new).
- The 2013-2021 and 2022-2025 slices and the drift portfolio are diagnostics of the same trial, not extra trials.

## Data, fixed method and gates

- Data: `research/gold-long/xauusd-15m.json`, **376837 bars**, 2010-01-03T23:00:00.000Z to 2025-12-31T21:45:00.000Z, strictly before the sealed hold-out cut 2026-12-10T00:00:00Z. Trading day starts 22:00 UTC.
- Current strong-day rule: completed daily bar with close > SMA200, close > highest high of prior 50 days, body (close - open) > 0.6 x daily ATR14. Buy next trading day 22:00 UTC open; stop 0.45 x signal-day ATR14; target 0.6R; time exit 06:00 UTC the same trading day. 0.01 lot (1 oz).
- Round 18 variant: same rule and same stop, target and exit, but body > **0.2** x ATR14 and the **two-day entry window**. After the normal entry at day i+1 22:00 UTC open, a second entry is allowed at day i+2 22:00 UTC open if day i+1 close is above its prior 50-day high. The second entry uses day i+1 ATR14 for its 0.45 ATR stop and 0.6R target. Only one trade is taken per entry day.
- For stop rules, R = stop distance, so cost in R is cost (USD/oz) divided by stop distance (USD/oz). Worst single loss is the worst actual exit at 0.01 lot after the stated round-trip cost.
- Costs: USD/oz round trip at **0.45** (Exness Standard) and **0.20**. Gate at 0.45: 100+ trades, net >= +0.08R, t >= 2, at least 2/3 blocks positive, DSR >= 0.95. The same gate is also shown at 0.20.

### Trial variance and DSR count

| Cost | Prior Sharpes | Round 18 new Sharpes | Trial Sharpe SD | Trial variance V | N |
|---|---:|---:|---:|---:|---:|
| 0.20 | 96 | 1 | 0.3928 | 0.15428 | 1090 |
| 0.45 | 96 | 1 | 0.3191 | 0.10180 | 1090 |

Prior Sharpes are 69 Round 13 + 13 Round 14 + 7 Round 15 + 1 Round 16 + 6 Round 17 = 96. The 1 new Round 18 row is in V and N.

## 1. Pre-registered variant at 0.45 and 0.20

| Rule | Cost | Trades | /yr | Net expectancy R | t | Blocks positive | DSR | Worst single loss USD | Worst stop USD | Gate |
|---|---:|---:|---:|---:|---:|---|---:|---:|---:|---|
| Current strong-day (baseline) | 0.20 | 148 | 9.3 | 0.2606 | 6.84 | 0.222 / 0.293 / 0.261 (3/3) | 0.9900 | 31.54 | 36.92 | PASS |
| Current strong-day (baseline) | 0.45 | 148 | 9.3 | 0.2347 | 6.16 | 0.193 / 0.255 / 0.244 (3/3) | 0.9981 | 31.79 | 36.92 | PASS |
| Strong-day two-day window + body > 0.2 | 0.20 | 203 | 12.7 | 0.1968 | 5.67 | 0.095 / 0.233 / 0.225 (3/3) | 0.8394 | 31.54 | 36.92 | FAIL |
| Strong-day two-day window + body > 0.2 | 0.45 | 203 | 12.7 | 0.1709 | 4.91 | 0.066 / 0.197 / 0.208 (3/3) | 0.9337 | 31.79 | 36.92 | FAIL |

**Part 1 answer:** `strong-window2-body-0.2` has **203 trades** (12.7/yr), net **0.1709R**, t **4.91**, blocks **3/3**, DSR **0.9337**, worst single loss **$31.79** at 0.45. At 0.20: **203 trades** (12.7/yr), net **0.1968R**, t **5.67**, blocks **3/3**, DSR **0.8394**, worst single loss **$31.54**. Gate at 0.45: **FAIL**; gate at 0.20: **FAIL**.

Against current strong-day at 0.45: **55 extra trades**, net expectancy -0.0638R change, t -1.25 change, DSR -0.0644 change.

## 2. Slices: 2013-2021 and 2022-2025

| Slice | Years | Cost | Trades | /yr | Net expectancy R | t | Blocks positive | Total R |
|---|---:|---:|---:|---:|---:|---:|---|---:|
| 2013-2021 | 9 | 0.20 | 78 | 8.7 | 0.2280 | 4.13 | 0.104 / 0.258 / 0.322 (3/3) | 17.78 |
| 2013-2021 | 9 | 0.45 | 78 | 8.7 | 0.1931 | 3.50 | 0.070 / 0.214 / 0.295 (3/3) | 15.06 |
| 2022-2025 | 4 | 0.20 | 89 | 22.3 | 0.2137 | 4.02 | 0.134 / 0.225 / 0.285 (3/3) | 19.02 |
| 2022-2025 | 4 | 0.45 | 89 | 22.3 | 0.1964 | 3.69 | 0.111 / 0.207 / 0.274 (3/3) | 17.48 |

**Part 2 answer:** at 0.45, 2013-2021 is **0.1931R** (t 3.50, 78 trades) and 2022-2025 is **0.1964R** (t 3.69, 89 trades). 2022-2025 holds **53.7%** of the total R over 2013-2025. At 0.20, 2013-2021 is **0.2280R** (t 4.13, 78 trades) and 2022-2025 is **0.2137R** (t 4.02, 89 trades).

## 3. Portfolio with the drift rule at 0.45

All rows use the demo drift rule: plain everyday drift + live 12% $120 disaster cap, 0.01 lot each, 0.45 USD/oz round-trip cost. The drift cap fired 0 times.

| Strong rule + drift | Total trades/yr | Total USD/yr | Worst single day USD | Max DD daily USD | Max DD trade USD | Daily P&L correlation | Both open days/yr |
|---|---:|---:|---:|---:|---:|---:|---:|
| Current strong-day + drift (Round 17 reference) | 246.3 | 96.58 | -58.91 | -300.98 | -300.98 | 0.249 | 8.7 |
| Body > 0.2 + drift (Round 17 reference) | 249.1 | 101.28 | -58.91 | -319.56 | -319.56 | 0.262 | 11.5 |
| Strong-day window + body > 0.2 + drift (Round 18) | 249.7 | 99.87 | -58.91 | -319.56 | -319.56 | 0.266 | 12.1 |

**Part 3 answer:** Round 18 + drift makes **$99.87/yr**, with worst day **$-58.91**, daily max drawdown **$-319.56**, and daily P&L correlation **0.266**. Versus current strong-day + drift: USD/yr +$3.29, drawdown -$18.58, correlation +0.017. Versus body > 0.2 + drift: USD/yr -$1.41, drawdown +$0.00, correlation +0.004.

## 4. Verdict

- Hard gates at 0.45: trades 203 (PASS), net 0.1709R (PASS), t 4.91 (PASS), blocks 3/3 (PASS), DSR 0.9337 (FAIL).
- **Does it pass every gate?** **NO** at 0.45. At 0.20: **NO**. Fail reasons at 0.45: DSR 0.9337 (needs >= 0.95).
- **Does it beat the current strong-day rule?** **NO**. Criterion: pass every hard gate at 0.45 and have higher net expectancy and higher t than current strong-day. Round 18 net is 0.1709R vs 0.2347R, and t is 4.91 vs 6.16.

**Plain verdict:** FAILS the hard gate at 0.45: DSR 0.9337 (needs >= 0.95). It does not beat current strong-day.

**Single next test if it fails:** Do not tune this combination again. Pre-register a forward-only paper test of the stronger single gate-passing row from Round 17, body > 0.2 alone (194 trades, +0.1863R, t 5.31, DSR 0.9895 at 0.45), while keeping the current strong-day and drift demo rules unchanged.

## Files and checks

- Pre-registration: `scripts/rounds/round18-gold-daily.json`, `scripts/rounds/round18-gold-daily.preregistration.json`
- Script: `scripts/round18-gold-daily.js`
- Results: `research/round18-gold-daily-results.json`
- This report: `docs/round18-gold-daily.md`
- No live rule, demo rule, API route, setting, journal, or sealed hold-out was changed. Nothing was deployed.
