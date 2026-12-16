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


---

# Round 2 — entry tests (15 December 2026, later)

The pause from commit `514dee3` stays live. The gate was not moved: above
+0.08R net, t-stat 2 or more, 2 of 3 blocks positive, 100 or more trades. The
sealed hold-out was not read or changed; no closed trade or signal-log row was
touched. Data is the same as round 1: a year of 15m bars from Deriv for XAUUSD
and the eight FX pairs, and the 60-day Yahoo series for NASDAQ and BTCUSD.

## What changed (one entry change at a time)

| Test | What changed from the live rule |
|---|---|
| e1 | sweep / failed-break: the zone must have been pierced on the stop side in the last **1 bar** and price closes back inside it |
| e2 | same sweep, allowed within the last **2 bars** |
| e3 | entries from the **4h** zone and 4h bars instead of 15m (same live rule, other timeframe, still 24h expiry) |
| e4 | 15m entry only when the entry price sits inside a closed **4h zone of the same kind** (demand for BUY, supply for SELL) |
| e5 | resting **limit at the zone's far edge** (zone.low for a demand buy, zone.high for a supply sell) instead of a market entry; fill must come on a later bar; stop unchanged, target 2R from the fill; entry pays no half spread and no slippage, exit pays the same cost tables |
| f | e5 (the best entry variant by net R/trade) **plus** the London/New York session filter |

The research-only switches are in `server/lab.js` and `server/strategies.js`,
off by default. `runFor` never passes them, so the stored live verdict still
describes the live rule.

## Result: 0 of 7 tests passed. 0 of 11 markets passed any test.

Pooled over the 11 markets:

| Test | Trades | Win rate | Net R/trade | Gross R/trade | t-stat range | Markets passing |
|---|---:|---:|---:|---:|---|---:|
| Round 3 baseline (live rule) | 1079 | 29.6% | -0.177R | -0.022R | -3.35 to 0.6 | 0 |
| e1: sweep and close back inside, 1-bar | 314 | 30.2% | -0.233R | -0.056R | -2.38 to 0.61 | 0 |
| e2: sweep and close back inside, 2-bar | 407 | 31.7% | -0.191R | -0.011R | -3.16 to 0.59 | 0 |
| e3: 4h entry timeframe | 315 | 5.4% | -0.118R | -0.104R | -3.43 to 0.87 | 0 |
| e4: 15m entry inside a 4h zone of the same kind | 89 | 32.6% | -0.155R | +0.005R | -45.6 to 0.9 | 0 |
| e5: limit at the zone edge | 843 | 35.1% | -0.071R | +0.144R | -1.77 to 0.45 | 0 |
| f: limit at the zone edge + London/New York only | 593 | 35.7% | -0.049R | +0.149R | -1.6 to 0.62 | 0 |

### What this says

- **Sweep confirmation (e1, e2) made things worse.** It removed 60-70% of the
  trades and the remaining trades lost more per trade than baseline
  (-0.233R and -0.191R vs -0.177R). Gross expectancy stayed negative.
- **4h entry (e3) does not work on the 24h expiry.** Only 315 trades in two
  years, a 5.4% win rate, and -0.118R net. The 2R target is rarely reached on
  4h bars inside 24 hours. Gross is negative (-0.104R).
- **15m entries inside a 4h zone (e4)** cut the sample to 89 trades and still
  lost after costs (-0.155R net), although gross was about flat (+0.005R).
  Too few trades to judge and no market passed.
- **e5 limit at the zone edge is the best entry result so far.** Pooled net
  moved from -0.177R to **-0.071R**, and gross expectancy turned **positive
  (+0.144R)** — the first variant here with a positive gross edge. Win rate
  rose to 35.1%. No market passed the gate: the best were XAUUSD +0.014R
  (t=0.10), GBPUSD +0.005R (t=0.04), USDCHF 0.000R, BTCUSD +0.126R on 21
  trades. The catch: the far-edge limit shrinks the stop distance, so costs in
  R rose from 0.156R to **0.215R** per trade even though the entry itself pays
  less spread and no slippage.
- **Session filter on top of e5 (f)** moved pooled net to -0.049R (gross
  +0.149R, cost 0.198R) but still failed every market. Best: XAUUSD +0.046R
  (t=0.25), NZDJPY +0.059R (t=0.37) on 61 trades. Adding the session filter
  does not rescue the entry.

### Costs or gross edge?

**Costs are still the main problem, but the entry now has a small positive
gross edge.** On the round 2 baseline (-0.174R net per trade) costs are about
**0.155R** and the gross edge is **-0.019R**. With the e5 limit entry, costs
are 0.215R and gross is +0.144R: the entry now adds a little before costs, but
the broker's cost is about three times the gross edge and still drags the net
below the gate.

### Best single next idea

**Test a limit at the zone midpoint (or near edge) instead of the far edge.**
Reason: the far-edge limit is the only entry that made gross positive, but it
also cut the stop distance and pushed cost from 0.156R to 0.215R per trade.
A midpoint limit should keep most of the better fill (no entry spread or
slippage) while keeping the risk unit and target larger, so cost as a share of
R falls back toward 0.15R. That is the one change with a clear path from
-0.071R to above +0.08R. Test it on the same gate, then re-test the session
filter on it only if it passes.

## Detail: every market, every test

### Round 3 baseline (live rule)

| Market | n | Win rate | Net R/trade | Gross R/trade | t-stat | Blocks positive | Result |
|---|---:|---:|---:|---:|---:|---|---|
| XAUUSD | 125 | 34.4% | +0.064R | +0.090R | 0.6 | 2/3 (+0.27/-0.05/+0.06) | fail |
| NASDAQ | 2 | 50.0% | +0.078R | +0.088R | 0.07 | 1/3 (n/a/n/a/+0.08) | fail |
| BTCUSD | 28 | 35.7% | +0.034R | +0.121R | 0.15 | 2/3 (-0.40/+0.66/+0.19) | fail |
| EURUSD | 111 | 32.4% | -0.123R | +0.028R | -1.1 | 1/3 (+0.00/-0.17/-0.21) | fail |
| GBPUSD | 123 | 26.8% | -0.231R | -0.090R | -2.29 | 0/3 (-0.41/-0.07/-0.18) | fail |
| USDJPY | 118 | 28.8% | -0.111R | +0.005R | -1.05 | 0/3 (-0.19/-0.04/-0.07) | fail |
| AUDUSD | 117 | 23.9% | -0.328R | -0.125R | -3.35 | 0/3 (-0.15/-0.61/-0.13) | fail |
| USDCAD | 98 | 29.6% | -0.250R | -0.053R | -2.31 | 0/3 (-0.02/-0.67/-0.22) | fail |
| USDCHF | 107 | 26.2% | -0.254R | -0.042R | -2.6 | 0/3 (-0.35/-0.04/-0.38) | fail |
| AUDJPY | 105 | 32.4% | -0.245R | -0.047R | -2.17 | 0/3 (-0.11/-0.20/-0.44) | fail |
| NZDJPY | 145 | 29.7% | -0.204R | -0.011R | -2.25 | 0/3 (-0.22/-0.38/-0.01) | fail |

### e1: sweep and close back inside, 1-bar

| Market | n | Win rate | Net R/trade | Gross R/trade | t-stat | Blocks positive | Result |
|---|---:|---:|---:|---:|---:|---|---|
| XAUUSD | 37 | 29.7% | -0.055R | -0.027R | -0.27 | 1/3 (+0.33/-0.20/-0.09) | fail |
| NASDAQ | 0 | n/a | n/a | n/a | n/a | 0/3 (n/a/n/a/n/a) | fail |
| BTCUSD | 14 | 42.9% | +0.194R | +0.293R | 0.61 | 2/3 (-0.23/+0.59/+0.63) | fail |
| EURUSD | 40 | 32.5% | -0.237R | -0.028R | -1.19 | 1/3 (+0.09/-0.56/-0.29) | fail |
| GBPUSD | 43 | 25.6% | -0.317R | -0.164R | -1.86 | 0/3 (-0.38/-0.33/-0.05) | fail |
| USDJPY | 25 | 28.0% | -0.253R | -0.102R | -1.05 | 1/3 (-0.90/+0.30/-0.04) | fail |
| AUDUSD | 28 | 32.1% | -0.270R | -0.051R | -1.21 | 1/3 (+0.23/-0.82/-0.20) | fail |
| USDCAD | 28 | 32.1% | -0.249R | -0.038R | -1.24 | 1/3 (+0.26/-0.88/-0.56) | fail |
| USDCHF | 28 | 35.7% | -0.283R | -0.058R | -1.38 | 0/3 (-0.34/-0.11/-0.40) | fail |
| AUDJPY | 33 | 24.2% | -0.459R | -0.228R | -2.38 | 0/3 (-0.09/-0.94/-0.60) | fail |
| NZDJPY | 38 | 28.9% | -0.176R | +0.041R | -0.97 | 1/3 (-0.16/-0.31/+0.01) | fail |

### e2: sweep and close back inside, 2-bar

| Market | n | Win rate | Net R/trade | Gross R/trade | t-stat | Blocks positive | Result |
|---|---:|---:|---:|---:|---:|---|---|
| XAUUSD | 46 | 32.6% | +0.037R | +0.066R | 0.2 | 1/3 (+0.38/-0.12/-0.02) | fail |
| NASDAQ | 1 | 100.0% | +1.171R | +1.176R | n/a | 1/3 (n/a/n/a/+1.17) | fail |
| BTCUSD | 15 | 40.0% | +0.177R | +0.273R | 0.59 | 2/3 (-0.20/+0.59/+0.63) | fail |
| EURUSD | 48 | 35.4% | -0.144R | +0.061R | -0.77 | 1/3 (+0.18/-0.46/-0.14) | fail |
| GBPUSD | 48 | 27.1% | -0.304R | -0.145R | -1.84 | 1/3 (-0.40/-0.33/+0.05) | fail |
| USDJPY | 39 | 33.3% | -0.189R | -0.040R | -1.04 | 1/3 (-0.47/+0.05/-0.07) | fail |
| AUDUSD | 41 | 29.3% | -0.316R | -0.085R | -1.82 | 0/3 (-0.01/-0.70/-0.02) | fail |
| USDCAD | 35 | 34.3% | -0.168R | +0.036R | -0.92 | 1/3 (+0.18/-0.57/-0.39) | fail |
| USDCHF | 40 | 35.0% | -0.140R | +0.097R | -0.78 | 1/3 (-0.21/+0.13/-0.50) | fail |
| AUDJPY | 44 | 20.5% | -0.506R | -0.283R | -3.16 | 0/3 (-0.04/-0.86/-0.86) | fail |
| NZDJPY | 50 | 34.0% | -0.150R | +0.074R | -0.95 | 1/3 (-0.26/-0.17/+0.11) | fail |

### e3: 4h entry timeframe

| Market | n | Win rate | Net R/trade | Gross R/trade | t-stat | Blocks positive | Result |
|---|---:|---:|---:|---:|---:|---|---|
| XAUUSD | 23 | 0.0% | -0.351R | -0.348R | -3.43 | 0/3 (-0.39/-0.20/-0.40) | fail |
| NASDAQ | 19 | 0.0% | -0.218R | -0.214R | -2.27 | 0/3 (-0.24/-0.23/+0.00) | fail |
| BTCUSD | 70 | 4.3% | -0.145R | -0.138R | -2.26 | 0/3 (-0.16/-0.10/-0.22) | fail |
| EURUSD | 26 | 3.8% | -0.085R | -0.075R | -1.07 | 0/3 (-0.35/-0.01/-0.00) | fail |
| GBPUSD | 22 | 13.6% | +0.064R | +0.091R | 0.35 | 2/3 (+0.24/-0.14/+0.11) | fail |
| USDJPY | 32 | 15.6% | +0.084R | +0.102R | 0.87 | 3/3 (+0.06/+0.07/+0.12) | fail |
| AUDUSD | 20 | 5.0% | -0.134R | -0.108R | -1.15 | 0/3 (-0.03/-0.14/-0.17) | fail |
| USDCAD | 19 | 10.5% | -0.203R | -0.167R | -1.15 | 1/3 (-0.40/+0.32/-0.37) | fail |
| USDCHF | 15 | 0.0% | -0.366R | -0.333R | -2.64 | 0/3 (-0.27/-0.45/-0.36) | fail |
| AUDJPY | 48 | 2.1% | -0.048R | -0.042R | -0.81 | 1/3 (+0.02/-0.14/-0.41) | fail |
| NZDJPY | 21 | 4.8% | -0.110R | -0.097R | -1.14 | 1/3 (-0.27/+0.09/-0.35) | fail |

### e4: 15m entry inside a 4h zone of the same kind

| Market | n | Win rate | Net R/trade | Gross R/trade | t-stat | Blocks positive | Result |
|---|---:|---:|---:|---:|---:|---|---|
| XAUUSD | 4 | 25.0% | -0.274R | -0.249R | -0.57 | 0/3 (n/a/n/a/-0.27) | fail |
| NASDAQ | 0 | n/a | n/a | n/a | n/a | 0/3 (n/a/n/a/n/a) | fail |
| BTCUSD | 3 | 0.0% | -1.084R | -1.003R | -45.6 | 0/3 (-1.08/n/a/n/a) | fail |
| EURUSD | 10 | 50.0% | +0.265R | +0.374R | 0.9 | 2/3 (+0.40/-0.10/+0.23) | fail |
| GBPUSD | 4 | 50.0% | +0.144R | +0.341R | 0.27 | 1/3 (n/a/+0.23/-0.10) | fail |
| USDJPY | 9 | 22.2% | -0.188R | -0.111R | -0.44 | 1/3 (-0.08/+0.28/-1.09) | fail |
| AUDUSD | 10 | 40.0% | +0.157R | +0.310R | 0.45 | 2/3 (+0.18/-0.31/+0.32) | fail |
| USDCAD | 8 | 25.0% | -0.430R | -0.248R | -1.02 | 0/3 (-0.32/-1.19/n/a) | fail |
| USDCHF | 6 | 16.7% | -0.369R | -0.167R | -0.79 | 0/3 (-0.19/-1.27/-0.17) | fail |
| AUDJPY | 18 | 38.9% | -0.192R | +0.032R | -0.67 | 1/3 (-0.33/-0.31/+1.90) | fail |
| NZDJPY | 17 | 29.4% | -0.203R | -0.018R | -0.8 | 0/3 (-0.05/-1.29/-0.52) | fail |

### e5: limit at the zone edge

| Market | n | Win rate | Net R/trade | Gross R/trade | t-stat | Blocks positive | Result |
|---|---:|---:|---:|---:|---:|---|---|
| XAUUSD | 97 | 36.1% | +0.014R | +0.050R | 0.1 | 2/3 (-0.24/+0.04/+0.10) | fail |
| NASDAQ | 1 | 0.0% | -1.023R | -1.000R | n/a | 0/3 (n/a/n/a/-1.02) | fail |
| BTCUSD | 21 | 42.9% | +0.126R | +0.210R | 0.45 | 2/3 (-0.24/+0.42/+0.48) | fail |
| EURUSD | 87 | 37.9% | -0.009R | +0.211R | -0.06 | 1/3 (-0.00/-0.04/+0.02) | fail |
| GBPUSD | 104 | 38.5% | +0.005R | +0.176R | 0.04 | 2/3 (-0.12/+0.07/+0.13) | fail |
| USDJPY | 88 | 30.7% | -0.145R | +0.040R | -1.12 | 0/3 (-0.10/-0.15/-0.20) | fail |
| AUDUSD | 90 | 35.6% | -0.061R | +0.234R | -0.44 | 1/3 (-0.07/+0.05/-0.28) | fail |
| USDCAD | 82 | 35.4% | -0.119R | +0.164R | -0.87 | 1/3 (+0.20/-0.60/-0.15) | fail |
| USDCHF | 79 | 38.0% | +0.000R | +0.290R | 0 | 1/3 (-0.04/-0.02/+0.06) | fail |
| AUDJPY | 86 | 27.9% | -0.245R | -0.001R | -1.77 | 0/3 (-0.25/-0.02/-0.44) | fail |
| NZDJPY | 108 | 34.3% | -0.127R | +0.144R | -1.09 | 1/3 (-0.18/+0.03/-0.25) | fail |

