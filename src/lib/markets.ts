// Shape of one Polymarket earnings market, as written by scripts/fetch_markets.py
// into public/data/markets.json (git-ignored, stays on your machine).

export interface EarningsMarket {
  slug: string;
  ticker: string;
  title: string;
  /** ISO date of the earnings report (from the slug, falls back to endDate). */
  reportDate: string;
  consensusEps: number | null;
  epsType: "GAAP" | "non-GAAP" | "unknown";
  volume: number;
  /** Market has closed and resolved. */
  resolved: boolean;
  /** true = beat (Yes), false = missed (No), null = open or outcome not recorded. */
  beat: boolean | null;
  /** Latest Yes price for open markets (0-1). */
  lastPrice: number | null;
  createdAt: string | null;
  conditionId?: string;
  yesToken?: string;
}

/**
 * Parse an earnings slug.
 *   new: meta-quarterly-earnings-gaap-eps-04-29-2026-6pt62
 *   old: will-gis-beat-earnings-estimate-2025-09-17-0pt82
 */
export function parseSlug(slug: string): {
  ticker: string;
  epsType: EarningsMarket["epsType"];
  date: string | null;
  eps: number | null;
} | null {
  const eps = (s: string) => Number(s.replace(/^neg/, "-").replace("pt", "."));
  let m = slug.match(/^([a-z0-9.]+)-quarterly-earnings-(gaap|nongaap)-eps-(\d{2})-(\d{2})-(\d{4})-(neg)?([\dpt]+)$/);
  if (m) {
    return {
      ticker: m[1].toUpperCase(),
      epsType: m[2] === "gaap" ? "GAAP" : "non-GAAP",
      date: `${m[5]}-${m[3]}-${m[4]}`,
      eps: eps((m[6] ?? "") + m[7]),
    };
  }
  m = slug.match(/^will-([a-z0-9.]+)-beat-earnings-estimate-(\d{4}-\d{2}-\d{2})-(neg)?([\dpt]+)$/);
  if (m) {
    return { ticker: m[1].toUpperCase(), epsType: "unknown", date: m[2], eps: eps((m[3] ?? "") + m[4]) };
  }
  m = slug.match(/^([a-z0-9.]+)-quarterly-earnings-(gaap|nongaap)-eps-(\d{4})-(\d{2})-(\d{2})-(neg)?([\dpt]+)$/);
  if (m) {
    return {
      ticker: m[1].toUpperCase(),
      epsType: m[2] === "gaap" ? "GAAP" : "non-GAAP",
      date: `${m[3]}-${m[4]}-${m[5]}`,
      eps: eps((m[6] ?? "") + m[7]),
    };
  }
  return null;
}
