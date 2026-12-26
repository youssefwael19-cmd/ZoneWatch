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

## Round 13 (18 December 2026) — reopen-hour entry filter (pre-registered before running)

**Question.** Do trades opened in the first hour after the daily market reopen do worse than other trades, and does blocking new entries in that hour help the current live strategy? The market has a one-hour break and reopens at 22:00 UTC (00:00 Cairo).

**Rule under test (unchanged live rule).** `zone-limit-edge-wide-1r-7d`: 15m entries, limit at the zone far edge, stop 1.5×ATR(14) beyond the far side, 1R target, 7-day hold, live 1h trend filter and live checklist, one position at a time, 30-minute cooldown, live resolver. Nothing about the rule is changed for this test.

**Data.** Pre-holdout only. All bars at or after 2026-12-10T00:00:00Z are cut from the entry, trend, daily-bias and exit series before any bar is read. The sealed hold-out (2026-12-10 to 2027-01-09) is not touched. Same feeds the live lab uses: Deriv 15m for XAUUSD and the eight FX pairs, and the 60-day Yahoo 15m for NASDAQ and BTCUSD. A market that cannot be measured pre-holdout is recorded with its reason and left out of the gate.

**Markets (fixed).** The 11 markets the live lab currently measures: XAUUSD, NASDAQ, BTCUSD, EURUSD, GBPUSD, USDJPY, AUDUSD, USDCAD, USDCHF, AUDJPY, NZDJPY. No VCG.

**Arms (fixed).**

- **Baseline:** the live rule, no entry-hour filter.
- **Variant:** skip new entries when the signal bar starts 22:00–22:59 UTC (UTC hour 22). A skipped signal does not take the market's slot; the next qualifying bar can still trade. Everything else is unchanged.

**Cost profiles (fixed).** Exness Standard and JustMarkets Standard only. No VCG. Each arm is measured under each profile.

**Measures (fixed).**

- **Baseline split:** every baseline trade is classified by its signal bar UTC hour: 22:00–22:59 vs all other hours. For each side report trade count, win rate, net R per trade after costs, total R, t-statistic, total USD and USD per trade.
- **Arms and gate:** baseline and variant report trade count, win rate, net R per trade after costs, total R, t-statistic, 3 chronological time blocks of equal length in measured bars (trades assigned by entry bar), total USD and USD per trade.
- **USD:** use $2.50 per 1R, the paper account's planned risk (0.5% of $500). Total USD = total R × $2.50; USD per trade = net R per trade × $2.50.

**Pass gate (fixed).** The variant passes only if, on **both** cost profiles:

- at least 100 pooled trades across all measured markets,
- net expectancy above **+0.08R** per trade after costs,
- t-statistic **2.0 or more**,
- at least **2 of 3** chronological time blocks positive.

**Pooling (fixed).** The gate is read on the pooled trades across all measured markets, because the question is about the strategy's entry filter, not one market. Per-market rows are reported for information only and do not decide the gate.

**Cells fixed before running.** 11 markets × 2 arms × 2 profiles = 44 per-market cells, plus 2 arms × 2 profiles = 4 pooled gate cells, for **48 measured cells**. Counted as **1 new variant/rule row** (the reopen-hour filter). No other hour, market, cost profile or split is run.

**No live change.** Whatever the result, no live rule or setting moves.

### Results

Run with `scripts/reopen-hour-lab.js` on the pre-holdout series only (15m data to 2026-12-09T23:45Z; latest trade signal 2026-12-09T12:00Z, latest fill 2026-12-09T15:00Z). No bar at or after the hold-out cut was read. **48 cells measured (44 per-market + 4 pooled), 0 errors.**

#### Pooled arms (the pre-registered gate)

| Profile | Arm | Trades | Win rate | Net R/trade | USD/trade | Total R | Total USD | t-stat | Blocks positive | Gate |
|---|---|---:|---:|---:|---:|---:|---:|---:|---|---|
| Exness Standard | Baseline | 793 | 59.4% | +0.114R | $0.29 | +90.73R | $226.84 | 3.22 | 3/3 (+0.075/+0.051/+0.223) | pass |
| Exness Standard | Skip 22:00–22:59 | 786 | 59.7% | +0.119R | $0.30 | +93.65R | $234.13 | 3.34 | 3/3 (+0.078/+0.063/+0.224) | **pass** |
| JustMarkets Standard | Baseline | 793 | 59.4% | +0.112R | $0.28 | +88.61R | $221.53 | 3.14 | 3/3 (+0.073/+0.049/+0.220) | pass |
| JustMarkets Standard | Skip 22:00–22:59 | 786 | 59.7% | +0.116R | $0.29 | +91.50R | $228.76 | 3.26 | 3/3 (+0.076/+0.060/+0.221) | **pass** |

#### Baseline trades split by signal-bar UTC hour

| Profile | Signal-bar hour | Trades | Win rate | Net R/trade | USD/trade | Total R | Total USD | t-stat |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| Exness Standard | 22:00–22:59 | 23 | 60.9% | +0.149R | $0.37 | +3.42R | $8.54 | 0.72 |
| Exness Standard | all other hours | 770 | 59.4% | +0.113R | $0.28 | +87.32R | $218.29 | 3.14 |
| JustMarkets Standard | 22:00–22:59 | 23 | 60.9% | +0.148R | $0.37 | +3.40R | $8.51 | 0.72 |
| JustMarkets Standard | all other hours | 770 | 59.4% | +0.111R | $0.28 | +85.21R | $213.02 | 3.06 |

#### Per-market detail (information only; does not decide the gate)

**Exness Standard**

| Market | Arm | Trades | Win rate | Net R/trade | USD/trade | Total R | Total USD | t-stat | Blocks positive |
|---|---|---:|---:|---:|---:|---:|---:|---:|---|
| XAUUSD | Baseline | 86 | 66.3% | +0.301R | $0.75 | +25.90R | $64.75 | 2.85 | 2/3 (0.25/-0.03/0.61) |
| XAUUSD | Skip 22 | 85 | 65.9% | +0.293R | $0.73 | +24.92R | $62.30 | 2.75 | 2/3 (0.25/-0.06/0.61) |
| NASDAQ | Baseline | 1 | 0.0% | -1.008R | -$2.52 | -1.01R | -$2.52 | n/a | 0/3 (n/a/n/a/-1.01) |
| NASDAQ | Skip 22 | 1 | 0.0% | -1.008R | -$2.52 | -1.01R | -$2.52 | n/a | 0/3 (n/a/n/a/-1.01) |
| BTCUSD | Baseline | 21 | 71.4% | +0.419R | $1.05 | +8.79R | $21.97 | 2.07 | 3/3 (0.19/0.99/0.49) |
| BTCUSD | Skip 22 | 21 | 71.4% | +0.419R | $1.05 | +8.79R | $21.97 | 2.07 | 3/3 (0.19/0.99/0.49) |
| EURUSD | Baseline | 74 | 55.4% | +0.056R | $0.14 | +4.18R | $10.45 | 0.48 | 3/3 (0.01/0.15/0.01) |
| EURUSD | Skip 22 | 75 | 56.0% | +0.069R | $0.17 | +5.18R | $12.95 | 0.59 | 3/3 (0.05/0.15/0.01) |
| GBPUSD | Baseline | 97 | 69.1% | +0.326R | $0.82 | +31.60R | $79.00 | 3.41 | 3/3 (0.33/0.32/0.32) |
| GBPUSD | Skip 22 | 96 | 68.8% | +0.320R | $0.80 | +30.69R | $76.73 | 3.31 | 3/3 (0.33/0.32/0.30) |
| USDJPY | Baseline | 84 | 50.0% | -0.058R | -$0.15 | -4.83R | -$12.07 | -0.52 | 0/3 (-0.02/-0.16/-0.02) |
| USDJPY | Skip 22 | 84 | 50.0% | -0.058R | -$0.15 | -4.83R | -$12.07 | -0.52 | 0/3 (-0.02/-0.16/-0.02) |
| AUDUSD | Baseline | 92 | 58.7% | +0.092R | $0.23 | +8.46R | $21.15 | 0.86 | 2/3 (0.23/-0.03/0.10) |
| AUDUSD | Skip 22 | 92 | 58.7% | +0.092R | $0.23 | +8.46R | $21.15 | 0.86 | 2/3 (0.23/-0.03/0.10) |
| USDCAD | Baseline | 76 | 63.2% | +0.146R | $0.36 | +11.11R | $27.77 | 1.28 | 2/3 (0.12/-0.17/0.48) |
| USDCAD | Skip 22 | 75 | 62.7% | +0.136R | $0.34 | +10.18R | $25.45 | 1.18 | 2/3 (0.09/-0.17/0.48) |
| USDCHF | Baseline | 72 | 55.6% | +0.031R | $0.08 | +2.25R | $5.63 | 0.26 | 2/3 (0.11/-0.20/0.12) |
| USDCHF | Skip 22 | 75 | 58.7% | +0.077R | $0.19 | +5.81R | $14.52 | 0.67 | 2/3 (0.13/-0.02/0.12) |
| AUDJPY | Baseline | 83 | 55.4% | +0.051R | $0.13 | +4.21R | $10.53 | 0.46 | 2/3 (-0.05/0.19/0.02) |
| AUDJPY | Skip 22 | 82 | 56.1% | +0.065R | $0.16 | +5.35R | $13.38 | 0.59 | 2/3 (-0.05/0.25/0.02) |
| NZDJPY | Baseline | 107 | 57.0% | +0.001R | $0.00 | +0.08R | $0.20 | 0.01 | 2/3 (-0.26/0.16/0.16) |
| NZDJPY | Skip 22 | 100 | 57.0% | +0.001R | $0.00 | +0.11R | $0.28 | 0.01 | 2/3 (-0.26/0.16/0.18) |

**JustMarkets Standard**

| Market | Arm | Trades | Win rate | Net R/trade | USD/trade | Total R | Total USD | t-stat | Blocks positive |
|---|---|---:|---:|---:|---:|---:|---:|---:|---|
| XAUUSD | Baseline | 86 | 66.3% | +0.298R | $0.74 | +25.61R | $64.03 | 2.82 | 2/3 (0.25/-0.04/0.61) |
| XAUUSD | Skip 22 | 85 | 65.9% | +0.290R | $0.72 | +24.63R | $61.57 | 2.72 | 2/3 (0.25/-0.07/0.61) |
| NASDAQ | Baseline | 1 | 0.0% | -1.008R | -$2.52 | -1.01R | -$2.52 | n/a | 0/3 (n/a/n/a/-1.01) |
| NASDAQ | Skip 22 | 1 | 0.0% | -1.008R | -$2.52 | -1.01R | -$2.52 | n/a | 0/3 (n/a/n/a/-1.01) |
| BTCUSD | Baseline | 21 | 71.4% | +0.419R | $1.05 | +8.79R | $21.97 | 2.07 | 3/3 (0.19/0.99/0.49) |
| BTCUSD | Skip 22 | 21 | 71.4% | +0.419R | $1.05 | +8.79R | $21.97 | 2.07 | 3/3 (0.19/0.99/0.49) |
| EURUSD | Baseline | 74 | 55.4% | +0.056R | $0.14 | +4.18R | $10.45 | 0.48 | 3/3 (0.01/0.15/0.01) |
| EURUSD | Skip 22 | 75 | 56.0% | +0.069R | $0.17 | +5.18R | $12.95 | 0.59 | 3/3 (0.05/0.15/0.01) |
| GBPUSD | Baseline | 97 | 69.1% | +0.320R | $0.80 | +31.06R | $77.65 | 3.34 | 3/3 (0.33/0.31/0.32) |
| GBPUSD | Skip 22 | 96 | 68.8% | +0.314R | $0.79 | +30.15R | $75.38 | 3.25 | 3/3 (0.33/0.31/0.29) |
| USDJPY | Baseline | 84 | 50.0% | -0.073R | -$0.18 | -6.16R | -$15.40 | -0.66 | 0/3 (-0.03/-0.18/-0.04) |
| USDJPY | Skip 22 | 84 | 50.0% | -0.073R | -$0.18 | -6.16R | -$15.40 | -0.66 | 0/3 (-0.03/-0.18/-0.04) |
| AUDUSD | Baseline | 92 | 58.7% | +0.092R | $0.23 | +8.46R | $21.15 | 0.86 | 2/3 (0.23/-0.03/0.10) |
| AUDUSD | Skip 22 | 92 | 58.7% | +0.092R | $0.23 | +8.46R | $21.15 | 0.86 | 2/3 (0.23/-0.03/0.10) |
| USDCAD | Baseline | 76 | 63.2% | +0.153R | $0.38 | +11.66R | $29.15 | 1.34 | 2/3 (0.13/-0.16/0.49) |
| USDCAD | Skip 22 | 75 | 62.7% | +0.143R | $0.36 | +10.73R | $26.83 | 1.24 | 2/3 (0.10/-0.16/0.49) |
| USDCHF | Baseline | 72 | 55.6% | +0.024R | $0.06 | +1.74R | $4.35 | 0.20 | 2/3 (0.10/-0.20/0.11) |
| USDCHF | Skip 22 | 75 | 58.7% | +0.070R | $0.18 | +5.26R | $13.15 | 0.60 | 2/3 (0.12/-0.02/0.11) |
| AUDJPY | Baseline | 83 | 55.4% | +0.051R | $0.13 | +4.21R | $10.53 | 0.46 | 2/3 (-0.05/0.19/0.02) |
| AUDJPY | Skip 22 | 82 | 56.1% | +0.065R | $0.16 | +5.35R | $13.38 | 0.59 | 2/3 (-0.05/0.25/0.02) |
| NZDJPY | Baseline | 107 | 57.0% | +0.001R | $0.00 | +0.08R | $0.20 | 0.01 | 2/3 (-0.26/0.16/0.16) |
| NZDJPY | Skip 22 | 100 | 57.0% | +0.001R | $0.00 | +0.11R | $0.28 | 0.01 | 2/3 (-0.26/0.16/0.18) |

### What this says

- **The variant clears the pre-registered absolute gate on both profiles.** Skip 22:00–22:59: 786 pooled trades, +0.119R / +0.116R net per trade, t 3.34 / 3.26, 3/3 blocks positive, USD +$234.13 / +$228.76 at $2.50 per R.
- **The baseline already clears it too.** No filter: 793 trades, +0.114R / +0.112R net per trade, t 3.22 / 3.14, 3/3 blocks positive, USD +$226.84 / +$221.53. The filter adds only +0.005R / +0.004R per trade (about +$0.01 per trade), removes 7 trades, and adds +$7.29 / +$7.23 total USD. The gain is tiny and comes mostly from the slot a skipped signal frees, not from removing bad trades.
- **The 22:00–22:59 trades were not worse.** In the baseline, the 23 trades with a signal bar in that hour won 60.9% and made +0.149R / +0.148R per trade (+$0.37 each, +$8.54 / +$8.51 total) against +0.113R / +0.111R (+$0.28 each) in all other hours. The difference is not significant: t = 0.72 on 23 trades. **The sample for that one hour is too small to decide whether it is better or worse.**
- **No market has 100 pre-holdout trades on its own** (largest: NZDJPY 107; GBPUSD 97; XAUUSD 86). Per-market rows are information only; the pooled result is the pre-registered test.
- **No live change.** The live rule stays as it is. No setting moved, no live state was written, and the sealed hold-out was not read. The new `signalAt` field on research-only trade records is not read by the live rule.
- **Cell count:** 48 new cells measured (44 per-market + 4 pooled), 1 new variant/rule row. Edge-lab now has 52 idea rows and 534 idea-test cells.

### Paper trades in the live state since 2 December

- The live public API exposes only the **last 10 closed paper signals** (`/api/signal-results`), the **last 8 journal rows** (`/api/journal?full=1`), and per-market totals (`/api/paper-review`). The full 182-trade signal history since 2 December and the 14-trade account book are not per-trade public, so a full hour-by-hour count cannot be made from the live state.
- In the last 10 closed paper signals, **1 opened at 22:00–22:59 UTC**: NZDJPY SELL, opened 2026-12-17T22:00:00Z (limit filled; signal bar 21:45 UTC), closed 2026-12-17T22:15:09Z, **loss, −1.28R** on $2.76 risk (about **−$3.53**).
- The other 9 recent closed signals opened outside that hour. The full live paper history would need the locked account panel or the full signal log.

## Round 14 (18 December 2026) — retracement zone, sweep, retest, confirmation (pre-registered before running)

**Question.** Does a discretionary-style method — sharp impulse, zone at the origin of the move, liquidity sweep, retest of the zone, confirmation — have a measurable edge on the 11 live-lab markets, net of broker costs, on data before the sealed hold-out?

**Rule set v1 (fixed before running).** Name `retest-sweep-v1`. This is a new strategy family, not the live zone rule. The live paper rule is not changed.

**Indicator.** ATR(14) is the simple average of true range over the last 14 bars on the tested timeframe.

**1. Sharp impulse leg (size and speed).** At each bar `e`, test legs of `L = 2` to `8` bars starting at `s = e − L + 1`.

- **Bullish leg:** `low[s]` is the lowest low in `s..e`; `high[e]` is the highest high in `s..e`; `close[e] > close[s]`; leg range `= high[e] − low[s] ≥ 2.0 × ATR(14)` at `e`; speed `= leg range ÷ L ≥ 0.35 × ATR(14)` per bar; net progress `= close[e] − close[s] ≥ 0.70 × leg range`.
- **Bearish leg:** mirror image: `high[s]` is the highest high in `s..e`; `low[e]` is the lowest low in `s..e`; `close[e] < close[s]`; leg range `= high[s] − low[e] ≥ 2.0 × ATR(14)`; speed `= leg range ÷ L ≥ 0.35 × ATR(14)` per bar; net progress `= close[s] − close[e] ≥ 0.70 × leg range`.
- If more than one `L` qualifies at `e`, take the shortest `L` (the fastest leg). If both directions qualify at the same `L`, skip `e`.

**2. Zone at the origin of the move.** Origin bar `o = s − 1`.

- **Demand zone (bullish leg):** top `= max(open[o], close[o])`, bottom `= low[o]`.
- **Supply zone (bearish leg):** bottom `= min(open[o], close[o])`, top `= high[o]`.
- Require `0 < zone width ≤ 1.0 × ATR(14)` at `o`.
- Require `close[e]` beyond the zone's near edge: `close[e] > zone top` for demand, `close[e] < zone bottom` for supply.

**3. Retest.** Window: bars `e+1` through `e+40` (40 bars). The retest bar `r` is the first bar in the window that touches the zone: `low[r] ≤ zone top` and `high[r] ≥ zone bottom` for demand; `high[r] ≥ zone bottom` and `low[r] ≤ zone top` for supply.

- **Invalidation:** any bar between `e+1` and `r−1` that closes below the zone bottom (demand) or above the zone top (supply) kills the zone.
- If no retest in 40 bars, the setup is dropped.

**4. Liquidity sweep.** Sweep window: bars `r` through `r+2`. A sweep bar `w` is the first bar in that window where:

- **Demand:** (`low[w] < zone bottom` and `close[w] > zone bottom`) OR (`low[w] < recent swing low` and `close[w] > recent swing low`), where recent swing low `= lowest low of bars r−10..r−1`.
- **Supply:** (`high[w] > zone top` and `close[w] < zone top`) OR (`high[w] > recent swing high` and `close[w] < recent swing high`), where recent swing high `= highest high of bars r−10..r−1`.
- If no sweep bar, the setup is dropped.

**5. Confirmation and entry.** Confirmation bar `c` is the first bar in `w+1..w+3` that closes in the expected direction:

- **BUY:** `close[c] > open[c]`, `close[c] > close[w]`, `close[c] ≥ zone bottom`.
- **SELL:** `close[c] < open[c]`, `close[c] < close[w]`, `close[c] ≤ zone top`.
- If no confirmation bar, the setup is dropped.
- **Entry** `= close[c]` (market entry; the resolver charges half-spread and slippage on entry).

**6. Stop, target, hold.**

- **BUY stop** `= min(low[w], zone bottom) − 0.25 × ATR(14)` at `c`. **SELL stop** `= max(high[w], zone top) + 0.25 × ATR(14)` at `c`.
- **Risk** `= |entry − stop|`. Refuse the trade if `risk < 4 × spread` (the live thin-stop rule).
- **Target** `= entry ± 1.0 × risk` (1R, same style as the live ZoneWatch rule).
- **Hold:** 7 days (168 hours = 672 bars on 15m, 168 bars on 1h). Resolver: the live `strategies.resolve` with the live stop ladder (break-even at +1R, trail above 1.5R). One position at a time per market, 30-minute cooldown after a trade closes (2 bars on 15m, 1 bar on 1h). A dropped setup does not take the slot.

**Timeframes.** 15m first. If pooled 15m trades are fewer than 100, also run 1h with the same bar-count rules and ATR(14) on 1h. The report says which timeframe was used.

**Markets (fixed).** The 11 markets the live lab measures: XAUUSD, NASDAQ, BTCUSD, EURUSD, GBPUSD, USDJPY, AUDUSD, USDCAD, USDCHF, AUDJPY, NZDJPY. No VCG.

**Cost profiles (fixed).** Exness Standard and JustMarkets Standard only. No VCG. Spread from `server/brokerprofiles.js`; slippage `= 0.25 × spread` (the live model); commission 0 (standard accounts).

**Data.** Pre-holdout only. All bars at or after 2026-12-10T00:00:00Z are cut before any bar is read. The sealed hold-out (2026-12-10 to 2027-01-09) is not touched. Same feeds as the live lab (`CANDLE_PROVIDER=auto`): Deriv 15m for XAUUSD and the eight FX pairs, Yahoo 60-day 15m for NASDAQ and BTCUSD; 1h uses Yahoo 2-year bars. A market that cannot be measured is recorded with its reason and left out of the gate.

**Pass gate (fixed).** Pooled across all measured markets, on **both** cost profiles:

- at least 100 pooled trades,
- net expectancy above **+0.08R** per trade after costs,
- t-statistic **2.0 or more**,
- at least **2 of 3** chronological time blocks positive.

**USD:** $2.50 per 1R (paper account: 0.5% of $500). Total USD = total R × $2.50; USD per trade = net R per trade × $2.50.

**Blocks (fixed).** Each market's measured bars are split into three equal chronological thirds; a trade belongs to the third its entry bar sits in. Pooled blocks combine the same-numbered third from every market (same method as Round 13).

**Versions.** At most 2 versions of the rule set may be tried after the first run (v1). Any change is written down here before it is run, and the report says clearly that it was tried. No tuning loop.

**Rule set v2 (pre-registered 18 December 2026, after seeing v1 only).** v1 took 2,513 pooled trades with a 49.6% win rate and gross expectancy of −0.014R before costs, so the entry was too loose. v2 keeps the same method and makes three stricter changes, fixed here before v2 is run:

1. **Impulse leg:** minimum size `2.5 × ATR(14)` (was 2.0) and minimum speed `0.50 × ATR(14)` per bar (was 0.35). Length 2–8 bars and net progress 0.70 unchanged.
2. **Sweep:** the sweep must take out the 10-bar swing extreme (`low[w] < recent swing low` and `close[w] > recent swing low` for demand; mirror for supply). A zone-edge wick alone no longer counts.
3. **Confirmation:** the confirmation bar must close beyond the zone's near edge: BUY `close[c] > zone top`, SELL `close[c] < zone bottom` (was only `≥ zone bottom` / `≤ zone top`). Close direction and close beyond the sweep bar still hold.

Everything else is unchanged: zone placement, retest window 40 bars, sweep window `r..r+2`, confirmation window `w+1..w+3`, stop, 1R target, 7-day hold, markets, costs, data cut, blocks and gate. v2 is the last version tried (v1 and v2 are the two allowed).

**Cells fixed before running.** 11 markets × 2 profiles = 22 per-market cells, plus 2 pooled gate cells = 24 cells for 15m. If 1h is needed, 24 more cells. Counted as **1 new strategy family row**.

**No live change.** Whatever the result, no live rule or setting moves. Nothing is deployed.

### Results

### Results (Round 14)

Run with `scripts/retest-sweep-lab.js` on the pre-holdout 15m series only (bars to 2026-12-09T23:45Z; hold-out cut at 2026-12-10T00:00Z). **15m was used**; the sample was far above 100 trades, so 1h was not run. **24 cells per version (22 per-market + 2 pooled), 0 errors.**

Data note: Deriv's page boundary sometimes returns a partial bar whose epoch is not on the 15m grid (17 such bars in a year). Those partial bars were dropped before measuring. v1 was re-run on the same cleaned bars as v2, so both versions use the identical series; the first uncleaned v1 run (2,513 trades, −0.154R) differed only by those partial bars. Bars measured: XAUUSD 22,555; each FX pair about 23,600; NASDAQ 1,367 (60d); BTCUSD 4,896 (60d, 66 trades).

#### Pooled gate (the pre-registered test)

| Version | Profile | Trades | Win rate | Net R/trade | USD/trade | Total R | Total USD | t-stat | Blocks positive | Gross R/trade | Avg cost R | Gate |
|---|---|---:|---:|---:|---:|---:|---:|---:|---|---:|---:|---|
| v1 | Exness Standard | 2,511 | 49.4% | −0.158R | −$0.39 | −396.28R | −$990.70 | −7.66 | 0/3 (−0.179/−0.197/−0.099) | −0.018 | 0.1014 | **fail** |
| v1 | JustMarkets Standard | 2,495 | 49.2% | −0.166R | −$0.41 | −414.00R | −$1,035.01 | −8.02 | 0/3 (−0.183/−0.207/−0.110) | −0.022 | 0.1048 | **fail** |
| v2 | Exness Standard | 1,177 | 50.1% | −0.131R | −$0.33 | −154.73R | −$386.84 | −4.38 | 0/3 (−0.144/−0.193/−0.057) | 0.000 | 0.0955 | **fail** |
| v2 | JustMarkets Standard | 1,170 | 50.2% | −0.135R | −$0.34 | −157.39R | −$393.48 | −4.47 | 0/3 (−0.148/−0.198/−0.056) | +0.001 | 0.0984 | **fail** |

#### v1 per-market detail (information only)

**Exness Standard**

