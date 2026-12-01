// Step 6 of the match-key pipeline: how far off were MScience (M), the consensus (C) and the Kalshi market's middle guess (K)
// from the reported number (A), and is MScience (or the consensus) really closer than the market?
// Every miss is divided by the chosen error base (errorBase.ts: MASE, Steps or % of reported) before averaging.
// Pure functions over numbers. Rows are never logged or stored here. Reuses erfc/signTestP/median instead of duplicating them.

import { erfc } from "./analysis";
import { errTxt, MASE_MIN_CHANGES, type ErrorBase } from "./errorBase";
import { median, signTestP } from "./estimateStats";

export type MkTier = "T1" | "T2";
export type MkVol = "HIGH_VOL" | "LOW_VOL";

export interface MkInput {
  matchKey: string;
  tier: MkTier;
  /** Exact effective timestamp used for the contemporaneous Kalshi snapshot. */
  estimateTs?: number | null;
  /** Public report-day timestamp; null means this snapshot cannot enter a lead-time window. */
  reportTs?: number | null;
  M: number;
  C: number | null;
  /** The Kalshi ladder's middle guess and its spread (from kEstimate); null when no usable ladder. */
  K: number | null;
  sigmaK: number | null;
  /** Reported number; null = not reported yet. */
  A: number | null;
  /** Steps base: median gap between neighbouring strikes of this event's Kalshi ladder (same units as A). */
  step?: number | null;
  /** MASE base: mean |same-period-last-year change| of A over earlier reported periods (errorBase.ts). */
  maseScale?: number | null;
  /** Volume class from kEstimate; rows without one only appear in the "all volume" groups. */
  vol?: MkVol | null;
}

export interface Resid {
  matchKey: string;
  tier: MkTier;
  vol: MkVol | null;
  /** Elapsed days from the estimate snapshot to the public report timestamp; null when unavailable. */
  daysBeforeReport: number | null;
  /** (X - A) / scale, where scale is the error base: |A| (pct), the ladder step (steps) or the MASE scale. */
  errM: number; errK: number; errC: number | null;
  absErrM: number; absErrK: number; absErrC: number | null;
  /** absErrK - absErrM. Positive = MScience was closer than the market. */
  d: number;
  /** absErrM - absErrK. Negative = MScience was closer than the market.
   * This is the direct, user-facing MScience error minus Kalshi error model. */
  mMinusK: number;
  /** absErrK - absErrC. Positive = the consensus was closer than the market. */
  dC: number | null;
  /** (A - K) / sigmaK: how many market spreads the truth landed from the market's middle guess. */
  zA: number | null;
  /** (M - K) / K */
  gapMK: number | null;
  gapCK: number | null;
  /** Direction signs (-1, 0, 1) of M - K, C - K and A - K. */
  sgnM: number; sgnC: number | null; sgnA: number;
  /** Direction of actual against the market on the same publications as consensus. */
  sgnAC: number | null;
  /** Number of timestamped MScience/Kalshi comparisons averaged into this contract result. */
  updates: number;
}

export interface Excluded { matchKey: string; reason: string }

const sgn = (x: number) => (x > 0 ? 1 : x < 0 ? -1 : 0);
const fin = (x: number | null | undefined): x is number => typeof x === "number" && Number.isFinite(x);

const NO_SCALE: Record<Exclude<ErrorBase, "pct">, string> = {
  steps: "Kalshi ladder has fewer than two strikes (no step size)",
  mase: `fewer than ${MASE_MIN_CHANGES} earlier same-period-last-year changes in the reported number (no MASE scale)`,
};

/** The number every miss of this row is divided by, or null when the base is undefined for it. */
export function scaleFor(r: Pick<MkInput, "A" | "step" | "maseScale">, base: ErrorBase): number | null {
  const s = base === "pct" ? (fin(r.A) ? Math.abs(r.A) : null) : base === "steps" ? r.step : r.maseScale;
  return fin(s) && s > 0 ? s : null;
}

