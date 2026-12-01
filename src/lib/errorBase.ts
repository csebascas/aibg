// What a forecast miss is divided by before misses from different metrics are averaged together.
// Pure functions over numbers. Rows are never logged or stored here.
//
//   MASE  (default)  |forecast − reported| ÷ the metric's typical change from the same period a year earlier
//                    (Hyndman & Koehler 2006, "mean absolute scaled error", seasonal naive scale).
//   Steps            |forecast − reported| ÷ the gap between neighbouring strikes on that event's Kalshi ladder.
//   % of reported    |forecast − reported| ÷ |reported|   (the original measure; undefined when reported = 0).
//
// Within one contract-quarter every forecaster is divided by the same number, so the base never changes who
// was closer on a quarter. It changes how much each quarter weighs in averages and tests.

export type ErrorBase = "mase" | "steps" | "pct";

export const ERROR_BASES: readonly { id: ErrorBase; label: string; unit: string; what: string }[] = [
  { id: "mase", label: "MASE", unit: "multiples of the typical yearly change", what: "the metric's typical change from the same period a year earlier" },
  { id: "steps", label: "Steps", unit: "Kalshi ladder steps", what: "the gap between neighbouring strikes on the Kalshi ladder" },
  { id: "pct", label: "% of reported", unit: "% of the reported number", what: "the size of the reported number" },
];
export const DEFAULT_ERROR_BASE: ErrorBase = "mase";
export const errorBaseInfo = (base: ErrorBase) => ERROR_BASES.find((b) => b.id === base)!;

/** MASE needs at least this many earlier same-period-last-year changes; it averages at most the latest MASE_MAX_CHANGES. */
export const MASE_MIN_CHANGES = 4;
// ponytail: the 8 most recent AVAILABLE changes, so a decade-old change on a now-larger number usually drops out; with long gaps
// in the file it can still reach back further. Add a recency cap (e.g. 3 years) or a growth-adjusted scale if that matters.
export const MASE_MAX_CHANGES = 8;

/** "Far-out" shortcut threshold for |M error − K error|, per base. The 30-point % cut was chosen after seeing one contract;
 *  the Steps and MASE cuts were set without looking at data. Exploratory only. */
export const FAR_OUT: Record<ErrorBase, number> = { pct: 0.3, steps: 10, mase: 3 };

/** A miss in the base's units: 0.042 -> "4.2%" | "0.04 steps" | "0.04×". */
export function errTxt(v: number | null | undefined, base: ErrorBase, digits?: number): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "–";
  if (base === "pct") return `${(v * 100).toFixed(digits ?? 1)}%`;
  return `${v.toFixed(digits ?? 2)}${base === "steps" ? " steps" : "×"}`;
}

/** A difference of two misses with its sign: "+1.2 pp" | "-0.40 steps" | "+0.15×". */
export function signedErrTxt(v: number | null | undefined, base: ErrorBase): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "–";
  const sign = v > 0 ? "+" : v < 0 ? "-" : "";
  return sign + (base === "pct" ? `${(Math.abs(v) * 100).toFixed(1)} pp` : errTxt(Math.abs(v), base));
}

/** Name of the averaged miss: "absolute percentage error" | "error in Steps" | "scaled error (MASE)". */
export const errorName = (base: ErrorBase) => (base === "pct" ? "absolute percentage error" : base === "steps" ? "error in Steps" : "scaled error (MASE units)");

/** A gap between two misses in words, for sentences: "2.4%" | "0.40 steps" | "0.40 typical yearly changes". */
export const errWords = (v: number, base: ErrorBase) => (base === "mase" ? `${v.toFixed(2)} typical yearly changes` : errTxt(v, base));

/** Why a quarter has no scale under this base, in plain words. */
export const NEEDS: Record<ErrorBase, string> = {
  pct: "a nonzero reported value",
  steps: "a Kalshi ladder with two or more strikes",
  mase: `at least ${MASE_MIN_CHANGES} earlier same-period-last-year changes in the reported value (about two years of earlier quarters, or five earlier full years for a full-year row)`,
};

