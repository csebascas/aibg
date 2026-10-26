// Column names of the client's file (FactSet-style long format). Names only --
// never any values. Everything here runs in the browser; see ClientCorrelation.tsx.

export const CLIENT_COLS = {
  ticker: "TICKER_SYMBOL",
  date: "END_DATE",
  value: "METRIC_VALUE",
  metricName: "METRIC_NAME",
  metricType: "METRIC_TYPE", // Consensus / Reported / Estimate
} as const;

/** Normalise 9/12/25, 9/12/2025 or 2025-09-12 to YYYY-MM-DD. Returns null if unparseable. */
export function toIsoDate(raw: string): string | null {
  const s = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/);
  if (!m) return null;
  const y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
  return `${y}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}`;
}

export function dayDiff(a: string, b: string): number {
  return Math.abs(Date.parse(a) - Date.parse(b)) / 86_400_000;
}

/** "AMD US Equity"-style or "HFG.GR" -> bare ticker as Polymarket writes it ("AMD"). */
export function bareTicker(raw: string): string {
  return raw.trim().toUpperCase().split(/[\s.]/)[0];
}
