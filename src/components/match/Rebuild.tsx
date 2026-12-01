import { errorBaseInfo, errTxt, MASE_MAX_CHANGES, MASE_MIN_CHANGES, type ErrorBase } from "../../lib/errorBase";
import { scaleFor } from "../../lib/mkTests";
import type { PipelineRow } from "../../lib/pipeline";
import { HowWeGotK } from "./HowWeGotK";
import { marketEstimate, type KMethod } from "../../lib/scoring";

// Every number for one estimate, with the formula and the values plugged in, so anyone can redo it by hand.

const p0 = (p: number) => `${(p * 100).toFixed(1)}%`;

export function Rebuild({ row, method, base }: { row: PipelineRow; method: KMethod; base: ErrorBase }) {
  const k = row.k, r = row.row;
  if (!k || !r || !row.input || row.input.A === null) return null;
  const A = row.input.A, M = r.M, exact = scaleFor(row.input, base);
  if (exact === null) return null;
  const S = Number(exact.toPrecision(6)); // shown and used to 6 significant figures so the line can be redone by hand
  const K = marketEstimate(k, method);
  if (K === null) return null;
  const rows = k.fit.rows;
  const i = rows.findIndex((point) => point.clean <= 0.5);
  const cross = i > 0 && rows[i].clean < 0.5 ? [rows[i - 1], rows[i]] as const : null;
  const eM = Math.abs(M - A) / S, eK = Math.abs(K - A) / S, d = eM - eK;
  const strikes = [...new Set(row.event?.strikes ?? [])].sort((a, b) => a - b);
  const sName = base === "pct" ? "|A|" : base === "steps" ? "Steps" : "MASE scale";
  const sM = Math.sign(M - K), sA = Math.sign(A - K);

  return <details className="mt-how mt-rebuild" open>
    <summary><b>Rebuild this estimate by hand</b></summary>
    <ol>
      <li><b>Kalshi&rsquo;s number (K).</b>{" "}
        {method === "median" && cross ? <>The cleaned prices cross 50% between strikes {cross[0].strike} ({p0(cross[0].clean)}) and {cross[1].strike} ({p0(cross[1].clean)}). The interpolation uses prices on a 0–1 scale.
          <code className="mt-eq">K = {cross[0].strike} + ({cross[0].clean} − 0.5) ÷ ({cross[0].clean} − {cross[1].clean}) × ({cross[1].strike} − {cross[0].strike}) = <b>{K}</b></code></>
          : method === "median" ? <>K = {K} (the first strike with a cleaned price of exactly 50%).</>
          : <>The fitted normal is centered at <b>{K}</b>.
            {k.fit.intercept !== null && k.fit.slope !== null && <code className="mt-eq">K = −intercept ÷ slope = −({k.fit.intercept}) ÷ {k.fit.slope} = <b>{K}</b></code>}</>}
      </li>
      <li><b>The error base ({errorBaseInfo(base).label}).</b>{" "}
        {base === "pct" ? <>{sName} = size of the reported number = <b>{S}</b>.</>
          : base === "steps" ? <>{sName} = the gap between neighbouring strikes{strikes.length ? <> ({strikes.slice(0, 8).join(", ")}{strikes.length > 8 ? ", …" : ""})</> : null}, median if uneven = <b>{S}</b>.</>
          : <>{sName} = the average |change from the same period a year earlier| in the reported number, over the {MASE_MAX_CHANGES} most recent such changes before this period for this metric in the file (at least {MASE_MIN_CHANGES}) = <b>{S}</b>.</>}
      </li>
      <li><b>How far off each one was</b> (miss ÷ {sName}):
        <code className="mt-eq">M Science: |{M} − {A}| ÷ {S} ≈ <b>{errTxt(eM, base, base === "pct" ? 2 : 3)}</b></code>
        <code className="mt-eq">Kalshi: |{K} − {A}| ÷ {S} ≈ <b>{errTxt(eK, base, base === "pct" ? 2 : 3)}</b></code>
        <code className="mt-eq">M Science miss − Kalshi miss ≈ <b>{errTxt(d, base, base === "pct" ? 2 : 3)}</b> → {d < 0 ? "M Science closer" : d > 0 ? "Kalshi closer" : "tie"}</code>
      </li>
      <li><b>Right side of Kalshi?</b> M Science was {sM > 0 ? "above" : sM < 0 ? "below" : "equal to"} K; the reported number came in {sA > 0 ? "above" : sA < 0 ? "below" : "exactly at"} K →{" "}
        <b>{!sM || !sA ? "not counted (a tie)" : sM === sA ? "right side" : "wrong side"}</b>.</li>
    </ol>
    <HowWeGotK row={row} method={method} />
  </details>;
}