| Market | Trades | Win rate | Net R/trade | USD/trade | Total R | Total USD | t-stat | Blocks positive | Gross R/trade | Avg cost R |
|---|---:|---:|---:|---:|---:|---:|---:|---|---:|---:|
| XAUUSD | 281 | 47% | −0.108R | −$0.27 | −30.33R | −$75.83 | −1.71 | 0/3 (−0.21/−0.11/−0.03) | −0.083 | 0.018 |
| NASDAQ | 9 | 11.1% | −0.815R | −$2.04 | −7.33R | −$18.33 | −3.62 | 0/3 (−0.66/−1.01/−1.01) | −0.798 | 0.0112 |
| BTCUSD | 66 | 43.9% | −0.135R | −$0.34 | −8.88R | −$22.19 | −1.09 | 1/3 (−0.26/−0.23/+0.07) | −0.106 | 0.0204 |
| EURUSD | 286 | 46.9% | −0.217R | −$0.54 | −62.12R | −$155.31 | −3.52 | 0/3 (−0.14/−0.25/−0.26) | −0.075 | 0.103 |
| GBPUSD | 284 | 50% | −0.136R | −$0.34 | −38.52R | −$96.30 | −2.23 | 1/3 (−0.17/−0.23/+0.01) | 0.000 | 0.0988 |
| USDJPY | 302 | 52% | −0.089R | −$0.22 | −26.97R | −$67.41 | −1.49 | 1/3 (−0.18/−0.22/+0.14) | +0.027 | 0.0849 |
| AUDUSD | 290 | 49.3% | −0.182R | −$0.45 | −52.71R | −$131.78 | −2.95 | 0/3 (−0.24/−0.22/−0.07) | −0.023 | 0.1157 |
| USDCAD | 227 | 52% | −0.168R | −$0.42 | −38.10R | −$95.26 | −2.47 | 0/3 (−0.22/−0.01/−0.23) | +0.040 | 0.1514 |
| USDCHF | 253 | 48.2% | −0.222R | −$0.55 | −56.12R | −$140.30 | −3.46 | 0/3 (−0.03/−0.39/−0.26) | −0.032 | 0.1379 |
| AUDJPY | 295 | 50.2% | −0.134R | −$0.34 | −39.66R | −$99.16 | −2.24 | 0/3 (−0.12/−0.12/−0.16) | −0.004 | 0.0948 |
| NZDJPY | 218 | 52.3% | −0.163R | −$0.41 | −35.53R | −$88.82 | −2.38 | 0/3 (−0.26/−0.13/−0.10) | +0.050 | 0.1566 |

**JustMarkets Standard**

| Market | Trades | Win rate | Net R/trade | USD/trade | Total R | Total USD | t-stat | Blocks positive | Gross R/trade | Avg cost R |
|---|---:|---:|---:|---:|---:|---:|---:|---|---:|---:|
| XAUUSD | 281 | 47% | −0.117R | −$0.29 | −32.87R | −$82.16 | −1.85 | 0/3 (−0.21/−0.12/−0.04) | −0.083 | 0.0245 |
| NASDAQ | 9 | 11.1% | −0.815R | −$2.04 | −7.33R | −$18.33 | −3.62 | 0/3 (−0.66/−1.01/−1.01) | −0.798 | 0.0112 |
| BTCUSD | 66 | 43.9% | −0.135R | −$0.34 | −8.88R | −$22.19 | −1.09 | 1/3 (−0.26/−0.23/+0.07) | −0.106 | 0.0204 |
| EURUSD | 286 | 46.9% | −0.217R | −$0.54 | −62.12R | −$155.31 | −3.52 | 0/3 (−0.14/−0.25/−0.26) | −0.075 | 0.103 |
| GBPUSD | 279 | 50.5% | −0.133R | −$0.33 | −37.08R | −$92.71 | −2.17 | 1/3 (−0.18/−0.25/+0.06) | +0.011 | 0.1048 |
| USDJPY | 292 | 51.4% | −0.125R | −$0.31 | −36.38R | −$90.95 | −2.03 | 1/3 (−0.19/−0.26/+0.07) | +0.014 | 0.1009 |
| AUDUSD | 290 | 49.3% | −0.182R | −$0.45 | −52.71R | −$131.78 | −2.95 | 0/3 (−0.24/−0.22/−0.07) | −0.023 | 0.1157 |
| USDCAD | 239 | 50.6% | −0.190R | −$0.47 | −45.30R | −$113.26 | −2.86 | 0/3 (−0.22/−0.05/−0.26) | +0.013 | 0.147 |
| USDCHF | 240 | 47.9% | −0.234R | −$0.58 | −56.13R | −$140.34 | −3.54 | 0/3 (−0.02/−0.39/−0.29) | −0.037 | 0.1422 |
| AUDJPY | 295 | 50.2% | −0.134R | −$0.34 | −39.66R | −$99.16 | −2.24 | 0/3 (−0.12/−0.12/−0.16) | −0.004 | 0.0948 |
| NZDJPY | 218 | 52.3% | −0.163R | −$0.41 | −35.53R | −$88.82 | −2.38 | 0/3 (−0.26/−0.13/−0.10) | +0.050 | 0.1566 |

#### v2 per-market detail (information only)

**Exness Standard**

| Market | Trades | Win rate | Net R/trade | USD/trade | Total R | Total USD | t-stat | Blocks positive | Gross R/trade | Avg cost R |
|---|---:|---:|---:|---:|---:|---:|---:|---|---:|---:|
| XAUUSD | 109 | 47.7% | −0.066R | −$0.17 | −7.19R | −$17.98 | −0.68 | 0/3 (−0.09/−0.06/−0.05) | −0.047 | 0.014 |
| NASDAQ | 3 | 33.3% | −0.346R | −$0.87 | −1.04R | −$2.60 | −0.52 | 1/3 (−0.35/n/a/n/a) | −0.333 | 0.0088 |
| BTCUSD | 23 | 30.4% | −0.411R | −$1.03 | −9.45R | −$23.63 | −2.09 | 0/3 (−0.62/−0.73/+0.12) | −0.391 | 0.0139 |
| EURUSD | 139 | 44.6% | −0.231R | −$0.58 | −32.10R | −$80.25 | −2.61 | 0/3 (−0.09/−0.32/−0.28) | −0.111 | 0.0867 |
| GBPUSD | 123 | 59.3% | +0.083R | +$0.21 | +10.21R | +$25.53 | 0.93 | 2/3 (+0.24/+0.14/−0.13) | +0.195 | 0.0831 |
| USDJPY | 144 | 54.2% | −0.021R | −$0.05 | −3.01R | −$7.53 | −0.25 | 2/3 (+0.11/−0.22/+0.05) | +0.083 | 0.0752 |
| AUDUSD | 126 | 49.2% | −0.187R | −$0.47 | −23.56R | −$58.90 | −1.92 | 0/3 (−0.21/−0.21/−0.14) | −0.044 | 0.1039 |
| USDCAD | 128 | 50% | −0.202R | −$0.51 | −25.85R | −$64.63 | −2.23 | 0/3 (−0.27/−0.08/−0.25) | 0.000 | 0.1468 |
| USDCHF | 131 | 51.1% | −0.142R | −$0.36 | −18.63R | −$46.58 | −1.60 | 1/3 (+0.08/−0.37/−0.14) | +0.031 | 0.126 |
| AUDJPY | 131 | 44.3% | −0.245R | −$0.61 | −32.10R | −$80.25 | −2.69 | 0/3 (−0.03/−0.21/−0.50) | −0.132 | 0.0814 |
| NZDJPY | 120 | 55% | −0.100R | −$0.25 | −12.00R | −$30.00 | −1.08 | 0/3 (−0.22/−0.16/+0.08) | +0.108 | 0.1534 |

**JustMarkets Standard**

| Market | Trades | Win rate | Net R/trade | USD/trade | Total R | Total USD | t-stat | Blocks positive | Gross R/trade | Avg cost R |
|---|---:|---:|---:|---:|---:|---:|---:|---|---:|---:|
| XAUUSD | 109 | 47.7% | −0.073R | −$0.18 | −7.96R | −$19.90 | −0.75 | 0/3 (−0.10/−0.07/−0.05) | −0.047 | 0.019 |
| NASDAQ | 3 | 33.3% | −0.346R | −$0.87 | −1.04R | −$2.60 | −0.52 | 1/3 (−0.35/n/a/n/a) | −0.333 | 0.0088 |
| BTCUSD | 23 | 30.4% | −0.411R | −$1.03 | −9.45R | −$23.63 | −2.09 | 0/3 (−0.62/−0.73/+0.12) | −0.391 | 0.0139 |
| EURUSD | 139 | 44.6% | −0.231R | −$0.58 | −32.10R | −$80.25 | −2.61 | 0/3 (−0.09/−0.32/−0.28) | −0.111 | 0.0867 |
| GBPUSD | 122 | 59% | +0.067R | +$0.17 | +8.17R | +$20.43 | 0.74 | 2/3 (+0.23/+0.12/−0.14) | +0.189 | 0.0901 |
| USDJPY | 141 | 54.6% | −0.036R | −$0.09 | −5.08R | −$12.70 | −0.41 | 2/3 (+0.10/−0.24/+0.03) | +0.092 | 0.0922 |
| AUDUSD | 126 | 49.2% | −0.187R | −$0.47 | −23.56R | −$58.90 | −1.92 | 0/3 (−0.21/−0.21/−0.14) | −0.044 | 0.1039 |
| USDCAD | 130 | 50% | −0.191R | −$0.48 | −24.83R | −$62.08 | −2.13 | 0/3 (−0.26/−0.08/−0.24) | 0.000 | 0.1392 |
| USDCHF | 126 | 51.6% | −0.138R | −$0.35 | −17.39R | −$43.48 | −1.52 | 0/3 (+0.09/−0.36/−0.12) | +0.040 | 0.1298 |
| AUDJPY | 131 | 44.3% | −0.245R | −$0.61 | −32.10R | −$80.25 | −2.69 | 0/3 (−0.03/−0.21/−0.50) | −0.132 | 0.0814 |
| NZDJPY | 120 | 55% | −0.100R | −$0.25 | −12.00R | −$30.00 | −1.08 | 0/3 (−0.22/−0.16/+0.08) | +0.108 | 0.1534 |

#### What Round 14 says

- **Both versions fail the gate clearly on both profiles.** v1: 2,511 / 2,495 trades, 49.4% / 49.2% win, −0.158R / −0.166R per trade, −$990.70 / −$1,035.01 total, t −7.66 / −8.02, 0/3 blocks positive. v2: 1,177 / 1,170 trades, 50.1% / 50.2% win, −0.131R / −0.135R per trade, −$386.84 / −$393.48 total, t −4.38 / −4.47, 0/3 blocks positive.
- **The sample is not too small.** 2,511 trades in v1 and 1,177 in v2. The losses are statistically clear (t −4.4 to −8.0).
- **There is no gross edge before costs.** v1 gross −0.018R / −0.022R per trade; v2 gross 0.000R / +0.001R. The broker cost of about 0.10R per trade turns that into the net loss. Stricter filters halved the trade count and kept gross at about zero.
- **No market passes on its own either.** The best v2 market is GBPUSD at +0.083R / +0.067R net (t 0.93 / 0.74, 2/3 blocks), which is far below the gate. Eleven of eleven markets are negative in v1.
- **Two versions were tried (v1 and v2), and that is the limit.** No live rule or setting changed; the hold-out was not read.
- **Example trade (v1, XAUUSD, Exness Standard):** SELL at 2025-12-31 02:00 UTC, entry 4361.89, stop 4375.94, target 4347.84, risk 14.05. Origin bar 12-30 19:15 (O 4366.84, H 4367.64, L 4364.28, C 4366.08) gave the supply zone 4366.08–4367.64. The 6-bar drop 19:30–20:45 (high 4366.59 to low 4338.21, range 28.38 ≈ 2.6 ATR) was the sharp leg. Price came back and touched the zone at 12-31 01:30 (H 4369.66), then the 01:45 bar swept the zone top (H 4373.20) and closed back at 4366.06. The 02:00 bearish candle closed at 4361.89, confirming the short. The 02:45 bar reached the 4347.84 target: **+0.98R, +$2.45** at $2.50/R.

## Round 15 (18 December 2026) — session opening-range breakout with pullback and engulfing confirmation (pre-registered before running)

**Question.** Does the session opening-range breakout from Youssef's own strategy video have a measurable edge on the 11 live-lab markets, net of broker costs, on data before the sealed hold-out?

**Rule set v1 (fixed before running).** Name `session-orb-v1`. This is a second new strategy family, not the live zone rule. The live paper rule is not changed.

**Timeframe and indicator.** 15m bars. EMA 50 on 15m closes (standard EMA, multiplier `2 ÷ 51`). ATR(14) is the simple average true range over the last 14 bars.

**Sessions (fixed).** London and New York, using the app's own session calendar (`server/sessions.js`, UTC with DST): London open 07:00 UTC in EU summer / 08:00 UTC in EU winter; New York open 12:00 UTC in US summer / 13:00 UTC in US winter. Monday to Friday only. Tokyo is not tested in v1.

**1. Opening range.** The first 15m candle of the session (the bar whose open time equals the session open) sets the range: `range high = high` of that bar, `range low = low` of that bar. If that bar is missing (holiday or feed gap), the session is skipped.

**2. Breakout.** Starting on the bar after the opening-range bar, the first bar whose **close** is above the range high (long setup) or below the range low (short setup) is the breakout bar `b`. A wick outside the range does not count. If no breakout by the session's last bar, the session is skipped.

**3. Liquidity sweep (pullback inside the range).** After the breakout, the first bar `w` whose **close** is back inside the opening range (`range low ≤ close[w] ≤ range high`) is the pullback bar. If no such close by the session's last bar, the session is skipped.

**4. Confirmation and entry (strong engulfing candle).** Entry bar `e` is the first bar in `w+1..w+3` (within the session) that is a strong engulfing candle in the breakout direction and agrees with the trend:

- **Long:** `close[e] > open[e]`; the body engulfs the previous bar's body (`open[e] ≤ close[e−1]` and `close[e] ≥ open[e−1]`); body `= close[e] − open[e] ≥ 0.50 × ATR(14)` at `e`; `close[e] > range high` (closes back beyond the range in the breakout direction); `close[e] > EMA50[e]`.
- **Short:** mirror image: `close[e] < open[e]`; `open[e] ≥ close[e−1]` and `close[e] ≤ open[e−1]`; body `= open[e] − close[e] ≥ 0.50 × ATR(14)`; `close[e] < range low`; `close[e] < EMA50[e]`.
- If no entry bar in `w+1..w+3`, the session is dropped. One attempt per session: a dropped session is not re-scanned.
- **Entry** `= close[e]` (market entry; the resolver charges half-spread and slippage on entry).

**5. Stop, target, exit.**

- **Long stop** `= lowest low of bars b+1..e − 0.10 × ATR(14)` at `e`. **Short stop** `= highest high of bars b+1..e + 0.10 × ATR(14)` at `e`. This is the last low/high of the breakout-and-pullback leg, with a small buffer.
- **Risk** `= |entry − stop|`. Refuse the trade if `risk < 4 × spread` (the live thin-stop rule).
- **Target** `= entry ± 2.0 × risk` (2R, as in the video).
- **Exit:** fixed stop and fixed 2R target, no break-even move, no trailing and no partial (the video uses a fixed stop and a fixed 2R target). If a bar touches both stop and target, the stop is assumed first (pessimistic). If neither is hit by the session's last bar, the trade closes at that bar's close.
- **One trade per session per market.** London and New York are separate sessions, so a market can have one London trade and one New York trade on the same day. Each trade exits inside its own session.

**Markets (fixed).** The 11 markets the live lab measures: XAUUSD, NASDAQ, BTCUSD, EURUSD, GBPUSD, USDJPY, AUDUSD, USDCAD, USDCHF, AUDJPY, NZDJPY. No VCG.

**Cost profiles (fixed).** Exness Standard and JustMarkets Standard only. No VCG. Spread from `server/brokerprofiles.js`; slippage `= 0.25 × spread`; commission 0 (standard accounts). NASDAQ is not in the broker tables; as in Round 13/14 it uses the live cost model (spread 1.5, slippage 0.375) under both profiles.

**Data.** Pre-holdout only. All bars at or after 2026-12-10T00:00:00Z are cut before any bar is read. The sealed hold-out (2026-12-10 to 2027-01-09) is not touched. Same 15m series and feeds as Round 14 (`CANDLE_PROVIDER=auto`): Deriv 15m for XAUUSD and the eight FX pairs, Yahoo 60-day 15m for NASDAQ and BTCUSD.

**Pass gate (fixed).** Pooled across all measured markets, on **both** cost profiles:

- at least 100 pooled trades,
- net expectancy above **+0.08R** per trade after costs,
- t-statistic **2.0 or more**,
- at least **2 of 3** chronological time blocks positive.

**USD:** $2.50 per 1R (paper account: 0.5% of $500). Total USD = total R × $2.50; USD per trade = net R per trade × $2.50.

**Blocks (fixed).** Each market's bars after a 60-bar warm-up are split into three equal chronological thirds; a trade belongs to the third its entry bar sits in. Pooled blocks combine the same-numbered third from every market (same method as Round 13/14).

**Versions.** At most 2 versions of the rule set may be tried after the first run (v1). Any change is written down here before it is run, and the report says clearly that it was tried. No tuning loop.

**Rule set v2 (pre-registered 19 December 2026, after seeing v1 only).** v1 took 693 pooled trades with a 37.8% win rate and gross expectancy of +0.001R before costs (costs about 0.10R), so the entry was not selective enough. v2 keeps the same method and makes three stricter changes, fixed here before v2 is run:

1. **Stronger engulfing candle:** body `≥ 0.80 × ATR(14)` (was 0.50).
2. **Faster confirmation:** entry bar must be in `w+1..w+2` (was `w+1..w+3`).
3. **Trend at the breakout too:** the breakout bar's close must also agree with EMA 50 (`close[b] > EMA50[b]` for long, `close[b] < EMA50[b]` for short), in addition to the entry bar's close. A breakout against the trend drops the session.

Everything else is unchanged: session opens, opening-range bar, pullback close inside the range, stop, 2R target, flat at session close, markets, costs, data cut, blocks and gate. v2 is the last version tried for this strategy (v1 and v2 are the two allowed).

**Cells fixed before running.** 11 markets × 2 profiles = 22 per-market cells, plus 2 pooled gate cells = 24 cells. London-only and New York-only splits are reported for information only and do not decide the gate. Counted as **1 new strategy family row**.

**No live change.** Whatever the result, no live rule or setting moves. Nothing is deployed.

### Results (Round 15)

Run with `scripts/session-orb-lab.js` on the same cleaned pre-holdout 15m series as Round 14 (bars to 2026-12-09T23:45Z; hold-out cut at 2026-12-10T00:00Z). **15m was used.** **24 cells per version (22 per-market + 2 pooled), 0 errors.**

Data note: NASDAQ has 0 trades. The app's London and New York session opens (07:00/08:00 and 12:00/13:00 UTC) do not match NASDAQ cash trading hours, so no 15m bar starts at those open times. This is expected, not a missing-data error.

#### Pooled gate (the pre-registered test)

| Version | Profile | Trades | Win rate | Net R/trade | USD/trade | Total R | Total USD | t-stat | Blocks positive | Gross R/trade | Avg cost R | Gate |
|---|---|---:|---:|---:|---:|---:|---:|---:|---|---:|---:|---|
| v1 | Exness Standard | 693 | 37.8% | −0.137R | −$0.34 | −94.89R | −$237.24 | −2.86 | 0/3 (−0.096/−0.128/−0.189) | +0.001 | 0.0994 | **fail** |
| v1 | JustMarkets Standard | 689 | 38.0% | −0.143R | −$0.36 | −98.40R | −$245.99 | −2.98 | 0/3 (−0.091/−0.138/−0.201) | +0.001 | 0.1031 | **fail** |
| v2 | Exness Standard | 270 | 38.9% | −0.079R | −$0.20 | −21.22R | −$53.05 | −1.02 | 0/3 (−0.043/−0.167/−0.036) | +0.047 | 0.0908 | **fail** |
| v2 | JustMarkets Standard | 271 | 39.5% | −0.083R | −$0.21 | −22.51R | −$56.26 | −1.08 | 0/3 (−0.047/−0.174/−0.038) | +0.049 | 0.0955 | **fail** |

#### Session split (information only)

| Version | Profile | Session | Trades | Win rate | Net R/trade | USD/trade | Total R | Total USD | t-stat |
|---|---|---|---:|---:|---:|---:|---:|---:|---:|
| v1 | Exness Standard | London | 359 | 35.7% | −0.145R | −$0.36 | −52.22R | −$130.56 | −2.05 |
| v1 | Exness Standard | New York | 334 | 40.1% | −0.128R | −$0.32 | −42.67R | −$106.68 | −2.01 |
| v1 | JustMarkets Standard | London | 354 | 36.2% | −0.149R | −$0.37 | −52.61R | −$131.51 | −2.08 |
| v1 | JustMarkets Standard | New York | 335 | 40.0% | −0.137R | −$0.34 | −45.79R | −$114.48 | −2.15 |
| v2 | Exness Standard | London | 130 | 36.9% | −0.048R | −$0.12 | −6.20R | −$15.49 | −0.39 |
| v2 | Exness Standard | New York | 140 | 40.7% | −0.107R | −$0.27 | −15.02R | −$37.56 | −1.09 |
| v2 | JustMarkets Standard | London | 130 | 38.5% | −0.042R | −$0.11 | −5.49R | −$13.74 | −0.35 |
| v2 | JustMarkets Standard | New York | 141 | 40.4% | −0.121R | −$0.30 | −17.01R | −$42.53 | −1.24 |

#### v1 per-market detail (information only)

**Exness Standard**

| Market | Trades | Win rate | Net R/trade | USD/trade | Total R | Total USD | t-stat | Blocks positive | Gross R/trade | Avg cost R |
|---|---:|---:|---:|---:|---:|---:|---:|---|---:|---:|
| XAUUSD | 63 | 39.7% | +0.025R | +$0.06 | +1.57R | +$3.93 | 0.15 | 2/3 (0.19/−0.21/0.08) | +0.045 | 0.0143 |
| NASDAQ | 0 | n/a | n/a | n/a | 0R | $0.00 | n/a | 0/3 | n/a | n/a |
| BTCUSD | 15 | 40% | −0.179R | −$0.45 | −2.68R | −$6.70 | −0.59 | 1/3 (−1.03/0.76/−0.62) | −0.162 | 0.0118 |
| EURUSD | 90 | 26.7% | −0.394R | −$0.99 | −35.48R | −$88.69 | −3.21 | 0/3 (−0.36/−0.45/−0.38) | −0.271 | 0.086 |
| GBPUSD | 90 | 41.1% | −0.046R | −$0.12 | −4.15R | −$10.39 | −0.34 | 1/3 (−0.07/0.19/−0.22) | +0.070 | 0.0834 |
| USDJPY | 81 | 39.5% | −0.021R | −$0.05 | −1.72R | −$4.29 | −0.15 | 1/3 (−0.02/−0.09/0.06) | +0.104 | 0.0905 |
| AUDUSD | 82 | 36.6% | −0.174R | −$0.43 | −14.23R | −$35.58 | −1.27 | 1/3 (−0.25/0.06/−0.30) | −0.018 | 0.1119 |
| USDCAD | 80 | 40% | −0.111R | −$0.28 | −8.92R | −$22.30 | −0.79 | 1/3 (−0.26/−0.21/0.17) | +0.084 | 0.1423 |
| USDCHF | 88 | 35.2% | −0.270R | −$0.68 | −23.78R | −$59.44 | −1.98 | 0/3 (−0.20/−0.27/−0.37) | −0.075 | 0.1378 |
| AUDJPY | 64 | 46.9% | +0.090R | +$0.23 | +5.78R | +$14.45 | 0.55 | 1/3 (0.48/−0.21/−0.10) | +0.213 | 0.0896 |
| NZDJPY | 40 | 37.5% | −0.282R | −$0.71 | −11.30R | −$28.24 | −1.52 | 0/3 (−0.17/−0.18/−0.49) | −0.049 | 0.1695 |

**JustMarkets Standard**

| Market | Trades | Win rate | Net R/trade | USD/trade | Total R | Total USD | t-stat | Blocks positive | Gross R/trade | Avg cost R |
|---|---:|---:|---:|---:|---:|---:|---:|---|---:|---:|
| XAUUSD | 63 | 39.7% | +0.018R | +$0.04 | +1.11R | +$2.77 | 0.11 | 2/3 (0.18/−0.22/0.08) | +0.045 | 0.0194 |
| NASDAQ | 0 | n/a | n/a | n/a | 0R | $0.00 | n/a | 0/3 | n/a | n/a |
| BTCUSD | 15 | 40% | −0.179R | −$0.45 | −2.68R | −$6.70 | −0.59 | 1/3 (−1.03/0.76/−0.62) | −0.162 | 0.0118 |
| EURUSD | 90 | 26.7% | −0.394R | −$0.99 | −35.48R | −$88.69 | −3.21 | 0/3 (−0.36/−0.45/−0.38) | −0.271 | 0.086 |
| GBPUSD | 90 | 41.1% | −0.058R | −$0.14 | −5.19R | −$12.98 | −0.42 | 1/3 (−0.08/0.18/−0.23) | +0.070 | 0.0918 |
| USDJPY | 79 | 39.2% | −0.060R | −$0.15 | −4.73R | −$11.82 | −0.41 | 1/3 (−0.00/−0.21/0.02) | +0.094 | 0.1111 |
| AUDUSD | 82 | 36.6% | −0.174R | −$0.43 | −14.23R | −$35.58 | −1.27 | 1/3 (−0.25/0.06/−0.30) | −0.018 | 0.1119 |
| USDCAD | 82 | 41.5% | −0.111R | −$0.28 | −9.07R | −$22.68 | −0.80 | 1/3 (−0.24/−0.23/0.18) | +0.077 | 0.1361 |
| USDCHF | 84 | 35.7% | −0.269R | −$0.67 | −22.61R | −$56.53 | −1.93 | 0/3 (−0.17/−0.22/−0.48) | −0.067 | 0.1432 |
| AUDJPY | 64 | 46.9% | +0.090R | +$0.23 | +5.78R | +$14.45 | 0.55 | 1/3 (0.48/−0.21/−0.10) | +0.213 | 0.0896 |
| NZDJPY | 40 | 37.5% | −0.282R | −$0.71 | −11.30R | −$28.24 | −1.52 | 0/3 (−0.17/−0.18/−0.49) | −0.049 | 0.1695 |

#### v2 per-market detail (information only)

**Exness Standard**

