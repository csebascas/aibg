import { useEffect, useMemo, useState } from "react";
import { loadMeta } from "../../lib/contracts";
import { checkLink, type LinkCheck } from "../../lib/linkCheck";
import { kalshiEventUrl, strikeFor, type IndexRow } from "../../lib/matchIndex";
import { openExternal } from "../../lib/openExternal";
import type { PipelineResult } from "../../lib/pipeline";
import { marketEstimate, type KMethod } from "../../lib/scoring";
import { idxReject } from "./idxApi";
import { compact, pctTxt } from "./shared";

// Outliers first: every linked contract-quarter checked against how Kalshi actually settled. A link where
// Kalshi's strikes settled against M Science's own reported number is not the same metric, so its "miss" is
// not a forecast error. A person decides: leave it out of the results, or reject the link for good.

export interface LinkRow { key: string; display: string; ev: IndexRow; A: number; check: LinkCheck; mErr: number | null; kErr: number | null }

export function useLinkChecks(res: PipelineResult | null, method: KMethod): LinkRow[] | null {
  const [rows, setRows] = useState<{ res: PipelineResult; method: KMethod; data: LinkRow[] } | null>(null);
  useEffect(() => {
    if (!res) { setRows(null); return; }
    let live = true;
    setRows(null);
    (async () => {
      const byKey = new Map<string, { display: string; ev: IndexRow; A: number; m: number[]; k: number[] }>();
      for (const r of res.rows) {
        if (!r.event || !r.row || r.row.A === null) continue;
        const g = byKey.get(r.key) ?? { display: r.keyDisplay, ev: r.event, A: r.row.A, m: [], k: [] };
        const K = r.k ? marketEstimate(r.k, method) : null;
        if (K != null && r.row.A !== 0) {
          g.m.push(Math.abs(r.row.M - r.row.A) / Math.abs(r.row.A));
          g.k.push(Math.abs(K - r.row.A) / Math.abs(r.row.A));
        }
        byKey.set(r.key, g);
      }
      const strikesOf = new Map<string, Promise<{ strike: number; outcome: "yes" | "no" | null }[]>>();
      const out: LinkRow[] = [];
      for (const [key, g] of byKey) {
        if (!strikesOf.has(g.ev.eventTicker)) strikesOf.set(g.ev.eventTicker, Promise.all(g.ev.r2Paths.map(async (path, i) => {
          const meta = await loadMeta("kalshi", path.split("/").pop()!).catch(() => null);
          return { strike: strikeFor(g.ev, meta?.strike, i), outcome: meta?.outcome ?? null };
        })).then((l) => l.filter((x): x is { strike: number; outcome: "yes" | "no" | null } => x.strike !== undefined && x.strike !== null)));
        const check = checkLink(g.A, await strikesOf.get(g.ev.eventTicker)!, g.ev.settlementValue);
        const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
        out.push({ key, display: g.display, ev: g.ev, A: g.A, check, mErr: g.m.length ? mean(g.m) : null, kErr: g.k.length ? mean(g.k) : null });
      }
      if (live) setRows({ res, method, data: out });
    })();
    return () => { live = false; };
  }, [res, method]);
  return rows && rows.res === res && rows.method === method ? rows.data : null;
}

const RANK: Record<LinkCheck["verdict"], number> = { units: 0, different: 1, unknown: 2, same: 3 };
const WORD: Record<LinkCheck["verdict"], { cls: string; icon: string; text: string }> = {
  units: { cls: "bad", icon: "✕", text: "Units differ" },
  different: { cls: "bad", icon: "✕", text: "Different number" },
  unknown: { cls: "mute", icon: "?", text: "Can't check yet" },
  same: { cls: "good", icon: "✓", text: "Consistent" },
};

export const suspectKeys = (rows: LinkRow[] | null) => (rows ?? []).filter((r) => r.check.verdict === "units" || r.check.verdict === "different").map((r) => r.key);

