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
export function AccuracyOverview({ res, method }: { res: PipelineResult; method: KMethod }) {
  const points = useMemo<Point[]>(() => res.rows.flatMap((row) => {
    if (row.status !== "scored" || !row.row || !row.k || !row.input || row.input.A === null || row.input.A === 0) return [];
    const K = method === "median" ? row.k.KMedianInterp : row.input.K;
    if (K === null) return [];
    const denominator = Math.abs(row.input.A);
    const reportTs = row.input.reportTs ?? null;
    const days = reportTs === null ? null : (reportTs - asOfFor(row.row)) / 86400;
    return [{ m: Math.abs(row.input.M - row.input.A) / denominator, k: Math.abs(K - row.input.A) / denominator, days }];
  }), [method, res.rows]);
  const all = summary(points);
  return <section className="mt-accuracy" aria-labelledby="accuracy-title">
    <div><h3 id="accuracy-title">Overall accuracy</h3><p>Every M Science publication is one comparison with Kalshi at that exact timestamp.</p></div>
    {all.n ? <>
      <div className="mt-accuracy-kpis"><div><span>M Science closer</span><b>{Math.round((all.wins ?? 0) * 100)}%</b><small>{Math.round((all.wins ?? 0) * all.n)} of {all.n} estimates</small></div><div><span>Average M Science error</span><b>{pctTxt(all.m!)}</b><small>distance from actual</small></div><div><span>Average Kalshi error</span><b>{pctTxt(all.k!)}</b><small>at publication time</small></div><div><span>Average advantage</span><b>{all.advantage! >= 0 ? "M Science " : "Kalshi "}{pctTxt(Math.abs(all.advantage!))}</b><small>lower error on average</small></div></div>
      <div className="mt-timing"><h4>Accuracy by publication timing</h4><p>Each row still counts every individual estimate; the timing is measured before that quarter’s report date.</p><table className="mt-table"><thead><tr><th>Published before report</th><th className="num">Estimates</th><th className="num">M Science closer</th><th className="num">M Science error</th><th className="num">Kalshi error</th><th className="num">Advantage</th></tr></thead><tbody>{WINDOWS.map((w) => { const s = summary(points.filter((p) => p.days !== null && p.days >= w.lo && p.days <= w.hi)); return <tr key={w.label}><td>{w.label}</td><td className="num">{s.n}</td><td className="num">{s.wins === null ? "–" : `${Math.round(s.wins * 100)}%`}</td><td className="num">{s.m === null ? "–" : pctTxt(s.m)}</td><td className="num">{s.k === null ? "–" : pctTxt(s.k)}</td><td className="num">{s.advantage === null ? "–" : `${s.advantage >= 0 ? "M Science " : "Kalshi "}${pctTxt(Math.abs(s.advantage))}`}</td></tr>; })}</tbody></table></div>
    </> : <p>No reported estimates are available to compare yet.</p>}
  </section>;
}
