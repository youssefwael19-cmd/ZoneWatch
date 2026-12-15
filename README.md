# Zone Watch — trading agent

A market-watching assistant for XAU/USD and NASDAQ. It polls price, watches your
supply and demand zones, warns you when price approaches or enters one, and
tracks the economic calendar so you know when news risk is about to hit.

## What it does

**Live watch**
- Polls price for XAU/USD and NASDAQ on an interval you control (default 30s)
- Evaluates every zone against the live price
- Fires an alert once per approach (not every poll) when price enters the
  alert band or steps inside a zone
- Beeps and can send a desktop notification
- Shows the nearest zone for each instrument

**Zones**
- Add, edit, disable and delete supply and demand zones
- Each zone has a price range, a type, a label, notes and an alert distance
- Alert distance is per zone: how close price must get before you are warned

**News**
- Economic calendar from a free feed, filtered to USD events
- Flags a "news risk" window from 60 minutes before a high-impact event until 30 minutes after it, so a missed check cannot lose the warning
- Recent headlines from financial RSS feeds
- All cached for 10 minutes so the feeds are not hammered

**Risk calculator**
- Account balance, risk %, stop distance and value per point → position size

**Journal**
- The trade review analyzer from earlier versions, unchanged

## Running it

```bash
npm install
npm start          # http://localhost:3000
```

It starts in **demo mode** with simulated prices, so you can try everything
without a key.

## Going live with real prices

TradingView's free plan has no price API, so the watcher uses Twelve Data's
free plan (real-time forex including XAU/USD, 8 requests/min, 800/day).

1. Sign up at twelvedata.com/register (free Basic plan, no card)
2. Copy the API key from your dashboard
3. Open the app, go to the **Settings** tab, paste the key, press **Save key**
4. Press **Test connection** to confirm both instruments return prices

The app switches to live prices automatically once a key is saved. The key is
written to `settings.json` on the machine running the app (permissions 600) and
is never sent back to the browser — the screen only shows the last four
characters. Remove it any time with **Remove key**.

You can also supply the key as an environment variable instead, which takes
precedence over the saved one:

```bash
TWELVE_DATA_API_KEY=your_key npm start
```

## Where each price comes from

Each instrument has its own source, chosen on the Settings screen.

| Instrument | Default source | Symbol | Needs a key? |
| --- | --- | --- | --- |
| XAU/USD gold | Twelve Data | `XAU/USD` | Yes |
| NASDAQ 100 | Yahoo | `^NDX` | No |

**Why Nasdaq uses Yahoo.** Twelve Data's free plan covers real-time US stocks,
ETFs, forex and crypto, but *not* index symbols like `NDX` — those need a paid
tier. Yahoo's chart endpoint returns the real index level for free, so Nasdaq
gets the actual index number rather than a proxy. It is an unofficial endpoint,
so treat it as best effort: if it ever stops working, switch the instrument's
source to `twelvedata` and use the symbol `QQQ`, which is the Nasdaq-100 ETF.

Be aware `QQQ` trades around 1/45th of the index level. If you switch, redraw
your Nasdaq zones on the new scale. The Zones tab flags any zone whose price is
wildly far from the live price with a **check scale** badge.

### Changing a source or symbol

Settings → **Instruments & sources**. Each row has a source dropdown
(`auto`, `yahoo`, `twelvedata`, `demo`) and a symbol box. Press
**Save instruments**, then **Test connection**.

Saving an instrument preference never clears a saved API key.

The dashboard shows a clear error on the price card if a symbol is unavailable,
rather than failing silently.

### Environment variable overrides

Useful for scripting, and they take precedence over the saved ones:

```bash
TWELVE_DATA_API_KEY=your_key   # the API key
TWELVE_XAUUSD_SYMBOL=XAU/USD   # override gold's provider symbol
TWELVE_NASDAQ_SYMBOL=QQQ       # override Nasdaq's provider symbol
MARKET_PROVIDER=demo           # force simulated prices everywhere
```

### Polling and rate limits

The free Twelve Data plan allows 8 requests per minute but only ~800 per day.
Run continuously, that is one request every ~108 seconds — nowhere near fast.

So the app protects your key instead of spending it in an afternoon:

| Provider | Minimum gap between requests |
| --- | --- |
| Twelve Data | 120 seconds |
| Yahoo | 5 seconds |
| demo | none |

When a request is skipped, the last known price is returned and marked as
cached with its age, so the dashboard never pretends a stale number is fresh.
There is also a daily counter that stops at 780 requests and says so.

**Practical consequence:** gold on Twelve Data spot updates about every two
minutes. If you want gold updating every 10 seconds, switch its source to
**yahoo** (`GC=F`, gold futures) in Settings. That is key-free and fast, but it
is the futures contract, which trades a few dollars away from spot XAU/USD. The
app automatically shifts detected zones by that difference so levels still line
up with the price you are watching.

### Candle history from OANDA (optional)

Zones, signals, the lab and the research scripts all read candle history, not
the live quote. That history comes from Yahoo by default. If you have an OANDA
account — the free **practice** account is enough, and it is the same token the
direct broker uses — the app can read those candles from the broker instead:

```bash
OANDA_API_TOKEN=your_practice_token npm start
```

With a token set, the ten instruments OANDA lists move to broker candles:

| App symbol | OANDA instrument |
| --- | --- |
| XAUUSD | `XAU_USD` |
| NASDAQ | `NAS100_USD` |
| EURUSD, GBPUSD, USDJPY, AUDUSD, USDCAD, USDCHF, AUDJPY, NZDJPY | `EUR_USD`, `GBP_USD`, `USD_JPY`, … |

BTCUSD stays on Yahoo: OANDA no longer lists crypto instruments. Any symbol
OANDA does not recognise also stays on Yahoo — a mapping is never guessed.

| Variable | What it does |
| --- | --- |
| `OANDA_API_TOKEN` | The only switch. With no token, every instrument reads Yahoo. |
| `OANDA_ENVIRONMENT` | `practice` (default) or `live`. The practice host is used unless you ask for live. |
| `CANDLE_PROVIDER=yahoo` | Start on Yahoo even though a token is saved, e.g. to compare feeds for a day without deleting the token. A feed saved in Settings wins; the variable is only the default before a choice is saved. |

Bars are cached for three minutes, and long ranges are paged from OANDA in
5,000-bar requests, so a year of hourly history is complete rather than
silently cut short. Only market data is read: no order, stop or account call is
made from this path.

If OANDA rejects the token, does not offer an instrument on your account, or is
unreachable, that instrument falls back to Yahoo and logs one warning. A
credential problem costs freshness, not the dashboard.

Two scale notes, because broker data is not the same series as the feed it
replaces:

- Nasdaq candles switch from the cash index (`^NDX`) to OANDA's `NAS100_USD`
  CFD. They track each other closely but are not identical, so levels can sit
  a few points apart.
- Gold candles switch from the `GC=F` futures contract to spot `XAU_USD`. The
  two differ by the futures basis, which moves.

If a pair only has to be consistent with itself, that is fine — the zones and
stops on it are all built from the same bars. Redraw a market's zones after
switching if you want them to sit exactly where the new series trades.

### Candle history from Deriv (no account)

OANDA needs an account. Deriv's market-data API does not: `ticks_history` is
unauthenticated, so candle history can come from Deriv with no login, key or
account of any kind.

Choose **Settings → Candle feed → Deriv**, or start once with
`CANDLE_PROVIDER=deriv npm start`. The saved choice is what the server uses;
the variable is only the default before a choice is saved.

It speaks Deriv's public WebSocket API
(`wss://api.derivws.com/trading/v1/options/ws/public`) and asks for
`style: "candles"` in 5,000-bar pages, walking backwards with `end` until the
requested range is covered. That is enough depth for the app's windows — a year
of hourly bars is about two pages.

| App symbol | Deriv symbol |
| --- | --- |
| XAUUSD | `frxXAUUSD` |
| NASDAQ | `OTC_NDX` |
| EURUSD, GBPUSD, USDJPY, AUDUSD, USDCAD, USDCHF, AUDJPY, NZDJPY | `frxEURUSD`, `frxGBPUSD`, … |
| BTCUSD | `cryBTCUSD` |

| Variable | What it does |
| --- | --- |
| `CANDLE_PROVIDER=deriv` | Default a fresh install to Deriv. The choice saved in Settings → Candle feed wins, and Deriv also quotes live prices from the same Deriv instruments. |

Live quotes follow the candles. One Deriv socket stays open and subscribes to
the same instrument the candles use (`frxXAUUSD` for gold, `OTC_NDX` for the
Nasdaq and so on), so a market's bars and its live price are one series rather
than two feeds joined by a basis offset. The Watch tab's feed table marks those
markets `matched`; a market that keeps a Yahoo or Twelve Data quote is marked
`split feeds`. The tick subscription reads a quote, bid, ask and timestamp
only — still no account, order or proposal call.

Markets that are not configured for Deriv candles keep their normal quote
source, and a Deriv candle fetch that falls back to Yahoo is shown as a split
rather than hidden.

Deriv's socket needs a WebSocket client, which Node 22 and newer ship. On Node
20 the provider logs one warning and falls back to Yahoo rather than failing
the dashboard, as it also does when Deriv refuses or cannot be reached. The
warning is logged once per instrument, and only the market-data call is made —
no account, order or proposal request is sent.

Two scale notes, because this is again a different series:

- Gold moves from the `GC=F` futures contract to Deriv's spot `frxXAUUSD`.
- Nasdaq moves from the cash index (`^NDX`) to Deriv's `OTC_NDX` US Tech 100
  CFD. They track closely but are not the same series, so redraw zones after
  switching if you want exact levels.

Deriv's CFDs also quote only while their market is open, so a 5-day intraday
request contains fewer bars than Yahoo's series — about 170 fifteen-minute bars
on the Nasdaq rather than 480. Indicators use the bars that exist; closed hours
are not padded with flat candles.

## TradingView charts

The Watch tab embeds TradingView's free chart widget for viewing. Those charts
are for looking at price structure while you manage zones — the alerts
themselves run on the polling provider. Change the chart symbols in
`server/market.js` (`tradingView` field) if you prefer different brokers or
contracts.

## Discord alerts

Alerts can be pushed into a Discord channel as rich embeds showing the
instrument, zone, live price and distance.

1. In Discord, right-click the channel → **Edit Channel → Integrations →
   Webhooks → New Webhook → Copy Webhook URL**
2. In the app: **Settings → Discord alerts**, paste the URL, press
   **Save webhook**
3. Press **Send test alert** — a green "Connection test" card should appear in
   the channel

A webhook is used rather than a bot, so there is no bot token to host and
nothing that has to stay connected to Discord. The URL is stored server-side
and only ever shown back as its last six characters.

The server polls the market on its own every 30 seconds, so Discord alerts
arrive even when no browser is open. High-impact news warnings are posted once
per event and can be switched off with the checkbox.

### Separate channels

One webhook is enough to start, but alerts, signals and recaps can each go to
their own channel. Create a webhook in each channel you want (same steps as
above) and paste them under **Settings → Discord alerts** — each purpose has
its own box, and news has its own section with a save and test button:

| Channel | Carries |
| --- | --- |
| Alerts | price entering or approaching a zone, broken zones, daily-loss guard, feed watchdog, heartbeat and health warnings |
| Signals | signal entries, approach warnings, IVB breakouts |
| Results | every **win**, **loss** and expiry, with the pips and the money |
| News | economic-calendar warnings, session and market open/close |
| Daily recap | the 21:00 UTC daily recap and the daily gate digest |
| Weekly recap | the weekly recap and the weekly paper review |

Any box left empty falls back to the default webhook, news included: an empty
news box does not silence news, it sends it wherever the default webhook points.
A dedicated news webhook always wins when one is saved, and news has its own
**Save news channel** / **Send test to news** buttons for exactly that reason.

What arrives in the news channel is calendar risk plus session times, and nothing
else. A **News risk** embed is posted when a high-impact **USD** event is 60
minutes or less away, once per event (a six-hour guard stops repeats). Headlines
from the RSS feeds stay in the dashboard's News tab and are never posted. So a
reading of "sessions arrive, news never does" usually means no qualifying event
has come inside that window while the app was running — the message is a warning
before the release, not a feed.

The window is deliberately early and deliberately forgiving. It opens an hour
before the release, which is enough lead for a slow or restarting cycle to still
warn in time, and it stays open for 30 minutes after the release. That second
half is what stops an event being lost: if no cycle ran during the whole lead
window — the host was asleep, a deploy was in flight, the calendar fetch was
rate-limited — the first cycle that does run still reports it as "released N min
ago" rather than staying silent for the rest of the day. Events are deduplicated
by title and release time, so the wider window cannot post the same warning
twice, and the announcement record survives a restart.

Alerts, signals and results are three separate places on purpose: zones fire all
day, entries are the setups to act on, and results are the record of how they
went. Keeping the last two out of the zone stream means a channel you can read
like a scorecard, and muting zone noise never mutes a win or a loss.

### Asking the assistant from Discord: `/ask`

The assistant can answer inside Discord through a slash command. That is the one
place the app receives data from Discord: a small HTTPS endpoint Discord calls
for every command, with an Ed25519 signature over the exact request body. No bot
connection is kept open, and the endpoint is not protected by the dashboard
password — Discord cannot send a cookie — so the signature and a single allowed
Discord user id are the access control. Every answer spends the owner's model
credits, which is why only one user id may ask.

Setup, once:

1. Create an application at **discord.com/developers/applications**.
2. Copy its **Application ID** and **Public Key**.
3. In **Settings → Discord alerts → Ask the assistant from Discord**, paste both
   plus your own Discord user id (Discord settings → Advanced → Developer Mode,
   then right-click yourself → **Copy User ID**), and press **Save /ask setup**.
4. Copy the **Interactions endpoint URL** shown there and paste it into the
   application's **Interactions Endpoint URL**. Discord immediately sends a
   signed PING; the app answers it, so the URL saves only when the fields above
   were saved first.
5. To create the command without hand-written API calls: on the app's **Bot**
   tab reset the token, paste it into the same panel, press **Register /ask
   command**, then wait a minute for Discord to publish it. Invite the app with
   the `applications.commands` scope so the command appears in your server.

Then `/ask question: is gold near a zone?` in the channel answers there. The
answer arrives as a follow-up a few seconds later because Discord wants an
acknowledgement within three seconds and the assistant takes longer. The bot
token is only ever used to register the command and is stored server-side,
never shown back. The same conversation history as the panel is used, so a
question asked in Discord and the next one in the panel share context.

One caveat specific to this deployment: a command that arrives while the host is
restarting has to wait for the app to come back and may overrun Discord's
three-second acknowledgement. Nothing idles the app out on an always-on host, so
this only happens around a restart or an update; repeating the command once the app
is back works.

### Pips, not price distance

Every signal, zone alert and result also states the distance in **pips**
(`server/pips.js`): a EURUSD stop 30 pips away reads `30 pips`, gold reads in
0.1 steps, yen pairs use the second decimal. The Nasdaq index is quoted in
index points, so its messages say `pts` rather than calling a point a pip.

Win and loss messages add the pips the trade actually moved, and — when the
signal carried a position size — what that was worth in money. A paper trade
risks exactly its `riskMoney` at 1R, so the money line is the R multiple
applied to the risk: a 2R win on a $10 risk reads `+$20.00`.

### The spread comes first

A trade has to clear the broker before it pays you, so every result is stated
three ways: `Pips` (what price moved), `Spread` (what the broker took), and
`Net` (what is left, in pips and in R). Money is calculated from **net** R.

The spread is the account's own live reading from the MT5 bridge when it is
under fifteen minutes old (`server/executor.js` → `liveSpreads`), and otherwise
the modelled table in `server/costs.js`. Signal messages show the spread in
force at the moment the signal was sent, because a 4-pip target against a 2-pip
spread is not a 4-pip trade — and a winner that only just beat the spread reads
as the near-nothing it is: a 2R winner on EURUSD becomes `+58.8 pips
(+1.96R)`, not `+60 pips (+2.00R)`.

Discord cannot host the dashboard itself: the app stays in the browser and
Discord receives the alerts.

### The daily recap

Once a day, at or after 21:00 UTC, the app posts one recap to the **daily
recap** channel (falling back to the default webhook if none is set). It is kept
separate from the weekly recap, which goes to the **weekly recap** channel:

```
**Zone Watch · daily recap · Mon, 16 Nov 2026 21:00:00 UTC**
Feed: 10 markets · 36 zones (36 auto) · live.
Alerts: 12 sent, 3 held by a gate · 2 zones broke.
Signals: 3 closed today (1W/1L, 1 expired, +1R) · 2 open now.
Auto-trading (paper): equity $1032.50 · today +$8.40 · 1 open, 12 closed all time.
Gate: 2 markets cleared (EURUSD, AUDJPY).
Closest to a zone: GBPUSD 0.0004 away of supply 1.32–1.3214 · XAUUSD inside of demand 3800–3810.
```

It is sent whether or not anything happened, which is the difference between it
and the older conditional digest — a quiet day is still a fact worth knowing,
and silence should mean the app is down, not that it had a dull day. The old
digest's text is still available at `/api/digest`, and `GET /api/recap/daily`
returns tonight's recap without sending it. **Send daily recap now** in Discord
settings posts it immediately; `POST /api/recap/daily/send` with
`{"preview":true}` builds it without touching Discord. The day it last sent is
stored in `dailyrecap.json`, so a restart cannot send the same day twice.

### The daily gate digest

Right after the recap, the same channel gets a gate digest: one line per market
saying which gates are holding it and why. It is built from the same lock
readings as **Held back** in the dashboard, so the two can never disagree:

```
**Zone Watch · gate digest · Mon, 23 Nov 2026 21:00:00 UTC**
11 markets: 1 held · 10 partly open · 0 open.

**XAUUSD** — partial
• Strategy lab: no edge — -0.078R per trade (needs above 0.08R) — exploration only: one quarter-size trade to gather evidence
• Proven rule: no rule is proven in ranging-volatile — exploration can still take one quarter-size trade

**NASDAQ** — held
• Market hours: no fresh price for 3495 minutes — the feed looks shut
• Strategy lab: no edge — 77 unseen trades (needs 100) — exploration only: one quarter-size trade to gather evidence
```

Only gates that are actually in the way are listed, so the first bullet is the
one that stopped the market. A market whose lab verdict is "no edge" still
shows the lab as partly open while the exploration budget has room, because it
is not silent — it is reduced to one small evidence trade.

The one exception is the edge pause. A market is paused when its fresh Lab
verdict says "no edge" and the net expectancy is negative. The lab lock is then
held with the figure that paused it (for example `paused by the edge test:
-0.317R per trade net over 118 trades, t=-3.25`), and the market sends no new
signal at all — no alert, no exploration trade, no order. The rule is read from
the verdict, never from a list: a fresh test that clears the unchanged gate
(above 0.08R net, t-stat 2 or more, 2 of 3 blocks positive and 100 trades)
reopens the market by itself. The Lab tab lists every paused market with its
figure at the top, and marks the row `PAUSED BY EDGE TEST`. Long days are split
across messages rather than trimmed, and the day it last sent lives in
`gatedigest.json` so a restart cannot double-send.

## Entry timeframe

