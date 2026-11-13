import { useEffect, useMemo, useState } from "react";
import { kalshiEventUrl, type IndexRow } from "../../lib/matchIndex";
import { openExternal } from "../../lib/openExternal";
import type { PipelineResult } from "../../lib/pipeline";
import { idxApprove, idxCandidates, idxReject } from "./idxApi";
import { compact } from "./shared";

// Keys that need a person. Nothing is approved unless someone clicks Approve on a specific Kalshi event.
// Only the metric NAME (not a number or row) goes to the local endpoint.

interface Need { key: string; display: string; ticker: string; metric: string; fy: number; fq: number; status: "no_contract" | "pending_review"; lines: number }

// Metric as the file spelled it (parts.metric is lower-cased for comparing).
const metricOf = (display: string, fallback: string) => display.split("|")[1]?.trim().replace(/\s+/g, " ") || fallback;
const strikeRange = (s: number[]) => (s.length ? `${compact(Math.min(...s))} to ${compact(Math.max(...s))} (${s.length} strikes)` : "no strikes");
const STATUS_WORD: Record<IndexRow["labelStatus"], string> = { APPROVED: "Approved", PROPOSED: "Proposed", UNLABELED: "Not labelled", REJECTED: "Rejected" };

function Candidate({ ev, metrics, defMetric, name, onDone }: {
  ev: IndexRow; metrics: string[]; defMetric: string; name: string; onDone: () => Promise<void>;
}) {
  const [metric, setMetric] = useState(defMetric);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");
  const [working, setWorking] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const noName = !name.trim();

  const act = async (kind: "approve" | "reject") => {
    setWorking(true); setMsg(null);
    const r = kind === "approve" ? await idxApprove(ev.eventTicker, metric, name.trim()) : await idxReject(ev.eventTicker, name.trim(), reason.trim());
    if (!r || !r.ok) { setMsg("That did not save. Try again or use the terminal command."); setWorking(false); return; }
    setRejecting(false); setReason("");
    await onDone();
    setWorking(false);
  };

  return (
    <div className="mt-ev">
      <div className="mt-row" style={{ justifyContent: "space-between" }}>
        <b>{ev.kalshiTitle}</b>
        <span className={`mt-chip ${ev.labelStatus === "APPROVED" ? "good" : ev.labelStatus === "REJECTED" ? "bad" : "warn"}`}>
          <span aria-hidden>{ev.labelStatus === "APPROVED" ? "✓" : ev.labelStatus === "REJECTED" ? "✕" : "⏳"}</span>{STATUS_WORD[ev.labelStatus]}
        </span>
      </div>
      <div className="muted">
        <code>{ev.eventTicker}</code> · FY{ev.fiscalYear ?? "?"} Q{ev.fiscalQuarter ?? "?"} · Kalshi calls it &ldquo;{ev.kalshiMetricPhrase ?? "?"}&rdquo; · {strikeRange(ev.strikes)}
      </div>
      <a href={kalshiEventUrl(ev.eventTicker)} target="_blank" rel="noreferrer" onClick={(e) => { e.preventDefault(); openExternal(kalshiEventUrl(ev.eventTicker)); }}>Open Kalshi event ↗</a>
      <details>
        <summary>Kalshi rules text</summary>
        <pre className="mt-rules">{ev.kalshiRulesText || "(empty)"}</pre>
      </details>
      {ev.definitionNote && <p className="muted" style={{ marginTop: 4 }}>Earlier note: {ev.definitionNote}</p>}
      <div className="mt-row" style={{ marginTop: 8 }}>
        <label className="mt-row">M Science metric for this event
          <select className="mt-in" value={metric} onChange={(e) => setMetric(e.target.value)} aria-label={`M Science metric for ${ev.eventTicker}`}>
            {metrics.map((m) => <option key={m} value={m}>{m}</option>)}
          </select>
        </label>
        {ev.labelStatus !== "APPROVED" && <button className="btn primary" disabled={working || noName} onClick={() => act("approve")}>Approve</button>}
        {ev.labelStatus !== "REJECTED" && !rejecting && <button className="btn" disabled={working || noName} onClick={() => setRejecting(true)}>Reject</button>}
      </div>
      {rejecting && (
        <div className="mt-row" style={{ marginTop: 6 }}>
          <input className="mt-in" style={{ flex: 1, minWidth: 200 }} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why? (for example: adjusted, not GAAP)" aria-label="Reason for rejecting" />
          <button className="btn" disabled={working || !reason.trim()} onClick={() => act("reject")}>Confirm reject</button>
          <button className="btn" disabled={working} onClick={() => setRejecting(false)}>Cancel</button>
        </div>
      )}
      {noName && <p className="muted" style={{ marginTop: 4 }}>Type your name above to enable the buttons.</p>}
      {working && <p className="muted" style={{ marginTop: 4 }}>Saving and re-running…</p>}
      {msg && <p className="mt-warn" style={{ marginTop: 6 }}>{msg}</p>}
    </div>
  );
}

