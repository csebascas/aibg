import { useMemo } from "react";
import { byPeriod, byVolume, perQuarter, summarize, type SideOfK, type Summary } from "../../lib/breakouts";
import { ERROR_BASES, errorBaseInfo, errTxt, NEEDS, type ErrorBase } from "../../lib/errorBase";
import { HINT_BELOW, scaleFor } from "../../lib/mkTests";
import type { PipelineResult } from "../../lib/pipeline";
import { comparisonInputs, observations, type KMethod } from "../../lib/scoring";
import { compact, pTxt } from "./shared";

// The answers the team asked for, first: is M Science on the right side of Kalshi more than half the time,
// who is closer, and does that change with timing or with how much the contract traded.

const rate = (s: SideOfK) => (s.rate === null ? "–" : `${Math.round(s.rate * 100)}%`);
const sideCell = (s: SideOfK) => (s.n ? `${rate(s)} (${s.hits}/${s.n})` : "–");

function Row({ label, sub, s, base }: { label: string; sub?: string; s: Summary; base: ErrorBase }) {
  return <tr>
    <td>{label}{sub && <small className="mt-sub">{sub}</small>}</td>
    <td className="num">{s.n}</td>
    <td className="num">{sideCell(s.side)}</td>
    <td className="num">{s.mCloser === null ? "–" : `${Math.round(s.mCloser * 100)}%`}</td>
    <td className="num">{errTxt(s.mErr, base)}</td>
    <td className="num">{errTxt(s.kErr, base)}</td>
  </tr>;
}

const HEAD = <thead><tr><th scope="col">Group</th><th scope="col" className="num">Quarters</th><th scope="col" className="num">Right side of Kalshi</th><th scope="col" className="num">M Science closer</th><th scope="col" className="num">M Science off by</th><th scope="col" className="num">Kalshi off by</th></tr></thead>;

export function Headline({ res, method, base, excluded }: { res: PipelineResult; method: KMethod; base: ErrorBase; excluded: Set<string> }) {
  const obs = useMemo(() => observations(res, method, excluded, base), [res, method, excluded, base]);
  const info = errorBaseInfo(base);
  // Linked quarters with a market estimate and a reported value that this base cannot score: shown, never dropped silently.
  const noScale = useMemo(() => new Set(comparisonInputs(res, method, excluded)
    .filter((i) => i.K !== null && i.A !== null && scaleFor(i, base) === null).map((i) => i.matchKey)).size, [res, method, excluded, base]);
  const noScaleNote = noScale > 0 && <p className="muted"><b>{noScale} linked contract-{noScale === 1 ? "quarter" : "quarters"} left out</b> because {info.label} needs {NEEDS[base]}. Another error base can include {noScale === 1 ? "it" : "them"}.</p>;
  const quarters = useMemo(() => summarize(perQuarter(obs)), [obs]);
  const pubs = useMemo(() => summarize(obs), [obs]);
  const periods = useMemo(() => byPeriod(obs), [obs]);
  const volume = useMemo(() => byVolume(obs), [obs]);
  if (!obs.length) return <section className="card card-pad"><h3>Results</h3><p>No included estimates have a usable Kalshi estimate for this method, a reported value, and a {info.label} scale ({info.label} needs {NEEDS[base]}). Try another error base.</p>{noScaleNote}</section>;
  const side = quarters.side;

  return <section className="mt-headline" aria-labelledby="headline-title">
    <h3 id="headline-title">Results</h3>
    <p>{quarters.n} contract-quarters, {pubs.n} M Science estimates. M is the M Science forecast, K is the market forecast at the observation cutoff, and A is the reported outcome. Each miss |forecast − A| is divided by the <b>error base ({info.label})</b>: {info.what}. Misses are then averaged within a quarter.{excluded.size > 0 && <b> {excluded.size} contract-quarters left out.</b>}</p>
    {noScaleNote}
    <div className="mt-kpis">
      <div className="mt-kpi lead">
        <span>Right side of Kalshi</span>
        <b>{rate(side)}</b>
        <small>{side.n ? `${side.hits} of ${side.n} non-tied quarters. Exact test against 50% (p = ${pTxt(side.p)}).` : "No non-tied quarters."}</small>
      </div>
      <div className="mt-kpi"><span>M Science closer than Kalshi</span><b>{quarters.mCloser === null ? "–" : `${Math.round(quarters.mCloser * 100)}%`}</b><small>of quarters</small></div>
      <div className="mt-kpi"><span>M Science off by</span><b className="m">{errTxt(quarters.mErr, base)}</b><small>average, in {info.unit}</small></div>
      <div className="mt-kpi"><span>Kalshi off by</span><b className="k">{errTxt(quarters.kErr, base)}</b><small>average, in {info.unit}</small></div>
    </div>
    <p className="muted"><b>Right side of Kalshi</b> means M Science and the reported value were on the same side of Kalshi after averaging their signed gaps from Kalshi within each quarter. Each gap is divided by the error base before averaging; the base is the same for every estimate in a quarter, so it never flips a sign. Exact ties are left out. Per estimate: {sideCell(pubs.side)}.</p>
    {quarters.n < HINT_BELOW && <p className="mt-warn"><b>Only {quarters.n} quarters.</b> Treat the estimates as exploratory at this sample size.</p>}

    <BaseBars res={res} method={method} base={base} excluded={excluded} />

    <div className="mt-two">
      <div>
        <h4>By timing</h4>
        <div className="mt-scroll"><table className="mt-table">{HEAD}<tbody>
          {periods.map((p) => <Row key={p.period.id} label={p.period.label} sub="the report" s={p.quarters} base={base} />)}
        </tbody></table></div>
        <p className="muted">One observation per quarter in each window. Lead time is measured to midnight UTC on the indexed report day. Only observations 1–90 elapsed days earlier enter this breakdown. A quarter may appear in multiple windows.</p>
      </div>
      <div>
        <h4>By how much the contract traded</h4>
        <div className="mt-scroll"><table className="mt-table">{HEAD}<tbody>
          {volume.groups.map((g) => <Row key={g.id} label={g.label} sub={g.range ? `${compact(g.range[0], 1)}–${compact(g.range[1], 1)} contracts` : undefined} s={g.summary} base={base} />)}
        </tbody></table></div>
        <p className="muted">Thirds are ranked within this file by each quarter&rsquo;s average cumulative trading volume across its estimate times. Quarters with the same volume can fall in different thirds.</p>
      </div>
    </div>
  </section>;
}

