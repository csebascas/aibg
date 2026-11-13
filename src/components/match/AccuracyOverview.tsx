import { useMemo } from "react";
import type { PipelineResult } from "../../lib/pipeline";
import { asOfFor } from "../../lib/prices";
import type { KMethod } from "./Results";
import { pctTxt } from "./shared";

type Point = { m: number; k: number; days: number | null };
const WINDOWS = [{ label: "61–90 days", lo: 61, hi: 90 }, { label: "31–60 days", lo: 31, hi: 60 }, { label: "15–30 days", lo: 15, hi: 30 }, { label: "8–14 days", lo: 8, hi: 14 }, { label: "3–7 days", lo: 3, hi: 7 }];

function summary(points: Point[]) {
  const n = points.length, mWins = points.filter((p) => p.m < p.k).length;
  const m = n ? points.reduce((s, p) => s + p.m, 0) / n : null;
  const k = n ? points.reduce((s, p) => s + p.k, 0) / n : null;
  return { n, wins: n ? mWins / n : null, m, k, advantage: m === null || k === null ? null : k - m };
}

/** Main answer: each M Science publication is one observation, never collapsed. */
export function AccuracyOverview({ res, method, excludedKeys }: { res: PipelineResult; method: KMethod; excludedKeys: Set<string> }) {
  const hasDateOnly = res.rows.some((row) => row.status === "scored" && !excludedKeys.has(row.key) && row.row?.dateOnly);
  const points = useMemo<Point[]>(() => res.rows.flatMap((row) => {
    if (excludedKeys.has(row.key) || row.status !== "scored" || !row.row || !row.k || !row.input || row.input.A === null || row.input.A === 0) return [];
    const K = method === "median" ? row.k.KMedianInterp : row.input.K;
    if (K === null) return [];
    const denominator = Math.abs(row.input.A);
    const reportTs = row.input.reportTs ?? null;
    const days = reportTs === null ? null : (reportTs - asOfFor(row.row)) / 86400;
    return [{ m: Math.abs(row.input.M - row.input.A) / denominator, k: Math.abs(K - row.input.A) / denominator, days }];
  }), [excludedKeys, method, res.rows]);
  const all = summary(points);
  const timing = useMemo(() => WINDOWS.map((w) => ({ window: w, result: summary(points.filter((p) => p.days !== null && p.days >= w.lo && p.days <= w.hi)) })), [points]);
  const matchedQuarters = new Set(res.rows.filter((r) => !excludedKeys.has(r.key) && (r.status === "scored" || r.status === "unreported" || r.status === "k_failed")).map((r) => r.key)).size;
  const settledQuarters = new Set(res.rows.filter((r) => !excludedKeys.has(r.key) && r.status === "scored").map((r) => r.key)).size;
  const excludedPublications = res.rows.filter((r) => excludedKeys.has(r.key) && r.status === "scored").length;
  const maxError = Math.max(all.m ?? 0, all.k ?? 0, .001), maxAdvantage = Math.max(...timing.map((t) => Math.abs(t.result.advantage ?? 0)), .001);
  return <section className="mt-accuracy" aria-labelledby="accuracy-title">
    <div><h3 id="accuracy-title">Overall accuracy</h3><p><b>{matchedQuarters}</b> matched contract-quarters · <b>{settledQuarters}</b> settled quarters with actuals · Kalshi is sampled at the supplied publication time{hasDateOnly ? ", with date-only rows using the prior market close" : ""}.</p>{excludedKeys.size > 0 && <p className="mt-filter-live"><b>Live filtered view:</b> {excludedKeys.size} contract-quarter{excludedKeys.size === 1 ? " is" : "s are"} excluded, removing {excludedPublications} publication{excludedPublications === 1 ? "" : "s"} from every number and chart in this overview.</p>}</div>
    {all.n ? <>
      <div className="mt-accuracy-kpis"><div><span>M Science closer</span><b>{Math.round((all.wins ?? 0) * 100)}%</b><small>{Math.round((all.wins ?? 0) * all.n)} of {all.n} estimates</small></div><div><span>Average M Science error</span><b>{pctTxt(all.m!)}</b><small>distance from actual</small></div><div><span>Average Kalshi error</span><b>{pctTxt(all.k!)}</b><small>at publication time</small></div><div><span>Average advantage</span><b>{all.advantage! >= 0 ? "M Science " : "Kalshi "}{pctTxt(Math.abs(all.advantage!))}</b><small>lower error on average</small></div></div>
      <div className="mt-overview-graphs"><div><h4>Average error</h4><div className="mt-error-bar"><span>M Science</span><i><b className="m" style={{ width: `${((all.m ?? 0) / maxError) * 100}%` }} /></i><strong>{pctTxt(all.m!)}</strong></div><div className="mt-error-bar"><span>Kalshi</span><i><b className="k" style={{ width: `${((all.k ?? 0) / maxError) * 100}%` }} /></i><strong>{pctTxt(all.k!)}</strong></div></div><div><h4>Advantage by timing</h4><div className="mt-advantage-bars">{timing.map(({ window, result }) => <div key={window.label}><span>{window.label}</span><i><b className={result.advantage !== null && result.advantage >= 0 ? "m" : "k"} style={{ width: `${(Math.abs(result.advantage ?? 0) / maxAdvantage) * 100}%` }} /></i><strong>{result.advantage === null ? "–" : `${result.advantage >= 0 ? "M" : "K"} ${pctTxt(Math.abs(result.advantage))}`}</strong></div>)}</div></div></div>
      <div className="mt-timing"><h4>Accuracy by publication timing</h4><p>Each row still counts every individual estimate; the timing is measured before that quarter’s report date.</p><table className="mt-table"><thead><tr><th>Published before report</th><th className="num">Estimates</th><th className="num">M Science closer</th><th className="num">M Science error</th><th className="num">Kalshi error</th><th className="num">Advantage</th></tr></thead><tbody>{timing.map(({ window, result: s }) => <tr key={window.label}><td>{window.label}</td><td className="num">{s.n}</td><td className="num">{s.wins === null ? "–" : `${Math.round(s.wins * 100)}%`}</td><td className="num">{s.m === null ? "–" : pctTxt(s.m)}</td><td className="num">{s.k === null ? "–" : pctTxt(s.k)}</td><td className="num">{s.advantage === null ? "–" : `${s.advantage >= 0 ? "M Science " : "Kalshi "}${pctTxt(Math.abs(s.advantage))}`}</td></tr>)}</tbody></table></div>
    </> : <p>No reported estimates are available to compare yet.</p>}
  </section>;
}