function NeedBlock({ need, metrics, name, rev, open, onToggle, onDone }: {
  need: Need; metrics: string[]; name: string; rev: number; open: boolean; onToggle: (o: boolean) => void; onDone: () => Promise<void>;
}) {
  const [cands, setCands] = useState<IndexRow[] | null>(null);
  const [wide, setWide] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!open) return;
    let live = true;
    idxCandidates(need.ticker, wide ? undefined : need.fy, wide ? undefined : need.fq).then((c) => {
      if (!live) return;
      if (!c) { setFailed(true); return; }
      setFailed(false); setCands(c);
    });
    return () => { live = false; };
  }, [open, wide, rev, need.ticker, need.fy, need.fq]);

  const sorted = useMemo(() => {
    const same = (e: IndexRow) => e.fiscalYear === need.fy && e.fiscalQuarter === need.fq;
    return [...(cands ?? [])].sort((a, b) => Number(same(b)) - Number(same(a)) || (b.closeTs ?? 0) - (a.closeTs ?? 0));
  }, [cands, need.fy, need.fq]);

  return (
    <details open={open} onToggle={(e) => { const o = (e.currentTarget as HTMLDetailsElement).open; if (o !== open) onToggle(o); }} style={{ marginBottom: 6 }}>
      <summary>
        <code>{need.display}</code> <span className="mt-chip mute" style={{ marginLeft: 6 }}>{need.status === "pending_review" ? "⏳ Needs review" : "– No contract"}</span>
        {need.lines > 1 && <span className="muted"> · {need.lines} rows</span>}
      </summary>
      <div style={{ padding: "6px 0 0 14px" }}>
        {failed && <p className="mt-warn">Could not load Kalshi events for {need.ticker}.</p>}
        {!failed && cands === null && <p className="muted">Loading…</p>}
        {cands && !sorted.length && <p className="muted">No Kalshi events found for {need.ticker}{wide ? "" : ` in FY${need.fy} Q${need.fq}`}.</p>}
        {sorted.map((ev) => <Candidate key={ev.eventTicker} ev={ev} metrics={metrics} defMetric={need.metric} name={name} onDone={onDone} />)}
        {!wide && <button className="btn" style={{ marginTop: 6 }} onClick={() => setWide(true)}>Show other periods of {need.ticker}</button>}
      </div>
    </details>
  );
}

export function Decisions({ res, name, onName, onChanged }: {
  res: PipelineResult; name: string; onName: (n: string) => void; onChanged: () => Promise<void>;
}) {
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [rev, setRev] = useState(0);
  const [max, setMax] = useState(30);

  const { needs, metricsBy } = useMemo(() => {
    const m = new Map<string, Need>();
    for (const r of res.rows) {
      if ((r.status !== "no_contract" && r.status !== "pending_review") || !r.row) continue;
      const p = r.row.parts;
      const n = m.get(r.key);
      if (n) n.lines++;
      else m.set(r.key, { key: r.key, display: r.keyDisplay, ticker: p.ticker, metric: metricOf(r.keyDisplay, p.metric), fy: p.fiscalYear, fq: p.fiscalQuarter, status: r.status, lines: 1 });
    }
    const mb = new Map<string, string[]>();
    for (const c of res.ingest.clean) {
      const a = mb.get(c.parts.ticker) ?? [];
      const mt = metricOf(c.keyDisplay, c.parts.metric);
      if (!a.some((x) => x.toLowerCase() === mt.toLowerCase())) a.push(mt);
      mb.set(c.parts.ticker, a);
    }
    return { needs: [...m.values()].sort((a, b) => Number(b.status === "pending_review") - Number(a.status === "pending_review") || a.display.localeCompare(b.display)), metricsBy: mb };
  }, [res]);

  const done = async () => {
    const y = window.scrollY;
    await onChanged();
    setRev((v) => v + 1);
    requestAnimationFrame(() => window.scrollTo({ top: y }));
  };

  return (
    <div className="card card-pad mt-sec" id="mt-decisions">
      <h3>Needs your decision ({needs.length})</h3>
      <p>
        For each key below, pick the Kalshi event that measures the same thing and click Approve. Nothing is used until you approve it.
      </p>
      <details style={{ marginBottom: 8 }}>
        <summary>What am I checking?</summary>
        <p style={{ marginTop: 6 }}>
          <b>Does Kalshi settle on the same number as M Science reports?</b> For example GAAP vs adjusted profit, total vs one segment, or units vs revenue. Read the rules text. If the two differ, click Reject and say why. If you are unsure, leave it.
        </p>
      </details>
      <label className="mt-row" style={{ marginBottom: 8 }}>Your name for the log
        <input className="mt-in" value={name} onChange={(e) => onName(e.target.value)} placeholder="YOURNAME" aria-label="Your name for the approval log" />
      </label>
      {!needs.length && <p className="muted">Nothing in your file needs a decision.</p>}
      {needs.slice(0, max).map((n) => (
        <NeedBlock key={n.key} need={n} metrics={metricsBy.get(n.ticker) ?? [n.metric]} name={name} rev={rev} open={open.has(n.key)}
          onToggle={(o) => setOpen((s) => { const t = new Set(s); if (o) t.add(n.key); else t.delete(n.key); return t; })} onDone={done} />
      ))}
      {needs.length > max && <button className="btn" onClick={() => setMax(max + 30)}>Show more ({needs.length - max} left)</button>}
    </div>
  );
}