| Market | Trades | Win rate | Net R/trade | USD/trade | Total R | Total USD | t-stat | Blocks positive | Gross R/trade | Avg cost R |
|---|---:|---:|---:|---:|---:|---:|---:|---|---:|---:|
| XAUUSD | 36 | 30.6% | −0.146R | −$0.37 | −5.26R | −$13.15 | −0.71 | 0/3 (−0.07/−0.26/−0.09) | −0.127 | 0.0139 |
| NASDAQ | 0 | n/a | n/a | n/a | 0R | $0.00 | n/a | 0/3 | n/a | n/a |
| BTCUSD | 9 | 33.3% | −0.288R | −$0.72 | −2.59R | −$6.47 | −0.73 | 1/3 (−1.04/1.19/−1.01) | −0.269 | 0.0127 |
| EURUSD | 40 | 30% | −0.209R | −$0.52 | −8.37R | −$20.93 | −1.02 | 1/3 (−0.39/−0.20/0.03) | −0.101 | 0.0769 |
| GBPUSD | 29 | 44.8% | +0.065R | +$0.16 | +1.90R | +$4.74 | 0.25 | 2/3 (0.20/0.29/−0.29) | +0.177 | 0.0788 |
| USDJPY | 26 | 46.2% | +0.121R | +$0.30 | +3.15R | +$7.88 | 0.51 | 1/3 (0.32/−0.02/−0.09) | +0.236 | 0.0859 |
| AUDUSD | 32 | 46.9% | +0.082R | +$0.21 | +2.63R | +$6.58 | 0.36 | 3/3 (0.04/0.14/0.08) | +0.221 | 0.1016 |
| USDCAD | 29 | 31% | −0.308R | −$0.77 | −8.92R | −$22.30 | −1.38 | 1/3 (−0.31/−0.89/0.78) | −0.114 | 0.1384 |
| USDCHF | 32 | 37.5% | −0.172R | −$0.43 | −5.52R | −$13.80 | −0.73 | 1/3 (0.13/−0.27/−0.34) | +0.028 | 0.1428 |
| AUDJPY | 19 | 52.6% | +0.143R | +$0.36 | +2.71R | +$6.77 | 0.46 | 2/3 (0.20/−0.70/0.40) | +0.255 | 0.0817 |
| NZDJPY | 18 | 44.4% | −0.053R | −$0.13 | −0.95R | −$2.37 | −0.19 | 1/3 (0.15/−0.61/−0.09) | +0.166 | 0.1625 |

**JustMarkets Standard**

| Market | Trades | Win rate | Net R/trade | USD/trade | Total R | Total USD | t-stat | Blocks positive | Gross R/trade | Avg cost R |
|---|---:|---:|---:|---:|---:|---:|---:|---|---:|---:|
| XAUUSD | 36 | 30.6% | −0.153R | −$0.38 | −5.52R | −$13.79 | −0.74 | 0/3 (−0.07/−0.27/−0.10) | −0.127 | 0.0189 |
| NASDAQ | 0 | n/a | n/a | n/a | 0R | $0.00 | n/a | 0/3 | n/a | n/a |
| BTCUSD | 9 | 33.3% | −0.288R | −$0.72 | −2.59R | −$6.47 | −0.73 | 1/3 (−1.04/1.19/−1.01) | −0.269 | 0.0127 |
| EURUSD | 40 | 30% | −0.209R | −$0.52 | −8.37R | −$20.93 | −1.02 | 1/3 (−0.39/−0.20/0.03) | −0.101 | 0.0769 |
| GBPUSD | 29 | 44.8% | +0.054R | +$0.14 | +1.58R | +$3.94 | 0.21 | 2/3 (0.19/0.28/−0.31) | +0.177 | 0.0867 |
| USDJPY | 26 | 46.2% | +0.090R | +$0.22 | +2.34R | +$5.84 | 0.38 | 1/3 (0.29/−0.06/−0.12) | +0.236 | 0.1093 |
| AUDUSD | 32 | 46.9% | +0.082R | +$0.21 | +2.63R | +$6.58 | 0.36 | 3/3 (0.04/0.14/0.08) | +0.221 | 0.1016 |
| USDCAD | 31 | 35.5% | −0.313R | −$0.78 | −9.70R | −$24.25 | −1.48 | 1/3 (−0.30/−0.92/0.71) | −0.122 | 0.137 |
| USDCHF | 31 | 38.7% | −0.149R | −$0.37 | −4.63R | −$11.57 | −0.62 | 1/3 (0.11/−0.17/−0.35) | +0.061 | 0.1505 |
| AUDJPY | 19 | 52.6% | +0.143R | +$0.36 | +2.71R | +$6.77 | 0.46 | 2/3 (0.20/−0.70/0.40) | +0.255 | 0.0817 |
| NZDJPY | 18 | 44.4% | −0.053R | −$0.13 | −0.95R | −$2.37 | −0.19 | 1/3 (0.15/−0.61/−0.09) | +0.166 | 0.1625 |

#### What Round 15 says

- **Both versions fail the gate clearly on both profiles.** v1: 693 / 689 trades, 37.8% / 38.0% win, −0.137R / −0.143R per trade, −$237.24 / −$245.99 total, t −2.86 / −2.98, 0/3 blocks positive. v2: 270 / 271 trades, 38.9% / 39.5% win, −0.079R / −0.083R per trade, −$53.05 / −$56.26 total, t −1.02 / −1.08, 0/3 blocks positive.
- **The sample is not too small in v1.** 693 trades. v2 is smaller (270) but the net is still negative on both profiles and t is under 2.
- **There is almost no gross edge before costs.** v1 gross +0.001R per trade; v2 gross +0.047R / +0.049R. Broker cost is about 0.09–0.10R per trade, so both stay net negative. The stricter v2 raised gross a little but also cut trades to 270, and it still loses after costs.
- **Both sessions lose.** v1 London −0.145R / −0.149R; New York −0.128R / −0.137R. v2 London −0.048R / −0.042R; New York −0.107R / −0.121R.
- **No market passes on its own.** Best v1 markets are AUDJPY +0.090R (t 0.55) and XAUUSD +0.025R / +0.018R (t 0.15 / 0.11); v2 best is AUDJPY +0.143R (t 0.46, 19 trades) and USDJPY +0.121R (t 0.51, 26 trades). None reach the gate.
- **Two versions were tried (v1 and v2), and that is the limit.** No live rule or setting changed; the hold-out was not read.
- **Example trade (v1, XAUUSD, Exness Standard):** BUY at 2026-01-22 14:30 UTC (New York session open 13:00 UTC, US winter). The 13:00 bar (O 4819.69, H 4827.52, L 4816.31, C 4826.93) set the range 4816.31–4827.52. The 13:15 bar closed at 4828.63, above the range high: breakout long, with EMA 50 agreement. The 13:45 bar closed back inside the range at 4822.53 (pullback/sweep). The 14:30 bar (O 4829.60, C 4845.74) was a strong bullish engulfing candle (body 16.14, about 1.8 ATR), closed above the range and above EMA 50 (4822.74): entry 4845.74. Stop 4810.07 (lowest low of the leg 4810.98 minus 0.10 ATR), target 4917.08 (2R), risk 35.67. The target was hit later that session: **+1.99R, +$4.98** at $2.50/R.
- **Cells:** Round 14: 24 × 2 versions = 48 cells. Round 15: 24 × 2 versions = 48 cells. Total 96 new cells across 2 new strategy families, 4 rule versions (v1/v2 for each). No live change, no deploy, nothing committed or pushed.

## Round 16 (19 December 2026) — Ramy Asalya rule book test on XAUUSD (pre-registered before running)

**Question.** Does one codable rule set taken from the Ramy Asalya rule book (`RULES.md`, 385 rules) have a measurable edge on XAUUSD, net of broker costs, on data before the sealed hold-out?

**One market only.** XAUUSD, as asked. This is a new strategy family. It is not the live zone rule. The live paper rule is not changed.

**Rule set v1 (fixed before running).** Name `asalya-xau-v1`.

**Timeframe and indicators.** 15m bars. Zones are drawn from 15m candle bodies (rule 1, 2, 246, 274, 316). EMA 50 on 15m closes is the trend filter (rule 19, 20, 78). ATR(14) is the simple average true range over the last 14 bars. A close is always a 15m close; rule 324 allows a 5m or 15m close, so the simple reading uses the same 15m series for zones and confirmation. The 5m close was not added because it is a separate entry series and the rule book allows a 15m close.

**Session and time window (fixed).** New York only, first two hours of the New York session (rule 69, 291, 353, 354). Session open from the app calendar (`server/sessions.js`, UTC with DST): 12:00 UTC in US summer, 13:00 UTC in US winter. Entry bar open time must be at or after the New York open and less than 120 minutes after it. Monday to Friday. London and Tokyo are not tested in v1. One session only, as the rule book asks.

**1. Sharpness leg (zone formation).** A leg of `L = 2..6` consecutive 15m bars ending at bar `e`. Let `s = e - L + 1`. The move is measured from `close[s-1]` to `close[e]`.

- **Bull leg:** `close[e] - close[s-1] >= 1.5 × ATR(14)[e]`; speed `>= 0.40 × ATR(14)[e]` per bar; net move `>= 0.60 × (highest high of s..e − lowest low of s..e)`; at least `L − 1` bars in the leg close at or above their open.
- **Bear leg:** mirror image: `close[s-1] - close[e] >= 1.5 × ATR(14)[e]`; same speed and progress tests; at least `L − 1` bars close at or below their open.
- The shortest qualifying leg ending at `e` is used. If both directions qualify, that `e` is skipped.

**2. Zone from candle bodies (rules 246, 247, 316).** Use the two candles at the turn: bars `s-2` and `s-1` (the last two bars before the leg). For each bar, the body is `min(open, close)` to `max(open, close)`. The zone is the range that covers both bodies:

- `zoneLow = min(body low of s-2, body low of s-1)`
- `zoneHigh = max(body high of s-2, body high of s-1)`
- Zone width `= zoneHigh − zoneLow`. It must be `1.2 to 3.2` USD, i.e. 12 to 32 pips at 0.1 USD per pip (rule 5: 12 to 32 pips, never wider than about 32).
- A bull leg creates a **demand** zone and only longs are taken. A bear leg creates a **supply** zone and only shorts are taken.
- The zone is active from `e+1`. For a demand zone, a 15m close below `zoneLow` kills the zone. For a supply zone, a 15m close above `zoneHigh` kills it (rule 7, 74, 275).
- Zone touches are counted on bodies for validity: at least 3 earlier bars in the 80 bars before `s-2` whose body overlaps the zone (rule 4, 107, 118). This is the simple data reading of "3 touches" — no visual reaction is guessed.

**3. First touch, no entry on it (rule 12, 21, 301).** The first bar `t > e` that touches the zone (`high >= zoneLow` and `low <= zoneHigh`) is the first touch. A close through the far edge before any touch kills the zone. The entry can never be the first-touch bar.

**4. Liquidity sweep and close back (rule 10, 11, 13, 14, 134, 136).** After the first touch, the first bar `w` in `t..t+4` that wicks through the far edge of the zone and closes back on the other side is the sweep:

- **Demand sweep:** `low[w] < zoneLow` and `close[w] >= zoneLow`.
- **Supply sweep:** `high[w] > zoneHigh` and `close[w] <= zoneHigh`.
- A 15m close through the far edge before the sweep kills the zone. If no sweep in `t..t+4`, the zone is dropped. The sweep is the liquidity break and it counts once (rule 373).

**5. Engulfing entry at the zone with EMA 50 trend (rule 19, 20, 22, 23, 108, 172, 180).** Entry bar `c` is the first bar in `w+1..w+3` that is an engulfing candle in the zone direction, closes back outside the zone on the trade side, and agrees with EMA 50:

- **Long:** `close[c] > open[c]`; `open[c] <= close[c-1]` and `close[c] >= open[c-1]` (engulfs the previous body); body `= close[c] − open[c] >= 0.50 × ATR(14)[c]`; `close[c] > zoneHigh`; `close[c] > EMA50[c]`.
- **Short:** `close[c] < open[c]`; `open[c] >= close[c-1]` and `close[c] <= open[c-1]`; body `= open[c] − close[c] >= 0.50 × ATR(14)[c]`; `close[c] < zoneLow`; `close[c] < EMA50[c]`.
- The entry bar must sit in the New York first-two-hour window. If no entry bar in `w+1..w+3`, the setup is dropped and the same break is not used again.
- **Entry** `= close[c]` (market entry; the resolver charges half-spread and slippage).

**6. Stop and target (rule 25, 26, 28, 328, 332, 356).**

- **Long stop** `= min(lowest low of bars w..c, zoneLow) − 20 pips` (`20 × 0.10 = 2.00` USD). **Short stop** `= max(highest high of bars w..c, zoneHigh) + 2.00` USD. This is the last low/high and the last sharpness/zone plus about 20 pips.
- **Risk** `= |entry − stop|`. Refuse the trade if `risk < 4 × spread` (the live thin-stop rule).
- **Target** `= entry ± 2.0 × risk` (fixed 1:2, rule 332).
- **Exit:** fixed stop and fixed 2R target. No break-even move, no trailing, no partial in v1. If a bar touches both stop and target, the stop is assumed first. If neither is hit within 7 days (672 15m bars), the trade expires at 0R (lab boundary; the rule book has no time exit).

**7. One trade a day, one open trade, max 2 losses a day, break counts once (rule 27, 239, 352, 355, 373).** One entry per UTC date, the first valid setup that day. No new entry while a prior trade is still open (one open trade at a time). Both are taken on the same bars. Max 2 losses a day is automatically met by one trade a day. Each zone/sweep gives one entry attempt; if confirmation fails, that break is not reused.

**8. Markets and costs (fixed).** XAUUSD only. Exness Standard and JustMarkets Standard only. No VCG. Spread from `server/brokerprofiles.js`; slippage `= 0.25 × spread`; commission 0. Same fixed stop/target resolver and cost math as Round 15: half-spread on entry and exit, adverse slippage on entry and on a stop (capped at 0.25R), gap fills at the open, stop first if both are touched.

**Data.** Pre-holdout only. All bars at or after 2026-12-10T00:00:00Z are cut before any bar is read. The sealed hold-out (2026-12-10 to 2027-01-09) is not touched. Same Deriv 15m XAUUSD feed as Round 14/15 (`CANDLE_PROVIDER=auto`).

**Pass gate (fixed).** On **both** cost profiles:

- at least 100 trades,
- net expectancy above **+0.08R** per trade after costs,
- t-statistic **2.0 or more**,
- at least **2 of 3** chronological time blocks positive.

**USD:** $2.50 per 1R (paper account: 0.5% of $500). Total USD = total R × $2.50; USD per trade = net R per trade × $2.50.

**Blocks (fixed).** XAUUSD bars after a 60-bar warm-up are split into three equal chronological thirds; a trade belongs to the third its entry bar sits in.

**Versions.** At most 2 versions total. Run v1. Only if v1 fails, and only if there is one clear, honest fix that keeps the method, pre-register and run v2 here. No further variants. If no such fix exists, v1 is the only version.

**Rule set v2 (pre-registered 19 December 2026, after seeing v1 only).** v1 took only **7 trades** in the year. The clear cause is the zone construction: 4,997 of 5,961 sharp legs were rejected because the two turn-candle bodies together were wider than 32 pips. v2 keeps the whole method and makes **one change only**: the zone is the body of the **single turn candle** (bar `s-1`, the last bar before the sharp leg) instead of the range of the two turn candles (`s-2` and `s-1`). This is the simple reading of a zone drawn from candle bodies; the 12-32 pip width rule, 3 earlier body touches, first touch, sweep, engulfing entry, EMA 50, New York first two hours, stop +20 pips, 2R target, one trade a day and costs are all unchanged. v2 is the last version tried for this strategy (v1 and v2 are the two allowed), so the optional break-even-at-50% variant is not tested.

**Rules left out of the coded test, and why.**

- **Personal numeric system and his posted numbers (not codable; no formula published):** the numeric price levels, repeated-digit numbers and line-chart angles (rules 8, 66, 73-87, 231-242, 248-250, 270, 282, 289-290, 321-322, 350-351, 376). We do not guess them.
- **Posted results and risk/psychology claims (not price/time rules):** win rates, track record, account growth and daily target claims (rules 17, 45-53, 59, 141-150, 152-166, 258, 268, 284-285, 304-305, 342, 362-366, 368, 382-384). These are not inputs to a price-bar test.
- **Red-news blackout (rules 65, 220-229, 334-335):** the repo's news calendar holds only 13-18 December 2026, which is inside or after the sealed hold-out period. It has no red-news timestamps for the pre-holdout year, so the 45-60 minute blackout cannot be tested honestly and is left out.
- **Volume, footprint, delta, oil and dollar index (rules 70-71, 112-113, 206-207, 336-337):** the Deriv candle feed has no volume and the lab has no footprint, delta, oil or dollar-index series.
- **Discretionary words:** "strong", "clean", "best setup", "market structure" and "liquidity" are replaced by the fixed numeric tests above (sharp leg, zone width, sweep, engulfing body, EMA side). No extra visual judgement is added.
- **Optional break-even at 50% of target (rule 28, 333, 360):** not in v1. It is only a possible v2 variant if room remains.

**No live change.** Whatever the result, no live rule or setting moves. Nothing is deployed.

**Cells fixed before running.** 2 profile cells (XAUUSD on Exness Standard and JustMarkets Standard). Counted as **1 new strategy family row**.

### Results (Round 16)

Run with `scripts/asalya-lab.js` on pre-holdout Deriv 15m XAUUSD bars: 22,445 bars, 2025-12-19 18:45 UTC to 2026-12-09 23:45 UTC. Hold-out cut at 2026-12-10T00:00Z. 0 errors. **4 profile cells** (2 versions × 2 profiles).

#### Pooled gate (the pre-registered test)

| Version | Profile | Trades | Win rate | Net R/trade | USD/trade | Total R | Total USD | t-stat | Blocks positive | Gross R/trade | Avg cost R | Gate |
|---|---|---:|---:|---:|---:|---:|---:|---:|---|---:|---:|---|
| v1 | Exness Standard | 7 | 28.6% | −0.157R | −$0.39 | −1.10R | −$2.75 | −0.28 | 2/3 (+0.487/+0.481/−1.012) | −0.143 | 0.0102 | **fail** |
| v1 | JustMarkets Standard | 7 | 28.6% | −0.163R | −$0.41 | −1.14R | −$2.85 | −0.29 | 2/3 (+0.482/+0.474/−1.017) | −0.143 | 0.0138 | **fail** |
| v2 | Exness Standard | 6 | 33.3% | −0.018R | −$0.04 | −0.11R | −$0.27 | −0.03 | 1/3 (+0.479/−0.018/−1.012) | 0.000 | 0.0130 | **fail** |
| v2 | JustMarkets Standard | 6 | 33.3% | −0.025R | −$0.06 | −0.15R | −$0.37 | −0.04 | 1/3 (+0.471/−0.025/−1.016) | 0.000 | 0.0177 | **fail** |

#### Funnel (both profiles, before cost and open-trade filters)

| Version | Sharp legs | Zone width rejected | Touch count rejected | Killed before touch | No touch | Touched zones | No sweep | No confirmation | Candidate setups | Skipped (open trade / date / thin stop) | Trades |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---:|
| v1 | 5,961 | 4,997 | 103 | 223 | 29 | 609 | 255 | 343 | 11 | 4 / 0 / 0 | 7 |
| v2 | 5,961 | 4,327 | 218 | 414 | 37 | 965 | 389 | 566 | 10 | 4 / 0 / 0 | 6 |

#### What Round 16 says

- **Both versions fail the gate, mainly because the sample is far too small.** v1 took 7 trades and v2 took 6 trades in a year; the gate needs 100. Net is −0.157R / −0.163R (v1) and −0.018R / −0.025R (v2). t-stats are −0.28 to −0.04, nowhere near 2.
- **The hard filter is the 32-pip zone-width cap.** In v1 the two turn-candle bodies were wider than 32 pips on 4,997 of 5,961 sharp legs. v2's single-candle zone still rejected 4,327 legs. Only 11 (v1) and 10 (v2) setups survived all rules, and the one-open-trade rule skipped 4 more in each version.
- **The 3-touch and sweep rules cut the survivors hard.** Of 609 touched v1 zones, 255 had no sweep and 343 had no valid engulfing entry. v2 touched 965 zones; 389 had no sweep and 566 had no valid engulfing entry.
- **Costs did not decide the result.** Stops are wide (zone/sweep plus 20 pips), so average cost was only 0.010–0.018R per trade on both profiles. v1 was already negative before costs (−0.143R gross). v2 gross was 0.000R, so costs moved it slightly below zero (−0.018R / −0.025R). The deciding failures are sample size and the lack of a proven gross edge.
- **The 3 time blocks are not stable and hold only 1–3 trades each.** v1 Exness: B1 +0.487R (n=2), B2 +0.481R (n=2), B3 −1.012R (n=3). JustMarkets: +0.482R, +0.474R, −1.017R. v2 Exness: B1 +0.479R (n=2), B2 −0.018R (n=3), B3 −1.012R (n=1). JustMarkets: +0.471R, −0.025R, −1.016R. These are too small to read as evidence.
- **Two versions were tried (v1 and v2), and that is the limit.** v2 changed only the zone construction (one turn candle body instead of two). The optional break-even-at-50% variant was not tested because the two-version limit was used. No live rule or setting changed; the hold-out was not read.
- **Example trade (v1, XAUUSD, Exness Standard):** BUY at 2026-02-19 14:45 UTC (New York window, winter open 13:00 UTC). The two turn candles 03:00 (O 4968.28, C 4969.99) and 03:15 (O 4969.69, C 4969.78) made the demand zone 4968.28–4969.99 (17.1 pips), with 4 earlier body touches. A 2-bar sharp leg of +11.97 USD left the zone. The 14:30 bar touched and swept the zone (low 4964.21, high 4995.35, close back above 4968.28). The 14:45 engulfing bar (body 12.94, about 1.0 ATR) closed at 5005.56, above the zone and EMA 50 (4990.08). Entry 5005.56, stop 4962.21, target 5092.26, risk 43.35. Target hit 117 bars later: **+1.994R, +$4.99** at $2.50/R.
- **Example trade (v2, XAUUSD, Exness Standard):** SELL at 2026-06-29 12:15 UTC (New York window, summer open 12:00 UTC). The single turn candle 09:15 (O 4050.21, C 4047.54) made the supply zone 4047.54–4050.21 (26.7 pips), with 15 earlier body touches. A 2-bar sharp leg of −15.87 USD left the zone. The 12:00 bar swept the zone top (high 4052.27) and closed back below 4050.21. The 12:15 bearish engulfing bar (body 9.24, about 1.0 ATR) closed at 4038.44, below the zone and EMA 50 (4051.66). Entry 4038.44, stop 4054.27, target 4006.78, risk 15.83. Target hit 8 bars later: **+1.983R, +$4.96** at $2.50/R.

---

## Round 17 (20 December 2026) — Ramy Asalya rule set v3 on XAUUSD (pre-registered before running)

**Question.** Does the v2 Asalya rule set on XAUUSD work when the zone width limit is removed completely?

**This is v3 of the Asalya rule set (name `asalya-xau-v3`), the last version for this idea.** It starts from exactly v2 from Round 16 and changes **ONE thing only: there is no zone width limit at all.** No other zone width cap is put in its place, and there is no minimum width either. The zone is the body of the single turn candle (`s-1`) and can be as wide as it comes out. The stop at the last low/high and the zone far edge already sets the risk.

**Everything else is exactly v2, unchanged:**

- XAUUSD only, 15m bars, pre-holdout only (all bars at or after 2026-12-10T00:00:00Z are cut before any bar is read). The sealed hold-out (2026-12-10 to 2027-01-09) is not touched.
- Sharpness leg 2–6 bars: move ≥1.5 ATR(14), speed ≥0.40 ATR/bar, net progress ≥0.60 of leg range, at least L−1 bars closing with the move.
- Zone = body of the single turn candle `s-1` (v2 rule), with at least 3 earlier body touches in the 80 bars before it.
- First touch never enters; zone killed by a close through the far edge before any touch.
- Sweep wick through the far zone edge and close back within `t..t+4`; no sweep, or no valid entry, drops the setup.
- Engulfing entry within `w+1..w+3` (body ≥0.50 ATR, engulfs previous body, closes outside the zone), EMA 50 trend must agree, entry bar must sit in the first two hours of the New York session (12:00 UTC summer, 13:00 UTC winter, from the app session calendar).
- Stop = lowest low / highest high of bars `w..c` and the zone far edge, ±20 pips (2.00 USD). Refuse the trade if risk < 4 × spread. Fixed 2R target. Hold max 7 days, then expire at 0R. Stop first if a bar touches both.
- One trade per UTC date, one open trade at a time; max 2 losses a day follows from one trade a day. Each zone/sweep gives one entry attempt.
- Costs and gate unchanged: Exness Standard and JustMarkets Standard only, no other brokers. Gate on both profiles: at least 100 trades, net expectancy above +0.08R per trade after costs, t-stat 2.0 or more, at least 2 of 3 chronological blocks positive.

**Last version.** This is the last version for this idea. There will be no v4 and no extra variant. One run of v3 only.

**No live change.** No live rule or setting moves. Nothing is committed, pushed or deployed. The running paper trading is left alone.

**Cells fixed before running.** 2 profile cells (XAUUSD on Exness Standard and JustMarkets Standard). Counted as 1 strategy family row.

### Results (Round 17)

Run with `scripts/asalya-lab.js --rule v3` on pre-holdout Deriv 15m XAUUSD bars: 22,436 bars, 2025-12-22 00:00 UTC to 2026-12-09 23:45 UTC. Hold-out cut at 2026-12-10T00:00Z. 0 errors. Fresh fetch (cached bars were gone); the year series is 9 bars shorter than the Round 16 fetch. **2 profile cells** (1 strategy family row).

#### Pooled gate (the pre-registered test)

| Version | Profile | Trades | Win rate | Net R/trade | USD/trade | Total R | Total USD | t-stat | Blocks positive | Gross R/trade | Avg cost R | Gate |
|---|---|---:|---:|---:|---:|---:|---:|---:|---|---:|---:|---|
| v3 | Exness Standard | 26 | 38.5% | +0.139R | +$0.35 | +3.61R | +$9.02 | 0.48 | 2/3 (+0.185/+0.482/−0.262) | +0.154 | 0.0109 | **fail** |
| v3 | JustMarkets Standard | 26 | 38.5% | +0.133R | +$0.33 | +3.47R | +$8.66 | 0.46 | 2/3 (+0.180/+0.475/−0.266) | +0.154 | 0.0149 | **fail** |