`ENTRY_TIMEFRAME=5m|15m|30m|1h|4h` selects the candle interval used for entries
and for the lab. It defaults to `15m`, and the live watcher and the lab read the
same setting so a verdict can never describe a different rule from the one that
sends alerts. The higher-timeframe filter is one step above the entry (5m →
30m, 15m → 1h, 30m → 1h, 1h → 4h, 4h → 1d). Yahoo has no native 4h interval, so
Yahoo 4h bars are aggregated from its 1h bars; Deriv and OANDA serve 4h directly.

Changing the timeframe requires a restart and a fresh lab run. Stored verdicts
carry their timeframe and rule set, and a verdict from another timeframe is
treated as untested — which means held, not allowed.

A redeploy, a rule change, a live-filter or cost change, or a provider switch
retires the verdicts that were measured on the old inputs. Every affected market
is then measured back to back,
one per watch cycle, instead of one per 45 minutes — a restart that invalidates
five markets refills in a few minutes rather than a few hours. A market that
fails is tried once per change and its error is kept, so a broken feed cannot
spin the lab.

Every verdict also records `covered` — the first and last bar it was measured
on, plus the count — because a provider can answer a range request with far less
history than the range implies. The dashboard shows it as `data from → to`, so a
"2y" study on three months of bars cannot pass for two years.

### Where the 15m series comes from

Yahoo answers a 15m request with 60 days and refuses anything longer, and 60
days of 15m is 7–31 trades. A gate that needs 100 trades could never be reached
on it, so no market could ever prove itself — every verdict said "not enough
trades" no matter how the rule performed. The 15m entry series therefore comes
from Deriv whenever Yahoo is the pick: it serves about a year of 15m (24,000 bars
once the weekend is gone), which measures 110–120 trades per market. 5m and 30m
are routed the same way, for the same reason: Yahoo caps every intraday interval
at 60 days, and a timeframe the lab cannot get a year of is a timeframe it
cannot measure. The FX pairs and spot gold move; the index and crypto rows stay on Yahoo, because Deriv's OTC
index trades different hours from the cash `^NDX` the watcher quotes and its
crypto series is a different market. The lab refuses a verdict measured on a
series the watcher does not trade, so the watcher reads the same series —
`/api/candle-feeds` names it, with a `note` giving the reason. Choosing Yahoo
explicitly in Settings still means 60 days, and the lab then reports a short
sample instead of pretending otherwise.

`/api/lab` reports that state in `pending`: one row per market with no usable
verdict, the `reason` (for example `entry series changed (60d/yahoo → 1y/deriv)`,
`rules changed (...)`, `never measured`), `open` for whether the market is
trading right now — a holiday or a broker break shows as `open: false` rather
than as a feed fault, and `closedBy` says whether the session calendar or the
broker's own quote closed it — and `error` for the last failure while measuring
it. An empty `pending` means every market has a verdict this build stands
behind. The dashboard shows the same list under **Not measured**.

`/api/audit` carries the daily guard's own account of itself:
`gates.guard.contributors` lists the signals that resolved today, in the order
they closed, with their side, outcome and R, whether the alert was delivered or
held (and the held reason), and which of them the loss limit counted.

### Entry timeframe and hold length

A gate needs a sample before it means anything, so every entry timeframe the app
supports was measured with the same rule, the same modelled costs and the same
bar: 5m, 15m, 30m, 1h and 4h, and — for the slower ones — with a trade allowed
to stay open five days instead of the live 24-hour clock. The sweep is
reproducible with `node scripts/timeframe-study.js --timeframes 1h,4h --holds
24,120,240`; it changes no setting and writes no verdict, because a variant here
is evidence about a rule the watcher does not trade. `--targets 1,1.5,2,3` and
`--confluence 0,2,3` measure the other two numbers the entry rule owns: the
payoff multiple (the live rule takes profit at 2R) and how many of the five
checklist conditions a setup must meet before it is sent (the live setting is 0).
`--hours 7,8,9` and `--skip-hours 0,1,2` restrict the UTC hour the entry bar
starts in, and `--hourly` prints the per-hour breakdown of whatever cell ran.

Seventy-six cells, 30 November 2026: nine FX/gold markets at 15m, 30m, 1h and
4h (1h and 4h at 24-hour, five-day and ten-day holds; 5m on gold and EURUSD).

| Timeframe, hold | Best cell | Why it did not pass |
| --- | --- | --- |
| 5m, 24h | XAUUSD +0.187R, 48 trades, 3/3 blocks | too few trades — Deriv serves about three months of 5m |
| 15m, 24h (live) | XAUUSD +0.107R, 115 trades, 3/3 blocks | t = 0.94 and below +0.08R |
| 30m, 24h | XAUUSD +0.077R, 54 trades, 1/3 blocks | trade count and folds; every other market negative |
| 1h, 24h | EURUSD −0.101R, 51 trades | all nine markets negative |
| 1h, 5d / 10d | USDJPY −0.046R (gross +0.014R), 2/3 blocks | still negative after costs, t = −0.28 |
| 4h, 24h | EURUSD −0.009R, 57 trades, 2–12% win rates | the 24-hour clock is six bars at 4h: almost every trade dies before it resolves |
| 4h, 5d | EURUSD +0.057R, 37 trades, 2/3 blocks | 37 trades; two years of 4h cannot reach 100 |
| 4h, 10d | EURUSD +0.259R, 34 trades, 2/3 blocks | 34 trades and t = 1.23 |

### How much history each timeframe can actually get

Measured, not assumed, on 30 November 2026:

| Interval | Feed | Bars | Oldest bar |
| --- | --- | ---: | --- |
| 5m | Deriv (`frx*`) | ~26,000 | about three months |
| 15m | Deriv (`frx*`) | 24,185 | 2025-12-01 |
| 30m | Deriv (`frx*`) | ~12,000 | 2025-12-01 |
| 1h | Yahoo | 12,293 | 2024-12-02 |
| 4h | Yahoo (built from 1h) | 3,169 | 2024-12-02 |

Deriv's history for these instruments stops at about one year whatever the
interval: an hourly pull pages back to 6,061 bars on `frxEURUSD` and the next
page is empty, and asking for an older `start`/`end` window returns the same
recent page instead of the window. Yahoo refuses anything past 730 days for 1h
(HTTP 422 on a five-year request). So an hourly entry stays on Yahoo, because
that is the deeper of the two — routing 1h and 4h to the broker, which looked
like the obvious next step, would have halved the sample instead of growing it.

That is also why the long-hold cells cannot reach the gate: an hourly verdict
contains 38–66 trades in the two years available, and 100 trades at that
frequency needs roughly five years. The cells are measured and reported anyway,
so the answer to "would holding longer work?" is a number rather than a hunch —
and nothing is promoted on 34 trades.

What the numbers say, in order of how much they matter:

1. **Slower with the live clock does not work.** At 4h a trade expires after six
   bars, so the entry never gets to play out — win rates collapse to 2–12%. Giving
   the same entries five days fixes most of that (EURUSD 4h: −0.009R → +0.057R;
   USDCHF: −0.333R → +0.027R), and ten days lifts EURUSD to +0.259R, but the
   samples are 28–48 trades over two years, and 100 trades at that frequency
   needs about five years of hourly history that no reachable feed sells.
2. **Faster looks better per trade and cannot be proven.** Gold's 5m cell is the
   best in the whole sweep (+0.187R, all three blocks positive), but it is 48
   trades. Costs also bite hardest there: EURUSD at 5m keeps +0.029R of a
   +0.261R gross edge, because spread and commission take 0.157R per trade, where
   the same pair at 4h pays 0.021R. The faster the timeframe, the larger the cost
   as a share of R — that is the real reason scalping is hard here, not the
   entries.
3. **Taking several timeframes at once adds nothing.** The book holds one
   position per market, so a second entry timeframe competes for the same slot
   instead of diversifying it. And each timeframe must clear the gate on its own,
   which none did. The multi-timeframe structure the app already has is the 1h
   trend filter and the daily EMA50/200 bias, which every entry is measured
   against.
4. **Seventy-six cells is itself a risk.** At a 95% bar, testing that many cells
   would be expected to produce a few false positives; none passed anyway, and a
   pass also needs t ≥ 2 and two of three blocks positive. Nothing was promoted,
   and the live entry timeframe stays 15m.

### Payoff multiple and entry checklist

Target the same rule at 1R, 1.5R, 2R and 3R on 15m, 30 November 2026, live
confluence (0), one year of Deriv history:

| Market | 1R | 1.5R | 2R (live) | 3R |
| --- | --- | --- | --- | --- |
| XAUUSD | 48.8% win, −0.007R, 1/3 | 37.3%, +0.078R, 2/3 | 36.2%, +0.089R, 3/3 | 36.2%, +0.086R, 3/3 |
| EURUSD | 50.4%, −0.075R, 1/3 | 33.6%, −0.099R, 1/3 | 33.6%, −0.084R, 1/3 | 32.2%, −0.093R, 1/3 |
| USDJPY | 44.6%, −0.121R, 0/3 | 30.3%, −0.116R, 0/3 | 30.3%, −0.086R, 1/3 | 30.3%, −0.058R, 1/3 |

A tighter target buys win rate and gives it straight back in payoff: gold goes
from 36% to 49% wins and still ends at zero, because each win is worth half as
much. EURUSD at 1R wins 50% of the time and loses money, since 0.106R of cost
per trade needs 55.3% wins at 1R before anything is left ((1 + cost) / (1 + 1)). The live 2R is
not the problem the win rate suggests; a low win rate is what a 2R target looks
like. `t >= 2` was never close in any payoff cell.

Requiring two of the five confluence conditions before entry (`minConfluence 2`,
15m, 2R):

| Market | live (0) | 2 conditions | 3 conditions |
| --- | --- | --- | --- |
| XAUUSD | 116 trades, +0.080R, 3/3 | 109 trades, +0.111R, 3/3, t = 0.96 | 84 trades, +0.059R, 2/3 |
| EURUSD | 116, −0.083R, 1/3 | 106, −0.062R, 1/3 | 93, +0.012R, 1/3 |
| USDJPY | 120, −0.070R, 1/3 | 112, −0.077R, 0/3 | 86, −0.095R, 0/3 |

On the other seven markets at 2 conditions the field did not improve: NZDJPY
−0.179R, GBPUSD −0.206R, AUDUSD −0.283R, USDCHF −0.246R, AUDJPY −0.157R,
USDCAD −0.206R, BTCUSD −0.151R (33 trades). So the checklist is not a general
fix — it is one filter that helped gold, on one year of data, by 0.03R, with a
t-statistic still under 1. A re-run moves a cell by up to ~0.03R because the
newest bars change which zones exist, so that improvement is inside the noise of
the measurement itself.

The strongest cell measured anywhere in this sweep is gold at 5m with two
conditions and a 1.5R target: 46 trades, 45.7% win, +0.263R, t = 1.52, 3/3
blocks. It is also the smallest sample of any candidate, and Deriv only serves
about three months of 5m, so it cannot reach 100 trades.

Nothing here was promoted. `minConfluence` stays 0 and the target stays 2R
because no cell cleared the bar the live rule has to clear, and moving a live
setting to the best of 20+ measured cells is how a backtest becomes a story
about the past.

### Entry hours

The entry rule has no clock: it sends a setup whenever one fires, including at
03:00 UTC on a Sunday. To ask whether that costs money, the study walks the same
rule with an entry-hour filter (`--skip-hours`, or `--hourly` for the breakdown
of a cell it already ran) and buckets every trade by the UTC hour its entry bar
started in.

The filter is applied inside the walk, so a skipped hour does not take the
market's single slot — the next qualifying bar can still trade. That is why an
"exclude these hours" cell has to be simulated again and cannot be derived by
subtracting the per-hour buckets from the total.

Which hours lost money, 15m, 2R, live confluence, one year of Deriv history
(30 November 2026). Trades and net R per market:

| UTC hour | XAUUSD | EURUSD | USDJPY | All three |
| --- | --- | --- | --- | --- |
| 01:00 | 11, −0.087R | 7, −0.576R | 10, −0.312R | 28, −0.290R |
| 10:00 | 2, −0.028R | 7, −0.146R | 5, −0.681R | 14, −0.320R |
| 21:00 | 1, −1.026R | 4, −0.587R | 1, −1.072R | 6, −0.741R |
| 06:00 | 10, −1.033R | 5, +0.190R | 3, +0.561R | 18, −0.428R |
| 02:00 | 5, −0.371R | 4, +0.159R | 9, −0.344R | 18, −0.240R |
| 09:00 | 3, +0.112R | 7, −0.305R | 3, −0.768R | 13, −0.316R |
| 13:00 | 9, +0.274R | 6, −0.457R | 6, −0.600R | 21, −0.185R |
| 15:00 | 5, −0.970R | 10, −0.231R | 7, +0.471R | 22, −0.176R |

The three top rows lose in all three markets; the rest lose in two of three.
No hour loses on every market for a reason anyone can name — 01:00 and 10:00 are
Tokyo and the London morning, and the biggest single loss, gold at 06:00 (0 wins
in 10 trades), sits in the quiet pre-London window while EURUSD and USDJPY both
made money in it. The best hours are equally scattered: 17:00 +0.519R over 13
trades, 19:00 +0.549R over 7, 12:00 +0.368R over 18, 03:00 +0.394R over 15.

So the fair test is not "which hour is worst" but "does removing the losing ones
leave a rule that can still be proven". Two rule-based cuts, re-walked:

| Market | Live, every hour | Skip 01, 10, 21 | Skip all eight losing hours |
| --- | --- | --- | --- |
| XAUUSD | 116 trades, +0.072R, 3/3, t = 0.64 | 106, +0.088R, 2/3, t = 0.74 | 85, +0.174R, 3/3, t = 1.31 |
| EURUSD | 115, −0.073R, 1/3, t = −0.66 | 106, −0.031R, 1/3 | 86, −0.056R, 1/3 |
| USDJPY | 120, −0.055R, 1/3, t = −0.52 | 112, −0.027R, 0/3 | 93, +0.047R, 2/3 |

**Filtering cannot get a cell through the gate, and the trade count is why.** The
sample and the filter fight each other: 116 trades a year is one entry every 7.5
hours, so any cut wide enough to lift the expectancy removes a quarter or more of
the entries and drops the count under 100. Gold's eight-hour cut is the only cell
anywhere that meets the expectancy, the folds and the direction at once — 85
trades, +0.174R, all three blocks positive — and it fails the count and the
t-statistic (1.31 against 2). The widest cut that still keeps 100 trades, gold
without 01:00/10:00/21:00, lands at +0.088R with t = 0.74: the gate's expectancy
bar cleared by 0.008R, and nowhere near its t-statistic. At that sample size,
t = 2 would need roughly 0.24R per trade, three times what the filter produced.

A session cut is arithmetic rather than a discovery: a 9-hour window such as
12:00–20:00 UTC holds about 50 of gold's 116 trades, so a "trade only the
overlap" rule starts under the trade gate and cannot pass it, whatever its win
rate. The same holds for any eight-hour window in this table.

The 24 buckets per market are 1–15 trades each, and the eight excluded hours were
chosen by looking at those same buckets — 72 of them across three markets. At a
36% win rate, ten losing trades in a row (gold at 06:00) is unremarkable, and a
re-run moves a bucket by tens of an R. That is why nothing was promoted: the hour
filter stays a study flag (`--hours`, `--skip-hours`), the live rule still enters
at every hour, and `minConfluence` and the 2R target are unchanged. It also is
not stored in any verdict — the hourly breakdown is printed and written to the
study's `--out` file, and `evaluateMarket` only uses it when the study asks.

### Did the year choose the hours, or the hours choose the year?

A cut picked by looking at 72 buckets is not evidence until it has been tested on
data that was not used to pick it. `--from`/`--to` restrict which entries count
(research only; the live walk has no start or end date), so the same rule can be
walked on half of the history at a time. The folds are recomputed as thirds of
the window that was walked, so a half is judged on its own blocks rather than on
empty ones.

The split is 2025-12-01 to 2026-06-02 and 2026-06-02 to 2026-12-02, and the hours
were chosen from the first half alone, by rule, before the second half was run:

- Negative in **all three** markets: none. Not one hour lost on gold and both
  majors in the first half.
- Negative in **two of three**: 01:00, 04:00, 07:00, 08:00, 13:00, 21:00, 23:00.

That second set, re-walked on the untouched second half:

| Market | First half, every hour | Second half, every hour | Second half, hours cut |
| --- | --- | --- | --- |
| XAUUSD | 50 trades, +0.175R, t = 0.94 | 67, −0.022R, t = −0.16 | 56, −0.040R, t = −0.26 |
| EURUSD | 59, +0.084R, t = 0.53 | 56, −0.239R, t = −1.57 | 42, −0.214R, t = −1.19 |
| USDJPY | 73, −0.046R, t = −0.35 | 46, −0.111R, t = −0.63 | 37, −0.236R, t = −1.24 |

**Gold does not keep its gain.** It made +0.175R on the first half and −0.022R on
the second with no filter at all, and −0.040R on the second half with the
first-half losing hours removed — the filter made it slightly worse, because the
hours it removed were losing in the first half and profitable in the second.
EURUSD and USDJPY also fail to improve. For reference, the eight hours chosen
from the whole year (01, 02, 06, 09, 10, 13, 15, 21) score +0.189R on that same
second half — with t = 1.19 over 51 trades. That is what choosing hours on the
full sample looks like; it is not a result, because the second half was in the
window used to choose them.

Three cut points, not one, because a single split can be unlucky. Each row
chooses its hours from its own first part by the same two-of-three rule, then
walks the hours it chose on the rest of the history:

| First part | Hours cut, chosen on that part | Rest of history | XAUUSD | EURUSD | USDJPY |
| --- | --- | --- | --- | --- | --- |
| 3 months (Dec–Mar) | 00, 03, 08, 09, 15, 21 | 102 / 86 / 83 trades | +0.017R → −0.043R | −0.129R → −0.141R | −0.164R → −0.220R |
| 6 months (Dec–Jun) | 01, 04, 07, 08, 13, 21, 23 | 67 / 56 / 46 | −0.022R → −0.040R | −0.239R → −0.214R | −0.111R → −0.236R |
| 9 months (Dec–Sep) | 01, 02, 03, 04, 07, 08, 09, 11, 12, 13, 15, 18, 21 | 38 / 29 / 27 | +0.092R → −0.013R | −0.159R → −0.184R | −0.191R → −0.455R |

The trade counts are the unfiltered market's in the rest-of-history part; the
filtered cell trades fewer. Filtering made gold worse in all three splits and
left it negative in all three, and it made two of the three majors worse in every
row. The nine-month part is the clearest tell that the method is fitting noise:
thirteen of the twenty-four hours came out "losing", so the rule needed to skip
most of the day to remove them.

Hour identity itself carries almost no information across the split. Comparing
the same hour-market bucket in both halves — 56 buckets — the correlation of
bucket expectancy is 0.01, and by market it is 0.06 (gold), −0.17 (EURUSD) and
0.06 (USDJPY). Buckets that lost in the first half averaged −0.016R in the second
and were still negative 56% of the time; buckets that won averaged −0.128R and
were positive only 38% of the time. A "bad hour" in one half is a coin flip in
the other, which is what 1–15 trades per bucket and a 30% win rate look like.

