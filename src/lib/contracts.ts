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

import { parquetReadObjects } from "hyparquet";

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

/** Minute rows in [from, to] (whole history if omitted), ascending by t, from the contract's prices.parquet. */
export async function loadMinutes(meta: ContractMeta, from = -Infinity, to = Infinity): Promise<Minute[]> {
  if (!meta.nPoints) return [];
  const url = `${dir(meta.venue, meta.id)}/prices.parquet?v=${meta.lastT}`; // lastT busts the cache after a re-fetch
  const file = await fetch(url).then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(`${url}: HTTP ${r.status}`))));
  const rows = (await parquetReadObjects({ file })) as unknown as Minute[];
  return rows.filter((m) => m.t >= from && m.t <= to);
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
