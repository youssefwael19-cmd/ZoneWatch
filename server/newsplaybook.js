/**
 * News playbook: two pre-written cases for a big data release.
 *
 * Before CPI, NFP or FOMC (and the close PCE inflation release), the app writes
 * both sides in advance: what happens if the release beats the forecast, and
 * what happens if it misses. Each case names what to watch, the level that
 * matters, and the paper trade plan. No model call is needed, so it costs
 * nothing to run. It is a preparation aid, not financial advice.
 */

const RELEASES = [
  {
    key: "cpi",
    label: "CPI / inflation",
    test: /\b(cpi|consumer price|pce|inflation)\b/i,
    watch: [
      "Actual vs forecast, then the monthly core figure.",
      "Shelter and services inflation: the sticky part the Fed watches.",
      "US 2-year yield and the dollar: both should move the same way as the surprise.",
    ],
    beat: {
      read: "Hotter inflation: yields and the dollar rise, gold and growth stocks face pressure.",
      trade: "Look for a short only after a 15m close below support. Do not chase the first spike.",
    },
    miss: {
      read: "Cooler inflation: yields and the dollar fall, gold and growth stocks get support.",
      trade: "Look for a long only after a 15m close above resistance. Do not chase the first spike.",
    },
  },
  {
    key: "nfp",
    label: "NFP / jobs",
    test: /\b(non-?farm|nfp|payrolls|employment change)\b/i,
    watch: [
      "Actual payrolls vs forecast, plus the previous two months' revisions.",
      "Unemployment rate and average hourly earnings.",
      "Whether yields and the dollar confirm the jobs surprise.",
    ],
    beat: {
      read: "Stronger jobs: yields and the dollar rise, gold and growth stocks face pressure.",
      trade: "Look for a short only after a 15m close below support. Do not chase the first spike.",
    },
    miss: {
      read: "Weaker jobs: yields and the dollar fall, gold and growth stocks get support.",
      trade: "Look for a long only after a 15m close above resistance. Do not chase the first spike.",
    },
  },
  {
    key: "fomc",
    label: "FOMC / Fed",
    test: /\b(fomc|federal funds|fed interest|rate decision|federal reserve)\b/i,
    watch: [
      "The rate decision vs what the market priced.",
      "The statement wording and the dot plot or projections.",
      "The press conference tone, then the 2-year yield and the dollar.",
    ],
    beat: {
      read: "More hawkish than expected: yields and the dollar rise, gold and growth stocks face pressure.",
      trade: "Look for a short only after a 15m close below support. Do not chase the first spike.",
    },
    miss: {
      read: "More dovish than expected: yields and the dollar fall, gold and growth stocks get support.",
      trade: "Look for a long only after a 15m close above resistance. Do not chase the first spike.",
    },
  },
];

const fmt = (value) => (Number.isFinite(Number(value)) ? Number(value).toFixed(2) : "—");

function levelsForGold({ price, zones }) {
  const gold = Number(price);
  if (!Number.isFinite(gold)) {
    return {
      support: null,
      resistance: null,
      text: "Gold price is not available yet, so no level can be named.",
    };
  }
  const goldZones = (zones || []).filter((z) => z && z.symbol === "XAUUSD");
  const below = goldZones
    .filter((z) => Number(z.high) < gold)
    .sort((a, b) => Number(b.high) - Number(a.high))[0];
  const above = goldZones
    .filter((z) => Number(z.low) > gold)
    .sort((a, b) => Number(a.low) - Number(b.low))[0];
  const support = below
    ? Number(below.low)
    : Math.floor(gold / 10) * 10;
  const resistance = above
    ? Number(above.high)
    : Math.ceil(gold / 10) * 10;
  const supportWhy = below
    ? `nearest demand zone ${fmt(below.low)}–${fmt(below.high)}`
    : "nearest round level below";
  const resistanceWhy = above
    ? `nearest supply zone ${fmt(above.low)}–${fmt(above.high)}`
    : "nearest round level above";
  const buffer = Math.max(1, Number((gold * 0.0015).toFixed(2)));
  return {
    support: Number(fmt(support)),
    resistance: Number(fmt(resistance)),
    supportWhy,
    resistanceWhy,
    text: `XAUUSD support ${fmt(support)} (${supportWhy}) and resistance ${fmt(resistance)} (${resistanceWhy}).`,
    beatTrade: `Short XAUUSD only after a 15m close below ${fmt(support)}; stop ${fmt(support + buffer)}; first target ${fmt(support - buffer)}. A close back above ${fmt(support)} cancels the idea.`,
    missTrade: `Long XAUUSD only after a 15m close above ${fmt(resistance)}; stop ${fmt(resistance - buffer)}; first target ${fmt(resistance + buffer)}. A close back below ${fmt(resistance)} cancels the idea.`,
    buffer,
  };
}

/**
 * Build a playbook for each big release in the calendar.
 *
 * @param {{events?: Array, price?: number, zones?: Array, now?: number}} input
 */
function buildPlaybooks({ events = [], price = null, zones = [], now = Date.now() } = {}) {
  const at = Number(now) || Date.now();
  const levels = levelsForGold({ price, zones });
  const out = [];
  for (const event of events) {
    if (!event || !event.title || !event.date) continue;
    const when = new Date(event.date).getTime();
    if (!Number.isFinite(when)) continue;
    // Keep upcoming releases and the ones that released in the last day.
    if (when < at - 24 * 60 * 60 * 1000) continue;
    const template = RELEASES.find((r) => r.test.test(String(event.title)));
    if (!template) continue;
    const forecast = event.forecast || "not published";
    const previous = event.previous || "not published";
    const minutesUntil = Math.round((when - at) / 60000);
    out.push({
      key: template.key,
      label: template.label,
      title: event.title,
      country: event.country || "USD",
      date: event.date,
      forecast,
      previous,
      minutesUntil,
      watch: template.watch,
      level: levels.text,
      levels: {
        support: levels.support,
        resistance: levels.resistance,
        supportWhy: levels.supportWhy || null,
        resistanceWhy: levels.resistanceWhy || null,
      },
      cases: {
        beat: {
          title: `If ${event.title} beats forecast (${forecast})`,
          read: template.beat.read,
          whatToWatch: template.watch,
          level: levels.resistance != null
            ? `Resistance ${fmt(levels.resistance)}; support ${fmt(levels.support)}.`
            : levels.text,
          trade: template.key === "cpi" || template.key === "nfp" || template.key === "fomc"
            ? levels.beatTrade
            : template.beat.trade,
        },
        miss: {
          title: `If ${event.title} misses forecast (${forecast})`,
          read: template.miss.read,
          whatToWatch: template.watch,
          level: levels.support != null
            ? `Support ${fmt(levels.support)}; resistance ${fmt(levels.resistance)}.`
            : levels.text,
          trade: template.key === "cpi" || template.key === "nfp" || template.key === "fomc"
            ? levels.missTrade
            : template.miss.trade,
        },
      },
      disclaimer:
        "Preparation only, not financial advice. The app trades paper money. Wait for the release, then let price confirm at the level.",
    });
  }
  return out.sort((a, b) => new Date(a.date) - new Date(b.date));
}

module.exports = { buildPlaybooks, RELEASES };