### f: limit at the zone edge + London/New York only

| Market | n | Win rate | Net R/trade | Gross R/trade | t-stat | Blocks positive | Result |
|---|---:|---:|---:|---:|---:|---|---|
| XAUUSD | 69 | 39.1% | +0.046R | +0.080R | 0.25 | 2/3 (-0.31/+0.20/+0.06) | fail |
| NASDAQ | 1 | 0.0% | -1.023R | -1.000R | n/a | 0/3 (n/a/n/a/-1.02) | fail |
| BTCUSD | 14 | 42.9% | +0.225R | +0.319R | 0.62 | 1/3 (-0.06/-0.09/+0.75) | fail |
| EURUSD | 63 | 31.7% | -0.165R | +0.023R | -0.89 | 0/3 (-0.24/-0.08/-0.21) | fail |
| GBPUSD | 85 | 37.6% | -0.014R | +0.136R | -0.11 | 2/3 (-0.13/+0.14/+0.02) | fail |
| USDJPY | 53 | 34.0% | -0.023R | +0.134R | -0.13 | 2/3 (+0.02/-0.14/+0.01) | fail |
| AUDUSD | 66 | 36.4% | -0.009R | +0.263R | -0.06 | 1/3 (+0.04/-0.00/-0.10) | fail |
| USDCAD | 63 | 33.3% | -0.171R | +0.104R | -1.1 | 1/3 (+0.11/-0.66/-0.10) | fail |
| USDCHF | 66 | 37.9% | +0.019R | +0.283R | 0.13 | 2/3 (+0.01/-0.12/+0.15) | fail |
| AUDJPY | 52 | 28.8% | -0.285R | -0.052R | -1.6 | 0/3 (-0.06/-0.56/-0.30) | fail |
| NZDJPY | 61 | 39.3% | +0.059R | +0.321R | 0.37 | 1/3 (-0.05/+0.51/-0.20) | fail |


# Round 3 — limit depth, wider stop and Exness Raw Spread costs (16 December 2026)

The pause from commit `514dee3` stays live. The gate was not moved: above +0.08R net per trade, t-stat 2 or more, 2 of 3 blocks positive, 100 or more trades. No closed trade, signal-log row or sealed hold-out (2026-12-10 to 2027-01-09) was read or changed. Paper money only. Data is the same as Round 2: a year of 15m bars from Deriv for XAUUSD and the eight FX pairs, and the 60-day Yahoo series for NASDAQ and BTCUSD. Cost R/trade is gross R/trade minus net R/trade: the spread, slippage and commission the walk actually charged.

## What changed (one change at a time)

| Test | What changed from the live rule |
|---|---|
| baseline | live rule re-run on the same data (market entry, live stop, 2R target, 24h expiry) |
| e5 | limit at the zone's far edge (zone.low for demand BUY, zone.high for supply SELL), carried over from Round 2 |
| f1 | limit **25% into the zone from the far edge** (zone.low + 25% of zone width for BUY, zone.high - 25% for SELL); needs a real pullback (BUY limit below signal price, SELL above); stop unchanged; target 2R from the fill |
| f2 | limit at the **zone midpoint** (50% in from the far edge); other rules as f1 |
| f5 | **best limit from step 1 (e5, far edge) plus a wider stop**: stop beyond the zone's far side, zone.low - 1.5×ATR(14) for BUY or zone.high + 1.5×ATR(14) for SELL; target 2R from the fill |
| g1 | f5 costed on **Exness Standard** (published average spread, no commission) |
| g2 | f5 costed on **JustMarkets Standard** (published average spread, no commission; markets JustMarkets does not publish use the worst published figure, as in the broker table) |
| g3 | f5 costed on **Exness Raw Spread** (raw spread plus round-turn commission, table below) |

The research-only switches are in `server/lab.js` and `scripts/edge-lab.js`, off by default. `runFor` never passes them, so the stored live verdict and the live cost tables are unchanged. A limit fill pays no entry half-spread and no entry slippage; the exit pays the same cost table as the live rule.

## Step 1 — limit depth: far edge vs 25% in vs midpoint

Pooled over the 11 markets:

| Test | Trades | Win rate | Gross R/trade | Cost R/trade | Net R/trade | t-stat range | Markets passing |
|---|---:|---:|---:|---:|---:|---|---:|
| Baseline (live rule) | 1078 | 29.6% | -0.020R | +0.156R | -0.176R | -3.35 to +0.60 | 0 |
| e5: limit at far edge | 843 | 35.1% | +0.144R | +0.215R | -0.071R | -1.77 to +0.65 | 0 |
| f1: limit 25% into zone from far edge | 938 | 29.1% | -0.003R | +0.127R | -0.129R | -3.05 to +0.83 | 0 |
| f2: limit at zone midpoint | 903 | 29.8% | -0.010R | +0.097R | -0.107R | -2.47 to +0.40 | 0 |

- **Cost fell as asked, but the gross edge fell with it.** Cost per trade went from 0.215R (far edge) to 0.127R (25% in) and 0.097R (midpoint), back below 0.15R in the two new tests. But gross R/trade went from +0.144R to -0.003R and -0.010R: moving the limit deeper into the zone makes the stop distance and the 2R target larger, and the win rate fell from 35.1% to 29.1% and 29.8%.
- **Nothing passed the gate; 0 of 11 markets passed any variant.** The best limit variant is still the far edge (e5, net -0.071R). The 25%-in test did produce the best single market of the three (USDCAD +0.030R, t=0.25 on 89 trades) and the midpoint was best on AUDJPY (+0.015R, t=0.13, 93 trades), but neither is near the gate.

## Step 2 — best limit (far-edge) with a wider stop

Pooled over the 11 markets:

| Test | Trades | Win rate | Gross R/trade | Cost R/trade | Net R/trade | t-stat range | Markets passing |
|---|---:|---:|---:|---:|---:|---|---:|
| f5: far-edge limit + stop 1.5 ATR beyond zone far side | 811 | 33.2% | +0.081R | +0.101R | -0.019R | -1.97 to +1.57 | 0 |
| e5: far-edge limit, live stop (for comparison) | 843 | 35.1% | +0.144R | +0.215R | -0.071R | -1.77 to +0.65 | 0 |

- **The wider stop halved the cost again and brought the best net close to flat.** Cost fell from 0.215R (e5) to 0.101R (f5, live model), gross fell from +0.144R to +0.081R, and pooled net improved from -0.071R to -0.019R.
- **Still 0 of 11 markets passed the gate.** The near misses: XAUUSD +0.193R net (90 trades, t=1.57, 2/3 blocks), GBPUSD +0.101R (102 trades, t=0.88, 3/3 blocks), BTCUSD +0.263R (22 trades, t=1.15), AUDJPY +0.024R (82 trades, t=0.18). XAUUSD fails on sample size (90 < 100) and t-stat (1.57 < 2); GBPUSD has the sample but not the t-stat. No market cleared all four gate bars.

## Step 3 — cost of the best variant (f5) on Exness Standard, JustMarkets Standard and Exness Raw Spread

### Exness Raw Spread numbers used

Spreads are typical measured Exness Raw Spread quotes (TR-MATE real-account average for 11-12 December 2026 for EURUSD, GBPUSD, USDJPY, XAUUSD, BTCUSD and USTEC/NASDAQ; TLG 1 December 2026 Exness Raw Spread average for AUDUSD, USDCAD, USDCHF, AUDJPY and NZDJPY). Commission is the Exness Raw Spread rate: USD 2.50 per side (USD 5.00 round turn) for EURUSD, GBPUSD, USDJPY and AUDUSD, USD 3.50 per side (USD 7.00 round turn) for the other FX pairs and gold, USD 4.00 round turn for BTCUSD and USD 0.63 for USTEC/NASDAQ. Pips use the app's pip size (0.0001 on non-JPY FX, 0.01 on JPY pairs and gold, 0.01 on BTCUSD; index spread in points).

| Market | Raw spread | Commission (round turn) | Total cost per lot | In pips |
|---|---:|---:|---:|---:|
| XAUUSD | 0.069 USD/oz | USD 7.00 | USD 13.90 | 13.9 pips (6.9 + 7.0) |
| EURUSD | 0.04 pips | USD 5.00 | USD 5.40 | 0.54 pips (0.04 + 0.50) |
| GBPUSD | 0.14 pips | USD 5.00 | USD 6.40 | 0.64 pips (0.14 + 0.50) |
| USDJPY | 0.05 pips | USD 5.00 | USD 5.33 | 0.82 pips (0.05 + 0.77) |
| AUDUSD | 0.20 pips | USD 5.00 | USD 7.00 | 0.70 pips (0.20 + 0.50) |
| USDCAD | 0.30 pips | USD 7.00 | USD 9.15 | 1.27 pips (0.30 + 0.97) |
| USDCHF | 0.20 pips | USD 7.00 | USD 9.27 | 0.82 pips (0.20 + 0.62) |
| AUDJPY | 0.40 pips | USD 7.00 | USD 9.60 | 1.48 pips (0.40 + 1.08) |
| NZDJPY | 0.80 pips | USD 7.00 | USD 12.20 | 1.88 pips (0.80 + 1.08) |
| BTCUSD | 1.01 USD | USD 4.00 | USD 5.01 | USD 5.01 (points: 101 + 400) |
| NASDAQ | 0.04 pts | USD 0.63 | USD 0.67 | 0.04 pts + USD 0.63 |

Commission in pips uses the value per pip per lot: USD 10 for EURUSD/GBPUSD/AUDUSD, USD 6.50 for USDJPY/AUDJPY/NZDJPY, USD 7.20 for USDCAD, USD 11.30 for USDCHF, USD 1.00 for gold. For AUDUSD the USD 5.00 round turn uses Exness's published USD 2.50 per side (30 September 2026); TLG's 1 December table lists the general USD 3.50 per side.

### Pooled result on each account

| Account (f5 best variant) | Trades | Win rate | Gross R/trade | Cost R/trade | Net R/trade | t-stat range | Markets passing |
|---|---:|---:|---:|---:|---:|---|---:|
| Exness Standard | 808 | 33.2% | +0.081R | +0.078R | +0.002R | -1.83 to +1.71 | 0 |
| JustMarkets Standard | 808 | 33.2% | +0.081R | +0.081R | -0.001R | -1.97 to +1.68 | 0 |
| Exness Raw Spread | 808 | 33.2% | +0.081R | +0.082R | -0.002R | -1.87 to +1.73 | 0 |

Step 3 re-ran f5 with the three account cost tables. The sample is 808 trades versus 811 in step 2 because the live candle feed added new bars between runs; the conclusion is unchanged.

- **The Raw Spread account does not cut cost per trade enough to clear the gate — in fact it does not cut pooled cost at all.** Cost is 0.078R on Exness Standard, 0.081R on JustMarkets Standard and 0.082R on Exness Raw Spread; net is +0.002R, -0.001R and -0.002R. Raw cuts cost on XAUUSD (0.011R to 0.009R), GBPUSD (0.061R to 0.054R), USDCHF (0.103R to 0.089R), EURUSD (0.068R to 0.065R) and NZDJPY (0.157R to 0.155R), but costs more on AUDJPY (0.062R to 0.114R), USDCAD (0.119R to 0.131R) and USDJPY (0.062R to 0.065R). The reason is the limit entry already pays no entry half-spread: on Standard it pays only the exit half-spread and stop slippage, while Raw charges the full round-turn commission on every trade.
- **Best raw-account figures still fail the gate:** XAUUSD +0.215R net on 88 trades (t=1.73; fails 100 trades and t>=2), GBPUSD +0.132R on 102 trades (t=1.17, 3/3 blocks; fails t>=2), BTCUSD +0.293R on 22 trades (fails 100 trades and t>=2). No market clears the gate on any of the three accounts.

## What this says

**The 15m zone strategy has no edge after costs on Exness Standard, JustMarkets Standard or Exness Raw Spread.** The pause from commit `514dee3` stays live; nothing is promoted or deployed because no variant cleared the gate. The cost problem was largely fixed by the wider stop: the best variant (far-edge limit + stop 1.5 ATR beyond the zone) pays 0.078R on Exness Standard and 0.082R on Raw, and its gross edge is +0.081R, so net is about zero. Costs are no longer the main wall; the remaining wall is gross edge, and the gate needs +0.08R net on 100+ trades with t>=2.

**The one next change I would make:** extend the hold window from 24 hours to 7 days on f5 (far-edge limit + 1.5 ATR stop), nothing else changed. Reason: the wider stop and 2R target need more than 24 hours to resolve; trades that expire at 0R cap the win rate and gross edge, while costs are already low. If that one test does not clear the gate, stop testing small variations and move to a different strategy family.

## Detail: every market, every test

### Baseline (live rule)

| Market | n | Win rate | Gross R/trade | Cost R/trade | Net R/trade | t-stat | Blocks positive | Result |
|---|---:|---:|---:|---:|---:|---:|---|---|
| XAUUSD | 125 | 34.4% | +0.090R | +0.026R | +0.064R | +0.60 | 2/3 (+0.27/-0.05/+0.06) | fail |
| NASDAQ | 2 | 50.0% | +0.088R | +0.010R | +0.078R | +0.07 | 1/3 (n/a/n/a/+0.08) | fail |
| BTCUSD | 27 | 37.0% | +0.163R | +0.086R | +0.077R | +0.34 | 2/3 (-0.34/+0.66/+0.19) | fail |
| EURUSD | 111 | 32.4% | +0.028R | +0.151R | -0.123R | -1.10 | 1/3 (+0.00/-0.17/-0.21) | fail |
| GBPUSD | 123 | 26.8% | -0.090R | +0.142R | -0.232R | -2.29 | 0/3 (-0.41/-0.07/-0.18) | fail |
| USDJPY | 117 | 29.1% | +0.014R | +0.116R | -0.102R | -0.96 | 0/3 (-0.17/-0.04/-0.07) | fail |
| AUDUSD | 117 | 23.9% | -0.125R | +0.203R | -0.328R | -3.35 | 0/3 (-0.15/-0.61/-0.13) | fail |
| USDCAD | 98 | 29.6% | -0.053R | +0.197R | -0.250R | -2.31 | 0/3 (-0.02/-0.67/-0.22) | fail |
| USDCHF | 108 | 25.9% | -0.041R | +0.212R | -0.253R | -2.61 | 0/3 (-0.35/-0.05/-0.38) | fail |
| AUDJPY | 105 | 32.4% | -0.047R | +0.198R | -0.245R | -2.17 | 0/3 (-0.11/-0.20/-0.44) | fail |
| NZDJPY | 145 | 29.7% | -0.011R | +0.193R | -0.204R | -2.25 | 0/3 (-0.22/-0.38/-0.01) | fail |

### e5: limit at the zone far edge

