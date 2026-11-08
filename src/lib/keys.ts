// Match key: TICKER|Metric|YYYY|QN, built the same way on the M Science side and the Kalshi side.
// Fiscal periods only. Comparison is mechanical (trim, collapse spaces, uppercase ticker, casefold metric):
// no synonyms, no fuzzy matching, so two metrics that differ by one word are different keys.

export interface KeyParts { ticker: string; metric: string; fiscalYear: number; fiscalQuarter: 1 | 2 | 3 | 4 }

export const MATCH_KEY_RE = /^[A-Z][A-Z0-9.\-]*\|[^|]+\|\d{4}\|Q[1-4]$/;

// Renamed or duplicate share classes -> the one ticker we key on, so a key never changes when a ticker does.
// Applied to the ticker only, never to the metric.
export const TICKER_ALIASES: Record<string, string> = {
  FB: "META",
  GOOG: "GOOGL",
  SQ: "XYZ",
};

const squash = (s: string) => s.replace(/\s+/g, " ").trim();
export const aliasTicker = (t: string) => { const u = squash(t).toUpperCase(); return TICKER_ALIASES[u] ?? u; };

// Strings only; the metric's case is kept so a built key still reads well. Compare with normalizeKey.
export function buildKey(p: KeyParts): string {
  const ticker = aliasTicker(p.ticker);
  const metric = squash(p.metric);
  const key = `${ticker}|${metric}|${p.fiscalYear}|Q${p.fiscalQuarter}`;
  if (!Number.isInteger(p.fiscalYear) || !MATCH_KEY_RE.test(key)) throw new Error("buildKey: parts do not make a valid match key");
  return key;
}

// For COMPARING keys (metric is casefolded). Keep the original string for display.
// Wrong number of "|" parts is left as is (only trimmed/collapsed) so validateKey can reject it.
export function normalizeKey(key: string): string {
  const bits = key.split("|").map(squash);
  if (bits.length !== 4) return bits.join("|");
  return [aliasTicker(bits[0]), bits[1].normalize("NFC").toLowerCase(), bits[2], bits[3].toUpperCase()].join("|");
}

export function validateKey(key: string): { ok: true; key: string; parts: KeyParts } | { ok: false; reason: string } {
  if (typeof key !== "string" || key.trim() === "") return { ok: false, reason: "Match key is empty." };
  const n = normalizeKey(key);
  const bits = n.split("|");
  if (bits.length !== 4) return { ok: false, reason: `Match key needs 4 parts separated by "|" (TICKER|Metric|YYYY|QN), found ${bits.length}.` };
  if (!MATCH_KEY_RE.test(n)) {
    if (!/^[A-Z][A-Z0-9.\-]*$/.test(bits[0])) return { ok: false, reason: "Ticker must start with a letter and use A-Z, 0-9, \".\" or \"-\"." };
    if (bits[1] === "") return { ok: false, reason: "Metric is empty." };
    if (!/^\d{4}$/.test(bits[2])) return { ok: false, reason: "Fiscal year must be 4 digits." };
    return { ok: false, reason: "Quarter must be Q1, Q2, Q3 or Q4." };
  }
  return { ok: true, key: n, parts: { ticker: bits[0], metric: bits[1], fiscalYear: Number(bits[2]), fiscalQuarter: Number(bits[3].slice(1)) as 1 | 2 | 3 | 4 } };
}

export function parseKey(key: string): KeyParts | null {
  const v = validateKey(key);
  return v.ok ? v.parts : null;
}