A half-sample cannot answer the gate either: the largest half here is 73 trades
and the gate asks for 100, so no split cell can pass by construction. The point
of the exercise is persistence, and the answer is that it is absent. Nothing was
promoted; the live rule still enters at every hour.

### What would actually make the edge stable

Not another clock, another payoff multiple or another checklist filter. Those all
leave the live table where it is, and the live table says why. Net, gross and
modelled cost per trade on 15m at 2R, one year of Deriv history (1 December 2026):

| Market | Trades | Gross | Cost | Net | t |
| --- | --- | --- | --- | --- | --- |
| XAUUSD | 115 | +0.108R | 0.018R | +0.081R | 0.72 |
| EURUSD | 114 | +0.073R | 0.107R | −0.081R | −0.74 |
| USDJPY | 119 | +0.056R | 0.081R | −0.061R | −0.57 |
| GBPUSD | 121 | −0.077R | 0.094R | −0.214R | −2.11 |
| AUDUSD | 117 | −0.099R | 0.137R | −0.299R | −3.06 |
| USDCAD | 97 | −0.064R | 0.131R | −0.257R | −2.41 |
| USDCHF | 105 | −0.024R | 0.147R | −0.239R | −2.42 |
| AUDJPY | 103 | +0.002R | 0.134R | −0.193R | −1.65 |
| NZDJPY | 147 | −0.001R | 0.134R | −0.196R | −2.17 |
| BTCUSD | 33 | −0.044R | 0.059R | −0.127R | −0.62 |

**The rule's gross edge is roughly the size of its own cost.** Four markets have a
positive gross expectancy and they average +0.060R against +0.085R of cost; across
all ten the mean gross is −0.007R against 0.104R of cost. Cost, not the entry
clock, is the boundary the live rule is sitting on. Gold is the one market that
clears it comfortably, and gold is also the one market whose cost is 0.018R —
six times cheaper than the FX markets in R terms. Anything that adds trades to a
market where gross is already negative (AUDUSD, USDCHF, USDCAD, GBPUSD) adds
loss, and averaging the ten markets together dilutes the one that works.

**The t-statistic needs sample, not tuning.** With a per-trade spread near 1.2R
(implied by each row's own t and n), gold's +0.081R needs about 880 trades before
t ≥ 2 — seven and a half years at 115 trades a year. At the current 115 trades the
same bar needs +0.224R per trade, nearly three times the edge gold shows. A
half-sample of 50–73 trades cannot reach t = 2 at any plausible edge, which is why
the split-half tests above are stable/no-stable measurements rather than gate
attempts.

So the three levers that could change the answer, in order of how much they move
the arithmetic:

1. **Pay less per trade.** The gap between gross and net is the largest single
number in this table. A raw-spread account, a better commission schedule or a
market whose cost is small in R terms turns EURUSD's +0.073R gross from a
−0.081R loss into a small gain without touching the entry rule. The lab already
prices the configured cost, so the same study run against a cheaper cost model
would measure this directly.
2. **Raise gross per trade without raising trades.** The only filter that ever
moved a cell the right way was gold at two confluence conditions (+0.111R from
+0.080R, 109 trades, t = 0.96) and it helped nothing else. Improving this needs
entries whose *average* gross is a multiple of cost, which at 30–36% wins at 2R
means being much pickier than the current rule — a different rule, to be measured
as one, not a setting to flip.
3. **Get more history.** Either years of it on one market, or the same rule on
several markets pooled once each one's gross clears its own cost. The current
year is enough to show gold is the only market with a positive net edge and not
enough to prove it.

What will not work: more hour cuts (three split points above), more payoff
multiples (1R to 3R all near zero), or more markets on the current cost model
(the seven-market confluence run did not improve the field). Each of those was
measured, not assumed, and none of them moves `t`.

### What a cheaper broker actually does (measured)

Lever 1 was run, not argued. The same live rule — 15m entries, 24-hour hold, 2R
target, live confluence, the same bars and the same stops — was walked a second
and third time against two cheaper broker models (1 December 2026):

- **half spread** — 50% of the modelled spread, no commission (a cheap standard
  account);
- **raw** — 40% of the modelled spread plus a 7 USD round-turn commission per lot
  (a raw-spread/ECN account). Both numbers are stated assumptions about a
  broker, not quotes.

The trade list is identical in all three columns (117 gold trades, 115 EURUSD,
119 USDJPY, and so on): cost changes what a trade pays, never when it is taken.

| Market | Gross | Live cost → net | Half spread cost → net | Raw cost → net |
| --- | --- | --- | --- | --- |
| XAUUSD | +0.098R | 0.018R → **+0.072R** | 0.009R → **+0.085R** | 0.012R → **+0.083R** |
| EURUSD | +0.081R | 0.107R → −0.073R | 0.053R → **+0.004R** | 0.105R → −0.043R |
| USDJPY | +0.057R | 0.082R → −0.060R | 0.041R → −0.001R | 0.096R → −0.053R |
| AUDJPY | +0.013R | 0.133R → −0.180R | 0.067R → −0.083R | 0.125R → −0.136R |
| NZDJPY | +0.002R | 0.134R → −0.193R | 0.067R → −0.095R | 0.125R → −0.148R |
| GBPUSD | −0.067R | 0.094R → −0.204R | 0.047R → −0.136R | 0.085R → −0.169R |
| AUDUSD | −0.099R | 0.137R → −0.299R | 0.068R → −0.199R | 0.114R → −0.239R |
| USDCAD | −0.080R | 0.130R → −0.272R | 0.065R → −0.176R | 0.123R → −0.227R |
| USDCHF | −0.042R | 0.146R → −0.256R | 0.073R → −0.149R | 0.109R → −0.178R |
| BTCUSD | −0.104R | 0.058R → −0.185R | 0.029R → −0.144R | 0.039R → −0.152R |

What turns positive: **gold** (already positive) and **EURUSD, by +0.004R**, plus
**USDJPY at exactly break-even (−0.001R)** — and only under the commission-free
half-spread model. Nothing else moves, and nothing clears the gate: the best new
cell has t = 0.04 and one positive fold of three. Bitcoin, the yen crosses and the dollar pairs are still negative on a half-spread, commission-free account.

The reason is arithmetic, not a broken model. A cheaper spread only rescues a
market whose **gross** is above its cost; EURUSD's gross is +0.081R against
0.107R of cost, so it needs roughly a 25% cost cut, and USDJPY's +0.057R needs
about 30%. Markets with negative gross — GBPUSD, AUDUSD, USDCAD, USDCHF, BTCUSD —
cannot be rescued by any broker at any spread, because the rule loses before the
broker is paid.

The raw model is the cautionary one. Halving the FX spread saves about 0.05R per
trade, but a 7 USD round-turn commission on a 14-pip EURUSD stop costs about the
same 0.05R, so the raw account lands back at −0.043R. Cheaper quotes plus a
commission are a different way to pay the same bill. What would actually help is
a genuinely lower **total** cost per trade — a tighter stop relative to the
spread, or a market whose cost is small in R terms, which is exactly what gold
is (0.018R against 0.10R for FX).

Reproduce with:

```
node scripts/timeframe-study.js --symbols XAUUSD,BTCUSD,EURUSD,GBPUSD,USDJPY,AUDUSD,USDCAD,USDCHF,AUDJPY,NZDJPY \
  --timeframes 15m --holds 24 --targets 2 --confluence live \
  --cost-models live,tight,raw --out /tmp/cost-models.json
```

`--cost-models` cells are research only, like every other variant in this study:
they change the cost model in the walk, never a setting, and their outputs name
the spread multiple and commission they were walked with.

### Can the rule cut its own cost? (minimum stop distance, measured)

Paying a different broker is one answer to EURUSD's 0.107R of cost. Another is
inside the rule: its risk is measured in spreads, so a stop only 4 spreads away
pays a quarter of its own R to the spread before the trade begins. The live
watcher already refuses a stop closer than 4 spreads; the study can raise that
**refusal floor** — the stop is never moved, a setup with a thinner stop is
simply not taken — and the same live rule is walked again (1 December 2026,
15m, 24h hold, 2R, live confluence, configured costs):

| Market | 4 spreads (live) | 6 | 8 | 10 |
| --- | --- | --- | --- | --- |
| XAUUSD | 117 · **+0.069R** | 117 · +0.069R | 117 · +0.069R | 117 · +0.069R |
| EURUSD | 115 · −0.073R | 97 · −0.046R | 74 · **+0.024R** | 62 · **+0.142R** |
| AUDJPY | 104 · −0.180R | 71 · −0.007R | 54 · **+0.040R** | 38 · −0.102R |
| NZDJPY | 149 · −0.193R | 114 · −0.125R | 79 · −0.111R | 56 · −0.068R |
| USDJPY | 118 · −0.071R | 111 · −0.037R | 96 · −0.057R | 85 · −0.095R |
| GBPUSD | 122 · −0.204R | 114 · −0.207R | 102 · −0.207R | 84 · −0.101R |
| USDCAD | 98 · −0.266R | 68 · −0.174R | 56 · −0.105R | 39 · −0.150R |
| AUDUSD | 116 · −0.317R | 82 · −0.235R | 51 · −0.121R | 39 · −0.062R |
| USDCHF | 106 · −0.246R | 63 · −0.209R | 38 · −0.243R | 26 · −0.210R |
| BTCUSD | 33 · −0.185R | 32 · −0.210R | 32 · −0.210R | 28 · −0.249R |

Net expectancy per trade, with the trade count that produced it. Gold's stops are
already wider than 10 spreads, so every floor is the same cell: 117 trades at
+0.069R.

What turns positive: **EURUSD from 8 spreads (+0.024R on 74 trades, 1/3 folds
positive, t = 0.18), EURUSD at 10 spreads (+0.142R on 62 trades, 2/3 folds,
t = 0.97), and AUDJPY at 8 spreads (+0.040R on 54 trades, 3/3 folds, t = 0.24).**
Nothing else turns positive at any floor, and nothing clears the unchanged gate.

Three things this measurement says, in order of how much they matter:

1. **The cost lever works, and it is bigger than it looks.** EURUSD's cost per
trade falls from 0.107R to 0.0665R at 8 spreads (−38%) and to 0.056R at 10
(−47%) — further than the ~25% needed. That is the mechanical half of the
answer, and it is real: a wider stop relative to the spread is a smaller bill.
2. **The trade count is the price, and it is steep.** 8 spreads removes 36% of
EURUSD's trades (115 → 74) and AUDJPY's by half; 10 spreads removes nearly half
everywhere. The gate asks for 100 trades, so every floor that improves
expectancy also walks the sample away from the bar it has to clear. This is why
the stronger cells are the ones with fewer trades.
3. **Part of the gain is selection, not cost.** At 10 spreads EURUSD's *gross*
rises from +0.081R to +0.223R, which the spread saving cannot explain (it is
worth about 0.05R). Dropping 53 trades happened to keep a better trade set on
this one year — with 62 trades and t = 0.97 that is a hypothesis to test, not an
edge. The non-monotone rows say the same: AUDJPY is +0.040R at 8 spreads and
−0.102R at 10, GBPUSD is −0.207R at 8 and −0.101R at 10, and USDCHF's gross falls
faster than its cost at every floor above 4. A floor chosen per market after seeing this is exactly the
cherry-picking the gate exists to stop.

So the honest answer to "can the rule lower its own cost?" is yes, but it buys
that with sample, and on this year only EURUSD and AUDJPY end up positive — with
too few trades and too weak a t-statistic to be evidence. The rule that would
actually clear the gate is still a pickier one measured on more history, not a
fixed number of spreads picked from this table.

```
node scripts/timeframe-study.js --symbols XAUUSD,BTCUSD,EURUSD,GBPUSD,USDJPY,AUDUSD,USDCAD,USDCHF,AUDJPY,NZDJPY \
  --timeframes 15m --holds 24 --targets 2 --confluence live \
  --min-stop-spreads 4,6,8,10 --out /tmp/min-stop.json
```

`--min-stop-spreads` is research only like every other variant here: 4 is what
the live watcher already refuses below, and a higher floor only refuses more
setups, never moves a stop or a target. Nothing is written to `results`.

### Does a chosen floor survive the other half? (split-half, measured)

The table above lets you pick the floor that looked best, which is the one thing
a study must not do. So the same 15m history (Deriv, 60 days short of a year:
2 December 2025 → 2 December 2026) was cut at **three** points — 2 April, 2 June
and 2 August 2026 — and the test repeated at each. Every time, each market's
floor was chosen on the **first half only**: the highest net expectancy among
floors that kept at least 20 first-half trades, no other input. The chosen floor
was then run once on the second half, a walk that shares no entries with the
choice. The selection rule never saw a second-half number, so the three tests are
three independent draws of the same procedure.

First halves (the choices):

| Cut | Market | 4 spreads | 6 | 8 | 10 |
| --- | --- | --- | --- | --- | --- |
| 2 Apr (4 months) | EURUSD | 38 · +0.105R | 35 · +0.137R | 27 · +0.233R | 23 · **+0.346R** ← |
| 2 Apr (4 months) | AUDJPY | 41 · −0.060R | 26 · **+0.234R** ← | 24 · +0.129R | 16 · +0.056R |
| 2 Jun (6 months) | EURUSD | 58 · +0.054R | 52 · +0.106R | 39 · +0.148R | 32 · **+0.279R** ← |
| 2 Jun (6 months) | AUDJPY | 56 · −0.108R | 37 · **+0.047R** ← | 33 · +0.037R | 21 · −0.019R |
| 2 Aug (8 months) | EURUSD | 77 · −0.050R | 66 · +0.047R | 50 · +0.079R | 41 · **+0.183R** ← |
| 2 Aug (8 months) | AUDJPY | 75 · −0.107R | 52 · +0.018R | 43 · **+0.047R** ← | 27 · −0.148R |

The 16-trade AUDJPY cell at 10 spreads is below the 20-trade floor and could not
be chosen even though it is not the maximum anyway.

Second halves (the tests), the chosen floor against the live 4-spread floor on
the very same bars:

| Cut | Market | Live 4 spreads | Chosen floor | First half → second half |
| --- | --- | --- | --- | --- |
| 2 Apr | EURUSD | 76 · −0.191R | 10 → 39 · **+0.014R** | +0.346R → +0.014R |
| 2 Apr | AUDJPY | 62 · −0.251R | 6 → 45 · **−0.145R** | +0.234R → −0.145R |
| 2 Jun | EURUSD | 56 · −0.241R | 10 → 30 · **−0.009R** | +0.279R → −0.009R |
| 2 Jun | AUDJPY | 47 · −0.255R | 6 → 34 · **−0.065R** | +0.047R → −0.065R |
| 2 Aug | EURUSD | 37 · −0.177R | 10 → 21 · **+0.057R** | +0.183R → +0.057R |
| 2 Aug | AUDJPY | 28 · −0.357R | 8 → 11 · **+0.009R** | +0.047R → +0.009R |

Reading the six tests together:

1. **The chosen floor does not keep its level.** Every first-half winner shrinks
toward zero: EURUSD +0.346R → +0.014R, +0.279R → −0.009R, +0.183R → +0.057R;
AUDJPY +0.234R → −0.145R, +0.047R → −0.065R, +0.047R → +0.009R. Two of the six
are positive out of sample, both barely, and none of the six is positive enough
to matter. With 11–45 trades in a half and t-statistics between −0.82 and 0.22,
none of these cells is evidence of anything but noise, and nothing clears the
unchanged gate in either half at any floor (48 cells, 0 passes).
2. **The saving itself is the stable part, and it is stable for EURUSD.** Measured
as the chosen floor's second-half expectancy minus the live floor's on the same
bars: +0.205R (2 Apr), +0.232R (2 Jun), +0.234R (2 Aug). Three independent
halves, one answer to within 0.03R, and the same sign every time. EURUSD chose
10 spreads in all three first halves, which is the one selection that repeats.
3. **AUDJPY is a different story, and it is the warning.** Its chosen floor moved
(6, 6, 8), its first-half winner moved (+0.234R, +0.047R, +0.047R), and its
second-half gain went +0.106R, +0.190R, +0.366R — the largest number coming from
the smallest sample (28 live-floor trades, 11 at 8 spreads). The cost saving is
there in all three, but the level and the floor are unstable, so quoting "AUDJPY
at 8 spreads is +0.040R" from the full-year table would be quoting one draw.
4. **The mechanical half is not in doubt.** EURUSD's cost per trade is 0.105R,
0.113R and 0.109R at the live floor on the three second halves, and 0.052R,
0.058R and 0.063R at 10 spreads — about half the bill, every time. That is
arithmetic about spreads and stop distance, and no split changes it.

So the answer to "is the cost saving stable or one lucky split?" is: the cost
saving is stable, and it is not enough. A floor wide enough to halve EURUSD's
cost per trade still leaves the rule at roughly break-even out of sample, because
the trades a wide floor keeps are drawn from the same weak edge — and the level
the full-year table showed (+0.024R at 8 spreads, +0.142R at 10) was the best of
four draws, not a floor that reproduces. The floor is a known-quantity cost
lever worth about 0.2R per trade on EURUSD, paid for with roughly half the sample,
and it is not the rule that would clear the gate. How much of that 0.2R is the
spread and how much is the trade set the floor keeps is measured next.

#### The same protocol on the other eight markets

EURUSD alone cannot say whether that is a property of the market or of one pair,
so the three-cut protocol was repeated on every other market at 8 and 10 spreads
(gold, BTCUSD, GBPUSD, USDJPY, AUDUSD, USDCAD, USDCHF, NZDJPY), with the live
4-spread floor walked on the same bars as the control. Same rule to choose: on
the first half only, the higher net expectancy of 8 and 10 spreads, and only if
that floor kept at least 20 first-half trades.

Each cell is the chosen floor's second half: trades · net expectancy, and in
brackets the saving against the live floor on those same bars.

| Market | 2 Apr | 2 Jun | 2 Aug |
| --- | --- | --- | --- |
| GBPUSD | 10 → 51 · +0.040R (+0.197R) | 10 → 36 · +0.221R (+0.232R) | 10 → 20 · +0.166R (+0.269R) |
| USDCAD | 8 → 30 · −0.179R (+0.304R) | 8 → 24 · −0.065R (+0.266R) | 8 → 15 · −0.001R (+0.277R) |
| EURUSD | 10 → 39 · +0.014R (+0.205R) | 10 → 30 · −0.009R (+0.232R) | 10 → 21 · +0.057R (+0.234R) |
| AUDUSD | 10 → 14 · −0.324R (+0.083R) | 10 → 9 · +0.067R (+0.268R) | 10 → 4 · +0.474R (+0.583R) |
| NZDJPY | 8 → 57 · −0.058R (+0.137R) | 10 → 29 · −0.271R (−0.038R) | 10 → 23 · −0.184R (−0.188R) |
| USDJPY | 8 → 58 · −0.094R (+0.028R) | 8 → 37 · −0.089R (−0.021R) | 8 → 29 · −0.277R (−0.112R) |
| USDCHF | no floor reached 20 trades (26 · −0.202R) | no floor reached 20 trades (22 · −0.282R) | 10 → 6 · −0.432R (−0.261R) |
| XAUUSD | 99 · +0.038R (0.000R) | 68 · −0.022R (0.000R) | 45 · +0.014R (0.000R) |
| BTCUSD | not measurable | not measurable | not measurable |

What the eight add to the EURUSD result:

1. **The stable saving is not EURUSD-only, but it is not general either.** Three
of the nine markets give the same answer three times running: EURUSD
+0.205/+0.232/+0.234R, GBPUSD +0.197/+0.232/+0.269R, USDCAD
+0.304/+0.266/+0.277R. Each market's three draws sit within 0.08R of each other
and the sign never flips — that is a cost lever, not luck.
2. **Cost falling is necessary and not sufficient.** NZDJPY halves its bill at
the 2 June cut (0.133R → 0.075R) and its net still drops 0.038R; USDJPY does the
same (0.089R → 0.064R) and drops 0.021R, then 0.112R. The floor removes trades,
and where the removed trades were the ones carrying the edge, paying half the
spread on a worse trade set loses money. That is why the saving is positive in
some markets and negative in others while the cost arithmetic is identical.
3. **AUDUSD is the trap the protocol exists to catch.** It shows a saving in all
three cuts — and the largest, +0.583R, is four trades at 10 spreads, where one
trade moves the cell by a quarter of an R. The 2 June cell is nine trades. Two
positive numbers on single-digit samples are not a finding, and the sample rule
that picked the floors cannot manufacture trades that are not there.
4. **Gold cannot answer the question at all.** Every gold stop is already wider
than 10 spreads, so 4, 8 and 10 spreads are the same cell — 99, 68 and 45 trades
with a saving of exactly 0.000R. Its inclusion is a control, and it behaves like
one.
5. **The levels still do not survive, except once.** Of the chosen floors, only
GBPUSD's is positive in the second half all three times (+0.040R, +0.221R,
+0.166R, on 51, 36 and 20 trades). Everything else is near zero or negative, and
no cell clears the unchanged gate: 135 measured cells across the nine markets,
6 half-samples and 3 floors, 0 passes.
6. **Two markets could not be tested as asked.** BTCUSD has no 15m history before
October (Yahoo caps it at 60 days), so its first-half window holds too few bars
and no floor can be chosen; its second-half cells would be ~60 days, not the
months the other markets get. USDCHF's floors fell to 17, 14, 12 and 9 trades at
the shorter cuts, below the 20-trade rule, so those two cells are unselected
observations rather than tested picks.