| Market | n | Win rate | Gross R/trade | Cost R/trade | Net R/trade | t-stat | Blocks positive | Result |
|---|---:|---:|---:|---:|---:|---:|---|---|
| XAUUSD | 97 | 36.1% | +0.050R | +0.036R | +0.014R | +0.10 | 2/3 (-0.24/+0.04/+0.10) | fail |
| NASDAQ | 1 | 0.0% | -1.000R | +0.023R | -1.023R | n/a | 0/3 (n/a/n/a/-1.02) | fail |
| BTCUSD | 20 | 45.0% | +0.271R | +0.085R | +0.186R | +0.65 | 2/3 (-0.15/+0.42/+0.48) | fail |
| EURUSD | 87 | 37.9% | +0.211R | +0.220R | -0.009R | -0.06 | 1/3 (-0.00/-0.04/+0.02) | fail |
| GBPUSD | 104 | 38.5% | +0.176R | +0.171R | +0.005R | +0.04 | 2/3 (-0.12/+0.07/+0.13) | fail |
| USDJPY | 88 | 30.7% | +0.040R | +0.181R | -0.141R | -1.09 | 0/3 (-0.09/-0.15/-0.20) | fail |
| AUDUSD | 90 | 35.6% | +0.234R | +0.295R | -0.061R | -0.44 | 1/3 (-0.07/+0.05/-0.28) | fail |
| USDCAD | 82 | 35.4% | +0.164R | +0.283R | -0.119R | -0.87 | 1/3 (+0.20/-0.60/-0.15) | fail |
| USDCHF | 80 | 37.5% | +0.274R | +0.291R | -0.017R | -0.12 | 1/3 (-0.04/-0.08/+0.06) | fail |
| AUDJPY | 86 | 27.9% | -0.001R | +0.244R | -0.245R | -1.77 | 0/3 (-0.25/-0.02/-0.44) | fail |
| NZDJPY | 108 | 34.3% | +0.144R | +0.271R | -0.127R | -1.08 | 1/3 (-0.18/+0.03/-0.25) | fail |

### f1: limit 25% into the zone from the far edge

| Market | n | Win rate | Gross R/trade | Cost R/trade | Net R/trade | t-stat | Blocks positive | Result |
|---|---:|---:|---:|---:|---:|---:|---|---|
| XAUUSD | 112 | 21.4% | -0.192R | +0.021R | -0.213R | -2.16 | 1/3 (-0.49/-0.35/+0.02) | fail |
| NASDAQ | 1 | 0.0% | -1.000R | +0.013R | -1.013R | n/a | 0/3 (n/a/n/a/-1.01) | fail |
| BTCUSD | 22 | 45.5% | +0.262R | +0.053R | +0.209R | +0.83 | 2/3 (-0.63/+0.12/+1.20) | fail |
| EURUSD | 98 | 21.4% | -0.168R | +0.131R | -0.299R | -3.05 | 0/3 (-0.40/-0.26/-0.26) | fail |
| GBPUSD | 107 | 25.2% | -0.062R | +0.109R | -0.171R | -1.71 | 1/3 (-0.25/+0.12/-0.38) | fail |
| USDJPY | 102 | 31.4% | +0.000R | +0.101R | -0.101R | -0.90 | 1/3 (+0.01/-0.12/-0.24) | fail |
| AUDUSD | 103 | 30.1% | +0.033R | +0.170R | -0.137R | -1.22 | 0/3 (-0.05/-0.14/-0.27) | fail |
| USDCAD | 89 | 38.2% | +0.192R | +0.162R | +0.030R | +0.25 | 2/3 (+0.16/-0.23/+0.03) | fail |
| USDCHF | 90 | 32.2% | +0.161R | +0.175R | -0.014R | -0.12 | 2/3 (+0.05/-0.12/+0.03) | fail |
| AUDJPY | 94 | 29.8% | -0.024R | +0.150R | -0.174R | -1.55 | 0/3 (-0.06/-0.27/-0.23) | fail |
| NZDJPY | 120 | 30.8% | +0.038R | +0.155R | -0.117R | -1.11 | 1/3 (-0.26/+0.06/-0.14) | fail |

### f2: limit at the zone midpoint

| Market | n | Win rate | Gross R/trade | Cost R/trade | Net R/trade | t-stat | Blocks positive | Result |
|---|---:|---:|---:|---:|---:|---:|---|---|
| XAUUSD | 97 | 26.8% | -0.032R | +0.016R | -0.048R | -0.41 | 2/3 (+0.14/-0.33/+0.11) | fail |
| NASDAQ | 1 | 0.0% | -1.000R | +0.009R | -1.009R | n/a | 0/3 (n/a/n/a/-1.01) | fail |
| BTCUSD | 23 | 30.4% | +0.144R | +0.044R | +0.100R | +0.40 | 2/3 (-0.82/+0.58/+0.83) | fail |
| EURUSD | 93 | 26.9% | -0.080R | +0.098R | -0.178R | -1.66 | 1/3 (+0.03/-0.20/-0.34) | fail |
| GBPUSD | 102 | 25.5% | -0.175R | +0.086R | -0.261R | -2.47 | 0/3 (-0.32/-0.01/-0.51) | fail |
| USDJPY | 99 | 30.3% | +0.044R | +0.071R | -0.027R | -0.24 | 2/3 (+0.00/+0.04/-0.13) | fail |
| AUDUSD | 95 | 34.7% | +0.006R | +0.131R | -0.125R | -1.19 | 1/3 (+0.04/-0.22/-0.18) | fail |
| USDCAD | 87 | 32.2% | +0.069R | +0.124R | -0.055R | -0.46 | 2/3 (+0.06/-0.35/+0.02) | fail |
| USDCHF | 93 | 23.7% | -0.078R | +0.132R | -0.210R | -2.14 | 0/3 (-0.33/-0.08/-0.20) | fail |
| AUDJPY | 93 | 36.6% | +0.132R | +0.117R | +0.015R | +0.13 | 2/3 (+0.17/+0.08/-0.21) | fail |
| NZDJPY | 120 | 31.7% | +0.009R | +0.113R | -0.104R | -1.05 | 0/3 (-0.15/-0.11/-0.05) | fail |

### f5: limit at the zone far edge + stop 1.5 ATR beyond the far side (live cost model)

| Market | n | Win rate | Gross R/trade | Cost R/trade | Net R/trade | t-stat | Blocks positive | Result |
|---|---:|---:|---:|---:|---:|---:|---|---|
| XAUUSD | 90 | 34.4% | +0.208R | +0.015R | +0.193R | +1.57 | 2/3 (-0.23/+0.01/+0.55) | fail |
| NASDAQ | 1 | 0.0% | -1.000R | +0.008R | -1.008R | n/a | 0/3 (n/a/n/a/-1.01) | fail |
| BTCUSD | 22 | 45.5% | +0.306R | +0.043R | +0.263R | +1.15 | 2/3 (+0.16/-0.30/+0.75) | fail |
| EURUSD | 86 | 31.4% | +0.039R | +0.101R | -0.062R | -0.52 | 1/3 (-0.07/+0.09/-0.22) | fail |
| GBPUSD | 102 | 34.3% | +0.186R | +0.085R | +0.101R | +0.88 | 3/3 (+0.02/+0.24/+0.08) | fail |
| USDJPY | 88 | 27.3% | -0.151R | +0.079R | -0.230R | -1.97 | 0/3 (-0.09/-0.47/-0.22) | fail |
| AUDUSD | 85 | 32.9% | +0.047R | +0.137R | -0.090R | -0.73 | 1/3 (+0.00/-0.17/-0.06) | fail |
| USDCAD | 74 | 31.1% | +0.059R | +0.133R | -0.074R | -0.59 | 2/3 (+0.06/-0.51/+0.19) | fail |
| USDCHF | 77 | 28.6% | +0.047R | +0.141R | -0.094R | -0.78 | 1/3 (-0.19/-0.16/+0.07) | fail |
| AUDJPY | 82 | 39.0% | +0.136R | +0.112R | +0.024R | +0.18 | 1/3 (-0.13/+0.36/-0.12) | fail |
| NZDJPY | 104 | 35.6% | +0.091R | +0.131R | -0.040R | -0.35 | 2/3 (-0.26/+0.02/+0.21) | fail |

### g1: f5 on Exness Standard

| Market | n | Win rate | Gross R/trade | Cost R/trade | Net R/trade | t-stat | Blocks positive | Result |
|---|---:|---:|---:|---:|---:|---:|---|---|
| XAUUSD | 88 | 35.2% | +0.224R | +0.011R | +0.213R | +1.71 | 2/3 (-0.23/+0.04/+0.56) | fail |
| NASDAQ | 1 | 0.0% | -1.000R | +0.008R | -1.008R | n/a | 0/3 (n/a/n/a/-1.01) | fail |
| BTCUSD | 22 | 45.5% | +0.306R | +0.011R | +0.295R | +1.28 | 2/3 (+0.19/-0.27/+0.78) | fail |
| EURUSD | 86 | 31.4% | +0.039R | +0.068R | -0.029R | -0.24 | 1/3 (-0.04/+0.13/-0.18) | fail |
| GBPUSD | 102 | 34.3% | +0.186R | +0.061R | +0.125R | +1.10 | 3/3 (+0.04/+0.27/+0.11) | fail |
| USDJPY | 88 | 27.3% | -0.151R | +0.062R | -0.213R | -1.83 | 0/3 (-0.08/-0.45/-0.20) | fail |
| AUDUSD | 85 | 32.9% | +0.047R | +0.077R | -0.030R | -0.24 | 2/3 (+0.05/-0.10/+0.00) | fail |
| USDCAD | 74 | 31.1% | +0.059R | +0.119R | -0.060R | -0.48 | 2/3 (+0.07/-0.49/+0.20) | fail |
| USDCHF | 76 | 27.6% | +0.022R | +0.103R | -0.081R | -0.68 | 1/3 (-0.23/-0.12/+0.11) | fail |
| AUDJPY | 82 | 39.0% | +0.136R | +0.062R | +0.074R | +0.57 | 1/3 (-0.09/+0.42/-0.06) | fail |
| NZDJPY | 104 | 35.6% | +0.092R | +0.157R | -0.065R | -0.57 | 1/3 (-0.29/-0.01/+0.19) | fail |

### g2: f5 on JustMarkets Standard

| Market | n | Win rate | Gross R/trade | Cost R/trade | Net R/trade | t-stat | Blocks positive | Result |
|---|---:|---:|---:|---:|---:|---:|---|---|
| XAUUSD | 88 | 35.2% | +0.224R | +0.015R | +0.209R | +1.68 | 2/3 (-0.24/+0.04/+0.55) | fail |
| NASDAQ | 1 | 0.0% | -1.000R | +0.008R | -1.008R | n/a | 0/3 (n/a/n/a/-1.01) | fail |
| BTCUSD | 22 | 45.5% | +0.306R | +0.011R | +0.295R | +1.28 | 2/3 (+0.19/-0.27/+0.78) | fail |
| EURUSD | 86 | 31.4% | +0.039R | +0.068R | -0.029R | -0.24 | 1/3 (-0.04/+0.13/-0.18) | fail |
| GBPUSD | 102 | 34.3% | +0.186R | +0.067R | +0.119R | +1.05 | 3/3 (+0.03/+0.27/+0.10) | fail |
| USDJPY | 88 | 27.3% | -0.151R | +0.079R | -0.230R | -1.97 | 0/3 (-0.09/-0.47/-0.22) | fail |
| AUDUSD | 85 | 32.9% | +0.047R | +0.077R | -0.030R | -0.24 | 2/3 (+0.05/-0.10/+0.00) | fail |
| USDCAD | 74 | 31.1% | +0.059R | +0.111R | -0.052R | -0.42 | 2/3 (+0.08/-0.48/+0.21) | fail |
| USDCHF | 76 | 27.6% | +0.022R | +0.111R | -0.089R | -0.74 | 1/3 (-0.24/-0.13/+0.10) | fail |
| AUDJPY | 82 | 39.0% | +0.136R | +0.062R | +0.074R | +0.57 | 1/3 (-0.09/+0.42/-0.06) | fail |
| NZDJPY | 104 | 35.6% | +0.092R | +0.157R | -0.065R | -0.57 | 1/3 (-0.29/-0.01/+0.19) | fail |

### g3: f5 on Exness Raw Spread

| Market | n | Win rate | Gross R/trade | Cost R/trade | Net R/trade | t-stat | Blocks positive | Result |
|---|---:|---:|---:|---:|---:|---:|---|---|
| XAUUSD | 88 | 35.2% | +0.224R | +0.009R | +0.215R | +1.73 | 2/3 (-0.23/+0.04/+0.56) | fail |
| NASDAQ | 1 | 0.0% | -1.000R | +0.005R | -1.005R | n/a | 0/3 (n/a/n/a/-1.00) | fail |
| BTCUSD | 22 | 45.5% | +0.306R | +0.013R | +0.293R | +1.28 | 2/3 (+0.19/-0.27/+0.78) | fail |
| EURUSD | 86 | 31.4% | +0.039R | +0.065R | -0.026R | -0.22 | 1/3 (-0.04/+0.13/-0.18) | fail |
| GBPUSD | 102 | 34.3% | +0.186R | +0.054R | +0.132R | +1.17 | 3/3 (+0.04/+0.28/+0.11) | fail |
| USDJPY | 88 | 27.3% | -0.151R | +0.065R | -0.216R | -1.87 | 0/3 (-0.08/-0.45/-0.20) | fail |
| AUDUSD | 85 | 32.9% | +0.047R | +0.079R | -0.032R | -0.26 | 1/3 (+0.05/-0.10/+0.00) | fail |
| USDCAD | 74 | 31.1% | +0.059R | +0.131R | -0.072R | -0.58 | 2/3 (+0.07/-0.50/+0.18) | fail |
| USDCHF | 76 | 27.6% | +0.022R | +0.089R | -0.067R | -0.57 | 1/3 (-0.22/-0.11/+0.12) | fail |
| AUDJPY | 82 | 39.0% | +0.136R | +0.114R | +0.022R | +0.17 | 1/3 (-0.13/+0.35/-0.11) | fail |
| NZDJPY | 104 | 35.6% | +0.092R | +0.155R | -0.063R | -0.56 | 1/3 (-0.28/-0.01/+0.19) | fail |

---

## Round 4 (16 December 2026) — final two tests of the 15m zone family

These were the last two tests of this family. The gate was unchanged: at least 100 trades, more than +0.08R net per trade, t-stat at least 2, and at least 2 of 3 blocks positive. TEST 1 changed only the hold window of the best variant so far (limit at the far edge of the zone, stop 1.5×ATR(14) beyond the far side, 2R target): 7 days instead of 24 hours. TEST 1 cleared on no market, so TEST 2 ran the same variant with a 1R target and the 7-day hold. Both tests ran on Exness Standard and JustMarkets Standard costs over the 11-market lab set.

### TEST 1 — h1: limit at far edge, stop 1.5×ATR(14), 7-day hold (Exness Standard)

**Pooled:** 798 trades, 34.4% win, +0.094R gross, 0.081R cost, +0.013R net, t=0.33, markets passing: 0.

