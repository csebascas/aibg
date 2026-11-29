import { useMemo, useState } from "react";
import { aliasTicker } from "../../lib/keys";
import { kalshiEventUrl, type IndexRow, type MatchIndex } from "../../lib/matchIndex";
import { openExternal } from "../../lib/openExternal";
import { idxReject } from "./idxApi";
import type { PipelineResult } from "../../lib/pipeline";

// The matching funnel agreed on Nov 24: same ticker -> same fiscal year and quarter -> same metric.
// Counts are contract-quarters (one per match key), not file lines. No AI: a person approves every link.

export interface FunnelKey {
  key: string; display: string; ticker: string; fy: number; fq: number;
  tickerOnKalshi: boolean; quarterOnKalshi: boolean; linked: boolean;
  /** Pipeline status of the key's newest row when it is not linked. */
  status: string; rule?: string; reason: string;
}

const LINKED = new Set(["scored", "unreported", "k_failed"]);
/** Kalshi's KPI markets start in 2024; earlier quarters can never match, so they stay out of the funnel. */
export const FIRST_YEAR = 2024;

export function funnelKeys(res: PipelineResult, index: MatchIndex): FunnelKey[] {
  const tickers = new Set(index.rows.map((e) => aliasTicker(e.ticker)));
  const quarters = new Set(index.rows.map((e) => `${aliasTicker(e.ticker)}|${e.fiscalYear}|${e.fiscalQuarter}`));
  const by = new Map<string, FunnelKey>();
  for (const r of res.rows) {
    if (!r.row) continue;
    const p = r.row.parts, t = aliasTicker(p.ticker);
    if (p.fiscalYear < FIRST_YEAR) continue; // Kalshi KPI markets start in 2024
    const cur = by.get(r.key);
    const linked = LINKED.has(r.status) || !!cur?.linked;
    by.set(r.key, {
      key: r.key, display: r.keyDisplay, ticker: p.ticker, fy: p.fiscalYear, fq: p.fiscalQuarter,
      tickerOnKalshi: tickers.has(t), quarterOnKalshi: quarters.has(`${t}|${p.fiscalYear}|${p.fiscalQuarter}`), linked,
      status: linked ? "linked" : r.status, rule: r.rule, reason: r.reason,
    });
  }
  return [...by.values()];
}

export function Funnel({ keys, likely }: { keys: FunnelKey[]; likely: number }) {
  const steps = useMemo(() => {
    const n = keys.length;
    const t = keys.filter((k) => k.tickerOnKalshi).length;
    const q = keys.filter((k) => k.quarterOnKalshi).length;
    const l = keys.filter((k) => k.linked).length;
    return [
      { label: "In the file, 2024 on", n, note: "contract-quarters (ticker + metric + year + quarter)" },
      { label: "Company is on Kalshi", n: t, note: "Kalshi lists some KPI market for this ticker" },
      { label: "Same quarter on Kalshi", n: q, note: "a Kalshi event for that ticker, fiscal year and quarter" },
      { label: "Linked to a Kalshi event", n: l, note: "approved, or an exact / clear wording match" },
    ];
  }, [keys]);
  const missed = keys.filter((k) => k.quarterOnKalshi && !k.linked);
  const blocked = missed.filter((k) => k.status === "blocked");
  const max = Math.max(1, steps[0].n);
  return <section className="card card-pad mt-funnel" aria-labelledby="funnel-title">
    <h3 id="funnel-title">Matching</h3>
    <p>Each step keeps the contract-quarters that pass. The gap between the last two bars is where a person needs to look.</p>
    <div className="mt-funnel-bars">
      {steps.map((s) => <div key={s.label}>
        <span>{s.label}<small>{s.note}</small></span>
        <i><b style={{ width: `${(s.n / max) * 100}%` }} /></i>
        <strong>{s.n}</strong>
      </div>)}
    </div>
    <p className="mt-sent"><b>{missed.length}</b> contract-quarters are for a company and quarter Kalshi trades but are not linked. Most are metrics Kalshi has no market for (revenue, yields, segments); <b>{likely}</b> look like real matches and are listed first below{blocked.length ? <>; <b>{blocked.length}</b> were linked but stopped by a safety check (list at the bottom)</> : null}.</p>
  </section>;
}

