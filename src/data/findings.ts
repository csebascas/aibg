// Things we verified by pulling real data. Each has a link anyone can open.
// Open a link in a browser: it shows raw JSON. `t` = unix seconds (UTC), `p` = Yes price (0.92 = 92%).

export interface Finding {
  id: string;
  venue: "Polymarket" | "Kalshi" | "Both";
  title: string;
  detail: string;
  /** Overturns something in the original vendor table. */
  correction?: boolean;
  checkedOn: string;
  links: { label: string; url: string }[];
}

const META_YES =
  "12065275340618380305907044540464051110268286097372289351084489826217285982504";

export const FINDINGS: Finding[] = [
  {
    id: "pm-1min-history",
    venue: "Polymarket",
    title: "1-minute prices go back months, not one week",
    detail:
      "The 'last week only' limit comes from asking for interval=max. Asking for one day at a time with startTs/endTs returns ~1 point per minute for markets from April 2026. META on Apr 20 has ~1,350 points and 13 distinct prices; on report day it jumps 0.921 to 0.979 within two minutes of 20:00 UTC.",
    correction: true,
    checkedOn: "2026-10-11",
    links: [
      {
        label: "META report day, 1-min (Apr 29, 2026)",
        url: `https://clob.polymarket.com/prices-history?market=${META_YES}&startTs=1777420800&endTs=1777507200&fidelity=1`,
      },
      {
        label: "META quiet mid-contract day (Apr 20, 2026)",
        url: `https://clob.polymarket.com/prices-history?market=${META_YES}&startTs=1776643200&endTs=1776729600&fidelity=1`,
      },
      {
        label: "The old way: interval=max gives a short hourly slice (PEP)",
        url: "https://clob.polymarket.com/prices-history?market=57842727562191297045594520427971616103543914457926464231837368334572277724885&interval=max&fidelity=60",
      },
    ],
  },
  {
    id: "pm-contracts",
    venue: "Polymarket",
    title: "Contracts match polymarket.com/earnings, ~1,360 resolved since Sep 2025",
    detail:
      "Every earnings market is 'Will X beat quarterly earnings?' with the consensus EPS in the slug (pep-...-2pt32 = $2.32). The API's Earnings tag (1013) keeps resolved markets that have dropped off the calendar page. Offset 1,350 is already early Oct 2026.",
    checkedOn: "2026-10-11",
    links: [
      { label: "Earnings calendar", url: "https://polymarket.com/earnings" },
      {
        label: "META contract details + resolution",
        url: "https://gamma-api.polymarket.com/events?slug=meta-quarterly-earnings-gaap-eps-04-29-2026-6pt62",
      },
      {
        label: "Oldest earnings markets (Sep 2025)",
        url: "https://gamma-api.polymarket.com/events?tag_id=1013&closed=true&limit=20&order=endDate&ascending=true",
      },
      {
        label: "Market #1,350+ (count check)",
        url: "https://gamma-api.polymarket.com/events?tag_id=1013&closed=true&limit=5&order=endDate&ascending=true&offset=1350",
      },
    ],
  },
  {
    id: "pm-trades",
    venue: "Polymarket",
    title: "Full trade tape is free, including old markets",
    detail:
      "data-api /trades returns side (BUY/SELL), outcome (Yes/No), size, price, timestamp and tx hash per fill. Gives order flow without a vendor.",
    checkedOn: "2026-10-11",
    links: [
      {
        label: "Every trade on the META contract",
        url: "https://data-api.polymarket.com/trades?market=0x9073d232735a32de5f1805b3e1205fafc67fe0551cdbf0a46894585a6af5bd39&limit=500&takerOnly=true",
      },
    ],
  },
  {
    id: "k-candles-bidask",
    venue: "Kalshi",
    title: "Kalshi 1-min candles include historical bid/ask",
    detail:
      "Each candlestick has yes_bid and yes_ask OHLC alongside price, so minute-level top-of-book spreads are free. The original table said Kalshi had no historical spreads.",
    correction: true,
    checkedOn: "2026-10-11",
    links: [
      {
        label: "META 'Llama' mention market, 1-min candles",
        url: "https://api.elections.kalshi.com/trade-api/v2/historical/markets/KXEARNINGSMENTIONMETA-26APR29-LLAM/candlesticks?start_ts=1777420800&end_ts=1777521600&period_interval=1",
      },
    ],
  },
  {
    id: "k-historical-split",
    venue: "Kalshi",
    title: "Old Kalshi markets live on /historical endpoints",
    detail:
      "Anything settled before the cutoff (Aug 12, 2026 at last check) returns empty on the normal endpoints. Use /historical/markets, /historical/trades and /historical/markets/{ticker}/candlesticks.",
    checkedOn: "2026-10-11",
    links: [
      { label: "Current cutoff", url: "https://api.elections.kalshi.com/trade-api/v2/historical/cutoff" },
      {
        label: "META Apr 29 call: 15 mention markets",
        url: "https://api.elections.kalshi.com/trade-api/v2/historical/markets?event_ticker=KXEARNINGSMENTIONMETA-26APR29&limit=40",
      },
      {
        label: "Trade tape with taker side",
        url: "https://api.elections.kalshi.com/trade-api/v2/historical/trades?ticker=KXEARNINGSMENTIONMETA-26APR29-LLAM&limit=100",
      },
    ],
  },
  {
    id: "k-no-eps",
    venue: "Kalshi",
    title: "Kalshi has no EPS beat/miss markets; its 'earnings' markets are call mentions",
    detail:
      "~134 'what will X say on the earnings call' series. For reported numbers, the Annual KPI ladders (e.g. Robinhood funded customers) are the closest match.",
    checkedOn: "2026-10-11",
    links: [
      { label: "Earnings-tagged series", url: "https://api.elections.kalshi.com/trade-api/v2/series?tags=Earnings" },
      {
        label: "Robinhood KPI ladders",
        url: "https://api.elections.kalshi.com/trade-api/v2/events?series_ticker=KXHOODA&with_nested_markets=true&limit=5",
      },
    ],
  },
  {
    id: "spreads-gap",
    venue: "Polymarket",
    title: "Only real gap in free Polymarket data: past spreads and depth",
    detail:
      "You get the current book only. Options: one month of PolymarketData (~$360, back to Aug 2025) or Marketlens (back to Mar 2026), estimate spreads from the trade tape, or record live books from now on.",
    checkedOn: "2026-10-11",
    links: [],
  },
];
