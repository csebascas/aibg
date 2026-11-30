import { useEffect, useMemo, useState } from "react";
import { kalshiEventUrl, type IndexRow, type MatchIndex } from "../../lib/matchIndex";
import { onStrikeScale } from "../../lib/linkCheck";
import { openExternal } from "../../lib/openExternal";
import type { PipelineResult } from "../../lib/pipeline";
import { idxApprove, idxCandidates, idxReject } from "./idxApi";
import { compact, pctTxt, utc } from "./shared";
import type { MsRow } from "../../lib/ingest";
import { AuditLog } from "../../lib/audit";
import { asOfFor, loadTicks, type LadderTicks } from "../../lib/prices";
import { estimateK } from "../../lib/kEstimate";
import { gapPct, latestRows, scaleHint } from "../../lib/reviewInfo";

// Keys that need a person. Nothing is approved unless someone clicks Approve on a specific Kalshi event.
// Only the metric NAME (not a number or row) goes to the local endpoint.

interface Need { key: string; display: string; ticker: string; metric: string; fy: number; fq: number; status: "no_contract" | "pending_review"; lines: number; ms: MsRow[];
  /** Suggested Kalshi events (best first) with the reasons the matcher found. */ suggested: Map<string, string[]>; suggestedEvents: IndexRow[] }

// Metric as the file spelled it (parts.metric is lower-cased for comparing).
const metricOf = (display: string, fallback: string) => display.split("|")[1]?.trim().replace(/\s+/g, " ") || fallback;
const strikeRange = (s: number[]) => (s.length ? `${compact(Math.min(...s))} to ${compact(Math.max(...s))} (${s.length} strikes)` : "no strikes");
const STATUS_WORD: Record<IndexRow["labelStatus"], string> = { APPROVED: "Approved", PROPOSED: "Proposed", UNLABELED: "Not labelled", REJECTED: "Rejected" };

/** A suggestion reason that says "probably not this one". */
const BAD = (w: string) => w === "meaning differs" || w === "% vs level" || w.endsWith("fits better");
export type Tier = "likely" | "unlikely" | "none";
/** likely = at least one Kalshi suggestion with no warning; unlikely = suggestions, all with a warning; none = nothing similar. */
export function reviewTiers(res: PipelineResult): Map<string, Tier> {
  const out = new Map<string, Tier>();
  for (const c of res.selection.reviewCandidates) {
    const why = c.why ?? c.events.map(() => []);
    out.set(c.row.matchKey, why.some((w) => !w.some(BAD)) ? "likely" : "unlikely");
  }
  for (const r of res.rows) if ((r.status === "no_contract" || r.status === "pending_review") && !out.has(r.key)) out.set(r.key, r.status === "pending_review" ? "likely" : "none");
  return out;
}

// Kalshi's 50% point (K) for one event at the time M Science published. Browser memory only; nothing is logged or sent.
const ladders = new Map<string, Promise<LadderTicks[]>>();
const eqCache = new Map<string, Promise<number | null>>();
function equilibrium(ev: IndexRow, row: MsRow): Promise<number | null> {
  const T = asOfFor(row), id = `${ev.eventTicker}|${T}`;
  let p = eqCache.get(id);
  if (!p) {
    let l = ladders.get(ev.eventTicker);
    if (!l) { l = loadTicks(ev); ladders.set(ev.eventTicker, l); }
    p = l.then((lt) => { const k = estimateK({ row, event: ev, daysAfterPeriodEnd: null, via: "auto_similar_key" }, lt, new AuditLog()); return k.K ?? k.KMedianInterp; }).catch(() => null);
    eqCache.set(id, p);
  }
  return p;
}
const gapTxt = (g: number | null) => (g === null ? "" : ` (${g > 0 ? "+" : ""}${pctTxt(g, 0)})`);
const val = (v: number | null, unit: string) => (v === null ? "–" : `${compact(v)}${unit ? ` ${unit}` : ""}`);