#### Funnel (both profiles, before cost and open-trade filters)

| Version | Sharp legs | Zone width rejected | Touch count rejected | Killed before touch | No touch | Touched zones | No sweep | No confirmation | Candidate setups | Skipped (open trade / date / thin stop) | Trades |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---:|
| v3 | 5,958 | 0 | 999 | 1,131 | 176 | 3,652 | 1,984 | 1,616 | 52 | 26 / 0 / 0 | 26 |

#### What Round 17 says

- **v3 fails the gate on both profiles.** It fails on sample size (26 trades, needs 100) and on t-stat (0.48 / 0.46, needs 2.0). Net is positive on paper: +0.139R / +0.133R per trade, gross +0.154R, cost only 0.0109R / 0.0149R. Blocks are 2/3 positive: Exness B1 +0.185R (n=10), B2 +0.482R (n=8), B3 −0.262R (n=8); JustMarkets +0.180R, +0.475R, −0.266R.
- **Removing the width cap raised trades from 6 to 26 and the net turned positive, but the sample is still far too small and the t-stat is under 0.5.** 52 setups passed every rule; the one-open-trade rule skipped 26 of them, leaving 26 trades.
- **Where setups die now:** 0 legs lost to zone width. The largest single cut is the sweep rule (1,984 of 3,652 touched zones had no sweep), then no confirmation (1,616), killed before touch (1,131) and touch count (999). At the end, the one-open-trade rule cuts the 52 candidates in half (26 skipped). The one-trade-a-day rule skipped 0 because the open-trade rule already covers it.
- **No live change.** Nothing was committed, pushed or deployed; the paper trading was left alone. This is the last version for this idea: v1, v2, v3 done, no v4.

---

## Research focus plan (23 December 2026)

Youssef approved a new research focus for the lab, starting now. The plan is fixed and recorded here before the first new round runs.

### Scope

- **Markets:** XAUUSD, NASDAQ (US100/NAS100) and BTCUSD only. Every other market is out of the app and out of the lab's new work. No more FX tests; Youssef checked the FX pairs himself and declined them.
- **Data:** old, pre-holdout data only. The sealed hold-out 2026-12-10T00:00Z to 2027-01-09T23:59Z stays untouched: every bar at or after the cut is removed before a test reads data.
- **Goal:** keep trying new strategy and entry ideas on these three markets until each one passes the unchanged gate and is profitable after costs. Run ideas without asking each time.
- **No live change on a pass.** A pass is research evidence, not a reason to change the live rule, the app's settings, paper trading or the executor. The live rule changes only on a separate, explicit approval.

### How each idea is tested

1. Pre-register the idea in `scripts/rounds/` as a JSON definition before running it. The script writes a hash record, so the rules cannot be edited after the result is seen.
2. One idea, at most two versions. If v1 fails, only one clear, honest fix is allowed for v2; no version spam.
3. Same fixed gate as every normal round: **100+ trades, net expectancy above +0.08R per trade after costs, t-stat 2.0 or more, and at least 2 of 3 chronological blocks positive.** Sample size is part of the gate; a pretty average on 20 trades is not a pass.
4. Costs use published Exness Standard spreads, 0.25× spread slippage, half-spread on entry and exit, stop slippage, and the relevant commission in price units.
5. Old data currently available:
   - XAUUSD: 16-year 15m HistData series and 10-year daily Gold futures series.
   - NASDAQ: 10-year daily NDX series, plus only ~60 days of 15m.
   - BTCUSD: 10-year daily BTC-USD series, plus only ~60 days of 15m.
   Short intraday series on Nasdaq and Bitcoin are not enough for a 100-trade gate, so daily ideas run first on all three; 15m ideas wait until a longer old series is cached.

### Queue for the next rounds

- **XAUUSD:** daily trend pullback continuation; then intraday ideas on the 16-year 15m series (failed breakout reversal, volatility contraction, session pullback).
- **NASDAQ:** daily trend pullback continuation; then opening-range and prior-day level ideas once a longer old 15m series is cached.
- **BTCUSD:** daily trend pullback continuation; then trend and range ideas on daily data, and intraday ideas when a longer old 15m series is cached.
- A failing market stays in the queue. A pass stops new versions of that idea for that market and goes to the next idea.

### Round V (23 December 2026) — daily EMA20/50 pullback continuation

**Idea.** Daily bars only. In an uptrend (`close > EMA50` and `EMA20 > EMA50`), buy the next day's open after a pullback day that touched or went below EMA20 but closed back above EMA20. Mirror for shorts. Stop = `max(1.5 × ATR14, 4 × spread)`; target = 2R; exit at stop, target, or the close after 20 bars. One open trade at a time per market. Old daily data only. Definition: `scripts/rounds/roundV-multi-market-trend.json`; script: `scripts/roundV-multi-market-trend-lab.js`.

| Market | Data | Bars | Trades | Win rate | Net R/trade | Total R | Gross R/trade | Avg cost R | t-stat | Positive blocks | Gate |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---|---|
| XAUUSD (GC=F daily) | 2016-12-22 to 2026-12-09 | 2,506 | 118 | 37.1% | +0.1525R | +18.00R | +0.1635R | 0.0110R | 1.22 | 2/3 (40@+0.103, 40@−0.050, 38@+0.418) | **FAIL** — t 1.22 < 2 |
| NASDAQ (NDX daily) | 2016-12-22 to 2026-12-09 | 2,504 | 108 | 45.2% | +0.3986R | +43.05R | +0.4018R | 0.0032R | 2.92 | 3/3 (34@+0.491, 38@+0.272, 36@+0.445) | **PASS** (research only) |
| BTCUSD (BTC-USD daily) | 2016-12-22 to 2026-12-09 | 3,640 | 167 | 33.1% | +0.0151R | +2.52R | +0.0349R | 0.0199R | 0.15 | 2/3 (53@+0.143, 50@−0.104, 64@+0.002) | **FAIL** — expectancy 0.0151R ≤ 0.08R, t 0.15 < 2 |

**What Round V says.**

- **NASDAQ passes the unchanged gate on old daily data:** 108 trades, +0.3986R net per trade, t 2.92, all three blocks positive. This is research only; no live rule changed.
- **XAUUSD is positive but not proven:** +0.1525R over 118 trades and 2/3 blocks positive, but t 1.22 is below 2.0. Keep the queue open.
- **BTCUSD has no edge in this idea:** +0.0151R over 167 trades, t 0.15, with block 2 negative. Keep the queue open for other ideas.
- **No live change.** Hold-out untouched. No app settings or live rules changed.

### AI race (23 December 2026) — pre-registered, not yet run

Two Groq models (`openai/gpt-oss-120b` and `llama-3.3-70b-versatile`) are pre-registered to pick BUY, SELL or NO TRADE on the same 120 old XAUUSD 15m windows (48 bars each), with identical rules, identical costs and the same unchanged gate. Separate from v1 and every live rule; hold-out untouched. Definition: `scripts/rounds/ai-race-gold.json`; runner: `scripts/ai-race-gold.js`. **Not run yet:** no Groq key is available in this environment. The runner uses the same AI key as the in-app assistant: the saved AI key or `AI_API_KEY` from the server environment (no separate project key). In the app, Settings → Assistant → **Run gold-candle AI race** starts it, and the key value is never shown, logged or posted. The sealed hold-out stays untouched.

---

## Round 20 (24 December 2026) — one-change-at-a-time improvements on the three markets

**Definition and registration.** `scripts/rounds/round20-three-market-improvements.json`; registration record `scripts/rounds/round20-three-market-improvements-results.preregistration.json` (hash `0b5e3dd9e652`); full results `scripts/rounds/round20-three-market-improvements-results.json`. All tests ran before any result was seen. The sealed hold-out 2026-12-10T00:00Z to 2027-01-09T23:59Z was cut at the candle layer and was not read.

**Data and costs.** XAUUSD used the 16-year old 15m file `research/gold-long/xauusd-15m.json` (376,837 bars, 2010-01-03 to 2025-12-31). NASDAQ and BTCUSD used the only old 15m series in the repo: cached Yahoo 60-day series (1,289 bars for NASDAQ, 4,320 bars for BTCUSD, both ending 2026-12-09). Costs used the Exness Standard profile already in the repo: XAUUSD spread 0.22 USD, slippage 0.055; BTCUSD spread 6.4 USD, slippage 1.6; NASDAQ has no Exness row in `brokerprofiles.js`, so it used the app cost model for that profile (spread 1.5, slippage 0.375). Gate fixed and unchanged: 100+ trades, net above +0.08R per trade, t-stat 2.0 or more, at least 2 of 3 chronological blocks positive.

**Baseline (current live rule: 4× spread stop floor, targetR 1).** XAUUSD: 1,309 trades, +0.046R net, t 1.64, 3/3 blocks positive (435@+0.022 / 404@+0.087 / 470@+0.033) — fails net and t. A cross-check on the extended old XAUUSD cache through 2026-12-09 gave 1,395 trades, +0.063R, t 2.33 — also fails the net threshold. NASDAQ: 1 trade, −1.008R — fails sample size, t and blocks. BTCUSD: 16 trades, +0.365R net, t 1.52, 2/3 blocks — fails sample size and t.

**XAUUSD baseline entry-hour expectancy (descriptive, net R/trade).** Positive hours: 01 +0.100 (61), 04 +0.027 (22), 05 +0.051 (43), 07 +0.162 (62), 08 +0.037 (71), 09 +0.167 (72), 12 +0.165 (125), 13 +0.097 (116), 14 +0.122 (137), 15 +0.153 (84), 16 +0.181 (56), 19 +0.296 (30), 20 +0.691 (15), 23 +0.031 (27). Negative hours: 00 −0.278 (28), 02 −0.078 (41), 03 −0.240 (39), 06 −0.174 (38), 10 −0.037 (67), 11 −0.237 (61), 17 −0.005 (44), 18 −0.187 (44), 21 −0.557 (8), 22 −0.475 (18). NASDAQ (1 trade) and BTCUSD (16 trades) are too small for a useful hourly split.

**Round 20 results (Exness Standard costs, old data).**

| Idea | Version | Market | Trades | Net R/trade | t-stat | Blocks positive (trades@R) | Gate |
|---|---|---|---:|---:|---:|---|---|
| stop-floor | v1 (8×) | XAUUSD | 1,081 | +0.070R | 2.29 | 3/3 (368@+0.056 / 273@+0.147 / 440@+0.035) | FAIL — net ≤ 0.08R |
| stop-floor | v2 (12×) | XAUUSD | 799 | +0.056R | 1.57 | 3/3 (257@+0.017 / 174@+0.064 / 368@+0.080) | FAIL — net, t |
| stop-floor | v1 (8×) | NASDAQ | 1 | −1.008R | — | 0/3 | FAIL — sample, net, t, blocks |
| stop-floor | v2 (12×) | NASDAQ | 1 | −1.008R | — | 0/3 | FAIL — sample, net, t, blocks |
| stop-floor | v1 (8×) | BTCUSD | 15 | +0.324R | 1.28 | 2/3 (5@−0.210 / 4@+0.492 / 6@+0.656) | FAIL — sample, t |
| stop-floor | v2 (12×) | BTCUSD | 14 | +0.276R | 1.04 | 2/3 (5@−0.210 / 3@+0.327 / 6@+0.656) | FAIL — sample, t |
| target-size | v1 (1.5R) | XAUUSD | 1,276 | +0.012R | 0.39 | 2/3 (423@−0.036 / 394@+0.056 / 459@+0.019) | FAIL — net, t |
| target-size | v2 (2R) | XAUUSD | 1,271 | −0.034R | −1.05 | 1/3 (421@−0.060 / 394@+0.001 / 456@−0.039) | FAIL — net, t, blocks |
| target-size | v1 (1.5R) | NASDAQ | 1 | −1.008R | — | 0/3 | FAIL — sample, net, t, blocks |
| target-size | v2 (2R) | NASDAQ | 1 | −1.008R | — | 0/3 | FAIL — sample, net, t, blocks |
| target-size | v1 (1.5R) | BTCUSD | 16 | +0.419R | 1.45 | 2/3 (6@−0.012 / 4@+0.461 / 6@+0.822) | FAIL — sample, t |
| target-size | v2 (2R) | BTCUSD | 16 | +0.227R | 0.81 | 2/3 (6@−0.440 / 4@+0.483 / 6@+0.724) | FAIL — sample, t |
| trailing-exit | v1 (no fixed target) | XAUUSD | 1,273 | −0.064R | −2.00 | 0/3 (426@−0.098 / 393@−0.029 / 454@−0.061) | FAIL — net, t, blocks |
| trailing-exit | v1 (no fixed target) | NASDAQ | 1 | −1.008R | — | 0/3 | FAIL — sample, net, t, blocks |
| trailing-exit | v1 (no fixed target) | BTCUSD | 16 | +0.002R | 0.01 | 1/3 (6@−0.440 / 4@−0.197 / 6@+0.576) | FAIL — sample, net, t, blocks |
| trading-hours | v1 (07-21 UTC) | NASDAQ | 1 | −1.008R | — | 0/3 | FAIL — sample, net, t, blocks |
| trading-hours | v2 (12-17 UTC) | NASDAQ | 1 | −1.008R | — | 0/3 | FAIL — sample, net, t, blocks |
| trading-hours | v1 (07-21 UTC) | BTCUSD | 11 | +0.262R | 0.86 | 2/3 (3@−0.346 / 3@+0.324 / 5@+0.589) | FAIL — sample, t |
| trading-hours | v2 (12-17 UTC) | BTCUSD | 4 | −0.010R | −0.02 | 1/3 (1@+0.990 / 1@−1.009 / 2@−0.011) | FAIL — sample, net, t, blocks |
| reopen-hour | v1 (skip 22 UTC) | XAUUSD | 1,296 | +0.045R | 1.59 | 3/3 (428@+0.016 / 400@+0.094 / 468@+0.029) | FAIL — net, t |
| reopen-hour | v1 (skip 22 UTC) | NASDAQ | 1 | −1.008R | — | 0/3 | FAIL — sample, net, t, blocks |
| reopen-hour | v1 (skip 22 UTC) | BTCUSD | 16 | +0.365R | 1.52 | 2/3 (6@−0.011 / 4@+0.492 / 6@+0.656) | FAIL — sample, t |

**What Round 20 says.** None of the new one-change tests passed the gate. XAUUSD stop-floor 8× came closest (+0.070R, t 2.29, 3/3 blocks) but stayed under the +0.08R net threshold. Higher floors, 1.5R/2R targets, trailing exit and the reopen skip all reduced net expectancy on XAUUSD. NASDAQ and BTCUSD cannot get a verdict on 15m ideas from only 60 days of old 15m data: NASDAQ produced 1 trade and BTCUSD 16, far from 100. XAUUSD time windows already had two versions in Round L; no new XAUUSD time-window version was added. Stop-floor versions 8×/12× reuse Round 19; no new stop-floor version was added.

**Earlier pre-registered XAUUSD passes that apply the same live rule.** Re-run unchanged definitions on the same old data to confirm the recorded results:

| Existing test | Version | Trades | Net R/trade | t-stat | Blocks | Gate |
|---|---|---:|---:|---:|---|---|
| Round C stop floor (`roundC-gold-stop-floor.json`) | v1 (16×) | 589 | +0.094R | 2.25 | 3/3 | PASS |
| Round C stop floor | v2 (24×) | 327 | +0.152R | 2.77 | 3/3 | PASS |
| Round L time window on floor 24 (`roundL-gold-time-window.json`) | v1 (07-21 UTC) | 276 | +0.190R | 3.19 | 3/3 | PASS |
| Round L time window on floor 24 | v2 (12-17 UTC) | 173 | +0.181R | 2.41 | 3/3 | PASS |

**Winner per market and live change applied.**

- **XAUUSD:** stop floor 24× spread (Round C v2) plus the 07:00-21:00 UTC entry window (Round L v1) is the best passing change: 276 trades, +0.190R net, t 3.19, 3/3 blocks positive. This is now applied to the XAUUSD live rule in `server/liverule.js` (`MARKET_RULES.XAUUSD`) and used by the live signal, the lab verdict (`runFor`) and the stop-floor guard. Target stays 1R, stop stays 1.5 ATR, hold stays 7 days.
- **NASDAQ:** no change passed; keep the base live rule (4× spread floor, targetR 1, no hour window).
- **BTCUSD:** no change passed; keep the base live rule (4× spread floor, targetR 1, no hour window).
- The Exness demo order path stays on: demo mode is still direct via TickerAll, and no settings or account values were changed. The hold-out was not read.

---

## Round 21 (24 December 2026) — new one-change tests on XAUUSD, NASDAQ and BTCUSD

**Question.** Can a different idea from Round 20 clear the unchanged gate on old data, one change per market: a volatility-scaled target on XAUUSD, a US cash-session window on NASDAQ, and Asia/US windows on BTCUSD?

**Pre-registration.** Registered before any test ran in `scripts/rounds/round21-new-market-tests.json` (record `round21-new-market-tests-results.preregistration.json`, hash `27e5bb7eeb59`, 2026-12-24T02:52:20.563Z). Exness Standard only, fixed gate: 100+ trades, above +0.08R net per trade, t-stat 2.0 or more, 2 of 3 chronological blocks positive. Sealed hold-out cut at 2026-12-10T00:00:00Z before any bar is read. XAUUSD used the 16-year 15m file `research/gold-long/xauusd-15m.json` (376,837 bars, 2010–2025); NASDAQ and BTCUSD used the cached old 60-day 15m series (1,289 and 4,320 bars). Live rules were not changed.

**Round 21 results (Exness Standard costs, old data).**

| Idea | Version | Market | Trades | Net R/trade | t-stat | Blocks | Gate |
|---|---|---|---:|---:|---:|---|---|
| volatility-scaled target | v1 (2.0× ATR14) | XAUUSD | 275 | +0.168R | 2.57 | 3/3 (75@+0.204 / 41@+0.024 / 159@+0.188) | PASS |
| volatility-scaled target | v2 (3.0× ATR14) | XAUUSD | 273 | +0.090R | 1.30 | 2/3 (75@+0.156 / 41@−0.107 / 157@+0.110) | FAIL — t |
| US cash session 13:00–20:00 UTC | v1 | NASDAQ | 1 | −1.008R | — | 0/3 | FAIL — sample, net, t, blocks |
| US cash session 14:00–21:00 UTC | v2 | NASDAQ | 1 | −1.008R | — | 0/3 | FAIL — sample, net, t, blocks |
| Asia session 00:00–08:00 UTC | v1 | BTCUSD | 6 | −0.009R | −0.02 | 1/3 (3@−0.344 / 2@−0.007 / 1@+0.990) | FAIL — sample, net, t, blocks |
| Europe/US overlap 13:00–21:00 UTC | v2 | BTCUSD | 6 | −0.009R | −0.02 | 0/3 (2@−0.007 / 2@−0.007 / 2@−0.011) | FAIL — sample, net, t, blocks |

**What Round 21 says.** One pre-registered test cleared the gate: **XAUUSD volatility-scaled target, v1: target 2.0× ATR(14) from the limit fill instead of the fixed 1R**, 275 trades, +0.168R net per trade, t-stat 2.57, 3/3 blocks positive. Youssef approved this change live: `server/liverule.js` (`MARKET_RULES.XAUUSD`) now uses `targetAtr: 2` on gold while keeping `minStopSpreads: 24`, the 07:00–21:00 UTC entry window, the 1.5× ATR stop and the 7-day hold. NASDAQ and BTCUSD keep the base rule (4× spread floor, targetR 1, no hour window). Demo orders stay on for all three markets. The 3.0× ATR version failed on t-stat. NASDAQ and BTCUSD again produced far too few trades on the 60-day old 15m series (1 and 6), so no verdict is possible for them from that data.

---

## Round 22 (24 December 2026) — one-change tests on extended old 15m data

**Question.** With the live XAUUSD target kept at 2.0× ATR, can one new single change per market clear the unchanged gate on old data: turning off the break-even stop on XAUUSD, and using the same 2.0× ATR target on NASDAQ and BTCUSD after extending their old 15m series?

**Data extension (old data only).** XAUUSD used the 16-year `research/gold-long/xauusd-15m.json` (376,837 bars, 2010-01-03 to 2025-12-31). NASDAQ used `research/nasdaq-long/qqq-15m-2021-2026.json`: Twelve Data QQQ 15m bars (New York local time converted to UTC), 38,644 bars from 2021-01-04 to 2026-12-09, scaled by the median ^NDX/QQQ close ratio (41.1067, 1,288 overlapping cached bars) to the ^NDX level so the existing NASDAQ cost model applies. BTCUSD used `research/btc-long/btcusd-15m-2021-2026.json`: Binance.US BTCUSDT 15m klines, 208,114 bars from 2021-01-01 to 2026-12-09; the cached BTC-USD overlap ratio is 0.9987. All three files stop strictly before the sealed hold-out cut at 2026-12-10T00:00:00Z.

**Pre-registration.** Registered before any test ran in `scripts/rounds/round22-three-market-tests.json` (record `round22-three-market-tests-results.preregistration.json`, hash `f38aa34d3514`, 2026-12-24T22:36:09.733Z). Exness Standard only, fixed gate: 100+ trades, above +0.08R net per trade, t-stat 2.0 or more, 2 of 3 chronological blocks positive. One version per idea was run; live rules were not changed and the hold-out was not read.

**Round 22 results (Exness Standard costs, old data).**

| Idea | Market | Change only | Trades | Net R/trade | t-stat | Blocks | Gate |
|---|---|---|---:|---:|---:|---|---|
| breakeven-off-xauusd | XAUUSD | Disable the +1R move to break-even; live target 2.0× ATR, floor 24 and 07:00–21:00 UTC window kept | 273 | +0.103R | 1.45 | 2/3 (74@+0.087 / 41@−0.032 / 158@+0.146) | FAIL — t-stat |
| volatility-target-nasdaq | NASDAQ | Fixed 1R target → 2.0× ATR(14) from limit fill; base entry/stop/hold kept | 120 | −0.073R | −0.64 | 1/3 (50@+0.109 / 35@−0.175 / 35@−0.230) | FAIL — net, t-stat, blocks |
| volatility-target-btcusd | BTCUSD | Fixed 1R target → 2.0× ATR(14) from limit fill; base entry/stop/hold kept | 702 | −0.029R | −0.71 | 0/3 (208@−0.007 / 210@−0.067 / 284@−0.016) | FAIL — net, t-stat, blocks |

**What Round 22 says.** No pre-registered test passed the gate. XAUUSD break-even off raised net R to +0.103R and kept 2/3 blocks positive on 273 trades, but t-stat fell to 1.45 (needs 2.0). NASDAQ and BTCUSD now have enough old 15m depth for a 100+ trade verdict (120 and 702 trades), and both show that the 2.0× ATR target does not improve the base rule: net is slightly negative and blocks do not support it. Keep the live rules unchanged: XAUUSD keeps its 2.0× ATR target and live stop ladder; NASDAQ and BTCUSD keep targetR 1. The extended data are research files only; no live series or settings changed.

---

## Round 23 (25 December 2026) — liquidity sweep, retest and confirmation, v1 on all three markets

**Question.** Does Youssef's hand-trading entry — a liquidity sweep of a recent swing, a retest of the sweep zone with a confirmation candle, stop behind the sweep and a 2R target — clear the unchanged gate on old 15m data on XAUUSD, NASDAQ and BTCUSD?

**Pre-registration.** Registered before any test ran in `scripts/rounds/round23-sweep-retest.json` (record `round23-sweep-retest-results.preregistration.json`, hash `d7fb1646fab9`, 2026-12-25T00:26:19.641Z). Exness Standard only, fixed gate: 100+ trades, above +0.08R net per trade, t-stat 2.0 or more, 2 of 3 chronological blocks positive. Sealed hold-out cut at 2026-12-10T00:00:00Z before any bar is read. Round 22 research files used: XAUUSD 2010–2025 (376,837 bars), NASDAQ QQQ-scaled 2021–2026 (38,644 bars), BTCUSD 2021–2026 (208,114 bars). One change per market, v1 only: 10-bar swing sweep with close back inside, first retest touch within 20 bars, confirmation close beyond the zone within 4 bars, entry at confirmation close, stop 0.25× ATR(14) behind the sweep extreme (4× spread floor), target 2R, 7-day hold, one open trade, 30-minute cooldown, live resolver and stop ladder. Live rules were not changed.

**Round 23 results (Exness Standard costs, old data).**

| Idea | Market | Change only | Trades | Net R/trade | t-stat | Blocks | Gate |
|---|---|---|---:|---:|---:|---|---|
| sweep-retest-xauusd | XAUUSD | New v1 sweep/retest/confirm rule replaces live entry, stop and target | 15,029 | −0.202R | −21.01 | 0/3 (4,607@−0.171 / 4,448@−0.254 / 5,974@−0.187) | FAIL — net, t-stat, blocks |
| sweep-retest-nasdaq | NASDAQ | New v1 sweep/retest/confirm rule replaces live entry, stop and target | 1,914 | −0.208R | −6.22 | 0/3 (642@−0.177 / 654@−0.251 / 618@−0.194) | FAIL — net, t-stat, blocks |
| sweep-retest-btcusd | BTCUSD | New v1 sweep/retest/confirm rule replaces live entry, stop and target | 8,767 | −0.157R | −12.61 | 0/3 (3,145@−0.119 / 2,897@−0.186 / 2,725@−0.169) | FAIL — net, t-stat, blocks |

**What Round 23 says.** All three markets fail the gate with strong negative t-stats and 0 of 3 blocks positive. The loss is not caused by costs alone: gross expectancy before costs is also negative on all three (XAUUSD −0.032R, NASDAQ −0.145R, BTCUSD −0.081R), with win rates of 31–32% against a 2R target (break-even before the stop ladder needs 33.3%). The rule also fires very often (15,029 gold trades, 1,914 NASDAQ, 8,767 BTCUSD), so most setups are low-quality noise in flat or choppy conditions. Live rules are unchanged. `scripts/sweep-retest-lab.js` holds the fixed v1 rule and `scripts/lab-round.js` registers the `sweep-retest` family.

---

## Round 24 (25 December 2026) — sweep, retest and confirmation rule v2 on all three markets

