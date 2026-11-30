import { useMemo } from "react";
import { byPeriod, byVolume, perQuarter, summarize, type SideOfK, type Summary } from "../../lib/breakouts";
import { HINT_BELOW } from "../../lib/mkTests";
import type { PipelineResult } from "../../lib/pipeline";
import { observations, type KMethod } from "../../lib/scoring";
import { compact, pTxt, pctTxt } from "./shared";

// The answers the team asked for, first: is M Science on the right side of Kalshi more than half the time,
// who is closer, and does that change with timing or with how much the contract traded.

const rate = (s: SideOfK) => (s.rate === null ? "–" : `${Math.round(s.rate * 100)}%`);
const sideCell = (s: SideOfK) => (s.n ? `${rate(s)} (${s.hits}/${s.n})` : "–");

function Row({ label, sub, s }: { label: string; sub?: string; s: Summary }) {
  return <tr>
    <td>{label}{sub && <small className="mt-sub">{sub}</small>}</td>
    <td className="num">{s.n}</td>
    <td className="num">{sideCell(s.side)}</td>
    <td className="num">{s.mCloser === null ? "–" : `${Math.round(s.mCloser * 100)}%`}</td>
    <td className="num">{pctTxt(s.mErr)}</td>
    <td className="num">{pctTxt(s.kErr)}</td>
  </tr>;
}

const HEAD = <thead><tr><th scope="col">Group</th><th scope="col" className="num">Quarters</th><th scope="col" className="num">Right side of Kalshi</th><th scope="col" className="num">M Science closer</th><th scope="col" className="num">M Science off by</th><th scope="col" className="num">Kalshi off by</th></tr></thead>;

export function Headline({ res, method, excluded }: { res: PipelineResult; method: KMethod; excluded: Set<string> }) {
  const obs = useMemo(() => observations(res, method, excluded), [res, method, excluded]);
  const quarters = useMemo(() => summarize(perQuarter(obs)), [obs]);
  const pubs = useMemo(() => summarize(obs), [obs]);
  const periods = useMemo(() => byPeriod(obs), [obs]);
  const volume = useMemo(() => byVolume(obs), [obs]);
  if (!obs.length) return <section className="card card-pad"><h3>Results</h3><p>No included estimates have both a usable Kalshi estimate for this method and a nonzero reported value.</p></section>;
  const side = quarters.side;

  return <section className="mt-headline" aria-labelledby="headline-title">
    <h3 id="headline-title">Results</h3>
    <p>{quarters.n} contract-quarters, {pubs.n} M Science estimates. M is the M Science forecast, K is the market forecast at the observation cutoff, and A is the reported outcome. We calculate each absolute error against A before averaging within a quarter.{excluded.size > 0 && <b> {excluded.size} contract-quarters left out.</b>}</p>
    <div className="mt-kpis">
      <div className="mt-kpi lead">
        <span>Right side of Kalshi</span>
        <b>{rate(side)}</b>
        <small>{side.n ? `${side.hits} of ${side.n} non-tied quarters. Exact test against 50% (p = ${pTxt(side.p)}).` : "No non-tied quarters."}</small>
      </div>
      <div className="mt-kpi"><span>M Science closer than Kalshi</span><b>{quarters.mCloser === null ? "–" : `${Math.round(quarters.mCloser * 100)}%`}</b><small>of quarters</small></div>
      <div className="mt-kpi"><span>M Science off by</span><b className="m">{pctTxt(quarters.mErr)}</b><small>average, of the reported number</small></div>
      <div className="mt-kpi"><span>Kalshi off by</span><b className="k">{pctTxt(quarters.kErr)}</b><small>average, of the reported number</small></div>
    </div>
    <p className="muted"><b>Right side of Kalshi</b> means M Science and the reported value were on the same side of Kalshi after averaging their signed gaps from Kalshi within each quarter. Each gap is divided by the absolute reported value before averaging. Exact ties are left out. Per estimate: {sideCell(pubs.side)}.</p>
    {quarters.n < HINT_BELOW && <p className="mt-warn"><b>Only {quarters.n} quarters.</b> Treat the estimates as exploratory at this sample size.</p>}

    <div className="mt-two">
      <div>
        <h4>By timing</h4>
        <div className="mt-scroll"><table className="mt-table">{HEAD}<tbody>
          {periods.map((p) => <Row key={p.period.id} label={p.period.label} sub="the report" s={p.quarters} />)}
        </tbody></table></div>
        <p className="muted">One observation per quarter in each window. Lead time is measured to midnight UTC on the indexed report day. Only observations 3–90 elapsed days earlier enter this breakdown. A quarter may appear in multiple windows.</p>
      </div>
      <div>
        <h4>By how much the contract traded</h4>
        <div className="mt-scroll"><table className="mt-table">{HEAD}<tbody>
          {volume.groups.map((g) => <Row key={g.id} label={g.label} sub={g.range ? `${compact(g.range[0], 1)}–${compact(g.range[1], 1)} contracts` : undefined} s={g.summary} />)}
        </tbody></table></div>
        <p className="muted">Thirds are ranked within this file by each quarter&rsquo;s average cumulative trading volume across its estimate times. Quarters with the same volume can fall in different thirds.</p>
      </div>
    </div>
  </section>;
}
