// Wording similarity between an M Science metric and a Kalshi metric phrase. Only ever compared inside one
// ticker + fiscal quarter, so the pool is a handful of events. Words that change what is being measured
// (geography, growth vs level, adjusted, net...) can never be waved through as "close enough".

/** Words that add no meaning to a metric name. */
const FILLER = new Set(["the", "of", "and", "in", "a", "an", "for", "to", "by", "total", "consolidated", "company", "overall", "reported", "number"]);
/** If exactly one side has one of these, the two metrics are probably different numbers (US vs global, level vs growth). */
const CHANGES_MEANING = new Set([
  "domestic", "us", "international", "global", "worldwide", "americas", "america", "north", "europe", "asia", "canada", "china", "emea", "apac",
  "growth", "change", "yoy", "rate", "margin", "percent", "pct", "excl", "excluding", "ex", "adjusted", "organic", "net", "gross", "constant", "digital",
]);

const stem = (w: string) => (w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w);

export function metricTokens(s: string): Set<string> {
  const words = s.normalize("NFC").toLowerCase().replace(/&/g, " and ").replace(/\bu\.s\.?/g, "us").replace(/[^a-z0-9]+/g, " ").split(" ").filter(Boolean);
  return new Set(words.map(stem).filter((w) => !FILLER.has(w)));
}

export interface Similarity { score: number; conflict: boolean }

/** score = shared words / all words (0 to 1). conflict = a meaning-changing word is on one side only. */
export function metricSimilarity(a: string, b: string): Similarity {
  const A = metricTokens(a), B = metricTokens(b);
  if (!A.size || !B.size) return { score: 0, conflict: false };
  let shared = 0;
  for (const w of A) if (B.has(w)) shared++;
  const union = A.size + B.size - shared;
  let conflict = false;
  for (const w of A) if (!B.has(w) && CHANGES_MEANING.has(w)) conflict = true;
  for (const w of B) if (!A.has(w) && CHANGES_MEANING.has(w)) conflict = true;
  return { score: shared / union, conflict };
}

/** At or above this (and no conflict, and clearly ahead of the runner-up) the match is made automatically. */
export const AUTO_SCORE = 0.8;
/** Between this and AUTO_SCORE the Kalshi event is shown for a person to approve, best first. */
export const REVIEW_SCORE = 0.5;
/** The best candidate must beat the second best by this much to be auto-matched. */
export const AUTO_MARGIN = 0.25;