So the answer to "is the ~0.2R saving EURUSD-only or general?" is neither: it
reproduces in about a third of the markets measured, is exactly zero where the
floor cannot bind (gold), and is negative or unstable in the rest. It is a real
cost lever with a market-dependent trade-set side effect, and on no market, at
any cut, at any floor, does it come close to the gate.

```
for cut in 2026-04-02 2026-06-02 2026-08-02; do
  node scripts/timeframe-study.js --symbols EURUSD,AUDJPY --timeframes 15m --holds 24 \
    --targets 2 --confluence live --min-stop-spreads 4,6,8,10 \
    --from 2025-12-02 --to $cut --out /tmp/half1-$cut.json
  node scripts/timeframe-study.js --symbols EURUSD,AUDJPY --timeframes 15m --holds 24 \
    --targets 2 --confluence live --min-stop-spreads 4,6,8,10 \
    --from $cut --out /tmp/half2-$cut.json
done
# the same protocol on the other markets, at 8 and 10 spreads
for cut in 2026-04-02 2026-06-02 2026-08-02; do
  node scripts/timeframe-study.js --symbols XAUUSD,BTCUSD,GBPUSD,USDJPY,AUDUSD,USDCAD,USDCHF,NZDJPY \
    --timeframes 15m --holds 24 --targets 2 --confluence live --min-stop-spreads 4,8,10 \
    --from 2025-12-02 --to $cut --out /tmp/m-half1-$cut.json
  node scripts/timeframe-study.js --symbols XAUUSD,BTCUSD,GBPUSD,USDJPY,AUDUSD,USDCAD,USDCHF,NZDJPY \
    --timeframes 15m --holds 24 --targets 2 --confluence live --min-stop-spreads 4,8,10 \
    --from $cut --out /tmp/m-half2-$cut.json
done
```

`--from` / `--to` are the same research-only entry window the hour study uses:
entries outside it are dropped, nothing is carried in from the other half, and
the window is printed in every row so a result cannot be quoted without it.

#### Does a gentler floor keep the saving? (5, 6 and 7 spreads)

The ~0.2R saving above came from a floor wide enough to remove about half the
trades, so the obvious next question is whether a gentler one — less sample
lost — keeps most of the money. The same three cuts and the same choose-on-the-
first-half rule were run on EURUSD, GBPUSD and USDCAD at **5, 6 and 7 spreads**,
with the live 4-spread floor walked on the same bars as the control. The floors
5/6/7 could be chosen; 4 was only ever the baseline.

First halves (the choices), net expectancy and trades:

| Cut | Market | 4 (control) | 5 | 6 | 7 |
| --- | --- | --- | --- | --- | --- |
| 2 Apr | EURUSD | 38 · +0.076R | 36 · +0.127R | 35 · +0.106R | 30 · **+0.262R** ← |
| 2 Apr | GBPUSD | 41 · −0.326R | 41 · **−0.348R** ← | 41 · −0.348R | 39 · −0.379R |
| 2 Apr | USDCAD | 43 · +0.011R | 39 · −0.076R | 30 · **+0.012R** ← | 28 · −0.016R |
| 2 Jun | EURUSD | 58 · +0.035R | 55 · +0.094R | 52 · +0.085R | 44 · **+0.160R** ← |
| 2 Jun | GBPUSD | 63 · −0.386R | 61 · −0.400R | 60 · **−0.385R** ← | 56 · −0.396R |
| 2 Jun | USDCAD | 58 · −0.221R | 51 · −0.240R | 38 · **−0.155R** ← | 35 · −0.157R |
| 2 Aug | EURUSD | 77 · −0.064R | 70 · +0.020R | 66 · +0.030R | 56 · **+0.072R** ← |
| 2 Aug | GBPUSD | 88 · −0.245R | 84 · **−0.248R** ← | 83 · −0.248R | 77 · −0.252R |
| 2 Aug | USDCAD | 73 · −0.262R | 64 · −0.263R | 48 · **−0.160R** ← | 45 · −0.161R |

Every 5/6/7 cell kept at least 28 first-half trades, so the 20-trade rule never
had to exclude one and all nine choices were eligible picks.

Second halves (the tests), chosen floor against the live 4-spread floor on the
same bars, with the 10-spread figure from the table above for comparison:

| Cut | Market | Chosen floor | Second half | Saving here | Saving at 10 spreads |
| --- | --- | --- | --- | --- | --- |
| 2 Apr | EURUSD | 7 | 53 · −0.163R | +0.024R | +0.205R |
| 2 Apr | GBPUSD | 5 | 76 · −0.141R | +0.016R | +0.197R |
| 2 Apr | USDCAD | 6 | 38 · −0.305R | +0.167R | +0.304R |
| 2 Jun | EURUSD | 7 | 39 · −0.200R | +0.039R | +0.232R |
| 2 Jun | GBPUSD | 6 | 53 · −0.010R | +0.001R | +0.232R |
| 2 Jun | USDCAD | 6 | 30 · −0.163R | +0.143R | +0.266R |
| 2 Aug | EURUSD | 7 | 27 · −0.178R | −0.005R | +0.234R |
| 2 Aug | GBPUSD | 5 | 32 · −0.096R | +0.007R | +0.269R |
| 2 Aug | USDCAD | 6 | 20 · −0.204R | +0.072R | +0.277R |

What this says about the ~0.2R figure:

1. **The gentler floor does keep the trades.** At 5 spreads the floor is barely
   binding — 6 of 76 EURUSD second-half trades removed at 2 Apr, 5 of 81 GBPUSD,
   9 of 55 USDCAD. At 7 spreads it still keeps 70–80% of the sample, where 10
   spreads kept 50–55%. So the sample cost of a gentle floor is small.
2. **It does not keep the saving.** EURUSD's saving falls from +0.205/+0.232/
   +0.234R at 10 spreads to +0.024/+0.039/−0.005R at 7, on two to three times
   as many trades. GBPUSD goes from +0.197/+0.232/+0.269R to
   +0.016/+0.001/+0.007R — effectively zero. Only USDCAD keeps a real saving at
   a gentle floor (+0.167/+0.143/+0.072R), and even it is roughly half the
   10-spread figure with more trades kept.
3. **That is what the cost arithmetic predicts, and no more.** EURUSD's cost per
   trade on the 2 Apr second half is 0.114R at the live floor and 0.077R at 7
   spreads; at 2 Jun 0.109R → 0.070R; at 2 Aug 0.109R → 0.076R. A gentle floor
   can only return the ~0.03–0.04R it takes off the bill, and that is close to
   what the zero-noise case shows. The 0.2R at 10 spreads was not the bill being
   halved — it was 40–50% of the trades leaving, and the kept set happening to
   do better on that year, which the columns above confirm: at 10 spreads
   EURUSD's *gross* rose to +0.223R, a trade-set effect the spread cannot buy.
4. **The levels still do not survive, and the gate never opens.** Every chosen
   floor is negative in the second half; the least bad are GBPUSD at 2 Jun
   (−0.010R on 53 trades) and GBPUSD at 2 Aug (−0.096R on 32), and the
   t-statistics run from −1.76 to 0.32. 72 cells, two halves, four floors, three
   markets: 0 passes.

So the answer to "does a gentler floor keep enough trades while keeping the
~0.2R?" is no on both counts being true at once. Trade count and saving move
together: 5–7 spreads keeps most of the sample and returns only the 0.02–0.17R
the spread actually takes off, while the 0.2R needs the 10-spread floor and the
half-sample it throws away — and even then it is a level that does not reproduce
out of sample. The cost lever is real and its size is the cost delta; the rest
of the headline number was the trade set the floor kept — selection, though the
null test below shows it is not the kind a random drop of the same size
reproduces.

```
for cut in 2026-04-02 2026-06-02 2026-08-02; do
  node scripts/timeframe-study.js --symbols EURUSD,GBPUSD,USDCAD --timeframes 15m --holds 24 \
    --targets 2 --confluence live --min-stop-spreads 4,5,6,7 \
    --from 2025-12-02 --to $cut --out /tmp/g1-$cut.json
  node scripts/timeframe-study.js --symbols EURUSD,GBPUSD,USDCAD --timeframes 15m --holds 24 \
    --targets 2 --confluence live --min-stop-spreads 4,5,6,7 \
    --from $cut --out /tmp/g2-$cut.json
done
```

#### Is the 10-spread saving just a smaller random sample? (null test)

The gentler-floor result says the 0.2R is not the spread alone. It does not say
whether the floor selects something or merely keeps fewer trades. That is a
question a null test can answer directly: keep the live 4-spread trades, throw
away the same *number* of them at random, and see how often the random drop does
as well as the floor.

For each market and cut, on the second half only, the live 4-spread walk and the
10-spread walk were both re-run on the same bars, then **20,000 random subsets of
the live trades, each the size of the 10-spread cell, drawn without replacement**
(seeded, so the count is reproducible). A random draw "matches or beats" the
floor when its net expectancy is at least the floor's. Both walks pay the live
cost model; the floor only refuses setups, it never moves a stop.

| Cut | Market | Kept | Live 4 | Floor 10 | Saving | Random 5–95% | Floor percentile | Random ≥ floor | Cost/trade |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 2 Apr | EURUSD | 39/76 | −0.187R | +0.022R | +0.209R | −0.402..+0.031R | 94.2 | 5.8% | 0.114 → 0.059R |
| 2 Apr | GBPUSD | 51/81 | −0.157R | +0.040R | +0.196R | −0.321..+0.001R | 98.0 | 2.0% | 0.101 → 0.065R |
| 2 Apr | USDCAD | 22/55 | −0.490R | −0.066R | +0.423R | −0.754..−0.216R | 99.5 | 0.5% | 0.132 → 0.069R |
| 2 Jun | EURUSD | 30/56 | −0.239R | −0.005R | +0.234R | −0.473..−0.005R | 95.1 | 4.9% | 0.109 → 0.054R |
| 2 Jun | GBPUSD | 36/58 | −0.011R | +0.221R | +0.233R | −0.208..+0.183R | 97.5 | 2.5% | 0.100 → 0.066R |
| 2 Jun | USDCAD | 18/40 | −0.341R | +0.171R | +0.512R | −0.637..−0.039R | 99.8 | 0.2% | 0.124 → 0.064R |
| 2 Aug | EURUSD | 21/37 | −0.173R | +0.063R | +0.236R | −0.450..+0.105R | 91.7 | 8.3% | 0.109 → 0.062R |
| 2 Aug | GBPUSD | 20/33 | −0.103R | +0.166R | +0.269R | −0.371..+0.162R | 95.4 | 4.6% | 0.101 → 0.070R |
| 2 Aug | USDCAD | 11/25 | −0.294R | +0.209R | +0.502R | −0.683..+0.109R | 98.0 | 2.0% | 0.130 → 0.074R |

Nineteen or more of each cell's 20–51 entries are trades the live walk also took
(87–97%); the rest are entries the live walk missed because it was still in a
trade the floor had refused. The comparison is therefore very nearly a subset.

What the null test establishes:

1. **A random drop of the same size does not reproduce the saving.** In 0 of the
   9 cells did a random draw beat the floor even half the time: the beat rate is
   0.2–8.3% (mean 3.4%), and the floor sits at the 91.7th–99.8th percentile of
   its own null distribution. Throwing away 45–55% of the live trades at random
   would have left expectancy where it started — mean −0.187R, −0.239R, −0.173R
   for EURUSD, essentially the live floor's own level. The saving is not a
   quantity artifact of a smaller sample.
2. **What the floor selects is stop distance, and that selection is
   informative.** The setups it refuses are the ones whose stop sits closer than
   10 spreads, which are exactly the ones paying the most spread in R: USDCAD's
   cost per trade on the 2 Jun half was 0.124R at the live floor and 0.064R in
   the kept set. So the kept trades pay less — and on this year they also did
   better on gross, which is what the extra 0.15–0.45R is. Stop distance is a
   real, observable criterion, not a coin flip.
3. **That is exactly why it still is not an edge.** The >95th percentile is a
   statement about *these* trades in *this* year: both walks share the same
   entries, so the null conditions on the population that was measured and
   cannot certify that the kept set repeats. The earlier section shows it does
   not — the first-half pick shrinks toward zero on the other half. And the
   floor's cells hold 11–51 trades against a 100-trade gate.
4. **The gate and the live rule are untouched.** No cell here comes near 100
   trades, so 0 of 9 pass; the script writes nothing to `results`, the stop is
   never moved, and `LAB_RULES_VERSION` does not change.

So the honest reading of the 0.2R changed twice and settled here: it is not the
spread arithmetic (that is worth ~0.05R), and it is not random thinning (a random
drop never beats it) — it is a genuine, repeatable-looking selection on an
observable (stops far from the spread), measured inside one year on 11–51-trade
cells, whose level does not survive the other half of that same year. A cost
saving and a selection effect that happen to point the same way.

```
node scripts/stop-selection-null.js --symbols EURUSD,GBPUSD,USDCAD \
  --cuts 2026-04-02,2026-06-02,2026-08-02 --floor 10 --draws 20000 --out /tmp/null.json
```

`--draws` is the number of random subsets per cell, `--seed` fixes them. The
script reads per-trade R values through an opt-in `includeTrades` on
`evaluateMarket`; that flag returns the trades the verdict was already built
from and changes no number in it — the same walk returns 76 trades and −0.187R
with it and without it.

#### Where in the stop distance does the selection live? (bucket test)

The null test says the floor selects on stop distance. That is a claim about a
criterion, so it can be read directly: take the live 4-spread trades, sort them
by how far the stop sits from the entry **in spreads** (`risk / spread`, the same
ratio the thin-stop refusal reads, known at entry), and measure net expectancy
per bucket. If the floor is picking winners, the far buckets should beat the near
ones, and the ordering should repeat in the other half.

Each market is walked once over the year with the live rule (15m, 24-hour hold,
2R target, live checklist, 4-spread refusal) and that single walk is split by
entry date at each cut — first half, second half. Unlike the tables above, the
halves are not fresh walks, so no trade is lost to a window boundary; the
consequence is that a few entries can differ from the windowed halves by one
slot. Buckets are 4–6, 6–8, 8–12, 12–20 and 20+ spreads.

Nine markets pooled, one trade one observation, `n · R net` per bucket. One
rerun prints all four readouts below — this table, the gross and bill per
bucket, the market-centred rows, and the selection row — so none of them is
retyped from a separate pass:

| Cut | Half | 4–6 | 6–8 | 8–12 | 12–20 | 20+ | All | ρ | Slope (t) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 2 Apr | first | 71 · −0.37R | 54 · +0.10R | 78 · −0.15R | 65 · −0.09R | 71 · +0.14R | 339 · −0.08R | 0.7 | +0.0023R (0.9) |
| 2 Apr | second | 175 · −0.45R | 112 · −0.26R | 146 · −0.22R | 113 · −0.02R | 154 · +0.02R | 700 · −0.20R | 1.0 | +0.0033R (2.4) |
| 2 Jun | first | 122 · −0.48R | 90 · −0.19R | 117 · −0.15R | 96 · −0.07R | 118 · +0.09R | 543 · −0.17R | 1.0 | +0.0045R (2.3) |
| 2 Jun | second | 124 · −0.37R | 76 · −0.09R | 107 · −0.24R | 82 · −0.02R | 107 · +0.01R | 496 · −0.16R | 0.9 | +0.0019R (1.2) |
| 2 Aug | first | 170 · −0.49R | 125 · −0.20R | 145 · −0.17R | 122 · −0.03R | 160 · +0.05R | 722 · −0.18R | 1.0 | +0.0029R (2.2) |
| 2 Aug | second | 76 · −0.27R | 41 · +0.02R | 79 · −0.24R | 56 · −0.10R | 65 · +0.07R | 317 · −0.13R | 0.7 | +0.0038R (1.2) |

ρ is the rank correlation between bucket order and bucket net expectancy; the
slope is a trade-level fit of R on stop distance, in R per extra spread, with
its t-statistic. Both are reported per half so "does it survive" is checkable
rather than asserted.

Two confounds have to be removed before that table means anything. Pooled
buckets mix markets, and the markets with tight stops are also the ones losing
most, so the pooled gradient could be "which market" rather than "how wide the
stop". The control is to centre every trade on its own market-half mean first:

| Cut | Half | 4–6 vs own market | 20+ vs own market | Widest−tightest, all trades |
| --- | --- | --- | --- | --- |
| 2 Apr | first | −0.24R | +0.12R | +0.51R |
| 2 Apr | second | −0.18R | +0.06R | +0.47R |
| 2 Jun | first | −0.26R | +0.12R | +0.57R |
| 2 Jun | second | −0.17R | +0.08R | +0.39R |
| 2 Aug | first | −0.25R | +0.09R | +0.54R |
| 2 Aug | second | −0.12R | +0.11R | +0.34R |

