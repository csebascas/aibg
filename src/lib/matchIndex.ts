// The Kalshi contract index (step 0 of the outline): one row per Kalshi EVENT with the match key it was labelled with.
// The loopback dev server reads the full local review index. Distribution builds copy a sanitized
// version with the metric labels and review status but without reviewer identities, timestamps or free-text notes.

import { loadApprovals, type SharedApproval } from "./approvals";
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
  /** Set on load: older Kalshi ladders say "236 million" but store 236. Strikes above are already multiplied by it. */
  strikeScale?: number;
}

const WORD_SCALE: Record<string, number> = { thousand: 1e3, million: 1e6, billion: 1e9, trillion: 1e12 };

/**
 * The factor Kalshi's own rules text puts on its strikes ("more than 236 million subscribers" with strike 236).
 * Only when a strike value is written right before the word, so a ladder already in base units is never touched.
 */
export function strikeScaleOf(rulesText: string, strikes: number[]): number {
  if (!strikes.length || Math.max(...strikes.map(Math.abs)) >= 1e5) return 1;
  for (const m of rulesText.matchAll(/(-?\d[\d,]*(?:\.\d+)?)\s*(thousand|million|billion|trillion)\b/gi)) {
    const v = Number(m[1].replace(/,/g, ""));
    if (strikes.some((s) => Math.abs(s - v) <= 1e-9 + 0.001 * Math.abs(s))) return WORD_SCALE[m[2].toLowerCase()];
  }
  return 1;
}

/** A strike market's strike in base units: its own meta strike times the event's scale, else the index strike. */
export const strikeFor = (ev: IndexRow, metaStrike: number | null | undefined, i: number): number | undefined =>
  metaStrike === null || metaStrike === undefined ? ev.strikes[i] : metaStrike * (ev.strikeScale ?? 1);
export interface MatchIndex { version: string; builtAt: string; rows: IndexRow[]; /** Team approvals (public/match_approvals.json), applied per file by the pipeline. */ approvals?: SharedApproval[] }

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
    // Yearly Kalshi markets ("in fiscal 2026") are read as quarter 0, the same label M Science uses for a full year.
    if (r.fiscalQuarter === null && r.fiscalYear !== null && ((r as { parseFlags?: string[] }).parseFlags ?? []).includes("annual_not_quarterly")) r.fiscalQuarter = 0;
    const scale = strikeScaleOf(r.kalshiRulesText ?? "", r.strikes);
    if (scale !== 1) { r.strikes = r.strikes.map((x) => x * scale); r.strikeScale = scale; }
  });
  // Kalshi sometimes files an event under another company's series (a "Tesla deliveries" event in the "Amazon KPI"
  // series, code KXAMZN). The company named in the rules text ("If Tesla Inc. reports ...") wins when that name
  // clearly belongs to another ticker in the index and is not this ticker's own.
  const company = (r: IndexRow) => (r.kalshiRulesText ?? "").match(/^\s*if\s+(?:the\s+)?([a-z0-9&.'-]+)/i)?.[1]?.toLowerCase().replace(/[.,']+$/, "") ?? null;
  const names = new Map<string, Map<string, number>>();
  for (const r of o.rows) {
    const c = company(r);
    if (!c) continue;
    const m = names.get(r.ticker) ?? new Map<string, number>();
    m.set(c, (m.get(c) ?? 0) + 1);
    names.set(r.ticker, m);
  }
  const ownerOf = new Map<string, string>();
  for (const [t, m] of names) {
    const top = [...m.entries()].sort((a, b) => b[1] - a[1])[0];
    if (top && !ownerOf.has(top[0])) ownerOf.set(top[0], t);
  }
  for (const r of o.rows) {
    const c = company(r), owner = c ? ownerOf.get(c) : undefined;
    const own = [...(names.get(r.ticker)?.entries() ?? [])].sort((a, b) => b[1] - a[1])[0]?.[0];
    if (owner && owner !== r.ticker && own !== c) r.ticker = owner;
  }

  // A ladder with no unit word ("above 200 trading volume") borrows the scale of its own Kalshi series when that
  // series says it elsewhere ("more than 360 billion") and the raw strikes are the same size (within 3x).
  const prefix = (t: string) => t.split("-", 1)[0];
  for (const r of o.rows) {
    if (r.strikeScale || !r.strikes.length || Math.max(...r.strikes.map(Math.abs)) >= 1e5) continue;
    const rawMid = r.strikes.reduce((a, x) => a + Math.abs(x), 0) / r.strikes.length;
    const sib = o.rows.find((x) => x !== r && x.strikeScale && x.ticker === r.ticker && prefix(x.eventTicker) === prefix(r.eventTicker)
      && (() => { const m = x.strikes.reduce((a, y) => a + Math.abs(y), 0) / x.strikes.length / x.strikeScale!; return m > 0 && rawMid / m < 3 && m / rawMid < 3; })());
    if (sib) { r.strikes = r.strikes.map((x) => x * sib.strikeScale!); r.strikeScale = sib.strikeScale; }
  }
  return o as MatchIndex;
}

/** Local asset next to the contract store; null when `kalshi_index.py build` has not been run. */
export async function loadMatchIndex(url = "/data/contracts/match_index.json"): Promise<MatchIndex | null> {
  const [r, approvals] = await Promise.all([fetch(url).catch(() => null), loadApprovals()]);
  return r && r.ok ? { ...parseMatchIndex(await r.json()), approvals } : null;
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
