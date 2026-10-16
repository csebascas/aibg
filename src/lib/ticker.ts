// Shape of public/data/tickers/<TICKER>.json, as written by scripts/fetch_ticker.py.
// Free sources (polymarket, kalshi) are always present. Paid ones are present
// only if their key was in .env when the script ran; otherwise `ok: false`.

export interface PolymarketTickerMarket {
  slug: string;
  title: string;
  reportDate: string | null;
  consensusEps: number | null;
  epsType: "GAAP" | "non-GAAP" | "unknown";
  volume: number;
  resolved: boolean;
  beat: boolean | null;
  lastPrice: number | null;
  conditionId: string | null;
}

export interface PriceHistory {
  slug: string;
  reportDate: string | null;
  yesToken: string;
  points: { t: number; p: number }[];
}

export interface TickerData {
  ticker: string;
  fetchedAt: string;
  polymarket: { ok: true; markets: PolymarketTickerMarket[]; rawContract: Record<string, unknown> | null };
  polymarketPriceHistory: PriceHistory | null;
  kalshi: { ok: true; series: Record<string, unknown>[]; events: Record<string, unknown>[]; rawContract: Record<string, unknown> | null };
  marketlens?: PaidResult;
  predexon?: PaidResult & { kalshi?: unknown; polymarket?: unknown };
  polymarketdata?: PaidResult;
  convexlake?: PaidResult;
}

export type PaidResult =
  | { ok: false; reason: string }
  | { ok: true; [key: string]: unknown };
