// Shapes of public/data/contracts/ (git-ignored), written by scripts/contract_store.py via
// scripts/fetch_contracts.py (Polymarket) and scripts/fetch_kalshi_contracts.py (Kalshi).
// Keep in sync with REQUIRED and the chunk columns documented in contract_store.py.

export type Venue = "polymarket" | "kalshi";
export type ContractKind = "eps-beat" | "kpi" | "mention" | "other";

/** One stored UTC day of minute data. complete = the day had ended before we fetched it. */
export interface DayInfo { date: string; n: number; first: number | null; last: number | null; complete: boolean }

/** One row of index.json: everything in meta.json except the long fields. */
export interface ContractSummary {
  venue: Venue;
  id: string;
  url: string | null;
  series: string;
  seriesTitle: string;
  ticker: string;
  kind: ContractKind;
  eventId: string;
  eventTitle: string;
  title: string;
  reportDate: string | null;
  strike: number | null;
  strikeLabel: string | null;
  status: "open" | "closed" | "resolved";
  outcome: "yes" | "no" | null;
  createdAt: string | null;
  openTime: string | null;
  closeTime: string | null;
  volume: number | null;
  volumeUnit: "usd" | "contracts";
  liquidity: number | null;
  lastPrice: number | null;
  resolutionSource: string | null;
  fetchedAt: string;
  nPoints: number;
  firstT: number | null;
  lastT: number | null;
  /**
   * Trade tape totals. Polymarket's `volume` equals `shares` (taker shares traded), not dollars;
   * notionalUsd = sum of price x size = dollars actually paid. truncated = the API's offset cap cut the tape.
   */
  trades: { n: number; shares?: number; notionalUsd?: number; takerOnly?: boolean; truncated?: boolean; fetchedAt?: string } | null;
  /** Kalshi only: which field reportDate was derived from, and any anomaly worth showing. */
  reportDateSource?: string;
  reportDateNote?: string | null;
}

export interface ContractMeta extends ContractSummary {
  rules: string;
  days: DayInfo[];
}

/** One minute. p = Yes price 0-1 (null = no price that minute). Kalshi also has the best bid/ask. */
export interface Minute { t: number; p: number | null; bid?: number | null; ask?: number | null; vol?: number | null; oi?: number | null }

export interface Trade { t: number; price: number; size: number; side: string; outcome: string; tx: string | null }

const dir = (venue: Venue, id: string) => `/data/contracts/${venue}/${encodeURIComponent(id)}`;
const cache = new Map<string, Promise<unknown>>();

function getJson<T>(url: string): Promise<T> {
  if (!cache.has(url)) {
    const p = fetch(url).then((r) => (r.ok ? r.json() : Promise.reject(new Error(`${url}: HTTP ${r.status}`))));
    p.catch(() => cache.delete(url)); // let a later call retry
    cache.set(url, p);
  }
  return cache.get(url) as Promise<T>;
}

/** null when no fetch script has been run yet. */
export const loadIndex = () => getJson<ContractSummary[]>("/data/contracts/index.json").catch(() => null);
export const loadMeta = (venue: Venue, id: string) => getJson<ContractMeta>(`${dir(venue, id)}/meta.json`);

/** Columnar arrays -> rows. */
function rowsOf<T>(cols: Record<string, unknown[]>): T[] {
  const keys = Object.keys(cols), n = cols.t?.length ?? 0;
  return Array.from({ length: n }, (_, i) => Object.fromEntries(keys.map((k) => [k, cols[k][i]])) as T);
}

/** Minute rows for the stored days that overlap [from, to] (whole history if omitted), ascending by t. */
export async function loadMinutes(meta: ContractMeta, from = -Infinity, to = Infinity): Promise<Minute[]> {
  const days = meta.days.filter((d) => d.n > 0 && d.last! >= from && d.first! <= to);
  const chunks = await Promise.all(days.map((d) => getJson<Record<string, unknown[]>>(`${dir(meta.venue, meta.id)}/1m/${d.date}.json`)));
  return chunks.flatMap((c) => rowsOf<Minute>(c)).filter((m) => m.t >= from && m.t <= to);
}

export async function loadTrades(meta: ContractSummary): Promise<Trade[]> {
  if (!meta.trades?.n) return [];
  return rowsOf<Trade>(await getJson<Record<string, unknown[]>>(`${dir(meta.venue, meta.id)}/trades.json`));
}

/**
 * Which results a report date most likely covers, assuming the fiscal year is the calendar year
 * (true for HOOD; not for e.g. NVDA or AAPL). A release in Jan-Mar covers Q4 of the year before.
 */
export function periodGuess(reportDate: string | null): string | null {
  if (!reportDate) return null;
  const y = +reportDate.slice(0, 4), m = +reportDate.slice(5, 7);
  const q = Math.floor((m - 1) / 3); // 0 = Jan-Mar release
  return q === 0 ? `Q4 ${y - 1}` : `Q${q} ${y}`;
}
