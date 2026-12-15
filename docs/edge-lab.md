# Edge lab — what was tested, and what it showed

Date: 15 December 2026. Code and data: commit `514dee3` plus the research-only
options added for this study. Paper money only.

## The rule of the test

Every cell uses the same walk as the live lab (15m entries, zones, confirmation,
sweep stop, 2R target, 24h expiry, 30-minute cooldown, the live Exness Standard
cost model) and the **unchanged gate**:

- 100 or more trades
- net expectancy **above +0.08R** per trade after modelled costs
- t-stat **2 or more**
- at least **2 of 3** blocks positive (the three chronological thirds of the year)

The gate and its thresholds were not moved. The sealed hold-out run
(2026-12-10 to 2027-01-09) was not read or changed, and no closed trade or
signal-log row was touched. Nothing here passed the gate, so no live rule was
changed. A change would only be kept if it cleared the gate on the unseen
blocks.

Data: XAUUSD and the eight FX pairs use a year of 15m bars from Deriv (the same
series the live lab uses). NASDAQ and BTCUSD use the 60-day Yahoo series the
live lab uses, so their sample is far below 100 and they cannot pass. The
research-only options live in `server/lab.js` and `server/strategies.js` and are
off by default; the stored live verdict still describes the live rule.

## What was tested (one change at a time)

