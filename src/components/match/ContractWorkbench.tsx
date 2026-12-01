import { useMemo, useState } from "react";
import { kalshiEventUrl } from "../../lib/matchIndex";
import { openExternal } from "../../lib/openExternal";
import type { PipelineResult } from "../../lib/pipeline";
import type { ErrorBase } from "../../lib/errorBase";
import { comparisons, type KMethod } from "../../lib/scoring";
import { compact } from "./shared";

export function ContractWorkbench({ res, method, base, selectedKey, onOpen }: { res: PipelineResult; method: KMethod; base: ErrorBase; selectedKey: string | null; onOpen: (key: string) => void }) {
  const [query, setQuery] = useState("");
  const contracts = useMemo(() => {
    const groups = new Map<string, { label: string; eventTicker: string; at: number; M: number; K: number; A: number; delta: number }[]>();
    for (const { row, input, score } of comparisons(res, method, undefined, base)) {
      const item = { label: row.keyDisplay, eventTicker: row.event!.eventTicker, at: row.k!.T, M: input.M, K: input.K, A: input.A, delta: score.mMinusK };
      const group = groups.get(row.key);
      if (group) group.push(item);
      else groups.set(row.key, [item]);
    }
    return [...groups.entries()].map(([key, items]) => {
      items.sort((a, b) => a.at - b.at);
      return { key, label: items[0].label, updates: items.length, first: items[0].at, latest: items.at(-1)! };
    }).sort((a, b) => b.updates - a.updates || b.latest.at - a.latest.at);
  }, [method, base, res]);
  const rows = contracts.filter((r) => r.label.toLowerCase().includes(query.trim().toLowerCase()));
  const publications = rows.reduce((n, row) => n + row.updates, 0);
  return <section className="mt-workbench" aria-labelledby="workbench-title">
    <div className="mt-workbench-head"><div><h3 id="workbench-title">Contract quarters</h3><p>Inspect scored publications under the selected Kalshi method and error base, including quarters you left out of the analysis. The table shows the latest paired forecast for each period.</p></div><b className="mt-workbench-count">{publications}<small>scored publications<br />{rows.length} contract quarters</small></b></div>
    <div className="mt-workbench-tools"><input className="mt-in" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search ticker or metric" aria-label="Search contracts" /></div>
    <div className="mt-scroll mt-workbench-table"><table className="mt-table">
      <thead><tr><th scope="col">Contract quarter</th><th scope="col" className="num">Updates</th><th scope="col" className="num">Latest M Science / Kalshi</th><th scope="col" className="num">Actual</th><th scope="col" className="num">Closer last time</th></tr></thead>
      <tbody>{rows.map((r) => <tr key={r.key} className={r.key === selectedKey ? "sel" : undefined}>
        <td><button type="button" className="btn" aria-pressed={r.key === selectedKey} onClick={() => onOpen(r.key)}><code>{r.label}</code></button>
          <small><a className="btn mt-kalshi-button mt-kalshi-button-small" href={kalshiEventUrl(r.latest.eventTicker)} target="_blank" rel="noreferrer" onClick={(e) => { e.preventDefault(); openExternal(kalshiEventUrl(r.latest.eventTicker)); }} aria-label={`Open ${r.latest.eventTicker} on Kalshi`}>Open Kalshi ↗</a> <code>{r.latest.eventTicker}</code> · from {new Date(r.first * 1000).toISOString().slice(0, 10)}</small></td>
        <td className="num">{r.updates}</td><td className="num">{compact(r.latest.M)} / {compact(r.latest.K)}</td><td className="num">{compact(r.latest.A)}</td>
        <td className={`num ${r.latest.delta < 0 ? "win-m" : r.latest.delta > 0 ? "win-k" : ""}`}>{r.latest.delta < 0 ? "M Science" : r.latest.delta > 0 ? "Kalshi" : "Same"}</td>
      </tr>)}{!rows.length && <tr><td colSpan={5} className="muted">No scored contract-quarters match this search, forecast method or error base.</td></tr>}</tbody>
    </table></div>
  </section>;
}
