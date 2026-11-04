import { useMemo, useState } from "react";
import type { IndexRow, MatchIndex } from "../../lib/matchIndex";
import type { PipelineResult } from "../../lib/pipeline";
import { normalizeKey } from "../../lib/keys";
import { CodeLine } from "./shared";

// The page cannot write the index (it is a public file served read-only). A person approves in the terminal after
// reading the rules text. Check that Kalshi counts the same thing MScience does (for example total vs mainline).

function EventCard({ ev, name, waiting }: { ev: IndexRow; name: string; waiting: boolean }) {
  const by = name.trim() || "YOURNAME";
  return (
    <div className="mt-ev">
      <div className="mt-row" style={{ justifyContent: "space-between" }}>
        <b>{ev.kalshiTitle}</b>
        <span className="mt-chip warn"><span aria-hidden>⏳</span>{waiting ? "Waiting on your file" : "Proposed"}</span>
      </div>
      <div className="muted"><code>{ev.eventTicker}</code> · proposed key <code>{ev.matchKey ?? "none"}</code> · Kalshi calls it &ldquo;{ev.kalshiMetricPhrase ?? "?"}&rdquo; · {ev.strikes.length} strikes</div>
      <details open={waiting}>
        <summary>Kalshi rules text</summary>
        <pre className="mt-rules">{ev.kalshiRulesText || "(empty)"}</pre>
      </details>
      <div style={{ display: "grid", gap: 6, marginTop: 8 }}>
        <CodeLine text={`python scripts/kalshi_index.py approve ${ev.eventTicker} --by ${by}`} />
        <CodeLine text={`python scripts/kalshi_index.py reject ${ev.eventTicker} --by ${by} --note "why"`} />
      </div>
    </div>
  );
}

export function ReviewQueue({ index, res, api, name, onName }: { index: MatchIndex; res: PipelineResult | null; api: boolean; name: string; onName: (n: string) => void }) {
  const setName = onName;
  const [all, setAll] = useState(false);
  const { waiting, others } = useMemo(() => {
    const pendKeys = new Set((res?.selection.pendingReview ?? []).map((r) => r.matchKey));
    const proposed = index.rows.filter((r) => r.labelStatus === "PROPOSED");
    const isWaiting = (e: IndexRow) => !!e.matchKey && pendKeys.has(normalizeKey(e.matchKey));
    return { waiting: proposed.filter(isWaiting), others: proposed.filter((e) => !isWaiting(e)) };
  }, [index, res]);
  const counts = useMemo(() => {
    const m: Record<string, number> = {};
    for (const r of index.rows) m[r.labelStatus] = (m[r.labelStatus] ?? 0) + 1;
    return m;
  }, [index]);

  if (api) return null; // the buttons in "Needs your decision" replace the terminal commands
  return (
    <div className="card card-pad mt-sec" id="mt-review">
      <h3>3. Contracts waiting for a person</h3>
      <p>
        A contract is only used after someone approves it. Read the rules and check that Kalshi settles on the <b>same definition</b> as your number (for example total vs mainline, or adjusted vs GAAP). This page cannot approve: copy the command, run it in a terminal at the repo root, then reload.
      </p>
      <p className="muted">Index: {counts.APPROVED ?? 0} approved · {counts.PROPOSED ?? 0} proposed · {counts.UNLABELED ?? 0} unlabelled · {counts.REJECTED ?? 0} rejected.</p>
      <label className="mt-row" style={{ marginBottom: 8 }}>Your name for the log
        <input className="mt-in" value={name} onChange={(e) => setName(e.target.value)} placeholder="YOURNAME" aria-label="Your name for the approval log" />
      </label>
      {res && <h4>Needed by your file ({waiting.length})</h4>}
      {res && !waiting.length && <p className="muted">Nothing in your file is waiting on a review.</p>}
      {waiting.map((e) => <EventCard key={e.eventTicker} ev={e} name={name} waiting />)}
      {others.length > 0 && (
        <>
          <h4>Other proposed contracts ({others.length})</h4>
          <button className="btn" onClick={() => setAll(!all)}>{all ? "Hide list" : "Show list"}</button>
          <div style={{ marginTop: 8 }}>{all && others.slice(0, 100).map((e) => <EventCard key={e.eventTicker} ev={e} name={name} waiting={false} />)}</div>
          {all && others.length > 100 && <p className="muted">Showing the first 100.</p>}
        </>
      )}
    </div>
  );
}
