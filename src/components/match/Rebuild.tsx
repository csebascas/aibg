import type { PipelineResult, PipelineRow } from "../../lib/pipeline";
import { HowWeGotK } from "./HowWeGotK";
import type { KMethod } from "./Results";
import { compact, pctTxt } from "./shared";

// Every number for one estimate, with the formula and the values plugged in, so anyone can redo it by hand.

const p0 = (p: number) => `${(p * 100).toFixed(1)}%`;

export function Rebuild({ row, res, method }: { row: PipelineRow; res: PipelineResult; method: KMethod }) {
  const k = row.k, r = row.row;
  if (!k || !r || row.input?.A === null || row.input?.A === undefined) return null;
  const A = row.input.A, M = r.M;
  const K = method === "median" ? k.KMedianInterp : k.K;
  if (K === null) return null;
  const rows = k.fit.rows;
  let cross: [typeof rows[number], typeof rows[number]] | null = null;
  // Same rule as medianFromSurvival in lib/distribution.ts: the first strike whose cleaned chance is at or under 50%.
  for (let i = 1; i < rows.length; i++) if (rows[i].clean <= 0.5) { if (rows[i - 1].clean !== rows[i].clean) cross = [rows[i - 1], rows[i]]; break; }
  const eM = Math.abs(M - A) / Math.abs(A), eK = Math.abs(K - A) / Math.abs(A), d = eM - eK;
  const sM = Math.sign(M - K), sA = Math.sign(A - K);

  return <details className="mt-how mt-rebuild" open>
    <summary><b>Rebuild this estimate by hand</b></summary>
    <ol>
      <li><b>Kalshi&rsquo;s number (K).</b>{" "}
        {method === "median" && cross ? <>The cleaned chance of &ldquo;above&rdquo; drops past 50% between {compact(cross[0].strike)} ({p0(cross[0].clean)}) and {compact(cross[1].strike)} ({p0(cross[1].clean)}). Draw a straight line between them:
          <code className="mt-eq">K = {compact(cross[0].strike, 6)} + ({p0(cross[0].clean)} − 50%) ÷ ({p0(cross[0].clean)} − {p0(cross[1].clean)}) × ({compact(cross[1].strike, 6)} − {compact(cross[0].strike, 6)}) = <b>{compact(K, 6)}</b></code></>
          : method === "median" ? <>K = {compact(K, 6)} (the 50% point sits exactly on a strike).</>
          : <>K = centre of the bell curve fitted to the ladder = <b>{compact(K, 6)}</b>.</>}
      </li>
      <li><b>How far off each one was</b> (share of the reported number {compact(A, 6)}):
        <code className="mt-eq">M Science: |{compact(M, 6)} − {compact(A, 6)}| ÷ {compact(Math.abs(A), 6)} = <b>{pctTxt(eM, 2)}</b></code>
        <code className="mt-eq">Kalshi: |{compact(K, 6)} − {compact(A, 6)}| ÷ {compact(Math.abs(A), 6)} = <b>{pctTxt(eK, 2)}</b></code>
        <code className="mt-eq">Difference = {pctTxt(eM, 2)} − {pctTxt(eK, 2)} = <b>{pctTxt(d, 2)}</b> → {d < 0 ? "M Science closer" : d > 0 ? "Kalshi closer" : "tie"}</code>
      </li>
      <li><b>Right side of Kalshi?</b> M Science was {sM > 0 ? "above" : sM < 0 ? "below" : "equal to"} K; the reported number came in {sA > 0 ? "above" : sA < 0 ? "below" : "exactly at"} K →{" "}
        <b>{!sM || !sA ? "not counted (a tie)" : sM === sA ? "right side" : "wrong side"}</b>.</li>
    </ol>
    <HowWeGotK row={row} res={res} />
  </details>;
}
