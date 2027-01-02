# Round 16 — Gold demo drift disaster cap and pre-registered trial

**Research and demo only. No live rule changed, no other demo rule changed, no API shape or setting changed, no deploy. The sealed hold-out was not read or touched.**

## 1. Demo drift disaster cap (server change)

- Changed files: `server/demotraders.js`, `server/demorules.js`.
- Config constant: `DRIFT.disasterCapUsd = 120` in `server/demotraders.js`; `DRIFT.testedAccountUsd = 1000`. Change that one constant to resize the cap later.
- Rule: the demo drift position is closed early only if its loss reaches $120 at the rule's current lots (12% of the $1,000 tested account; at 0.01 lot, 1 oz, $1/oz = $1). The normal 03:00 UTC exit is unchanged. The cap is checked only before 03:00 UTC. If the cap triggers, the server logs one clear line with the loss in USD and the price:

```
Disaster cap fired for gold-everyday-drift-v1: loss $120.00 USD at price 1234.567 (cap $120.00), closing order <id>
```

- The cap uses the position's own `lots` and `valuePerUnit`, so it works at whatever lots the rule already uses. A failed close is retried next cycle and does not log the trigger line again.
- Demo drift only. The strong-day demo rule, live rules, API shape, settings and hold-out were not changed.

## 2. Pre-registration

- Definition: `scripts/rounds/round16-gold-daily.json`; record: `scripts/rounds/round16-gold-daily.preregistration.json`.
- Registered before the Round 16 test ran: **2027-01-02T05:45:10.460Z**, SHA-256 hash **d7f4b73c7b13704bd5a6465201616b5e9a74a8091040b5c006d49ce6980a3146** (hash of definition file bytes).
- New trials: **1** (`wf-roll-menu-cap-12pct`). Every new row is counted in N and DSR variance. Prior trial count: **1082** (993 Round 11 + 69 Round 13 + 13 Round 14 + 7 Round 15). Total N for DSR: **1083**.

### Trial variance and DSR count

| Cost | Prior Sharpes | Round 16 new Sharpes | Trial Sharpe SD | Trial variance V | N |
|---|---:|---:|---:|---:|---:|
| 0.20 | 89 | 1 | 0.3467 | 0.12020 | 1083 |
| 0.24 | 89 | 1 | 0.3216 | 0.10341 | 1083 |
| 0.30 | 89 | 1 | 0.2883 | 0.08314 | 1083 |
| 0.45 | 89 | 1 | 0.2414 | 0.05828 | 1083 |

## 3. Trial result

One trial: the 12% ($120) disaster cap on top of the Round 15 monthly rolling 3-year walk-forward selector among roll lookbacks 20/40/60 for the drift rule. Only prior 36 months of data are used to choose the lookback each month from 2013-2025. 1R = 1 USD/oz at 0.01 lot.

| Test | Trades | /yr | Net 0.45 | t 0.45 | Blocks @0.45 | DSR 0.45 | Net 0.20 | t 0.20 | DSR 0.20 | Worst loss/trade USD | Gate @0.45 |
|---|---:|---:|---:|---:|---|---:|---:|---:|---:|---:|---|
| Plain everyday drift (reference) | 3790 | 237 | 0.2913 | 2.69 | -0.088 / -0.025 / 0.909 (1/3) | 0.0000 | 0.5413 | 5.00 | 0.9978 | 47.49 | FAIL |
| Walk-forward roll selector, no cap (reference) | 2321 | 145.1 | 0.5486 | 3.64 | 0.165 / 0.108 / 1.014 (3/3) | 0.9994 | 0.7986 | 5.29 | 0.9999 | 47.49 | PASS |
| Walk-forward roll selector + 12% disaster cap | 2321 | 145.1 | 0.5486 | 3.64 | 0.165 / 0.108 / 1.014 (3/3) | 0.9994 | 0.7986 | 5.29 | 0.9999 | 47.49 | PASS |

### Cap detail

| Measure | Value |
|---|---:|
| Cap size | $120 (12% of $1000) |
| Cap fires | 0 trades (0.00/yr) |
| Expectancy at 0.45 with cap | 0.5486R |
| Expectancy at 0.45 without cap | 0.5486R |
| Cost of cap at 0.45 | 0.0000R/trade |
| Expectancy at 0.20 with cap | 0.7986R |
| Expectancy at 0.20 without cap | 0.7986R |
| Cost of cap at 0.20 | 0.0000R/trade |
| Worst loss per trade with cap | $47.49 |
| Worst adverse move before exit | $119.27 |
| Cap risk limit at 0.01 lot | $120.00 |
| Gate at 0.45 | **PASS** |

**Trial result: PASS.** 2321 trades (145.1/yr); net **0.5486R** at 0.45 and **0.7986R** at 0.20; t **3.64** at 0.45 and **5.29** at 0.20; blocks **0.165 / 0.108 / 1.014 (3/3)**; DSR **0.9994** at 0.45 and **0.9999** at 0.20.

### Does the cap cost expectancy?

**No.** The cap fired **0 times** in 2010-2025. Net expectancy is identical with and without the cap: **0.5486R** at 0.45 (**0.0000R/trade cost**) and **0.7986R** at 0.20 (**0.0000R/trade cost**). Worst loss per trade with the cap is **$47.49**; the cap only limits a future loss beyond the worst move seen, up to $120.00 at 0.01 lot.

## 4. Plain answer

The cap does **not** cost expectancy: **No** (0.0000R/trade at 0.45). The trial is a **PASS** at 0.45. This is a cap for a future extreme move; it did not fire in the 2010-2025 sample and did not change the edge.

## Checks

- `node --check server/demotraders.js` and `node --check server/demorules.js` pass.
- Focused mock test with a 0.01-lot drift position at entry 4000 and price 3850: the cap closed once and logged one line with loss $150.00 USD at price 3850.000; a second cycle did not log again. A $119.99 loss below the cap did not close. At/after 03:00 UTC the cap was skipped and the normal time exit was called.

## Files

- Server change: `server/demotraders.js`, `server/demorules.js`
- Pre-registration: `scripts/rounds/round16-gold-daily.json`, `scripts/rounds/round16-gold-daily.preregistration.json`
- Script: `scripts/round16-gold-daily.js`
- Results: `research/round16-gold-daily-results.json`
- This report: `docs/round16-gold-disaster-cap.md`
- Nothing was deployed.
