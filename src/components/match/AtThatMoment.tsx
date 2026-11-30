import type { PipelineRow } from "../../lib/pipeline";
import { marketEstimate, type KMethod } from "../../lib/scoring";
import { compact, utc } from "./shared";

// Every sub-contract ("above X?") of the event at the moment MScience published (time t), laid out like Kalshi's ladder.
const pct = (p: number | null | undefined) => (p === null || p === undefined ? "–" : `${Math.round(p * 100)}%`);
export const ageTxt = (sec: number | null) => {
  if (sec === null) return "–";
  const m = sec / 60;
  return m < 90 ? `${Math.round(m)} min` : m < 60 * 48 ? `${(m / 60).toFixed(1)} h` : `${(m / 1440).toFixed(1)} d`;
};
const near = (xs: number[], v: number | null | undefined) =>
  v === null || v === undefined || !Number.isFinite(v) || !xs.length ? null : xs.reduce((b, x) => (Math.abs(x - v) < Math.abs(b - v) ? x : b));
const clampC = (c: number) => Math.min(99, Math.max(1, Math.round(c)));

/** Cost to buy Yes / No in cents. With a two-sided quote: Yes = ask = mid + spread/2, No = 100 − bid. With only a last trade: that trade and 100 minus it. */
function sides(p: number | null, source: string, spreadCents: number | null): [number, number] | null {
  if (p === null || source === "none") return null;
  const half = source === "mid" && spreadCents !== null ? spreadCents / 2 : 0;
  return [clampC(p * 100 + half), clampC(100 - (p * 100 - half))];
}

export function AtThatMoment({ row, method = "pdf" }: { row: PipelineRow; method?: KMethod }) {
  const k = row.k;
  if (!k) return null;
  const K = marketEstimate(k, method);
  const strikes = k.snapshot.strikes;
  const byStrike = new Map(k.fit.rows.map((r) => [r.strike, r]));
  const nearM = near(strikes.map((s) => s.strike), row.row?.M), nearK = near(strikes.map((s) => s.strike), K);
  return (
    <div className="mt-moment">
      <h4>At that moment</h4>
      <p className="muted">Market observation cutoff {utc(k.T)}. Stale prices remain visible for inspection and are excluded from the Kalshi estimate.</p>
      <div className="mt-scroll">
        <table className="mt-table mt-ladder">
          <thead><tr><th className="num">Strike</th><th>Cleaned above price</th><th className="num">Yes price</th><th className="num">No price</th><th>Price source</th><th className="num">Spread</th><th className="num">Contracts traded</th></tr></thead>
          <tbody>
            {strikes.map((s) => {
              const f = byStrike.get(s.strike);
              const chance = f?.clean ?? null;
              const raw = f ? f.raw : s.p;
              const yn = sides(s.p, s.source, s.spreadCents);
              const isM = s.strike === nearM, isK = s.strike === nearK;
              return (
                <tr key={s.marketTicker} className={isM || isK ? "sel" : undefined}>
                  <td className="num"><b>{compact(s.strike)}</b>{isM && <span className="mt-chip mute" title="Strike nearest M Science's number"> ◆ M</span>}{isK && <span className="mt-chip mute" title="Strike nearest the market's K"> ● K</span>}</td>
                  <td>
                    {chance === null || chance === undefined ? <span className="muted">{s.p === null ? "No price" : s.stale ? "Stale price excluded" : "Insufficient ladder data"}</span> : <div className="mt-depth" title={`Yes ${pct(chance)} · No ${pct(1 - chance)}`}>
                      <i className="yes" style={{ width: `${chance * 100}%` }} /><i className="no" style={{ width: `${(1 - chance) * 100}%` }} />
                      <span>{pct(chance)}{f && raw !== null && Math.round(raw * 100) !== Math.round(chance * 100) ? <small> (raw {pct(raw)})</small> : null}</span>
                    </div>}
                  </td>
                  <td className="num">{yn ? <span className="mt-side yes">Yes {yn[0]}¢</span> : "–"}</td>
                  <td className="num">{yn ? <span className="mt-side no">No {yn[1]}¢</span> : "–"}</td>
                  <td className="muted">{s.source === "none" ? "–" : <>{s.source === "mid" ? "bid/ask" : "last trade"}{s.stale ? " (stale)" : ""} · {ageTxt(s.ageSec)} old</>}</td>
                  <td className="num">{s.spreadCents === null ? "–" : `${compact(s.spreadCents)}¢`}</td>
                  <td className="num">{compact(s.volume)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="muted mt-ladder-key">
        <span><i className="mt-key yes" /> Above price on a 0–100 scale</span>
        <span><i className="mt-key no" /> Complement on the same scale</span>
        <span>Cleaning makes prices non-increasing across strikes. &ldquo;Raw&rdquo; shows the original price when it differs.</span>
        <span>Yes uses the ask and No uses 100¢ minus the bid for quotes used as midpoints. Last-trade prices show the trade and its complement as references. Trading volume is cumulative through the estimate time.</span>
        <span>◆ M = strike nearest M Science&rsquo;s {compact(row.row?.M)} · ● K = strike nearest K {compact(K)} ({method === "median" ? "where the cleaned chance crosses 50%" : "centre of the bell curve fitted to the ladder"}).</span>
      </p>
    </div>
  );
}