/** Residuals for every row that has what it needs (M, K, a reported A and a positive scale). Others are listed, never dropped silently. */
export function residuals(inputs: MkInput[], base: ErrorBase = "pct"): { rows: Resid[]; excluded: Excluded[] } {
  const rows: Resid[] = [], excluded: Excluded[] = [];
  for (const r of inputs) {
    if (!fin(r.A)) { excluded.push({ matchKey: r.matchKey, reason: "not reported yet" }); continue; }
    if (base === "pct" && r.A === 0) { excluded.push({ matchKey: r.matchKey, reason: "reported number is 0 (percent error undefined)" }); continue; }
    if (!fin(r.K)) { excluded.push({ matchKey: r.matchKey, reason: "no market middle guess" }); continue; }
    if (!fin(r.M)) { excluded.push({ matchKey: r.matchKey, reason: "no MScience estimate" }); continue; }
    const scale = scaleFor(r, base);
    if (scale === null) { excluded.push({ matchKey: r.matchKey, reason: NO_SCALE[base as Exclude<ErrorBase, "pct">] }); continue; }
    const err = (x: number) => (x - r.A!) / scale;
    const errM = err(r.M), errK = err(r.K), errC = fin(r.C) ? err(r.C) : null;
    const absErrM = Math.abs(errM), absErrK = Math.abs(errK), absErrC = errC === null ? null : Math.abs(errC);
    rows.push({
      matchKey: r.matchKey, tier: r.tier, vol: r.vol ?? null,
      daysBeforeReport: fin(r.estimateTs) && fin(r.reportTs) ? (r.reportTs - r.estimateTs) / 86400 : null,
      errM, errK, errC, absErrM, absErrK, absErrC,
      d: absErrK - absErrM, dC: absErrC === null ? null : absErrK - absErrC,
      mMinusK: absErrM - absErrK,
      zA: fin(r.sigmaK) && r.sigmaK > 0 ? (r.A - r.K) / r.sigmaK : null,
      gapMK: r.K === 0 ? null : (r.M - r.K) / r.K, gapCK: errC === null || r.K === 0 ? null : (r.C! - r.K) / r.K,
      sgnM: sgn(r.M - r.K), sgnC: fin(r.C) ? sgn(r.C - r.K) : null, sgnA: sgn(r.A - r.K),
      sgnAC: errC === null ? null : sgn(r.A - r.K),
      updates: 1,
    });
  }
  return { rows, excluded };
}

/**
 * One contract-quarter is one statistical observation. MScience can publish several estimates
 * for it, and each is fairly compared with Kalshi at that exact timestamp before their errors
 * are averaged. This prevents a frequently-updated contract from getting extra weight.
 */
export function aggregateContracts(snapshots: Resid[]): Resid[] {
  const groups = new Map<string, Resid[]>();
  for (const r of snapshots) { const g = groups.get(r.matchKey); if (g) g.push(r); else groups.set(r.matchKey, [r]); }
  const avg = (rows: Resid[], key: keyof Resid) => rows.reduce((s, r) => s + (r[key] as number), 0) / rows.length;
  const avgAvailable = (rows: Resid[], key: "daysBeforeReport" | "gapMK" | "gapCK" | "zA") => {
    const available = rows.filter((r) => r[key] !== null);
    return available.length ? avg(available, key) : null;
  };
  return [...groups.values()].map((g) => {
    const first = g[0], errM = avg(g, "errM"), errK = avg(g, "errK");
    const withC = g.filter((r) => r.errC !== null);
    const errC = withC.length ? avg(withC, "errC") : null;
    const absErrM = avg(g, "absErrM"), absErrK = avg(g, "absErrK"), absErrC = withC.length ? avg(withC, "absErrC") : null;
    const consensusMarketError = withC.length ? avg(withC, "errK") : null;
    return {
      matchKey: first.matchKey, tier: first.tier, vol: g.filter((r) => r.vol === "HIGH_VOL").length * 2 >= g.length ? "HIGH_VOL" : "LOW_VOL",
      daysBeforeReport: avgAvailable(g, "daysBeforeReport"),
      errM, errK, errC, absErrM, absErrK, absErrC, d: absErrK - absErrM, mMinusK: absErrM - absErrK,
      dC: absErrC === null ? null : avg(withC, "absErrK") - absErrC, zA: avgAvailable(g, "zA"),
      gapMK: avgAvailable(g, "gapMK"), gapCK: avgAvailable(g, "gapCK"),
      sgnM: sgn(errM - errK), sgnC: errC === null ? null : sgn(errC - consensusMarketError!), sgnA: sgn(-errK),
      sgnAC: consensusMarketError === null ? null : sgn(-consensusMarketError), updates: g.length,
    };
  });
}

