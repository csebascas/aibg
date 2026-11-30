// Pure helpers for the numbers shown beside each "needs review" Kalshi event (Decisions tab).

/** (a - b) / |b|; null when b is 0 or either is missing. */
export const gapPct = (a: number | null | undefined, b: number | null | undefined): number | null =>
  a == null || b == null || !Number.isFinite(a) || !Number.isFinite(b) || b === 0 ? null : (a - b) / Math.abs(b);

/** Plain-words hint when two values look like the same number in different units; "" otherwise. */
export function scaleHint(a: number | null | undefined, b: number | null | undefined): string {
  if (a == null || b == null || !a || !b) return "";
  const r = Math.abs(a / b);
  for (const f of [1e3, 1e6, 1e9]) if (r > f * 0.7 && r < f * 1.4 || r > 1 / (f * 1.4) && r < 1 / (f * 0.7))
    return `These differ by about ${f.toLocaleString("en-US")}x, which looks like a units or scale difference rather than a different metric.`;
  if ((r > 70 && r < 140) || (r > 1 / 140 && r < 1 / 70)) return "These differ by about 100x, which can mean a percent vs. a plain fraction (for example 25 vs 0.25).";
  return "";
}

/** Newest first, at most n. */
export const latestRows = <T extends { estimateTs: number | null; estimateDate: string }>(rows: T[], n = 5): T[] =>
  [...rows].sort((x, y) => (y.estimateTs ?? Date.parse(y.estimateDate) / 1000) - (x.estimateTs ?? Date.parse(x.estimateDate) / 1000)).slice(0, n);