export function LinkReview({ rows, excluded, onToggle, onExclude, name, onChanged }: {
  rows: LinkRow[] | null; excluded: Set<string>; onToggle: (key: string) => void; onExclude: (keys: string[]) => void;
  name: string; onChanged: () => Promise<void>;
}) {
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const sorted = useMemo(() => [...(rows ?? [])].sort((a, b) => RANK[a.check.verdict] - RANK[b.check.verdict] || (b.mErr ?? 0) - (a.mErr ?? 0)), [rows]);
  if (!rows) return <section className="card card-pad"><h3>Check the links</h3><p className="muted">Reading Kalshi results…</p></section>;
  const bad = sorted.filter((r) => RANK[r.check.verdict] <= 1);
  const big = sorted.filter((r) => r.check.verdict === "same" && ((r.mErr ?? 0) > 0.25 || (r.kErr ?? 0) > 0.25));
  const shown = all ? sorted : [...bad, ...big];
  const reject = async (r: LinkRow) => {
    setBusy(r.key); setMsg(null);
    const ok = await idxReject(r.ev.eventTicker, name.trim(), `Kalshi settles on a different number than this M Science metric (${r.check.verdict})`);
    if (!ok.ok) setMsg(`That did not save: ${ok.error}`); else await onChanged();
    setBusy(null);
  };
  return <section className="card card-pad mt-linkreview" aria-labelledby="lr-title">
    <h3 id="lr-title">Settlement consistency</h3>
    <p>Inputs are the linked metric’s reported value, strike thresholds, and available Kalshi settlement results. A conflict flags the definition or units for review. Agreement on a range of strikes can support a link without establishing that the values were identical.</p>
    <div className="mt-kpis">
      <div className="mt-kpi lead"><span>Kalshi settled differently</span><b className={bad.length ? "neg" : ""}>{bad.length}</b><small>of {rows.length} linked quarters: probably wrong links</small></div>
      <div className="mt-kpi"><span>Consistent, large forecast error</span><b>{big.length}</b><small>at least one mean absolute error above 25%</small></div>
      <div className="mt-kpi"><span>Consistent settlements</span><b>{rows.filter((r) => r.check.verdict === "same").length}</b><small>Kalshi agrees with the reported number</small></div>
    </div>
    {bad.length > 0 && <div className="mt-row" style={{ margin: "10px 0" }}>
      <button className="btn primary" disabled={bad.every((r) => excluded.has(r.key))} onClick={() => onExclude(bad.map((r) => r.key))}>Leave all {bad.length} out of the results</button>
      <span className="muted">You can undo this per row. Reject a link to remove it for good (type your name in &ldquo;Link by hand&rdquo; first).</span>
    </div>}
    {msg && <p className="mt-warn">{msg}</p>}
    <div className="mt-scroll" style={{ maxHeight: 520 }}><table className="mt-table">
      <thead><tr><th>M Science contract-quarter</th><th>Linked Kalshi event</th><th>Check</th><th className="num">Reported</th><th className="num">Kalshi settled</th><th className="num" title="This settlement check always uses % of reported, whatever error base Results uses">M Science off by (% of reported)</th><th className="num" title="This settlement check always uses % of reported, whatever error base Results uses">Kalshi off by (% of reported)</th><th /></tr></thead>
      <tbody>{shown.map((r) => {
        const w = WORD[r.check.verdict];
        return <tr key={r.key} className={excluded.has(r.key) ? "mt-row-out" : undefined}>
          <td><code>{r.display}</code>{excluded.has(r.key) && <small className="mt-sub">left out of results</small>}</td>
          <td><a href={kalshiEventUrl(r.ev.eventTicker)} target="_blank" rel="noreferrer" onClick={(e) => { e.preventDefault(); openExternal(kalshiEventUrl(r.ev.eventTicker)); }}>{r.ev.kalshiMetricPhrase ?? r.ev.kalshiTitle} ↗</a><small className="mt-sub">{r.ev.eventTicker} · {r.ev.labelStatus === "APPROVED" ? `approved${r.ev.reviewedBy ? ` by ${r.ev.reviewedBy}` : ""}` : "linked by rule"}</small></td>
          <td><span className={`mt-chip ${w.cls}`}><span aria-hidden>{w.icon}</span>{w.text}</span><small className="mt-sub">{r.check.note}</small></td>
          <td className="num">{compact(r.A, 4)}</td>
          <td className="num">{compact(r.check.kalshiValue, 4)}</td>
          <td className="num">{pctTxt(r.mErr)}</td>
          <td className="num">{pctTxt(r.kErr)}</td>
          <td><div className="mt-row" style={{ flexWrap: "nowrap" }}>
            <button className="btn" onClick={() => onToggle(r.key)}>{excluded.has(r.key) ? "Put back" : "Leave out"}</button>
            {r.check.verdict !== "same" && <button className="btn" disabled={!name.trim() || busy !== null} onClick={() => reject(r)}>{busy === r.key ? "Saving…" : "Reject link"}</button>}
          </div></td>
        </tr>;
      })}{!shown.length && <tr><td colSpan={8} className="muted">{rows.length ? `No flagged discrepancies or large errors. Settlement evidence unavailable for ${rows.filter((r) => r.check.verdict === "unknown").length} of ${rows.length} quarters checked.` : "No linked periods with a reported value to check."}</td></tr>}</tbody>
    </table></div>
    <button className="btn" style={{ marginTop: 8 }} onClick={() => setAll(!all)}>{all ? "Show outliers only" : `Show all ${rows.length} linked quarters`}</button>
  </section>;
}