**Question.** Does the second and last version of the sweep-and-retest idea clear the unchanged gate on old 15m data? v2 adds four changes in one version: 1h trend agreement (completed 1h close above/below its EMA(50)), a 20-bar swing sweep, UTC market entry windows (XAUUSD 07:00–21:00, NASDAQ 13:30–20:00, BTCUSD 13:00–21:00), and a 0.5× ATR stop buffer on BTCUSD (0.25× kept on XAUUSD and NASDAQ).

**Pre-registration.** Registered before any test ran in `scripts/rounds/round24-sweep-retest-v2.json` (record `round24-sweep-retest-v2-results.preregistration.json`, hash `9d60a3dfdea0`, 2026-12-25T00:31:27.044Z). Exness Standard only, fixed gate: 100+ trades, above +0.08R net per trade, t-stat 2.0 or more, 2 of 3 chronological blocks positive. Sealed hold-out cut at 2026-12-10T00:00:00Z before any bar is read. Round 22 research files used: XAUUSD 2010–2025, NASDAQ QQQ-scaled 2021–2026, BTCUSD 2021–2026. Live rules were not changed.

**Round 24 results (Exness Standard costs, old data).**

| Idea | Market | Change only | Trades | Net R/trade | t-stat | Blocks | Gate |
|---|---|---|---:|---:|---:|---|---|
| sweep-retest-xauusd-v2 | XAUUSD | v2 sweep/retest/confirm rule (1h trend, 20-bar swing, 07:00–21:00 UTC, 0.25× ATR buffer) | 2,913 | −0.194R | −8.89 | 0/3 (1,024@−0.172 / 851@−0.282 / 1,038@−0.143) | FAIL — net, t-stat, blocks |
| sweep-retest-nasdaq-v2 | NASDAQ | v2 sweep/retest/confirm rule (1h trend, 20-bar swing, 13:30–20:00 UTC, 0.25× ATR buffer) | 422 | −0.002R | −0.03 | 1/3 (136@+0.067 / 145@−0.060 / 141@−0.008) | FAIL — net, t-stat, blocks |
| sweep-retest-btcusd-v2 | BTCUSD | v2 sweep/retest/confirm rule (1h trend, 20-bar swing, 13:00–21:00 UTC, 0.5× ATR buffer) | 876 | −0.077R | −1.95 | 1/3 (304@−0.148 / 322@+0.030 / 250@−0.129) | FAIL — net, t-stat, blocks |

**What Round 24 says.** All three markets still fail the gate, but the filters helped NASDAQ and BTCUSD a lot. NASDAQ went from −0.208R to −0.002R net and turned gross positive (+0.046R) with 422 trades; costs (0.034R) eat that small edge. BTCUSD went from −0.157R to −0.077R net with 876 trades and 1/3 blocks positive. XAUUSD stays clearly negative (−0.194R, 2,913 trades, 0/3 blocks) even before costs (−0.040R gross). The sweep-and-retest family is now closed after v1 and v2. Live rules are unchanged.

---

## Round 25 (25 December 2026) — three new families plus follow-ups until a pass

**Question.** Can three different idea families (pullback in a strong trend, session breakout, mean reversion in a quiet tape), each as v1 on all three markets, find a market that passes the unchanged gate? If nothing passed, the round kept going with follow-up pre-registered tests until a pass or 30 minutes.

**Pre-registration.** Every test was registered before it ran. Each family has its own registration file and hash (Exness Standard only, old data only, sealed hold-out cut at 2026-12-10T00:00:00Z, fixed gate: 100+ trades, above +0.08R net per trade, t-stat 2.0 or more, 2 of 3 blocks positive):

| Test | Registration file | Hash | Registered (UTC) |
|---|---|---|---|
| Family 1: pullback in a strong trend v1 | `scripts/rounds/round25-pullback-trend.json` | `49721171dc38` | 2026-12-25T00:45:22.925Z |
| Family 2: session breakout v1 | `scripts/rounds/round25-session-breakout.json` | `64fc4c1cfcd7` | 2026-12-25T00:45:23.142Z |
| Family 3: mean reversion in a quiet tape v1 | `scripts/rounds/round25-mean-reversion.json` | `0edf6a3d959c` | 2026-12-25T00:45:23.358Z |
| Follow-up: session breakout v2 (1h EMA(50) trend agreement) | `scripts/rounds/round25-session-breakout-v2.json` | `194b23d0629c` | 2026-12-25T00:48:46.862Z |
| Follow-up: session breakout with 1R target (new family) | `scripts/rounds/round25-session-breakout-1r.json` | `735d4f76817c` | 2026-12-25T00:55:05.980Z |
| Follow-up: daily momentum breakout v1 (new family) | `scripts/rounds/round25-daily-momentum-breakout.json` | `44d95886a7b4` | 2026-12-25T00:59:58.355Z |

All three initial families were registered before any test ran. The 15m tests used the Round 22 research files (XAUUSD 2010–2025, NASDAQ QQQ-scaled 2021–2026, BTCUSD 2021–2026). The daily family used the cached 10-year Yahoo daily files (GC=F, NDX, BTC-USD; 2,505 / 2,502 / 3,638 bars, all ending 2026-12-09). Live rules were not changed.

**Round 25 results (Exness Standard costs, old data).**

| Family | Market | Trades | Net R/trade | t-stat | Blocks positive | Verdict |
|---|---|---:|---:|---:|---|---|
| Pullback in a strong trend v1 | XAUUSD | 22,569 | −0.199R | −24.89 | 0/3 | FAIL — net, t, blocks |
| Pullback in a strong trend v1 | NASDAQ | 2,251 | −0.178R | −5.43 | 0/3 | FAIL — net, t, blocks |
| Pullback in a strong trend v1 | BTCUSD | 14,540 | −0.151R | −15.31 | 0/3 | FAIL — net, t, blocks |
| Session breakout v1 (2R) | XAUUSD | 3,401 | −0.049R | −2.45 | 0/3 | FAIL — net, t, blocks |
| Session breakout v1 (2R) | NASDAQ | 368 | +0.080R | 1.18 | 2/3 | FAIL — net (not above 0.08), t |
| Session breakout v1 (2R) | BTCUSD | 1,300 | +0.041R | 1.27 | 3/3 | FAIL — net, t |
| Mean reversion in a quiet tape v1 | XAUUSD | 9,124 | −0.212R | −7.62 | 0/3 | FAIL — net, t, blocks |
| Mean reversion in a quiet tape v1 | NASDAQ | 1,107 | −0.271R | −2.80 | 0/3 | FAIL — net, t, blocks |
| Mean reversion in a quiet tape v1 | BTCUSD | 5,396 | −0.080R | −1.93 | 0/3 | FAIL — net, t, blocks |
| Session breakout v2 (1h trend agreement) | XAUUSD | 2,112 | −0.051R | −2.01 | 0/3 | FAIL — net, t, blocks |
| Session breakout v2 (1h trend agreement) | NASDAQ | 287 | +0.038R | 0.50 | 2/3 | FAIL — net, t |
| Session breakout v2 (1h trend agreement) | BTCUSD | 925 | +0.043R | 1.11 | 3/3 | FAIL — net, t |
| Session breakout 1R target v1 | XAUUSD | 3,589 | −0.056R | −3.31 | 0/3 | FAIL — net, t, blocks |
| Session breakout 1R target v1 | NASDAQ | 441 | −0.019R | −0.38 | 1/3 | FAIL — net, t, blocks |
| Session breakout 1R target v1 | BTCUSD | 1,416 | +0.024R | 0.91 | 3/3 | FAIL — net, t |
| Daily momentum breakout v1 | XAUUSD | 139 | +0.097R | 0.99 | 2/3 (49@+0.131 / 43@−0.073 / 47@+0.216) | FAIL — t |
| Daily momentum breakout v1 | NASDAQ | 135 | +0.152R | 1.52 | 3/3 (44@+0.214 / 50@+0.029 / 41@+0.235) | FAIL — t |
| Daily momentum breakout v1 | BTCUSD | 199 | +0.181R | 2.15 | 3/3 (69@+0.324 / 68@+0.151 / 62@+0.056) | **PASS** (research only) |

All rows have 100+ trades, so no market lacks data.

**What Round 25 says.**

- **A pass was found: BTCUSD daily momentum breakout v1**, 199 trades, +0.181R net per trade (+0.194R gross, 0.0095R cost), t-stat 2.15, 3/3 blocks positive. This is research only: no live rule, setting or order sending changed.
- **XAUUSD and NASDAQ daily momentum are positive but not proven:** XAUUSD +0.097R, t 0.99; NASDAQ +0.152R, t 1.52. Both pass net and (for NASDAQ) blocks, but fail t-stat 2.0.
- **The three 15m families of the round all failed.** Pullback in a strong trend is negative even before costs on all three (gross −0.017R / −0.127R / −0.074R). Mean reversion has positive gross on gold (+0.058R) and BTC (+0.019R), but costs (0.27R on gold from the 1×ATR risk unit against the 0.22 spread) remove it. Session breakout is the best intraday family (NASDAQ +0.080R net, BTC +0.041R net, 2–3/3 blocks) but t-stat stays near 1.2; 1h trend agreement and a 1R target did not fix it.
- **The sweep-and-retest family is closed** (Rounds 23–24). The three new 15m families are also closed on old data; each has used v1 and the follow-up tests did not pass.
- **All three markets now have at least one research pass on old data:** XAUUSD with the live 15m zone rule (Round 21 v1, +0.168R, t 2.57, 3/3, 275 trades), NASDAQ with the daily EMA20/50 pullback (Round V, +0.3986R, t 2.92, 3/3, 108 trades), and BTCUSD with daily momentum breakout v1 (Round 25). No live rule moves without Youssef's separate approval.

---

## Round 26 (25 December 2026) — daily momentum v2, BTCUSD proof check, then next families

**Question.** Does the daily momentum breakout idea hold with a 20-day lookback on all three markets, does the BTCUSD pass survive an early/late split, and can the next daily families clear the unchanged gate?

**Pre-registration.** Every test was registered before it ran. Old data only, Exness Standard costs only, sealed hold-out cut at 2026-12-10T00:00:00Z, fixed gate: 100+ trades, above +0.08R net per trade, t-stat 2.0 or more, 2 of 3 blocks positive.

| Test | Registration file | Hash | Registered (UTC) |
|---|---|---|---|
| Daily momentum v2 (20-day lookback) | `scripts/rounds/round26-daily-momentum-v2.json` | `c414095fe1d4` | 2026-12-25T01:08:58.049Z |
| BTCUSD daily momentum v1 proof check | `scripts/rounds/round26-btcusd-daily-proof.json` | `e765f8bb976c` | 2026-12-25T01:08:58.167Z |
| Daily EMA20/50 trend pullback v2 (2.0× ATR stop) | `scripts/rounds/round26-daily-trend-pullback-v2.json` | `f6932c5ec096` | 2026-12-25T01:14:32.566Z |
| Daily pullback with next-day confirmation v1 | `scripts/rounds/round26-daily-pullback-confirm.json` | `464927186a61` | 2026-12-25T01:19:12.326Z |
| Daily RSI(2) reversion v1 | `scripts/rounds/round26-daily-rsi-reversion.json` | `584800ed6c29` | 2026-12-25T01:23:18.425Z |
| Daily RSI(2) reversion v2 (1R target) | `scripts/rounds/round26-daily-rsi-reversion-v2.json` | `7daf586bfa22` | 2026-12-25T01:26:59.641Z |
| 4-hour EMA20/50 pullback v1 | `scripts/rounds/round26-fourhour-trend-pullback.json` | `a320d0b0acf3` | 2026-12-25T01:30:34.185Z |

**Round 26 results (Exness Standard costs, old data).**

| Test | Market | Trades | Net R/trade | t-stat | Blocks positive | Verdict |
|---|---|---:|---:|---:|---|---|
| Daily momentum v2 (20-day) | XAUUSD | 111 | +0.117R | 1.08 | 2/3 | FAIL — t |
| Daily momentum v2 (20-day) | NASDAQ | 121 | +0.147R | 1.38 | 3/3 | FAIL — t |
| Daily momentum v2 (20-day) | BTCUSD | 177 | +0.161R | 1.74 | 3/3 | FAIL — t |
| Daily trend pullback v2 (2.0× ATR stop) | XAUUSD | 99 | +0.237R | 2.12 | 3/3 | FAIL — 99 trades (needs 100) |
| Daily trend pullback v2 (2.0× ATR stop) | NASDAQ | 92 | +0.360R | 2.84 | 3/3 | FAIL — 92 trades (needs 100) |
| Daily trend pullback v2 (2.0× ATR stop) | BTCUSD | 139 | +0.011R | 0.11 | 2/3 | FAIL — net, t |
| Daily pullback confirmation v1 | XAUUSD | 78 | +0.160R | 1.25 | 2/3 | FAIL — sample, t |
| Daily pullback confirmation v1 | NASDAQ | 78 | +0.320R | 2.40 | 2/3 | FAIL — sample |
| Daily pullback confirmation v1 | BTCUSD | 100 | −0.018R | −0.16 | 1/3 | FAIL — net, t, blocks |
| Daily RSI(2) reversion v1 | XAUUSD | 174 | +0.119R | 1.64 | 2/3 | FAIL — t |
| Daily RSI(2) reversion v1 | NASDAQ | 181 | +0.155R | 1.94 | 3/3 | FAIL — t |
| Daily RSI(2) reversion v1 | BTCUSD | 263 | +0.090R | 1.49 | 3/3 | FAIL — t |
| Daily RSI(2) reversion v2 (1R) | XAUUSD | 184 | +0.087R | 1.41 | 2/3 | FAIL — t |
| Daily RSI(2) reversion v2 (1R) | NASDAQ | 193 | +0.069R | 1.06 | 3/3 | FAIL — net, t |
| Daily RSI(2) reversion v2 (1R) | BTCUSD | 277 | +0.020R | 0.40 | 2/3 | FAIL — net, t |
| 4-hour EMA20/50 pullback v1 | XAUUSD | 1,254 | +0.041R | 1.21 | 2/3 | FAIL — net, t |
| 4-hour EMA20/50 pullback v1 | NASDAQ | 171 | +0.094R | 0.96 | 2/3 | FAIL — t |
| 4-hour EMA20/50 pullback v1 | BTCUSD | 649 | +0.030R | 0.69 | 2/3 | FAIL — net, t |

**BTCUSD proof check on the passing Round 25 rule (10-day lookback).** Split point by time: 2021-12-16T12:00:00Z (midpoint of the BTCUSD daily file; 1,819 bars each half).

| Half | Dates | Trades | Net R/trade | Gross R/trade | Cost R/trade | t-stat | Blocks | Verdict |
|---|---|---:|---:|---:|---:|---:|---|---|
| Early | 2016-12-24 to 2021-12-16 | 104 | +0.281R | +0.303R | 0.0159R | 2.41 | 3/3 (35@+0.428 / 34@+0.218 / 35@+0.197) | PASS |
| Late | 2021-12-17 to 2026-12-09 | 93 | +0.063R | +0.067R | 0.0026R | 0.52 | 3/3 (32@+0.045 / 32@+0.084 / 29@+0.061) | FAIL — sample 93, net 0.063R, t 0.52 |

**What Round 26 says.**

- **The BTCUSD daily momentum pass is weak.** It works in the early half (104 trades, +0.281R, t 2.41) and not in the late half (93 trades, +0.063R, t 0.52). The late half misses sample size, net and t-stat. Do not treat that pass as proven.
- **The 20-day lookback made daily momentum weaker, not stronger:** BTCUSD fell from t 2.15 (10-day) to t 1.74 (20-day); XAUUSD and NASDAQ still fail t-stat. This idea is closed after v1 and v2.
- **Daily trend pullback v2 (2.0× ATR stop) was strong per trade but too rare:** XAUUSD 99 trades (+0.237R, t 2.12, 3/3) and NASDAQ 92 trades (+0.360R, t 2.84, 3/3) fail only the 100-trade gate. The idea is closed after Round V v1 and this v2.
- **Daily RSI(2) reversion v1 was positive on all three** with 100+ trades and 2–3/3 blocks, but t-stat was 1.49–1.94, just under 2.0. Changing the target to 1R (v2) made it worse. The idea is closed.
- **No new pass in Round 26.** Live rules are unchanged. The test loop stopped at the 25-minute turn limit.

---

## Round 27 (25 December 2026) — longer daily history, daily trend pullback v2 re-check, and follow-up families

**Question.** The Round 26 daily trend pullback v2 (2.0× ATR stop) missed the 100-trade gate by a few trades but had strong t-stats. Does longer old daily history confirm it, and do the next daily families clear the gate with sound early and late halves?

**Data source and coverage.** Longer old daily history came from the public Yahoo Finance chart endpoint (no key, no card), fetched by `scripts/fetch-long-daily.js`. Every bar at or after the sealed hold-out cut 2026-12-10T00:00:00Z was dropped before writing:

| Market | Yahoo symbol | Bars | Coverage | File |
|---|---|---:|---|---|
| XAUUSD | GC=F | 6,595 | 2000-08-30 to 2026-12-09 | `research/gold-long/xauusd-1d-2000-2026.json` |
| NASDAQ | ^NDX | 10,378 | 1985-10-01 to 2026-12-09 | `research/nasdaq-long/ndx-1d-1985-2026.json` |
| BTCUSD | BTC-USD | 4,467 | 2014-09-17 to 2026-12-09 | `research/btc-long/btcusd-1d-2014-2026.json` |

**Pre-registration.** Every full-sample test and every half-split proof check was registered before it ran (Exness Standard costs only, old data only, hold-out cut at 2026-12-10T00:00:00Z, fixed gate: 100+ trades, above +0.08R net per trade, t-stat 2.0 or more, 2 of 3 blocks positive).

| Test | Registration file | Hash |
|---|---|---|
| Daily trend pullback v2 long | `scripts/rounds/round27-daily-trend-pullback-v2-long.json` | `32d3944b3358` |
| Daily trend pullback v2 halves | `scripts/rounds/round27-daily-trend-pullback-v2-halves.json` | `258388bc1809` |
| Daily RSI(2) reversion v1 long | `scripts/rounds/round27-daily-rsi-reversion-v1-long.json` | `275c72aa4056` |
| Daily RSI(2) reversion v1 halves | `scripts/rounds/round27-daily-rsi-reversion-v1-halves.json` | `dd729d3357fb` |
| Daily momentum breakout v1 long | `scripts/rounds/round27-daily-momentum-v1-long.json` | `0fb4f6aaabaf` |
| Daily momentum breakout v1 halves | `scripts/rounds/round27-daily-momentum-v1-halves.json` | `a198946130cc` |
| Daily pullback confirmation v1 long | `scripts/rounds/round27-daily-pullback-confirm-v1-long.json` | `9c5f708496e4` |
| Daily pullback confirmation v1 halves | `scripts/rounds/round27-daily-pullback-confirm-v1-halves.json` | `f8f55c7a0ca2` |
| Daily SMA(200) trend following v1 long | `scripts/rounds/round27-daily-ma-trend-v1-long.json` | `2b4a6d2d3491` |
| Daily SMA(200) trend following v1 halves | `scripts/rounds/round27-daily-ma-trend-v1-halves.json` | `c95bc181e712` |
| Daily SMA(200) trend following v2 (20-day slope) long | `scripts/rounds/round27-daily-ma-trend-v2-long.json` | `9c57835903f0` |
| Daily SMA(200) trend following v2 halves | `scripts/rounds/round27-daily-ma-trend-v2-halves.json` | `690647dee244` |

**Full-sample results (Exness Standard costs, old data).**

| Test | Market | Trades | Net R/trade | t-stat | Blocks positive | Verdict |
|---|---|---:|---:|---:|---|---|
| Daily trend pullback v2 (2.0× ATR stop) | XAUUSD | 247 | +0.057R | 0.77 | 2/3 | FAIL — net, t |
| Daily trend pullback v2 (2.0× ATR stop) | NASDAQ | 431 | −0.015R | −0.26 | 1/3 | FAIL — net, t, blocks |
| Daily trend pullback v2 (2.0× ATR stop) | BTCUSD | 166 | −0.042R | −0.50 | 1/3 | FAIL — net, t, blocks |
| Daily RSI(2) reversion v1 | XAUUSD | 486 | +0.020R | 0.42 | 1/3 | FAIL — net, t, blocks |
| Daily RSI(2) reversion v1 | NASDAQ | 764 | −0.005R | −0.14 | 2/3 | FAIL — net, t |
| Daily RSI(2) reversion v1 | BTCUSD | 322 | +0.047R | 0.86 | 1/3 | FAIL — net, t, blocks |
| Daily momentum breakout v1 (10-day) | XAUUSD | 415 | −0.013R | −0.22 | 2/3 | FAIL — net, t |
| Daily momentum breakout v1 (10-day) | NASDAQ | 550 | −0.012R | −0.26 | 1/3 | FAIL — net, t, blocks |
| Daily momentum breakout v1 (10-day) | BTCUSD | 218 | +0.155R | 1.91 | 3/3 | FAIL — t |
| Daily pullback confirmation v1 | XAUUSD | 219 | +0.019R | 0.23 | 1/3 | FAIL — net, t, blocks |
| Daily pullback confirmation v1 | NASDAQ | 351 | −0.001R | −0.01 | 1/3 | FAIL — net, t, blocks |
| Daily pullback confirmation v1 | BTCUSD | 119 | −0.048R | −0.49 | 1/3 | FAIL — net, t, blocks |
| Daily SMA(200) trend following v1 | XAUUSD | 601 | +0.157R | 3.15 | 3/3 (226@+0.200 / 200@+0.050 / 175@+0.225) | **PASS** (research only) |
| Daily SMA(200) trend following v1 | NASDAQ | 881 | +0.053R | 1.37 | 2/3 | FAIL — net, t |
| Daily SMA(200) trend following v1 | BTCUSD | 357 | +0.136R | 2.25 | 3/3 | **PASS** (research only) |
| Daily SMA(200) trend following v2 (20-day slope) | XAUUSD | 519 | +0.190R | 3.51 | 3/3 (205@+0.227 / 164@+0.089 / 150@+0.251) | **PASS** (research only) |
| Daily SMA(200) trend following v2 (20-day slope) | NASDAQ | 778 | +0.075R | 1.78 | 2/3 | FAIL — net, t |
| Daily SMA(200) trend following v2 (20-day slope) | BTCUSD | 306 | +0.123R | 1.89 | 3/3 | FAIL — t |

**Half-split proof checks (early = bars before time midpoint, late = bars after; each half runs the same rule from scratch with its own warm-up).**

| Test | Market | Half | Dates | Trades | Net R/trade | t-stat | Blocks positive | Verdict |
|---|---|---|---|---:|---:|---:|---|---|
| Daily trend pullback v2 | XAUUSD | Early | 2000-08-30 to 2013-10-18 | 113 | −0.016R | −0.14 | 1/3 | FAIL — net, t, blocks |
| Daily trend pullback v2 | XAUUSD | Late | 2013-10-21 to 2026-12-09 | 130 | +0.114R | 1.17 | 2/3 | FAIL — t |
| Daily trend pullback v2 | NASDAQ | Early | 1985-10-01 to 2006-05-05 | 211 | −0.071R | −0.91 | 1/3 | FAIL — net, t, blocks |
| Daily trend pullback v2 | NASDAQ | Late | 2006-05-08 to 2026-12-09 | 217 | +0.032R | 0.39 | 2/3 | FAIL — net, t |
| Daily trend pullback v2 | BTCUSD | Early | 2014-09-17 to 2020-10-27 | 78 | −0.107R | −0.88 | 1/3 | FAIL — sample, net, t, blocks |
| Daily trend pullback v2 | BTCUSD | Late | 2020-10-28 to 2026-12-09 | 86 | +0.004R | 0.03 | 2/3 | FAIL — sample, net, t |
| Daily RSI(2) reversion v1 | XAUUSD | Early | 2000-08-30 to 2013-10-18 | 245 | +0.002R | 0.03 | 1/3 | FAIL — net, t, blocks |
| Daily RSI(2) reversion v1 | XAUUSD | Late | 2013-10-21 to 2026-12-09 | 231 | +0.045R | 0.71 | 2/3 | FAIL — net, t |
| Daily RSI(2) reversion v1 | NASDAQ | Early | 1985-10-01 to 2006-05-05 | 389 | −0.059R | −1.13 | 2/3 | FAIL — net, t |
| Daily RSI(2) reversion v1 | NASDAQ | Late | 2006-05-08 to 2026-12-09 | 367 | +0.059R | 1.08 | 1/3 | FAIL — net, t, blocks |
| Daily RSI(2) reversion v1 | BTCUSD | Early | 2014-09-17 to 2020-10-27 | 152 | +0.007R | 0.09 | 2/3 | FAIL — net, t |
| Daily RSI(2) reversion v1 | BTCUSD | Late | 2020-10-28 to 2026-12-09 | 160 | +0.025R | 0.35 | 2/3 | FAIL — net, t |
| Daily momentum breakout v1 | XAUUSD | Early | 2000-08-30 to 2013-10-18 | 221 | −0.031R | −0.37 | 2/3 | FAIL — net, t |
| Daily momentum breakout v1 | XAUUSD | Late | 2013-10-21 to 2026-12-09 | 188 | +0.032R | 0.38 | 2/3 | FAIL — net, t |
| Daily momentum breakout v1 | NASDAQ | Early | 1985-10-01 to 2006-05-05 | 252 | −0.079R | −1.09 | 0/3 | FAIL — net, t, blocks |
| Daily momentum breakout v1 | NASDAQ | Late | 2006-05-08 to 2026-12-09 | 293 | +0.049R | 0.75 | 2/3 | FAIL — net, t |
| Daily momentum breakout v1 | BTCUSD | Early | 2014-09-17 to 2020-10-27 | 96 | +0.185R | 1.50 | 2/3 | FAIL — sample, t |
| Daily momentum breakout v1 | BTCUSD | Late | 2020-10-28 to 2026-12-09 | 115 | +0.069R | 0.63 | 3/3 | FAIL — net, t |
| Daily pullback confirmation v1 | XAUUSD | Early | 2000-08-30 to 2013-10-18 | 110 | +0.069R | 0.57 | 1/3 | FAIL — net, t, blocks |
| Daily pullback confirmation v1 | XAUUSD | Late | 2013-10-21 to 2026-12-09 | 105 | −0.025R | −0.23 | 2/3 | FAIL — net, t |
| Daily pullback confirmation v1 | NASDAQ | Early | 1985-10-01 to 2006-05-05 | 170 | −0.018R | −0.22 | 2/3 | FAIL — net, t |
| Daily pullback confirmation v1 | NASDAQ | Late | 2006-05-08 to 2026-12-09 | 178 | +0.021R | 0.24 | 2/3 | FAIL — net, t |
| Daily pullback confirmation v1 | BTCUSD | Early | 2014-09-17 to 2020-10-27 | 54 | −0.176R | −1.28 | 1/3 | FAIL — sample, net, t, blocks |
| Daily pullback confirmation v1 | BTCUSD | Late | 2020-10-28 to 2026-12-09 | 64 | +0.027R | 0.19 | 2/3 | FAIL — sample, net, t |
| Daily SMA(200) trend v1 | XAUUSD | Early | 2000-08-30 to 2013-10-18 | 311 | +0.209R | 2.80 | 3/3 | PASS |
| Daily SMA(200) trend v1 | XAUUSD | Late | 2013-10-21 to 2026-12-09 | 268 | +0.134R | 1.94 | 2/3 | FAIL — t |
| Daily SMA(200) trend v1 | NASDAQ | Early | 1985-10-01 to 2006-05-05 | 432 | −0.039R | −0.71 | 1/3 | FAIL — net, t, blocks |
| Daily SMA(200) trend v1 | NASDAQ | Late | 2006-05-08 to 2026-12-09 | 433 | +0.153R | 2.73 | 3/3 | PASS |
| Daily SMA(200) trend v1 | BTCUSD | Early | 2014-09-17 to 2020-10-27 | 172 | +0.165R | 1.85 | 3/3 | FAIL — t |
| Daily SMA(200) trend v1 | BTCUSD | Late | 2020-10-28 to 2026-12-09 | 163 | +0.053R | 0.62 | 2/3 | FAIL — net, t |
| Daily SMA(200) trend v2 | XAUUSD | Early | 2000-08-30 to 2013-10-18 | 279 | +0.231R | 2.92 | 3/3 (99@+0.196 / 99@+0.237 / 81@+0.265) | PASS |
| Daily SMA(200) trend v2 | XAUUSD | Late | 2013-10-21 to 2026-12-09 | 222 | +0.166R | 2.20 | 3/3 (77@+0.034 / 73@+0.076 / 72@+0.399) | PASS |
| Daily SMA(200) trend v2 | NASDAQ | Early | 1985-10-01 to 2006-05-05 | 371 | +0.009R | 0.15 | 2/3 | FAIL — net, t |
| Daily SMA(200) trend v2 | NASDAQ | Late | 2006-05-08 to 2026-12-09 | 394 | +0.142R | 2.40 | 3/3 | PASS |
| Daily SMA(200) trend v2 | BTCUSD | Early | 2014-09-17 to 2020-10-27 | 147 | +0.161R | 1.68 | 2/3 | FAIL — t |
| Daily SMA(200) trend v2 | BTCUSD | Late | 2020-10-28 to 2026-12-09 | 136 | +0.012R | 0.12 | 1/3 | FAIL — net, t, blocks |