/** Fixed report-relative windows, ordered from earliest to latest for presentation. */
export interface LeadTimeWindow { label: "90–61" | "60–31" | "30–15" | "14–8" | "7–3"; minDays: number; maxDays: number; }
export const LEAD_TIME_WINDOWS: readonly LeadTimeWindow[] = [
  { label: "90–61", minDays: 60, maxDays: 90 },
  { label: "60–31", minDays: 30, maxDays: 60 },
  { label: "30–15", minDays: 14, maxDays: 30 },
  { label: "14–8", minDays: 7, maxDays: 14 },
  { label: "7–3", minDays: 3, maxDays: 7 },
];

/** The lower bound is exclusive except for the final 7–3 day window, whose three-day boundary is included. */
export function leadTimeLabel(daysBeforeReport: number): LeadTimeWindow["label"] | null {
  if (!Number.isFinite(daysBeforeReport)) return null;
  for (const w of LEAD_TIME_WINDOWS) {
    if (daysBeforeReport <= w.maxDays && (daysBeforeReport > w.minDays || (w.minDays === 3 && daysBeforeReport === 3))) return w.label;
  }
  return null;
}

export interface LeadTimeExcluded { noReportTime: number; tooLate: number; tooEarly: number; }
export interface LeadTimeGroupResult { window: LeadTimeWindow; rows: Resid[]; group: GroupResult; excluded: LeadTimeExcluded; }

/**
 * Statistical results by when MScience published relative to the report day.
 * Each contract-quarter contributes once inside a window, even when it has multiple revisions there.
 */
export function leadTimeResults(inputs: MkInput[], base: ErrorBase = "pct"): LeadTimeGroupResult[] {
  const { rows: updates } = residuals(inputs, base);
  const excluded: LeadTimeExcluded = { noReportTime: 0, tooLate: 0, tooEarly: 0 };
  const byWindow = new Map<LeadTimeWindow["label"], Resid[]>();
  for (const w of LEAD_TIME_WINDOWS) byWindow.set(w.label, []);
  for (const row of updates) {
    if (row.daysBeforeReport === null) { excluded.noReportTime++; continue; }
    const label = leadTimeLabel(row.daysBeforeReport);
    if (label === null) {
      if (row.daysBeforeReport < 3) excluded.tooLate++;
      else if (row.daysBeforeReport > 90) excluded.tooEarly++;
      continue;
    }
    byWindow.get(label)!.push(row);
  }
  return LEAD_TIME_WINDOWS.map((window) => {
    const rows = aggregateContracts(byWindow.get(window.label)!);
    return { window, rows, group: groupResult(window.label, rows, "all", "all", base), excluded: { ...excluded } };
  });
}

// ── special functions (Student t) ──

/** ln Gamma (Lanczos, g=7). */
function lgamma(x: number): number {
  const c = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059,
    12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
  if (x < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * x)) - lgamma(1 - x);
  x -= 1;
  let a = c[0];
  const t = x + 7.5;
  for (let i = 1; i < 9; i++) a += c[i] / (x + i);
  return 0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(t) - t + Math.log(a);
}

/** Continued fraction for the incomplete beta (modified Lentz). */
function betacf(a: number, b: number, x: number): number {
  const TINY = 1e-300;
  let c = 1, d = 1 - ((a + b) * x) / (a + 1);
  if (Math.abs(d) < TINY) d = TINY;
  d = 1 / d;
  let h = d;
  for (let m = 1; m <= 500; m++) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((a + m2 - 1) * (a + m2));
    d = 1 + aa * d; if (Math.abs(d) < TINY) d = TINY;
    c = 1 + aa / c; if (Math.abs(c) < TINY) c = TINY;
    d = 1 / d; h *= d * c;
    aa = (-(a + m) * (a + b + m) * x) / ((a + m2) * (a + m2 + 1));
    d = 1 + aa * d; if (Math.abs(d) < TINY) d = TINY;
    c = 1 + aa / c; if (Math.abs(c) < TINY) c = TINY;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < 1e-15) break;
  }
  return h;
}

