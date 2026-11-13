// The Kalshi contract index (step 0 of the outline): one row per Kalshi EVENT with the match key it was labelled with.
// Public data only (built by scripts/kalshi_index.py from the local contract store), so it is safe to fetch and to
// keep in public/data/contracts/match_index.json. The M Science rows are never sent to anything that builds it.

import { normalizeKey } from "./keys";

export interface IndexRow {
  eventTicker: string; marketTickers: string[];
  matchKey: string | null; ticker: string; metric: string | null; fiscalYear: number | null; fiscalQuarter: number | null;
  kalshiTitle: string; kalshiRulesText: string; kalshiMetricPhrase: string | null;
  /** ABOVE = "Above X" ladder (what our store really holds); RANGE = buckets (no example in our store yet, see distribution.ts). */
  strikeType: "ABOVE" | "RANGE"; strikes: number[]; // base units
  /** UTC start of the public report date; null when Kalshi metadata has no report date. */
  reportTs?: number | null;
  closeTs: number | null; settlementTs: number | null; settlementValue: number | null; // unix s
  labelSource: "PARSER" | "AI" | "MANUAL"; labelStatus: "UNLABELED" | "PROPOSED" | "APPROVED" | "REJECTED";
  reviewedBy: string | null; reviewedAt: string | null; definitionNote: string | null;
  /** Contract store keys, "kalshi/<market ticker>", one per strike market. */
  r2Paths: string[];
}
export interface MatchIndex { version: string; builtAt: string; rows: IndexRow[] }

export const LABEL_STATUSES = ["UNLABELED", "PROPOSED", "APPROVED", "REJECTED"] as const;

/** Public Kalshi event page, rather than the exchange API endpoint. */
export const kalshiEventUrl = (eventTicker: string) => {
  const series = eventTicker.split("-", 1)[0] ?? eventTicker;
  return `https://kalshi.com/markets/${encodeURIComponent(series.toLowerCase())}/${encodeURIComponent(eventTicker.toLowerCase())}`;
};

/** Light shape check of parsed JSON (the file is ours, but a stale or hand-edited one should fail loudly, not quietly mis-join). */
export function parseMatchIndex(json: unknown): MatchIndex {
  const o = json as Partial<MatchIndex> | null;
  if (!o || typeof o.version !== "string" || !Array.isArray(o.rows)) throw new Error("match_index.json: expected { version, builtAt, rows[] }.");
  o.rows.forEach((r, i) => {
    const bad = (what: string) => { throw new Error(`match_index.json row ${i}: ${what}.`); };
    if (typeof r.eventTicker !== "string" || !r.eventTicker) bad("eventTicker missing");
    if (!Array.isArray(r.marketTickers) || !Array.isArray(r.strikes) || !Array.isArray(r.r2Paths)) bad("marketTickers/strikes/r2Paths must be arrays");
    if (!(LABEL_STATUSES as readonly string[]).includes(r.labelStatus)) bad("labelStatus not recognised");
    if (r.strikeType !== "ABOVE" && r.strikeType !== "RANGE") bad("strikeType not recognised");
  });
  return o as MatchIndex;
}

/** Public file next to the contract store; null when `kalshi_index.py build` has not been run. */
export async function loadMatchIndex(url = "/data/contracts/match_index.json"): Promise<MatchIndex | null> {
  const r = await fetch(url).catch(() => null);
  return r && r.ok ? parseMatchIndex(await r.json()) : null;
}

/** Index rows grouped by NORMALIZED match key (exact join key). Unlabelled rows (matchKey null) are not in the map. */
export function groupByKey(index: MatchIndex): Map<string, IndexRow[]> {
  const m = new Map<string, IndexRow[]>();
  for (const r of index.rows) {
    if (!r.matchKey) continue;
    const k = normalizeKey(r.matchKey);
    const a = m.get(k);
    if (a) a.push(r); else m.set(k, [r]);
  }
  return m;
}