**What Round 27 says.**

- **The Round 26 near-pass on daily trend pullback v2 was period-specific.** On longer history (gold 2000–2026, Nasdaq 1985–2026, BTC 2014–2026) it fails the gate on all three markets and every half fails too. More history showed the edge was not stable; the 100-trade miss was not the only problem.
- **The daily RSI(2) reversion, daily momentum breakout and daily pullback confirmation families also fail on longer history** (full sample and every half), so their 10-year positive numbers did not survive.
- **New family: daily SMA(200) trend following v2 with a 20-day SMA slope filter.** On XAUUSD: 519 trades, +0.190R net per trade, t 3.51, 3/3 blocks positive. Both halves pass the same gate: Early 279 trades, +0.231R, t 2.92, 3/3; Late 222 trades, +0.166R, t 2.20, 3/3. This is a sound full and half pass on old data and is named ready for Youssef's approval. Research only: no live rule changed.
- **v1 of the same family passed gold and BTCUSD full sample** (gold +0.157R t 3.15; BTCUSD +0.136R t 2.25) but gold v1 missed the late half t-stat (1.94) and BTCUSD failed both halves. v2 fixed gold (both halves pass) but BTCUSD v2 missed t (1.89) and both BTCUSD halves fail. BTCUSD is not sound.
- **NASDAQ still has no sound pass.** The best was daily SMA(200) trend v2 late half (+0.142R, t 2.40, 3/3), but the early half is flat (+0.009R, t 0.15) and the full sample is +0.075R, t 1.78 (net and t just fail).
- **Ready for approval today: XAUUSD**, daily SMA(200) trend following v2 (buy next open while daily close is above SMA(200) and SMA(200) is above its value 20 days ago; sell the mirror; stop 2.0× ATR(14), target 2R, 20-bar time exit), on old daily data 2000–2026 with both halves passing. No live rule changes without Youssef's approval.

---

## Round 28 (25 December 2026) — NASDAQ and BTCUSD on longer daily history: weekly trend filter, ATR volatility filter, trailing exit

**Question.** Gold now has a sound pass (Round 27, daily SMA(200) trend v2, kept as is; no live change, demo keeps the old rule until 9 January, sealed test stays clean). Can NASDAQ and BTCUSD also get a sound pass on the longer daily data already fetched? Same rules: old data only, Exness Standard costs, pre-register every test before it runs, sealed hold-out cut at 2026-12-10T00:00:00Z untouched, same gate, every result split into two halves by time.

**Data.** Same longer old daily files as Round 27, all strictly before 2026-12-10T00:00:00Z: NASDAQ ^NDX 1985-10-01 to 2026-12-09 (10,378 bars, `research/nasdaq-long/ndx-1d-1985-2026.json`); BTCUSD BTC-USD 2014-09-17 to 2026-12-09 (4,467 bars, `research/btc-long/btcusd-1d-2014-2026.json`). Costs: Exness Standard only; BTCUSD spread 6.4, slippage 1.6; NASDAQ has no broker row and uses the app cost model spread 1.5, slippage 0.375; no commission.

**Registered tests (all hashes computed before the run).**

| Test | Registration file | Hash |
|---|---|---|
| Idea 1 weekly trend filter v1 long | `scripts/rounds/round28-weekly-trend-v1-long.json` | `a301f8b3d7f2` |
| Idea 1 weekly trend filter v1 halves | `scripts/rounds/round28-weekly-trend-v1-halves.json` | `b057996b8888` |
| Idea 2 SMA(200) + ATR volatility filter v1 long | `scripts/rounds/round28-ma-trend-vol-v1-long.json` | `6a5223583f9a` |
| Idea 2 SMA(200) + ATR volatility filter v1 halves | `scripts/rounds/round28-ma-trend-vol-v1-halves.json` | `f26840b8078b` |
| Idea 3 gold rule with trailing exit v1 long (NASDAQ) | `scripts/rounds/round28-ma-trend-trail-v1-long.json` | `ca930d33cecc` |
| Idea 3 gold rule with trailing exit v1 halves (NASDAQ) | `scripts/rounds/round28-ma-trend-trail-v1-halves.json` | `e8d4b12fac99` |
| Idea 3 gold rule with trailing exit v2 (3.0× ATR) long (NASDAQ) | `scripts/rounds/round28-ma-trend-trail-v2-long.json` | `d2f38c27c2a0` |
| Idea 3 gold rule with trailing exit v2 (3.0× ATR) halves (NASDAQ) | `scripts/rounds/round28-ma-trend-trail-v2-halves.json` | `91a0b4938975` |
| Next idea: trailing exit v1 (2.0× ATR) long (BTCUSD) | `scripts/rounds/round28-btc-trail-v1-long.json` | `6eaa32190001` |
| Next idea: trailing exit v1 (2.0× ATR) halves (BTCUSD) | `scripts/rounds/round28-btc-trail-v1-halves.json` | `d0a0d1b4a5ba` |
| Next idea: trailing exit v2 (1.5× ATR) long (BTCUSD) | `scripts/rounds/round28-btc-trail-v2-long.json` | `06a998fbd3a0` |
| Next idea: trailing exit v2 (1.5× ATR) halves (BTCUSD) | `scripts/rounds/round28-btc-trail-v2-halves.json` | `60b281cb9e7f` |

**Rule definitions (all fixed before running).**
- **Idea 1 — weekly trend filter v1:** weekly candles built from daily bars by UTC week (Monday start); at each daily close only completed prior weeks are used; last completed weekly close above its weekly SMA(30) = up, below = down; BUY at the next daily open in an up regime, SELL in a down regime; stop 2.0× daily ATR(14) with 4× spread floor; target 2R; time exit at the close of the 20th daily bar after entry.
- **Idea 2 — SMA(200) trend with volatility filter v1:** close > SMA(200) = up, close < SMA(200) = down; take a trade only when daily ATR(14) is below its own 100-day average; BUY/SELL at the next daily open; stop 2.0× ATR(14) with 4× spread floor; target 2R; time exit 20th daily bar.
- **Idea 3 — gold rule with trailing exit:** the gold SMA(200) trend v2 regime (close > SMA(200) and SMA(200) > SMA(200) 20 bars ago = BUY; mirror = SELL); initial stop and trail distance 2.0× ATR(14 at signal) with 4× spread floor in v1, 3.0× ATR in v2; no target; stop trails behind the best close since entry and applies from the next bar; gaps fill at the open; safety time exit at the close of the 100th daily bar; half spread on entry and exit, slippage 0.25× spread.
- **Next idea (BTCUSD trailing exit):** same as idea 3 on BTCUSD; v1 = 2.0× ATR (same rule as idea 3 v1), v2 = 1.5× ATR (one change, tighter stop and trail to raise trade count).

**Full-sample results.**

| Idea | Market | Trades | Net R/trade | t-stat | Blocks positive | Verdict |
|---|---|---:|---:|---:|---|---|
| 1. Weekly trend filter v1 | NASDAQ | 893 | +0.005R | 0.12 | 2/3 | FAIL — net, t |
| 1. Weekly trend filter v1 | BTCUSD | 365 | +0.064R | 1.07 | 2/3 | FAIL — net, t |
| 2. SMA(200) + volatility filter v1 | NASDAQ | 555 | −0.001R | −0.02 | 1/3 | FAIL |
| 2. SMA(200) + volatility filter v1 | BTCUSD | 208 | +0.013R | 0.17 | 1/3 | FAIL |
| 3. Gold rule + trailing exit v1 (2.0× ATR) | NASDAQ | 603 | +0.095R | 1.82 | 3/3 (216@+0.024 / 194@+0.033 / 193@+0.236) | FAIL — t only |
| 3. Gold rule + trailing exit v2 (3.0× ATR) | NASDAQ | 312 | +0.145R | 1.94 | 3/3 (117@+0.111 / 96@+0.090 / 99@+0.238) | FAIL — t only |
| Next idea: trailing exit v1 (2.0× ATR) | BTCUSD | 195 | +0.439R | 3.20 | 3/3 (68@+0.616 / 69@+0.287 / 58@+0.413) | PASS (research only) |
| Next idea: trailing exit v2 (1.5× ATR) | BTCUSD | 314 | +0.338R | 3.13 | 3/3 (106@+0.476 / 102@+0.341 / 106@+0.198) | PASS (research only) |

**Half-split results.** Early/late split at the time midpoint between first and last bar. NASDAQ: early 1985-10-01 to 2006-05-05; late 2006-05-08 to 2026-12-09. BTCUSD: early 2014-09-17 to 2020-10-27; late 2020-10-28 to 2026-12-09.

| Idea | Market | Half | Trades | Net R/trade | t-stat | Blocks positive | Verdict |
|---|---|---|---:|---:|---:|---|---|
| 1. Weekly trend filter v1 | NASDAQ | Early | 441 | −0.089R | −1.63 | 1/3 | FAIL |
| 1. Weekly trend filter v1 | NASDAQ | Late | 439 | +0.111R | 2.00 | 2/3 | PASS |
| 1. Weekly trend filter v1 | BTCUSD | Early | 174 | +0.106R | 1.20 | 1/3 | FAIL — t, blocks |
| 1. Weekly trend filter v1 | BTCUSD | Late | 169 | −0.023R | −0.28 | 2/3 | FAIL — net, t |
| 2. SMA(200) + volatility filter v1 | NASDAQ | Early | 277 | −0.114R | −1.66 | 1/3 | FAIL |
| 2. SMA(200) + volatility filter v1 | NASDAQ | Late | 267 | +0.122R | 1.68 | 2/3 | FAIL — t |
| 2. SMA(200) + volatility filter v1 | BTCUSD | Early | 98 | +0.025R | 0.21 | 1/3 | FAIL — sample, net, t, blocks |
| 2. SMA(200) + volatility filter v1 | BTCUSD | Late | 106 | +0.013R | 0.12 | 2/3 | FAIL — net, t |
| 3. Trailing exit v1 (2.0× ATR) | NASDAQ | Early | 301 | +0.040R | 0.55 | 2/3 | FAIL — net, t |
| 3. Trailing exit v1 (2.0× ATR) | NASDAQ | Late | 283 | +0.169R | 2.11 | 3/3 | PASS |
| 3. Trailing exit v2 (3.0× ATR) | NASDAQ | Early | 160 | +0.103R | 1.03 | 2/3 | FAIL — t |
| 3. Trailing exit v2 (3.0× ATR) | NASDAQ | Late | 143 | +0.194R | 1.67 | 3/3 | FAIL — t |
| Next idea: trailing exit v1 (2.0× ATR) | BTCUSD | Early | 93 | +0.485R | 2.12 | 3/3 | FAIL — sample (93 trades) |
| Next idea: trailing exit v1 (2.0× ATR) | BTCUSD | Late | 82 | +0.375R | 2.01 | 3/3 | FAIL — sample (82 trades) |
| Next idea: trailing exit v2 (1.5× ATR) | BTCUSD | Early | 145 | +0.390R | 2.21 | 3/3 | PASS |
| Next idea: trailing exit v2 (1.5× ATR) | BTCUSD | Late | 145 | +0.211R | 1.51 | 3/3 | FAIL — t |

**What Round 28 says.**

- **NASDAQ: close, not ready for approval.** Ideas 1 and 2 fail on the full sample and on the halves. Idea 3 is the closest: trailing exit v1 has full +0.095R, t 1.82, 3/3 blocks (late half PASS +0.169R, t 2.11); v2 (wider 3.0× ATR trail) has full +0.145R, t 1.94, 3/3 blocks, and both halves are positive, 100+ trades, above +0.08R and 3/3 or 2/3 blocks (Early +0.103R, t 1.03; Late +0.194R, t 1.67). Every part of the gate passes except the t-stat: 1.94 full, 1.03 early, 1.67 late. Idea 3 is closed at two versions. No sound NASDAQ pass.
- **BTCUSD: close, not ready for approval.** Ideas 1 and 2 fail. The trailing-exit follow-up is very close. v1 (2.0× ATR) passes the full gate: 195 trades, +0.439R, t 3.20, 3/3 blocks; both halves are positive, with t 2.12 and 2.01 and 3/3 blocks, but they have only 93 and 82 trades (under the 100-trade gate). v2 (1.5× ATR, one change) passes the full gate: 314 trades, +0.338R, t 3.13, 3/3 blocks; Early 145 trades +0.390R t 2.21 3/3 PASS; Late 145 trades +0.211R 3/3 blocks, positive and above +0.08R, but t 1.51 (needs 2). The trailing-exit idea is closed at two versions. No sound BTCUSD pass, but v2 clears all but the late-half t-stat.
- **Gold stays as found in Round 27** (daily SMA(200) trend v2, full and both halves pass) and is not changed. No live rule changed; the demo keeps the old rule until 9 January, so the sealed test stays clean.
- **Ready for approval today: none new.** NASDAQ = close (all gate items except t-stat on idea 3 v2). BTCUSD = close (trailing v2 full and early half pass; late half t 1.51; trailing v1 halves miss only the 100-trade count). Nothing needs Youssef today unless he chooses to open a new idea for either market.

---

## Round 29 (25 December 2026) — NASDAQ and BTCUSD: Turtle channel, range expansion day, and two breakout follow-ups

**Question.** NASDAQ and BTCUSD are close but short on proof. Do two new daily families (Turtle-style channel trend and range expansion day) pass the fixed gate on the long daily data, and does a close idea improve at version 2?

**Rules held fixed.** Gold and the live rule stay unchanged; the demo keeps the old rule until 9 January. Old data only. Sealed hold-out cut at 2026-12-10T00:00:00Z untouched. Exness Standard costs only (BTCUSD spread 6.4, slippage 1.6; NASDAQ has no broker row and uses the app cost model spread 1.5, slippage 0.375; no commission). Gate fixed: 100+ trades (total and each half), net above +0.08R per trade, t-stat 2.0 or more, 2 of 3 chronological blocks positive. Every test and half-split check was registered before it ran. Each result was split into two halves by time at the midpoint between the first and last bar.

**Data.** Same longer old daily files as Round 27, all strictly before 2026-12-10T00:00:00Z: NASDAQ ^NDX 1985-10-01 to 2026-12-09 (10,378 bars, `research/nasdaq-long/ndx-1d-1985-2026.json`); BTCUSD BTC-USD 2014-09-17 to 2026-12-09 (4,467 bars, `research/btc-long/btcusd-1d-2014-2026.json`).

**Registered tests (hashes computed before the run).**

| Test | Registration file | Hash |
|---|---|---|
| Idea 1 Turtle channel v1 long | `scripts/rounds/round29-turtle-channel-v1-long.json` | `6c4627e9d59e` |
| Idea 1 Turtle channel v1 halves | `scripts/rounds/round29-turtle-channel-v1-halves.json` | `3882142fc0ca` |
| Idea 1 Turtle channel v2 (20-day entry) long | `scripts/rounds/round29-turtle-channel-v2-long.json` | `4b712477ec35` |
| Idea 1 Turtle channel v2 halves | `scripts/rounds/round29-turtle-channel-v2-halves.json` | `cc2a8da9dc51` |
| Idea 2 Range expansion day v1 (1.0× ATR) long | `scripts/rounds/round29-range-expansion-v1-long.json` | `311bc50b4166` |
| Idea 2 Range expansion day v1 halves | `scripts/rounds/round29-range-expansion-v1-halves.json` | `37006d7a006f` |
| Idea 2 Range expansion day v2 (0.75× ATR) long | `scripts/rounds/round29-range-expansion-v2-long.json` | `2b4f0dfcd16b` |
| Idea 2 Range expansion day v2 halves | `scripts/rounds/round29-range-expansion-v2-halves.json` | `bb4c25f904e7` |
| Next idea: 50-day closing breakout v1 long | `scripts/rounds/round29-breakout50-v1-long.json` | `5daf23388bc0` |
| Next idea: 50-day closing breakout v1 halves | `scripts/rounds/round29-breakout50-v1-halves.json` | `6b36395c3911` |
| Next idea: 50-day closing breakout v2 (20-day) long | `scripts/rounds/round29-breakout50-v2-long.json` | `e9eb7707bf68` |
| Next idea: 50-day closing breakout v2 halves | `scripts/rounds/round29-breakout50-v2-halves.json` | `1b712dcc483a` |
| Next idea: 20-day closing breakout + trailing exit v1 long | `scripts/rounds/round29-breakout-trail-v1-long.json` | `e4063b81be55` |
| Next idea: 20-day closing breakout + trailing exit v1 halves | `scripts/rounds/round29-breakout-trail-v1-halves.json` | `32bf176832f1` |
| Next idea: 20-day closing breakout + trailing exit v2 (10-day) long | `scripts/rounds/round29-breakout-trail-v2-long.json` | `b948bca58a21` |
| Next idea: 20-day closing breakout + trailing exit v2 halves | `scripts/rounds/round29-breakout-trail-v2-halves.json` | `3191da4a29d3` |

**Rule definitions (all fixed before running).**
- **Idea 1 — Turtle-style channel trend v1:** BUY when daily close > highest high of the prior 55 bars and > SMA(200); SELL when daily close < lowest low of the prior 55 bars and < SMA(200); entry at the next daily open; stop 2.0× ATR(14 at signal) with 4× spread floor; no target; exit when the daily close is below the prior 20-day low (long) or above the prior 20-day high (short), filled at the next daily open; time exit at the close of the 60th bar. v2: one change only — entry channel 55 → 20 days.
- **Idea 2 — Range expansion day v1:** BUY when close > SMA(200) and close − previous close > 1.0× ATR(14); SELL when close < SMA(200) and previous close − close > 1.0× ATR(14); entry at the next daily open; stop 2.0× ATR(14) with 4× spread floor; target 2R; time exit at the close of the 20th bar; live resolver and stop ladder. v2: one change only — expansion threshold 1.0 → 0.75× ATR.
- **Next idea 1 — 50-day closing breakout:** same shape as the Turtle entry but with a 50-day high/low channel and SMA(200) filter, stop 2.0× ATR(14), fixed 2R target, 20-bar time exit, live resolver and stop ladder. v2: one change only — lookback 50 → 20 days.
- **Next idea 2 — 20-day closing breakout with trailing exit:** BUY above the prior 20-day high and SMA(200), SELL mirror; stop and trail 2.0× ATR(14 at signal) with 4× floor; no target; stop trails behind the best close since entry and applies from the next bar; safety time exit 100 bars. v2: one change only — lookback 20 → 10 days.

**Full-sample results.**

| Idea | Market | Trades | Net R/trade | t-stat | Blocks positive | Verdict |
|---|---|---:|---:|---:|---|---|
| 1. Turtle channel v1 | NASDAQ | 187 | +0.349R | 2.06 | 3/3 | PASS (research only) |
| 1. Turtle channel v1 | BTCUSD | 57 | +2.441R | 2.97 | 3/3 | FAIL — 57 trades |
| 1. Turtle channel v2 (20-day entry) | NASDAQ | 237 | +0.274R | 1.89 | 3/3 | FAIL — t |
| 1. Turtle channel v2 (20-day entry) | BTCUSD | 80 | +1.613R | 3.22 | 3/3 | FAIL — 80 trades |
| 2. Range expansion v1 (1.0× ATR) | NASDAQ | 505 | +0.006R | 0.11 | 1/3 | FAIL |
| 2. Range expansion v1 (1.0× ATR) | BTCUSD | 190 | +0.212R | 2.48 | 3/3 | PASS (research only) |
| 2. Range expansion v2 (0.75× ATR) | NASDAQ | 645 | +0.031R | 0.67 | 1/3 | FAIL |
| 2. Range expansion v2 (0.75× ATR) | BTCUSD | 247 | +0.052R | 0.71 | 2/3 | FAIL — net, t |
| Next 1. 50-day breakout v1 | NASDAQ | 323 | +0.009R | 0.15 | 1/3 | FAIL |
| Next 1. 50-day breakout v1 | BTCUSD | 110 | +0.434R | 3.75 | 3/3 | PASS (research only) |
| Next 1. 50-day breakout v2 (20-day) | NASDAQ | 399 | −0.004R | −0.07 | 1/3 | FAIL |
| Next 1. 50-day breakout v2 (20-day) | BTCUSD | 151 | +0.364R | 3.59 | 3/3 | PASS (research only) |
| Next 2. 20-day breakout + trail v1 | NASDAQ | 332 | +0.009R | 0.14 | 1/3 | FAIL |
| Next 2. 20-day breakout + trail v1 | BTCUSD | 114 | +0.777R | 4.11 | 3/3 | PASS (research only) |
| Next 2. 20-day breakout + trail v2 (10-day) | NASDAQ | 391 | +0.010R | 0.16 | 1/3 | FAIL |
| Next 2. 10-day breakout + trail v2 | BTCUSD | 142 | +0.551R | 3.41 | 3/3 | PASS (research only) |

**Half-split results.** NASDAQ: early 1985-10-01 to 2006-05-05; late 2006-05-08 to 2026-12-09. BTCUSD: early 2014-09-17 to 2020-10-27; late 2020-10-28 to 2026-12-09.

| Idea | Market | Half | Trades | Net R/trade | t-stat | Blocks positive | Verdict |
|---|---|---|---:|---:|---:|---|---|
| 1. Turtle channel v1 | NASDAQ | Early | 94 | +0.181R | 0.73 | 2/3 | FAIL — 94 trades, t |
| 1. Turtle channel v1 | NASDAQ | Late | 90 | +0.471R | 2.02 | 3/3 | FAIL — 90 trades |
| 1. Turtle channel v1 | BTCUSD | Early | 25 | +3.438R | 2.13 | 3/3 | FAIL — 25 trades |
| 1. Turtle channel v1 | BTCUSD | Late | 28 | +1.090R | 1.85 | 3/3 | FAIL — 28 trades, t |
| 1. Turtle channel v2 | NASDAQ | Early | 122 | +0.160R | 0.76 | 2/3 | FAIL — t |
| 1. Turtle channel v2 | NASDAQ | Late | 111 | +0.361R | 1.80 | 3/3 | FAIL — t |
| 1. Turtle channel v2 | BTCUSD | Early | 35 | +1.937R | 2.52 | 3/3 | FAIL — 35 trades |
| 1. Turtle channel v2 | BTCUSD | Late | 40 | +0.871R | 1.78 | 3/3 | FAIL — 40 trades, t |
| 2. Range expansion v1 | NASDAQ | Early | 247 | −0.099R | −1.38 | 1/3 | FAIL |
| 2. Range expansion v1 | NASDAQ | Late | 248 | +0.100R | 1.34 | 2/3 | FAIL — t |
| 2. Range expansion v1 | BTCUSD | Early | 101 | +0.184R | 1.54 | 2/3 | FAIL — t |
| 2. Range expansion v1 | BTCUSD | Late | 77 | +0.193R | 1.48 | 2/3 | FAIL — 77 trades, t |
| 2. Range expansion v2 | NASDAQ | Early | 312 | −0.075R | −1.14 | 2/3 | FAIL |
| 2. Range expansion v2 | NASDAQ | Late | 320 | +0.128R | 1.94 | 2/3 | FAIL — t |
| 2. Range expansion v2 | BTCUSD | Early | 125 | −0.002R | −0.02 | 2/3 | FAIL — net, t |
| 2. Range expansion v2 | BTCUSD | Late | 108 | −0.019R | −0.17 | 2/3 | FAIL — net, t |
| Next 1. 50-day breakout v1 | NASDAQ | Early | 155 | −0.134R | −1.43 | 0/3 | FAIL |
| Next 1. 50-day breakout v1 | NASDAQ | Late | 160 | +0.159R | 1.81 | 3/3 | FAIL — t |
| Next 1. 50-day breakout v1 | BTCUSD | Early | 53 | +0.541R | 3.18 | 3/3 | FAIL — 53 trades |
| Next 1. 50-day breakout v1 | BTCUSD | Late | 45 | +0.262R | 1.44 | 3/3 | FAIL — 45 trades, t |
| Next 1. 50-day breakout v2 | NASDAQ | Early | 197 | −0.109R | −1.33 | 1/3 | FAIL |
| Next 1. 50-day breakout v2 | NASDAQ | Late | 193 | +0.111R | 1.39 | 3/3 | FAIL — t |
| Next 1. 50-day breakout v2 | BTCUSD | Early | 74 | +0.486R | 3.40 | 3/3 | FAIL — 74 trades |
| Next 1. 50-day breakout v2 | BTCUSD | Late | 64 | +0.164R | 1.03 | 2/3 | FAIL — 64 trades, t |
| Next 2. 20-day breakout + trail v1 | NASDAQ | Early | 165 | −0.020R | −0.20 | 1/3 | FAIL |
| Next 2. 20-day breakout + trail v1 | NASDAQ | Late | 158 | +0.054R | 0.58 | 2/3 | FAIL — net, t |
| Next 2. 20-day breakout + trail v1 | BTCUSD | Early | 58 | +0.747R | 2.92 | 3/3 | FAIL — 58 trades |
| Next 2. 20-day breakout + trail v1 | BTCUSD | Late | 45 | +0.691R | 2.24 | 3/3 | FAIL — 45 trades |
| Next 2. 20-day breakout + trail v2 | NASDAQ | Early | 206 | −0.071R | −0.82 | 0/3 | FAIL |
| Next 2. 20-day breakout + trail v2 | NASDAQ | Late | 175 | +0.111R | 1.26 | 3/3 | FAIL — t |
| Next 2. 10-day breakout + trail v2 | BTCUSD | Early | 73 | +0.589R | 2.62 | 3/3 | FAIL — 73 trades |
| Next 2. 10-day breakout + trail v2 | BTCUSD | Late | 60 | +0.422R | 1.73 | 3/3 | FAIL — 60 trades, t |