/** How a miss is scaled, in one paragraph. Shared by the report page and the PDF so they never disagree. */
export function errorBaseSentence(base: ErrorBase): string {
  if (base === "pct") return "Each forecast's absolute miss, |forecast − reported|, is divided by the size of the reported value, |reported|. Reported values of zero are excluded.";
  if (base === "steps") return "Each forecast's absolute miss, |forecast − reported|, is divided by Steps: the gap between neighbouring strikes on that event's Kalshi ladder (the median gap when the spacing is uneven). An error of 1.0 means one rung of the ladder.";
  return `Each forecast's absolute miss, |forecast − reported|, is divided by the MASE scale: the average absolute change in the reported value from the same period a year earlier, over the ${MASE_MAX_CHANGES} most recent such changes before this period for the same ticker and metric in the input (at least ${MASE_MIN_CHANGES} required). An error of 1.0 means a miss as large as the metric's typical yearly change.`;
}

/** Axis tick label without a unit word. */
export const tickTxt = (v: number, base: ErrorBase) => (base === "pct" ? `${Math.round(v * 100)}%` : base === "steps" ? `${+v.toFixed(2)}` : `${+v.toFixed(2)}×`);

/** Steps: median gap between neighbouring distinct strikes (median, so one wide tail rung doesn't set the ruler). Null below two strikes. */
export function ladderStep(strikes: readonly number[]): number | null {
  const s = [...new Set(strikes.filter(Number.isFinite))].sort((a, b) => a - b);
  if (s.length < 2) return null;
  const gaps = s.slice(1).map((x, i) => x - s[i]).sort((a, b) => a - b);
  const mid = gaps.length >> 1;
  return gaps.length % 2 ? gaps[mid] : (gaps[mid - 1] + gaps[mid]) / 2;
}

/**
 * MASE scale for every match key ("TICKER|metric|YYYY|Qn", as ingest normalizes it) in the file.
 * Scale = mean |A(y, q) − A(y − 1, q)| over the latest MASE_MAX_CHANGES periods strictly before the target,
 * from the same ticker and metric, with quarterly and full-year (Q0) series kept apart. Null when fewer
 * than MASE_MIN_CHANGES changes exist or every change is zero. Rows without a reported value only ask.
 */
export function maseScales(points: readonly { matchKey: string; A: number | null }[]): Map<string, number | null> {
  const parse = (key: string) => {
    const [ticker, metric, year, q] = key.split("|");
    return { series: `${ticker}|${metric}`, period: Number(year) * 10 + Number(q?.slice(1)) };
  };
  const series = new Map<string, Map<number, number>>(); // "ticker|metric" -> year*10+quarter -> A (last one wins)
  for (const p of points) {
    if (p.A === null || !Number.isFinite(p.A)) continue;
    const { series: id, period } = parse(p.matchKey);
    if (!Number.isFinite(period)) continue;
    const s = series.get(id) ?? new Map<number, number>();
    s.set(period, p.A);
    series.set(id, s);
  }
  const out = new Map<string, number | null>();
  for (const { matchKey: key } of points) {
    if (out.has(key)) continue;
    const { series: id, period: target } = parse(key);
    const s = series.get(id), annual = target % 10 === 0;
    const changes = s && Number.isFinite(target) ? [...s.keys()]
      .filter((k) => k < target && (k % 10 === 0) === annual && s.has(k - 10))
      .sort((a, b) => b - a).slice(0, MASE_MAX_CHANGES)
      .map((k) => Math.abs(s.get(k)! - s.get(k - 10)!)) : [];
    const scale = changes.length ? changes.reduce((a, b) => a + b, 0) / changes.length : 0;
    out.set(key, changes.length >= MASE_MIN_CHANGES && scale > 0 ? scale : null);
  }
  return out;
}