| Test | What changed from the live rule |
|---|---|
| baseline | none — live rule as the lab measures it (1h trend must not point against, break-even at +1R, trail above 1.5R, 2R target) |
| a1 | 1h EMA 20/50 trend must point **with** the signal side (flat or missing is no trade) |
| a2 | 4h EMA 20/50 trend must point **with** the signal side |
| b1 | stop moves to break-even at +1R — **already in the live ladder**; this row is the baseline reading kept for the record |
| b2 | counterfactual only: the break-even step is switched off (trail above 1.5R stays) |
| b3 | bank half the position at +1R (limit, half spread), the rest runs to target with the live ladder |
| c | enter only while the London or New York session is open (the app's session calendar, with DST) |

## Result: 0 of 7 tests passed. 0 of 11 markets passed any test.

Pooled over the 11 markets:

| Test | Markets | Trades | Win rate | Net R/trade | t-stat range | Markets passing |
|---|---:|---:|---:|---:|---|---:|
| Live rule (baseline) | 11 | 1072 | 29.7% | -0.174R | -3.25 to 0.6 | 0 |
| a1: 1h trend must agree | 11 | 1072 | 29.7% | -0.174R | -3.25 to 0.6 | 0 |
| a2: 4h trend must agree | 11 | 1154 | 30.1% | -0.163R | -3.34 to 3.87 | 0 |
| b1: break-even at +1R (already live) | 11 | 1072 | 29.7% | -0.174R | -3.25 to 0.6 | 0 |
| b2: no break-even step (counterfactual) | 11 | 1006 | 35.8% | -0.154R | -2.23 to 0.68 | 0 |
| b3: bank half at +1R | 11 | 1072 | 46.3% | -0.163R | -2.99 to 0.43 | 0 |
| c: London and New York only | 11 | 766 | 31.3% | -0.121R | -2.73 to 1.8 | 0 |

### What this says

- **No test cleared the gate.** No market reached the +0.08R net bar with a
  t-stat of 2 or more and 2 of 3 blocks positive. The best pooled net was the
  session filter at -0.121R per trade; it still lost money on average. On the
  nine full-year markets the highest t-stat in any test was 0.73 (XAUUSD,
  session filter), far below the bar of 2.
- **a1 (1h agreement) is the live rule.** Its rows are identical to baseline:
  after warm-up the trend lookup returns up or down, never flat, so "must not
  point against" already means "must agree with the 1h trend". Adding it as a
  strict filter changed nothing.
- **a2 (4h agreement)** helped some markets (GBPUSD, USDCHF, AUDJPY, AUDUSD) and
  hurt others (USDJPY, USDCAD, EURUSD, XAUUSD, NZDJPY). Pooled net moved from
  -0.174R to -0.163R, still far from the gate, and no market passed.
- **b1 (break-even at +1R) is already live.** The counterfactual without it
  (b2) had a slightly better pooled net (-0.154R vs -0.174R) and a higher win
  rate on 10 of 11 markets, mostly by avoiding scratches at entry. But no market
  passed either way (best XAUUSD +0.081R, t=0.68), so it is not a proven reason
  to remove the break-even step.
- **b3 (bank half at +1R)** raised the win rate on every market (pooled 46.3%
  from 29.7%), but net R per trade barely moved (pooled -0.163R from -0.174R)
  and fell on XAUUSD, EURUSD, USDJPY, NASDAQ and BTCUSD. No market passed.
- **c (London and New York only)** removed the off-session trades and improved
  7 of 11 markets (XAUUSD, BTCUSD, EURUSD, USDJPY, AUDUSD, USDCAD, AUDJPY), but
  the pooled net is still -0.121R and no market passed. It is the most
  promising filter to re-test after an entry change, not a proven change.
- **The big problem is still the entries.** On the nine markets with a full year
  of data, gross expectancy before costs is negative on six (GBPUSD, AUDUSD,
  USDCAD, USDCHF, AUDJPY, NZDJPY) and near zero on USDJPY (+0.001R). A filter
  cannot fix a setup that has no gross edge.

## What I would try next

1. **Test a different entry trigger, not a filter.** The current zone-touch
   entry has no gross edge on the 1h/4h data. A failed-break (sweep) confirm
   or a momentum trigger after the zone holds is the next family to measure.
2. **Test the 4h chart as the entry timeframe** (with its own plan and cost),
   not just a 4h filter on 15m entries.
3. **Keep the session result on watch:** it is the only filter that improved
   several markets, and it removed trades rather than adding them. Re-measure
   it after the entry change, on the same gate.
4. **Do not tune the gate.** Every row here was judged by the existing bar.

## Detail: every market, every test

### Live rule (baseline)

| Market | n | Win rate | Net R/trade | t-stat | Blocks positive | Result |
|---|---:|---:|---:|---:|---|---|
| XAUUSD | 125 | 34.4% | +0.064R | 0.6 | 2/3 (+0.27/-0.05/+0.06) | fail |
| NASDAQ | 2 | 50.0% | +0.078R | 0.07 | 1/3 (n/a/n/a/+0.08) | fail |
| BTCUSD | 28 | 35.7% | +0.034R | 0.15 | 2/3 (-0.40/+0.66/+0.19) | fail |
| EURUSD | 111 | 32.4% | -0.123R | -1.1 | 1/3 (+0.00/-0.17/-0.21) | fail |
| GBPUSD | 122 | 27.0% | -0.232R | -2.28 | 0/3 (-0.41/-0.07/-0.18) | fail |
| USDJPY | 117 | 28.2% | -0.114R | -1.08 | 0/3 (-0.20/-0.04/-0.07) | fail |
| AUDUSD | 116 | 24.1% | -0.320R | -3.25 | 0/3 (-0.12/-0.61/-0.13) | fail |
| USDCAD | 95 | 30.5% | -0.229R | -2.06 | 1/3 (+0.01/-0.65/-0.22) | fail |
| USDCHF | 107 | 26.2% | -0.254R | -2.6 | 0/3 (-0.35/-0.04/-0.38) | fail |
| AUDJPY | 105 | 32.4% | -0.245R | -2.17 | 0/3 (-0.11/-0.20/-0.44) | fail |
| NZDJPY | 144 | 29.9% | -0.196R | -2.16 | 0/3 (-0.20/-0.38/-0.01) | fail |

### a1: 1h trend must agree

| Market | n | Win rate | Net R/trade | t-stat | Blocks positive | Result |
|---|---:|---:|---:|---:|---|---|
| XAUUSD | 125 | 34.4% | +0.064R | 0.6 | 2/3 (+0.27/-0.05/+0.06) | fail |
| NASDAQ | 2 | 50.0% | +0.078R | 0.07 | 1/3 (n/a/n/a/+0.08) | fail |
| BTCUSD | 28 | 35.7% | +0.034R | 0.15 | 2/3 (-0.40/+0.66/+0.19) | fail |
| EURUSD | 111 | 32.4% | -0.123R | -1.1 | 1/3 (+0.00/-0.17/-0.21) | fail |
| GBPUSD | 122 | 27.0% | -0.232R | -2.28 | 0/3 (-0.41/-0.07/-0.18) | fail |
| USDJPY | 117 | 28.2% | -0.114R | -1.08 | 0/3 (-0.20/-0.04/-0.07) | fail |
| AUDUSD | 116 | 24.1% | -0.320R | -3.25 | 0/3 (-0.12/-0.61/-0.13) | fail |
| USDCAD | 95 | 30.5% | -0.229R | -2.06 | 1/3 (+0.01/-0.65/-0.22) | fail |
| USDCHF | 107 | 26.2% | -0.254R | -2.6 | 0/3 (-0.35/-0.04/-0.38) | fail |
| AUDJPY | 105 | 32.4% | -0.245R | -2.17 | 0/3 (-0.11/-0.20/-0.44) | fail |
| NZDJPY | 144 | 29.9% | -0.196R | -2.16 | 0/3 (-0.20/-0.38/-0.01) | fail |

### a2: 4h trend must agree

| Market | n | Win rate | Net R/trade | t-stat | Blocks positive | Result |
|---|---:|---:|---:|---:|---|---|
| XAUUSD | 127 | 34.6% | +0.039R | 0.36 | 1/3 (-0.40/-0.02/+0.27) | fail |
| NASDAQ | 2 | 100.0% | +1.579R | 3.87 | 1/3 (n/a/n/a/+1.58) | fail |
| BTCUSD | 28 | 50.0% | +0.333R | 1.37 | 2/3 (-0.14/+0.75/+0.20) | fail |
| EURUSD | 127 | 30.7% | -0.146R | -1.44 | 1/3 (-0.22/+0.06/-0.29) | fail |
| GBPUSD | 129 | 30.2% | -0.160R | -1.54 | 0/3 (-0.09/-0.13/-0.28) | fail |
| USDJPY | 126 | 26.2% | -0.230R | -2.34 | 0/3 (-0.49/-0.02/-0.17) | fail |
| AUDUSD | 122 | 23.8% | -0.301R | -3.24 | 0/3 (-0.30/-0.43/-0.12) | fail |
| USDCAD | 121 | 25.6% | -0.321R | -3.34 | 0/3 (-0.20/-0.36/-0.51) | fail |
| USDCHF | 109 | 31.2% | -0.156R | -1.43 | 1/3 (+0.01/-0.16/-0.31) | fail |
| AUDJPY | 118 | 33.1% | -0.122R | -1.14 | 1/3 (+0.10/-0.32/-0.15) | fail |
| NZDJPY | 145 | 30.3% | -0.212R | -2.28 | 0/3 (-0.14/-0.52/-0.01) | fail |

### b1: break-even at +1R (already live)

| Market | n | Win rate | Net R/trade | t-stat | Blocks positive | Result |
|---|---:|---:|---:|---:|---|---|
| XAUUSD | 125 | 34.4% | +0.064R | 0.6 | 2/3 (+0.27/-0.05/+0.06) | fail |
| NASDAQ | 2 | 50.0% | +0.078R | 0.07 | 1/3 (n/a/n/a/+0.08) | fail |
| BTCUSD | 28 | 35.7% | +0.034R | 0.15 | 2/3 (-0.40/+0.66/+0.19) | fail |
| EURUSD | 111 | 32.4% | -0.123R | -1.1 | 1/3 (+0.00/-0.17/-0.21) | fail |
| GBPUSD | 122 | 27.0% | -0.232R | -2.28 | 0/3 (-0.41/-0.07/-0.18) | fail |
| USDJPY | 117 | 28.2% | -0.114R | -1.08 | 0/3 (-0.20/-0.04/-0.07) | fail |
| AUDUSD | 116 | 24.1% | -0.320R | -3.25 | 0/3 (-0.12/-0.61/-0.13) | fail |
| USDCAD | 95 | 30.5% | -0.229R | -2.06 | 1/3 (+0.01/-0.65/-0.22) | fail |
| USDCHF | 107 | 26.2% | -0.254R | -2.6 | 0/3 (-0.35/-0.04/-0.38) | fail |
| AUDJPY | 105 | 32.4% | -0.245R | -2.17 | 0/3 (-0.11/-0.20/-0.44) | fail |
| NZDJPY | 144 | 29.9% | -0.196R | -2.16 | 0/3 (-0.20/-0.38/-0.01) | fail |

### b2: no break-even step (counterfactual)

| Market | n | Win rate | Net R/trade | t-stat | Blocks positive | Result |
|---|---:|---:|---:|---:|---|---|
| XAUUSD | 117 | 41.0% | +0.081R | 0.68 | 2/3 (+0.19/-0.01/+0.10) | fail |
| NASDAQ | 2 | 50.0% | +0.078R | 0.07 | 1/3 (n/a/n/a/+0.08) | fail |
| BTCUSD | 26 | 38.5% | +0.019R | 0.07 | 2/3 (-0.60/+0.66/+0.31) | fail |
| EURUSD | 106 | 36.8% | -0.118R | -0.97 | 1/3 (+0.05/-0.14/-0.25) | fail |
| GBPUSD | 118 | 33.1% | -0.206R | -1.82 | 0/3 (-0.47/-0.05/-0.04) | fail |
| USDJPY | 113 | 33.6% | -0.077R | -0.67 | 0/3 (-0.17/-0.02/-0.01) | fail |
| AUDUSD | 106 | 32.1% | -0.264R | -2.23 | 0/3 (-0.07/-0.56/-0.03) | fail |
| USDCAD | 89 | 36.0% | -0.210R | -1.66 | 1/3 (+0.11/-0.66/-0.29) | fail |
| USDCHF | 97 | 37.1% | -0.173R | -1.48 | 1/3 (-0.33/+0.13/-0.35) | fail |
| AUDJPY | 101 | 35.6% | -0.260R | -2.11 | 0/3 (-0.07/-0.13/-0.58) | fail |
| NZDJPY | 131 | 35.9% | -0.226R | -2.17 | 1/3 (-0.26/-0.43/+0.02) | fail |

### b3: bank half at +1R

| Market | n | Win rate | Net R/trade | t-stat | Blocks positive | Result |
|---|---:|---:|---:|---:|---|---|
| XAUUSD | 125 | 50.4% | +0.041R | 0.43 | 2/3 (+0.14/-0.07/+0.08) | fail |
| NASDAQ | 2 | 50.0% | +0.034R | 0.03 | 1/3 (n/a/n/a/+0.03) | fail |
| BTCUSD | 28 | 50.0% | +0.011R | 0.06 | 2/3 (-0.32/+0.44/+0.17) | fail |
| EURUSD | 111 | 45.0% | -0.144R | -1.43 | 1/3 (+0.02/-0.22/-0.24) | fail |
| GBPUSD | 122 | 43.4% | -0.224R | -2.42 | 0/3 (-0.35/-0.10/-0.20) | fail |
| USDJPY | 117 | 41.0% | -0.138R | -1.47 | 0/3 (-0.22/-0.03/-0.13) | fail |
| AUDUSD | 116 | 44.0% | -0.275R | -2.99 | 0/3 (-0.10/-0.51/-0.14) | fail |
| USDCAD | 95 | 46.3% | -0.205R | -2 | 1/3 (+0.03/-0.61/-0.21) | fail |
| USDCHF | 107 | 48.6% | -0.188R | -2.06 | 0/3 (-0.29/-0.03/-0.24) | fail |
| AUDJPY | 105 | 44.8% | -0.251R | -2.44 | 0/3 (-0.13/-0.23/-0.41) | fail |
| NZDJPY | 144 | 50.7% | -0.157R | -1.88 | 1/3 (-0.12/-0.37/+0.01) | fail |

### c: London and New York only

| Market | n | Win rate | Net R/trade | t-stat | Blocks positive | Result |
|---|---:|---:|---:|---:|---|---|
| XAUUSD | 89 | 34.8% | +0.093R | 0.73 | 3/3 (+0.38/+0.02/+0.02) | fail |
| NASDAQ | 2 | 50.0% | +0.078R | 0.07 | 1/3 (n/a/n/a/+0.08) | fail |
| BTCUSD | 21 | 52.4% | +0.477R | 1.8 | 2/3 (-0.30/+1.08/+0.76) | fail |
| EURUSD | 86 | 33.7% | -0.049R | -0.37 | 1/3 (+0.12/-0.16/-0.10) | fail |
| GBPUSD | 98 | 27.6% | -0.239R | -2.15 | 0/3 (-0.40/-0.09/-0.18) | fail |
| USDJPY | 72 | 29.2% | -0.069R | -0.53 | 0/3 (-0.09/-0.03/-0.09) | fail |
| AUDUSD | 82 | 29.3% | -0.235R | -1.91 | 0/3 (-0.06/-0.59/-0.00) | fail |
| USDCAD | 78 | 33.3% | -0.159R | -1.32 | 1/3 (-0.06/-0.56/+0.14) | fail |
| USDCHF | 94 | 24.5% | -0.279R | -2.73 | 0/3 (-0.37/-0.00/-0.51) | fail |
| AUDJPY | 68 | 36.8% | -0.037R | -0.27 | 0/3 (-0.01/-0.01/-0.10) | fail |
| NZDJPY | 76 | 28.9% | -0.235R | -1.83 | 0/3 (-0.34/-0.20/-0.14) | fail |
