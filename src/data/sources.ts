// Every Polymarket + Kalshi data source the team is evaluating.
//
// HOW TO EDIT: add or change an entry below; the table, timeline, planner and
// scores all derive from these fields. Keep `verification` honest:
//   "verified"      = we pulled real data from it ourselves (put the date + proof links in findings.ts)
//   "team-research" = from vendor docs / pricing pages, not yet tested by us
//   "to-verify"     = claimed somewhere, still unconfirmed

export type Venue = "Polymarket" | "Kalshi";
export type Tier = "free" | "paid";
export type Verification = "verified" | "team-research" | "to-verify";

/** Finest resolution you can get a price at, in seconds. 0 = per-trade/ms. null = must derive from trades. */
export type Granularity = { seconds: number | null; label: string };

/** Historical bid/ask (top of book). */
export type TopOfBook = "minute" | "sub-minute" | "hourly" | "live-only" | "none" | "unknown";
/** Historical full depth (L2 ladder). */
export type Depth = "full-L2" | "hourly-L2" | "live-only" | "none" | "unknown";

export interface Source {
  id: string;
  name: string;
  venue: Venue;
  /** Also covers these venues (cross-venue vendors). */
  alsoCovers?: Venue[];
  tier: Tier;
  /** Official docs/site. Only fill in links you have checked. */
  url?: string;
  formats: string[];
  /** How you get data out. */
  access: ("REST API" | "Python SDK" | "SQL" | "Bulk download" | "WebSocket" | "No-code UI")[];
  /** ISO date the usable history starts; null = not disclosed. */
  historyStart: string | null;
  /** ISO date the history ends; null = live / ongoing. */
  historyEnd: string | null;
  historyNote?: string;
  price: Granularity;
  trades: boolean;
  topOfBook: TopOfBook;
  depth: Depth;
  /** Cheapest plan that covers our use, USD per month. 0 = free. */
  costMonthly: number;
  plan: string;
  /** Other plans worth knowing about. */
  otherPlans?: string;
  pros: string[];
  cons: string[];
  verification: Verification;
  verifiedOn?: string;
}

export const AS_OF = "2026-10-16";