And the second confound is the bill itself: a wider stop pays the spread over a
longer distance whatever the trade does. The modelled cost per trade (gross
minus net) is **0.30, 0.21, 0.15, 0.09 and 0.03R** in the five buckets, within
0.01R of that in all six halves — a decline of about 0.27R that is arithmetic,
not selection. Against the tightest-to-widest net gap of 0.34–0.57R, cost is
roughly half the gap in the first halves (48–52%) and 60–81% of it in the
second.

What the buckets establish:

1. **The gradient is monotone at the ends, not step by step.** The 4–6 bucket is
   the worst in 6 of 6 pooled halves and the 20+ bucket is the best in 6 of 6;
   the 20+ bucket is positive in all six while every other bucket is negative in
   at least four. But 6–8 beats 8–12 in 4 of 6 halves, so the middle is not
   ordered, and ρ is 0.7–1.0 rather than 1 throughout.
2. **Most of the gradient is the bill, and the rest is a weaker outcome
   effect.** Gross expectancy also rises with stop distance: −0.19R…+0.04R in
   the 4–6 bucket against +0.04R…+0.17R in 20+, so the kept trades really do win
   more before costs, not just pay less. But that gross gap is 0.07–0.30R across
   the six halves against a cost gap of 0.27R, and it is the part that is noisy.
3. **It survives the other half in aggregate, not market by market.** Pooled ρ
   is positive in all six halves (0.7→1.0, 1.0→0.9, 1.0→0.7), the widest bucket
   beats the narrowest available one in 43 of the 48 market-halves (23 of 27
   second halves), and the trade-level slope keeps its sign in 18 of 27. The nine flips are two
   each in EURUSD, USDCAD, USDCHF and NZDJPY plus AUDUSD at 2 Apr, and in most
   of them the first-half slope was a near-zero negative (EURUSD −0.0029,
   −0.0017) rather than a reversed gradient. Per-market ρ still ranges
   from −0.8 to 0.9, so any single market's ordering is not something to rely on.
4. **It explains the floor's saving without producing an edge.** Requiring
   12 spreads or more — a slightly wider floor than the 10 tested above — pools
   to −0.001, 0.000 and −0.007R in the three second halves on 267, 189 and 121
   trades (38% of the pool), against −0.20, −0.16 and −0.13R for taking every
   trade. That is +0.12R to +0.20R, the same size as the 10-spread floor's
   saving, and it is still not above zero. Against each market's own half mean
   the cut is worth +0.28, +0.22 and +0.17R on an equal-weight average of the
   eight markets where it binds (pooled it is the smaller +0.20, +0.16 and
   +0.12R, because the markets with the most trades gain least). Every pooled
   cut is still at or below zero.
5. **Nothing here is close to the gate, and the gate did not move.** The widest
   pooled bucket is the only positive one (+0.02, +0.01, +0.07R), with
   t-statistics of 0.19, 0.14 and 0.52; every per-market bucket in the second
   halves holds 35 trades or fewer — except gold's single wide-stop bucket, which
   is 45–99 trades of one thing and cannot show a gradient. 0 cells pass, no
   setting moves, nothing is written to
   `results`, and `LAB_RULES_VERSION` is unchanged. The bucket readout is a
   description of the live trades, not a rule: a 12-spread filter is exactly the
   floor study above, and it does not survive.

So the answer to "is the stop-distance gradient monotone, and does it survive?"
is: monotone from tightest to widest, with a disordered middle; repeatable in
aggregate and in the sign of the slope, but not per market; and mostly the
spread bill rather than a hidden edge. The near buckets lose because they pay
0.3R a trade and win less before costs, and the far bucket only reaches
break-even because it pays almost nothing. That is a reason the floor's saving
exists, and simultaneously the reason the floor cannot be the edge: it removes
the worst-paying trades, and what is left still does not pay.

```
node scripts/stop-distance-buckets.js \
  --symbols XAUUSD,EURUSD,GBPUSD,USDJPY,AUDUSD,USDCAD,USDCHF,AUDJPY,NZDJPY \
  --cuts 2026-04-02,2026-06-02,2026-08-02 --buckets 4,6,8,12,20 \
  --from 2025-12-02 --to 2026-12-02 --out /tmp/buckets.json
```

`--buckets` sets the edges in spreads and must start at the live 4-spread
refusal; the evidence check holds it to that. `--select` sets the wider-floor
cut for the selection row and defaults to 12 spreads. The feeds are live, so a
rerun can move a cell by a few trades where bars appeared between two pulls —
the tables above are one run, not an average of several. `--from`/`--to` are the same
research window as every other study. Gold is a control here rather than a
participant: every gold stop is wider than 20 spreads, so all of its trades
land in the last bucket and it cannot show a gradient.

### Research families

The lab can also measure a rule that is not live. The first is the NASDAQ
opening-range breakout: three 5-minute bars make a 15-minute range, the first
completed 5m close outside it is the entry, the range midpoint is the stop, the
target is 1R, and anything still open exits at that session's last 5m bar. It
pays the same modelled spread, slippage and commission and must clear the same
100-trade, expectancy, t-stat and fold gate.

Its verdict lives under `research`, not `results`, and is never read by
`tradable()`, the brain's family list or the live watcher. A passing test is
evidence, not permission. It records its own 5m series identity and the range it
was actually served (2y requested; Yahoo can only serve 60d of 5m). The
scheduler refreshes it every 12 hours, and **Test NASDAQ ORB** in the dashboard
runs it on demand.

## Automatic zones

The bot can draw its own supply and demand zones from the configured entry
timeframe — 15-minute candles by default — so you are not starting from a blank
chart.

How it works, in plain terms:

1. Volatility is measured with ATR, so "a big move" means the same thing on
gold as it does on the Nasdaq.
2. It looks for **displacement** — a candle closing more than 1.4 ATR from the
   previous close. That is the impulsive move that leaves a footprint.
3. The zone is the **last opposite-coloured base candle** before that move.
   A strong rally leaves a demand zone beneath it; a strong drop leaves supply above.
4. Zones that price has since closed through are discarded — they failed.
5. Touches are counted, so untested zones rank above used ones.
6. Overlapping zones merge, keeping three per side.

Zones are re-detected every 5 minutes and marked **AUTO** in the Zones tab.
They sit alongside the zones you draw yourself, and both go through the same
alert logic. Switch the whole feature off in Settings → Automation.

This is a mechanical approximation of reading order blocks by eye. It will mark
zones you would not have drawn, and it does not know about news, sessions or
higher-timeframe context.

## Signals

When price reaches a zone, the bot scores a small set of conditions:

| Condition | Points |
| --- | --- |
| Price is at the zone | +2 |
| Zone is untested | +1 |
| Trend filter agrees (EMA 20 vs 50) | +1 |
| Last candle reacted in the signal's direction | +1 |
| Zone came from a strong displacement (≥2 ATR) | +1 |

Six points maximum. Below 3 no signal is shown at all. Each signal carries an
entry, a stop beyond the recent 20-bar sweep extreme and the zone edge with
half an ATR of clearance, and a 2R target measured from that wider risk unit.

### How a signal is scored after it is posted

One live signal per market and direction, and no new one for that market within
30 minutes. The zone key is rounded to two pips, because auto zones are redrawn
every cycle and an unrounded key turns one setup into a stream of identical
signals — seven near-identical USDCAD buys were once scored as seven trades.

A signal resolves by walking the 5-minute candles from the moment it was posted
and taking the **first** level touched. A bar that touches both the stop and the
target counts as a **loss**: the order inside a bar is unknown, and assuming the
exit you wanted is how a backtest lies. Only when there are no candles does it
fall back to the live price, and the history records `resolution: "price"` so you
can see which trades were judged that way.

The older price-only rule scored three of thirteen tracked trades as wins that
had already hit their stop, and reported a 100% win rate. If you see a suspicious
win rate, check `resolution` before believing it.

Every resolved signal also records its **exit path**: `mfeR` (the best excursion
above entry, in R), `maeR` (the worst excursion below it), whether the target
itself was touched (`targetHit`), whether the stop ladder moved (`trailMoved`),
how many minutes it took to reach +1R, and the same signal replayed with a fixed
stop (`noTrailOutcome`, `noTrailR`) as a counterfactual. The Journal tab's
**Exit audit** turns those into the two questions a win rate cannot answer: how
often a trade reached +1R before it ended, and whether the trail helped or hurt
against leaving the stop where it opened. Rows written before the audit existed
have no path and are reported as excluded, never as zeroes. This is measurement
only; it changes no signal, stop or order.

**Read this before using them.** These are mechanical confluence checks, not
predictions. The higher-timeframe filter only refuses a setup that is fighting
the trend; it is not a forecast, and the checks do not know the news. Treat them
as a prompt to look at the chart, never as a reason to place a trade on their
own.

### Delivered, withheld, and the daily stop

The track record keeps two questions apart. `delivered` is what a channel
actually sent; `withheld` is what a gate held back; `unsent` is approved with no
channel to carry it; `unknown` is older than the journal and cannot be
attributed. `/api/performance` returns all four as `books` — count, wins,
losses, break-evens, win rate and R — and the Learning tab prints the split above
the per-market table. A held-back signal was never a trade the owner could have
taken, so reading the mixed win rate as if it were the delivered one is how a
filter gets mistaken for an edge.

The daily stop counts **all resolved signals**, delivered or withheld, and
`/api/audit` now says so instead of leaving it implicit: `gates.guard.basis` is
`all-resolved`, with a note, and `counted` splits the day's counted losses by
delivery (`delivered`, `unsent`, `withheld`, `unknown`). The limit counts losing
resolutions, not R, so four small losses trip it the same as four full ones.
Withholding an alert is not a way around the limit — a strategy that loses on
paper is still losing — and the contributor list makes a stop built only from
withheld signals visible as exactly that.

The guard is **one switch**, and off is off. `trading.guardEnabled` (the
"Daily loss guard" checkbox in Settings, saved the moment it is clicked) turns
**both** limits off — the loss count and the R limit — and nothing re-arms it:
it stays off until you turn it back on. This matters because setting the loss
count to 0 on its own always left the R limit in place, so the day kept stopping
itself and "off" looked like it had turned back on. While it is off no stop is
reported anywhere (`/api/audit` says `gates.guard.enabled: false`), but the day's
losses are still counted and shown, so switching it back on measures the same
day honestly. `POST /api/guard/enabled` with `{"enabled": false}` (or `true`)
is the switch; the dashboard banner carries it as a button — "Turn guard off"
while signals are paused, "Turn guard on" while it is off — next to "Reset
today", which stays the right action if you only want to forgive the losses
that have already closed.

