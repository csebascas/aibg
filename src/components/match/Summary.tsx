import type { PipelineResult, PipelineRow } from "../../lib/pipeline";
import { kalshiEventUrl } from "../../lib/matchIndex";
import { StatusChip, pctTxt } from "./shared";

export type Filter = "all" | "matched" | "no_contract" | "pending_review" | "blocked" | "rejected";
const IN_FILTER: Record<Filter, PipelineRow["status"][] | null> = {
  all: null, matched: ["scored", "unreported", "k_failed"], no_contract: ["no_contract"], pending_review: ["pending_review"], blocked: ["blocked"], rejected: ["rejected", "dropped"],
};
export const rowsFor = (rows: PipelineRow[], f: Filter) => { const s = IN_FILTER[f]; return s ? rows.filter((r) => s.includes(r.status)) : rows; };

export function Summary({ res, filter, onFilter, onTrace, traceKey }: {
  res: PipelineResult; filter: Filter; onFilter: (f: Filter) => void; onTrace: (key: string) => void; traceKey: string;
}) {
  const c = res.counts;
  const tiles: { f: Filter; n: number; l: string }[] = [
    { f: "all", n: c.uploaded, l: "Estimate updates" },
    { f: "matched", n: c.matched, l: "Updates matched" },
    { f: "no_contract", n: c.noContract, l: "No contract" },
    { f: "pending_review", n: c.pendingReview, l: "Needs review" },
    { f: "blocked", n: c.blocked, l: "Blocked by a check" },
    { f: "rejected", n: c.rejected + c.dropped, l: "Rejected or duplicate" },
  ];
  const shown = rowsFor(res.rows, filter);
  return (
    <div className="card card-pad mt-sec" id="mt-summary">
      <h3>2. Check your match coverage</h3>
      <p><b>{c.matched}</b> of <b>{res.ingest.clean.length}</b> estimate updates found a Kalshi contract ({pctTxt(c.matchRate, 0)}). <b>{res.tests.rows.length}</b> contracts have a reported value and can enter the accuracy comparison.</p>
      <div className="mt-tiles" role="group" aria-label="Filter rows by outcome">
        {tiles.map((t) => (
          <button key={t.f} className="mt-tile" aria-pressed={filter === t.f} onClick={() => onFilter(t.f)}>
            <span className="n">{t.n}</span><span className="l">{t.l}</span>
          </button>
        ))}
      </div>
      <p className="muted" style={{ marginTop: 8 }}>Scored updates are first averaged within each contract, so a frequently updated contract does not carry extra weight in the error or significance model. Every other row remains visible below with its exclusion reason.</p>
      <div className="mt-scroll" style={{ marginTop: 10 }}>
        <table className="mt-table">
          <thead><tr><th>Line</th><th>Outcome</th><th>Key</th><th>Tier</th><th>Why</th></tr></thead>
          <tbody>
            {shown.map((r, i) => (
              <tr key={i} className={`click${r.key === traceKey ? " sel" : ""}`} onClick={() => onTrace(r.key)} title="Click to trace this key">
                <td className="num">{r.row?.line ?? r.key.replace("line ", "")}</td>
                <td><StatusChip status={r.status} /></td>
                <td><code>{r.keyDisplay}</code></td>
                <td>{r.status === "rejected" ? "–" : r.tier}</td>
                <td>{r.reason}{r.reviewEvents?.map((e) => <span key={e.eventTicker}> <a href={kalshiEventUrl(e.eventTicker)} target="_blank" rel="noreferrer" onClick={(x) => x.stopPropagation()}>Open {e.eventTicker} ↗</a></span>)}{r.rule && r.rule !== r.status ? <span className="muted"> ({r.rule})</span> : null}</td>
              </tr>
            ))}
            {!shown.length && <tr><td colSpan={5} className="muted">No rows in this group.</td></tr>}
          </tbody>
        </table>
      </div>
      <p className="muted" style={{ marginTop: 6 }}>Click a row only when you need to inspect why it was included or excluded.</p>
    </div>
  );
}
