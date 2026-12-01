import { useMemo, useState } from "react";
import { kalshiEventUrl } from "../../lib/matchIndex";
import { openExternal } from "../../lib/openExternal";
import type { PipelineResult, PipelineRow } from "../../lib/pipeline";
import { errorBaseInfo, errTxt, errWords, type ErrorBase } from "../../lib/errorBase";
import { comparisons, type KMethod } from "../../lib/scoring";
import { AtThatMoment } from "./AtThatMoment";
import { compact, utc } from "./shared";
import { PdfChart } from "./PdfChart";
import { Rebuild } from "./Rebuild";

type Moment = { row: PipelineRow; at: number; M: number; K: number; A: number; delta: number; mErr: number; kErr: number };

function momentsFor(res: PipelineResult, contractKey: string, method: KMethod, base: ErrorBase): Moment[] {
  return comparisons(res, method, undefined, base).filter(({ row }) => row.key === contractKey).map(({ row, input, score }) => ({
    row, at: row.k!.T, M: input.M, K: input.K, A: input.A, delta: score.mMinusK, mErr: score.absErrM, kErr: score.absErrK,
  })).sort((a, b) => a.at - b.at);
}

export function ContractQuarterDetail({ res, contractKey, method, base }: { res: PipelineResult; contractKey: string; method: KMethod; base: ErrorBase }) {
  const moments = useMemo(() => momentsFor(res, contractKey, method, base), [res, contractKey, method, base]);
  const [activeLine, setActiveLine] = useState<number | null>(null);
  const active = moments.find((m) => m.row.row?.line === activeLine) ?? moments.at(-1) ?? null;
  if (!active) return <aside className="mt-inspector-empty"><h3>No scored estimates</h3><p>This contract-quarter needs a usable Kalshi estimate for the selected method, a reported value, and a {errorBaseInfo(base).label} scale. Try another error base.</p></aside>;
  const maxError = Math.max(base === "pct" ? .005 : .05, ...moments.flatMap((m) => [m.mErr, m.kErr]));
  const scale = active.row.input ? { pct: Math.abs(active.A), steps: active.row.input.step, mase: active.row.input.maseScale }[base] : null;
  const first = moments[0].at, span = moments.at(-1)!.at - first;
  const x = (m: Moment) => 38 + (span === 0 ? 245 : ((m.at - first) * 490) / span);
  const y = (error: number) => 142 - (error / maxError) * 104;
  const line = (field: "mErr" | "kErr") => moments.map((m, i) => `${i ? "L" : "M"}${x(m)},${y(m[field])}`).join(" ");
  const pick = (m: Moment) => setActiveLine(m.row.row!.line);
  const published = (m: Moment) => m.row.row?.dateOnly ? `${m.row.row.estimateDate} · date only` : utc(m.at);
  const timing = moments.some((m) => m.row.row?.dateOnly) ? "Date-only estimates use Kalshi prices as of 11:59 p.m. New York time the previous day." : "Kalshi is measured at the supplied timestamp. Raw export timestamps represent the last modification.";
  const strikes = active.row.k!.snapshot.strikes;
  const priced = strikes.filter((strike) => strike.p !== null).length;
  const stale = strikes.filter((strike) => strike.p !== null && strike.stale).length;
  return <section className="mt-quarter-detail" aria-labelledby="contract-detail-title">
    <header><div className="mt-quarter-title-row"><div><h3 id="contract-detail-title">{active.row.keyDisplay}</h3><p>{moments.length} M Science {moments.length === 1 ? "estimate" : "estimates"}. {timing}</p></div><a className="btn mt-kalshi-button" href={kalshiEventUrl(active.row.event!.eventTicker)} target="_blank" rel="noreferrer" onClick={(e) => { e.preventDefault(); openExternal(kalshiEventUrl(active.row.event!.eventTicker)); }}>Open on Kalshi ↗</a></div></header>
    <p className="mt-k-method">{method === "median" ? "The 50% threshold is the point where the cleaned Kalshi price ladder crosses 50%." : "The distribution mean is the center of the fitted normal curve."} {priced - stale} of {strikes.length} strikes had fresh prices{stale ? `. ${stale} stale ${stale === 1 ? "price was" : "prices were"} excluded` : ""}.</p>
    <div className="mt-forecast-cards" aria-label="Selected forecast comparison"><div><span>M Science estimate</span><b>{compact(active.M)}</b></div><div><span>Kalshi market estimate</span><b>{compact(active.K)}</b><small>as of {utc(active.at)}</small></div><div><span>Actual reported</span><b>{compact(active.A)}</b></div></div>
    <div className="mt-quarter-chart"><div className="mt-chart-title"><b>Distance from actual</b><span>Lower is closer</span></div>
      <svg viewBox="0 0 570 180" role="img" aria-label={`M Science and Kalshi error over time, in ${errorBaseInfo(base).unit}. The publication buttons below give the data values.`}>
        <line x1="38" x2="528" y1={y(0)} y2={y(0)} className="mt-q-actual" /><text x="8" y={y(maxError) + 4}>{errTxt(maxError, base)}</text><text x="15" y={y(0) + 4}>0</text>
        <path d={line("kErr")} className="mt-q-k" /><path d={line("mErr")} className="mt-q-m" />
        {moments.map((m, i) => <g key={m.row.row!.line} onClick={() => pick(m)} className="mt-q-point">
          <circle cx={x(m)} cy={y(m.kErr)} r="4" className="mt-q-k-fill" /><rect x={x(m) - 4} y={y(m.mErr) - 4} width="8" height="8" className="mt-q-m-fill" />
          {(i === 0 || (span > 0 && i === moments.length - 1)) && <text x={x(m)} y="171" textAnchor="middle">{new Date(m.at * 1000).toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" })}</text>}
        </g>)}
      </svg>
      <div className="mt-quarter-legend"><span><i className="mt-q-m-fill" />M Science error</span><span><i className="mt-q-k-fill" />Kalshi error at publish</span><span><i className="mt-q-actual-swatch" />Actual = 0 error</span></div>
      <p className="muted">Error = |forecast − actual| ÷ {base === "pct" ? "|actual|" : errorBaseInfo(base).label}{scale != null && base !== "pct" ? ` (${compact(scale)} for this quarter)` : ""}: {errorBaseInfo(base).what}.</p>
    </div>
    <div className="mt-timeline-labels" aria-hidden="true"><span>Published</span><span>M Science</span><span>Kalshi then</span><span>Actual</span><span>Result</span></div>
    <div className="mt-timeline" role="group" aria-label="Estimate timeline">{moments.map((m) => {
      const by = (v: number) => base === "pct" ? `${errTxt(v, base)} of actual` : errWords(v, base);
      const result = m.delta < 0 ? `M Science closer by ${by(-m.delta)}` : m.delta > 0 ? `Kalshi closer by ${by(m.delta)}` : "Same miss";
      return <button type="button" key={m.row.row!.line} aria-pressed={m === active} className={m === active ? "active" : ""} onClick={() => pick(m)}>
        <span>{published(m)}</span><b><small>M Science </small>{compact(m.M)}</b><b><small>Kalshi </small>{compact(m.K)}</b><b><small>Actual </small>{compact(m.A)}</b>
        <strong className={m.delta < 0 ? "win-m" : m.delta > 0 ? "win-k" : ""}>{result}</strong>
      </button>;
    })}</div>
    <div className="mt-selected-moment" aria-live="polite"><span>Selected estimate</span><b>{published(active)}</b></div>
    <Rebuild row={active.row} method={method} base={base} />
    <details className="mt-how mt-price-evidence"><summary><b>View every Kalshi &ldquo;above X?&rdquo; price used at this time</b></summary><AtThatMoment row={active.row} method={method} /></details>
    <PdfChart row={active.row} />
  </section>;
}
