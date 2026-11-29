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

/** Column holding the unit label, e.g. "USD (M)", "%", "COUNT (000's)". */
export const UNIT_COL = "AF_METRIC_UNIT";

export interface ParsedUnit {
  /** Things that can be compared with each other: a currency code ("USD", "RMB"), "%" or "count". */
  group: string;
  /** Multiply a raw value by this to get it in the group's base unit (dollars, individual items, percent points). */
  scale: number;
  /** Original text, trimmed. */
  label: string;
}

const SCALE: Record<string, number> = { "": 1, "$": 1, "#": 1, "K": 1e3, "000'S": 1e3, "000S": 1e3, "THOUSANDS": 1e3, "M": 1e6, "MM": 1e6, "MILLIONS": 1e6, "B": 1e9, "BN": 1e9, "BILLIONS": 1e9, "T": 1e12 };
const COUNT_WORDS = new Set(["COUNT", "COUNTS", "UNIT", "UNITS"]);

/**
 * Parse a unit label. Handles currency + scale ("USD (M)", "RMB (B)", "USD ($)"), "%",
 * and counts ("COUNT (M)", "Unit (000's)", "Units"). Returns null for anything unrecognised:
 * we never guess a unit, and we never convert between currencies (no exchange rates).
 */
export function parseUnit(raw: string): ParsedUnit | null {
  const label = raw.trim();
  if (!label) return null;
  if (label === "%" || /^percent(age)?$/i.test(label)) return { group: "%", scale: 1, label };
  // US cents (per-unit airline metrics): dollars at 1/100. Only plain "cents"; other currencies' minor units are not guessed.
  if (/^(us\s*)?cents?$/i.test(label)) return { group: "USD", scale: 0.01, label };
  const m = label.toUpperCase().match(/^([A-Z]+)\s*(?:\(([^)]*)\))?$/);
  if (!m) return null;
  const scale = SCALE[(m[2] ?? "").trim()];
  if (scale === undefined) return null;
  if (COUNT_WORDS.has(m[1])) return { group: "count", scale, label };
  if (/^[A-Z]{3}$/.test(m[1])) return { group: m[1], scale, label }; // USD, RMB, EUR, ...
  return null;
}
