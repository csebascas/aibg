import type { PipelineRow } from "../../lib/pipeline";
import { compact, utc } from "./shared";

// Every sub-contract ("above X?") of the event at the moment MScience published (time t).
const pct = (p: number | null | undefined) => (p === null || p === undefined ? "–" : `${Math.round(p * 100)}%`);
export const ageTxt = (sec: number | null) => {
  if (sec === null) return "–";
  const m = sec / 60;
  return m < 90 ? `${Math.round(m)} min` : m < 60 * 48 ? `${(m / 60).toFixed(1)} h` : `${(m / 1440).toFixed(1)} d`;
};
const near = (xs: number[], v: number | null | undefined) =>
  v === null || v === undefined || !Number.isFinite(v) || !xs.length ? null : xs.reduce((b, x) => (Math.abs(x - v) < Math.abs(b - v) ? x : b));

export function AtThatMoment({ row }: { row: PipelineRow }) {
  const k = row.k;
  if (!k) return null;
  const strikes = k.snapshot.strikes;
  const byStrike = new Map(k.fit.rows.map((r) => [r.strike, r]));
  const nearM = near(strikes.map((s) => s.strike), row.row?.M), nearK = near(strikes.map((s) => s.strike), k.K);
  return (
    <div className="mt-moment">
      <h4>At that moment</h4>
      <p className="muted">Prices at {utc(k.T)}. &ldquo;Above&rdquo; is the market&rsquo;s chance the reported number ends above that strike.</p>
      <div className="mt-scroll">
        <table className="mt-table">
          <thead><tr><th>Strike</th><th className="num">Above (raw)</th><th className="num">Above (cleaned)</th><th>Price from</th><th className="num">Age</th><th className="num">Traded</th></tr></thead>
          <tbody>
            {strikes.map((s) => {
              const f = byStrike.get(s.strike);
              const isM = s.strike === nearM, isK = s.strike === nearK;
              return (
                <tr key={s.marketTicker} className={isM || isK ? "sel" : undefined}>
                  <td className="num"><b>{compact(s.strike)}</b>{isM && <span className="mt-chip mute" title="Strike nearest M Science's number"> ◆ M</span>}{isK && <span className="mt-chip mute" title="Strike nearest the market's K"> ● K</span>}</td>
                  <td className="num">{pct(f ? f.raw : s.p)}</td>
                  <td className="num">{f ? pct(f.clean) : "not used"}</td>
                  <td>{s.source === "none" ? "no price yet" : s.source === "mid" ? "bid/ask middle" : "last trade"}{s.stale && s.source !== "none" ? " (stale)" : ""}</td>
                  <td className="num">{ageTxt(s.ageSec)}</td>
                  <td className="num">{compact(s.volume)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="muted" style={{ marginTop: 4 }}>◆ M = strike nearest M Science&rsquo;s number {compact(row.row?.M)}; ● K = strike nearest the market&rsquo;s K {compact(k.K)}. Raw = price as seen; cleaned = nudged so the chances only fall as the strike rises. Age = time since that price. Traded = contracts traded up to then.</p>
    </div>
  );
}
