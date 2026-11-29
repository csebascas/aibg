import { useEffect, useMemo, useState } from "react";
import { loadMeta } from "../../lib/contracts";
import { checkLink, type LinkCheck } from "../../lib/linkCheck";
import { kalshiEventUrl, strikeFor, type IndexRow } from "../../lib/matchIndex";
import { openExternal } from "../../lib/openExternal";
import type { PipelineResult } from "../../lib/pipeline";
import { idxReject } from "./idxApi";
import { compact, pctTxt } from "./shared";

// Outliers first: every linked contract-quarter checked against how Kalshi actually settled. A link where
// Kalshi's strikes settled against M Science's own reported number is not the same metric, so its "miss" is
// not a forecast error. A person decides: leave it out of the results, or reject the link for good.

export interface LinkRow { key: string; display: string; ev: IndexRow; A: number; check: LinkCheck; mErr: number; kErr: number | null }

export function useLinkChecks(res: PipelineResult | null): LinkRow[] | null {
  const [rows, setRows] = useState<LinkRow[] | null>(null);
  useEffect(() => {
    if (!res) { setRows(null); return; }
    let live = true;
    setRows(null);
    (async () => {
      const byKey = new Map<string, { display: string; ev: IndexRow; A: number; m: number[]; k: number[] }>();
      for (const r of res.rows) {
        if (r.status !== "scored" || !r.event || !r.input || r.input.A === null || r.input.A === 0) continue;
        const g = byKey.get(r.key) ?? { display: r.keyDisplay, ev: r.event, A: r.input.A, m: [], k: [] };
        g.m.push(Math.abs(r.input.M - r.input.A) / Math.abs(r.input.A));
        const K = r.k?.KMedianInterp ?? null;
        if (K !== null) g.k.push(Math.abs(K - r.input.A) / Math.abs(r.input.A));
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
        out.push({ key, display: g.display, ev: g.ev, A: g.A, check, mErr: mean(g.m), kErr: g.k.length ? mean(g.k) : null });
      }
      if (live) setRows(out);
    })();
    return () => { live = false; };
  }, [res]);
  return rows;
}

const RANK: Record<LinkCheck["verdict"], number> = { units: 0, different: 1, unknown: 2, same: 3 };
const WORD: Record<LinkCheck["verdict"], { cls: string; icon: string; text: string }> = {
  units: { cls: "bad", icon: "✕", text: "Units differ" },
  different: { cls: "bad", icon: "✕", text: "Different number" },
  unknown: { cls: "mute", icon: "?", text: "Can't check yet" },
  same: { cls: "good", icon: "✓", text: "Same number" },
};

export const suspectKeys = (rows: LinkRow[] | null) => (rows ?? []).filter((r) => r.check.verdict === "units" || r.check.verdict === "different").map((r) => r.key);

export function LinkReview({ rows, excluded, onToggle, onExclude, name, onChanged }: {
  rows: LinkRow[] | null; excluded: Set<string>; onToggle: (key: string) => void; onExclude: (keys: string[]) => void;
  name: string; onChanged: () => Promise<void>;
}) {
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const sorted = useMemo(() => [...(rows ?? [])].sort((a, b) => RANK[a.check.verdict] - RANK[b.check.verdict] || b.mErr - a.mErr), [rows]);
  if (!rows) return <section className="card card-pad"><h3>Check the links</h3><p className="muted">Reading Kalshi results…</p></section>;
  const bad = sorted.filter((r) => RANK[r.check.verdict] <= 1);
  const big = sorted.filter((r) => r.check.verdict === "same" && (r.mErr > 0.25 || (r.kErr ?? 0) > 0.25));
  const shown = all ? sorted : [...bad, ...big];
  const reject = async (r: LinkRow) => {
    setBusy(r.key); setMsg(null);
    const ok = await idxReject(r.ev.eventTicker, name.trim(), `Kalshi settles on a different number than this M Science metric (${r.check.verdict})`);
    if (!ok?.ok) setMsg("That did not save. Is the dev server running (npm run dev)?"); else await onChanged();
    setBusy(null);
  };
  return <section className="card card-pad mt-linkreview" aria-labelledby="lr-title">
    <h3 id="lr-title">Check the links: outliers first</h3>
    <p>For every linked contract-quarter, M Science&rsquo;s own reported number is checked against how Kalshi settled each strike. If they disagree, the two sides measure different things, so the &ldquo;miss&rdquo; is not a forecast error.</p>
    <div className="mt-kpis">
      <div className="mt-kpi lead"><span>Kalshi settled differently</span><b className={bad.length ? "neg" : ""}>{bad.length}</b><small>of {rows.length} linked quarters: probably wrong links</small></div>
      <div className="mt-kpi"><span>Same number, big miss</span><b>{big.length}</b><small>real link, someone missed by over 25%</small></div>
      <div className="mt-kpi"><span>Same number</span><b>{rows.filter((r) => r.check.verdict === "same").length}</b><small>Kalshi agrees with the reported number</small></div>
    </div>
    {bad.length > 0 && <div className="mt-row" style={{ margin: "10px 0" }}>
      <button className="btn primary" disabled={bad.every((r) => excluded.has(r.key))} onClick={() => onExclude(bad.map((r) => r.key))}>Leave all {bad.length} out of the results</button>
      <span className="muted">You can undo this per row. Reject a link to remove it for good (type your name in &ldquo;Link by hand&rdquo; first).</span>
    </div>}
    {msg && <p className="mt-warn">{msg}</p>}
    <div className="mt-scroll" style={{ maxHeight: 520 }}><table className="mt-table">
      <thead><tr><th>M Science contract-quarter</th><th>Linked Kalshi event</th><th>Check</th><th className="num">Reported</th><th className="num">Kalshi settled</th><th className="num">M Science off by</th><th className="num">Kalshi off by</th><th /></tr></thead>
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
      })}{!shown.length && <tr><td colSpan={8} className="muted">No outliers: every link agrees with how Kalshi settled.</td></tr>}</tbody>
    </table></div>
    <button className="btn" style={{ marginTop: 8 }} onClick={() => setAll(!all)}>{all ? "Show outliers only" : `Show all ${rows.length} linked quarters`}</button>
  </section>;
}