/** Regularised incomplete beta I_x(a, b). */
export function betaInc(x: number, a: number, b: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const bt = Math.exp(lgamma(a + b) - lgamma(a) - lgamma(b) + a * Math.log(x) + b * Math.log(1 - x));
  return x < (a + 1) / (a + b + 2) ? (bt * betacf(a, b, x)) / a : 1 - (bt * betacf(b, a, 1 - x)) / b;
}

/** Two-sided p-value of a t statistic with df degrees of freedom. */
export function tTwoSidedP(t: number, df: number): number {
  if (!Number.isFinite(t)) return 0;
  return betaInc(df / (df + t * t), df / 2, 0.5);
}

/** Student-t CDF. */
export function tCdf(t: number, df: number): number {
  const half = tTwoSidedP(t, df) / 2;
  return t >= 0 ? 1 - half : half;
}

/** Student-t quantile for an upper-tail probability's complement: tQuantile(0.975, df) is the 95% two-sided critical value. */
export function tQuantile(p: number, df: number): number {
  if (p === 0.5) return 0;
  if (p < 0.5) return -tQuantile(1 - p, df);
  const target = 2 * (1 - p); // two-sided p to hit
  let lo = 0, hi = 1;
  while (tTwoSidedP(hi, df) > target && hi < 1e12) hi *= 2;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    if (tTwoSidedP(mid, df) > target) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}

// ── tests ──

/** Below this many matched reports a result is a hint, not a finding (CLAUDE.md). */
export const HINT_BELOW = 30;

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
const pct = (x: number, dp = 1) => `${(x * 100).toFixed(dp)}%`;
/** A difference of two misses in words: percentage points for pct, else the base's own unit. */
const pts = (x: number, base: ErrorBase) => base === "pct" ? `${(x * 100).toFixed(1)} points` : base === "steps" ? errTxt(x, base) : `${x.toFixed(2)} × the typical yearly change`;
const pTxt = (p: number) => (p < 0.001 ? "p < 0.001" : `p = ${p.toFixed(3)}`);

export interface PairedT {
  n: number;
  /** Fewer than 2 pairs: no test can be run, numbers below are null. */
  tooFew: boolean;
  /** Fewer than 30 pairs: read as a hint. */
  hint: boolean;
  meanD: number | null; sd: number | null; se: number | null;
  t: number | null; df: number | null; p: number | null;
  /** 95% confidence interval for the mean of d. */
  ci: [number, number] | null;
}

/** Paired t-test on d = (error of the market) - (error of the other side), i.e. a one-sample t-test of d against 0. */
export function pairedT(d: number[], level = 0.95): PairedT {
  const n = d.length;
  const base = { n, tooFew: n < 2, hint: n < HINT_BELOW };
  if (n < 2) return { ...base, meanD: n ? d[0] : null, sd: null, se: null, t: null, df: null, p: null, ci: null };
  const m = mean(d);
  const sd = Math.sqrt(d.reduce((a, x) => a + (x - m) ** 2, 0) / (n - 1));
  const se = sd / Math.sqrt(n), df = n - 1;
  if (se === 0) { // every difference identical: the t statistic is 0/0 or infinite; say so plainly instead of NaN
    return { ...base, meanD: m, sd, se, t: m === 0 ? 0 : m > 0 ? Infinity : -Infinity, df, p: m === 0 ? 1 : 0, ci: [m, m] };
  }
  const t = m / se, crit = tQuantile(1 - (1 - level) / 2, df);
  return { ...base, meanD: m, sd, se, t, df, p: tTwoSidedP(t, df), ci: [m - crit * se, m + crit * se] };
}

export interface Wilcoxon {
  /** Pairs left after dropping exact ties between the two sides (d = 0). */
  n: number; nZero: number;
  tooFew: boolean; hint: boolean;
  /** Sum of ranks of the positive / negative d's. */
  rPlus: number | null; rMinus: number | null;
  p: number | null;
  method: "exact" | "normal" | null;
}