export function BlockedList({ keys }: { keys: FunnelKey[] }) {
  const blocked = keys.filter((k) => !k.linked && k.status === "blocked");
  if (!blocked.length) return null;
  return <details className="mt-how"><summary><b>Stopped by a safety check ({blocked.length})</b></summary>
    <table className="mt-table" style={{ marginTop: 8 }}><thead><tr><th>Contract-quarter</th><th>Check</th><th>Why</th></tr></thead><tbody>
      {blocked.map((k) => <tr key={k.key}><td><code>{k.display}</code></td><td>{k.rule}</td><td>{k.reason}</td></tr>)}
    </tbody></table>
    <p className="muted">These are not errors to approve away. The checks are in “How it’s calculated” (step 2).</p>
  </details>;
}

const VIA_WORD: Record<string, string> = {
  auto_series_key: "Same Kalshi series a person approved for another quarter",
  auto_exact_key: "Same wording as Kalshi",
  auto_similar_key: "Near-identical wording",
  auto_fit_key: "Only ladder the number fits + similar wording",
};

/** Links made by a rule rather than a person: listed so someone can spot-check them and reject a wrong one. */
export function AutoLinked({ res, name, onChanged }: { res: PipelineResult; name: string; onChanged: () => Promise<void> }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const links = useMemo(() => {
    const by = new Map<string, { display: string; ev: IndexRow; via: string }>();
    for (const m of res.selection.matched) if (m.via !== "exact_key") by.set(`${m.row.matchKey}→${m.event.eventTicker}`, { display: m.row.keyDisplay, ev: m.event, via: m.via });
    return [...by.values()].sort((a, b) => a.via.localeCompare(b.via) || a.display.localeCompare(b.display));
  }, [res]);
  if (!links.length) return null;
  const reject = async (ev: IndexRow) => {
    setBusy(ev.eventTicker); setMsg(null);
    const r = await idxReject(ev.eventTicker, name.trim(), "Wrong automatic link (spot check)");
    if (!r?.ok) setMsg("That did not save. Is the dev server running (npm run dev)?");
    else await onChanged();
    setBusy(null);
  };
  return <details className="mt-how" open={links.some((l) => l.via === "auto_fit_key")}>
    <summary><b>Linked automatically by a rule ({links.length}): spot-check these</b></summary>
    <p className="muted" style={{ marginTop: 6 }}>Open each on Kalshi and check it settles on the same number. Reject a wrong one and it is never used again.{!name.trim() && " Type your name in “Link by hand” to enable Reject."}</p>
    {msg && <p className="mt-warn">{msg}</p>}
    <table className="mt-table"><thead><tr><th>M Science contract-quarter</th><th>Kalshi event</th><th>Why it linked</th><th /></tr></thead><tbody>
      {links.map((l) => <tr key={l.display + l.ev.eventTicker}>
        <td><code>{l.display}</code></td>
        <td><a href={kalshiEventUrl(l.ev.eventTicker)} target="_blank" rel="noreferrer" onClick={(e) => { e.preventDefault(); openExternal(kalshiEventUrl(l.ev.eventTicker)); }}>{l.ev.kalshiMetricPhrase ?? l.ev.kalshiTitle} ↗</a><small className="mt-sub">{l.ev.eventTicker}</small></td>
        <td>{VIA_WORD[l.via] ?? l.via}</td>
        <td><button className="btn" disabled={!name.trim() || busy !== null} onClick={() => reject(l.ev)}>{busy === l.ev.eventTicker ? "Saving…" : "Reject"}</button></td>
      </tr>)}
    </tbody></table>
  </details>;
}
