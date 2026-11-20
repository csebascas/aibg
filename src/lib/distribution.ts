// Step 4: strike prices -> a clean survival curve S(k) = P(A > k) -> normal fit (probit OLS) + piecewise-linear median.
// Pure numbers in, numbers out. Reuses nothing from estimates.ts at runtime (its monotone() is unweighted and its
// median wants ContractSummary-shaped reads), but the check compares our weighted version against it as an oracle.

import { type AuditLog, DEFAULT_THRESHOLDS, type Thresholds } from "./audit";
import { erfc } from "./analysis";
import type { StrikeObs } from "./prices";

export type DistFlag = "INVERTED" | "POOR_FIT" | "OUT_OF_LADDER" | "FEW_STRIKES";

export interface LadderPoint { strike: number; p: number; weight: number }

export interface FitRow { strike: number; raw: number; clean: number; adjust: number }

export interface DistFit {
  /** S after RANGE normalisation, isotonic cleaning and clipping, ascending by strike. */
  rows: FitRow[];
  /** null when excluded (INVERTED) or fewer than 2 usable strikes. */
  mu: number | null; sigma: number | null; slope: number | null; intercept: number | null; r2: number | null;
  /** Where the piecewise-linear S crosses 0.5; null when OUT_OF_LADDER. */
  medianInterp: number | null;
  flags: DistFlag[];
}

export const CLIP: [number, number] = [0.01, 0.99];

// ── normal helpers ──
export const Phi = (x: number) => 0.5 * erfc(-x / Math.SQRT2);

/** Inverse standard normal CDF (Acklam; relative error ~1e-9). */
export function PhiInv(p: number): number {
  if (!(p > 0 && p < 1)) throw new RangeError("PhiInv needs 0 < p < 1");
  const a = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2, -3.066479806614716e1, 2.506628277459239];
  const b = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1];
  const c = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416];
  const lo = 0.02425;
  if (p < lo) { const q = Math.sqrt(-2 * Math.log(p)); return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1); }
  if (p > 1 - lo) { const q = Math.sqrt(-2 * Math.log(1 - p)); return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1); }
  const q = p - 0.5, r = q * q;
  return ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}

// ── 4a: common form ──

/**
 * Rungs -> S(k) = P(A > k).
 * ABOVE: the price already is S(strike).
 * RANGE (UNVERIFIED convention: our store has no bucket ladders): strike = a bucket's LOWER edge, buckets ascending;
 * prices are divided by their sum (removes the overround), then S(lower edge of bucket i) = P(A >= lower_i) = sum of buckets i..end.
 */
export function toSurvival(points: LadderPoint[], type: "ABOVE" | "RANGE"): LadderPoint[] {
  const pts = [...points].sort((a, b) => a.strike - b.strike);
  if (type === "ABOVE") return pts;
  const total = pts.reduce((s, x) => s + x.p, 0);
  if (total <= 0) return [];
  let tail = 0;
  const out: LadderPoint[] = [];
  for (let i = pts.length - 1; i >= 0; i--) { tail += pts[i].p / total; out.unshift({ strike: pts[i].strike, p: tail, weight: pts[i].weight }); }
  return out;
}

// ── 4b: isotonic (non-increasing), weighted pool-adjacent-violators ──
export function isotonicDecreasing(ps: number[], w: number[]): number[] {
  const blocks: { v: number; w: number; n: number }[] = [];
  ps.forEach((p, i) => {
    blocks.push({ v: p, w: w[i], n: 1 });
    while (blocks.length > 1 && blocks[blocks.length - 2].v < blocks[blocks.length - 1].v) {
      const b = blocks.pop()!, a = blocks.pop()!;
      blocks.push({ v: (a.v * a.w + b.v * b.w) / (a.w + b.w), w: a.w + b.w, n: a.n + b.n });
    }
  });
  return blocks.flatMap((b) => Array<number>(b.n).fill(b.v));
}

// ── 4c: probit OLS ──
export function probitFit(rows: { strike: number; clean: number }[]): { slope: number; intercept: number; r2: number } {
  const n = rows.length, x = rows.map((r) => r.strike), z = rows.map((r) => PhiInv(1 - r.clean));
  const mx = x.reduce((s, v) => s + v, 0) / n, mz = z.reduce((s, v) => s + v, 0) / n;
  const sxx = x.reduce((s, v) => s + (v - mx) ** 2, 0), sxz = x.reduce((s, v, i) => s + (v - mx) * (z[i] - mz), 0), szz = z.reduce((s, v) => s + (v - mz) ** 2, 0);
  const slope = sxz / sxx, intercept = mz - slope * mx;
  return { slope, intercept, r2: szz === 0 ? 0 : (sxz * sxz) / (sxx * szz) };
}