/** Wilcoxon signed-rank test (two-sided). Zeros dropped; ties get average ranks. Exact for n <= 25 without ties, else normal approximation with tie and continuity correction. */
export function wilcoxon(d: number[]): Wilcoxon {
  const nz = d.filter((x) => x !== 0);
  const n = nz.length, nZero = d.length - n;
  const base = { n, nZero, hint: n < HINT_BELOW };
  if (n < 1) return { ...base, tooFew: true, rPlus: null, rMinus: null, p: null, method: null };
  const order = nz.map((_, i) => i).sort((a, b) => Math.abs(nz[a]) - Math.abs(nz[b]));
  const rank = new Array<number>(n);
  let tieTerm = 0, anyTie = false;
  for (let i = 0; i < n; ) {
    let j = i;
    while (j + 1 < n && Math.abs(nz[order[j + 1]]) === Math.abs(nz[order[i]])) j++;
    const avg = (i + j) / 2 + 1, t = j - i + 1;
    if (t > 1) { anyTie = true; tieTerm += t ** 3 - t; }
    for (let k = i; k <= j; k++) rank[order[k]] = avg;
    i = j + 1;
  }
  let rPlus = 0, rMinus = 0;
  nz.forEach((x, i) => { if (x > 0) rPlus += rank[i]; else rMinus += rank[i]; });
  const total = (n * (n + 1)) / 2;
  // With one value there is only one possible split; the smallest two-sided p is 2/2^n, still a valid (weak) answer, but flag n < 2 as too few.
  const tooFew = n < 2;
  if (!anyTie && n <= 25) {
    // number of ways to pick ranks 1..n that add up to each w, then P(W <= smaller side) doubled
    const counts = new Array<number>(total + 1).fill(0);
    counts[0] = 1;
    for (let r = 1; r <= n; r++) for (let w = total; w >= r; w--) counts[w] += counts[w - r];
    const w = Math.min(rPlus, rMinus);
    let c = 0;
    for (let i = 0; i <= w; i++) c += counts[i];
    return { ...base, tooFew, rPlus, rMinus, p: Math.min(1, (2 * c) / 2 ** n), method: "exact" };
  }
  const mu = total / 2, varW = (n * (n + 1) * (2 * n + 1)) / 24 - tieTerm / 48;
  if (varW <= 0) return { ...base, tooFew, rPlus, rMinus, p: 1, method: "normal" };
  const z = Math.max(0, Math.abs(rPlus - mu) - 0.5) / Math.sqrt(varW);
  return { ...base, tooFew, rPlus, rMinus, p: Math.min(1, erfc(z / Math.SQRT2)), method: "normal" };
}

export interface Direction {
  /** Reports where both sides had a direction (neither M-K nor A-K was exactly 0). */
  n: number; nSkipped: number;
  tooFew: boolean; hint: boolean;
  /** How often sign(X - K) matched sign(A - K). */
  hits: number; rate: number | null;
  /** Exact two-sided binomial p against 50%. */
  p: number | null;
}

/** Did the estimate lean the same way from the market as the truth did? Exact binomial test against a coin flip. */
export function directionTest(est: (number | null)[], truth: number[]): Direction {
  let n = 0, hits = 0;
  est.forEach((s, i) => { if (s !== null && s !== 0 && truth[i] !== 0) { n++; if (s === truth[i]) hits++; } });
  const nSkipped = est.length - n;
  return { n, nSkipped, tooFew: n < 2, hint: n < HINT_BELOW, hits, rate: n ? hits / n : null, p: n ? signTestP(hits, n - hits) : null };
}

// ── plain-language lines ──

const who = (side: "M" | "C") => (side === "M" ? "MScience" : "The consensus");

function pairedLine(side: "M" | "C", r: PairedT, base: ErrorBase): string {
  if (r.tooFew) return `Not enough matched reports to compare (${r.n}).`;
  const m = r.meanD!, name = who(side);
  const closer = m > 0 ? `${name} missed by ${pts(Math.abs(m), base)} less than the market` : m < 0 ? `${name} missed by ${pts(Math.abs(m), base)} more than the market` : `${name} and the market missed by the same amount`;
  return `On average ${closer} (95% confidence interval for ${side === "M" ? "M Science" : "consensus"} minus Kalshi: ${pts(-r.ci![1], base)} to ${pts(-r.ci![0], base)}, ${pTxt(r.p!)}).${r.hint ? ` Small sample: ${r.n} contract-quarters.` : ""}`;
}