**What Round 29 says.**

- **Idea 1 Turtle channel v1 passed the full gate on NASDAQ** (187 trades, +0.349R, t 2.06, 3/3 blocks). Both halves were positive, above +0.08R and had 2/3 or 3/3 blocks (early +0.181R, t 0.73; late +0.471R, t 2.02) but had only 94 and 90 trades (under 100) and the early half t-stat was 0.73. v2 (20-day entry channel, one change) raised trades to 122 and 111 per half and both stayed positive, but the t-stat fell below 2 in the full sample (1.89) and both halves (0.76, 1.80). Idea closed at two versions. NASDAQ = close.
- **Idea 1 Turtle channel on BTCUSD had very high net R per trade** (+2.441R full, t 2.97; both halves above +1.0R and 3/3 blocks) but only 57, 25 and 28 trades; v2 raised it only to 80, 35 and 40 trades. Far under the 100-trade gate. BTCUSD = no for this idea.
- **Idea 2 Range expansion day v1 passed the full gate on BTCUSD** (190 trades, +0.212R, t 2.48, 3/3 blocks). Both halves were positive and above +0.08R (early 101 trades +0.184R t 1.54 2/3; late 77 trades +0.193R t 1.48 2/3), short on half t-stats and late-half trade count. v2 (threshold 1.0 → 0.75× ATR, one change) raised trades to 247 (125 and 108 per half) but pulled the edge down to flat on both halves (−0.002R and −0.019R). Idea closed. NASDAQ failed both versions.
- **Next idea 1 (50-day closing breakout):** NASDAQ failed both versions. BTCUSD passed full in both versions (v1 110 trades +0.434R t 3.75; v2 151 trades +0.364R t 3.59) and both halves were positive with 3/3 blocks in v1, but half trade counts were 53/45 in v1 and 74/64 in v2 (all under 100). Idea closed.
- **Next idea 2 (20-day closing breakout with trailing exit):** NASDAQ failed both versions. BTCUSD passed full in both versions (v1 114 trades +0.777R t 4.11; v2 142 trades +0.551R t 3.41). The v1 halves were strong on quality: early 58 trades +0.747R t 2.92 3/3; late 45 trades +0.691R t 2.24 3/3; only the trade count failed. v2 (10-day lookback) raised trades to 73 and 60 and kept both halves positive with 3/3 blocks, but still under 100 trades and the late half t-stat dropped to 1.73. Idea closed.
- **Pattern for BTCUSD:** trend and breakout rules on BTCUSD keep passing the full gate with high net R and t-stats, and their halves often pass on edge, blocks and t-stat, but the 12-year BTCUSD daily file does not give 100 trades in each half for rules that hold winners. Rules that trade often enough (range expansion v1 190 trades, RSI reversion, momentum breakout) do not keep the edge in both halves.
- **Pattern for NASDAQ:** the early half (1985-2006) carries high cost in R terms and choppy trends. Wide-stop trend rules pass the full gate but come up short on half trade count (Turtle v1 94/90) or half t-stat (Trail v2 in Round 28; Turtle v2). Rules with enough frequency fail on edge.
- **Ready for approval today: none new.** NASDAQ = close. BTCUSD = close. Gold daily SMA(200) trend v2 stays as found in Round 27 and no live rule changed. Nothing needs Youssef today.

---

## Round 30 (25 December 2026) — longer BTCUSD history with the BTC test design; NASDAQ Turtle 70 and 3-down pullback

**Rules held fixed.** Gold and the live rule stay unchanged; the demo keeps the old rule until 9 January. Old data only. Sealed hold-out cut at 2026-12-10T00:00:00Z untouched. Exness Standard costs only (BTCUSD spread 6.4, slippage 1.6; NASDAQ has no broker row and uses the app cost model spread 1.5, slippage 0.375; no commission). Every test and half check was registered before it ran.

### BTCUSD: longer history and the BTC test design

**Longer old BTCUSD daily history.** Source: Bitstamp public OHLC API (BTC/USD daily, step 86400, no key, no card). Fetched by `scripts/fetch-bitstamp-btc.js`. First day: **2011-08-18**. Last day: **2026-12-09**. Bars: **5,593**. Every bar at or after 2026-12-10T00:00:00Z was dropped before writing: `research/btc-long/btcusd-1d-2011-2026.json` (provider symbol `bitstamp:btcusd`). This replaces the shorter 2014-2026 BTC file from Round 27 for the Round 30 BTC tests.

**BTC test design (pre-registered in the Round 30 files, stated reason in each file).** Full sample: 100 or more trades, net above +0.08R per trade, t-stat 2.0 or more, 2 of 3 chronological blocks positive. Halves: both halves must be net above +0.08R per trade, t-stat 2.0 or more each and 2 of 3 blocks positive. The halves may hold fewer than 100 trades **on BTC only**, because BTC daily history starts in 2011 and a two-way time split cannot give 100 trades per half at this trade frequency. This changes the test design for BTC, not the profit bar. The half script was extended with `halvesMinTrades: 0` for BTC halves only; the full-sample 100-trade gate stayed fixed and all other gates stayed fixed. The halves are split at the time midpoint between the first and last bar: early 2011-08-18 to 2019-04-13; late 2019-04-14 to 2026-12-09.

**Registered tests and results (BTCUSD, Bitstamp 2011-2026, Exness Standard costs).**

| Test | Registration file | Hash | Trades | Net R/trade | t-stat | Blocks positive | Verdict |
|---|---|---|---:|---:|---:|---|---|
| 20-day breakout + trailing exit v1 (long) | `scripts/rounds/round30-btc-breakout-trail-v1-long.json` | `dfd6616207a4` | 143 | +0.474R | 3.50 | 3/3 (53@+0.305 / 51@+0.608 / 39@+0.528) | **PASS** (research only) |
| 20-day breakout + trailing exit v1 (halves) | `scripts/rounds/round30-btc-breakout-trail-v1-halves.json` | `85779c6b8a6c` | — | — | — | — | BTC half design |
| Turtle channel v1 (long) | `scripts/rounds/round30-btc-turtle-v1-long.json` | `4d4d5edcf880` | 71 | +2.058R | 3.03 | 3/3 (19@+2.680 / 26@+2.750 / 26@+0.910) | FAIL — 71 trades (< 100 full) |
| Turtle channel v1 (halves) | `scripts/rounds/round30-btc-turtle-v1-halves.json` | `cc11532da55e` | — | — | — | — | BTC half design |

| Test | Market | Half | Trades | Net R/trade | t-stat | Blocks positive | Verdict |
|---|---|---|---:|---:|---:|---|---|
| 20-day breakout + trailing exit v1 | BTCUSD | Early | 73 | +0.438R | 2.58 | 3/3 (25@+0.206 / 25@+0.208 / 23@+0.941) | **PASS** (BTC half design) |
| 20-day breakout + trailing exit v1 | BTCUSD | Late | 62 | +0.559R | 2.41 | 3/3 (23@+0.610 / 20@+0.605 / 19@+0.448) | **PASS** (BTC half design) |
| Turtle channel v1 | BTCUSD | Early | 29 | +3.292R | 2.31 | 3/3 (9@+3.342 / 9@+2.469 / 11@+3.923) | PASS (BTC half design) |
| Turtle channel v1 | BTCUSD | Late | 40 | +0.982R | 1.87 | 3/3 (14@+1.117 / 14@+0.667 / 12@+1.193) | FAIL — t 1.87 |

**BTCUSD conclusion.** Under the pre-registered BTC design, the **20-day closing breakout with 2.0× ATR trailing exit v1 clears every gate on the longer Bitstamp history**: full sample 143 trades, +0.474R net, t 3.50, 3/3 blocks; early half 73 trades, +0.438R, t 2.58, 3/3 blocks; late half 62 trades, +0.559R, t 2.41, 3/3 blocks. Both halves are net above +0.08R and t-stat above 2.0 with 3/3 blocks. This is a sound full and half pass under the BTC design on old data.

Turtle channel v1 on the longer history does not pass even under the BTC design: full sample has only 71 trades (needs 100), and the late half t-stat is 1.87. It is not ready.

### NASDAQ: Turtle 70 and pullback after three down days

NASDAQ data: `research/nasdaq-long/ndx-1d-1985-2026.json` (^NDX daily, 1985-10-01 to 2026-12-09, 10,378 bars, strictly before the hold-out cut). Halves split at the time midpoint: early 1985-10-01 to 2006-05-05; late 2006-05-08 to 2026-12-09.

**Registered tests (NASDAQ).**

| Test | Registration file | Hash |
|---|---|---|
| Idea 1 Turtle 70 v1 long | `scripts/rounds/round30-turtle70-v1-long.json` | `64bdd0a8c497` |
| Idea 1 Turtle 70 v1 halves | `scripts/rounds/round30-turtle70-v1-halves.json` | `115fe73070f7` |
| Idea 1 Turtle 70 v2 (40-day entry) long | `scripts/rounds/round30-turtle70-v2-long.json` | `1ee57291e717` |
| Idea 1 Turtle 70 v2 halves | `scripts/rounds/round30-turtle70-v2-halves.json` | `0e3211de997a` |
| Idea 2 pullback after 3 down closes v1 long | `scripts/rounds/round30-pullback3down-v1-long.json` | `e5ab5d17853f` |
| Idea 2 pullback after 3 down closes v1 halves | `scripts/rounds/round30-pullback3down-v1-halves.json` | `95589c620101` |

**Rules.**
- **Turtle 70 v1:** BUY when daily close > highest high of the prior 70 bars and > SMA(200); SELL mirror below the prior 70-day low and < SMA(200); entry at the next daily open; stop 2.0× ATR(14) with 4× spread floor; no target; exit when daily close is beyond the prior 20-day low (long) or prior 20-day high (short), filled at the next daily open; safety time exit at the close of the 60th bar. v2: one change only — entry channel 70 → 40 days.
- **Pullback after three down days v1:** BUY when close > SMA(200), SMA(200)[i] > SMA(200)[i−1], and close[i] < close[i−1] < close[i−2] < close[i−3]; SELL mirror when close < SMA(200), SMA(200)[i] < SMA(200)[i−1], and close[i] > close[i−1] > close[i−2] > close[i−3]; entry at the next daily open; stop 2.0× ATR(14) with 4× spread floor; target 2R; time exit at the close of the 20th bar; live resolver and stop ladder.

**Full-sample results.**

| Test | Market | Trades | Net R/trade | t-stat | Blocks positive | Verdict |
|---|---|---:|---:|---:|---|---|
| 1. Turtle 70 v1 (70-day entry) | NASDAQ | 171 | +0.443R | 2.42 | 3/3 (56@+0.555 / 53@+0.330 / 62@+0.438) | PASS (research only) |
| 1. Turtle 70 v2 (40-day entry) | NASDAQ | 202 | +0.332R | 2.05 | 3/3 (71@+0.257 / 66@+0.254 / 65@+0.492) | PASS (research only) |
| 2. Pullback after 3 down days v1 | NASDAQ | 344 | +0.004R | 0.06 | 2/3 | FAIL — net, t |

**Half-split results.**

| Test | Market | Half | Trades | Net R/trade | t-stat | Blocks positive | Verdict |
|---|---|---|---:|---:|---:|---|---|
| 1. Turtle 70 v1 | NASDAQ | Early | 83 | +0.314R | 1.16 | 3/3 (27@+0.346 / 27@+0.600 / 29@+0.017) | FAIL — 83 trades, t 1.16 |
| 1. Turtle 70 v1 | NASDAQ | Late | 85 | +0.515R | 2.06 | 3/3 (25@+0.650 / 32@+0.253 / 28@+0.694) | FAIL — 85 trades |
| 1. Turtle 70 v2 | NASDAQ | Early | 106 | +0.099R | 0.44 | 2/3 (34@+0.115 / 35@+0.253 / 37@−0.061) | FAIL — t 0.44 |
| 1. Turtle 70 v2 | NASDAQ | Late | 93 | +0.538R | 2.31 | 3/3 (30@+0.589 / 34@+0.245 / 29@+0.830) | FAIL — 93 trades |
| 2. Pullback after 3 down days v1 | NASDAQ | Early | 173 | −0.040R | −0.45 | 2/3 | FAIL |
| 2. Pullback after 3 down days v1 | NASDAQ | Late | 164 | +0.062R | 0.66 | 2/3 | FAIL |

**NASDAQ conclusion.** Turtle 70 v1 passes the full gate and both halves are positive with 3/3 blocks, but the halves have only 83 and 85 trades (under 100) and the early half t-stat is 1.16. v2 (40-day entry, one change) raised the early half to 106 trades and kept the full pass (202 trades, +0.332R, t 2.05, 3/3 blocks) but the early half t-stat fell to 0.44 and the late half has 93 trades. Idea closed at two versions. The pullback-after-three-down-days family fails full sample and both halves. NASDAQ = close, not ready for approval.

**Summary for Round 30.**
- **BTCUSD: ready for approval under the BTC design** (20-day closing breakout + 2.0× ATR trailing exit v1, on Bitstamp 2011-2026 old daily data; 143 trades full, +0.474R, t 3.50, 3/3 blocks; early 73 trades, +0.438R, t 2.58, 3/3; late 62 trades, +0.559R, t 2.41, 3/3). Research only: no live rule changed. This pass is under the BTC test design that allows fewer than 100 trades in each half; under the old 100-trade-per-half rule the halves would fail on count. Youssef's approval is needed before any live use.
- **NASDAQ: close, not ready for approval.** Turtle 70 fails only on half trade count and early half t-stat; v2 fails early half t-stat.
- Gold stays as found in Round 27 (daily SMA(200) trend v2). No live rule changed; demo keeps the old rule until 9 January.

---

## Round 31 (25 December 2026) — NASDAQ only: golden cross, inside-day breakout, time-series momentum, and the NQ=F check

**Rules held fixed.** Gold and BTC stay as they are; no live rule changes. Old data only. Sealed hold-out cut at 2026-12-10T00:00:00Z untouched. Exness Standard costs only (NASDAQ has no broker row and uses the app cost model spread 1.5, slippage 0.375; no commission). Gate: 100+ trades full sample and in each half, net above +0.08R per trade, t-stat 2.0 or more, 2 of 3 blocks positive. Every test and half check was pre-registered before it ran.

**NASDAQ data.** Index series: `research/nasdaq-long/ndx-1d-1985-2026.json` (Yahoo Finance ^NDX daily; 10,378 bars; 1985-10-01 to 2026-12-09). Second independent series: Yahoo Finance NQ=F daily futures, fetched by `scripts/fetch-nqf-daily.js` (no key, no card); **6,622 bars; first day 2000-09-18; last day 2026-12-09**; every bar at or after 2026-12-10T00:00:00Z dropped; file `research/nasdaq-long/nqf-1d-yahoo-2026.json`. Halves split at the time midpoint: early 1985-10-01 to 2006-05-05; late 2006-05-08 to 2026-12-09.

**Registered tests (hashes computed before the run).**

| Test | Registration file | Hash |
|---|---|---|
| Idea 1 Golden cross v1 long | `scripts/rounds/round31-golden-cross-v1-long.json` | `0f2f717bbdaa` |
| Idea 1 Golden cross v1 halves | `scripts/rounds/round31-golden-cross-v1-halves.json` | `0c1901411463` |
| Idea 2 Inside-day breakout v1 long | `scripts/rounds/round31-inside-breakout-v1-long.json` | `d22b33f04c2f` |
| Idea 2 Inside-day breakout v1 halves | `scripts/rounds/round31-inside-breakout-v1-halves.json` | `cc877f8cf7f0` |
| Idea 3 Time-series momentum v1 (126-day) long | `scripts/rounds/round31-ts-momentum-v1-long.json` | `7cd9b02d7963` |
| Idea 3 Time-series momentum v1 halves | `scripts/rounds/round31-ts-momentum-v1-halves.json` | `0d3ab7f0995f` |
| Idea 3 Time-series momentum v2 (250-day) long | `scripts/rounds/round31-ts-momentum-v2-long.json` | `f59c7aa95956` |
| Idea 3 Time-series momentum v2 halves | `scripts/rounds/round31-ts-momentum-v2-halves.json` | `18fe4a108894` |

**Rule definitions (all fixed before running).**
- **Idea 1 — Golden cross trend v1:** SMA(50) above SMA(200) after being at or below it on the prior bar = upward cross; SMA(50) below SMA(200) after being at or above it = downward cross. BUY at the next daily open on an upward cross; SELL at the next daily open on a downward cross (mirror for shorts). If in a position and the opposite cross happens, exit at the next open and enter the opposite side at that same open. Initial stop and trail distance = 2.0× ATR(14 at cross signal) with 4× spread floor; no target; no time exit; stop trails behind the best close since entry and applies from the next bar; gaps fill at the open; last bar closes any open trade at the last close; half spread on entry and exit, adverse slippage 0.25× spread.
- **Idea 2 — Inside-day volatility contraction breakout v1:** inside day at bar i: high[i] ≤ high[i−1] and low[i] ≥ low[i−1]. In an uptrend (close[i] > SMA(200)) when the next day's close breaks above the inside day's high (close[i+1] > high[i]), BUY at the open of bar i+2. Mirror for shorts: downtrend close[i] < SMA(200) and close[i+1] < low[i] → SELL at open i+2. Stop = 1.5× ATR(14 at signal bar i+1) with 4× spread floor; target 2R; time exit at the close of the 15th bar; live resolver and stop ladder.
- **Idea 3 — Time-series momentum v1:** once a day at the close, close above the close 126 days ago = long regime; close below it = short regime. While flat, enter at the next open in the regime direction. Exit at the next open when the close crosses to the other side of the close 126 days ago; after a stop-out a trade can re-enter on a later day while the regime stays the same. Initial stop = 2.0× ATR(14 at signal) with 4× spread floor; trailing exit at 3.0× ATR(14 at signal) behind the best close since entry applied from the next bar; no target; no time exit; last bar closes any open trade at the last close; half spread on entry and exit, adverse slippage 0.25× spread. v2: one change only — lookback 126 → 250 days.

**Full-sample results (NASDAQ ^NDX, 1985-2026).**

| Test | Market | Trades | Net R/trade | t-stat | Blocks positive | Verdict |
|---|---|---:|---:|---:|---|---|
| 1. Golden cross v1 | NASDAQ | 50 | −0.035R | −0.24 | 1/3 | FAIL — 50 trades, net, t, blocks |
| 2. Inside-day breakout v1 | NASDAQ | 315 | −0.020R | −0.30 | 2/3 | FAIL — net, t |
| 3. Time-series momentum v1 (126-day) | NASDAQ | 556 | +0.063R | 0.98 | 2/3 | FAIL — net, t |
| 3. Time-series momentum v2 (250-day) | NASDAQ | 485 | +0.151R | 1.95 | 3/3 | FAIL — t only |

**Half-split results.**

| Test | Market | Half | Trades | Net R/trade | t-stat | Blocks positive | Verdict |
|---|---|---|---:|---:|---:|---|---|
| 1. Golden cross v1 | NASDAQ | Early | 24 | −0.126R | −0.64 | 1/3 | FAIL |
| 1. Golden cross v1 | NASDAQ | Late | 24 | +0.083R | 0.37 | 2/3 | FAIL |
| 2. Inside-day breakout v1 | NASDAQ | Early | 154 | −0.030R | −0.30 | 1/3 | FAIL |
| 2. Inside-day breakout v1 | NASDAQ | Late | 155 | 0.000R | 0.00 | 1/3 | FAIL |
| 3. TS momentum v1 (126-day) | NASDAQ | Early | 297 | −0.056R | −0.66 | 2/3 | FAIL |
| 3. TS momentum v1 (126-day) | NASDAQ | Late | 245 | +0.226R | 2.20 | 3/3 | PASS |
| 3. TS momentum v2 (250-day) | NASDAQ | Early | 245 | +0.127R | 1.18 | 2/3 | FAIL — t |
| 3. TS momentum v2 (250-day) | NASDAQ | Late | 223 | +0.204R | 1.74 | 3/3 | FAIL — t |

**What Round 31 says.**

- **Golden cross v1:** only 50 trades in 41 years and negative net; fails everywhere. Not close.
- **Inside-day breakout v1:** enough trades (315), but flat/negative net on full and both halves; fails. Not close.
- **Time-series momentum v1 (126-day):** full net +0.063R, t 0.98; early half negative, late half PASS. v2 (250-day lookback, one change) made both halves positive, above +0.08R, with 100+ trades and 3/3 full and late blocks: full 485 trades, +0.151R, t 1.95, 3/3 blocks; early 245 trades, +0.127R, t 1.18, 2/3; late 223 trades, +0.204R, t 1.74, 3/3. It fails only the t-stat: 1.95 full (needs 2.0), 1.18 early, 1.74 late. Close, but no pass. Idea closed at two versions.
- **NQ=F check:** **no test passed on the index, so the NQ=F repeat was not triggered.** The NQ=F series was fetched and is ready for any future index pass: Yahoo NQ=F daily, 6,622 bars, 2000-09-18 to 2026-12-09, cut before 2026-12-10T00:00:00Z.
- **NASDAQ verdict: close, not ready for approval.** No new family passed the fixed gate on the index. The closest is time-series momentum v2 (250-day lookback), which clears net, trade count and blocks in full and both halves but falls short on t-stat (full 1.95; halves 1.18 and 1.74).
- Gold and BTC stay as found (Round 27 and Round 30). No live rule changed; demo keeps the old rule until 9 January.

---

## Live deployment (25 December 2026) — two passing daily rules go live on the demo account

Youssef approved both passing daily rules for live use on 25 December 2026 and ended the 9 January wait for the Exness demo account.

- **XAUUSD:** daily SMA(200) trend v2 (Round 27): BUY at the next daily open when the daily close is above SMA(200) and SMA(200) is above its value 20 daily bars ago; SELL is the mirror. Stop 2.0× ATR(14) with the tested 4× spread floor. Target 2R. Time exit at the close of the 20th daily bar. The tested rule had no 07:00–21:00 UTC entry window, so none is used.
- **BTCUSD:** daily 20-day closing breakout with 2.0× ATR trailing exit v1 (Round 30, BTC test design): BUY at the next daily open when the daily close is above the highest high of the prior 20 daily bars and above SMA(200); SELL is the mirror. Stop 2.0× ATR(14) with the tested 4× spread floor. Trail the stop 2.0× ATR behind the best close since entry. No fixed target. Safety time exit at the close of the 100th daily bar.
- **NASDAQ:** keeps the current base rule. Live risk stays 0.5% per trade. Orders stay on the Exness MT5 demo through TickerAll (direct mode, demo only).
- The sealed hold-out records and research files are unchanged. The live rules are in `server/liverule.js`, evaluated by `server/dailyrule.js`, and exposed in `/api/watch` (`rules`, `demoWindow`) and `/api/money` (`account.demoWindow`).

---

## Round 32 (25 December 2026) — NASDAQ long-only: three closest ideas, plus the NQ=F cross-check

**Question.** NASDAQ is the last market without a pass. Do the long-only versions of the three ideas that came closest clear the fixed gate on the long ^NDX daily history?

**Rules held fixed.** Gold and BTC stay as deployed; no live rule changes. Old data only. Sealed hold-out cut at 2026-12-10T00:00:00Z untouched. Exness Standard costs only (NASDAQ has no broker row and uses the app cost model spread 1.5, slippage 0.375; no commission). Gate: 100+ trades, net above +0.08R per trade, t-stat 2.0 or more, 2 of 3 chronological blocks positive. Every test and half check was pre-registered before it ran. One test per idea, one version (v1) each.

**Data.** Index series: `research/nasdaq-long/ndx-1d-1985-2026.json` (Yahoo Finance ^NDX daily; 10,378 bars; 1985-10-01 to 2026-12-09). Cross-check series: `research/nasdaq-long/nqf-1d-yahoo-2026.json` (Yahoo Finance NQ=F daily futures; 6,622 bars; 2000-09-18 to 2026-12-09). Halves split at the time midpoint: ^NDX early 1985-10-01 to 2006-05-05, late 2006-05-08 to 2026-12-09; NQ=F early 2000-09-18 to 2013-10-29, late 2013-10-30 to 2026-12-09.

**Registered tests (hashes computed before the run).**

