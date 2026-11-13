import { useMemo, useState } from "react";
import { kalshiEventUrl } from "../../lib/matchIndex";
import { openExternal } from "../../lib/openExternal";
import type { PipelineResult } from "../../lib/pipeline";
import { asOfFor } from "../../lib/prices";
import { compact } from "./shared";

export function ContractWorkbench({ res, selectedKey, onOpen }: { res: PipelineResult; selectedKey: string | null; onOpen: (key: string) => void }) {
  const [query, setQuery] = useState("");
  const rows = useMemo(() => {
    const groups = new Map<string, { label: string; eventTicker: string; at: number; M: number; K: number; A: number; delta: number }[]>();
    for (const r of res.rows) {
      if (r.status !== "scored" || !r.row || !r.event || !r.input || r.input.K === null || r.input.A === null) continue;
      const A = Math.abs(r.input.A), item = { label: r.keyDisplay, eventTicker: r.event.eventTicker, at: asOfFor(r.row), M: r.input.M, K: r.input.K, A: r.input.A, delta: Math.abs(r.input.M - r.input.A) / A - Math.abs(r.input.K - r.input.A) / A };
      groups.set(r.key, [...(groups.get(r.key) ?? []), item]);
    }
    return [...groups.entries()].map(([key, items]) => { const ordered = items.sort((a, b) => a.at - b.at); return { key, label: ordered[0].label, updates: ordered.length, first: ordered[0].at, latest: ordered.at(-1)! }; }).filter((r) => r.label.toLowerCase().includes(query.trim().toLowerCase())).sort((a, b) => b.updates - a.updates || b.latest.at - a.latest.at);
  }, [query, res.rows]);
  const publications = rows.reduce((n, row) => n + row.updates, 0);
  return <section className="mt-workbench" aria-labelledby="workbench-title">
    <div className="mt-workbench-head"><div><h3 id="workbench-title">Contract quarters</h3><p>{publications} individual M Science publications are grouped into {rows.length} quarters. Kalshi is sampled at the supplied time, or at the prior market close when the export provides a date only.</p></div><b className="mt-workbench-count">{publications}<small>scored publications<br />{rows.length} contract quarters</small></b></div>
    <div className="mt-workbench-tools"><input className="mt-in" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search ticker or metric" aria-label="Search contracts" /></div>
    <div className="mt-scroll mt-workbench-table"><table className="mt-table"><thead><tr><th>Contract quarter</th><th className="num">Updates</th><th className="num">Latest M / K</th><th className="num">Actual</th><th className="num">Closer last time</th></tr></thead><tbody>{rows.map((r) => <tr key={r.key} className={`click${r.key === selectedKey ? " sel" : ""}`} onClick={() => onOpen(r.key)}><td><a className="mt-kalshi-link" href={kalshiEventUrl(r.latest.eventTicker)} target="_blank" rel="noreferrer" onClick={(e) => { e.preventDefault(); e.stopPropagation(); openExternal(kalshiEventUrl(r.latest.eventTicker)); }} title={`Open ${r.latest.eventTicker} on Kalshi`}><code>{r.label}</code></a><small><a className="btn mt-kalshi-button mt-kalshi-button-small" href={kalshiEventUrl(r.latest.eventTicker)} target="_blank" rel="noreferrer" onClick={(e) => { e.preventDefault(); e.stopPropagation(); openExternal(kalshiEventUrl(r.latest.eventTicker)); }}>Open Kalshi ↗</a> <code>{r.latest.eventTicker}</code> · from {new Date(r.first * 1000).toISOString().slice(0, 10)}</small></td><td className="num">{r.updates}</td><td className="num">{compact(r.latest.M)} / {compact(r.latest.K)}</td><td className="num">{compact(r.latest.A)}</td><td className={`num ${r.latest.delta < 0 ? "win-m" : r.latest.delta > 0 ? "win-k" : ""}`}>{r.latest.delta < 0 ? "M Science" : r.latest.delta > 0 ? "Kalshi" : "Same"}</td></tr>)}{!rows.length && <tr><td colSpan={5} className="muted">No scored contract-quarters match this search.</td></tr>}</tbody></table></div>
  </section>;
}