// ── 4d: piecewise-linear median ──
/** Strike where S crosses 0.5 (linear between rungs); null when 0.5 is outside the ladder. `s` must be non-increasing. */
export function medianFromSurvival(strikes: number[], s: number[]): number | null {
  if (s.length < 2 || s[0] < 0.5 || s[s.length - 1] > 0.5) return null;
  if (s[0] === 0.5 && s[s.length - 1] === 0.5) return null;
  for (let i = 1; i < s.length; i++) {
    if (s[i] <= 0.5) {
      if (s[i - 1] === s[i]) return strikes[i - 1]; // flat plateau exactly at 0.5
      return strikes[i - 1] + ((s[i - 1] - 0.5) / (s[i - 1] - s[i])) * (strikes[i] - strikes[i - 1]);
    }
  }
  return null;
}

/** Strike observations (prices from step 3) -> ladder points. Strikes with no price are dropped. Weight = volume traded to T (at least 1). */
export const pointsFromSnapshot = (strikes: StrikeObs[]): LadderPoint[] =>
  strikes.filter((s) => s.p !== null).map((s) => ({ strike: s.strike, p: s.p!, weight: Math.max(1, s.volume) }));

export function fitLadder(points: LadderPoint[], type: "ABOVE" | "RANGE", audit: AuditLog, ctx: { matchKey: string; eventTicker?: string }, th: Thresholds = DEFAULT_THRESHOLDS): DistFit {
  const log = (action: "COMPUTED" | "ADJUSTED" | "FLAGGED", rule: string, inputs: Record<string, unknown>, result: Record<string, unknown>, reason: string) =>
    audit.log({ stage: "distribution", matchKey: ctx.matchKey, eventTicker: ctx.eventTicker, action, rule, inputs, result, reason });
  const empty = (flags: DistFlag[]): DistFit => ({ rows: [], mu: null, sigma: null, slope: null, intercept: null, r2: null, medianInterp: null, flags });

  const surv = toSurvival(points, type);
  if (surv.length < 2) { log("FLAGGED", "few_strikes", { n: surv.length }, {}, "Fewer than 2 priced strikes; no fit."); return empty(["FEW_STRIKES"]); }

  const iso = isotonicDecreasing(surv.map((x) => x.p), surv.map((x) => x.weight));
  const rows: FitRow[] = surv.map((x, i) => {
    const clean = Math.min(CLIP[1], Math.max(CLIP[0], iso[i]));
    return { strike: x.strike, raw: x.p, clean, adjust: Math.abs(x.p - clean) };
  });
  for (const r of rows) if (r.adjust > 1e-12) log("ADJUSTED", "isotonic_clip", { strike: r.strike, raw: r.raw }, { clean: r.clean, abs_adjust: r.adjust }, "Price changed to make the ladder non-increasing and inside [0.01, 0.99].");

  const flags: DistFlag[] = [];
  if (rows.length < 3) flags.push("FEW_STRIKES"); // a 2-point line has R^2 = 1 by construction
  // after clipping, equal prices are fine, but a ladder that is flat has slope 0 -> INVERTED/unusable
  const f = probitFit(rows);
  let mu: number | null = null, sigma: number | null = null;
  if (!(f.slope > 0) || !Number.isFinite(f.slope)) flags.push("INVERTED");
  else {
    mu = -f.intercept / f.slope; sigma = 1 / f.slope;
    if (rows.length >= 3 && f.r2 < th.r2Cutoff) flags.push("POOR_FIT");
  }
  const medianInterp = medianFromSurvival(rows.map((r) => r.strike), rows.map((r) => r.clean));
  if (medianInterp === null) flags.push("OUT_OF_LADDER");

  log(flags.includes("INVERTED") ? "FLAGGED" : "COMPUTED", "probit_fit",
    { strikes: rows.map((r) => r.strike), z: rows.map((r) => +PhiInv(1 - r.clean).toFixed(4)) },
    { slope: f.slope, intercept: f.intercept, r2: f.r2, mu, sigma, median_interp: medianInterp, flags },
    flags.includes("INVERTED") ? "Fitted slope is not positive; event excluded from K." : "Normal fit by OLS of z on strike.");
  return { rows, mu: flags.includes("INVERTED") ? null : mu, sigma: flags.includes("INVERTED") ? null : sigma, slope: f.slope, intercept: f.intercept, r2: f.r2, medianInterp, flags };
}
