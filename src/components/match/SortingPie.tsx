import { useState } from "react";
import type { PipelineResult } from "../../lib/pipeline";
import { LINKED } from "./Funnel";

// Sorting indicator: where every M Science forecast in the uploaded file ended up. One pie, four outcomes.
// Ring order keeps green and red apart (hard to tell apart for colour-blind readers); every slice also has an icon + label.
type Part = { id: string; label: string; icon: string; color: string; note: string; n: number };

export function sortingParts(res: PipelineResult): Part[] {
  const n = (test: (s: string) => boolean) => res.rows.filter((r) => test(r.status)).length;
  return [
    { id: "in", label: "Included", icon: "✓", color: "var(--good)", note: "linked to a Kalshi contract (approved or matched by a rule)", n: n((s) => LINKED.has(s)) },
    { id: "review", label: "Needs review", icon: "?", color: "var(--warn)", note: "a likely Kalshi contract needs a person to approve it", n: n((s) => s === "pending_review") },
    { id: "out", label: "Removed", icon: "✕", color: "var(--bad)", note: "unreadable row, duplicate, or a safety rule (timing, units, one-to-one)", n: n((s) => s === "blocked" || s === "rejected" || s === "dropped") },
    { id: "none", label: "No Kalshi market", icon: "–", color: "var(--pie-none)", note: "Kalshi lists no market for this metric and quarter (most KPIs)", n: n((s) => s === "no_contract") },
  ];
}

const R = 52, r = 32, C = 60; // outer / inner radius, centre (viewBox 120)
const point = (rad: number, a: number) => `${C + rad * Math.sin(a)} ${C - rad * Math.cos(a)}`;
const arc = (a0: number, a1: number) => {
  if (a1 - a0 >= 2 * Math.PI - 1e-9) return `M ${point(R, 0)} A ${R} ${R} 0 1 1 ${point(R, Math.PI)} A ${R} ${R} 0 1 1 ${point(R, 0)} M ${point(r, 0)} A ${r} ${r} 0 1 0 ${point(r, Math.PI)} A ${r} ${r} 0 1 0 ${point(r, 0)} Z`;
  const big = a1 - a0 > Math.PI ? 1 : 0;
  return `M ${point(R, a0)} A ${R} ${R} 0 ${big} 1 ${point(R, a1)} L ${point(r, a1)} A ${r} ${r} 0 ${big} 0 ${point(r, a0)} Z`;
};
const pct = (x: number, total: number) => (total ? `${Math.round((x / total) * 1000) / 10}%` : "0%");

export function SortingPie({ res }: { res: PipelineResult }) {
  const [hover, setHover] = useState<string | null>(null);
  const parts = sortingParts(res);
  const total = parts.reduce((s, p) => s + p.n, 0);
  const included = parts[0].n;
  let a = 0;
  const slices = parts.filter((p) => p.n > 0).map((p) => { const a0 = a; a += (p.n / total) * 2 * Math.PI; return { ...p, d: arc(a0, a) }; });
  return <figure className="mt-sortpie" aria-labelledby="sortpie-title">
    <figcaption id="sortpie-title"><b>Forecasts included</b><span>{included.toLocaleString()} of {total.toLocaleString()} M Science forecasts in this file</span></figcaption>
    <div className="mt-sortpie-body">
      <svg viewBox="0 0 120 120" role="img" aria-label={`${pct(included, total)} of ${total} forecasts included. ${parts.map((p) => `${p.label}: ${p.n}`).join(", ")}.`}>
        {slices.map((s) => <path key={s.id} d={s.d} fill={s.color} fillRule="evenodd" className={hover && hover !== s.id ? "dim" : undefined}
          onMouseEnter={() => setHover(s.id)} onMouseLeave={() => setHover(null)}>
          <title>{`${s.icon} ${s.label}: ${s.n.toLocaleString()} (${pct(s.n, total)}), ${s.note}`}</title></path>)}
        <text x={C} y={C - 1} textAnchor="middle" className="mt-sortpie-big">{pct(included, total)}</text>
        <text x={C} y={C + 13} textAnchor="middle" className="mt-sortpie-small">included</text>
      </svg>
      <ul className="mt-sortpie-legend">
        {parts.map((p) => <li key={p.id} className={hover === p.id ? "on" : undefined} onMouseEnter={() => setHover(p.id)} onMouseLeave={() => setHover(null)} title={p.note}>
          <span className={`sw sw-${p.id}`} style={{ background: p.color }} aria-hidden>{p.icon}</span>
          <span>{p.label}</span><b>{p.n.toLocaleString()}</b><small>{pct(p.n, total)}</small>
        </li>)}
      </ul>
    </div>
  </figure>;
}
