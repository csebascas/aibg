// Headline numbers the team asked for (Nov 20 and Nov 24 meetings), from the pipeline's scored rows.
// Pure functions over numbers. A "publication" is one M Science estimate; a "quarter" is one contract-quarter
// (all of its publications averaged, so a frequently revised contract does not count extra).

import { signTestP } from "./estimateStats";

export interface Obs {
  key: string;
  /** Days from the estimate to the public report day; null when unknown. */
  days: number | null;
  M: number; K: number; A: number;
  /** Contracts traded on the whole ladder up to the estimate time. */
  volume: number;
}

export interface SideOfK {
  /** Pairs where M Science and Kalshi disagreed and the reported number was not exactly K. */
  n: number; hits: number; rate: number | null;
  /** Exact two-sided chance of doing this well or badly by coin flips. */
  p: number | null;
}
export interface Summary {
  n: number;
  /** Share where M Science's miss was smaller than Kalshi's. */
  mCloser: number | null;
  mErr: number | null; kErr: number | null;
  side: SideOfK;
}

const mean = (v: number[]) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : null);
const sgn = (x: number) => (x > 0 ? 1 : x < 0 ? -1 : 0);

/** Right side of Kalshi: sign(M - K) equals sign(A - K). Ties (M = K or A = K) are left out. */
export function sideOfK(rows: { M: number; K: number; A: number }[]): SideOfK {
  let n = 0, hits = 0;
  for (const r of rows) {
    const s = sgn(r.M - r.K), t = sgn(r.A - r.K);
    if (!s || !t) continue;
    n++; if (s === t) hits++;
  }
  return { n, hits, rate: n ? hits / n : null, p: n ? signTestP(hits, n - hits) : null };
}

export function summarize(rows: Obs[]): Summary {
  const mErr = rows.map((r) => Math.abs(r.M - r.A) / Math.abs(r.A));
  const kErr = rows.map((r) => Math.abs(r.K - r.A) / Math.abs(r.A));
  return {
    n: rows.length,
    mCloser: rows.length ? mErr.filter((m, i) => m < kErr[i]).length / rows.length : null,
    mErr: mean(mErr), kErr: mean(kErr), side: sideOfK(rows),
  };
}

/** One row per contract-quarter: M, K, A and volume averaged over its publications (A is the same for all). */
export function perQuarter(rows: Obs[]): Obs[] {
  const by = new Map<string, Obs[]>();
  for (const r of rows) by.set(r.key, [...(by.get(r.key) ?? []), r]);
  return [...by.entries()].map(([key, g]) => ({
    key, days: null, A: g[0].A,
    M: mean(g.map((x) => x.M))!, K: mean(g.map((x) => x.K))!, volume: mean(g.map((x) => x.volume))!,
  }));
}

/** The three windows from the Nov 20 meeting. Under 3 days is left out (the market may already know). */
export const PERIODS = [
  { id: "early", label: "90–31 days before", lo: 31, hi: 90 },
  { id: "mid", label: "30–15 days before", lo: 15, hi: 30 },
  { id: "late", label: "14–3 days before", lo: 3, hi: 14 },
] as const;

export function byPeriod(rows: Obs[]) {
  return PERIODS.map((p) => {
    const inP = rows.filter((r) => r.days !== null && r.days >= p.lo && r.days <= p.hi);
    return { period: p, publications: summarize(inP), quarters: summarize(perQuarter(inP)) };
  });
}

/**
 * Low / middle / high thirds by ladder volume at the estimate time, per contract-quarter.
 * Cut points are the 1/3 and 2/3 quantiles of this file's own quarters, so the groups are about equal size.
 */
export function byVolume(rows: Obs[]) {
  const q = perQuarter(rows).sort((a, b) => a.volume - b.volume);
  const n = q.length;
  const cut = (f: number) => (n ? q[Math.min(n - 1, Math.floor(f * n))].volume : 0);
  const c1 = cut(1 / 3), c2 = cut(2 / 3);
  const groups = [
    { id: "low", label: "Low volume", rows: q.slice(0, Math.round(n / 3)) },
    { id: "mid", label: "Middle", rows: q.slice(Math.round(n / 3), Math.round((2 * n) / 3)) },
    { id: "high", label: "High volume", rows: q.slice(Math.round((2 * n) / 3)) },
  ];
  return { cuts: [c1, c2] as const, groups: groups.map((g) => ({ ...g, range: g.rows.length ? [g.rows[0].volume, g.rows.at(-1)!.volume] as const : null, summary: summarize(g.rows) })) };
}
