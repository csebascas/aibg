import { useMemo, useState } from "react";
import type { PipelineResult } from "../../lib/pipeline";
import { asOfFor } from "../../lib/prices";
import { compact, pctTxt } from "./shared";

type Sort = "delta" | "recent" | "mMiss" | "kMiss";

/** Primary investigation surface: one directly comparable M Science/Kalshi snapshot per table row. */
export function ContractWorkbench({ res, onOpen }: { res: PipelineResult; onOpen: (key: string) => void }) {
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<Sort>("delta");
  const rows = useMemo(() => res.rows.flatMap((r) => {
    if (r.status !== "scored" || !r.row || !r.input || r.input.K === null || r.input.A === null) return [];
    const A = Math.abs(r.input.A), mMiss = Math.abs(r.input.M - r.input.A) / A, kMiss = Math.abs(r.input.K - r.input.A) / A;
    return [{ key: r.key, label: r.keyDisplay, at: asOfFor(r.row), M: r.input.M, K: r.input.K, A: r.input.A, mMiss, kMiss, delta: mMiss - kMiss }];
  }).filter((r) => r.label.toLowerCase().includes(query.trim().toLowerCase())).sort((a, b) => sort === "recent" ? b.at - a.at : sort === "mMiss" ? b.mMiss - a.mMiss : sort === "kMiss" ? b.kMiss - a.kMiss : a.delta - b.delta), [query, res.rows, sort]);
  return <section className="mt-workbench" aria-labelledby="workbench-title">
    <div className="mt-workbench-head"><div><span className="mt-eyebrow">Contract workbench</span><h3 id="workbench-title">Compare every M Science snapshot with Kalshi</h3><p>Click a row for its strike ladder and exact market snapshot. Negative difference means M Science was closer.</p></div><b className="mt-workbench-count">{rows.length}<small>scored snapshots</small></b></div>
    <div className="mt-workbench-tools"><input className="mt-in" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Filter ticker or metric" aria-label="Filter contracts" /><span className="seg">{(["delta", "recent", "mMiss", "kMiss"] as Sort[]).map((s) => <button key={s} aria-pressed={sort === s} onClick={() => setSort(s)}>{({ delta: "Best edge", recent: "Newest", mMiss: "Worst M", kMiss: "Worst K" })[s]}</button>)}</span></div>
    <div className="mt-scroll mt-workbench-table"><table className="mt-table"><thead><tr><th>Contract</th><th>Published</th><th className="num">M Science</th><th className="num">Kalshi K</th><th className="num">Actual</th><th className="num">M miss</th><th className="num">K miss</th><th className="num">M − K</th></tr></thead><tbody>{rows.map((r) => <tr key={r.key} className="click" onClick={() => onOpen(r.key)}><td><code>{r.label}</code></td><td>{new Date(r.at * 1000).toISOString().slice(0, 10)}</td><td className="num">{compact(r.M)}</td><td className="num">{compact(r.K)}</td><td className="num">{compact(r.A)}</td><td className="num">{pctTxt(r.mMiss)}</td><td className="num">{pctTxt(r.kMiss)}</td><td className={`num ${r.delta < 0 ? "mt-delta-good" : r.delta > 0 ? "mt-delta-bad" : ""}`}>{pctTxt(r.delta)}</td></tr>)}{!rows.length && <tr><td colSpan={8} className="muted">No scored snapshots match this filter.</td></tr>}</tbody></table></div>
  </section>;
}
