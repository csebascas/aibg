import { useEffect, useMemo, useState } from "react";
import { kalshiEventUrl } from "../../lib/matchIndex";
import { openExternal } from "../../lib/openExternal";
import type { PipelineResult, PipelineRow } from "../../lib/pipeline";
import { asOfFor } from "../../lib/prices";
import type { KMethod } from "./Results";
import { AtThatMoment } from "./AtThatMoment";
import { compact, pctTxt, ppTxt, utc } from "./shared";
import { PdfChart } from "./PdfChart";

type Moment = { row: PipelineRow; at: number; M: number; K: number; A: number; delta: number };

function MarketEstimateEvidence({ row, method }: { row: PipelineRow; method: KMethod }) {
  const k = row.k;
  if (!k) return null;
  const priced = k.snapshot.strikes.filter((s) => s.p !== null).length;
  const staleOrEmpty = k.snapshot.strikes.filter((s) => s.stale).length;
  const fit = k.fit;
  const crossing = (() => {
    for (let i = 1; i < fit.rows.length; i++) if (fit.rows[i - 1].clean >= .5 && fit.rows[i].clean <= .5) return [fit.rows[i - 1], fit.rows[i]] as const;
    return null;
  })();
  const p = (v: number) => `${Math.round(v * 100)}%`;
  return <div className="mt-market-evidence">
    <b>Kalshi evidence at {utc(k.T)}</b>
    <span>{priced} of {k.snapshot.strikes.length} strikes had a usable price; {staleOrEmpty} {staleOrEmpty === 1 ? "was" : "were"} stale or empty.</span>
    {method === "median" && crossing ? <span>The cleaned chance falls from {p(crossing[0].clean)} above {compact(crossing[0].strike)} to {p(crossing[1].clean)} above {compact(crossing[1].strike)}; their 50% crossing is {compact(k.KMedianInterp)}.</span> : <span>{method === "pdf" ? "The displayed market estimate is the mean of the fitted probability curve." : "The 50% crossing is outside the priced strikes, so this estimate cannot be read directly from the ladder."}</span>}
  </div>;
}

function momentsFor(res: PipelineResult, contractKey: string, method: KMethod): Moment[] {
  return res.rows.flatMap((row) => {
    if (row.key !== contractKey || row.status !== "scored" || !row.row || !row.k || !row.input || (row.input.A === null || row.input.A === 0)) return [];
    const K = method === "median" ? row.k.KMedianInterp : row.input.K;
    if (K === null) return [];
    const A = Math.abs(row.input.A);
    return [{ row, at: asOfFor(row.row), M: row.input.M, K, A: row.input.A, delta: Math.abs(row.input.M - row.input.A) / A - Math.abs(K - row.input.A) / A }];
  }).sort((a, b) => a.at - b.at);
}

