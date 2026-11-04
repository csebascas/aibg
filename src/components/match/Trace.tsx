import { useMemo } from "react";
import type { AuditAction } from "../../lib/audit";
import type { PipelineResult } from "../../lib/pipeline";
import { normalizeKey } from "../../lib/keys";
import { AtThatMoment } from "./AtThatMoment";
import { HowWeGotK } from "./HowWeGotK";
import { PdfChart } from "./PdfChart";
import { downloadText } from "./shared";

const ACTION: Record<AuditAction, { icon: string; word: string; cls: string }> = {
  ACCEPTED: { icon: "✓", word: "Accepted", cls: "good" }, COMPUTED: { icon: "∑", word: "Computed", cls: "mute" },
  ADJUSTED: { icon: "~", word: "Adjusted", cls: "warn" }, FLAGGED: { icon: "⚑", word: "Flagged", cls: "warn" },
  REJECTED: { icon: "✕", word: "Rejected", cls: "bad" }, BLOCKED: { icon: "⛔", word: "Blocked", cls: "bad" },
};
const Act = ({ a }: { a: AuditAction }) => <span className={`mt-chip ${ACTION[a].cls}`}><span aria-hidden>{ACTION[a].icon}</span>{ACTION[a].word}</span>;

export function Trace({ res, keyText, onKey }: { res: PipelineResult; keyText: string; onKey: (k: string) => void }) {
  const recs = useMemo(() => (keyText.trim() ? res.audit.forKey(keyText) : []), [res, keyText]);
  const summary = useMemo(() => res.audit.summary(), [res]);
  const n = res.audit.all().length;
  const prow = useMemo(() => (keyText.trim() ? res.rows.find((r) => r.k && normalizeKey(r.key) === normalizeKey(keyText)) : undefined), [res, keyText]);
  return (
    <div className="card card-pad mt-sec" id="mt-trace">
      <h3>5. Trace a key</h3>
      <p>Every decision about a key, oldest first. Click any row above to fill this in, or type a key.</p>
      <input className="mt-in" style={{ width: "100%", maxWidth: 520 }} value={keyText} onChange={(e) => onKey(e.target.value)}
        placeholder="TICKER|Metric|2026|Q3" aria-label="Match key to trace" list="mt-keys" />
      <datalist id="mt-keys">{res.rows.filter((r) => r.row).slice(0, 500).map((r) => <option key={r.key} value={r.keyDisplay} />)}</datalist>
      {keyText.trim() !== "" && !recs.length && <p className="muted" style={{ marginTop: 8 }}>Nothing logged for that key. Check the spelling: keys are compared after trimming spaces, upper-casing the ticker and ignoring case in the metric, nothing more.</p>}
      {prow && (
        <>
          <HowWeGotK row={prow} res={res} defaultOpen />
          <div className="mt-two" style={{ marginTop: 10 }}><PdfChart row={prow} /><AtThatMoment row={prow} /></div>
        </>
      )}
      {recs.length > 0 && (
        <ol className="mt-aud" style={{ paddingLeft: 18, marginTop: 10 }}>
          {recs.map((r, i) => (
            <li key={i}>
              <span className="muted">{r.ts.slice(11, 19)} · {r.stage}</span> <Act a={r.action} /> <span className="rule">{r.rule}</span>
              <div>{r.reason}</div>
              {(Object.keys(r.inputs).length > 0 || Object.keys(r.result).length > 0) && (
                <details><summary className="muted">Details</summary>
                  <pre className="mt-rules">{JSON.stringify({ inputs: r.inputs, result: r.result }, null, 1)}</pre></details>
              )}
            </li>
          ))}
        </ol>
      )}

      <h4>Run summary</h4>
      <p className="muted">Run {res.audit.runId} · {n} decisions · file hash {res.manifest.csvHash.slice(0, 12)} · contract list version {res.manifest.indexVersion}</p>
      <div className="mt-scroll">
        <table className="mt-table">
          <thead><tr><th>Stage</th><th>Action</th><th>Rule</th><th className="num">Count</th></tr></thead>
          <tbody>{summary.map((s, i) => <tr key={i}><td>{s.stage}</td><td><Act a={s.action} /></td><td><span className="rule">{s.rule}</span></td><td className="num">{s.n}</td></tr>)}</tbody>
        </table>
      </div>
      <div className="mt-row" style={{ marginTop: 10 }}>
        <button className="btn" onClick={() => downloadText(`audit_${res.audit.runId}.jsonl`, res.audit.toJsonl(), "application/x-ndjson")}>Download audit log (.jsonl)</button>
        <button className="btn" onClick={() => downloadText(`manifest_${res.audit.runId}.json`, JSON.stringify(res.manifest, null, 2), "application/json")}>Download run settings (.json)</button>
      </div>
      <p className="mt-warn" style={{ marginTop: 8 }}><b>The audit log contains client numbers</b> (estimates, consensus, reported). It lands in Downloads: move it to <code>~/client-data/</code> and never put it in the repo or in chat. The run settings file holds only a hash of the file, not its contents.</p>
    </div>
  );
}
