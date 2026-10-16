// Shape of public/data/events/<TICKER>-<DATE>.json, as written by
// scripts/fetch_event.py for one FINALIZED (resolved) earnings report.

export interface EventData {
  ticker: string;
  reportDate: string;
  consensusEps: number | null;
  beat: boolean;
  title: string;
  slug: string;
  fetchedAt: string;
  polymarket: {
    ok: true;
    priceHistory: { t: number; p: number }[];
    trades: Record<string, unknown>[];
    rawContract: Record<string, unknown>;
  };
  kalshi:
    | { ok: false; reason: string }
    | {
        ok: true;
        eventTicker: string;
        marketCount: number;
        candles: KalshiCandle[];
        trades: Record<string, unknown>[];
        rawContract: Record<string, unknown>;
      };
  marketlens:
    | { ok: false; reason: string }
    | { ok: true; market: Record<string, unknown>; orderbookHistory: unknown };
}

export interface KalshiCandle {
  end_period_ts: number;
  price: { close: string | null };
  yes_bid: { close: string };
  yes_ask: { close: string };
  volume: string;
}
