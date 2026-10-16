import { useState } from "react";
import { PriceHistory } from "../lib/ticker";

const W = 720, H = 220, PAD_L = 44, PAD_B = 24, PAD_T = 10, PAD_R = 10;

export function PriceChart({ history }: { history: PriceHistory }) {
  const [hover, setHover] = useState<number | null>(null);
  const pts = history.points;
  if (pts.length === 0) return <div className="empty">No 1-min points in the pulled window.</div>;

  const minT = pts[0].t, maxT = pts[pts.length - 1].t;
  const spanT = Math.max(1, maxT - minT);
  const plotW = W - PAD_L - PAD_R, plotH = H - PAD_T - PAD_B;
  const x = (t: number) => PAD_L + ((t - minT) / spanT) * plotW;
  const y = (p: number) => PAD_T + (1 - p) * plotH; // price is 0-1 (Yes probability)

  const d = pts.map((pt, i) => `${i === 0 ? "M" : "L"}${x(pt.t).toFixed(1)},${y(pt.p).toFixed(1)}`).join(" ");
  const area = `${d} L${x(pts[pts.length - 1].t).toFixed(1)},${PAD_T + plotH} L${x(pts[0].t).toFixed(1)},${PAD_T + plotH} Z`;

  const fmtTime = (t: number) => new Date(t * 1000).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  const h = hover !== null ? pts[hover] : null;

  return (
    <div>
      <div className="label-sm" style={{ marginBottom: 6 }}>
        <span style={{ color: "var(--pm)", fontWeight: 600 }}>●</span> Polymarket Yes price, 1-min resolution — {history.slug}
        {history.reportDate && ` (report ${history.reportDate})`}
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label="Polymarket 1-minute Yes price history">
        {[0, 0.25, 0.5, 0.75, 1].map((f) => (
          <g key={f}>
            <line x1={PAD_L} x2={W - PAD_R} y1={PAD_T + f * plotH} y2={PAD_T + f * plotH} stroke="var(--grid)" />
            <text x={PAD_L - 6} y={PAD_T + f * plotH + 3} fontSize={10} fill="var(--muted)" textAnchor="end">{Math.round((1 - f) * 100)}%</text>
          </g>
        ))}
        <path d={area} fill="var(--pm)" opacity={0.12} />
        <path d={d} fill="none" stroke="var(--pm)" strokeWidth={1.6} />
        {h && (
          <>
            <line x1={x(h.t)} x2={x(h.t)} y1={PAD_T} y2={PAD_T + plotH} stroke="var(--axis)" strokeDasharray="3,3" />
            <circle cx={x(h.t)} cy={y(h.p)} r={3.5} fill="var(--pm)" />
          </>
        )}
        <rect x={PAD_L} y={PAD_T} width={plotW} height={plotH} fill="transparent"
          onMouseMove={(e) => {
            const rect = (e.target as SVGRectElement).getBoundingClientRect();
            const frac = (e.clientX - rect.left) / rect.width;
            const t = minT + frac * spanT;
            let closest = 0, best = Infinity;
            pts.forEach((pt, i) => { const dist = Math.abs(pt.t - t); if (dist < best) { best = dist; closest = i; } });
            setHover(closest);
          }}
          onMouseLeave={() => setHover(null)}
        />
        <text x={PAD_L} y={H - 6} fontSize={10} fill="var(--muted)">{fmtTime(minT)}</text>
        <text x={W - PAD_R} y={H - 6} fontSize={10} fill="var(--muted)" textAnchor="end">{fmtTime(maxT)}</text>
        <line x1={PAD_L} x2={W - PAD_R} y1={PAD_T + plotH} y2={PAD_T + plotH} stroke="var(--axis)" />
      </svg>
      <div className="label-sm">
        {h ? <>{fmtTime(h.t)} — <b>{(h.p * 100).toFixed(1)}%</b> Yes</> : `${pts.length} points, hover to inspect`}
      </div>
    </div>
  );
}