| Market | Trades | Win rate | Gross R/trade | Cost R/trade | Net R/trade | t-stat | Blocks positive | Result |
|---|---:|---:|---:|---:|---:|---:|---|---|
| XAUUSD | 85 | 40.0% | +0.308R | +0.010R | +0.298R | +2.26 | 2/3 (-0.16/0.08/0.69) | fail |
| EURUSD | 75 | 29.3% | -0.028R | +0.067R | -0.095R | -0.75 | 0/3 (-0.13/-0.09/-0.07) | fail |
| GBPUSD | 98 | 35.7% | +0.218R | +0.063R | +0.155R | +1.38 | 3/3 (0.14/0.22/0.10) | fail |
| USDJPY | 87 | 33.3% | -0.067R | +0.064R | -0.131R | -1.06 | 0/3 (-0.07/-0.19/-0.16) | fail |
| AUDUSD | 91 | 34.1% | +0.072R | +0.079R | -0.007R | -0.06 | 1/3 (-0.01/-0.10/0.19) | fail |
| USDCAD | 74 | 29.7% | +0.028R | +0.132R | -0.104R | -0.86 | 1/3 (-0.04/-0.41/0.18) | fail |
| USDCHF | 74 | 27.0% | -0.026R | +0.105R | -0.131R | -1.04 | 1/3 (-0.14/-0.43/0.10) | fail |
| AUDJPY | 84 | 38.1% | +0.148R | +0.062R | +0.086R | +0.66 | 2/3 (-0.09/0.36/0.02) | fail |
| NZDJPY | 107 | 36.4% | +0.092R | +0.158R | -0.066R | -0.60 | 1/3 (-0.29/-0.02/0.17) | fail |
| NASDAQ | 1 | 0.0% | -1.000R | +0.008R | -1.008R | n/a | 0/3 (n/a/n/a/-1.01) | fail |
| BTCUSD | 22 | 50.0% | +0.351R | +0.011R | +0.340R | +1.36 | 3/3 (0.11/0.18/0.78) | fail |

### TEST 1 — h2: same variant (JustMarkets Standard)

**Pooled:** 798 trades, 34.4% win, +0.094R gross, 0.084R cost, +0.010R net, t=0.26, markets passing: 0.

| Market | Trades | Win rate | Gross R/trade | Cost R/trade | Net R/trade | t-stat | Blocks positive | Result |
|---|---:|---:|---:|---:|---:|---:|---|---|
| XAUUSD | 85 | 40.0% | +0.308R | +0.014R | +0.294R | +2.23 | 2/3 (-0.17/0.07/0.69) | fail |
| EURUSD | 75 | 29.3% | -0.028R | +0.067R | -0.095R | -0.75 | 0/3 (-0.13/-0.09/-0.07) | fail |
| GBPUSD | 98 | 35.7% | +0.218R | +0.069R | +0.149R | +1.32 | 3/3 (0.14/0.21/0.10) | fail |
| USDJPY | 87 | 33.3% | -0.067R | +0.081R | -0.148R | -1.20 | 0/3 (-0.09/-0.21/-0.17) | fail |
| AUDUSD | 91 | 34.1% | +0.072R | +0.079R | -0.007R | -0.06 | 1/3 (-0.01/-0.10/0.19) | fail |
| USDCAD | 74 | 29.7% | +0.028R | +0.124R | -0.096R | -0.79 | 1/3 (-0.03/-0.41/0.19) | fail |
| USDCHF | 74 | 27.0% | -0.026R | +0.113R | -0.139R | -1.10 | 1/3 (-0.14/-0.44/0.09) | fail |
| AUDJPY | 84 | 38.1% | +0.148R | +0.062R | +0.086R | +0.66 | 2/3 (-0.09/0.36/0.02) | fail |
| NZDJPY | 107 | 36.4% | +0.092R | +0.158R | -0.066R | -0.60 | 1/3 (-0.29/-0.02/0.17) | fail |
| NASDAQ | 1 | 0.0% | -1.000R | +0.008R | -1.008R | n/a | 0/3 (n/a/n/a/-1.01) | fail |
| BTCUSD | 22 | 50.0% | +0.351R | +0.011R | +0.340R | +1.36 | 3/3 (0.11/0.18/0.78) | fail |

### TEST 2 — i1: 1R target, 7-day hold (Exness Standard)

**Pooled:** 812 trades, 59.0% win, +0.180R gross, 0.072R cost, +0.108R net, t=3.06, markets passing: 1.

| Market | Trades | Win rate | Gross R/trade | Cost R/trade | Net R/trade | t-stat | Blocks positive | Result |
|---|---:|---:|---:|---:|---:|---:|---|---|
| XAUUSD | 89 | 66.3% | +0.311R | +0.009R | +0.302R | +2.92 | 2/3 (0.25/-0.00/0.58) | fail |
| EURUSD | 75 | 53.3% | +0.089R | +0.060R | +0.029R | +0.25 | 3/3 (0.05/0.03/0.01) | fail |
| GBPUSD | 100 | 68.0% | +0.360R | +0.055R | +0.305R | +3.21 | 3/3 (0.33/0.32/0.25) | **pass** |
| USDJPY | 87 | 48.3% | -0.034R | +0.059R | -0.093R | -0.85 | 0/3 (-0.07/-0.16/-0.06) | fail |
| AUDUSD | 93 | 59.1% | +0.170R | +0.069R | +0.101R | +0.96 | 2/3 (0.23/-0.06/0.20) | fail |
| USDCAD | 73 | 64.4% | +0.288R | +0.118R | +0.170R | +1.46 | 2/3 (0.12/-0.08/0.51) | fail |
| USDCHF | 75 | 56.0% | +0.133R | +0.093R | +0.040R | +0.34 | 2/3 (0.02/-0.14/0.19) | fail |
| AUDJPY | 88 | 55.7% | +0.114R | +0.057R | +0.057R | +0.53 | 2/3 (-0.05/0.20/0.04) | fail |
| NZDJPY | 109 | 56.9% | +0.138R | +0.140R | -0.002R | -0.02 | 2/3 (-0.26/0.12/0.18) | fail |
| NASDAQ | 1 | 0.0% | -1.000R | +0.008R | -1.008R | n/a | 0/3 (n/a/n/a/-1.01) | fail |
| BTCUSD | 22 | 68.2% | +0.364R | +0.011R | +0.353R | +1.74 | 3/3 (0.19/0.19/0.70) | fail |

### TEST 2 — i2: 1R target, 7-day hold (JustMarkets Standard)

**Pooled:** 812 trades, 59.0% win, +0.180R gross, 0.075R cost, +0.105R net, t=2.99, markets passing: 1.

| Market | Trades | Win rate | Gross R/trade | Cost R/trade | Net R/trade | t-stat | Blocks positive | Result |
|---|---:|---:|---:|---:|---:|---:|---|---|
| XAUUSD | 89 | 66.3% | +0.311R | +0.012R | +0.299R | +2.88 | 2/3 (0.25/-0.00/0.58) | fail |
| EURUSD | 75 | 53.3% | +0.089R | +0.060R | +0.029R | +0.25 | 3/3 (0.05/0.03/0.01) | fail |
| GBPUSD | 100 | 68.0% | +0.360R | +0.061R | +0.299R | +3.15 | 3/3 (0.33/0.31/0.24) | **pass** |
| USDJPY | 87 | 48.3% | -0.034R | +0.075R | -0.109R | -0.99 | 0/3 (-0.09/-0.18/-0.08) | fail |
| AUDUSD | 93 | 59.1% | +0.170R | +0.069R | +0.101R | +0.96 | 2/3 (0.23/-0.06/0.20) | fail |
| USDCAD | 73 | 64.4% | +0.288R | +0.111R | +0.177R | +1.53 | 2/3 (0.13/-0.07/0.52) | fail |
| USDCHF | 75 | 56.0% | +0.133R | +0.101R | +0.032R | +0.28 | 2/3 (0.01/-0.15/0.18) | fail |
| AUDJPY | 88 | 55.7% | +0.114R | +0.057R | +0.057R | +0.53 | 2/3 (-0.05/0.20/0.04) | fail |
| NZDJPY | 109 | 56.9% | +0.138R | +0.140R | -0.002R | -0.02 | 2/3 (-0.26/0.12/0.18) | fail |
| NASDAQ | 1 | 0.0% | -1.000R | +0.008R | -1.008R | n/a | 0/3 (n/a/n/a/-1.01) | fail |
| BTCUSD | 22 | 68.2% | +0.364R | +0.011R | +0.353R | +1.74 | 3/3 (0.19/0.19/0.70) | fail |

### What happened next

TEST 2 cleared the gate on GBPUSD only: 100 trades, 68.0% win, +0.360R gross, 0.055R cost, +0.305R net on Exness Standard (t=3.21, 3/3 blocks), and 0.061R cost, +0.299R net on JustMarkets (t=3.15). Every other market failed the gate.

The cleared variant (limit entry at the far edge, 1.5×ATR stop beyond the far side, 1R target, 7-day hold) is promoted as the live rule in `server/liverule.js`; the lab gate is unchanged. After deploy, the live lab re-measured all 11 markets under this rule with its rolling 15m series. GBPUSD is the only market with an edge: 101 trades, 67.3% win, +0.347R gross, 0.079R cost, +0.268R net, t=2.80, 3/3 blocks positive (live lab cost model; the 100-trade test figures on Exness Standard and JustMarkets are above). All other markets fail the gate; NASDAQ, EURUSD and USDJPY are negative and stay paused by the edge test, and the rest are held by the lab gate and send no signals.

---

## Round 5 (16 December 2026) — a new strategy family: higher-timeframe trend continuation

**Pre-registered before the tests ran.** This list is fixed and does not change after results are seen. The gate is unchanged: at least 100 trades, more than +0.08R net per trade, t-stat at least 2, and at least 2 of 3 chronological blocks positive. No live rule, live trade, signal-log row or sealed hold-out (2026-12-10 to 2027-01-09) is touched. Paper money only.

### Hypothesis

Fewer, larger moves can survive real broker costs. On the 4h and daily charts, enter with the higher-timeframe trend after a pullback to the fast EMA or a range breakout, and use a stop of 2.5× to 3× ATR(14). With that stop distance, spread plus slippage should cost well under 0.05R per trade, leaving a trend edge (if one exists) room to be positive after costs on Exness Standard and JustMarkets Standard. The 15m zone family failed after costs on these accounts, so this round tests a different family, not another zone filter.

### Markets and data

