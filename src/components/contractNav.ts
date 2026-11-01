// Pure helpers for the Contracts tab: group the flat index into company -> series -> event -> market,
// pick defaults, and format numbers/dates. No React here.
import { type ContractKind, type ContractSummary, type Venue, periodGuess } from "../lib/contracts";

export interface EventInfo {
  id: string;
  title: string;
  /** Report date (YYYY-MM-DD, UTC); falls back to the close date for contracts without one. */
  date: string | null;
  markets: ContractSummary[];
  status: "open" | "closed" | "resolved";
  /** Only set for single-market events (a many-strike event has no single outcome). */
  outcome: "yes" | "no" | null;
}

export interface SeriesInfo {
  key: string;
  venue: Venue;
  series: string;
  title: string;
  kind: ContractKind;
  events: EventInfo[]; // oldest -> newest
}

export const VENUE_NAME: Record<Venue, string> = { polymarket: "Polymarket", kalshi: "Kalshi" };
export const venueColor = (v: Venue) => (v === "kalshi" ? "var(--kalshi)" : "var(--pm)");

const KIND_ORDER: Record<ContractKind, number> = { "eps-beat": 0, kpi: 1, mention: 2, other: 3 };

export const marketLabel = (m: ContractSummary) => (m.strikeLabel ?? m.title).replace(/\d{5,}(\.\d+)?/g, (n) => Number(n).toLocaleString("en-US"));

export const tickersOf = (index: ContractSummary[]) => [...new Set(index.map((m) => m.ticker).filter(Boolean))].sort();

export function seriesOfTicker(index: ContractSummary[], ticker: string): SeriesInfo[] {
  const bySeries = new Map<string, ContractSummary[]>();
  for (const m of index) {
    if (m.ticker !== ticker) continue;
    const k = `${m.venue}:${m.series}`;
    (bySeries.get(k) ?? bySeries.set(k, []).get(k)!).push(m);
  }
  const out: SeriesInfo[] = [...bySeries.entries()].map(([key, rows]) => {
    const byEvent = new Map<string, ContractSummary[]>();
    for (const m of rows) (byEvent.get(m.eventId) ?? byEvent.set(m.eventId, []).get(m.eventId)!).push(m);
    const events: EventInfo[] = [...byEvent.entries()].map(([id, markets]) => {
      const date = markets.find((m) => m.reportDate)?.reportDate ?? markets.find((m) => m.closeTime)?.closeTime?.slice(0, 10) ?? null;
      const status = markets.every((m) => m.status === "resolved") ? "resolved" : markets.some((m) => m.status === "open") ? "open" : "closed";
      return { id, title: markets[0].eventTitle || markets[0].title, date, markets, status, outcome: markets.length === 1 ? markets[0].outcome : null };
    });
    events.sort((a, b) => (a.date ?? "9999").localeCompare(b.date ?? "9999") || a.id.localeCompare(b.id));
    const first = rows[0];
    return { key, venue: first.venue, series: first.series, title: first.seriesTitle || first.series, kind: first.kind, events };
  });
  out.sort((a, b) => (a.venue === b.venue ? 0 : a.venue === "polymarket" ? -1 : 1) || KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.title.localeCompare(b.title));
  return out;
}

/** The period an event covers: as stated in a Kalshi KPI title ("Q3 2026", "fiscal 2026", "in 2026", "before 2027"),
 *  else guessed from the report date ("Q1 2026" for an Apr 2026 report, calendar fiscal year assumed). Kalshi's
 *  fallback date is a backstop expiry months after the report, so the title wins. */
export function periodOf(ev: EventInfo): string | null {
  let m;
  if ((m = /\bQ([1-4])\b.*?\b(20\d\d)\b/.exec(ev.title))) return `Q${m[1]} ${m[2]}`;
  if ((m = /\bfiscal (20\d\d)\b/i.exec(ev.title))) return `FY ${m[1]}`;
  if ((m = /\b(?:in|by|during) (20\d\d)\b/i.exec(ev.title))) return m[1];
  if ((m = /\bbefore (20\d\d)\b/i.exec(ev.title))) return String(+m[1] - 1);
  return periodGuess(ev.date);
}

/** The market to open when an event is chosen: the busiest one (most volume), then the first. */
export function defaultMarket(ev: EventInfo): ContractSummary {
  return [...ev.markets].sort((a, b) => (b.volume ?? 0) - (a.volume ?? 0))[0];
}

