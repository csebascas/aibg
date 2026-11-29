import { useMemo } from "react";
import { byPeriod, byVolume, perQuarter, summarize, type Obs, type SideOfK, type Summary } from "../../lib/breakouts";
import { HINT_BELOW } from "../../lib/mkTests";
import type { PipelineResult } from "../../lib/pipeline";
import { asOfFor } from "../../lib/prices";
import type { KMethod } from "./Results";
import { compact, pTxt, pctTxt } from "./shared";

// The answers the team asked for, first: is M Science on the right side of Kalshi more than half the time,
// who is closer, and does that change with timing or with how much the contract traded.

export function observations(res: PipelineResult, method: KMethod, excluded: Set<string>): Obs[] {
  return res.rows.flatMap((r) => {
    if (excluded.has(r.key) || r.status !== "scored" || !r.row || !r.k || !r.input || r.input.A === null || r.input.A === 0) return [];
    const K = method === "median" ? r.k.KMedianInterp : r.input.K;
    if (K === null) return [];
    const reportTs = r.input.reportTs ?? null;
    return [{ key: r.key, days: reportTs === null ? null : (reportTs - asOfFor(r.row)) / 86400, M: r.input.M, K, A: r.input.A, volume: r.k.volume }];
  });
}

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

const HEAD = <thead><tr><th /><th className="num">Count</th><th className="num">Right side of Kalshi</th><th className="num">M Science closer</th><th className="num">M Science off by</th><th className="num">Kalshi off by</th></tr></thead>;

export function Headline({ res, method, excluded }: { res: PipelineResult; method: KMethod; excluded: Set<string> }) {
  const obs = useMemo(() => observations(res, method, excluded), [res, method, excluded]);
  const quarters = useMemo(() => summarize(perQuarter(obs)), [obs]);
  const pubs = useMemo(() => summarize(obs), [obs]);
  const periods = useMemo(() => byPeriod(obs), [obs]);
  const volume = useMemo(() => byVolume(obs), [obs]);
  if (!obs.length) return <section className="card card-pad"><h3>Results</h3><p>No estimates with a reported number yet, so nothing can be scored.</p></section>;
  const side = quarters.side;
  const verdict = side.rate === null ? "" : side.p !== null && side.p < 0.05 ? (side.rate > 0.5 ? "Better than a coin flip, unlikely to be luck." : "Worse than a coin flip, unlikely to be luck.") : "Could still be luck.";

  return <section className="mt-headline" aria-labelledby="headline-title">
    <h3 id="headline-title">Results</h3>
    <p>{quarters.n} contract-quarters, {pubs.n} M Science estimates. Kalshi is read at the moment each estimate came out.{excluded.size > 0 && <b> {excluded.size} contract-quarters left out (Detailed checks below).</b>}</p>
    <div className="mt-kpis">
      <div className="mt-kpi lead">
        <span>Right side of Kalshi</span>
        <b>{rate(side)}</b>
        <small>{side.hits} of {side.n} quarters. Coin flip = 50%. {verdict} (p = {pTxt(side.p)})</small>
      </div>
      <div className="mt-kpi"><span>M Science closer than Kalshi</span><b>{quarters.mCloser === null ? "–" : `${Math.round(quarters.mCloser * 100)}%`}</b><small>of quarters</small></div>
      <div className="mt-kpi"><span>M Science off by</span><b className="m">{pctTxt(quarters.mErr)}</b><small>average, of the reported number</small></div>
      <div className="mt-kpi"><span>Kalshi off by</span><b className="k">{pctTxt(quarters.kErr)}</b><small>average, at the same moment</small></div>
    </div>
    <p className="muted"><b>Right side of Kalshi</b> = when M Science was above Kalshi&rsquo;s number, the reported number also came in above it (or both below). Per estimate instead of per quarter: {sideCell(pubs.side)}.</p>
    {quarters.n < HINT_BELOW && <p className="mt-warn"><b>Only {quarters.n} quarters.</b> Under {HINT_BELOW} this is a hint, not a result.</p>}

    <div className="mt-two">
      <div>
        <h4>By timing</h4>
        <table className="mt-table">{HEAD}<tbody>
          {periods.map((p) => <Row key={p.period.id} label={p.period.label} sub="the report" s={p.publications} />)}
        </tbody></table>
        <p className="muted">Counts estimates. Under 3 days before the report is left out.</p>
      </div>
      <div>
        <h4>By how much the contract traded</h4>
        <table className="mt-table">{HEAD}<tbody>
          {volume.groups.map((g) => <Row key={g.id} label={g.label} sub={g.range ? `${compact(g.range[0], 1)}–${compact(g.range[1], 1)} contracts` : undefined} s={g.summary} />)}
        </tbody></table>
        <p className="muted">Counts quarters, split into thirds by contracts traded on the whole ladder before the estimate.</p>
      </div>
    </div>
  </section>;
}