/** Side-by-side numbers so a reviewer can see whether M Science and Kalshi describe the same metric. */
function Compare({ ev, rows, metric }: { ev: IndexRow; rows: MsRow[]; metric: string }) {
  const [eq, setEq] = useState<(number | null | undefined)[]>([]);
  const [all, setAll] = useState(false);
  const list = useMemo(() => latestRows(rows, 5), [rows]);
  useEffect(() => {
    let live = true;
    setEq([]);
    list.forEach((r, i) => equilibrium(ev, r).then((v) => { if (live) setEq((a) => { const b = [...a]; b[i] = v; return b; }); }));
    return () => { live = false; };
  }, [ev, list]);
  if (!list.length) return null;
  const r = list[0], K = eq[0], unit = r.unit && r.unit.toLowerCase() !== "unknown" ? r.unit : "";
  // Kalshi stores "236 million" as 236: put it on the strike scale, as the link check does.
  const settled = onStrikeScale(ev.settlementValue, ev.strikes);
  // The reported number is the same for every estimate of the quarter; take it from whichever row carries it.
  const A = rows.find((x) => x.A !== null)?.A ?? null;
  const hint = scaleHint(r.M, K) || scaleHint(A, settled);
  return (
    <div className="mt-compare">
      <table>
        <tbody>
          <tr><th>Metric name</th><td><span className="mt-mscience">M Science</span> &ldquo;{metric}&rdquo;</td><td><span className="mt-kalshi">Kalshi</span> &ldquo;{ev.kalshiMetricPhrase || ev.kalshiTitle}&rdquo;</td></tr>
          <tr><th title="M Science's latest estimate for this quarter">Estimate</th><td><span className="mt-mscience">M Science</span> {val(r.M, unit)}<span className="muted"> · published {r.estimateTs ? utc(r.estimateTs) : r.estimateDate}</span></td>
            <td title="The value where Kalshi's 'above X?' prices cross 50%, at the time M Science published its estimate"><span className="mt-kalshi">Kalshi</span> middle guess (50% point): {K === undefined ? "loading…" : K === null ? "no Kalshi prices at that time" : <>{compact(K)}{gapTxt(gapPct(r.M, K))}</>}</td></tr>
          <tr><th title="Reported is the real result from the file; Kalshi's number is what the market settled at">Result</th><td><span className="mt-mscience">M Science</span> reported: {val(A, unit)}</td>
            <td><span className="mt-kalshi">Kalshi</span> settled: {settled === null ? "not settled" : <>{compact(settled)}{gapTxt(gapPct(A, settled))}</>}</td></tr>
        </tbody>
      </table>
      <p className="muted" style={{ margin: "2px 0 0" }}>Percentages show how far M Science is from Kalshi. Close numbers suggest the same metric.</p>
      {hint && <p className="mt-warn" style={{ margin: "4px 0 0" }}>{hint}</p>}
      {list.length > 1 && (
        <details open={all} onToggle={(e) => setAll((e.currentTarget as HTMLDetailsElement).open)}>
          <summary>Last {list.length} estimates</summary>
          <table>
            <thead><tr><th>Published</th><th>M Science estimate</th><th>Kalshi 50% point then</th></tr></thead>
            <tbody>{list.map((x, i) => (
              <tr key={x.line}><td>{x.estimateTs ? utc(x.estimateTs) : x.estimateDate}</td><td>{val(x.M, unit)}</td><td>{eq[i] === undefined ? "loading…" : eq[i] === null ? "no prices then" : <>{compact(eq[i])}{gapTxt(gapPct(x.M, eq[i]))}</>}</td></tr>
            ))}</tbody>
          </table>
        </details>
      )}
    </div>
  );
}