The guard's day is the **trading session day**, not the UTC calendar day: a day
opens at 22:00 UTC (Sydney's open, the same hour the FX week starts here) and
runs to 22:00 UTC the next evening. Counting calendar days split a run across
midnight into two fresh allowances, so three losses at 23:00 and three more at
00:30 used to read as two quiet-ish days instead of one bad one. `guard.state`
now carries the window it counted (`from`, `to`, `startHour`) as well as the
`day` it is named for — the UTC date the session opened on.

### How it decides to trade at all

Three answers, in order, and each one says which it gave:

1. **A proven rule.** The brain measures every strategy family on every market,
   grouped by the condition the market was in, and keeps a champion only where a
   cell clears 30 unseen trades, 0.10R each, t ≥ 2.5, and a positive result in all
   three unseen blocks. That still means most markets have no champion.
2. **The market's own live book** (`liveEvidence`, on by default). Twenty or more
   closed trades at a positive expectancy (t ≥ 1.5) buys **half** the risk when no
   backtest proof exists. This is the path that makes the app learn from its own
   results instead of only from history: the gate was previously deaf to them.
3. **The exploration budget** (`exploration`, on by default). When neither of the
   above applies, up to three trades a day (one per market) at a quarter of the
   normal risk, tagged `exploration` in the journal and never counted as proof.
   Without it an unproven market produced nothing, so it could never produce the
   evidence that would make it proven — the app sat at three signals, all held.

   This budget also reaches markets the **lab** has measured as having no edge.
   Those markets used to be silenced before the brain was ever asked, which shut
   the only door that could produce the live evidence to contradict the lab. Now
   their setups still run the rest of the funnel (reaction, thin stop, chop rule,
   proven rule) and, if nothing else allows them, can take the same quarter-size
   exploration trade. They stay labelled `exploration`, still count against the
   daily budget, and still never count as proof.

The exploration lane has a **brake** (`exploration.brake`, on by default).
It pauses one market until two weeks after its last exploration close when
either rule fires:

- the last three closed exploration trades net −1.2R or worse (about −0.4R a
trade); or
- the last three exploration trades in a row all lost.

The brake only ever refuses: the daily budget must also allow the trade. It is
there because the lane's published sample is 19 trades at a 21.1% win rate and
−4.79R, and repeating the same losing setup is not new evidence. The first
version asked for five closes at −1.5R, and no market reached five, so it never
fired: the sample is now the length the live lane actually produces. The card
names the paused market and gives the reason in the Strategy lab lock. Change
it with
`{"exploration":{"brake":{"afterTrades":3,"floorR":-1.2,"lossStreak":3,"pauseDays":14}}}`
or switch it off with `{"exploration":{"brake":{"enabled":false}}}`.

The **whole lane** can stop as well, not only one market. Two rules, both
declared before their data: the last ten closes netting −4.0R or worse pauses
the lane for two weeks (the same −0.4R per trade as the market rule, scaled to
ten trades), and thirty closes that still fall short of the gate's own +0.08R
bar stop it outright, with no resume date until a person changes the rule. The
floor is derived from `floorR / afterTrades`, so the two rules cannot drift
apart. Every market's Strategy lab lock carries the reason.

When the brake holds a setup, the journal records the brake as the reason, so
the shadow book prices it as **exploration brake** instead of crediting the gate
with a refusal it did not make. `/api/journal` reports the result: `priced`,
`totalR` and `savedR` (positive means the paused setups lost money, so the
pause earned its keep).

The same endpoint publishes `explorationLane`: gross R against net R for the
lane, so the broker's charge is separated from the setups. At quarter size a
fixed cost in price is four times larger in R than at full size, so a lane can
lose money while every setup in it was fine. It also reports the win rate with
a 95% range, the average win and loss, the payoff, closes per day, days to 100
closes at that rate, and the lane's own rows with gross and net R. The Journal
tab shows the same reading as a panel, so it can be read without the endpoint.

Two more switches, both **off by default** because they change which setups are
taken:

- `exploration.brake.resumeAfter` (0 = off) lets a paused market resume early
  when that many of the brake's own priced refusals have netted
  `resumeFloorR` or better since the pause began.
- `exploration.priority` (`"uncertainty"`) spends the day's exploration slots
  on the markets with the least evidence instead of in watch-list order. A
  market with no closes is counted as having the most to learn.

Both lanes are switches in Settings (`POST /api/exec/config` with
`{"exploration":{"enabled":false}}` or `{"liveEvidence":{"enabled":false}}`),
and every clamped value lives in `EXEC_DEFAULTS` in `server/settings.js`.

The statistics had a bug worth knowing about: a sample of identical results has
no spread, and floating-point noise made the t-statistic around 10¹⁶, which
clears any bar. Twenty identical trades could have been called proven. A sample
with no spread now returns no t-statistic at all, and `BAR_VERSION` was raised so
cells judged under the old number are re-measured rather than trusted.

A measurement records the hourly series, the rule list and the cost model it was
taken on, and a market is re-measured when any of those stops matching what the
build is using now — a provider switch, a promoted or removed rule, a new cost
model or a new build. Every affected market is measured back to back, one per
watch cycle, instead of one per half hour: a redeploy that retires all eleven
refills in minutes, not half a day. A market that fails is tried once per change
with its error kept, so a broken feed cannot spin the brain.

`/api/brain` reports that in `pending` (and the dashboard shows it under **Not
measured**): one row per market with no usable verdict, the `reason` (`entry series changed (1y/deriv → 1y/yahoo)`, `rule list
changed (added lab_orb)`, `measured before the last build change`, `never
measured`), `open` for whether the market is trading now, and `error` for the
last failure while measuring it. An empty `pending` means every market has a
verdict the build stands behind.

### Which book a number came from

Three things happen to a signal and they are counted separately, everywhere:

| Book | What it is |
| --- | --- |
| signals | what the app decided: `open`, `closed`, `expired` |
| live | what was actually ordered into the paper/live account |
| shadow | what the gate's refusals would have paid |

The journal and money panels both report these three, plus a `consistent` flag
and a list of gaps: a tracked result with no journal entry (back-filled on the
next start), or a delivered result whose tracker record is gone. Before this,
the panels answered "how many trades" with three different numbers and nothing
on the screen said why.

`bookCheck` ties the two lists together by identity: each resolved journal row
is matched to the tracker row with the same id, or to the same market and
direction inside the same 15-minute window the journal uses. It reports how many
rows matched (`matchedById` and `matchedByWindow`, counted apart), how many did
not, and names every unmatched row with its reason.

The tracker's live history keeps only its latest 200 signals. A row pushed out
of it is not lost: `signals.json` also holds an `archive` list of closed rows
outside that cap, and the match reads it too. `bookCheck.archiveRows` says how
many rows the closed record holds; `archiveDropped` counts any oldest row it had
to drop, so a missing record is always explained and never silent.

A held row with no tracker partner is not a gap — refusals are priced in the
journal and the shadow book. A delivered row with no partner in the live history
or the closed record is a gap: its result was measured when the trade closed,
but nothing in the signals record carries it. The Journal tab prints the check
next to the headline R, with the id/window split and the record size.

### What the numbers on the Journal tab cannot say by themselves

Every R figure is now printed with the three facts that decide how much it is
worth: what it cost, how many trades it would take to believe it, and how many
configurations were tried to find it. All three are plain labels, not a score.

**Cost at close.** A closed trade stores the cost it actually paid: the spread
in R, plus swap and slippage when something measured them. Old rows, or rows
whose spread came from the model table rather than an observed quote, carry
`cost not recorded` and are left out of the net figure. They are never charged
today's spread, because that would describe a trade that was not taken. The
headline, every split and the exit audit show gross R beside net R, and say how
many closes carry a recorded cost (`costs.recordedN`, `costs.notRecordedN`).
Until the app sees a live spread at entry, that net figure will be empty — an
empty answer is the honest one. To give it one, add your broker key (see *How to
add your broker key* below).

**Trades needed to trust the edge.** The page computes the spread of the closed
R and the edge per trade, then applies the standard sample-size rule:

    n = 7.85 × (standard deviation of R ÷ edge per trade)²

7.85 is (1.96 + 0.84)², a two-sided 5% test at 80% power. With swings near 1.5R
a +0.30R edge needs about 200 trades, +0.20R about 440, +0.10R about 1770 and
+0.08R about 2760. The line reads "this edge needs about N trades to be
believable, you have M", and every split gets its own N from its own edge and
its own spread of R. No gate threshold moves: a +0.08R gate stays, and the page
only shows how far its proof is.

**False discovery.** The app tests many markets, sessions, filters and splits at
once. If 40 variations are tried at a 5% bar, about two look good by luck. The
page counts the configurations the repository has actually measured and prints
"configurations tested: X, passing after costs: Y", with the note that Y out of
many is the number to trust. The count comes from `server/experiments.js`, where
each family is listed with the source it is counted from.

**Sealed hold-out and a frozen sample.** The period 2026-12-10 to 2027-01-09 is
sealed in `server/proof.js` before its data arrived: no entry, stop, target or
sizing change may be chosen from trades inside it. Every earlier trade has
already been read, so it cannot be called a hold-out. A marker in
`rulesample.json` folds the entry, stop, target and sizing settings into one
fingerprint; when that fingerprint changes, the clean sample restarts at that
moment. The page shows the sample start date, the closes since, and the date of
the last rule change, so two rule sets in one sample cannot look like one.

### The broker cost model

The trades here are simulated, so there is no broker account to read a live
spread from. A new trade is charged its broker's **published average spread**
for that market instead. The table is in `server/brokerprofiles.js`, with the
source and the date (2026-12-12) beside every number.

Settings → **Broker cost model** offers Exness Standard (the default),
JustMarkets Standard, and None. The choice is saved on the server like every
other setting. A saved value that is not one of these (for example a broker no
longer used) reads as Exness Standard, so an old choice cannot break the page or
the book. The choice changes which cost a new trade records; it does not change
when the app trades, its stop, its target or its gate.

A row priced this way is labelled **modelled from broker published average**. It
is never called a live quote. A cost already saved on a trade is never replaced.
With the model set to None, new trades stay **cost not recorded**, as before.

Where a broker publishes no average for a market, the worst published figure of
the brokers that do is used, marked **estimated**.

Because the closes that came before this change have no recorded cost, the page
shows a separate column: **net if modelled at this broker's spread**. It is
computed from the table for every close and never written onto the stored rows.
The headline reads gross R, net after recorded cost, and net if modelled, each
with the count of closes behind it.

### How to add your broker key

The app can read the real bid and ask from an OANDA account. It uses them only
as a cost: the spread at the moment a trade opens is written on that trade. It
does not place an order, and it does not switch auto-trading on.

1. Sign in to OANDA. Open **Manage API access** (on a live account: **My
   Account → Manage API access**). Create a personal token and copy it once.
2. In this app, open the **Settings** tab and unlock it with the dashboard
   password.
3. In the **Broker prices (OANDA)** panel, choose **Practice** or **Live** to
   match the account you copied the token from, type the account number, paste
   the token, and press **Save**.
4. Press **Test connection**. The app answers in plain words: it either shows a
   live bid, ask and spread for a market, or it says what is wrong — a wrong
   token, a wrong account number, or the other account type.

Practice and live are separate: a practice token does not work on a live
account, and the token from one cannot read the other. Use practice first.

What the app does before a key is added: it keeps using the model spread table
in `server/costs.js`, and every trade is marked **cost not recorded**. It never
fills that gap with today's spread, because that would describe a trade nobody
took.

Where the key lives: in `settings.json` in the app's state folder, readable by
the owner only. It is never sent to the page, never printed back, and never in
git. The panel shows only its last four characters. **Remove key** deletes it,
and the book goes back to marking costs as not recorded.

If a quote fails at the moment a trade opens — no key, a timeout, a refused
request — that trade is marked **cost not recorded** and no number is invented.
A cost already written on a trade is never replaced by a later quote.

### What the live-rule lab actually found

The old walk-forward numbers came from a different strategy: hourly bars, a
close inside a zone, and a grid of 180 or 1,440 configurations. They were not
evidence for the 15-minute rule the watcher sends. The lab now calls the same
`signals.evaluateSignal` and `strategies.resolve` as the live path: the
configured entry timeframe, the higher-timeframe EMA20/50 filter, last-closed-bar
confirmation, the 20-bar sweep stop, one position at a time, the 30-minute
cooldown, 24-hour expiry, and modelled spread, slippage and commission. It walks
three entry cohorts over the deepest history each feed provides and applies one
fixed gate: 100+ trades, above 0.08R net per trade, t ≥ 2, and 2 of 3 blocks
positive. There is no parameter grid and no tuning.

As of 30 November 2026, 15m entries, Deriv candles, modelled costs:

| Market | Trades | Net R/trade | t | Positive blocks | Gate |
| --- | ---: | ---: | ---: | ---: | --- |
| XAUUSD | 115 | +0.107 | 0.94 | 3/3 | no edge |
| NZDJPY | 147 | -0.209 | -2.34 | 0/3 | no edge |
| GBPUSD | 121 | -0.230 | -2.31 | 0/3 | no edge |
| USDJPY | 118 | -0.068 | -0.64 | 1/3 | no edge |
| EURUSD | 116 | -0.083 | -0.76 | 1/3 | no edge |
| AUDUSD | 116 | -0.292 | -2.97 | 0/3 | no edge |
| USDCHF | 107 | -0.255 | -2.61 | 0/3 | no edge |
| AUDJPY | 103 | -0.180 | -1.55 | 0/3 | no edge |
| USDCAD | 96 | -0.245 | -2.28 | 0/3 | no edge |
| BTCUSD | 32 | -0.094 | -0.45 | 1/3 | no edge |
| NASDAQ | 0 | — | — | 0/3 | no edge |

None passed. XAUUSD is the only positive net result over a full sample, and its
t-statistic is far below 2; BTCUSD and NASDAQ are still on 60 days of Yahoo
candles, where 32 trades and no trades at all cannot clear anything. The gate
was not lowered to make any of them pass. A market with no current verdict — or a verdict
from another timeframe or rule set — is **held**, not allowed.

## The assistant

The assistant sits at the top of the **Watch** tab — the first thing on the
front page — so asking "why is gold blocked?" never means opening Settings
first. It is read-only to use. Its provider, model and API-key fields live in
**Settings → Assistant (LLM + retrieval)**, behind the dashboard password.

It answers from the app's own state and can look things up instead of guessing. Its tools are read-only except one, and every one of them
returns plain data the model must quote rather than invent:

| tool | what it reads |
|---|---|
| `market_state`, `zones_state` | live quotes, every zone with its state, distance and touches |
| `auto_trading_status` | executor mode, kill switch, equity, today's P&L, risk limits (no secrets) |
| `alerts_today`, `signal_results`, `journal_summary` | alerts sent and held, tracked outcomes, the trade log |
| `lab_verdict`, `brain_status`, `brain_gate` | out-of-sample verdicts and the per-market gate |
| `learning_summary`, `search_notes` | what the learner muted, and the project's own notes |
| `news_outlook`, `market_hours`, `discord_activity` | calendar risk, session state, recent Discord deliveries |
| `app_settings` | markets, trading rules, quiet hours, broker mode, cost settings |
| `daily_recap_preview` | tonight's recap text |
| `send_discord` | **writes** one message to alerts/signals/results/news/recap, only when you ask it to |
| `web_search` | the live internet, via Exa |

### Internet search

Set an Exa API key in **Settings → Assistant** (**Save search key**) or as
`EXA_API_KEY` in the environment. The key stays server-side; the API only ever
reports its last four characters. Exa's free tier covers a few thousand searches
a month, and the tool is capped at five results per call with 500-character
excerpts, so a chatty assistant cannot burn the budget in one question. With no
key the tool tells the model search is unavailable, and the model is instructed
to say so rather than answer as if it had checked.

## Auto-trading

Off by default, and paper mode until you change it. Signals the app would post
can be placed as orders, with limits that can only ever refuse a trade: 0.5% of
equity risked per trade (sized from the real stop distance), one position per
market, no stop closer than four spreads, and a daily stop that is **off by
default** — switch it on with
**Daily stop** in the paper-trade panel and it stops the day at the loss limit
above it. The manual kill switch survives restarts either way.

Every order is charged the broker's cut: half the spread on entry, the other
half plus commission and swap on exit. Spreads come from the broker itself once
the bridge is connected — "Read live spreads" pulls the account's current spread
for each market, and it is refreshed with the account every few minutes. Until
then a table is used (gold 0.30, Nasdaq 1.5 points, majors about 1.2 pips), and
`costs.spreads` overrides either. Commission and swap are set in the panel.

Paper fills slip as well, because a market order never fills at the price on the
screen. Every entry is moved against the trade by a quarter of the spread
(`costs.slippageSpreadMultiple`, or `costs.slippage` per market), and a stop
fills at the stop plus that slippage — or at the price the market actually
gapped to when it blew through both. Targets stay at the target: a gap running
past one is not booked as a better fill than the one that was planned. Paper
results are net of costs, and the status line answers the only question
that matters for a small edge: whether today's winners still paid for every
trade taken, broker included.

Paper sizes fractionally, down to a ten-thousandth of a lot, so the risk
percentage is the risk the settings promise rather than whatever a 0.01 lot
minimum happens to be. At a small balance that is the difference between
risking $1 and risking $20 on gold. These sizes are not broker-legal: paper
here tests decisions at the stated risk, not the smallest order a broker will
accept — worth remembering when a paper result is read as a promise.

The shadow book is the other half of the gate question. Every setup the
proven-rule gate refuses is also paper-traded in its own ledger
(`shadow.json`), with the same balance, risk, spread, slippage and stop rules,
and each fill records the verdict that rejected it. It never places an order
and never touches the live account.

News blackouts are priced the same way. When a high-impact event puts the app
into a blackout, the setups that appear during it used to be dropped before
they were written down, so the filter had never been measured. They now go to
the shadow book with the event named in `heldReason` and `newsBlocked: true`,
at the same risk, spread and costs as any other shadow trade. They still cannot
reach the tracker, Discord or the executor. The panel and the daily recap can
then say what the blackout cost or saved, separately from what the gate cost or
saved.

Paper capital is set once from `capital.json` in the repository: on boot the
app applies that figure to the executor's balance, the shadow book's balance and
the account size signal sizing uses, then records it in `capital.json` in the
state folder so a restart never re-applies an old number over newer results.
Closed trades are kept — this changes the money behind the ledger, not its
history. `PAPER_CAPITAL=0` in the environment skips the step.

The book needs the refusals to reach it, so while it is running the lab's
verdict no longer keeps a setup away from the gate: a market the lab measured
as having no edge still sends its setups through, the gate still refuses them
(or takes its one exploration trade), and whatever it refuses is priced. Only
what the gate approves is ever sent or traded. The daily recap reports its equity, today's
money and win/loss record beside the live paper account, so the gate can be
judged on what it prevented instead of taken on faith.

The break-even panel turns that into a decision per market. Because spread and
risk both scale with lot size, the two cancel: cost in R is just the spread over
the stop distance. So the table shows what share of your risk the spread eats,
the win rate needed to finish ahead at the app's 1:2 target, and the expectancy
at the reference win rate shown in the table — measured stops come from your own
closed signals, then the signals on the board, and an assumed stop is labelled
as one.

### Exness, through the MT5 bridge

Exness accounts are MetaTrader 4/5 accounts, and MetaTrader has no public REST
API, so the broker is reached through the small service in `bridge/` that runs
next to a logged-in MT5 terminal. See `bridge/README.md` for setup.

### Running 24/5 without your PC

Two machines are involved, and only one of them has to be yours. The app runs on an always-on free host (see *Deploying for free* below), which never
sleeps, so it is already watching and polling.
The bridge is the part that needs Windows, because the MetaTrader5 Python
package only talks to a terminal on the same Windows machine.

So the bridge goes on a **cheap Windows VPS** — a few dollars a month, stays up
whether your laptop is open or not, and gives the app a fixed address. Setup is
one command in PowerShell (as Administrator) inside the bridge folder:

```powershell
.\setup-windows.ps1 -Login 12345678 -Password 'mt5-password' -Server Exness-MT5Trial8 -EnableAutoLogon
```

It installs Python and the MetaTrader5 package, installs the Exness terminal,
copies the bridge, writes its config with a generated secret, locks that file to
your user, registers a startup task that restarts the bridge if it dies, opens
the firewall port, then prints the Bridge URL and secret to paste into the app.
`-EnableAutoLogon` makes the VPS sign itself in after a reboot; without it the
task starts at your next sign-in.

Practise on the demo exactly like that. When you mean it, add `-Live`, which is
the only thing that lets the bridge touch a real account.

Once the bridge is configured, **Risk → Auto-trading → Read Exness account**
pulls the real login, server, currency, balance, equity and the broker's own
open positions. The account is re-read every five minutes while bridge mode is
on, and position sizing uses that equity rather than the typed-in balance. A
reading older than fifteen minutes is ignored, so a dead bridge cannot quietly
size trades off a stale number.

The broker's positions are shown for comparison only. The app keeps its own
ledger of what it opened: two owners of one position is how a daily loss cap
stops meaning anything.

### Direct broker API — no machine of yours

A broker with a real HTTP API removes the machine entirely: the app places the
order from wherever it runs (your host), the broker holds the stop and the target,
and nothing has to stay switched on. Set **Mode → Direct broker API**, fill in the account ID and token,
save, then press **Test broker API** and **Read account**.

OANDA v20 is the implementation in `server/brokers/oanda.js`:

- **Practice and live are different hosts**, so a practice token cannot reach a
  live account. The token is stored server-side and never sent back to the page.
- **Sizes are units, not lots.** Gold is 100 oz per lot, FX 100,000 units, the
  index 1 unit per lot. A size below the broker's minimum is **refused with a
  reason**, never rounded up, because rounding up would multiply the risk the
  limit exists to cap.
- **The broker owns the exits.** Stops and targets are attached to the order, so
  they work even if this process dies. The app stops managing exits itself and
  instead reconciles: when the broker no longer holds a position, the app settles
  it at the current price, marks whether it won or lost, charges the exit cost,
  and notes that the broker closed it.
- **Equity, balance and spreads come from the broker** and feed sizing, the cost
  model and the break-even table, the same way the bridge readings do.

**cTrader** (Pepperstone, IC Markets, and most other cTrader brokers) is the
second implementation, in `server/brokers/ctrader.js`. It speaks the Open API
over a WebSocket on port 5036 using JSON, so there is no protobuf toolchain and
no extra dependency. Choose **cTrader** in the Direct broker list and fill in:

- **client ID** and **client secret** — from an application you register at
  <https://openapi.ctrader.com>. Set its redirect URL to anything you control
  (the app does not host the callback); you only need the code once.
- **refresh token** — exchange the one-time code at
  `https://openapi.ctrader.com/apps/token` (`grant_type=authorization_code`).
  Ask for `scope=trading` on the consent URL, not `accounts`: the latter is
  view-only and a token carrying it cannot place an order.
  Access tokens expire after about 30 days, so store the refresh token and the
  adapter renews the access token by itself; that is what keeps it running
  unattended.
- **account ID** — the numeric `ctidTraderAccountId`, not the login shown in the
  platform. The adapter lists your accounts and picks the configured one.

**No terminal at all, from the phone.** Put the app's client ID and secret in the
Direct broker panel, register `<the app URL>/api/exec/ctrader/callback` as a
redirect URI on the cTrader application, then press **Connect cTrader**. The
dashboard hands the browser to cTrader's own consent page, cTrader sends the
one-time code back to that callback, and the server redeems it, asks the trading
socket which account it belongs to, and writes the client ID, secret, tokens,
environment and account id into `settings.json` — then returns to the dashboard
with a one-line result. The client secret never leaves the server, no token is
ever shown in the URL, and a `state` value ties the callback to a sign-in this
process started, so a stray callback cannot inject someone else's code.

If you would rather see the exchange happen, or the redirect has to land
somewhere else, the same flow exists as one guided command; you only copy the
code cTrader puts on your redirect URL:

```bash
node scripts/ctrader-auth.js --client-id <id> --client-secret <secret> \
  --redirect-uri <the app's redirect URL>
```

It prints the consent URL, takes the redirect URL or the bare code back (paste
it, or pipe it: `echo "<code>" | node scripts/ctrader-auth.js …`), exchanges it,
then finds your `ctidTraderAccountId` over the trading socket — the token
endpoint never returns it — by trying the demo host and then the live one,
writes the client ID, secret, refresh token, account and environment into
`settings.json`, and finally reads the account back to prove the connection,
showing the broker, login, balance and equity. If discovery cannot reach cTrader
it still saves the tokens and tells you to enter the account id in the panel.

`--account <id>` and `--environment practice|live` skip discovery when you
already know them, `--print-only` writes nothing, and the client ID, secret and
redirect URL can also come from `CTRADER_CLIENT_ID`, `CTRADER_CLIENT_SECRET` and
`CTRADER_REDIRECT_URI`. It is a one-time step: the app renews the access token
itself from then on.

Practice and live are separate hosts (`demo.` and `live.`), so a demo token
cannot reach a live account. cTrader allows one trading connection per account:
stop the desktop platform's connection, or the order requests will be refused.
Sizes are converted to the broker's own volume units using the symbol metadata
it reports, and a size below the minimum volume is refused rather than rounded
up.

Adding another broker is a new file in `server/brokers/` plus one line in its
registry — the executor does not know which one is configured. Worth knowing
before choosing: OANDA's v20 API is not offered to its Global Markets division,
and Exness publishes its API only for Vietnam and Thailand, which is why cTrader
exists here as well.

### On the phone

The dashboard is the phone client; there is no separate app to install from a
store. Open the dashboard (`https://zone-watch.<username>.serv00.net` from step 7
of *Deploying for free*, or `http://<vm-ip>:3000` plus the Caddy step on a VM) in
Safari or Chrome and use **Add to Home Screen**. It runs standalone (its own icon,
no browser chrome), remembers nothing locally because the server owns all the
state, and every screen works — watch, zones, news, risk, auto-trading, the
assistant and its microphone (which needs an HTTPS address, so use the proxy site
with a certificate if you want voice on the phone).

Wide tables scroll sideways inside their panel rather than pushing the page, and
form fields use a 16px font so iOS doesn't zoom in when you tap one. The
auto-trading panel is the important one on a phone: it is where you can see an
open position, hit the kill switch, and read whether today's winners paid the
broker.

### TradingView alerts

TradingView has **no public API for placing orders** — its REST API is a
broker-integration product, and its support pages say there is no data or
execution API for individual traders. What it does have is an alert that POSTs
to a URL you own, so that is the integration: TradingView decides, Zone Watch
receives, the executor places.

1. Risk → Auto-trading → tick **TradingView alerts**, set a **webhook secret**,
   save. The panel shows the URL to paste into the alert.
2. In TradingView, create an alert with *Webhook URL* set to
   `https://your-host/api/tv/webhook?token=<your secret>`.
3. Send either JSON in the alert message:

```json
{"symbol":"XAUUSD","action":"buy","entry":4010,"stop":3990,"target":4050}
```

   or one line, which is easier to write by hand:

```
BUY XAUUSD entry=4010 stop=3990 target=4050
```

Symbols are normalised, so `OANDA:XAUUSD`, `^NDX`, `NAS100` and the Exness
`XAUUSDm`/`EURUSDm` forms all resolve to the right market. A malformed alert is
rejected with the reason (`400`), a bad token gets `401`, and a refused order
gets `422` with the executor's reason.

**Require the brain gate** is on by default: an alert is only placed if the
brain has a proven rule for that market in its current condition. Turning it
off lets any alert through and is labelled *gate bypassed* in the status panel.

Caveat worth stating plainly: an alert is only as good as the strategy behind
it, and TradingView's own alert tester sends a real order.

## The dashboard password

The dashboard can start auto-trading, switch it to a live broker and fire the
kill switch, so it is not open to whoever finds the URL. The first time it is
opened it asks you to choose a password (at least 8 characters); after that the
browser keeps a signed, httpOnly session cookie for 60 days, so the phone signs
in once and stays signed in. The password is stored as a scrypt hash, never as
text, and the cookie is signed with a secret generated on the server, so a forged
cookie is refused.

**The dashboard reads without a password; changing it does not.** Zones,
signals, news, journal and learning are public — that is what makes a cron job,
a bookmark or a monitoring service able to load the app (and wake a stopped
machine) with no cookie at all. The **Settings tab** is the locked part: open it
and it asks for the password before it shows a single field.

What needs the session, listed once in `server/index.js` as `AUTH_ONLY_PREFIXES`
and `AUTH_ONLY_PATHS`:

| Locked | Why |
| --- | --- |
| `/api/settings*` | Discord webhooks, watch list, alert switches |
| `/api/exec*` | broker bridge, account number, risk rules |
| `/api/websearch*` | search API key |
| `/api/recap*` | recap schedule and sends |
| `/api/status-ping*` | uptime ping URL |
| `/api/delivery` | delivery history |
| `/api/ai/status`, `/api/ai/config`, `/api/ai/test`, `/api/ai/clear` | model key and endpoint |
| `/api/discord/test`, `/api/lab/run`, `/api/brain/run` | send and run actions |

Everything else stays public, including `/healthz`, `/api/heartbeat` (a status
probe with no secrets, for cron jobs that must be able to wake a stopped machine),
`/api/tv/webhook` (it carries its own token and cannot work behind a cookie) and
the assistant's `/api/ai/ask` and `/api/ai/agent`, which the front page uses.
Adding a new `/api/exec/*` or `/api/settings/*` route is private automatically;
anything outside those prefixes is public by design, so never put a secret on a
path that is not in that list.

**Locked out and no shell to fix it with?** Set `ZW_DASH_PASSWORD` (8 characters
or more) in the host's environment or secret store and restart the app. On
start-up it adopts that value as the dashboard password, keeping the cookie
signing secret, and logs `dashboard password adopted from ZW_DASH_PASSWORD`.
Sign in, change the password in Settings if you want a different one, then remove
the variable — while it is set it wins over the hash in `settings.json` on every
start, **except** the value you just replaced: a password set in Settings records
that value as spent, so a host that keeps injecting a variable you have deleted
(some do, until the release is recreated) can no longer undo your password at
every restart. Setting the variable to a *new* value is honoured again, so the
recovery route still exists. It is a server variable rather than a reset form on the site precisely
because anyone who found the URL could otherwise use a reset form to lock you out.
The variable's **value** is the password; its name, `ZW_DASH_PASSWORD`, is only
the label. A value shorter than 8 characters is ignored (and logged).
`/api/auth/status` reports `envManaged: true` while it is in force, and
`envAdopted: true` only when that value really is the hash on file — that is the
field to read when a password that "should" work is refused, because it separates
a wrong string from a value the server never took. The value is also accepted at
sign-in and as the current password when changing it, so recovery does not depend
on the start-up write to `settings.json` succeeding. If that write fails anyway
(a read-only or full disk) the app still starts — locked, with the password
already on file — and logs the reason instead of failing to boot.

On a host you can reach, the other way is to remove the `auth` object from
`settings.json` (`~/zone-watch/settings.json` in Serv00's file manager or over SSH,
`sudo nano /opt/zone-watch/settings.json` on the VM, or `docker exec` on a Docker
box) and restart it: the app offers the setup page again. Signing out is `POST /api/auth/logout`; the
login page also explains this.

### Deploying for free (no card)

This app has to poll prices around the clock and keep its ledger, and no free
*platform* does both in 2026. Render's Free web service spins down after 15
minutes without traffic, may restart at any time, and gives the process no disk
at all, so its filesystem is wiped on every restart. The ledger half of that has
an answer (*When the host has no disk* below); the fifteen quiet minutes do not. Koyeb now wants a card and a $29 hold, Heroku's free tier
ended in 2022, Fly's free allowances ended in 2024, Railway's Free plan is $1 of
usage a month, and alwaysdata's Free plan forbids programs that run 24/7. None of
them can host this.

What can is a **free shared shell host**: a small account with SSH, a reserved
port and a few gigabytes of real disk, where your process is allowed to stay
running. It is not a VM — there is no root, no Docker and no `apt` — but this app
is plain Node and three JavaScript libraries, so it does not need any of that.

**Serv00** is the one to use. It has been running for years, it asks for no card,
and it gives 3 GB of SSD, 512 MB of RAM, three open TCP ports, SSH and long-running
processes on a `*.serv00.net` subdomain that can carry a real Let's Encrypt
certificate.

**Registration is often closed.** Serv00 caps each server at 10,000 accounts, so
<https://www.serv00.com/register-account> sometimes answers "registration is
currently disabled". Try again in a few days, or use the Waifly fallback below.

**Setup, once: one command.** Register, verify the email, set **Additional
services → Run your own applications → Enabled** in the panel, then paste this
over SSH:

```sh
sh -c "$(curl -fsSL https://raw.githubusercontent.com/youssefwael19-cmd/ZoneWatch/main/deploy/serv00-setup.sh)"
```

It checks Node, reserves a port if you have none, downloads the code into
`~/zone-watch`, installs the dependencies, starts it under PM2, waits until it
answers on the port, then adds the `zone-watch.<username>.serv00.net` proxy site
and asks Let's Encrypt for a certificate. Run it twice and it updates and
restarts rather than starting a second watcher.

It fetches both itself and the app from GitHub over HTTPS, so this repository has
to be public for that one line to work. If it is not, clone it yourself on the
server (or upload the folder through the panel's file manager) and run
`sh deploy/serv00-setup.sh` from inside it — the script does the same work either
way. The steps below are the same thing done by hand, and are worth reading even
if you use the script.

**The same setup by hand, about twenty minutes**

1. Register at <https://www.serv00.com/register-account>. The form asks what
   hosting will cost you — the answer is `free`. Use a real email address, verify
   it, then open the panel address from the welcome mail and create the free
   account.
2. In the panel, **Additional services → Run your own applications → Enabled**.
   Without this nothing in your home directory may be executable.
3. **Port reservation → Add port → TCP**, and write the number down. Every
   listener needs one of these; you get three.
4. SSH in (the host is `s<N>.serv00.com`, shown in the panel) and check Node:
   ```bash
   ssh <username>@s<N>.serv00.com
   node -v
   ```
   If that prints nothing or an old version, their Node guide
   (<https://docs.serv00.com/Node.js>) covers picking a current LTS in the panel;
   reconnect afterwards so `node` is on your path.
5. Get the code and its dependencies:
   ```bash
   git clone https://github.com/youssefwael19-cmd/ZoneWatch.git ~/zone-watch
   cd ~/zone-watch && npm install --omit=dev
   ```
6. Keep it running with PM2, bound to the port from step 3:
   ```bash
   npm config set prefix ~/.npm-global
   npm install -g pm2
   echo 'export PATH="$HOME/.npm-global/bin:$PATH"' >> ~/.profile
   . ~/.profile
   PORT=<reserved-port> NODE_ENV=production pm2 start server/index.js --name zone-watch
   pm2 save
   ```
   PM2 restarts the app if it crashes and the app keeps polling with no browser
   open. A reboot of the shared server needs one `pm2 resurrect` over SSH — there
   is no init system you can hook, so this is the one manual thing.
7. Give it a URL with HTTPS. In **WWW websites → Add new website**: domain
   `zone-watch.<username>.serv00.net`, type **Proxy**, target `localhost`, port the
   number from step 3. Then **Manage SSL certificates → Add certificate → Let's
   Encrypt** for that same domain. `https://zone-watch.<username>.serv00.net` is
   now the dashboard, and the password and session cookie travel encrypted — do
   not skip this, the password is the only thing between the internet and the
   trading account.
8. Open that URL. It asks for a dashboard password; that is the normal first-run
   page, not an error. Then in the Settings tab set what the old install had:
   paper balance **200**, leverage **2000**, stop-out level **100%**, risk **0.5%**,
   max positions **2**, then the Twelve Data key, the Discord webhook, the watch
   list and the unproven markets.
9. Confirm it is alive over SSH: `curl -s localhost:<port>/api/health` returns ok,
   and `curl -o /dev/null -w '%{http_code}\n' localhost:<port>/healthz` returns
   `200` while the watcher is running (503 means it is stuck).

**Waifly, if Serv00 sign-ups are closed.** <https://waifly.com> gives 300 MB of
RAM, 1 GB of disk, one port and a container that never sleeps, with no card and no
trial. Create a server with the **NodeJS** egg, upload the repo over SFTP, set the
start command to `npm start` (the port arrives in an environment variable — do not
hard-code one), and start it. The catch is free-plan TLS: there is no free
subdomain with a certificate, so you reach it at `http://<ip>:<port>` and the
dashboard password crosses the network in clear text. Fine for a look around, not
for a live broker token you care about.

**The honest catches.** No root means no Caddy, no systemd unit, no Docker — that
is why the steps above use PM2 and the panel's proxy instead. 512 MB of RAM is
plenty for this process but leaves nothing for a heavy analyzer run. It is FreeBSD,
so `apt` and prebuilt Linux binaries do not exist. There is no SLA and support is
a forum. And a free Serv00 account is deleted after **90 days without a login to
the panel or SSH**, data unrecoverable — put a recurring reminder in your calendar,
because nothing in the app can protect you from that. None of this is a trial or a
30-day offer; it stays free for as long as you keep it alive.

### When the host has no disk: an external state store

A host with no persistent disk — Render's Free web service is the obvious one —
loses every file the app writes on each restart. Nothing inside the app can
change that. What it can do is keep a copy of those files somewhere that does
survive, and put them back at boot.

Set these on the service:

| Variable | What it does |
| --- | --- |
| `STATE_STORE=supabase` | switches it on. Unset, or anything else: plain local files, exactly as before. |
| `SUPABASE_URL` | `https://<project>.supabase.co` |
| `SUPABASE_SERVICE_KEY` | the service role key (also read as `SUPABASE_KEY`) |
| `STATE_TABLE` | optional, defaults to `zone_watch_state` |

Then run `deploy/supabase-state.sql` once in the Supabase SQL editor. It creates
one table with one row per state file and leaves row level security on with no
policy, so only the service role key can read it. That key is a real secret: it
goes in the host's environment settings, never the repo or the Settings tab.

How it behaves:

- On boot, before the app serves anything, every stored file that is newer than
  the local one is written back to disk. Any file replaced this way is first
  copied to `state-backup/`, so a real ledger is never silently lost.
- A local file that is genuinely newer — from a push that failed on the way out —
  wins and is pushed again rather than overwritten.
- After every save (the ledger, the journal, the settings) the new contents are
  pushed in the background, so a 10-second watch cycle never waits on the
  network. A failed push keeps the local file, logs once, and retries.
- With `STATE_STORE` unset none of it runs and nothing about the app changes.

Supabase's Free plan needs no card and holds 500 MB; the app pushes a few tens of
kilobytes a minute, and its own activity keeps a Free project from being paused
for inactivity.

What this does **not** fix, on Render Free specifically:

- **Spin-down.** Fifteen minutes without inbound traffic and the watcher stops.
  A free pinger (cron-job.org, UptimeRobot) hitting `/api/health` every 5–10
  minutes counts as traffic and keeps it awake, but the workspace's 750 free
  instance-hours a month are barely one always-on service, and the month it runs
  over, everything is suspended until the next one.
- **A fifth of the paid CPU.** A Free instance is 0.1 CPU and 512 MB, and Render
  may restart it at any time. Expect slower cycles, and an OOM restart is just
  another restore from the store.

If you have a host with real disk, leave all of this switched off — local files
are faster and have no network in the path.

### ProductEcho: free, no card, no SSH

**ProductEcho** (<https://app.productecho.com/signup>) is the least work of all
of them, and it is free forever with no card: an app runs there as an ordinary
server process that stays up, gets a public HTTPS address on
`your-app.productecho.com`, and is deployed from a GitHub repository — private
ones included — with a rebuild on every push. The Free plan allows 10 apps, a
1 GB PostgreSQL database, and unlimited build time on a shared cluster.

Its one trap is the same one Render has, with a fix that Render does not: a
full-stack app's own disk starts empty on every restart or redeploy. ProductEcho
sells the fix as **persistent storage** — one folder, here `/data`, that survives
restarts, redeploys and pauses, shared by every copy of the app. The app has to be
told to keep its files there, which is what `STATE_DIR` is for.

1. Sign up, then in the console connect your GitHub repository and pick the
   branch. Deploy it as a full-stack app; Node is detected and `npm start` is the
   command it runs. The app already listens on the `PORT` the host provides.
2. On the app's Settings tab, add a **storage path** of `/data`. That is the
   whole change: at boot the app finds that folder on its own and reads and
   writes all 18 state files there, carrying over anything already on the
   disposable disk rather than losing it. `STATE_DIR` still works if you would
   rather name the folder yourself, but it is not needed for the usual path.
   Nothing is written next to the code, which matters because a volume makes the
   app run as the folder's owner and leaves `/app` read-only.
3. Redeploy so the app starts with the folder mounted. Every push to that branch
   now rebuilds and keeps the ledger, the journal and the dashboard password.
4. Open the HTTPS address it gives you. It asks for a dashboard password, which
   is the usual first-run page; then set paper balance **200**, leverage **2000**,
   stop-out **100%**, risk **0.5%**, max positions **2**, plus your Twelve Data key
   and Discord webhook.

Without step 2 everything still works — until the first restart, when the app
comes back with an empty ledger, settings at their defaults and no password. Two
ways to tell it worked: the log says `State folder: /data (18 of 18 state files
there)`, and `/api/health` carries a `state` block whose `mode` reads
`persistent` with the folder and how many state files it holds, or `local` with
the reason the folder was rejected.
Check it after any change here rather than trusting the log alone.

Two things I could not confirm from their public pages: whether the Free plan
can use persistent storage (I found no plan restriction in the docs, and the
console will say if it wants an upgrade — if it does, the Supabase store above is
the way to keep the data instead), and how many copies of a single free app run,
since two copies would both watch the same markets. Run one.

### If you have a card: Oracle Cloud Always Free

A card buys something better — a real VM with root, 1 GB of RAM and no shared
neighbours. **Oracle Cloud Always Free** has been free since 2019 and is not a
trial: always-on compute, a real disk, no sleep, no expiry.

- **VM.Standard.E2.1.Micro** (AMD, 1 GB RAM, 1/8 OCPU) is enough for this app, and
  it is the shape that is always available.
- The **Ampere A1** shape (2 OCPU / 12 GB, also Always Free) is a big upgrade when
  your region has capacity; these steps are the same either way.
- 200 GB of block storage and 10 TB of outbound traffic a month across the account.

**The honest catches.** Oracle asks for a card at sign-up for identity
verification only — Always Free resources are not billed, and the usual result is
a small authorisation that is refunded. If your bank refuses the card, use the
Serv00 path above: it is free too, just smaller. Oracle also reclaims Always Free
instances that sit genuinely idle — this one polls every ten seconds, so it never
is.

**Setup, once, about fifteen minutes**

1. Sign up at <https://cloud.oracle.com>. The home region is permanent, so pick the
   one nearest you.
2. **Compute → Instances → Create instance**: image **Ubuntu 24.04**, shape
   **VM.Standard.E2.1.Micro** (listed under Always Free), keep the 50 GB boot
   volume, and download the SSH key when the page offers it.
3. Open the ports in **two** places, because the cloud firewall and the VM's own
   firewall are separate. In the instance's **Subnet → Security list**, add ingress
   rules for TCP **22**, **80**, **443** and **3000** from `0.0.0.0/0`. Then on the
   box run `sudo bash deploy/open-port.sh 3000 80 443`: Oracle's Ubuntu image
   ships an iptables ruleset that drops everything except SSH, and without this
   step the app answers locally and nowhere else.
4. `ssh ubuntu@<public-ip>`, then install Node 22 and git:
   ```bash
   curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
   sudo apt-get install -y nodejs git
   ```
5. Get the code and start it:
   ```bash
   sudo git clone https://github.com/youssefwael19-cmd/ZoneWatch.git /opt/zone-watch
   sudo bash /opt/zone-watch/deploy/install.sh
   ```
   `install.sh` runs `npm install --omit=dev`, writes a systemd unit that starts
   the app on boot and restarts it if it ever crashes, and starts it now.
6. Open `http://<public-ip>:3000`. The app asks for a dashboard password; that is
   the normal first-run page, not an error. Pick at least 8 characters — it is the
   only thing between the internet and the trading account.
7. In the Settings tab set what the old install had: paper balance **200**,
   leverage **2000**, stop-out level **100%**, risk **0.5%**, max positions **2**,
   then the Twelve Data key, the Discord webhook, the watch list and the unproven
   markets.
8. Confirm it is alive: `curl -s localhost:3000/api/health` returns ok, and
   `curl -o /dev/null -w '%{http_code}\n' localhost:3000/healthz` returns `200`
   while the watcher is running (503 means it is stuck).

**One gigabyte of swap.** 1 GB of RAM is enough for this process, but a build or a
busy analyzer can spike. Swap removes the out-of-memory kill:

```bash
sudo fallocate -l 1G /swapfile && sudo chmod 600 /swapfile
sudo mkswap /swapfile && sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
```

**HTTPS, free, ten more minutes.** Step 6 is plain HTTP, so the dashboard password
and the session cookie would cross the internet readable. Fly and Render handed
you TLS automatically; on a VM you add it once:

1. Get a free hostname at <https://www.duckdns.org> — sign in, create a subdomain,
   paste the VM's public IP.
2. `sudo apt-get install -y caddy`, then put this in `/etc/caddy/Caddyfile`:
   ```
   <yoursub>.duckdns.org {
       reverse_proxy 127.0.0.1:3000
   }
   ```
3. `sudo systemctl restart caddy`. Caddy fetches and renews a Let's Encrypt
   certificate on its own, so `https://<yoursub>.duckdns.org` is the dashboard from
   then on. Ports 80 and 443 must already be open from step 3, and if you use
   cTrader, this is the hostname for its redirect URI.

**Moving the old data from Fly**

Honest answer: while the Fly trial is ended, its volume cannot be read — `flyctl`
refuses every command until a card is added, so `fly ssh console` cannot copy
`/app/data` out. The new host therefore starts empty on purpose: the setup page
gives you a fresh password and the Settings tab gives you the $200 paper balance,
which is the same starting point the old install had. If you ever get the Fly
account back, tar `/app/data` there and drop those files into the app's own
working directory (`/opt/zone-watch` on a VM, `~/zone-watch` on Serv00 — no paths
change either way), then restart. Do not run both apps at once afterwards: two
watchers double-post to Discord and each keeps its own ledger.

**Keeping it healthy**

- **Logs:** `pm2 logs zone-watch` on Serv00, `journalctl -u zone-watch -f` on a VM.
- **Restart:** `pm2 restart zone-watch`, or `sudo systemctl restart zone-watch` on
  a VM.
- **Update:** `cd ~/zone-watch && git pull && npm install --omit=dev && pm2 restart
  zone-watch` on Serv00; `cd /opt/zone-watch && sudo git pull && sudo bash
  deploy/install.sh` on a VM. Every update restarts the process, a gap of seconds,
  so expect one missed poll.
- Run **one copy only**. Two watchers double-post to Discord and both trade the
  same paper ledger. In particular, stop the old Fly app before starting a new
  host, or every alert arrives twice.
- Back up `settings.json`, `journal.json`, `executor.json` and `brain.json` from
  the app directory; those four cannot be rebuilt. On Serv00 the panel's file
  manager can download them, and an SSH `scp` works too.
- For an outside monitor use `/api/health` (200 even when the watcher is stale),
  not `/healthz` — a stalled watcher would otherwise look like a dead server.
- `fly.toml` and `render.yaml` stay in the repo for the record; neither host above
  uses them.

**Docker instead.** `deploy/docker-compose.yml` builds the same Dockerfile, keeps
`/app/data` on a named volume (so the settings, credentials and dashboard password
survive), restarts unless stopped, and health-checks `/healthz`:

```bash
docker compose -f deploy/docker-compose.yml up -d
```

Then point the phone at `http://<host>:8080`. This is a VM or laptop option only —
Serv00 and Waifly have no Docker, which is why their steps use PM2. Use one method,
not both, or the two copies will double-post and keep separate ledgers.

### Uptime monitoring (Healthchecks.io)

Settings → **Uptime monitoring** takes a ping URL (`https://hc-ping.com/<uuid>`).
The app sends a GET every 20 seconds while it is running; the service alerts you
when the pings **stop**, which is the one failure the app cannot report itself.

Because the ping is attempted from the watch cycle, the worst-case gap is the
interval plus one cycle — 30 seconds. Set the check's period to **1 minute** (2 is
safer) and its grace period to **3 minutes**: long enough that a slow ping never
shows as late, short enough that a stopped machine is reported within minutes
instead of after an hour. A check period shorter than the cadence shows as
permanently "late" no matter how healthy the app is.

Healthchecks only *receives* pings; it never calls the app, so it cannot restart
it or notice the gap before the app's own alert does. The app's own heartbeat
notice fires at 15 minutes, which is usually the first thing you hear. Nothing
stops the process from outside on an always-on host, so a missing ping means the
machine is down or the process is wedged and deserves a look at the process log
(`pm2 logs zone-watch`, or `journalctl -u zone-watch` on a VM), not a wake-up call.

Settings shows `last ping …` so you can see pings leaving, `Send test ping` fires
one immediately, and `/healthz` reports the same state for other monitors (200
while the watcher is alive, 503 when it is stuck).

### The cron job that wakes it

An always-on host never sleeps, so nothing has to wake it and a cron job is only a
second opinion from outside. If you keep one, use **`/api/heartbeat`** as the
URL, not `/healthz` and not `/`. It needs no
password, it answers `200` even when the watcher is stale, and it returns the
last check time so the service's history is meaningful. Point a cron at `/` and
the `302` to the login page looks like a failure to some services; point it at
`/healthz` and a genuinely stuck watcher makes the job fail 26 times in a row,
which is how such jobs get disabled automatically. `401 Unauthorized` in that
history means the URL is behind the dashboard password — that is a URL problem,
not a password problem, and the fix is this endpoint, not turning auth off.

When the job says it was disabled after repeated failures, re-enable it in the
cron service after fixing the URL; the app cannot re-enable it from here.

That same `/healthz` also counts **outside checks** — requests from a cron job or
URL monitor — and `/api/settings` shows the count next to the ping hint. If it
says "no outside check since start", nothing is actually knocking on the app, and
a stopped machine will stay stopped however the pings are configured. Every ping stops when the
container is down, so "down" from Healthchecks means the app is not running, not
that the ping URL is wrong.

## Running it 24/5

The server watches and posts to Discord whether or not a browser is open — but
only while the process is alive. To keep it alive you need a host that stays on —
the free one in *Deploying for free* above, a small VPS, a Raspberry Pi, or a PC
you leave running.

**systemd (recommended on a VPS or Pi):**

```bash
# copy the app to /opt/zone-watch, then:
sudo bash deploy/install.sh
journalctl -u zone-watch -f      # watch the logs
```

It installs dependencies, enables the service on boot, and restarts it
automatically if it crashes. Edit `deploy/zone-watch.service` if your app lives
somewhere other than `/opt/zone-watch`.

**PM2 (anywhere Node runs):**

```bash
npm install -g pm2
pm2 start deploy/ecosystem.config.js
pm2 save && pm2 startup
```

**Everyday tips:**

- Set `WATCH_INTERVAL_MS=10000` (the default) for 10-second checks.
- Keep `settings.json` private — it holds your API key and Discord webhook.
- Back up `zones.json` if you hand-draw levels you care about.
- The dashboard needs a password (see *The dashboard password* above), but the
  password and the session cookie travel in clear text over plain HTTP. Put it
  behind HTTPS — the proxy site plus certificate in *Deploying for free*, or Caddy
  on a VM — before you reach it from outside your own network.

## Net R, observed spreads, and the stopping rule

The headline the Journal tab reports is **net of the broker**. A 2R winner is
not 2R once the spread is paid, and the book had been quoting the gross figure
while its own buckets already preferred `rNet` — one page telling two stories.
Gross expectancy now travels beside net, the cost total is the difference, and
the live-evidence book does the same. An **expiry** is a time stop, not a null
result: it is booked at the market when the clock ran out (half a banked R plus
whatever the open half was worth), tagged `markedToMarket`, and kept apart from
wins and losses so the win rate keeps its meaning. Rows written before this
change keep their old 0R reading, because they were never measured this way.

Costs are **observed where possible**. A tracked signal records the spread it
was looking at when it opened — the bridge's live reading for that market when
one is connected, the cost table otherwise — and its result is charged that
quote rather than whatever the broker happens to quote a day later. Only a spread read off a live
quote counts as observed; a model or override spread is an estimate and is
labelled and counted as modelled, because counting it as an observation made the
cost check compare the model with itself and report a ratio of 1.0 as if the two
agreed. The bridge's live reading still wins over the table in `costs.js`; the
table remains the fallback for a market nobody is quoting.

Two guards now use that reading instead of a clock:

- **Spread guard** (`exec.spreadGuard`, on, 3× by default). A new entry is
  refused when the *live* quote is several times the market's normal spread —
  the rollover or a news spike. With no live reading it stays quiet: an unknown
  cost is not evidence of a wide one. The refusal is journaled and handed to
  the shadow book, so what it declined is priced.
- **Daily-bias filter** (`exec.requireDailyBiasAgreement`, on by default). A
  setup taken against the daily bias is held, not sized down. The live book was
  the evidence: 21 counter-bias trades at 19% wins and −0.28R each, against 18
  agreeing ones at 38.9% and +0.13R. It can be switched off from the exec panel,
  and its refusals are measured the same way, so the filter has to keep earning
  its place.

A **zone re-entry cooldown** (`exec.zoneCooldownMinutes`, 0 = off) refuses a
fresh entry into an overlapping zone after it stopped the trade out. It is off
until the book says re-entries lose; the guard is in place so switching it on
needs no code change.

The journal also splits the book by **lane** (full size, live-evidence half,
adjacent-proof half, exploration quarter), by **lane and market together** (which
market is leaking, not just which lane), by **stop distance in spreads**, and by
whether the trade **overlapped a correlated slot**. The exit audit prices alternative partial
fractions on the paths it already has, holding each remainder exit fixed, and
says so; it is a measurement, not a proposed change.

`scripts/stop-geometry-study.js` runs the app's own stop placement against a
fixed ATR stop through the identical folds, costs and gate bar. Nothing it
finds is written to `lab.json` or acted on: the live stop is part of the rule
version, and a variant that clears the bar is a hypothesis about a different
bot.

### Pre-registered stopping rule

Written down before the data arrives, so a later decision cannot be a story
told after the fact. One rule change per 30 closed trades; the gate (100
trades, +0.08R net, t≥2, 2 of 3 folds) and `LAB_RULES_VERSION` do not move on
the strength of any single item below.

| Rule | Stop it when | Action |
| --- | --- | --- |
| Live-evidence lane | 40 closed pairs, net expectancy < 0.05R or t < 1.5 | switch `liveEvidence.enabled` off |
| Partial at +1R | `exit.partial.pairs` ≥ 30 and `deltaR` < 0 | set `partialExit: false` |
| Stop trail | 40 paired rows and `exit.trail.deltaR` < −0.05R | hold the stop at break-even (measure first) |
| Spread guard | 20 blocked entries the shadow book prices > 0.10R better than the taken book | switch the guard off |
| Daily-bias filter | 30 shadow-priced refusals beat the live book by > 0.10R net | switch the filter off |
| Exploration lane | kept in the shadow book at zero cost, so no stop rule; to return it to risk mode it needs 30 trades at > 0R first | stays shadow-only |
| Exploration brake | a market's last 3 exploration trades net −1.2R or worse, or its last 3 exploration trades all lost | that market pauses for 14 days (already on) |
| Exploration lane stop | 30 closed exploration trades, net below the gate's +0.08R bar | the whole lane stops until a person changes the rule (already on) |
| Market trim | a market returns only when measured gross R > measured cost R over ≥ 10 trades | re-enable that market |
| The book as a whole | 150 delivered closed trades and net expectancy < 0 | stop live trading, keep the shadow book running |

### What the book now measures about itself

- **The headline is the delivered book.** `deliveredBook` is what a channel
  actually sent; approved-but-unsent rows are counted apart, because a bot
  nobody received is not the bot to optimise.
- **The session is reported, not scored.** It used to buy a confluence point,
  which rated in-session setups higher while the live book lost in that window
  (−0.37R over 20 trades) and made money outside it (+0.20R over 19). The score
  is the four rules the book has not contradicted, and each row is bucketed
  against its own total so old 5-check rows still read correctly.
- **A refusal league table** at `/api/refusals`: every filter that holds a
  signal, how many setups it held, and what the shadow book made of the ones it
  priced. A guard that refuses winners is visible now.
- **The spread is sampled, not assumed.** Every quote carrying a bid and an ask
  is recorded per market and UTC hour (`spreadstats.json`, summarised on
  `/api/costs/breakeven`). The spread guard uses that hour's own median as its
  baseline once eight samples exist, so "wide" means wide for this hour rather
  than wide for the market. No sample, no baseline: the model is still used.
- **Losses are classified by path**, not only by features: never worked
  (<0.2R at its best), worked then lost (0.2–1R), or gave back a profit (1R+).
  The first is an entry problem and the third an exit problem; the feature
  buckets could not tell them apart.
- **Two projections are priced rather than asserted.** The partial at +1R on
  rows scored before it existed (`partial.projected`, exact under the stored
  path), and a 0.5R stop as a lower bound `(stops.halfRStop)`: only losers that
  never gave half an R back are counted, because the bars are gone for the rest.
- **Lateness is measured**: the move in R from the signal price to the close
  five and fifteen minutes later. Negative means price was already leaving and
  the fix is where the entry sits, not which zone was chosen.
- **Capacity and risk-adjusted R**: R per position-hour (an expiry ties a slot
  up for a day) and R per percent of account risked, because the broker's 0.01
  lot floor can turn "half a percent" into nearly one.
- **Markets rank by shrunk net R** (`totalR / (n + 10)`), so six trades at
  +0.36R cannot outrank forty at +0.10R on noise alone.
- **The execution policy has its own version** (`server/policy.js`), separate
  from `LAB_RULES_VERSION`: a filter change no longer looks like a rule change,
  and a rule change cannot hide behind an unchanged number. Both are reported
  with the journal.

### The pre-registered shadow ledger

`GET /api/experiments` (and the Journal tab) lists every candidate rule change
with its sample size and pass mark **fixed in source before its data arrived**
(`server/shadowledger.js`). A candidate has three answers and no fourth:
`pending` (sample not there), `promote` (reached `n` and cleared its bar), or
`retire` (reached `n` and did not). With five refusals and three exit
counterfactuals priced off the same ~50 closed trades, picking the best-looking
row afterwards is how a +0.04R/trade shadow edge gets promoted as a law. The
ledger makes that choice explicit instead.

### Stop geometry, replayed instead of bounded

`GET /api/replay/stops?multiple=0.5` walks the bars each closed signal actually
lived through with a stop at half the original width, and prices **both
directions**: losers rescued and winners destroyed (`server/replay.js`). The old
`stops.halfRStop` lower bound counted only the first half of that comparison.
Both arms are walked with the same ladder and the same position size, so the
pair differs in exactly one thing. `multiple` is the stop as a fraction of the
original risk and is accepted from 0.2 to 4: below 1 tests a tighter stop,
above 1 a wider one (`?multiple=2` is double the original risk, which is how a
volatility floor — stop at k × ATR, taken whichever is wider — is measured
before it is coded). A time cap (`holdMinutes`) and a zone-retest check (did
price come back to the level after a clean stop?) use the same walk.

Three arms decide what the alternative actually is, and they are not
interchangeable:

- **fixed-size** (default) — the position is unchanged, so a stop at 2× the
  original risk risks 2R when it is hit. This is what a wider stop costs if
  nothing else moves, and on a sample that never went anywhere it is arithmetic
  rather than evidence.
- **`fixedRisk=1`** — the size is scaled by 1/m so a stop-out is still −1R. The
  target price does not move, so the same target now pays 2/m R. That is the
  payoff a floor has to be judged on. Add `targetMultiple=k` to re-place the
  target at k × the new width, which is the only way to ask "wider stop, same
  payoff".
- **`fill=zone-edge`** — the entry-geometry arm: a resting limit at the near
  zone edge, filled only if the bars show that edge trading, with the original
  stop and target. Same size, so a stop-out from the better fill costs less than
  1R and the target pays more. A limit the market never reached is reported as
  `no-fill` and priced as no trade, never as a zero.

Cost is charged per arm, against each arm's own R: a wider stop spreads the same
spread over more price distance and a smaller position pays less of it in money,
so `deltaNetR` and `deltaGrossR` are now different numbers by design. `slipR`
charges the alternative arm (never the trade that actually happened) for a fill
it would not get exactly at the level.

Two filters decide which closed rows are priced, and both apply **before** the
limit: `symbol=XAUUSD` prices every closed trade in that market, and
`neverWorked=1` keeps only the rows whose best excursion stayed under 0.2R — the
stop-outs that never went anywhere, which is the sample a volatility floor is
meant to rescue. Rows with no recorded excursion are counted as `missingMfe` and
left out, never treated as zeroes. The bar range is chosen from the age of the
oldest selected trade (5d up to 1y, capped per interval at what the feeds can
serve), so `?symbol=XAUUSD&neverWorked=1&multiple=2` measures the floor on the
whole history of that market instead of the last 40 rows. `counts` in the
response reports closed / afterSymbol / matched / selected / missingMfe / worked,
and `barsRange` says which history the answer was measured on.

### Why the never-worked trades never worked

`GET /api/replay/census` (same `symbol` / `neverWorked` / `limit` filters, same
bars) measures the population instead of pricing an alternative. Every closed row
is placed in buckets by:

- **stop width in ATR units** — under 1 ATR is inside ordinary noise;
- **pay-up from the zone edge** — how much of the original risk the fill gave
  away, which is the entry-geometry question;
- **stop against the zone's own height** — under half the level's band means the
  stop sits inside the structure it is meant to prove wrong;
- **drift in the first five minutes** — chased, flat, or with the trade;
- **time to stop** (a hazard curve over the losing rows only), and
- **whether price came back to the level within `retestWindowMinutes`** after a
  clean stop.

Each bucket carries `n`, the never-worked share, a binomial `sePp` and a `thin`
flag under 8 rows, so a three-trade bucket cannot read as a finding. `coverage`
reports, per market, whether the bars actually start before the oldest trade — a
partial replay is a missing measurement, not a zero. The four readings that would
justify a change (stop floor, pay-up, placement, retest share) are pre-registered
in `shadowledger.strataReport()`, each with the cell size and gap it must reach
before it may say anything.

### The break-even pair

`exit.breakeven` is paired like the trail already was: the same path with the
stop left below entry until 1.5R instead of jumping to break-even at 1R. The
trail's own pair (0.00R over 64 trades) says the trail does nothing; only this
pair says what the rule that closed 29 trades at zero was worth.

### Entry timing, hold time, and cost

- `exit.lateness.expectancy` splits net R by the 5-minute drift: chased
  (≤ −0.1R), flat, and with the trade. If the chased bucket is not negative,
  the entry-timing story is wrong and no chase filter is justified. The filter
  exists as `maxChaseR` (0 = off) and reads `signal.chaseR`, recorded on every
  row.
- `exit.holdCurve` buckets results by minutes held (under 30 to 8h+), so a
  decaying edge is visible as a curve rather than as one average. The executor
  already has `maxHoldHours: 24`; `maxHoldMinutes` (0 = off) can tighten it.
- `exit.cost.observedVsModel` compares an entry spread read from a live quote
  with the modelled one. A model or override spread is not an observation, so
  those rows are counted as modelled and left out of the comparison; until a
  live quote is recorded at entry the check reports n=0 rather than a ratio of
  1.0. Ratio above 1 means the book was charged less than the model would;
  below 1 means net R is optimistic. `minEdgeCostMultiple` (0 = off) refuses a
  target that sits inside N× the round-trip cost.
- `byUsdExposure` and `maxCorrelatedRiskPct` (0 = off) treat long EURUSD, short
  USDJPY and long XAUUSD as one short-dollar bet. The two-slot limit counts
  positions; this counts what they add up to.
- `news` joins every closed trade to the high-impact calendar within ±15
  minutes of entry or exit. A join, not a filter — if losses do not cluster,
  the hypothesis dies without a rule.
- `gatePower` reports σ, the standard error at 100 trades, and the trade count a
  +0.08R result would need to reach t=2. **It changes nothing about the gate**:
  the 100-trade bar, +0.08R and 2-of-3 folds are exactly what they were. It
  exists so the gate is not read as a merit verdict when it is a sample-size
  problem.

Every new guard here defaults to off (0). They are measurements until the
ledger says otherwise.

## Important limits

- **The server does the watching, not the browser.** Alerts and Discord
  messages keep coming while the page is closed, but only while the server
  process is alive. A real 24/5 watcher still needs a machine or server that
  stays switched on.
- **Alerts are a prompt to look, not a signal to trade.** They tell you price is
  near a level you already drew. The decision, the stop and the size are yours.
- **Demo prices are random.** They exist so the app is usable before you add a
  key, not to represent a real market.
- **News feeds can lag or miss events.** Treat the calendar as a second opinion,
  not the only one. The calendar host also rate-limits datacenter IPs, so the
  app falls back to a reader for the same JSON, keeps the last good calendar on
  disk (`newscalendar.json`, reused for up to 36 hours) and slows retries to five
  minutes after a failure. A week-old file is still the right week's events; an
  empty one means the app would be blind to news risk entirely.

## Files

| File | Purpose |
| --- | --- |
| `server/index.js` | HTTP server and API routes |
| `server/market.js` | Price provider adapter (demo / Twelve Data) |
| `server/zones.js` | Zone validation, proximity logic, alert state |
| `server/news.js` | Economic calendar and headline fetching |
| `public/index.html` | The dashboard |
| `zones.json` | Your zones (created/updated by the app) |
| `alerts.json` | Alert history (capped at 200) |
| `analyzer.py` | Trade journal analysis |
| `analyze.py` | Journal CLI |
| `trade_logger.py` | Journal CLI logger |