export function ContractQuarterDetail({ res, contractKey, method, onTrace }: { res: PipelineResult; contractKey: string; method: KMethod; onTrace: (key: string) => void }) {
  const moments = useMemo(() => momentsFor(res, contractKey, method), [res, contractKey, method]);
  const [activeLine, setActiveLine] = useState<number | null>(null);
  useEffect(() => setActiveLine(moments.at(-1)?.row.row?.line ?? null), [contractKey, moments]);
  const active = moments.find((m) => m.row.row?.line === activeLine) ?? moments.at(-1) ?? null;
  if (!active) return <aside className="mt-inspector-empty"><h3>No scored estimates</h3><p>A percentage comparison requires a usable market estimate and a nonzero reported value.</p></aside>;
  const errors = moments.map((m) => ({ m: Math.abs(m.M - m.A) / Math.abs(m.A), k: Math.abs(m.K - m.A) / Math.abs(m.A) }));
  const maxError = Math.max(.005, ...errors.flatMap((e) => [e.m, e.k]));
  const x = (i: number) => 38 + (moments.length === 1 ? 245 : (i * 490) / (moments.length - 1));
  const y = (error: number) => 142 - (error / maxError) * 104;
  const line = (field: "m" | "k") => errors.map((e, i) => `${i ? "L" : "M"}${x(i)},${y(e[field])}`).join(" ");
  const pick = (m: Moment) => { setActiveLine(m.row.row!.line); onTrace(m.row.keyDisplay); };
  const published = (m: Moment) => m.row.row?.dateOnly ? `${m.row.row.estimateDate} · prior close` : utc(m.at).replace(" UTC", "");
  const timing = moments.some((m) => m.row.row?.dateOnly) ? "Kalshi uses the supplied time where available; date-only rows use the prior market close" : "Kalshi sampled at each exact publication time";
  return <section className="mt-quarter-detail" aria-live="polite">
    <header><div className="mt-quarter-title-row"><div><h3>{active.row.keyDisplay}</h3><p>{moments.length} M Science {moments.length === 1 ? "estimate" : "estimates"} · {timing}</p></div><a className="btn mt-kalshi-button" href={kalshiEventUrl(active.row.event!.eventTicker)} target="_blank" rel="noreferrer" onClick={(e) => { e.preventDefault(); openExternal(kalshiEventUrl(active.row.event!.eventTicker)); }}>Open on Kalshi ↗</a></div></header>
    <p className="mt-k-method"><b>How Kalshi becomes a number:</b> it lists several &ldquo;above X?&rdquo; contracts. {method === "median" ? "The market estimate is the strike where the probability ladder crosses 50%." : "The market estimate is the mean of a normal distribution fitted to the ladder."} It never uses a price from after the M Science publication.</p>
    <MarketEstimateEvidence row={active.row} method={method} />
    <div className="mt-forecast-cards" aria-label="Selected forecast comparison"><div><span>M Science estimate</span><b>{compact(active.M)}</b></div><div><span>Kalshi market estimate</span><b>{compact(active.K)}</b><small>at {published(active)}</small></div><div><span>Actual reported</span><b>{compact(active.A)}</b></div></div>
    <div className="mt-quarter-chart"><div className="mt-chart-title"><b>Distance from actual</b><span>Lower is closer</span></div><svg viewBox="0 0 570 180" role="img" aria-label="M Science and Kalshi percentage error at each publication time; lower values are closer to actual"><line x1="38" x2="528" y1={y(0)} y2={y(0)} className="mt-q-actual" /><text x="8" y={y(maxError) + 4}>{pctTxt(maxError)}</text><text x="15" y={y(0) + 4}>0%</text><path d={line("k")} className="mt-q-k" /><path d={line("m")} className="mt-q-m" />{moments.map((m, i) => <g key={m.row.row!.line} onClick={() => pick(m)} className="mt-q-point"><circle cx={x(i)} cy={y(errors[i].k)} r="4" className="mt-q-k-fill" /><rect x={x(i) - 4} y={y(errors[i].m) - 4} width="8" height="8" className="mt-q-m-fill" /><text x={x(i)} y="171" textAnchor="middle">{new Date(m.at * 1000).toLocaleDateString(undefined, { month: "short", day: "numeric" })}</text></g>)}</svg><div className="mt-quarter-legend"><span><i className="mt-q-m-fill" />M Science error</span><span><i className="mt-q-k-fill" />Kalshi error at publish</span><span><i className="mt-q-actual-swatch" />Actual = 0% error</span></div></div>
    <div className="mt-timeline-labels"><span>Published</span><span>M Science</span><span>Kalshi then</span><span>Actual</span><span>Result</span></div><div className="mt-timeline" role="list" aria-label="Estimate timeline">{moments.map((m) => <button key={m.row.row!.line} role="listitem" className={m.row.row!.line === activeLine ? "active" : ""} onClick={() => pick(m)}><time>{published(m)}</time><b>{compact(m.M)}</b><span><b>{compact(m.K)}</b></span><span><b>{compact(m.A)}</b></span><strong className={m.delta < 0 ? "win-m" : m.delta > 0 ? "win-k" : ""}>{m.delta < 0 ? `M Science closer · ${ppTxt(Math.abs(m.delta))}` : m.delta > 0 ? `Kalshi closer · ${ppTxt(m.delta)}` : "Same miss"}</strong></button>)}</div>
    <div className="mt-selected-moment"><span>Selected estimate</span><b>{published(active)}</b><span>M Science <b>{compact(active.M)}</b> · Kalshi then <b>{compact(active.K)}</b> · actual <b>{compact(active.A)}</b></span></div>
    <details className="mt-how mt-price-evidence"><summary><b>View every Kalshi &ldquo;above X?&rdquo; price used at this time</b></summary><AtThatMoment row={active.row} /></details>
    <PdfChart row={active.row} />
  </section>;
}