export const SOURCES: Source[] = [
  // ───────────────────────────── POLYMARKET ─────────────────────────────
  {
    id: "pm-official",
    name: "Polymarket official API",
    venue: "Polymarket",
    tier: "free",
    url: "https://docs.polymarket.com",
    formats: ["JSON"],
    access: ["REST API"],
    historyStart: "2025-09-17",
    historyEnd: null,
    historyNote:
      "Earnings-beat markets start Sep 2025 (~1,360 resolved by Oct 2026). 1-min prices work months back if you query day-sized startTs/endTs windows.",
    price: { seconds: 60, label: "1 min" },
    trades: true,
    topOfBook: "live-only",
    depth: "live-only",
    costMonthly: 0,
    plan: "Free public endpoints (Gamma, CLOB, Data API)",
    pros: [
      "First-party source of truth: contract text, EPS consensus, GAAP vs non-GAAP, resolution",
      "1-min price history going back months (windowed /prices-history)",
      "Full trade tape: side, outcome, size, price, tx hash",
      "No account or key needed",
    ],
    cons: [
      "No historical bid/ask or depth (current book only)",
      "interval=max returns only a short hourly slice, so you must page by day",
      "Rate-limited; no SLA",
    ],
    verification: "verified",
    verifiedOn: "2026-10-11",
  },
  {
    id: "pm-polymarketdata",
    name: "PolymarketData",
    venue: "Polymarket",
    tier: "paid",
    url: "https://www.polymarketdata.co/pricing",
    formats: ["SQL", "Parquet", "CSV"],
    access: ["REST API", "Python SDK", "SQL"],
    historyStart: "2025-08-01",
    historyEnd: null,
    historyNote: "Earlier history requires Enterprise.",
    price: { seconds: 60, label: "1 min" },
    trades: false,
    topOfBook: "minute",
    depth: "full-L2",
    costMonthly: 360,
    plan: "Ultra: unlimited history since Aug 2025, 1-min + L2 books, 2,000 req/min",
    otherPlans: "$270/mo billed yearly. Trader/Pro lookback capped at 1-3 months.",
    pros: [
      "Covers both priorities: price at a given time + spreads/depth",
      "REST API + Python SDK, Parquet/SQL delivery",
      "~5 earnings cycles of L2 history",
    ],
    cons: [
      "Priciest self-serve option",
      "No trade-level endpoint documented",
      "Cheaper tiers have 1-3 month lookback",
    ],
    verification: "team-research",
  },
  {
    id: "pm-lychee",
    name: "Lychee Data (Polymarket)",
    venue: "Polymarket",
    alsoCovers: ["Kalshi"],
    tier: "paid",
    url: "https://lycheedata.com/",
    formats: ["CSV", "XLSX", "JSON"],
    access: ["No-code UI"],
    historyStart: null,
    historyEnd: null,
    historyNote: "History depth and Polymarket granularity not disclosed.",
    price: { seconds: null, label: "Not disclosed" },
    trades: true,
    topOfBook: "unknown",
    depth: "none",
    costMonthly: 79.99,
    plan: "Elite: highest rows per historical pull",
    otherPlans: "Pro $39.99/mo (500k rows per pull)",
    pros: ["Cheapest paid option", "Kalshi + Polymarket in one place", "No-code charts/backtests"],
    cons: [
      "No documented API/SDK, so hard to pipe into Parquet",
      "No order book / spread data advertised",
      "Rows capped per pull",
    ],
    verification: "team-research",
  },
  {
    id: "pm-dune",
    name: "Dune (Polymarket)",
    venue: "Polymarket",
    tier: "paid",
    url: "https://dune.com",
    formats: ["SQL", "CSV", "JSON"],
    access: ["SQL", "REST API"],
    historyStart: "2022-11-01",
    historyEnd: null,
    historyNote: "Every on-chain fill since the CLOB launch.",
    price: { seconds: 3600, label: "1 hour (curated); per-fill from trades" },
    trades: true,
    topOfBook: "none",
    depth: "none",
    costMonthly: 349,
    plan: "Plus: 25,000 credits/mo (~12.5 GB exported)",
    otherPlans: "15% off yearly",
    pros: [
      "Every on-chain fill + hourly OHLCV + open interest",
      "SQL joins to market metadata/resolutions make filtering easy",
    ],
    cons: [
      "No order book or bid/ask (CLOB orders are off-chain)",
      "Curated prices hourly, not minute",
      "Credit-metered exports get expensive; internal-use license",
      "Queries run on Dune's servers, so keep client data out of them",
    ],
    verification: "team-research",
  },
  {
    id: "pm-marketlens",
    name: "Marketlens",
    venue: "Polymarket",
    tier: "paid",
    url: "https://marketlens.trade/",
    formats: ["Parquet", "JSON"],
    access: ["REST API", "Python SDK", "Bulk download"],
    historyStart: "2026-03-01",
    historyEnd: null,
    historyNote: "Free tier only goes back 1 week.",
    price: { seconds: 0, label: "Every price change (ms)" },
    trades: true,
    topOfBook: "sub-minute",
    depth: "full-L2",
    costMonthly: 199,
    plan: "Scale: 50B rows/mo, full archive since Mar 2026, 10,800 req/min",
    otherPlans: "Pro $39/mo (5B rows/mo)",
    pros: [
      "L2 snapshots ~every 60s + every price change, so the book can be rebuilt at any instant",
      "Trade prints + OHLCV; pandas helpers",
      "Best fit for spreads / order flow",
    ],
    cons: [
      "Archive only starts Mar 2026 (~2 earnings cycles)",
      "Young vendor",
      "No SQL delivery",
    ],
    verification: "verified",
    verifiedOn: "2026-10-16",
  },
  {
    id: "pm-huggingface",
    name: "HuggingFace on-chain fills",
    venue: "Polymarket",
    tier: "free",
    formats: ["Parquet"],
    access: ["Bulk download"],
    historyStart: "2022-11-01",
    historyEnd: "2026-10-04",
    historyNote: "~6.6B records / 279 GB; refreshed periodically.",
    price: { seconds: null, label: "Derive from last trade" },
    trades: true,
    topOfBook: "none",
    depth: "none",
    costMonthly: 0,
    plan: "Free, MIT license",
    pros: [
      "Longest history; trades pre-joined to market metadata",
      "Good backup if the official trade endpoint caps paging",
    ],
    cons: [
      "Trades only, so no spreads",
      "Price at a time is stale in illiquid contracts",
      "279 GB download; third-party, no SLA",
    ],
    verification: "team-research",
  },
  {
    id: "pm-becker",
    name: "Jon Becker dataset (Polymarket)",
    venue: "Polymarket",
    alsoCovers: ["Kalshi"],
    tier: "free",
    formats: ["Parquet"],
    access: ["Bulk download"],
    historyStart: null,
    historyEnd: null,
    historyNote: "Date range and refresh cadence not documented. ~36 GiB compressed (both venues).",
    price: { seconds: null, label: "Derive from last trade" },
    trades: true,
    topOfBook: "none",
    depth: "none",
    costMonthly: 0,
    plan: "Free, MIT license",
    pros: ["Ready for pandas/DuckDB", "Bundled indexer to pull fresh data"],
    cons: ["Trades only", "No SLA, undocumented range"],
    verification: "team-research",
  },

  // ─────────────────────────────── KALSHI ───────────────────────────────
  {
    id: "k-official",
    name: "Kalshi official API",
    venue: "Kalshi",
    tier: "free",
    url: "https://docs.kalshi.com",
    formats: ["JSON"],
    access: ["REST API"],
    historyStart: "2021-07-01",
    historyEnd: null,
    historyNote:
      "Markets settled before the /historical/cutoff (Aug 12, 2026 at last check) live on /historical/* endpoints; regular endpoints return empty for them.",
    price: { seconds: 60, label: "1 min candles" },
    trades: true,
    topOfBook: "minute",
    depth: "live-only",
    costMonthly: 0,
    plan: "Free public market-data endpoints",
    pros: [
      "First-party; settled markets back to 2021",
      "1-min candles include yes_bid / yes_ask OHLC, so historical top-of-book spreads are free",
      "Trade tape with taker side",
    ],
    cons: [
      "No historical depth (live book only)",
      "Two endpoint sets (live vs historical) to stitch",
      "Cursor pagination + rate limits make bulk pulls slow",
    ],
    verification: "verified",
    verifiedOn: "2026-10-11",
  },
  {
    id: "k-lychee",
    name: "Lychee Data (Kalshi)",
    venue: "Kalshi",
    alsoCovers: ["Polymarket"],
    tier: "paid",
    url: "https://lycheedata.com/",
    formats: ["CSV", "XLSX", "JSON"],
    access: ["No-code UI"],
    historyStart: "2021-07-01",
    historyEnd: null,
    historyNote: "Orderbook data only 'where available'; snapshot frequency not disclosed.",
    price: { seconds: null, label: "Trades (no candles)" },
    trades: true,
    topOfBook: "unknown",
    depth: "unknown",
    costMonthly: 79.99,
    plan: "Elite: highest rows per historical pull",
    otherPlans: "Pro $39.99/mo (500k rows), Basic $19.99/mo (12.5k rows)",
    pros: [
      "Full Kalshi history since 2021",
      "Trades + orderbook history + metadata in one place",
      "Cheapest paid option",
    ],
    cons: ["No API/SDK yet", "Orderbook coverage unclear", "No historical candlesticks"],
    verification: "team-research",
  },
  {
    id: "k-dune",
    name: "Dune (Kalshi)",
    venue: "Kalshi",
    tier: "paid",
    url: "https://dune.com",
    formats: ["SQL", "CSV", "JSON"],
    access: ["SQL", "REST API"],
    historyStart: null,
    historyEnd: null,
    historyNote: "Official Kalshi partner data; history start not documented; refreshed ~hourly.",
    price: { seconds: 3600, label: "1 hour (curated); per-fill from trades" },
    trades: true,
    topOfBook: "none",
    depth: "none",
    costMonthly: 349,
    plan: "Plus: 25,000 credits/mo (~12.5 GB exported)",
    otherPlans: "15% off yearly",
    pros: [
      "Every fill with P(Yes), notional and fees",
      "SQL joins to market_details (series, strike, rules)",
    ],
    cons: [
      "No orderbook / spread tables",
      "Hourly curated prices",
      "Credit-metered exports; runs on Dune's servers",
    ],
    verification: "team-research",
  },
  {
    id: "k-predexon",
    name: "Predexon",
    venue: "Kalshi",
    alsoCovers: ["Polymarket"],
    tier: "paid",
    url: "https://dashboard.predexon.com/",
    formats: ["JSON"],
    access: ["REST API", "WebSocket"],
    historyStart: "2026-01-08",
    historyEnd: null,
    historyNote: "Kalshi book history starts 2026-01-08 (empty on 01-05, present 01-09). The REST orderbook-history endpoint is free on every plan; bulk tick Parquet is a separate $80/GiB product.",
    price: { seconds: 0, label: "ms book snapshots" },
    trades: true,
    topOfBook: "sub-minute",
    depth: "full-L2",
    costMonthly: 49,
    plan: "Dev: 1M req/mo, 20 req/s (orderbook history free on all plans)",
    otherPlans: "Pro $249/mo (5M req/mo, 100 req/s)",
    pros: [
      "Full bid/ask ladders + depth at ms timestamps",
      "Orderbook history free on all plans",
      "Unified Kalshi + Polymarket API",
    ],
    cons: [
      "Archive starts Jan 2026 (~3 cycles)",
      "Paginated JSON only (2,000 snapshots/call)",
      "Legacy endpoint rounds to whole cents",
      "Snapshots only when the book changes; no 'latest before time T' query, so you page forward",
    ],
    verification: "verified",
    verifiedOn: "2026-11-27",
  },
  {
    id: "k-convex",
    name: "Convex Lake",
    venue: "Kalshi",
    alsoCovers: ["Polymarket"],
    tier: "paid",
    url: "https://convexlake.com/",
    formats: ["JSON", "gzip batch"],
    access: ["REST API", "Bulk download"],
    historyStart: "2026-05-18",
    historyEnd: null,
    historyNote: "Kalshi orderbook archive starts May 18, 2026.",
    price: { seconds: 60, label: "Candles + trade prints" },
    trades: true,
    topOfBook: "sub-minute",
    depth: "full-L2",
    costMonthly: 79,
    plan: "Research: full history, 300 req/min",
    otherPlans: "Pro $125/mo (1,000 req/min), Institutional $850/mo",
    pros: [
      "Incremental L2 (snapshots + deltas) to rebuild spreads/depth",
      "Multiple venues under one schema",
      "No Kalshi account needed",
    ],
    cons: ["~1 earnings cycle of Kalshi book history", "Young vendor", "No SQL delivery"],
    verification: "team-research",
  },
  {
    id: "k-becker",
    name: "Jon Becker dataset (Kalshi)",
    venue: "Kalshi",
    alsoCovers: ["Polymarket"],
    tier: "free",
    formats: ["Parquet"],
    access: ["Bulk download"],
    historyStart: null,
    historyEnd: null,
    historyNote: "Date range not documented. ~36 GiB compressed (both venues).",
    price: { seconds: null, label: "Derive from last trade" },
    trades: true,
    topOfBook: "none",
    depth: "none",
    costMonthly: 0,
    plan: "Free, MIT license",
    pros: ["Pre-collected markets + trades for pandas/DuckDB", "Bundled indexer"],
    cons: ["Trades only", "No SLA"],
    verification: "team-research",
  },
  {
    id: "k-pmxt",
    name: "pmxt Archive",
    venue: "Kalshi",
    tier: "free",
    formats: ["Parquet"],
    access: ["Bulk download"],
    historyStart: "2026-02-01",
    historyEnd: null,
    historyNote: "Kalshi archive appears to start ~Feb 2026; updated hourly.",
    price: { seconds: 3600, label: "1 hour snapshots" },
    trades: true,
    topOfBook: "hourly",
    depth: "hourly-L2",
    costMonthly: 0,
    plan: "Free hourly Parquet dumps",
    pros: ["Only free source of historical depth found"],
    cons: [
      "Hourly is too coarse for intraday moves around releases",
      "No documented license or SLA",
    ],
    verification: "team-research",
  },
];
