import { useRef, useState } from "react";
import { Phi } from "../../lib/distribution";
import type { PipelineRow } from "../../lib/pipeline";
import { niceTicks, useWidth } from "../ContractChart";
import { compact } from "./shared";

// The market's guess as a bell curve: the normal fitted to the Kalshi ladder (mean K, spread sigma).
// Taller = the market thinks that outcome is more likely. Same marks as the ladder chart: K, M, C, A.

const H = 220, PAD = { l: 14, r: 14, t: 22, b: 30 };

export function marksOf(row: PipelineRow) {
  const r = row.row, k = row.k;
  return [
    { key: "K", name: "Market K", v: k?.K ?? null, color: "var(--kalshi)", dash: "" },
    { key: "M", name: "M Science M", v: r?.M ?? null, color: "var(--client)", dash: "" },
    { key: "C", name: "Consensus C", v: r?.C ?? null, color: "var(--plain)", dash: "4 3" },
    { key: "A", name: "Reported A", v: r?.A ?? null, color: "var(--ink)", dash: "" },
  ].filter((m): m is typeof m & { v: number } => m.v !== null && Number.isFinite(m.v));
}

export function PdfChart({ row }: { row: PipelineRow }) {
  const ref = useRef<HTMLDivElement>(null);
  const w = useWidth(ref);
  const [hx, setHx] = useState<number | null>(null);
  const fit = row.k?.fit;
  if (!fit || fit.mu === null || !fit.sigma || !(fit.sigma > 0)) {
    return <div className="mt-pdf"><h4>Chance of each outcome</h4><p className="muted">No curve for this report: the market fit was not usable{row.k?.flags.length ? ` (${row.k.flags.join(", ")})` : ""}.</p></div>;
  }
  const mu = fit.mu, sd = fit.sigma, marks = marksOf(row);
  const vals = [mu - 4 * sd, mu + 4 * sd, ...marks.map((m) => m.v)];
  const span = Math.max(...vals) - Math.min(...vals) || 1;
  const lo = Math.min(...vals) - span * 0.04, hi = Math.max(...vals) + span * 0.04;
  const pw = Math.max(80, w - PAD.l - PAD.r), ph = H - PAD.t - PAD.b;
  const peak = 1 / (sd * Math.sqrt(2 * Math.PI));
  const f = (x: number) => Math.exp(-0.5 * ((x - mu) / sd) ** 2) * peak;
  const X = (v: number) => PAD.l + ((v - lo) / (hi - lo)) * pw, Y = (d: number) => PAD.t + (1 - d / peak) * ph;
  const N = 200, xs = Array.from({ length: N + 1 }, (_, i) => lo + ((hi - lo) * i) / N);
  const line = xs.map((x, i) => `${i ? "L" : "M"}${X(x).toFixed(1)},${Y(f(x)).toFixed(1)}`).join(" ");
  const base = PAD.t + ph;
  const area = (a: number, b: number) => {
    const pts = xs.filter((x) => x >= a && x <= b);
    if (pts.length < 2) return "";
    return `M${X(pts[0])},${base} ` + pts.map((x) => `L${X(x).toFixed(1)},${Y(f(x)).toFixed(1)}`).join(" ") + ` L${X(pts[pts.length - 1])},${base} Z`;
  };
  const xt = niceTicks(lo, hi, Math.max(3, Math.round(pw / 90)));
  const above = hx === null ? null : 1 - Phi((hx - mu) / sd);

  return (
    <div className="mt-pdf">
      <h4>Option B: reconstructed PDF</h4>
      <div ref={ref} style={{ position: "relative" }}>
        {w > 0 && (
          <svg width={w} height={H} role="img" aria-label="Bell curve of what the market thinks the reported number will be, with K, M, C and A marked"
            onPointerMove={(e) => { const b = e.currentTarget.getBoundingClientRect(); const x = lo + ((e.clientX - b.left - PAD.l) / pw) * (hi - lo); setHx(x >= lo && x <= hi ? x : null); }}
            onPointerLeave={() => setHx(null)}>
            <path d={area(lo, hi)} fill="var(--kalshi)" opacity={0.12} />
            <path d={area(mu - sd, mu + sd)} fill="var(--kalshi)" opacity={0.28} />
            <line x1={PAD.l} x2={PAD.l + pw} y1={base} y2={base} stroke="var(--axis)" />
            {xt.map((t) => <text key={t} x={X(t)} y={H - 10} textAnchor="middle" fontSize={11} fill="var(--muted)">{compact(t)}</text>)}
            <path d={line} fill="none" stroke="var(--kalshi)" strokeWidth={2} />
            {marks.map((m) => (
              <g key={m.key}>
                <line x1={X(m.v)} x2={X(m.v)} y1={PAD.t - 4} y2={base} stroke={m.color} strokeWidth={m.key === "A" ? 2.5 : 2} strokeDasharray={m.dash || undefined} />
                <text x={X(m.v)} y={PAD.t - 8} textAnchor="middle" fontSize={11} fontWeight={700} fill={m.color}>{m.key}</text>
              </g>
            ))}
            {hx !== null && <line x1={X(hx)} x2={X(hx)} y1={PAD.t} y2={base} stroke="var(--muted)" strokeDasharray="2 2" />}
          </svg>
        )}
        {hx !== null && above !== null && (
          <div className="cp-tip" style={{ left: Math.min(Math.max(8, w - 230), Math.max(8, X(hx) + 12)), top: 24 }}>
            <div className="cp-tip-t">At {compact(hx)}</div>
            <div className="cp-tip-p">Chance it ends <b>above</b>: {Math.round(above * 100)}% · <b>below</b>: {Math.round((1 - above) * 100)}%</div>
            <div className="cp-tip-s">Curve height here {(f(hx) / peak * 100).toFixed(0)}% of the peak</div>
          </div>
        )}
      </div>
      <div className="mt-legend" aria-label="Chart key">
        <span><i style={{ width: 18, height: 0, borderTop: "2px solid var(--kalshi)" }} />Market&rsquo;s curve (centre K {compact(mu)}, spread {compact(sd)})</span>
        <span><i style={{ width: 12, height: 10, background: "var(--kalshi)", opacity: 0.45 }} />About 2 in 3 chance lands in this band</span>
        {marks.map((m) => <span key={m.key}><i style={{ width: 0, height: 12, borderLeft: `3px ${m.dash ? "dashed" : "solid"} ${m.color}` }} />{m.name} {compact(m.v)}</span>)}
      </div>
      <p className="muted" style={{ marginTop: 6 }}>This is the proposal&rsquo;s PDF-reconstruction method: its centre is the market&rsquo;s mean K and its spread describes uncertainty. Hover to read the chance of ending above or below a value.</p>
    </div>
  );
}
