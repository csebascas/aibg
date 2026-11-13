import type { PipelineResult } from "../../lib/pipeline";
import { pctTxt } from "./shared";

/** A run-level status strip, deliberately not a second report table. */
export function Summary({ res }: { res: PipelineResult }) {
  const c = res.counts;
  return <section className="mt-coverage-line" aria-label="Match coverage">
    <span><b>{c.matched}</b> matched estimates</span><i />
    <span><b>{c.scored}</b> comparable estimates</span><i />
    <span><b>{new Set(res.rows.filter((r) => r.status === "scored").map((r) => r.key)).size}</b> contract-quarters</span><i />
    <span>{pctTxt(c.matchRate, 1)} coverage</span>
    {c.pendingReview > 0 && <span className="mt-coverage-review">{c.pendingReview} matches need definition review</span>}
  </section>;
}