The 13 markets with a broker cost row: XAUUSD, XAGUSD, EURUSD, GBPUSD, USDJPY, AUDUSD, USDCAD, USDCHF, NZDJPY, AUDJPY, EURJPY, GBPJPY and BTCUSD. (The app's lab set has 11 markets; this round adds XAGUSD, EURJPY and GBPJPY from the broker table and leaves NASDAQ out because the standard-account broker table has no NASDAQ row.)

- 4h: two years of bars from Deriv for XAUUSD, XAGUSD and the nine FX pairs; two years of Yahoo bars for BTCUSD.
- Daily: ten years of bars from Deriv for XAUUSD, XAGUSD and the nine FX pairs; ten years of Yahoo bars for BTCUSD.
- All bars after 2026-12-09 23:59 UTC are excluded, so the sealed hold-out is never read.
- Entry at the close of the signal bar, with the resolver's normal market-entry costs. Same broker cost profiles as the live table: published average spread for Exness Standard and JustMarkets Standard, slippage 0.25× spread, no commission (standard accounts). Cost per trade in R includes entry and exit spread, slippage and gap fills.
- One position at a time; the next entry is checked on the bar after an exit. If neither stop nor target is hit within 60 bars, the trade closes at the 60th bar's close.
- Trend is EMA(20) versus EMA(50) on the entry timeframe. ATR is Wilder's ATR(14). Exit management is the existing resolver ladder used by every other test in this lab: stop to break-even at +1R, then trail 0.5R behind the best price above +1.5R.

### Variants (8, all declared before the run)

Common to all: trend EMA(20/50); stop and target measured from the signal-bar close; target is a fixed R multiple; max hold 60 bars; live stop ladder above.

- **Pullback entry:** in an uptrend, the bar's low touches or goes below EMA(20) and the close is back above EMA(20) and above the previous close. Mirror for a downtrend: the high touches or goes above EMA(20), the close is below EMA(20) and below the previous close.
- **Breakout entry:** in an uptrend, the close is above the highest high of the previous 20 bars (not counting the signal bar). Mirror for a downtrend: the close is below the lowest low of the previous 20 bars.

| Variant | Timeframe | Entry | Stop | Target | Notes |
|---|---|---|---|---|---|
| p1 | 4h | Pullback | 2.5×ATR(14) | 2R | |
| p2 | 4h | Pullback | 3.0×ATR(14) | 3R | |
| p3 | 4h | Pullback | 2.5×ATR(14) | 5R (trailing) | trailing ladder exits before the 5R target in practice |
| b1 | 4h | Breakout | 2.5×ATR(14) | 2R | |
| d1 | Daily | Pullback | 2.5×ATR(14) | 2R | |
| d2 | Daily | Pullback | 3.0×ATR(14) | 3R | |
| d3 | Daily | Breakout | 2.5×ATR(14) | 2R | |
| d4 | Daily | Pullback | 2.5×ATR(14) | 5R (trailing) | trailing ladder exits before the 5R target in practice |

### False-discovery count

This round adds **8 pre-declared variants** (each measured on 13 markets and both broker cost profiles, 208 cells). With the earlier edge-lab rounds (Round 1: 7 tests; Round 2: 7; Round 3: 8; Round 4: 2 variants × 2 cost profiles = 4 rows), the edge lab has now recorded **34 declared variant/rule rows** in total. Every row is counted, passing or failing; no failed row is removed from the count.

### Results

**1 of 8 variants passed the gate, on 1 of 13 markets.** Variant **d3** (daily breakout, stop 2.5×ATR(14), target 2R) passed on **BTCUSD** on both broker cost profiles:

| Profile | Trades | Win rate | Gross R/trade | Cost R/trade | Net R/trade | t-stat | Blocks positive | Result |
|---|---:|---:|---:|---:|---:|---:|---|---|
| Exness Standard | 119 | 44.5% | +0.249R | 0.0095R | +0.240R | 2.10 | 3/3 (+0.428/+0.218/+0.048) | **pass** |
| JustMarkets Standard | 119 | 44.5% | +0.249R | 0.0095R | +0.240R | 2.10 | 3/3 (+0.428/+0.218/+0.048) | **pass** |

No live rule was changed. d3 is research only; it was not promoted and the live watcher still uses the Round 4 GBPUSD-only limit-edge rule. The gate was not moved and the sealed hold-out was not read (all bars stop at 2026-12-09 23:59 UTC).

### Pooled result, all 8 variants × both profiles

Pooled across the 13 markets. "Markets passing" counts markets where that variant cleared all four gate bars on that profile.

| Variant | Timeframe / entry / stop / target | Profile | Trades | Win rate | Gross R/trade | Cost R/trade | Net R/trade | Markets passing |
|---|---|---|---:|---:|---:|---:|---:|---:|
| p1 | 4h pullback, 2.5×ATR, 2R | Exness | 725 | 34.2% | -0.023R | 0.020R | -0.043R | 0/13 |
| p1 | 4h pullback, 2.5×ATR, 2R | JustMarkets | 725 | 34.2% | -0.023R | 0.021R | -0.044R | 0/13 |
| p2 | 4h pullback, 3.0×ATR, 3R | Exness | 602 | 35.7% | -0.024R | 0.017R | -0.041R | 0/13 |
| p2 | 4h pullback, 3.0×ATR, 3R | JustMarkets | 602 | 35.7% | -0.024R | 0.018R | -0.041R | 0/13 |
| p3 | 4h pullback, 2.5×ATR, 5R trailing | Exness | 725 | 34.2% | -0.021R | 0.020R | -0.041R | 0/13 |
| p3 | 4h pullback, 2.5×ATR, 5R trailing | JustMarkets | 725 | 34.2% | -0.021R | 0.021R | -0.042R | 0/13 |
| b1 | 4h breakout, 2.5×ATR, 2R | Exness | 629 | 38.2% | +0.065R | 0.020R | +0.046R | 0/13 |
| b1 | 4h breakout, 2.5×ATR, 2R | JustMarkets | 629 | 38.2% | +0.065R | 0.021R | +0.045R | 0/13 |
| d1 | Daily pullback, 2.5×ATR, 2R | Exness | 152 | 32.2% | +0.024R | 0.009R | +0.015R | 0/13 |
| d1 | Daily pullback, 2.5×ATR, 2R | JustMarkets | 152 | 32.2% | +0.024R | 0.009R | +0.015R | 0/13 |
| d2 | Daily pullback, 3.0×ATR, 3R | Exness | 131 | 36.6% | +0.120R | 0.008R | +0.112R | 0/13 |
| d2 | Daily pullback, 3.0×ATR, 3R | JustMarkets | 131 | 36.6% | +0.120R | 0.008R | +0.112R | 0/13 |
| d3 | Daily breakout, 2.5×ATR, 2R | Exness | 189 | 37.6% | +0.055R | 0.010R | +0.045R | 1/13 |
| d3 | Daily breakout, 2.5×ATR, 2R | JustMarkets | 189 | 37.6% | +0.055R | 0.010R | +0.045R | 1/13 |
| d4 | Daily pullback, 2.5×ATR, 5R trailing | Exness | 152 | 32.2% | +0.046R | 0.009R | +0.037R | 0/13 |
| d4 | Daily pullback, 2.5×ATR, 5R trailing | JustMarkets | 152 | 32.2% | +0.046R | 0.009R | +0.036R | 0/13 |

Cost per trade was well under the 0.05R target on every variant: 0.003-0.050R on 4h and 0.007-0.019R on daily (the highest 4h row was p1 NZDJPY at 0.050R). That part of the hypothesis held. The 4h pullback variants still had negative gross expectancy pooled (-0.02R); 4h breakout was slightly positive gross (+0.065R) and net (+0.046R), and daily variants were positive gross but had far too few trades per market to reach 100.

### Detail: d3 (daily breakout, 2.5×ATR, 2R) on Exness Standard

The JustMarkets row is the same or within 0.001R on every market.

| Market | Trades | Win rate | Gross R/trade | Cost R/trade | Net R/trade | t-stat | Blocks positive | Result |
|---|---:|---:|---:|---:|---:|---:|---|---|
| BTCUSD | 119 | 44.5% | +0.249R | 0.0095R | +0.240R | 2.10 | 3/3 (0.43/0.22/0.05) | **pass** |
| AUDUSD | 5 | 40.0% | +0.208R | 0.0098R | +0.198R | 0.34 | 1/3 | fail (too few trades) |
| EURUSD | 6 | 33.3% | +0.105R | 0.0080R | +0.097R | 0.22 | 1/3 | fail (too few trades) |
| USDCHF | 6 | 50.0% | +0.105R | 0.0142R | +0.091R | 0.18 | 1/3 | fail (too few trades) |
| USDCAD | 7 | 28.6% | -0.103R | 0.0164R | -0.120R | -0.44 | 1/3 | fail (too few trades) |
| XAUUSD | 5 | 20.0% | -0.169R | 0.0014R | -0.171R | -0.43 | 1/3 | fail (too few trades) |
| GBPJPY | 4 | 25.0% | -0.171R | 0.0085R | -0.180R | -0.51 | 1/3 | fail (too few trades) |
| XAGUSD | 5 | 20.0% | -0.200R | 0.0036R | -0.204R | -0.35 | 1/3 | fail (too few trades) |
| USDJPY | 5 | 40.0% | -0.262R | 0.0074R | -0.270R | -0.58 | 1/3 | fail (too few trades) |
| NZDJPY | 5 | 20.0% | -0.521R | 0.0190R | -0.540R | -1.13 | 1/3 | fail (too few trades) |
| AUDJPY | 8 | 12.5% | -0.575R | 0.0071R | -0.582R | -1.57 | 0/3 | fail (too few trades) |
| GBPUSD | 7 | 14.3% | -0.703R | 0.0073R | -0.710R | -2.39 | 1/3 | fail (too few trades) |
| EURJPY | 7 | 14.3% | -0.703R | 0.0097R | -0.713R | -3.71 | 1/3 | fail (too few trades) |

### Data coverage and what it limits

- **BTCUSD** (Yahoo) had the full pre-registered series: 4,336 4h bars (2024-12-16 to 2026-12-09) and 3,646 daily bars (2016-12-16 to 2026-12-09). It is the only market that reached 100+ daily trades, so it is the only market where a daily variant could pass.
- **The 12 FX, gold and silver markets** got only about one year of 4h bars from Deriv (1,524-1,539 bars, 2025-12-16 to 2026-12-09) and only about one year of daily bars (254-256 bars) instead of the requested two years and ten years. A trade lasts up to 60 bars, so those markets produced only 2-10 daily trades each (4-15 for daily variants), far below the 100-trade gate. Their daily results cannot pass and should not be read as evidence of no edge.
- USDCAD and AUDJPY 4h series fell back to Yahoo after a Deriv rate limit; they had 3,158 and 3,151 bars. This was the only rate-limit fallback in the run and did not produce a pass.

### False-discovery count and what happened next

The 8 pre-declared variants were all tested and counted: 208 cells (8 × 13 markets × 2 profiles) and 34 cumulative edge-lab variant/rule rows with earlier rounds. One variant passed on one market (two profile rows). The pass is research only: **no live rule was changed, nothing was switched live, and no second family was tested in this round.** The live site still runs the Round 4 rule and the GBPUSD-only edge verdict.

What this needs before any live decision: a proper test of the daily variants on the 12 FX/gold/silver markets with deep daily history (the one-year feed is not enough to judge them), and an out-of-sample confirmation of d3 on BTCUSD beyond this pre-registered run. That is a next-round decision for Youssef; this round stops here as declared.

---

## Round 6 (16 December 2026) — deeper daily history and the BTCUSD split check

This round does two things: it gets about 10 years of daily bars for the 12 FX/gold/silver markets, and it re-runs the exact 8 Round 5 variants on all 13 markets with that deeper data. It also splits BTCUSD by time and tests d3 on each half. The gate is unchanged: at least 100 trades, more than +0.08R net per trade, t-stat at least 2, and at least 2 of 3 chronological blocks positive. Both Exness Standard and JustMarkets Standard costs. No live rule was changed, nothing was switched live, and the sealed hold-out (from 2026-12-10 00:00 UTC) was cut before any bar was read.

### 1. Data source and quality

Source: **Yahoo Finance free chart API** for all 13 markets. Before the run, Stooq was tried and returned a JavaScript browser-verification page instead of CSV data, so it was not usable. Yahoo gives about 10 years of daily bars for every market and 2 years of 1h bars that build 4h bars. The 4h variants use 2 years of Yahoo 4h bars (3,076-4,336 bars per market, 2024-12-16 to 2026-12-09); the daily variants use 10 years of Yahoo daily bars.

Daily data cleaning and checks:

- Yahoo's FX daily bars stamped 23:00 UTC are the next trading day's bar (a timezone/DST stamp). Those were moved to 00:00 UTC the next day before any check or test. After that move, the FX and metals series have **0 weekend bars** and **0 duplicates**. BTCUSD trades on weekends, so its 1,042 weekend bars are real and kept.
- **OHLC glitches:** 61-162 daily bars per FX market had the close slightly outside the high/low range (for example a close 0.00001 below the low). High and low were widened to include open/close; no bar was removed. Metals and BTCUSD had 0 such bars.
- **Gaps:** FX max gap is 5 days and metals 4 days (weekends and holidays); BTCUSD max gap is 1 day. Missing weekdays after the timezone fix are mostly holidays: 6-8 for FX (plus holiday calendars), 125-126 for metals futures, 0 for BTCUSD.
- **Large moves:** flagged as daily close-to-close moves above max(5%, 12× median). Counts: XAUUSD 1, XAGUSD 3, AUDUSD 1, AUDJPY 1, BTCUSD 7; all other markets 0. They are sustained multi-bar moves (for example XAGUSD 31.3% on 2026-01-30, BTCUSD 37.2% on 2020-03-12), not isolated wrong prints, so they were kept.

| Market | Source | Daily bars | From | To | Years | Dup | Weekend | OHLC fixed | Missing weekdays | Max gap | Max daily move | Spikes |
|---|---|---:|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| XAUUSD | Yahoo (GC=F) | 2510 | 2016-12-16 | 2026-12-09 | 9.98 | 0 | 0 | 0 | 125 | 4d | 10.8% (2026-01-30) | 1 |
| XAGUSD | Yahoo (SI=F) | 2509 | 2016-12-16 | 2026-12-09 | 9.98 | 0 | 0 | 0 | 126 | 4d | 31.3% (2026-01-30) | 3 |
| EURUSD | Yahoo (EURUSD=X) | 2596 | 2016-12-16 | 2026-12-09 | 9.98 | 0 | 0 | 69 | 8 | 5d | 2.8% (2025-04-11) | 0 |
| GBPUSD | Yahoo (GBPUSD=X) | 2596 | 2016-12-16 | 2026-12-09 | 9.98 | 0 | 0 | 61 | 8 | 5d | 4.1% (2022-09-26) | 0 |
| USDJPY | Yahoo (USDJPY=X) | 2596 | 2016-12-16 | 2026-12-09 | 9.98 | 0 | 0 | 162 | 8 | 5d | 3.7% (2022-12-21) | 0 |
| AUDUSD | Yahoo (AUDUSD=X) | 2596 | 2016-12-16 | 2026-12-09 | 9.98 | 0 | 0 | 96 | 8 | 5d | 5.3% (2025-04-07) | 1 |
| USDCAD | Yahoo (USDCAD=X) | 2596 | 2016-12-16 | 2026-12-09 | 9.98 | 0 | 0 | 78 | 8 | 5d | 3.1% (2021-01-01) | 0 |
| USDCHF | Yahoo (USDCHF=X) | 2596 | 2016-12-16 | 2026-12-09 | 9.98 | 0 | 0 | 67 | 8 | 5d | 4.1% (2025-04-11) | 0 |
| NZDJPY | Yahoo (NZDJPY=X) | 2596 | 2016-12-16 | 2026-12-09 | 9.98 | 0 | 0 | 144 | 8 | 5d | 4.0% (2022-12-21) | 0 |
| AUDJPY | Yahoo (AUDJPY=X) | 2598 | 2016-12-16 | 2026-12-09 | 9.98 | 0 | 0 | 153 | 6 | 5d | 5.8% (2025-04-07) | 1 |
| EURJPY | Yahoo (EURJPY=X) | 2597 | 2016-12-16 | 2026-12-09 | 9.98 | 0 | 0 | 141 | 7 | 5d | 3.6% (2022-12-21) | 0 |
| GBPJPY | Yahoo (GBPJPY=X) | 2597 | 2016-12-16 | 2026-12-09 | 9.98 | 0 | 0 | 118 | 7 | 5d | 3.8% (2019-01-03) | 0 |
| BTCUSD | Yahoo (BTC-USD) | 3646 | 2016-12-16 | 2026-12-09 | 9.98 | 0 | 1042 (real crypto weekend) | 0 | 0 | 1d | 37.2% (2020-03-12) | 7 |

### 2. Re-run of the same 8 variants on the deeper data

The variant list is exactly the Round 5 pre-registered list (p1, p2, p3, b1 on 4h; d1, d2, d3, d4 on daily). Nothing was added or changed. Results are below (pooled across 13 markets; "markets passing" counts markets that cleared all four gate bars).

| Variant | Timeframe / entry / stop / target | Profile | Trades | Win rate | Gross R/trade | Cost R/trade | Net R/trade | Markets passing |
|---|---|---|---:|---:|---:|---:|---:|---:|
| p1 | 4h pullback, 2.5×ATR, 2R | Exness | 1171 | 33.8% | -0.022R | 0.021R | -0.043R | 0/13 |
| p1 | 4h pullback, 2.5×ATR, 2R | JustMarkets | 1171 | 33.8% | -0.022R | 0.022R | -0.044R | 0/13 |
| p2 | 4h pullback, 3.0×ATR, 3R | Exness | 981 | 34.9% | -0.033R | 0.017R | -0.050R | 0/13 |
| p2 | 4h pullback, 3.0×ATR, 3R | JustMarkets | 981 | 34.9% | -0.033R | 0.019R | -0.052R | 0/13 |
| p3 | 4h pullback, 2.5×ATR, 5R trailing | Exness | 1171 | 33.8% | -0.020R | 0.021R | -0.041R | 0/13 |
| p3 | 4h pullback, 2.5×ATR, 5R trailing | JustMarkets | 1171 | 33.8% | -0.020R | 0.023R | -0.043R | 0/13 |
| b1 | 4h breakout, 2.5×ATR, 2R | Exness | 1037 | 36.0% | +0.015R | 0.021R | -0.005R | 0/13 |
| b1 | 4h breakout, 2.5×ATR, 2R | JustMarkets | 1037 | 36.0% | +0.015R | 0.022R | -0.007R | 0/13 |
| d1 | Daily pullback, 2.5×ATR, 2R | Exness | 809 | 32.5% | -0.083R | 0.010R | -0.093R | 0/13 |
| d1 | Daily pullback, 2.5×ATR, 2R | JustMarkets | 809 | 32.5% | -0.083R | 0.012R | -0.094R | 0/13 |
| d2 | Daily pullback, 3.0×ATR, 3R | Exness | 702 | 35.0% | -0.062R | 0.008R | -0.070R | 0/13 |
| d2 | Daily pullback, 3.0×ATR, 3R | JustMarkets | 702 | 35.0% | -0.062R | 0.010R | -0.072R | 0/13 |
| d3 | Daily breakout, 2.5×ATR, 2R | Exness | 745 | 38.8% | +0.057R | 0.011R | +0.046R | **1/13** |
| d3 | Daily breakout, 2.5×ATR, 2R | JustMarkets | 745 | 38.8% | +0.057R | 0.014R | +0.043R | **1/13** |
| d4 | Daily pullback, 2.5×ATR, 5R trailing | Exness | 808 | 32.7% | -0.081R | 0.010R | -0.091R | 0/13 |
| d4 | Daily pullback, 2.5×ATR, 5R trailing | JustMarkets | 808 | 32.7% | -0.081R | 0.012R | -0.093R | 0/13 |

**Only d3 on BTCUSD passed, on both cost profiles** (same result as Round 5 because BTCUSD already had the same Yahoo 10-year daily series): 119 trades, 44.5% win, +0.249R gross, 0.0095R cost, +0.240R net, t=2.10, 3/3 blocks. No FX/gold/silver market passed the gate on any daily variant.

Best near misses on the deeper data:

- **d3 XAUUSD:** 70 trades, 47.1% win, +0.313R gross, 0.0065R cost, +0.306R net, t=2.01, 3/3 blocks. Fails only sample size (70 < 100).
- **p1 XAUUSD (4h):** 86 trades, 46.5% win, +0.345R gross, 0.004R cost, +0.340R net, t=2.52, 3/3 blocks. Fails only sample size (86 < 100).
- **d2 BTCUSD:** 77 trades, 41.6% win, +0.295R gross, 0.0074R cost, +0.287R net, t=1.81, 3/3 blocks. Fails sample size and t-stat.
- **d1 XAUUSD:** 61 trades, +0.207R net, t=1.27. Fails sample size and t-stat.

### Detail: d3 (daily breakout, 2.5×ATR, 2R) on Exness Standard

The JustMarkets row passes with the same BTCUSD numbers (BTCUSD has no JustMarkets published row, so it uses the Exness worst figure); other markets differ only by small spread changes.

| Market | Trades | Win rate | Gross R/trade | Cost R/trade | Net R/trade | t-stat | Blocks positive | Result |
|---|---:|---:|---:|---:|---:|---:|---|---|
| BTCUSD | 119 | 44.5% | +0.249R | 0.0095R | +0.240R | 2.10 | 3/3 (0.43/0.22/0.05) | **pass** |
| XAUUSD | 70 | 47.1% | +0.313R | 0.0065R | +0.306R | 2.01 | 3/3 (0.15/0.13/0.65) | fail (70 trades) |
| XAGUSD | 96 | 36.5% | -0.033R | 0.0272R | -0.061R | -0.47 | 1/3 | fail |
| EURUSD | 47 | 42.6% | +0.127R | 0.0057R | +0.121R | 0.72 | 2/3 | fail (47 trades) |
| GBPUSD | 48 | 41.7% | +0.039R | 0.0053R | +0.034R | 0.20 | 2/3 | fail (48 trades) |
| USDJPY | 42 | 40.5% | +0.145R | 0.0067R | +0.138R | 0.81 | 2/3 | fail (42 trades) |
| AUDUSD | 48 | 35.4% | -0.064R | 0.0075R | -0.071R | -0.46 | 2/3 | fail |
| USDCAD | 46 | 34.8% | +0.023R | 0.0107R | +0.012R | 0.07 | 2/3 | fail (46 trades) |
| USDCHF | 46 | 41.3% | +0.060R | 0.0108R | +0.049R | 0.29 | 1/3 | fail (46 trades) |
| NZDJPY | 47 | 23.4% | -0.224R | 0.0159R | -0.240R | -1.58 | 0/3 | fail |
| AUDJPY | 45 | 42.2% | +0.040R | 0.0066R | +0.033R | 0.19 | 2/3 | fail (45 trades) |
| EURJPY | 48 | 37.5% | -0.047R | 0.0079R | -0.055R | -0.35 | 1/3 | fail |
| GBPJPY | 43 | 25.6% | -0.219R | 0.0071R | -0.226R | -1.45 | 0/3 | fail |

### 3. BTCUSD d3 split check

The daily BTCUSD history (2016-12-16 to 2026-12-09) was split in half by time at 2021-12-12/13. Each part was tested as its own walk with the same d3 rule, warm-up and gate. The two broker profiles give the same numbers for BTCUSD (JustMarkets falls back to the Exness BTCUSD spread). The sealed hold-out is not used.

| Part | Dates | Trades | Win rate | Gross R/trade | Cost R/trade | Net R/trade | t-stat | Blocks positive | Result |
|---|---|---:|---:|---:|---:|---:|---:|---|---|
| Early | 2016-12-16 → 2021-12-12 | 65 | 50.8% | +0.445R | 0.0154R | +0.430R | 2.70 | 3/3 (+0.579/+0.349/+0.367) | fail (65 trades, needs 100) |
| Late | 2021-12-13 → 2026-12-09 | 54 | 35.2% | -0.013R | 0.0025R | -0.015R | -0.10 | 1/3 (-0.179/-0.045/+0.196) | fail (54 trades, net, t, blocks) |

**The edge is in the earlier half, not the later half.** The early part has +0.430R net and t=2.70 but only 65 trades; the late part is flat to slightly negative (-0.015R net, t=-0.10, 1/3 blocks) with 54 trades. So the full-sample d3 BTCUSD pass is not confirmed out of sample by the later half.

### False-discovery count

Round 6 adds **212 new measured cells**: 8 re-tested variants × 13 markets × 2 profiles = 208 cells, plus the d3 BTCUSD split (2 parts × 2 profiles) = 4 cells. In variant/rule rows that is 8 re-tested variants plus 2 split rows = 10 new rows; the edge-lab total rises from 34 to **44 rows**. Every row is counted, pass or fail. One cell (d3 BTCUSD on two profiles) passed the unchanged gate; no live rule changed and no second family was tested.

### What this says

- With about 10 years of daily data, **the daily pullback variants (d1, d2, d4) have no edge after costs**: pooled net is -0.093R, -0.070R and -0.091R. Costs are low (0.008-0.012R), so the problem is the gross edge, not the broker cost.
- **Daily breakout d3 is the only variant with a positive pooled net** (+0.046R), and only BTCUSD passes the gate. XAUUSD has a strong point estimate (+0.306R net, t=2.01, 3/3 blocks) but only 70 trades, below the 100-trade bar.
- **The 4h variants still have no edge after costs** (pooled net -0.005R to -0.050R), even with 2 years of Yahoo 4h data; p1 on XAUUSD is close on every measure except sample size (86 trades).
- **BTCUSD d3 is not confirmed out of sample:** the later half has no edge. That is a reason not to promote it.
- **No live change.** The GBPUSD live rule stays as it is. The next decision is Youssef's: whether to stop this family or design a new pre-registered test for the few near misses (for example d3 on XAUUSD), without weakening the gate or touching the hold-out.

---

## Round 7 (16 December 2026) — pre-registered XAUUSD near-miss test

### Pre-registration (written before the run)

This round tests the two Round 6 near misses, and nothing else: **d3 on XAUUSD daily** and **p1 on XAUUSD 4h**. The gate, both broker cost profiles, the data source and the sealed hold-out stay exactly as in Round 6. No live rule changes, nothing is switched live, and BTCUSD d3 stays unpromoted.

**False-discovery warning.** Round 5 and Round 6 already measured 212 cells across 8 variants and 13 markets, and 44 variant/rule rows are cumulative. These two XAUUSD rows were already seen and are being re-tested with the same rules on the same data. A pass here would be much weaker evidence than the Round 4 GBPUSD pass. It could not justify a live change on its own.

**Data.** Same Yahoo Finance data as Round 6, no new data source: XAUUSD daily (`GC=F`, 10 years) and XAUUSD 4h (2 years of Yahoo 1h bars built to 4h). The sealed hold-out cut is 2026-12-10 00:00 UTC; no bar at or after that time is read. Daily cleaning is the same as Round 6: 23:00 UTC bars moved to 00:00 UTC the next day, high/low widened for tiny OHLC glitches, no bar removed.

**Fixed variants.**

- **d3 XAUUSD (daily breakout):** Daily bars. EMA(20) and EMA(50) on close. Buy setup when EMA20 > EMA50 and the close is above the highest high of the previous 20 bars. Sell setup when EMA20 < EMA50 and the close is below the lowest low of the previous 20 bars. Enter at the close of the setup bar. Stop = entry ∓ 2.5 × ATR(14, Wilder). Target = 2R (2 × stop distance). Maximum hold = 60 daily bars; if neither stop nor target hits, exit at the close of bar 60. Existing resolver stop ladder applies. Warm-up = 60 bars.
- **p1 XAUUSD (4h pullback):** 4h bars. EMA(20) and EMA(50) on close. Buy setup when EMA20 > EMA50, the bar low is ≤ EMA20, the close is > EMA20, and the close is > the previous close. Sell setup when EMA20 < EMA50, the bar high is ≥ EMA20, the close is < EMA20, and the close is < the previous close. Enter at the close of the setup bar. Stop = entry ∓ 2.5 × ATR(14, Wilder). Target = 2R. Maximum hold = 60 4h bars; if neither stop nor target hits, exit at the close of bar 60. Existing resolver stop ladder applies. Warm-up = 60 bars.

**Costs and gate.** Costs: Exness Standard and JustMarkets Standard only; no VCG. Gate unchanged: at least 100 trades, net > +0.08R per trade, t-stat ≥ 2.0, and at least 2 of 3 equal chronological blocks positive (blocks split by bar index after warm-up, trades assigned by entry bar), on **both** profiles.

**Cells fixed before running.** 2 variants × 1 market (XAUUSD) × 2 profiles = **4 cells**. Counted as **2 new variant/rule rows**; the cumulative edge-lab total rises from 44 to **46 rows**. No other market, variant or split will be run in this round.

### Results

Run with `scripts/trend-lab-r7.js` on the same Yahoo data as Round 6 (XAUUSD daily 2,510 bars, 2016-12-16 → 2026-12-09; XAUUSD 4h 3,073 bars, 2024-12-16 → 2026-12-09; hold-out cut at 2026-12-10). 4 cells measured, **0 passed the gate**. Both variants fail **only** the 100-trade bar.

| Variant | Profile | Trades | Win rate | Gross R/trade | Cost R/trade | Net R/trade | t-stat | Blocks positive | Result |
|---|---|---:|---:|---:|---:|---:|---:|---|---|
| d3 XAUUSD daily | Exness Standard | 70 | 47.1% | +0.313R | 0.006R | +0.306R | 2.01 | 3/3 (+0.145/+0.129/+0.651) | fail: 70 trades (needs 100) |
| d3 XAUUSD daily | JustMarkets Standard | 70 | 47.1% | +0.313R | 0.009R | +0.304R | 2.00 | 3/3 (+0.141/+0.127/+0.650) | fail: 70 trades (needs 100) |
| p1 XAUUSD 4h | Exness Standard | 86 | 46.5% | +0.345R | 0.004R | +0.340R | 2.52 | 3/3 (+0.186/+0.546/+0.328) | fail: 86 trades (needs 100) |
| p1 XAUUSD 4h | JustMarkets Standard | 86 | 46.5% | +0.345R | 0.006R | +0.339R | 2.50 | 3/3 (+0.184/+0.545/+0.327) | fail: 86 trades (needs 100) |

Block splits by entry bar after warm-up: d3 = 26/21/23 trades; p1 = 31/25/30 trades.

These numbers match Round 6 exactly, as expected: the variants, rules, costs and data are the same. No rule was tuned and no extra market or split was tested.

### False-discovery count

Round 7 adds **4 measured cells** (2 variants × 1 market × 2 profiles). In variant/rule rows that is **2 new rows**; the cumulative edge-lab total rises from 44 to **46 rows**. Every row is counted, pass or fail. The 212 cells already tested in Rounds 5-6 are not removed from the count.

### What this says

- **Nothing passes.** Both XAUUSD near misses still clear net, t-stat and all 3 blocks on both broker profiles, but neither reaches 100 trades (70 and 86). The gate stays unchanged.
- **No live change.** The GBPUSD live rule stays as it is. BTCUSD d3 stays unpromoted. The sealed hold-out is untouched.
- **False-discovery risk:** these two rows were already seen in Round 6 and re-tested on the same data. Even if they had reached 100 trades, a pass here would be much weaker than the Round 4 GBPUSD pass.
- The next decision is Youssef's: stop this trend/XAUUSD family, or pre-register a different family or a new data set (for example a longer intraday history) without touching the gate or the hold-out.

---

## Round 8 (16 December 2026) — pre-registered pooled time-series momentum test

### Pre-registration (written before the run)

This round starts a **different idea**: pooled time-series momentum on daily bars across the 13 markets. The zone and breakout family is closed; no variant of it is run here. The gate, both broker cost profiles, the sealed hold-out and the live rule stay unchanged. Nothing live changes even on a pass. BTCUSD d3 stays unpromoted.

**False-discovery warning.** Edge-lab now has 46 variant/rule rows and 424 measured cells from Rounds 5-7. A pass in this round would be one more test among many, so it is a weak signal on its own and cannot justify a live change without independent confirmation.

**Data.** The same Yahoo Finance daily bars as Round 6, no new source and no new hunting: 13 markets (XAUUSD, XAGUSD, EURUSD, GBPUSD, USDJPY, AUDUSD, USDCAD, USDCHF, NZDJPY, AUDJPY, EURJPY, GBPJPY, BTCUSD), about 10 years each, 2016-12-16 → 2026-12-09. Same cleaning as Round 6 (23:00 UTC bars moved to the next day, tiny OHLC glitches widened, no bar removed). The sealed hold-out cut is 2026-12-10 00:00 UTC; no bar at or after that time is read.

**Fixed variants (2).**

- **t1 — 200-day trend:** For each market, at the close of bar `i`, compute SMA200 = average of the last 200 closes (bars `i-199` to `i`). Buy signal when close `i` > SMA200; sell signal when close `i` < SMA200; no signal when equal.
- **t2 — 12-month momentum:** At the close of bar `i`, buy signal when close `i` > close `i-252`; sell signal when close `i` < close `i-252`; no signal when equal. (252 daily bars is about 12 months.)

No other filter is added: no zone, no breakout, no volatility or session filter.

**Fixed entry, stop, target and hold.**

- **Warm-up:** 252 daily bars in every market (the longer look-back of the two variants). First signal bar is index 252.
- **Entry:** Enter at the **open of the next daily bar** (`i+1`), the first bar after the signal bar. The signal uses only the close of bar `i`; no same-bar fill.
- **Stop:** entry price minus (for buys) or plus (for sells) **2.5 × ATR(14, Wilder)** measured at the signal bar `i`. This stop is fixed at entry.
- **Target:** **2R** from the actual entry open, where R is the distance from entry to stop.
- **Max hold:** **30 daily bars**, counting the entry bar as bar 1. If neither stop nor target hits, exit at the close of bar 30. No trade can enter unless all 30 bars exist before the hold-out cut; otherwise the signal is skipped.
- **Resolver:** the existing `strategies.resolve` stop ladder and fills apply (pessimistic: stop before target on the same bar; gaps through the stop fill at the bar open; stop moves to break-even at +1R and trails). Entry and exit costs follow the broker profile.
- **One position per market at a time.** After a trade exits on bar `j`, the next signal check starts at bar `j+1`. No same-bar re-entry.

**Pooling and gate.**

- For each variant and each cost profile, pool all trades from all 13 markets. Sort pooled trades by entry time (ties by symbol).
- Split the pooled trades into 3 chronological blocks of equal count: boundaries at `floor(n/3)` and `floor(2n/3)`. A block is positive if its mean net R is above 0.
- **Gate unchanged, on the pooled test only:** at least 100 pooled trades, net above **+0.08R per trade**, t-stat **≥ 2.0**, at least **2 of 3** blocks positive, and it must clear the gate on **both** Exness Standard and JustMarkets Standard costs (no VCG).
- Per-market numbers (trades, net, t-stat) are reported for information only; they do not decide the gate.

**Cells fixed before running.** 2 variants × 13 markets × 2 profiles = **52 per-market cells**, plus 2 variants × 2 profiles = **4 pooled gate cells**, for **56 new measured cells**. Counted as **2 new variant/rule rows**; the cumulative edge-lab total rises from 46 to **48 rows** (424 → 480 cells). No other variant, market, cost profile or split is run.

### Results

Run with `scripts/trend-lab-r8.js` on the same Yahoo daily data as Round 6 (13 markets, 2,509-3,646 daily bars each, 2016-12-16 → 2026-12-09; hold-out cut 2026-12-10). **56 cells measured (52 per-market + 4 pooled), 0 passed the gate.** Both variants fail the pooled net and t-stat bars. Nothing live changed, the GBPUSD-only edge and the live rule stay as they are, and BTCUSD d3 stays unpromoted.

#### Pooled test (the only gate that counts)

| Variant | Profile | Trades | Win rate | Gross R/trade | Cost R/trade | Net R/trade | t-stat | Blocks positive | Result |
|---|---|---:|---:|---:|---:|---:|---:|---|---|
| t1 SMA200 | Exness Standard | 1578 | 40.9% | +0.031R | 0.0094R | +0.021R | 0.79 | 2/3 (-0.019/+0.015/+0.067) | fail: net, t-stat |
| t1 SMA200 | JustMarkets Standard | 1578 | 40.9% | +0.031R | 0.0118R | +0.019R | 0.70 | 2/3 (-0.023/+0.013/+0.066) | fail: net, t-stat |
| t2 12-month | Exness Standard | 1583 | 41.8% | +0.055R | 0.0093R | +0.046R | 1.68 | 3/3 (+0.050/+0.042/+0.045) | fail: net, t-stat |
| t2 12-month | JustMarkets Standard | 1583 | 41.9% | +0.055R | 0.0117R | +0.043R | 1.59 | 3/3 (+0.047/+0.040/+0.044) | fail: net, t-stat |

Each pooled block holds about 526-528 trades. The pooled trade count clears 100 easily, and the blocks are positive for t2 and 2/3 for t1. The failure is the edge itself: pooled net is +0.019R to +0.046R, well below the +0.08R bar, and t is 0.70 to 1.68, below 2.0. Costs are only about 0.009-0.012R per trade, so the problem is the gross edge, not broker costs.

#### Per-market numbers (informational only; not the gate)

Exness Standard net shown with its t-stat; JustMarkets Standard net and t-stat in the last column. Win rate is the Exness figure; it can differ by 0.1-0.9 points on JustMarkets when costs flip a tiny trade across zero.

**t1 — 200-day trend**

| Market | Trades | Win rate | Gross R/trade | Exness net | Exness t | JustMarkets net | JustMarkets t |
|---|---:|---:|---:|---:|---:|---:|---:|
| XAUUSD | 125 | 45.6% | +0.190R | +0.185R | 1.81 | +0.183R | 1.78 |
| XAGUSD | 158 | 37.3% | +0.099R | +0.074R | 0.72 | +0.053R | 0.52 |
| EURUSD | 105 | 43.8% | +0.114R | +0.108R | 1.04 | +0.108R | 1.04 |
| GBPUSD | 109 | 39.4% | -0.050R | -0.055R | -0.55 | -0.055R | -0.56 |
| USDJPY | 109 | 37.6% | -0.028R | -0.034R | -0.35 | -0.036R | -0.37 |
| AUDUSD | 108 | 39.8% | -0.070R | -0.078R | -0.78 | -0.078R | -0.78 |
| USDCAD | 112 | 34.8% | -0.148R | -0.159R | -1.74 | -0.158R | -1.73 |
| USDCHF | 110 | 38.2% | -0.107R | -0.117R | -1.20 | -0.118R | -1.21 |
| NZDJPY | 112 | 43.8% | +0.056R | +0.041R | 0.42 | +0.041R | 0.42 |
| AUDJPY | 112 | 45.5% | +0.030R | +0.024R | 0.23 | +0.024R | 0.23 |
| EURJPY | 108 | 43.5% | +0.048R | +0.040R | 0.42 | +0.040R | 0.42 |
| GBPJPY | 119 | 41.2% | -0.033R | -0.040R | -0.43 | -0.040R | -0.43 |
| BTCUSD | 191 | 41.9% | +0.161R | +0.155R | 1.89 | +0.155R | 1.89 |

**t2 — 12-month momentum**

| Market | Trades | Win rate | Gross R/trade | Exness net | Exness t | JustMarkets net | JustMarkets t |
|---|---:|---:|---:|---:|---:|---:|---:|
| XAUUSD | 123 | 48.8% | +0.264R | +0.258R | 2.45 | +0.256R | 2.43 |
| XAGUSD | 159 | 40.3% | +0.159R | +0.135R | 1.33 | +0.115R | 1.14 |
| EURUSD | 112 | 45.5% | -0.015R | -0.021R | -0.22 | -0.021R | -0.22 |
| GBPUSD | 109 | 33.9% | -0.115R | -0.120R | -1.24 | -0.121R | -1.25 |
| USDJPY | 113 | 43.4% | +0.106R | +0.099R | 0.95 | +0.097R | 0.93 |
| AUDUSD | 111 | 42.3% | +0.002R | -0.006R | -0.05 | -0.006R | -0.05 |
| USDCAD | 112 | 37.5% | -0.007R | -0.017R | -0.18 | -0.016R | -0.17 |
| USDCHF | 105 | 38.1% | -0.063R | -0.073R | -0.73 | -0.074R | -0.74 |
| NZDJPY | 110 | 45.5% | +0.087R | +0.072R | 0.75 | +0.072R | 0.75 |
| AUDJPY | 110 | 44.5% | -0.014R | -0.020R | -0.21 | -0.020R | -0.21 |
| EURJPY | 111 | 39.6% | +0.028R | +0.021R | 0.21 | +0.021R | 0.21 |
| GBPJPY | 115 | 42.6% | +0.006R | -0.001R | -0.01 | -0.001R | -0.01 |
| BTCUSD | 193 | 41.5% | +0.140R | +0.134R | 1.61 | +0.134R | 1.61 |

Note: XAUUSD with t2 (12-month momentum) is the only single-market row that clears the trade, net and t bars on both profiles (123 trades, +0.256R net or better, t 2.43-2.45). It is reported for information only: the pre-registered gate is pooled, and no per-market block check was run. It is not a pass and not a live candidate without its own pre-registered test.

### False-discovery count

Round 8 adds **56 measured cells**: 52 per-market cells (2 variants × 13 markets × 2 profiles) plus 4 pooled cells (2 variants × 2 profiles). In variant/rule rows that is **2 new rows**; the cumulative edge-lab total rises from 46 to **48 rows** and from 424 to **480 measured cells**. Every cell is counted, pass or fail.

### What this says

- **This idea failed too.** Pooled daily time-series momentum has a small positive gross edge (+0.031R for t1, +0.055R for t2) that is too small to clear the +0.08R net bar, and its t-stat (0.70-1.68) is below 2.0. Both pre-registered variants fail on both broker profiles.
- **Costs are not the issue.** Broker costs are about 0.01R per trade, and pooled net drops only 0.002-0.004R between Exness and JustMarkets.
- **No live change.** The GBPUSD live rule stays as it is. BTCUSD d3 stays unpromoted. The sealed hold-out is untouched.
- **False-discovery risk:** this is row 47-48 of 48. Even a pass would have been a weak signal on its own.
- For Youssef to decide: whether to stop daily time-series momentum here, or approve one new pre-registered test of the single XAUUSD t2 observation (with its own block check and out-of-sample split) or a different data set. No product code was changed in this round.

---

## Round 9 (16 December 2026) — pre-registered XAUUSD t2 momentum confirmation test

### Pre-registration (written before the run)

This round tests one lead only: **XAUUSD with the t2 12-month momentum rule**, reported in Round 8 as informational. It is the only variant and the only market in this round. No other market, variant or split is run. The gate, both broker cost profiles, the sealed hold-out and the live rule stay unchanged. Nothing live changes even on a pass. BTCUSD d3 stays unpromoted.

**Selection-bias warning.** XAUUSD t2 was picked because it was the best single-market row among the 52 per-market cells in Round 8, after 480 cells had already been tested across Rounds 5-8. That makes it a selected lead, not a pre-specified idea. A pass here is weak evidence on its own and cannot justify a live change without independent confirmation on new data.

**Data.** The same Yahoo Finance daily bars as Round 8: XAUUSD (`GC=F`), 10 years, 2016-12-16 → 2026-12-09, same cleaning (23:00 UTC bars moved to the next day, tiny OHLC glitches widened, no bar removed). The sealed hold-out cut is 2026-12-10 00:00 UTC; no bar at or after that time is read.

**Fixed variant (t2 on XAUUSD only).**

- **Signal:** at the close of bar `i`, buy when close `i` > close `i-252`; sell when close `i` < close `i-252`; no signal when equal. (252 daily bars is about 12 months.)
- **Warm-up:** 252 daily bars. First signal bar is index 252.
- **Entry:** at the **open of the next daily bar** (`i+1`). No same-bar fill.
- **Stop:** entry minus (buy) or plus (sell) **2.5 × ATR(14, Wilder)** measured at signal bar `i`; fixed at entry.
- **Target:** **2R** from the actual entry open.
- **Max hold:** **30 daily bars**, entry bar = bar 1. Exit at the close of bar 30 if neither stop nor target hits. A signal is skipped unless all 30 bars exist before the hold-out cut.
- **Resolver:** existing `strategies.resolve` stop ladder and fills apply (stop before target on the same bar, gap fills at the open, stop moves to break-even at +1R and trails). One position at a time; after exit on bar `j`, next signal check starts at bar `j+1`.
- **Costs:** Exness Standard and JustMarkets Standard only; no VCG.

**Gate (unchanged).** At least 100 trades, net above **+0.08R per trade**, t-stat **≥ 2.0**, and at least **2 of 3** chronological blocks positive, on **both** cost profiles. If XAUUSD t2 fails any gate item, the daily momentum family is finished and no new variant is started.

**Own block check on XAUUSD.** Pool all XAUUSD trades for the variant and profile, sort by entry time, and split into 3 chronological blocks of equal count: boundaries at `floor(n/3)` and `floor(2n/3)`. A block is positive when its mean net R is above 0. The full XAUUSD series is checked this way.

**Out-of-sample split.** Split the XAUUSD daily history in half by time: the midpoint is the timestamp halfway between the first and last bar; bars before it are **Early**, bars at or after it are **Late**. Each half is tested as its own walk with its own 252-bar warm-up, the same t2 rule, resolver, costs and gate. Both halves are reported for both profiles. If the late half shows no edge, then a full-sample pass is **not confirmed**, and it is not promoted.

**Cells fixed before running.** 1 variant × 1 market × 2 profiles = **2 full-sample gate cells**, plus 2 split halves × 2 profiles = **4 split cells**, for **6 new measured cells**. Counted as **3 new rows** (the full-sample row plus the 2 split rows); the cumulative edge-lab total rises from 48 to **51 rows** (480 → **486 cells**). No other test is run.

### Results

Run with `scripts/trend-lab-r9.js` on the same Yahoo XAUUSD daily data as Round 8 (2,510 bars, 2016-12-16 → 2026-12-09; hold-out cut 2026-12-10). **6 cells measured (2 full-sample + 4 split), full-sample gate PASS on both profiles, 0 live changes.**

#### Full-sample gate (XAUUSD t2)

| Profile | Trades | Win rate | Gross R/trade | Cost R/trade | Net R/trade | t-stat | Blocks positive | Result |
|---|---:|---:|---:|---:|---:|---:|---|---|
| Exness Standard | 123 | 48.8% | +0.264R | 0.0057R | +0.258R | 2.45 | 2/3 (+0.293/-0.008/+0.490) | **PASS** |
| JustMarkets Standard | 123 | 48.8% | +0.264R | 0.0077R | +0.256R | 2.43 | 2/3 (+0.289/-0.009/+0.489) | **PASS** |

Both profiles clear all four gate items: 123 trades (needs 100+), net above +0.08R, t above 2.0, and 2 of 3 blocks positive. The middle block is slightly negative (-0.008R / -0.009R) and the first and third blocks carry the result. Block counts: 41/41/41 trades.

#### Out-of-sample split by time

Midpoint by time between the first and last bar: **2021-12-12T17:00Z**. Early = 2016-12-16 → 2021-12-10 (1,254 bars); Late = 2021-12-13 → 2026-12-09 (1,256 bars). Each half has its own 252-bar warm-up and the same t2 rule, resolver, costs and gate.

| Part | Profile | Dates | Trades | Win rate | Gross R/trade | Cost R/trade | Net R/trade | t-stat | Blocks positive | Result |
|---|---|---|---:|---:|---:|---:|---:|---:|---|---|
| Early | Exness Standard | 2016-12-16 → 2021-12-10 | 58 | 44.8% | +0.199R | 0.0084R | +0.191R | 1.23 | 3/3 (+0.023/+0.395/+0.155) | fail: 58 trades, t-stat |
| Early | JustMarkets Standard | 2016-12-16 → 2021-12-10 | 58 | 44.8% | +0.199R | 0.0115R | +0.188R | 1.21 | 3/3 (+0.019/+0.392/+0.154) | fail: 58 trades, t-stat |
| Late | Exness Standard | 2021-12-13 → 2026-12-09 | 52 | 53.8% | +0.343R | 0.0029R | +0.340R | 2.10 | 3/3 (+0.244/+0.301/+0.468) | fail: 52 trades |
| Late | JustMarkets Standard | 2021-12-13 → 2026-12-09 | 52 | 53.8% | +0.343R | 0.0041R | +0.339R | 2.10 | 3/3 (+0.243/+0.300/+0.467) | fail: 52 trades |

**The late half does show a positive edge** (+0.340R Exness, +0.339R JustMarkets, t 2.10, 3/3 blocks). It fails the split gate only on sample size (52 trades, needs 100). So the late half does **not** contradict the full-sample pass, but it also cannot confirm it on its own. The early half is positive but weak (t 1.23) with 58 trades. Both halves are below the 100-trade bar.

### False-discovery count

Round 9 adds **6 measured cells**: 2 full-sample gate cells (1 variant × 1 market × 2 profiles) plus 4 split cells (2 halves × 2 profiles). In rows that is **3 new rows** (full sample + 2 split parts); the cumulative edge-lab total rises from 48 to **51 rows** and from 480 to **486 measured cells**.

### What this says

- **XAUUSD t2 passed the full-sample gate on both broker profiles** (123 trades, +0.258R / +0.256R net, t 2.45 / 2.43, 2/3 blocks). The late half is also positive (52 trades, +0.340R / +0.339R, t 2.10, 3/3 blocks), though below 100 trades and not a standalone pass.
- **Selection bias is real.** XAUUSD t2 was picked as the best single-market row among 52 per-market cells after 480 cells were already tested. This pass is weak evidence on its own. It is a research result only.
- **No live change.** The GBPUSD live rule stays as it is. BTCUSD d3 stays unpromoted. The sealed hold-out is untouched. No new variant was started.
- For Youssef to decide: whether to test XAUUSD t2 on fresh out-of-sample data (for example after the sealed hold-out ends, or on a longer independent XAUUSD history), or stop the daily momentum family here. No product code was changed in this round.

---

## Round 10 (16 December 2026) — pre-registered confirmation of XAUUSD t2 on earlier gold data

### Pre-registration (written before the fetch and before any result)

This round is **confirmation data for a rule that already passed in-sample** in Round 9, not a new idea. The same XAUUSD t2 rule is tested on earlier Yahoo gold daily bars that were not used in Rounds 6-9 (strictly before 2016-12-16). No new variant, no rule change, no other market. The bar stays exactly the same: same gate, same two cost profiles, same resolver. Nothing live changes even on a pass. The live rule and GBPUSD-only edge stay as they are. BTCUSD d3 stays unpromoted. The sealed hold-out (2026-12-10 to 2027-01-09) is untouched.

**Count as confirmation, not a new idea.** Edge-lab stays at 51 idea rows and 486 idea-test cells. This round measures **6 confirmation cells** for the existing XAUUSD t2 rule and does not add a new idea row. No other test is run.

**Data.** Yahoo Finance daily bars for XAUUSD (`GC=F`), the same series type as Rounds 6-9, with the earliest range Yahoo gives: `interval=1d`, `range=max`. Only bars stamped strictly before **2016-12-16T00:00:00Z** are kept. No bar from 2016-12-16 onward is read or mixed in (and the hold-out is far later in any case). Same cleaning as Round 6: 23:00 UTC bars moved to 00:00 UTC the next day, close/open widening for tiny high/low glitches, duplicate timestamps dropped.

Quality checks before the test: bars, first/last date, span in years, duplicates, weekend bars, OHLC fixes, zero-range bars, missing weekdays, median/max gap, largest daily move and spike count. **Stop and report plainly, without testing or substituting another market, if** the series has zero usable bars, fewer than 1,000 daily bars or under 5 years of span (too short), median gap above 4 calendar days (not a daily series), or more than 5% zero-range bars. If the data is usable, the test runs.

**Fixed rule (same as Round 9, unchanged).**

- **Signal:** at the close of bar `i`, buy when close `i` > close `i-252`; sell when close `i` < close `i-252`; no signal when equal.
- **Warm-up:** 252 daily bars; first signal bar is index 252.
- **Entry:** at the **open of the next daily bar** (`i+1`). No same-bar fill.
- **Stop:** entry minus (buy) or plus (sell) **2.5 × ATR(14, Wilder)** measured at signal bar `i`; fixed at entry.
- **Target:** **2R** from the actual entry open.
- **Max hold:** **30 daily bars**, entry bar = bar 1. Exit at the close of bar 30 if neither stop nor target hits. A signal is skipped unless all 30 bars exist in the earlier series.
- **Resolver:** existing `strategies.resolve` stop ladder and fills apply (stop before target on the same bar, gap fills at the open, stop moves to break-even at +1R and trails). One position at a time; after exit on bar `j`, next signal check starts at bar `j+1`.
- **Costs:** Exness Standard and JustMarkets Standard only; no VCG.

**Gate (unchanged).** At least 100 trades, net above **+0.08R per trade**, t-stat **≥ 2.0**, and at least **2 of 3** chronological blocks positive, on **both** cost profiles. Blocks are 3 equal-count slices of the XAUUSD trades sorted by entry time (`floor(n/3)` and `floor(2n/3)` boundaries); a block is positive when its mean net R is above 0.

**Early/late split of the earlier period.** Split the earlier XAUUSD history in half by time at the midpoint between its first and last bar. Each half is tested as its own walk with its own 252-bar warm-up, same rule, resolver, costs and gate, and both profiles are reported.

**Cells fixed before running.** 1 variant × 1 market × 2 profiles = **2 full earlier-period gate cells**, plus 2 split halves × 2 profiles = **4 split cells**, for **6 confirmation cells**. No other test is run.

### Results

**The run stopped at the pre-registered data-quality check. No test was run.**

Yahoo `GC=F` daily with `range=max`, cut strictly before 2016-12-16, returned only **167 bars** from **2000-09-01 → 2016-12-01** (16.25 years). That is about one bar per month, not daily bars. The median gap is **31 calendar days** and the largest gap is **90 days**. The pre-registered stop rules triggered on both counts:

- too short: 167 daily bars (needs 1,000)
- not a daily series: median gap 31 calendar days (needs ≤ 4)

Full quality readout from the fetch:

| Check | Value |
|---|---:|
| Bars (strictly before 2016-12-16) | 167 |
| From → To | 2000-09-01 → 2016-12-01 |
| Span | 16.25 years |
| Duplicate timestamps | 0 |
| Weekend bars | 27 |
| OHLC widened | 4 |
| Zero-range bars | 0 (0%) |
| Missing weekdays | 4,114 |
| Median gap | 31 days |
| Max gap | 90 days |
| Largest daily change | 18.0% |
| Spikes | 0 |

Per the pre-registration, I stopped there. I did not substitute another market, another data source, or another fetch method, and I did not run the test on a monthly series.

### Cell count and what this says

- **0 cells measured.** The 6 pre-registered confirmation cells were not run because the earlier data failed the quality check. Edge-lab stays at **51 idea rows and 486 idea-test cells**; no new idea row was added.
- **XAUUSD t2 is not confirmed on earlier data.** The earlier Yahoo range that the pre-registration fixed (`range=max`) does not give usable daily gold bars before 2016-12-16. This is a data failure, not a failed strategy test. Round 9's full-sample pass remains an in-sample pass only, still weakened by selection bias.
- **No live change.** The live rule and GBPUSD-only edge stay as they are. BTCUSD d3 stays unpromoted. The sealed hold-out is untouched. No new variant was started and no product code changed.
- For Youssef to decide: allow a new pre-registered fetch of earlier gold daily data (for example an explicit date-range request or another gold data source), or stop the XAUUSD t2 family here.

---

## Round 11 (16 December 2026) — XAUUSD t2 confirmation on explicit earlier Yahoo range

### Pre-registration addendum (written before the fetch)

The Round 10 pre-registration and its stop rule stay **unchanged**: same XAUUSD t2 rule, same 6 confirmation cells, same quality bar (at least 1,000 daily bars strictly before 2016-12-16, median gap 4 calendar days or less, plus the other Round 10 checks). This round only fixes the data fetch after Round 10's `range=max` returned 167 monthly-spaced bars.

**Fetch attempt 1 (primary).** Yahoo chart API for the same gold series `GC=F`, explicit date range: `interval=1d`, `period1=2005-01-01T00:00:00Z`, `period2=2016-12-15T23:59:59Z`. Only bars stamped strictly before 2016-12-16T00:00:00Z are kept; no bar from 2016-12-16 onward is read or mixed in. Same cleaning as Round 6/10. Record the source type: Yahoo `GC=F` is COMEX gold **futures** (continuous front month), not spot XAU/USD.

**Fetch attempt 2 (only if attempt 1 still fails the quality bar).** One other free daily gold source for the same dates: Stooq daily **spot** gold (`XAUUSD`) CSV. Record the source and quality numbers, and say plainly that it is spot rather than futures. If Stooq is blocked or also fails the quality bar, stop and report that earlier confirmation is not possible with free data right now. No further source is tried.

**After data passes the quality bar.** Run the exact pre-registered Round 10 XAUUSD t2 test with the same gate and both cost profiles (Exness Standard and JustMarkets standard, no VCG): 2 full earlier-period cells plus 4 early/late split cells = 6 confirmation cells. Count only these confirmation cells; no new idea rows. Edge-lab stays at 51 idea rows and 486 idea-test cells. Nothing live changes; the sealed hold-out is untouched; BTCUSD d3 stays unpromoted.

### Results

**The run stopped at the pre-registered data-quality check again. No test was run.**

Attempt 1 (Yahoo explicit period range, `GC=F`, COMEX gold **futures**, continuous front month, 2005-01-01 → 2016-12-15, interval 1d) returned real daily bars: **3,005 bars** from **2005-01-03 → 2016-12-15** (11.95 years). Snapshot before cleaning: 2005-01-03 → 2016-12-15. It failed one pre-registered quality check: **297 zero-range bars (9.88%)**, above the 5% limit fixed in Round 10. The median gap is 1 day, so it is a daily series, and the bar count is well above 1,000.

| Check | Value |
|---|---:|
| Source | Yahoo Finance chart API, `GC=F` (gold futures) |
| Requested | `interval=1d`, `period1=2005-01-01`, `period2=2016-12-15` |
| Bars strictly before 2016-12-16 | 3005 |
| From → To | 2005-01-03 → 2016-12-15 |
| Span | 11.95 years |
| Duplicate timestamps | 0 |
| Weekend bars | 0 |
| OHLC widened | 298 |
| Zero-range bars | 297 (9.88%) — **fails ≤ 5%** |
| Missing weekdays | 147 |
| Median gap | 1 day |
| Max gap | 5 days (from 2005-11-23) |
| Largest daily move | 9.4% (2013-04-15) |
| Spikes | 3 (2008-09-17, 2009-03-19, 2013-04-15) |

Attempt 2 (the one allowed fallback): Stooq daily **spot** gold `XAUUSD` CSV for the same dates returned **HTTP 403**, so no bars were retrieved. No further source was tried.

Per the pre-registration, I stopped there. I did not relax the 5% zero-range limit and did not run the test on data that failed the bar.

### Cell count and what this says

- **0 cells measured.** The 6 pre-registered confirmation cells were not run. Edge-lab stays at **51 idea rows and 486 idea-test cells**; no new idea row was added.
- **Earlier confirmation is not possible with free data right now.** Yahoo gives daily gold futures bars for the earlier period but 9.88% of them are zero-range, above the pre-registered 5% limit. The one allowed spot fallback (Stooq) is blocked with HTTP 403. This is a data-quality failure, not a failed strategy test.
- **XAUUSD t2 remains only an in-sample Round 9 pass**, still weakened by selection bias. It has no earlier-period confirmation.
- **No live change.** The live rule and GBPUSD-only edge stay as they are. BTCUSD d3 stays unpromoted. The sealed hold-out is untouched. No new variant was started and no product code changed.
- For Youssef to decide: allow a different pre-registered quality rule for zero-range gold futures bars (for example treat them as exchange holidays/no-trade days and drop them, with the exact rule fixed first), or find a paid/reliable earlier daily spot gold source, or stop the XAUUSD t2 family here.

---

## Round 12 (16 December 2026) — XAUUSD t2 confirmation with zero-range GC=F bars dropped

### Pre-registration addendum (written before the fetch and any result)

This round keeps the Round 10 rule and the Round 11 fetch exactly as written. Only one quality rule changes, with Youssef's approval: **zero-range bars in the Yahoo `GC=F` daily series are treated as no-trade days and dropped** from the series before the test. A zero-range bar is one where open = high = low = close. No other rule or variant changes. No other fallback source is tried. The sealed hold-out is untouched and nothing live changes.

**Data.** Yahoo Finance chart API, `GC=F` daily, explicit period `period1=2005-01-01`, `period2=2016-12-15`, `interval=1d`. Only bars strictly before 2016-12-16T00:00:00Z are kept. The series is **COMEX gold futures (continuous front month), not spot XAU/USD**. Same cleaning as Round 10: 23:00 UTC bars moved to the next day, OHLC widened for tiny high/low glitches, duplicate timestamps dropped, and now zero-range bars dropped. Dropped bars are not replaced and the series is not reindexed; gaps stay as calendar gaps. Warm-up, ATR, signals and entries all use the remaining bars in order.

**Quality bar (fixed before the fetch).** After dropping the zero-range bars, stop and report without testing if: fewer than 1,000 bars remain, span under 5 years, median gap above 4 calendar days, any duplicate timestamps remain, or any weekend bars remain. Also report the count of zero-range bars dropped and all the usual checks (bars, range, OHLC widened, missing weekdays, max gap, largest move, spikes).

**Fixed test (unchanged from Round 9/10).** XAUUSD t2 only: at the close of bar `i`, buy when close `i` > close `i-252`, sell when close `i` < close `i-252`; enter at the open of bar `i+1`; stop 2.5 × ATR(14, Wilder) from the signal bar; target 2R; max hold 30 bars; existing resolver ladder; one position at a time; next signal at bar `j+1` after exit on bar `j`. Costs: Exness Standard and JustMarkets Standard only, no VCG.

**Gate (unchanged).** 100+ trades, net above +0.08R per trade, t-stat ≥ 2.0, 2 of 3 chronological blocks positive (equal-count blocks by entry time), on both profiles.

**Cells fixed before running.** 2 full earlier-period gate cells plus 4 early/late split cells = **6 confirmation cells**. Count only these confirmation cells, not new idea rows. Edge-lab stays at 51 idea rows and 486 idea-test cells.

### Results

Run with `scripts/trend-lab-r12.js`. The filtered earlier series **passed the quality bar**. The test ran on 6 confirmation cells and **failed the gate on both profiles** (t-stat below 2.0).

#### Data and quality (Yahoo `GC=F`, COMEX gold futures, not spot)

| Check | Value |
|---|---:|
| Source / type | Yahoo `GC=F`, COMEX gold futures (continuous front month), not spot |
| Requested | `interval=1d`, `period1=2005-01-01`, `period2=2016-12-15` |
| Zero-range bars dropped | 297 |
| Bars remaining | 2708 |
| From → To | 2005-01-03 → 2016-12-15 |
| Span | 11.95 years |
| Duplicate timestamps | 0 (pass) |
| Weekend bars | 0 (pass) |
| Median gap | 1 day (pass) |
| Max gap | 21 days |
| OHLC widened | 298 |
| Missing weekdays | 442 |
| Largest daily move | 9.4% |
| Spikes | 3 |

All pre-registered quality stops passed (2,708 bars ≥ 1,000, span 11.95 years ≥ 5, median gap 1 day ≤ 4, 0 duplicates, 0 weekend bars).

#### Full earlier-period gate (XAUUSD t2, gold futures data)

| Profile | Trades | Win rate | Gross R/trade | Cost R/trade | Net R/trade | t-stat | Blocks positive | Result |
|---|---:|---:|---:|---:|---:|---:|---|---|
| Exness Standard | 151 | 47.7% | +0.193R | 0.0078R | +0.185R | 1.82 | 3/3 (+0.297/+0.241/+0.021) | fail: t-stat 1.82 (needs 2.0) |
| JustMarkets Standard | 151 | 47.7% | +0.193R | 0.0107R | +0.182R | 1.80 | 3/3 (+0.294/+0.239/+0.018) | fail: t-stat 1.80 (needs 2.0) |

The full earlier period clears trade count (151), net (+0.185R / +0.182R) and blocks (3/3), but **t-stat is below 2.0 on both profiles**. Third block is weak (+0.021R / +0.018R).

#### Early/late split of the earlier period

Midpoint by time: **2010-12-25T05:00Z**. Early = 2005-01-03 → 2010-12-23 (1,235 bars); Late = 2010-12-27 → 2016-12-15 (1,473 bars), each with its own 252-bar warm-up.

| Part | Profile | Dates | Trades | Win rate | Net R/trade | t-stat | Blocks positive | Result |
|---|---|---|---:|---:|---:|---:|---|---|
| Early | Exness Standard | 2005-01-03 → 2010-12-23 | 63 | 50.8% | +0.331R | 2.02 | 3/3 (+0.453/+0.036/+0.503) | fail: 63 trades |
| Early | JustMarkets Standard | 2005-01-03 → 2010-12-23 | 63 | 50.8% | +0.327R | 2.00 | 3/3 (+0.448/+0.033/+0.501) | fail: 63 trades |
| Late | Exness Standard | 2010-12-27 → 2016-12-15 | 70 | 42.9% | +0.019R | 0.13 | 2/3 (+0.042/-0.048/+0.060) | fail: 70 trades, net, t-stat |
| Late | JustMarkets Standard | 2010-12-27 → 2016-12-15 | 70 | 42.9% | +0.016R | 0.11 | 2/3 (+0.040/-0.050/+0.057) | fail: 70 trades, net, t-stat |

The early half of the earlier period is positive (63 trades, t 2.02/2.00, 3/3 blocks) but below 100 trades. The late half (2010-2016) is flat: +0.019R / +0.016R, t 0.13/0.11, 2/3 blocks. Both halves fail 100 trades.

### Cell count and what this says

- **6 confirmation cells measured.** Counted only as confirmation; no new idea rows. Edge-lab stays at **51 idea rows and 486 idea-test cells**.
- **The earlier data does not confirm XAUUSD t2.** On Yahoo `GC=F` gold futures daily bars for 2005-2016, the full period fails the t-stat bar (1.82 Exness, 1.80 JustMarkets) and the late half (2010-2016) is flat. XAUUSD t2 therefore has only the Round 9 in-sample pass, not a second independent period passing.
- **Series type note:** this confirmation used COMEX gold futures (`GC=F`), not spot XAU/USD. Round 9 used the same futures series, so the comparison is like-for-like.
- **No live change.** The live rule and GBPUSD-only edge stay as they are. BTCUSD d3 stays unpromoted. The sealed hold-out is untouched. No new variant was started and no product code changed.
- For Youssef to decide: stop the XAUUSD t2 family here, or allow a different pre-registered test on spot gold data if a reliable earlier source is found. No live promotion.