function Candidate({ ev, why, period, metrics, defMetric, name, ms, onDone }: {
  ms: MsRow[]; ev: IndexRow; why?: string[]; period: { fy: number; fq: number }; metrics: string[]; defMetric: string; name: string; onDone: () => Promise<void>;
}) {
  const [metric, setMetric] = useState(defMetric);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");
  const [working, setWorking] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const noName = !name.trim();
  const qOff = ev.fiscalYear === null || ev.fiscalQuarter === null || ev.fiscalQuarter === 0 || period.fq === 0 ? null : (period.fy * 4 + period.fq) - (ev.fiscalYear * 4 + ev.fiscalQuarter);
  const shifted = qOff !== null && Math.abs(qOff) === 1;

  const act = async (kind: "approve" | "reject") => {
    setWorking(true); setMsg(null);
    const r = kind === "approve" ? await idxApprove(ev.eventTicker, metric, name.trim(), undefined, shifted ? period : undefined) : await idxReject(ev.eventTicker, name.trim(), reason.trim());
    if (!r.ok) { setMsg(`That did not save: ${r.error}`); setWorking(false); return; }
    setRejecting(false); setReason("");
    if (r.warning) setMsg(r.warning);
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
      {why && <div className="mt-row" style={{ margin: "4px 0" }}><span className="mt-chip good">Suggested</span>{why.map((w) => <span key={w} className={`mt-chip ${w === "meaning differs" || w === "% vs level" || w.endsWith("fits better") ? "bad" : "mute"}`}>{w}</span>)}</div>}
      <div className="muted">
        <code>{ev.eventTicker}</code> · FY{ev.fiscalYear ?? "?"} {ev.fiscalQuarter === 0 ? "full year" : `Q${ev.fiscalQuarter ?? "?"}`} · Kalshi calls it &ldquo;{ev.kalshiMetricPhrase ?? "?"}&rdquo; · {strikeRange(ev.strikes)}
      </div>
      <Compare ev={ev} rows={ms} metric={defMetric} />
      <a href={kalshiEventUrl(ev.eventTicker)} target="_blank" rel="noreferrer" onClick={(e) => { e.preventDefault(); openExternal(kalshiEventUrl(ev.eventTicker)); }}>Open Kalshi event ↗</a>
      <details>
        <summary>Kalshi rules text</summary>
        <pre className="mt-rules">{ev.kalshiRulesText || "(empty)"}</pre>
      </details>
      {shifted && <p className="mt-warn" style={{ marginTop: 6 }}>Kalshi labels this FY{ev.fiscalYear} Q{ev.fiscalQuarter}; M Science says FY{period.fy} Q{period.fq}. Approve only if the reporting dates line up (fiscal vs calendar quarter). Both labels are written into the note.</p>}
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

function NeedBlock({ need, sameQuarter, metrics, name, rev, open, byEvent, onToggle, onDone }: {
  need: Need; sameQuarter: boolean; metrics: string[]; name: string; rev: number; open: boolean; onToggle: (o: boolean) => void; onDone: () => Promise<void>;
  /** The loaded (parsed) index: the endpoint returns raw rows whose strikes are not yet scaled to base units. */
  byEvent: Map<string, IndexRow>;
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
      setFailed(false); setCands(c.map((e) => byEvent.get(e.eventTicker) ?? e));
    });
    return () => { live = false; };
  }, [open, wide, rev, need.ticker, need.fy, need.fq, byEvent]);

  const sorted = useMemo(() => {
    const same = (e: IndexRow) => e.fiscalYear === need.fy && e.fiscalQuarter === need.fq;
    const seen = new Set(need.suggestedEvents.map((e) => e.eventTicker));
    const rest = [...(cands ?? [])].filter((e) => !seen.has(e.eventTicker)).sort((a, b) => Number(same(b)) - Number(same(a)) || (b.closeTs ?? 0) - (a.closeTs ?? 0));
    return [...need.suggestedEvents, ...rest];
  }, [cands, need.fy, need.fq, need.suggestedEvents]);

  return (
    <details open={open} onToggle={(e) => { const o = (e.currentTarget as HTMLDetailsElement).open; if (o !== open) onToggle(o); }} style={{ marginBottom: 6 }}>
      <summary>
        <code>{need.display}</code> <span className="mt-chip mute" style={{ marginLeft: 6 }}>{need.status === "pending_review" ? "⏳ Needs review" : "– Not linked"}</span>
        {sameQuarter && <span className="mt-chip warn" style={{ marginLeft: 6 }}>Kalshi has this quarter</span>}
        {need.lines > 1 && <span className="muted"> · {need.lines} rows</span>}
      </summary>
      <div style={{ padding: "6px 0 0 14px" }}>
        {failed && <p className="mt-warn">Could not load Kalshi events for {need.ticker}.</p>}
        {!failed && cands === null && <p className="muted">Loading…</p>}
        {cands && !sorted.length && <p className="muted">No Kalshi events found for {need.ticker}{wide ? "" : ` in FY${need.fy} Q${need.fq}`}.</p>}
        {sorted.map((ev) => <Candidate key={ev.eventTicker} ev={ev} why={need.suggested.get(ev.eventTicker)} period={{ fy: need.fy, fq: need.fq }} metrics={metrics} defMetric={need.metric} name={name} ms={need.ms} onDone={onDone} />)}
        {!wide && <button className="btn" style={{ marginTop: 6 }} onClick={() => setWide(true)}>Show other periods of {need.ticker}</button>}
      </div>
    </details>
  );
}