/** What `#contract` (no id) opens: first ticker, its Polymarket EPS series if present, latest event. */
export function defaultSeries(list: SeriesInfo[]): SeriesInfo | undefined {
  return list.find((s) => s.venue === "polymarket" && s.kind === "eps-beat") ?? list[0];
}

export function defaultContract(index: ContractSummary[], ticker?: string): ContractSummary | undefined {
  const t = ticker ?? tickersOf(index)[0];
  if (!t) return undefined;
  const s = defaultSeries(seriesOfTicker(index, t));
  const ev = s?.events[s.events.length - 1];
  return ev ? defaultMarket(ev) : undefined;
}

/** Strikes in numeric order when every market has one, otherwise A-Z by label (e.g. earnings-call words). */
export function sortStrikes(markets: ContractSummary[]): ContractSummary[] {
  const numeric = markets.every((m) => m.strike !== null);
  return [...markets].sort((a, b) => (numeric ? a.strike! - b.strike! : marketLabel(a).localeCompare(marketLabel(b))) || a.id.localeCompare(b.id));
}

// ── route ──

export const contractHash = (m: Pick<ContractSummary, "venue" | "id">) => `#contract/${m.venue}/${encodeURIComponent(m.id)}`;

export function parseRoute(route: string): { venue: Venue; id: string } | null {
  const i = route.indexOf("/");
  if (i < 0) return null;
  const venue = route.slice(0, i);
  if (venue !== "polymarket" && venue !== "kalshi") return null;
  try {
    const id = decodeURIComponent(route.slice(i + 1));
    return id ? { venue, id } : null;
  } catch {
    return null;
  }
}

// ── formatting (all times UTC) ──

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2026-07-29" -> "Jul 29" (or "Jul 29 '26" when withYear). No Date object, so no timezone surprises. */
export function fmtDay(d: string | null, withYear = false): string {
  if (!d || !/^\d{4}-\d{2}-\d{2}/.test(d)) return d ?? "n/a";
  const s = `${MON[+d.slice(5, 7) - 1]} ${+d.slice(8, 10)}`;
  return withYear ? `${s} '${d.slice(2, 4)}` : s;
}

/** Unix seconds or ISO string -> "2026-07-29 14:03 UTC". */
export function fmtUtc(t: number | string | null | undefined): string {
  if (t === null || t === undefined || t === "") return "n/a";
  const ms = typeof t === "number" ? t * 1000 : Date.parse(t);
  if (!Number.isFinite(ms)) return String(t);
  return new Date(ms).toISOString().slice(0, 16).replace("T", " ") + " UTC";
}

export const fmtPct = (p: number | null | undefined, digits = 0): string => {
  if (p === null || p === undefined || !Number.isFinite(p)) return "n/a";
  const v = p * 100;
  if (digits === 0) return v > 0 && v < 1 ? "<1%" : v < 100 && v > 99 ? ">99%" : `${Math.round(v)}%`;
  return `${v.toFixed(digits).replace(/\.0+$/, "")}%`;
};

export function fmtNum(n: number | null | undefined, max = 2): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "n/a";
  return n.toLocaleString("en-US", { maximumFractionDigits: max });
}

export function fmtMoney(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "n/a";
  return "$" + (Math.abs(n) >= 1e6 ? (n / 1e6).toFixed(2) + "M" : Math.abs(n) >= 1e4 ? (n / 1e3).toFixed(1) + "K" : n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
}

export function fmtDuration(min: number): string {
  if (min < 1) return "under a minute";
  if (min < 90) return `${Math.round(min)} min`;
  const h = min / 60;
  if (h < 36) return `${h.toFixed(h < 10 ? 1 : 0).replace(/\.0$/, "")} h`;
  return `${(h / 24).toFixed(1).replace(/\.0$/, "")} d`;
}

export const dayStartOf = (reportDate: string | null): number | null => {
  if (!reportDate || !/^\d{4}-\d{2}-\d{2}$/.test(reportDate)) return null;
  const ms = Date.parse(`${reportDate}T00:00:00Z`);
  return Number.isFinite(ms) ? ms / 1000 : null;
};

export const isHttp = (s: string | null | undefined): s is string => !!s && /^https?:\/\//i.test(s);
