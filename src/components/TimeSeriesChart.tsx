import { useState } from "react";

export interface Series {
  label: string;
  color: string; // "var(--pm)" | "var(--kalshi)" | ...
  points: { t: number; v: number }[];
}

const W = 720, H = 220, PAD_L = 44, PAD_B = 24, PAD_T = 10, PAD_R = 10;

/** Generic multi-series time chart with an optional vertical marker (e.g. report time). */
export function TimeSeriesChart({
  series,
  marker,
  markerLabel,
  yFmt = (v) => `${Math.round(v * 100)}%`,
  yDomain = [0, 1],
}: {
  series: Series[];
  marker?: number;
  markerLabel?: string;
  yFmt?: (v: number) => string;
  yDomain?: [number, number];
}) {
  const [hoverT, setHoverT] = useState<number | null>(null);
  const allPts = series.flatMap((s) => s.points);
  if (allPts.length === 0) return <div className="empty">No points to chart.</div>;

  const minT = Math.min(...allPts.map((p) => p.t), marker ?? Infinity);
  const maxT = Math.max(...allPts.map((p) => p.t), marker ?? -Infinity);
  const spanT = Math.max(1, maxT - minT);
  const [yLo, yHi] = yDomain;
  const plotW = W - PAD_L - PAD_R, plotH = H - PAD_T - PAD_B;
  const x = (t: number) => PAD_L + ((t - minT) / spanT) * plotW;
  const y = (v: number) => PAD_T + (1 - (v - yLo) / (yHi - yLo)) * plotH;

  const fmtTime = (t: number) => new Date(t * 1000).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

  return (
    <div>
      <div className="label-sm" style={{ marginBottom: 6, display: "flex", gap: 14 }}>
        {series.map((s) => (
          <span key={s.label}><span style={{ color: s.color, fontWeight: 700 }}>●</span> {s.label}</span>
        ))}
        {marker !== undefined && <span><span style={{ color: "var(--muted)" }}>┊</span> {markerLabel ?? "Report"}</span>}
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label="Price/order flow over time">
        {[0, 0.25, 0.5, 0.75, 1].map((f) => (
          <g key={f}>
            <line x1={PAD_L} x2={W - PAD_R} y1={PAD_T + f * plotH} y2={PAD_T + f * plotH} stroke="var(--grid)" />
            <text x={PAD_L - 6} y={PAD_T + f * plotH + 3} fontSize={10} fill="var(--muted)" textAnchor="end">{yFmt(yHi - f * (yHi - yLo))}</text>
          </g>
        ))}
        {marker !== undefined && (
          <>
            <line x1={x(marker)} x2={x(marker)} y1={PAD_T} y2={PAD_T + plotH} stroke="var(--muted)" strokeDasharray="4,3" />
            <text x={x(marker) + 4} y={PAD_T + 10} fontSize={10} fill="var(--muted)">{markerLabel ?? "Report"}</text>
          </>
        )}
        {series.map((s) => {
          const pts = s.points;
          const d = pts.map((pt, i) => `${i === 0 ? "M" : "L"}${x(pt.t).toFixed(1)},${y(pt.v).toFixed(1)}`).join(" ");
          return <path key={s.label} d={d} fill="none" stroke={s.color} strokeWidth={1.6} />;
        })}
        {hoverT !== null && (
          <line x1={x(hoverT)} x2={x(hoverT)} y1={PAD_T} y2={PAD_T + plotH} stroke="var(--axis)" strokeDasharray="3,3" />
        )}
        <rect x={PAD_L} y={PAD_T} width={plotW} height={plotH} fill="transparent"
          onMouseMove={(e) => {
            const rect = (e.target as SVGRectElement).getBoundingClientRect();
            const frac = (e.clientX - rect.left) / rect.width;
            setHoverT(minT + frac * spanT);
          }}
          onMouseLeave={() => setHoverT(null)}
        />
        <text x={PAD_L} y={H - 6} fontSize={10} fill="var(--muted)">{fmtTime(minT)}</text>
        <text x={W - PAD_R} y={H - 6} fontSize={10} fill="var(--muted)" textAnchor="end">{fmtTime(maxT)}</text>
        <line x1={PAD_L} x2={W - PAD_R} y1={PAD_T + plotH} y2={PAD_T + plotH} stroke="var(--axis)" />
      </svg>
      {hoverT !== null && (
        <div className="label-sm">
          {fmtTime(hoverT)}
          {series.map((s) => {
            const closest = s.points.reduce((a, b) => (Math.abs(b.t - hoverT) < Math.abs(a.t - hoverT) ? b : a));
            return <span key={s.label}> · <span style={{ color: s.color }}>{s.label}</span> {yFmt(closest.v)}</span>;
          })}
        </div>
      )}
    </div>
  );
}