export function Decisions({ res, index, name, onName, onChanged, priority = new Set<string>() }: {
  res: PipelineResult; index: MatchIndex; name: string; onName: (n: string) => void; onChanged: () => Promise<void>;
  /** Keys where Kalshi has an event for the same ticker and quarter: shown first. */
  priority?: Set<string>;
}) {
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [rev, setRev] = useState(0);
  const [max, setMax] = useState(30);
  const byEvent = useMemo(() => new Map(index.rows.map((r) => [r.eventTicker, r])), [index]);

  const { needs, unlikely, none, metricsBy } = useMemo(() => {
    const m = new Map<string, Need>();
    for (const r of res.rows) {
      if ((r.status !== "no_contract" && r.status !== "pending_review") || !r.row) continue;
      const p = r.row.parts;
      const n = m.get(r.key);
      if (n) { n.lines++; n.ms.push(r.row); }
      else {
        const rc = res.selection.reviewCandidates.find((c) => c.row.matchKey === r.key);
        const suggested = new Map<string, string[]>((rc?.events ?? []).map((e, i) => [e.eventTicker, rc?.why?.[i] ?? []]));
        m.set(r.key, { key: r.key, display: r.keyDisplay, ticker: p.ticker, metric: metricOf(r.keyDisplay, p.metric), fy: p.fiscalYear, fq: p.fiscalQuarter, status: r.status, lines: 1, ms: [r.row], suggested, suggestedEvents: rc?.events ?? [] });
      }
    }
    const mb = new Map<string, string[]>();
    for (const c of res.ingest.clean) {
      const a = mb.get(c.parts.ticker) ?? [];
      const mt = metricOf(c.keyDisplay, c.parts.metric);
      if (!a.some((x) => x.toLowerCase() === mt.toLowerCase())) a.push(mt);
      mb.set(c.parts.ticker, a);
    }
    const tiers = reviewTiers(res);
    const sorted = [...m.values()].sort((a, b) => Number(priority.has(b.key)) - Number(priority.has(a.key)) || Number(b.status === "pending_review") - Number(a.status === "pending_review") || a.display.localeCompare(b.display));
    const by = (t: Tier) => sorted.filter((n) => (tiers.get(n.key) ?? "none") === t);
    return { needs: by("likely"), unlikely: by("unlikely"), none: by("none"), metricsBy: mb };
  }, [res, priority]);
  const [showUnlikely, setShowUnlikely] = useState(false);
  const [showNone, setShowNone] = useState(false);
  const block = (n: Need) => (
    <NeedBlock key={n.key} need={n} sameQuarter={priority.has(n.key)} metrics={metricsBy.get(n.ticker) ?? [n.metric]} name={name} rev={rev} open={open.has(n.key)} byEvent={byEvent}
      onToggle={(o) => setOpen((s) => { const t = new Set(s); if (o) t.add(n.key); else t.delete(n.key); return t; })} onDone={done} />
  );


  const done = async () => {
    const y = window.scrollY;
    await onChanged();
    setRev((v) => v + 1);
    requestAnimationFrame(() => window.scrollTo({ top: y }));
  };

  return (
    <div className="card card-pad mt-sec" id="mt-decisions">
      <h3>Link by hand: {needs.length} likely {needs.length === 1 ? "match" : "matches"} to check</h3>
      <p>
        Open a row, read Kalshi&rsquo;s rules, and approve the event only if it settles on the same number. Nothing is used until a person approves it. Approvals are saved to the local contract list with your name.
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
      {!needs.length && <p className="muted">No likely matches left to check.</p>}
      {needs.slice(0, max).map(block)}
      {needs.length > max && <button className="btn" onClick={() => setMax(max + 30)}>Show more ({needs.length - max} left)</button>}
      <details className="mt-how" onToggle={(e) => setShowUnlikely((e.currentTarget as HTMLDetailsElement).open)}>
        <summary><b>Probably not a match ({unlikely.length})</b> <span className="muted">a Kalshi market looks similar, but another M Science metric fits it better or the meaning differs (US vs global, % vs level…)</span></summary>
        {showUnlikely && <div style={{ marginTop: 8 }}>{unlikely.map(block)}</div>}
      </details>
      <details className="mt-how" onToggle={(e) => setShowNone((e.currentTarget as HTMLDetailsElement).open)}>
        <summary><b>No similar Kalshi market ({none.length})</b> <span className="muted">Kalshi lists other numbers for these companies, nothing like this metric. Open one only to link by hand.</span></summary>
        {showNone && <div style={{ marginTop: 8 }}>{none.slice(0, 200).map(block)}{none.length > 200 && <p className="muted">Showing the first 200.</p>}</div>}
      </details>
    </div>
  );
}
