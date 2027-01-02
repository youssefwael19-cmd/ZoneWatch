# Round 11/12 demo-only gold order rules

These two rules place **real orders on the Exness demo account** (TickerAll, account 473237183) through the same `executor` / TickerAll direct order path as the three live rules. They are **not live rules**:

- XAUUSD `daily-ma-trend-v2`
- BTCUSD `daily-breakout-trail-v1`
- NASDAQ `nasdaq-daily-momentum-300-v1`

`server/liverule.js`, the live daily-rule engine, the sealed hold-out and Discord are unchanged. Both demo rules place fixed **0.01 lot** XAUUSD buys (1 oz) and can hold separate long gold positions at the same time, each with its own executor order and broker ticket. Orders are written to `executor.json` and logged in `journal.json`. State is in `demo-traders.json`.

## 1. `gold-strong-day-break-sameday-v1`

Round 11 rule, changed from a shadow logger to a demo trader.

- Signal on the last completed 22:00 UTC trading day:
  - daily close > SMA(200) of daily closes
  - daily close > highest high of the prior 50 days
  - signal-day body (close - open) > 0.6 × ATR(14)
- Entry: long at the next trading day open, 00:00 Cairo (22:00 UTC). When Exness gold is closed at that minute, the entry waits for the first open minute and retries once. If the 22:00 UTC bar is missing, the first bar of the new trading day is used.
- Stop: 0.45 × ATR(14) below entry. Target: 0.6R.
- Time exit: 06:00 UTC the same trading day if neither stop nor target is hit.
- Fixed 0.01 lot. Broker order carries stop loss and take profit.
- Fixed lab record: 142 trades, +0.2595R, 73.2% win, t 6.96, DSR 0.9962 at 993 trials, exits 90 target / 48 time / 4 stop, max DD -3.2R, total +36.8R.

## 2. `gold-everyday-drift-v1`

Round 12 rule.

- Market: XAUUSD. Long only, no indicators.
- Entry: market buy at 00:00 Cairo (22:00 UTC) every trading day. If Exness gold is closed, wait for the first open minute and retry.
- Exit: close at 05:00 Cairo (03:00 UTC) the same day. No overnight hold.
- Fixed 0.01 lot. No stop loss and no target, as in the tested version.
- Force-close guard: if the position is still open at exit time and the close fails, close it again on the next cycle.
- Optional filter setting (`everydayDriftFilterEnabled`, off by default): skip a day when the prior 40 days' average 22:00–03:00 move is negative.
- Fixed lab record:
  - Plain: 3814 trades, +0.542 USD/oz at 0.22 cost, t 5.01.
  - Filtered: 2837 trades, +0.738 USD/oz, t 5.54, win 55.0%, max DD -184 USD, DSR 0.991.

## Risk per trade on the demo balance

- `gold-strong-day-break-sameday-v1`: stop is 0.45 × ATR(14). At 0.01 lot (1 oz), the USD risk equals the stop distance in dollars per ounce. A wide stop can risk up to about **33 USD per trade**, which is **3.3% of a 1,000 USD demo balance**. The exact `riskMoney` and equity percentage are logged on each order.
- `gold-everyday-drift-v1`: **no stop loss**, so risk is not capped by a stop. At 0.01 lot (1 oz), each 1 USD/oz move is 1 USD of P&L. A 33 USD/oz adverse move is 33 USD, or **3.3% of a 1,000 USD demo balance**; a larger move is larger and runs until the 03:00 UTC force close.

## Endpoints

- `/api/demo-rules` — both demo rules, test records, live order state, risk notes, filter setting.
- `/api/demo-rules/:id` — one demo rule by id.
- `/api/demo-rules/settings` (POST, locked like Settings) — toggles `everydayDriftFilterEnabled`.
- `/api/shadow-gold-strong-day` — compatibility alias returning the real demo state for the strong-day rule.
- `/api/lab` — includes both demo rules under `demoRules`.
- `/api/rules` — still lists only the three live rules.