/** The three headline numbers under every error base, side by side: one small bar chart per base. */
function BaseBars({ res, method, base, excluded }: { res: PipelineResult; method: KMethod; base: ErrorBase; excluded: Set<string> }) {
  const runs = useMemo(() => ERROR_BASES.map((b) => ({ b, s: summarize(perQuarter(observations(res, method, excluded, b.id))) })), [res, method, excluded]);
  const bar = (cls: string, frac: number, txt: string, label: string, tip: string, mid?: boolean) => <div className="mt-base-bar" title={tip}>
    <span>{label}</span><i>{mid && <em aria-hidden="true" />}<b className={cls} style={{ width: `${Math.max(0, Math.min(1, frac)) * 100}%` }} /></i><strong>{txt}</strong>
  </div>;
  return <div className="mt-base-compare">
    <h4>Same results under each error base</h4>
    <div className="mt-base-panels">
      {runs.map(({ b, s }) => {
        const max = Math.max(s.mErr ?? 0, s.kErr ?? 0) || 1;
        return <div key={b.id} className={`mt-base-panel${b.id === base ? " sel" : ""}`}>
          <h5>{b.label}{b.id === base && <small> · selected</small>}</h5>
          <small className="muted">{s.n} quarters · misses in {b.unit}</small>
          {s.n === 0 ? <p className="muted">No quarters this base can score.</p> : <>
            {bar("c", s.mCloser ?? 0, s.mCloser === null ? "–" : `${Math.round(s.mCloser * 100)}%`, "M Science closer", `M Science was closer than Kalshi on ${s.mCloser === null ? "–" : Math.round(s.mCloser * 100)}% of ${s.n} quarters. The tick marks 50%.`, true)}
            {bar("m", (s.mErr ?? 0) / max, errTxt(s.mErr, b.id), "M Science off by", `M Science's average miss: ${errTxt(s.mErr, b.id)} (${b.unit})`)}
            {bar("k", (s.kErr ?? 0) / max, errTxt(s.kErr, b.id), "Kalshi off by", `Kalshi's average miss: ${errTxt(s.kErr, b.id)} (${b.unit})`)}
          </>}
        </div>;
      })}
    </div>
    <div className="legend"><span><i style={{ height: 10, border: 0, borderRadius: 3, background: "var(--ink-2)" }} />M Science closer (% of quarters, tick = 50%)</span><span><i className="sw" style={{ background: "var(--client)" }} />M Science average miss</span><span><i className="sw" style={{ background: "var(--kalshi)" }} />Kalshi average miss</span></div>
    <p className="muted">Each base is a different ruler, so compare M Science and Kalshi inside one panel, not bar lengths across panels. Shorter miss bars are better. Quarter counts differ because each base only scores the quarters it can ({ERROR_BASES.map((b) => `${b.label} needs ${NEEDS[b.id]}`).join("; ")}).</p>
  </div>;
}
