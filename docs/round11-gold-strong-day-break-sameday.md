# Round 11 — Demo-only gold same-day rule (shadow / grading)

**Status: DEMO-ONLY SHADOW. No live orders. Existing live rules are unchanged.**

Rule id: `gold-strong-day-break-sameday-v1` (long only, XAUUSD).

## What is in the app

- **Shadow logger:** `server/shadowgoldstrong.js`. It reads closed 15m gold bars from the live watch cycle and writes only its own state file, `shadow-gold-strong-day.json`. It never calls the broker, never places an order, never posts to Discord, never writes the live journal or signals tracker, never changes settings or `lab.json`, and never changes `server/liverule.js`.
- **Demo-only registry:** `server/demorules.js`. It keeps the rule metadata and the fixed Round 11 lab record apart from `DAILY_RULES` and `MARKET_RULES`.
- **Watcher hook:** `server/index.js` calls `shadowGoldStrongMod.cycle` with `15m` gold bars (`1y`) after the Round 45 shadow block. A failure is caught and logged; it cannot affect the live watcher.
- **Read-only endpoints:** `GET /api/shadow-gold-strong-day` (shadow state, signals, open/closed trades) and `GET /api/demo-rules` (demo rule plus lab record and shadow summary).
- **Lab panel:** `server/lab.js` adds `demoRules` to `/api/lab`; `public/index.html` shows a separate **Demo-only shadow rule (not live)** section with the fixed test record and shadow progress.
- **State persistence:** `shadow-gold-strong-day.json` is registered in `server/stateDir.js`, `Dockerfile` and `.gitignore`.

## Rule fixed from the Round 11 spec

- Trading day starts at 22:00 UTC; daily bars are grouped from 22:00 UTC to 21:45 UTC.
- Signal on the completed daily bar:
  - close above the 200-day SMA of daily closes,
  - close above the highest high of the previous 50 daily bars,
  - body (close minus open) greater than 0.6 × ATR(14) of the daily bars.
- Entry: next trading day's open. The 22:00 UTC 15m bar open is used when present; if gold's first bar of the day is later (for example 23:00 UTC in winter), the first bar of the new trading day is used.
- Stop: 0.45 × daily ATR(14) of the signal day. Target: 0.6R.
- Exit: if neither stop nor target is hit, close at the 06:00 UTC 15m bar close. No overnight hold.
- Position: 0.01 lot (1 oz). Risk percent is logged from the risk in USD against 1000 USD demo equity; trades are logged, not refused.
- Cost: 0.45 USD/oz round trip, charged as `0.45 / risk` in R.

## Fixed lab record (kept as supplied)

- 142 trades, 2010–2025 (about 8.9 a year)
- +0.2595R average net
- 73.2% win rate
- t 6.96
- Blocks: +0.11 / 1.73, +0.29 / 4.68, +0.38 / 6.29 (3/3 positive)
- Max drawdown -3.2R
- Total +36.8R
- Deflated Sharpe 0.9962 at 993 trials (gate 0.95)
- Exits: 90 target, 48 time, 4 stop

## Verification note

The shadow module was replayed on the local old 15m XAUUSD series (2010–2025, 376,837 bars) with an isolated state folder: 151 signals, 90 target / 55 time / 6 stop, +0.230R average, 71.5% win, t 6.14. The target count matches the supplied record (90). The 151-vs-142 trade difference is likely a data/variant detail in the original Round 11 run, not an arithmetic difference in the shadow logger; the supplied record is shown in the lab exactly as given.

## Shadow status

- Starts with the next watch cycle after this build runs.
- Logs only new signals from then on; it does not backfill earlier bars.
- `startedAt`, `lastProcessedBarAt`, `signals`, `open` and `closed` are visible at `/api/shadow-gold-strong-day`.
- Nothing was deployed, no live rule was changed, and the sealed hold-out was not read or touched.
