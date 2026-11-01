// Aggregate statistics for the MScience estimates tab: how far MScience's estimate, the analyst consensus and the Kalshi
// market's middle guess each sit from the reported number, over every event, and which one is closer.
// Pure functions over numbers (no client rows are stored or logged here).

import { type Estimate, type Lane, type RungRead, impliedMedian, inStrikeUnits, isPercentEvent, settledRange } from "./estimates";

/** One event's row after everything is put in strike units and compared with the reported number. */
export interface Compared {
  id: string;
  eventId: string;
  ticker: string;
  label: string;
  dummy: boolean;
  /** "relative" = % of the reported number (counts, dollars). "points" = the contract is itself a % (growth rates): misses are plain percentage points. */
  kind: "relative" | "points";
  estimate: number;
  consensus: number | null;
  reported: number;
  /** The Kalshi ladder's 50% strike when the estimate was published; null = no strike had traded yet. */
  market: number | null;
  /** True when the market's guess lies beyond the ladder end, so `market` is only the end strike (a bound, not a guess). */
  marketCensored: boolean;
  /** Signed percent differences from reported: (value - reported) / |reported| x 100. Positive = above reported. */
  estimatePct: number;
  consensusPct: number | null;
  marketPct: number | null;
  /** |MScience's % miss| - |market's % miss|, in percentage points. Negative = MScience was closer. null without a market read. */
  diffPts: number | null;
}

export const pctOf = (value: number, reported: number) => ((value - reported) / Math.abs(reported)) * 100;

/**
 * Rows that can be scored: an estimate and a non-zero reported number, in units we understand. `marketAt` gives the
 * ladder as it stood at the row's publish time (the caller reads it from the contract store).
 */
export function compareRow(row: Estimate, label: string, reads: RungRead[] | null, kind: "relative" | "points" = "relative"): Compared | null {
  const v = inStrikeUnits(row);
  if (v.estimate === null || v.reported === null || v.reported === 0) return null;
  const med = reads ? impliedMedian(reads) : null;
  const miss = (x: number) => (kind === "points" ? x - v.reported! : pctOf(x, v.reported!));
  const estimatePct = miss(v.estimate);
  const marketPct = med ? miss(med.value) : null;
  return {
    id: row.id, eventId: row.eventId, ticker: row.ticker, label, dummy: row.dummy, kind,
    estimate: v.estimate, consensus: v.consensus, reported: v.reported,
    market: med?.value ?? null, marketCensored: !!med && med.side !== "inside",
    estimatePct, consensusPct: v.consensus === null ? null : miss(v.consensus), marketPct,
    diffPts: marketPct === null ? null : Math.abs(estimatePct) - Math.abs(marketPct),
  };
}

// ── summary numbers ──

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
export function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export interface Spread { n: number; meanAbs: number; medianAbs: number; meanSigned: number }
export function spread(pcts: number[]): Spread | null {
  if (!pcts.length) return null;
  const abs = pcts.map(Math.abs);
  return { n: pcts.length, meanAbs: mean(abs), medianAbs: median(abs), meanSigned: mean(pcts) };
}

/** Exact two-sided sign test: chance of a split at least this lopsided if each side were equally likely. */
export function signTestP(wins: number, losses: number): number {
  const n = wins + losses;
  if (n === 0) return 1;
  const k = Math.min(wins, losses);
  // sum of C(n,i) / 2^n for i <= k, in log space so n in the hundreds stays exact enough
  let lc = 0, total = 0;
  for (let i = 0; i <= k; i++) {
    if (i > 0) lc += Math.log((n - i + 1) / i);
    total += Math.exp(lc - n * Math.LN2);
  }
  return Math.min(1, 2 * total);
}

export interface Summary {
  /** Rows that had an estimate and a reported number. */
  nScored: number;
  /** Subset that also had a market read (the paired comparison uses these only). */
  nPaired: number;
  nCensored: number;
  estimate: Spread | null;
  consensus: Spread | null;
  market: Spread | null;
  /** Same rows as `market`, so the two spreads are comparable. */
  estimatePaired: Spread | null;
  /** |MScience miss| - |market miss| over paired rows, in percentage points; negative = MScience closer. */
  diff: { mean: number; median: number; se: number | null; mscienceCloser: number; marketCloser: number; ties: number; signP: number } | null;
}

export function summarize(rows: Compared[], opts: { insideOnly: boolean }): Summary {
  const paired = rows.filter((r) => r.marketPct !== null && !(opts.insideOnly && r.marketCensored));
  const diffs = paired.map((r) => r.diffPts!);
  const wins = diffs.filter((d) => d < 0).length, losses = diffs.filter((d) => d > 0).length;
  let se: number | null = null;
  if (diffs.length > 1) {
    const m = mean(diffs);
    se = Math.sqrt(diffs.reduce((a, d) => a + (d - m) ** 2, 0) / (diffs.length - 1) / diffs.length);
  }
  const cons = rows.filter((r) => r.consensusPct !== null).map((r) => r.consensusPct!);
  return {
    nScored: rows.length, nPaired: paired.length, nCensored: rows.filter((r) => r.marketCensored).length,
    estimate: spread(rows.map((r) => r.estimatePct)),
    consensus: spread(cons),
    market: spread(paired.map((r) => r.marketPct!)),
    estimatePaired: spread(paired.map((r) => r.estimatePct)),
    diff: diffs.length ? { mean: mean(diffs), median: median(diffs), se, mscienceCloser: wins, marketCloser: losses, ties: diffs.length - wins - losses, signP: signTestP(wins, losses) } : null,
  };
}

// ── dummy dataset ──

/** Small seeded generator so the dummy set is the same every time (mulberry32). */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const hash = (s: string) => [...s].reduce((h, c) => (Math.imul(h, 31) + c.charCodeAt(0)) >>> 0, 7);

/**
 * Invented rows for every settled event, in the exact CSV shape real MScience rows will have. The reported number is
 * placed inside the range the settled ladder implies (so the market's reads are plausible), MScience misses it by about
 * 2.5% and the consensus by about 4%. Every row is flagged dummy; none of it is MScience data.
 */
export function dummyDataset(lanes: Lane[], newId: () => string): Estimate[] {
  const out: Estimate[] = [];
  for (const lane of lanes) {
    const rg = settledRange(lane.event.markets);
    if (!rg || lane.reportDay === null || (rg.lo === null && rg.hi === null)) continue;
    const r = rng(hash(lane.event.id));
    const gauss = () => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
    const reported = rg.lo !== null && rg.hi !== null ? rg.lo + (0.15 + 0.7 * r()) * (rg.hi - rg.lo) : rg.lo !== null ? rg.lo * 1.01 : rg.hi! * 0.99;
    const round = (v: number) => +v.toPrecision(5);
    const pp = isPercentEvent(lane.event.markets); // growth-rate contracts: miss by fractions of a point, not a % of the %
    const noise = (rel: number, pts: number) => (pp ? pts : reported * rel) * gauss();
    const days = [14, 10, 7, 5, 3][Math.floor(r() * 5)];
    const asOf = Math.max(lane.start, lane.reportDay - days * 86400 + Math.floor(r() * 24) * 3600);
    out.push({
      id: newId(), ticker: lane.event.markets[0]?.ticker ?? "", eventId: lane.event.id, metric: lane.label.split(" · ").pop() ?? "",
      asOf: Math.round(asOf / 60) * 60, estimate: round(reported + noise(0.025, 0.4)), consensus: round(reported + noise(0.04, 0.7)),
      reported: round(reported), unit: "", note: "DUMMY: invented to try the page, not MScience data", dummy: true,
    });
  }
  return out;
}