function wilcoxonLine(side: "M" | "C", r: Wilcoxon): string {
  if (r.tooFew || r.p === null) return `Not enough reports for the rank check (${r.n}).`;
  const closer = r.rPlus! > r.rMinus! ? `${who(side)} was closer more often, by size of gap` : r.rPlus! < r.rMinus! ? `The market was closer more often, by size of gap` : "Neither side was closer more often";
  return `Same question ranking the gaps instead of averaging them (big outliers count less): ${closer}, ${pTxt(r.p)}.${r.hint ? ` Only ${r.n} reports: a hint.` : ""}`;
}

function directionLine(side: "M" | "C", r: Direction): string {
  if (r.tooFew || r.p === null) return `Not enough reports to check the direction (${r.n}).`;
  const name = side === "M" ? "MScience" : "the consensus";
  return `When ${name} and the market disagreed, ${name} was on the right side ${r.hits} of ${r.n} times (${pct(r.rate!, 0)}; a coin flip is 50%, ${pTxt(r.p)}).${r.hint ? ` Only ${r.n} reports: a hint.` : ""}`;
}

// ── full run ──

export interface SideTests {
  side: "M" | "C";
  /** Pairs with a value for this side. */
  n: number;
  paired: PairedT; wilcoxon: Wilcoxon; direction: Direction;
  /** Median of (market error - this side's error) for a quick "typical" read. */
  medianD: number | null;
  plain: { paired: string; wilcoxon: string; direction: string };
}

export interface GroupResult {
  label: string;
  tier: MkTier | "all";
  vol: "all" | "HIGH_VOL";
  /** What each miss was divided by. */
  base: ErrorBase;
  /** Rows in the group (before dropping those without a consensus for the C tests). */
  n: number;
  m: SideTests;
  c: SideTests;
  /** Median |z_A|: about 0.67 if the market's spread is honest (half the truths land within 0.67 spreads of its middle guess). */
  medianAbsZ: number | null;
  meanGapMK: number | null;
}

function sideTests(side: "M" | "C", rows: Resid[], base: ErrorBase): SideTests {
  const use = rows.filter((r) => (side === "M" ? true : r.dC !== null));
  const d = use.map((r) => (side === "M" ? r.d : r.dC!));
  const est = use.map((r) => (side === "M" ? r.sgnM : r.sgnC));
  const paired = pairedT(d), w = wilcoxon(d), dir = directionTest(est, use.map((r) => side === "M" ? r.sgnA : r.sgnAC!));
  return {
    side, n: use.length, paired, wilcoxon: w, direction: dir, medianD: d.length ? median(d) : null,
    plain: { paired: pairedLine(side, paired, base), wilcoxon: wilcoxonLine(side, w), direction: directionLine(side, dir) },
  };
}

export function groupResult(label: string, rows: Resid[], tier: MkTier | "all", vol: "all" | "HIGH_VOL", base: ErrorBase = "pct"): GroupResult {
  const zs = rows.filter((r) => r.zA !== null).map((r) => Math.abs(r.zA!));
  const gaps = rows.flatMap((r) => r.gapMK === null ? [] : [r.gapMK]);
  return {
    label, tier, vol, base, n: rows.length, m: sideTests("M", rows, base), c: sideTests("C", rows, base),
    medianAbsZ: zs.length ? median(zs) : null, meanGapMK: gaps.length ? mean(gaps) : null,
  };
}

export interface MkReport { base: ErrorBase; /** One row per contract-quarter (the statistical unit). */ rows: Resid[]; /** One row per timestamped estimate update. */ updates: Resid[]; excluded: Excluded[]; groups: GroupResult[] }

/** Residuals, then every test for each of: all / T1 / T2, each over all volume and over HIGH_VOL only. */
export function runMkTests(inputs: MkInput[], base: ErrorBase = "pct"): MkReport {
  const { rows: updates, excluded } = residuals(inputs, base);
  const rows = aggregateContracts(updates);
  const groups: GroupResult[] = [];
  for (const vol of ["all", "HIGH_VOL"] as const) {
    for (const tier of ["all", "T1", "T2"] as const) {
      const sub = rows.filter((r) => (tier === "all" || r.tier === tier) && (vol === "all" || r.vol === "HIGH_VOL"));
      groups.push(groupResult(`${tier === "all" ? "All tiers" : tier}${vol === "HIGH_VOL" ? ", high-volume only" : ""}`, sub, tier, vol, base));
    }
  }
  return { base, rows, updates, excluded, groups };
}