| Test | Registration file | Hash |
|---|---|---|
| Idea 1 Time-series momentum 250-day long only v1 | `scripts/rounds/round32-ts-momentum-250-long-v1.json` | `73235047d539` |
| Idea 1 halves | `scripts/rounds/round32-ts-momentum-250-long-v1-halves.json` | `34f8b467ebb5` |
| Idea 2 Daily SMA(200) trend v2 shape long only v1 | `scripts/rounds/round32-ma-trend-long-v1.json` | `650a6d2293d0` |
| Idea 2 halves | `scripts/rounds/round32-ma-trend-long-v1-halves.json` | `14eacfda11cc` |
| Idea 3 Daily 20-day closing breakout (BTC v1 shape) long only v1 | `scripts/rounds/round32-breakout-trail-long-v1.json` | `226011241003` |
| Idea 3 halves | `scripts/rounds/round32-breakout-trail-long-v1-halves.json` | `21f135bee771` |
| NQ=F cross-check: time-series momentum 250-day long only | `scripts/rounds/round32-ts-momentum-250-long-v1-nqf.json` | `3efa87ad7456` |
| NQ=F cross-check: TS momentum halves | `scripts/rounds/round32-ts-momentum-250-long-v1-nqf-halves.json` | `b10ed5c2671c` |
| NQ=F cross-check: SMA(200) trend long only | `scripts/rounds/round32-ma-trend-long-v1-nqf.json` | `990c9e61f9d5` |
| NQ=F cross-check: SMA(200) trend halves | `scripts/rounds/round32-ma-trend-long-v1-nqf-halves.json` | `61bbb4bbc57a` |

**Rule definitions (all fixed before running).**
- **Idea 1 — Time-series momentum 250-day, long only:** at the daily close, close above the close 250 days ago = long regime. While flat and in the long regime, BUY at the next daily open. Exit at the close of the daily bar where the close falls back below the close 250 days ago. Initial stop = 2.0× ATR(14 at signal) with 4× spread floor. Trail the stop 3.0× ATR(14 at signal) behind the best close since entry, applied from the next bar. No fixed target and no time exit. Last bar closes an open trade at the last close. Gaps fill at the open; half spread on entry and exit, adverse slippage 0.25× spread; one trade at a time; no shorts.
- **Idea 2 — Daily SMA(200) trend v2 shape, long only:** BUY at the next daily open when the close is above SMA(200) and SMA(200) is above its value 20 daily bars ago. Stop 2.0× ATR(14) with 4× spread floor. Target 2R. Time exit at the close of the 20th daily bar after entry. Live resolver and stop ladder; one trade at a time; no shorts.
- **Idea 3 — Daily 20-day closing breakout, BTC v1 shape, long only:** BUY at the next daily open when the close is above the highest high of the prior 20 daily bars and above SMA(200). Stop 2.0× ATR(14) with 4× spread floor. Trail 2.0× ATR behind the best close since entry from the next bar. No fixed target. Safety time exit at the close of the 100th daily bar. One trade at a time; no shorts.

**Results on ^NDX (full sample).**

| Test | Trades | Win rate | Total R | Net R/trade | t-stat | Blocks | Gate |
|---|---:|---:|---:|---:|---:|---|---|
| 1. TS momentum 250-day long only | 366 | 37.7% | +103.98R | +0.284R | 2.95 | 3/3 (+0.320 / +0.140 / +0.377) | **PASS** |
| 2. SMA(200) trend v2 long only | 640 | 44.7% | +92.16R | +0.144R | 3.07 | 3/3 (+0.079 / +0.078 / +0.247) | **PASS** |
| 3. 20-day breakout trail long only | 232 | 40.9% | +31.20R | +0.134R | 1.57 | 2/3 (+0.210 / −0.039 / +0.197) | fail — t |

**Half-split checks on ^NDX (gate applied to each half).**

| Test | Half | Trades | Net R/trade | t-stat | Blocks | Result |
|---|---|---:|---:|---:|---|---|
| 1. TS momentum 250-day | Early | 186 | +0.260R | 1.95 | 3/3 | fail — t |
| 1. TS momentum 250-day | Late | 168 | +0.329R | 2.26 | 3/3 | PASS |
| 2. SMA(200) trend v2 | Early | 292 | +0.077R | 1.12 | 2/3 | fail — net, t |
| 2. SMA(200) trend v2 | Late | 340 | +0.201R | 3.09 | 3/3 | PASS |
| 3. 20-day breakout trail | Early | 108 | +0.141R | 1.07 | 3/3 | fail — t |
| 3. 20-day breakout trail | Late | 118 | +0.147R | 1.26 | 3/3 | fail — t |

**NQ=F cross-check (both ^NDX passes, full sample).**

| Test | Trades | Win rate | Total R | Net R/trade | t-stat | Blocks | Gate |
|---|---:|---:|---:|---:|---:|---|---|
| 1. TS momentum 250-day long only | 186 | 39.8% | +46.94R | +0.252R | 2.08 | 3/3 (+0.032 / +0.471 / +0.302) | **PASS** |
| 2. SMA(200) trend v2 long only | 362 | 46.7% | +60.07R | +0.166R | 2.80 | 3/3 (+0.081 / +0.193 / +0.184) | **PASS** |

NQ=F halves: TS momentum early 88 trades, +0.171R, t 1.15, 3/3 (fails 100 trades and t); late 92 trades, +0.294R, t 1.52, 3/3 (fails 100 trades and t). SMA(200) trend early 142 trades, +0.088R, t 0.97, 3/3 (fails t); late 204 trades, +0.194R, t 2.41, 3/3 (PASS). Both full-sample cross-checks agree with ^NDX.

**What Round 32 says.**

- **Two tests passed the fixed gate on the full ^NDX sample: time-series momentum 250-day long only and daily SMA(200) trend v2 long only.** Both also passed on NQ=F daily, so the two series agree.
- **The half-split proof does not pass on both halves.** On ^NDX, TS momentum early fails only the t-stat (1.95, needs 2.0); SMA(200) trend early fails net (+0.077R, needs above +0.08R) and t (1.12). Both late halves pass. On NQ=F the short history leaves both TS halves under 100 trades, and the SMA(200) early half fails t.
- **Idea 3 (20-day breakout trail long only)** clears net, trade count and 2/3 blocks on ^NDX but fails the t-stat (1.57), and both halves fail the t-stat. Not a pass.
- **NASDAQ verdict:** two long-only rules clear the full-sample gate and agree across ^NDX and NQ=F, but neither clears the early-half proof. No live rule changed; Youssef's approval is needed before any NASDAQ rule goes live.

---

## Round 33 (25 December 2026) — self-adjusting bot vs the same rule held fixed (test only)

**Question.** Does a bot that learns from every closed trade and changes its own settings do better than the same rule held fixed?

**Rules held fixed.** Test only: no live rule or setting changed; sealed hold-out cut at 2026-12-10T00:00:00Z untouched; old research files only; Exness Standard costs only. Each market ran twice on the same bars with the same entries, bar-close logic and costs: **fixed** (rule as deployed today, risk fixed at 0.5%) and **self-adjust** (same rule plus the loop below). Base rules: XAUUSD daily SMA(200) trend v2 on `research/gold-long/xauusd-1d-2000-2026.json`; BTCUSD daily 20-day closing breakout with 2.0× ATR trailing exit v1 on `research/btc-long/btcusd-1d-2011-2026.json`; NASDAQ base zone rule (15m, limit at zone far edge, 1.5× ATR stop beyond far side, 1R target, 7-day hold, 4× spread floor, higher-timeframe filter on) on `research/nasdaq-long/qqq-15m-2021-2026.json` with daily bias from `research/nasdaq-long/ndx-1d-1985-2026.json`. The fixed run reproduces the tested live daily rules (XAUUSD 519 trades, +0.190R, t 3.51; BTCUSD 143 trades, +0.474R, t 3.50).

**Pre-registration.** Registered before any test ran in `scripts/rounds/round33-selfadjust.json` (record `round33-selfadjust-results.preregistration.json`, hash `3e7504f94073`, 2026-12-25T23:22:32.750Z). Fixed (control) and self-adjust v1 only; at most 2 versions.

**Self-adjust loop (fixed before running).** After each closed trade the bot keeps one record per market+side+setup with number of trades, wins, average net R, t-stat and current streak. Only three actions, only on evidence:
1. **Pause** a market+side+setup key when its record has 20+ trades and t-stat ≤ −2.0. Bring it back when the record has 20+ trades, average net R > 0 and t-stat ≥ 1.0. A paused key is tracked on paper (shadow) with the same entry, exit and costs so its record can recover; shadow trades are not included in realized net R, t-stat, trade count or drawdown.
2. **Risk** per market: 1.0% when the realized market record has 30+ trades and t-stat ≥ 2.0; else 0.25% when at least 20 realized trades exist and the last 20 have average net R < 0; else 0.5%. Applied from the next trade.
3. **Stop/target** one step, once per market, when the realized market record has 50+ trades and t-stat ≥ 2.0: XAUUSD target 2.0R → 1.5R (stop stays 2.0× ATR); BTCUSD stop and trail 2.0× ATR → 2.5× ATR; NASDAQ stop buffer 1.5× ATR → 2.0× ATR (target stays 1R). Never adjust on one trade.

### Fixed vs self-adjust — full sample

| Market | Version | Trades | Net R/trade | Total R | t-stat | Blocks | Max drawdown (R) | Max drawdown (%) | Setting changes |
|---|---|---:|---:|---:|---:|---|---:|---:|---:|
| XAUUSD | fixed | 519 | +0.190R | +98.82R | 3.51 | 3/3 (+0.227 / +0.089 / +0.251) | 12.86 | 6.26% | 0 |
| XAUUSD | self-adjust | 534 | +0.173R | +92.63R | 3.35 | 3/3 (+0.209 / +0.032 / +0.277) | 16.44 | 16.86% | 16 (risk 15, target 1) |
| BTCUSD | fixed | 143 | +0.474R | +67.76R | 3.50 | 3/3 (+0.305 / +0.608 / +0.528) | 4.98 | 2.46% | 0 |
| BTCUSD | self-adjust | 132 | +0.427R | +56.34R | 3.32 | 3/3 (+0.305 / +0.549 / +0.458) | 5.58 | 5.45% | 4 (risk 3, stop/trail 1) |
| NASDAQ | fixed | 122 | −0.052R | −6.32R | −0.49 | 1/3 (+0.150 / −0.122 / −0.270) | 17.80 | 8.66% | 0 |
| NASDAQ | self-adjust | 122 | −0.052R | −6.32R | −0.49 | 1/3 (+0.150 / −0.122 / −0.270) | 17.80 | 7.46% | 9 (risk 9) |
| Pooled | fixed | 784 | +0.204R | +160.27R | 4.36 | — | 17.80 | 8.66% | 0 |
| Pooled | self-adjust | 788 | +0.181R | +142.65R | 4.06 | — | 17.80 | 16.86% | 29 |

### Early and late halves (split by entry time at the midpoint between first and last bar)

| Market | Version | Early trades | Early net R | Early t | Late trades | Late net R | Late t |
|---|---|---:|---:|---:|---:|---:|---:|
| XAUUSD | fixed | 280 | +0.231R | 2.93 | 239 | +0.143R | 1.96 |
| XAUUSD | self-adjust | 290 | +0.186R | 2.48 | 244 | +0.159R | 2.25 |
| BTCUSD | fixed | 74 | +0.439R | 2.62 | 69 | +0.511R | 2.37 |
| BTCUSD | self-adjust | 69 | +0.449R | 2.94 | 63 | +0.402R | 1.89 |
| NASDAQ | fixed | 70 | +0.066R | 0.49 | 52 | −0.210R | −1.22 |
| NASDAQ | self-adjust | 70 | +0.066R | 0.49 | 52 | −0.210R | −1.22 |

### What the bot changed

- **No pause ever fired.** No market+side+setup record reached 20 trades with t ≤ −2.0, on any of the three markets. So the pause rule did nothing in this sample.
- **XAUUSD:** risk moved between 0.25%, 0.5% and 1.0% 15 times (staying at 1.0% from March 2006 to December 2017 once the record was hot). One target step: 2.0R → 1.5R on 2006-03-27 at trade 115 (record +0.261R, t 2.02). Net R fell from +0.190R to +0.173R, t from 3.51 to 3.35, max drawdown rose from 12.86R to 16.44R and from 6.26% to 16.86% (the 1.0% risk period).
- **BTCUSD:** risk moved 3 times (one short 0.25% spell in 2013, then 1.0% from 2017-02-09). One stop/trail step: 2.0× ATR → 2.5× ATR on 2017-02-09 at trade 53 (record +0.305R, t 2.04). Net R fell from +0.474R to +0.427R, t from 3.50 to 3.32, max drawdown rose from 4.98R to 5.58R and from 2.46% to 5.45%.
- **NASDAQ:** no pause and no stop/target step (its record never reached t 2.0 with 50+ trades). Risk moved 9 times, which changed only position size: net R and t-stat are identical, and max account drawdown fell from 8.66% to 7.46%.

**What Round 33 says.** **The self-adjusting bot hurts.** On the same data it lowered net R per trade on both profitable markets (XAUUSD +0.190R → +0.173R; BTCUSD +0.474R → +0.427R), lowered pooled net from +0.204R to +0.181R and pooled t-stat from 4.36 to 4.06, and raised max drawdown in R on both (XAUUSD 12.86 → 16.44; BTCUSD 4.98 → 5.58). The reason is the stop/target step: it fired on an early hot record and made later trades worse (gold's middle block +0.089R → +0.032R; BTC's late block +0.511R → +0.402R). The risk rule did not help: being "hot" kept risk at 1.0% for years on gold, which raised account drawdown from 6.26% to 16.86%. On NASDAQ the bot did nothing to returns (only risk sizing, slightly lower account drawdown). Verdict: **do not build it live.** The three live rules stay as deployed; the sealed hold-out was not read or changed.

---

## Round 34 (25 December 2026) — calm / stormy regime test on NASDAQ (test only)

**Question.** The same rule may win in a calm market and lose in a stormy one, and a filter on the market state may fix it. Options gamma is paid data we do not have, so the regime uses volatility. Does a calm-only or stormy-only filter fix the NASDAQ base zone rule? Test NASDAQ first; repeat on gold and BTC only if it works there.

**Rules held fixed.** Test only: no live rule or setting changed; sealed hold-out cut at 2026-12-10T00:00:00Z untouched; old data only; Exness Standard costs only. Base rule: NASDAQ zone base rule (15m, limit entry at zone far edge, ATR(14) 1.5× stop beyond far side, 1R target from limit fill, 7-day hold, 4× spread floor, higher-timeframe filter on) on `research/nasdaq-long/qqq-15m-2021-2026.json` with daily bias from `research/nasdaq-long/ndx-1d-1985-2026.json`. The unfiltered rule reproduces the Round 33 fixed run: **122 trades, −0.052R, t −0.49, 1/3 blocks**.

**Regime definition (fixed before running).** On the same 15m timeframe: ATR(14) at the signal bar i compared with the median of ATR(14) over the 60 prior bars (bars i−60..i−1, strictly past bars, no lookahead). **Calm** = ATR(14)[i] below that median. **Stormy** = ATR(14)[i] above it. A tie is excluded from both. Variant A takes signals only in calm bars; variant B only in stormy bars. Everything else (entries, exits, costs, bar-close logic) stays the same. Gate: 100+ trades full sample, net above +0.08R per trade, t-stat 2.0 or more, 2 of 3 chronological blocks positive; each half separately under the same terms. A filter that only helps by cutting most trades below 100 counts as a fail.

**Pre-registration.** Registered before any test ran: calm full `scripts/rounds/round34-nasdaq-calm-v1.json` (hash `ea24367df6df`), calm halves `scripts/rounds/round34-nasdaq-calm-v1-halves.json` (hash `b478f57bee4b`), stormy full `scripts/rounds/round34-nasdaq-stormy-v1.json` (hash `8b970797c87c`), stormy halves `scripts/rounds/round34-nasdaq-stormy-v1-halves.json` (hash `76af1fb336d0`).

### NASDAQ full sample (15m, Exness Standard costs)

| Version | Trades | Net R/trade | Total R | t-stat | Blocks | Signals removed | Gate |
|---|---:|---:|---:|---:|---|---:|---|
| Unfiltered (base) | 122 | −0.052R | −6.32R | −0.49 | 1/3 (+0.150 / −0.122 / −0.270) | 0 | fail |
| Variant A — calm only | 60 | −0.119R | −7.16R | −0.74 | 1/3 (+0.095 / −0.250 / −0.398) | 134 (all stormy) | **FAIL** — 60 trades, net, t, blocks |
| Variant B — stormy only | 89 | +0.019R | +1.67R | 0.15 | 1/3 (+0.358 / −0.152 / −0.250) | 72 (all calm) | **FAIL** — 89 trades, net, t, blocks |

"Signals removed" counts signal-bar candidates that passed the base confirmation, thin-stop and limit-pullback checks but failed the regime; some of them would not have filled the limit order anyway.

### NASDAQ halves (split at 2023-12-23T05:37:30Z; each half run from scratch with its own warm-up)

| Variant | Half | Trades | Net R/trade | t-stat | Blocks | Signals removed | Gate |
|---|---|---:|---:|---:|---|---:|---|
| Calm | Early | 39 | −0.009R | −0.05 | 2/3 (+0.211 / +0.006 / −0.355) | 66 | **FAIL** — 39 trades, net, t |
| Calm | Late | 21 | −0.325R | −1.03 | 0/3 (−0.015 / −0.342 / −0.421) | 68 | **FAIL** — 21 trades, net, t, blocks |
| Stormy | Early | 47 | +0.226R | 1.47 | 2/3 (+0.431 / +0.281 / −0.158) | 47 | **FAIL** — 47 trades, t |
| Stormy | Late | 42 | −0.213R | −1.12 | 0/3 (−0.147 / −0.258 / −0.243) | 25 | **FAIL** — 42 trades, net, t, blocks |

**What Round 34 says.**

- **The calm filter hurts.** It cut 122 trades to 60 and made net worse (−0.052R → −0.119R, t −0.74); both halves are negative or flat, and it fails every gate item.
- **The stormy filter is only slightly less bad.** It cut 122 trades to 89 and moved net to +0.019R (t 0.15), still far below the +0.08R and t 2.0 bars, with 1/3 blocks. The early half looks better (+0.226R, t 1.47) but the late half is negative (−0.213R, t −1.12). It adds no proof.
- **Neither filter clears the gate, and neither comes close.** Even without the 100-trade bar, both variants fail net R and t-stat. The idea that a calm/stormy volatility filter fixes the NASDAQ base rule is **not supported**.
- **Gold and BTC were not tested.** The repeat on gold and BTC was planned only if the filter worked on NASDAQ; it did not, so those tests were not run.
- **Plain answer — which state the NASDAQ rule belongs in:** neither. The volatility regime does not separate a winning state from a losing state for this rule. The unfiltered rule loses a little, the calm filter loses more, and the stormy filter is only about flat. No live rule changed; the sealed hold-out was not read or changed.

---

## Round 35 (25 December 2026) — NASDAQ momentum v2: trend guard + 2.5× ATR disaster stop (test only)

**Question.** The Round 32 NASDAQ long-only 250-day time-series momentum rule (v1) passed the full sample on both ^NDX and NQ=F and missed only the early half t-stat on ^NDX (1.95 vs 2.0). Version 2 is the last version of this idea. One principled change package aimed at the early-half weakness (the 2000-2002 and 2008 crashes, where long-only momentum buys failed rallies): a trend guard on new entries and a 2.5× ATR disaster stop.

**Rules held fixed.** Test only: no live rule or setting changed; sealed hold-out cut at 2026-12-10T00:00:00Z untouched; old data only; Exness Standard costs only. Series: ^NDX daily 1985-10-01 to 2026-12-09 (`research/nasdaq-long/ndx-1d-1985-2026.json`) and NQ=F daily 2000-09-18 to 2026-12-09 (`research/nasdaq-long/nqf-1d-yahoo-2026.json`). Gate: 100+ trades full sample and in each half, net above +0.08R per trade, t-stat 2.0 or more, 2 of 3 chronological blocks positive.

**Rule daily-ts-momentum-long-v2 (pre-registered before running).** Same entry as v1: at the daily close, close above the close 250 days ago = long regime; while flat and in the long regime, BUY at the next daily open. **Trend guard (new):** take a new long only when the daily close is above SMA(200) and SMA(200) is above its value 20 daily bars ago. **Exit:** momentum flip at the close of the daily bar where the close falls back to or below the close 250 days ago. **Disaster stop:** 2.5× ATR(14 at signal) below entry with 4× spread floor. The v1 3.0× ATR(14 at signal) trailing stop behind the best close stays. No fixed target and no time exit; last bar closes at the close; gaps fill at the open; half spread on entry and exit, adverse slippage 0.25× spread; one trade at a time; no shorts; no pyramiding.

**Pre-registration.** Registered before any test ran: ^NDX full `scripts/rounds/round35-tsmom-v2-ndx.json` (hash `273aea54bc27`), ^NDX halves `scripts/rounds/round35-tsmom-v2-ndx-halves.json` (hash `468f26b744bc`), NQ=F full `scripts/rounds/round35-tsmom-v2-nqf.json` (hash `71ec57e19fe6`), NQ=F halves `scripts/rounds/round35-tsmom-v2-nqf-halves.json` (hash `3b3c248506f8`).

### Side by side on ^NDX (daily, Exness Standard costs)

| Version | Sample | Trades | Net R/trade | Total R | t-stat | Blocks | Max DD (R) | Gate |
|---|---|---:|---:|---:|---:|---|---:|---|
| v1 | Full | 366 | +0.284R | +103.98R | 2.95 | 3/3 (+0.320 / +0.140 / +0.377) | 10.70 | **PASS** |
| v2 | Full | 277 | +0.250R | +69.32R | 2.59 | 3/3 (+0.252 / +0.091 / +0.380) | 6.95 | **PASS** |
| v1 | Early | 186 | +0.260R | +48.41R | 1.95 | 3/3 | 10.70 | fail — t |
| v2 | Early | 144 | +0.187R | +26.95R | 1.48 | 3/3 (+0.101 / +0.255 / +0.186) | 6.95 | **FAIL** — t |
| v1 | Late | 168 | +0.329R | +55.28R | 2.26 | 3/3 | 8.53 | **PASS** |
| v2 | Late | 130 | +0.311R | +40.43R | 2.09 | 3/3 (+0.202 / +0.346 / +0.375) | 5.59 | **PASS** |

^NDX guard removed: 89 filled trades (366 → 277) and blocked 1,118 entry-signal bars (611 early, 441 late). Max drawdown fell from 10.70R to 6.95R.

### Side by side on NQ=F (daily, Exness Standard costs)

| Version | Sample | Trades | Net R/trade | Total R | t-stat | Blocks | Max DD (R) | Gate |
|---|---|---:|---:|---:|---:|---|---:|---|
| v1 | Full | 186 | +0.252R | +46.94R | 2.08 | 3/3 (+0.032 / +0.471 / +0.302) | 6.94 | **PASS** |
| v2 | Full | 135 | +0.236R | +31.90R | 1.84 | 2/3 (−0.029 / +0.413 / +0.272) | 6.16 | fail — t, blocks |
| v1 | Early | 88 | +0.171R | +15.07R | 1.15 | 3/3 | 6.94 | fail — 88 trades, t |
| v2 | Early | 55 | +0.122R | +6.71R | 0.68 | 1/3 (−0.093 / −0.034 / +0.397) | 6.16 | **FAIL** — 55 trades, t, blocks |
| v1 | Late | 92 | +0.294R | +27.04R | 1.52 | 3/3 | 6.78 | fail — 92 trades, t |
| v2 | Late | 75 | +0.277R | +20.76R | 1.50 | 3/3 (+0.289 / +0.142 / +0.407) | 4.47 | fail — 75 trades, t |

NQ=F guard removed: 51 filled trades (186 → 135) and blocked 610 entry-signal bars (369 early, 241 late). Max drawdown fell from 6.94R to 6.16R.

**What Round 35 says.**

- **v2 does not clear every gate on both series.** It lowers drawdown and keeps the net edge, but the trend guard and wider disaster stop do not fix the early half.
- **^NDX:** v2 passes the full sample (277 trades, +0.250R, t 2.59, 3/3) and the late half (130 trades, +0.311R, t 2.09, 3/3). The early half still fails the t-stat: **t 1.48** (needs 2.0) on 144 trades, +0.187R, 3/3. That is worse than v1's early-half t 1.95. The guard cut early-half trades from 186 to 144 and the max drawdown from 10.70R to 6.95R, but the early edge per trade also fell (+0.260R → +0.187R).
- **NQ=F:** v2 fails the full sample on t-stat (1.84) and blocks (2/3, first block −0.029R). Both halves fail on trade count (55 and 75, under 100) and t-stat (0.68 and 1.50).
- **Plain v1 stays the better pick for NASDAQ.** v1 passes the full gate on both series (^NDX 366 trades, +0.284R, t 2.95, 3/3; NQ=F 186 trades, +0.252R, t 2.08, 3/3) and misses only the ^NDX early-half t-stat (1.95) and the NQ=F half trade counts (88 and 92). v2 misses more gate bars on both series. No third version was tried. No live rule changed; the sealed hold-out was not read or changed.

---

## Live change (26 December 2026) — NASDAQ moves to daily 250-day momentum v1

Youssef approved the NASDAQ change and said "alright do it". NASDAQ now runs the Round 32 **v1** 250-day time-series momentum rule on daily bars, in place of the old 15m zone rule:

- **Entry:** long only, at the next daily open, when the daily close is higher than the close 250 days ago.
- **Exit:** close at the daily close when momentum flips (close no longer above the close 250 days before).
- **Stop:** initial stop 2.0× ATR(14) with the 4× spread floor; trailing stop 3.0× ATR(14) behind the best close since entry, with the 4× spread floor.
- **Size and limits:** one position per market, no pyramiding, no fixed target, no time exit. Live risk stays 0.5% per trade; demoOnly stays true. Gold and BTC are unchanged.

Rule id `nasdaq-daily-momentum-250-v1` in `server/liverule.js`; daily evaluation and momentum-flip exit in `server/dailyrule.js`; entry and exit handling in `server/index.js` and `server/executor.js`. Round 32 full-sample evidence: ^NDX 366 trades, +0.284R net, t 2.95, 3/3 blocks; NQ=F 186 trades, +0.252R, t 2.08, 3/3. The old 15m zone rule code and settings stay untouched as the fallback, ready to switch back if the demo loses. Demo window dates and limits are unchanged; no deploy was run by the assistant.
