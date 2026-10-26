import { useMemo, useRef, useState } from "react";
import { HORIZONS, Pt, lastAtOrBefore, logit } from "../lib/rowStats";

export type YMode = "prob" | "fit" | "logit";

/** A moment the client's data is dated (start of that UTC day; time of day is unknown). */
export interface ClientEvent { t: number; label: string; strong: boolean }

const W = 900, H = 340, PAD_L = 52, PAD_B = 32, PAD_T = 14, PAD_R = 14;
const plotW = W - PAD_L - PAD_R, plotH = H - PAD_T - PAD_B;

const utc = (t: number, withDate = true) => {
  const s = new Date(t * 1000).toISOString();
  return withDate ? `${s.slice(5, 10)} ${s.slice(11, 16)}` : s.slice(11, 16);
};

function niceTicks(lo: number, hi: number, n = 5): number[] {
  const raw = (hi - lo) / n, mag = 10 ** Math.floor(Math.log10(raw || 1));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(+v.toFixed(6));
  return out;
}

/**
 * Minute-by-minute Yes price. Prices are drawn as steps (a price holds until the next print), because
 * that is what the market actually showed. Drag on the chart to zoom to a time range; double-click to reset.
 * x axis is UTC. The shaded band is the report day (release time within the day is not known).
 */
export function MinuteChart({
  points, view, onView, dayStart, yMode, showHorizons, events = [],
}: {
  points: Pt[];
  view: [number, number];
  onView: (v: [number, number] | null) => void;
  dayStart: number;
  yMode: YMode;
  showHorizons: boolean;
  events?: ClientEvent[];
}) {
  const [hoverFrac, setHoverFrac] = useState<number | null>(null);
  const [brush, setBrush] = useState<[number, number] | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const [t0, t1] = view;
  const span = Math.max(1, t1 - t0);

  const visible = useMemo(() => {
    const before = lastAtOrBefore(points, t0);
    return [...(before ? [{ t: t0, p: before.p }] : []), ...points.filter((p) => p.t >= t0 && p.t <= t1)];
  }, [points, t0, t1]);

  const tf = yMode === "logit" ? logit : (p: number) => p;
  let lo = 0, hi = 1;
  if (yMode !== "prob" && visible.length) {
    const vs = visible.map((p) => tf(p.p));
    lo = Math.min(...vs); hi = Math.max(...vs);
    const pad = Math.max(yMode === "logit" ? 0.3 : 0.02, (hi - lo) * 0.1);
    lo -= pad; hi += pad;
    if (yMode === "fit") { lo = Math.max(0, lo); hi = Math.min(1, hi); }
  } else if (yMode === "logit") { lo = logit(0.005); hi = logit(0.995); }
  const X = (t: number) => PAD_L + ((t - t0) / span) * plotW;
  const Y = (p: number) => PAD_T + (1 - (tf(p) - lo) / (hi - lo)) * plotH;

  const yTicks = yMode === "logit"
    ? [0.01, 0.05, 0.1, 0.25, 0.5, 0.75, 0.9, 0.95, 0.99].filter((p) => tf(p) > lo && tf(p) < hi)
    : niceTicks(lo, hi, 5);
  const xTicks = Array.from({ length: 6 }, (_, i) => t0 + (span * i) / 5);

  // stepped path
  let d = "";
  visible.forEach((pt, i) => {
    const x = X(Math.max(t0, pt.t)).toFixed(1), y = Y(pt.p).toFixed(1);
    d += i === 0 ? `M${x},${y}` : `H${x}V${y}`;
  });
  if (visible.length) d += `H${X(Math.min(t1, points[points.length - 1]?.t ?? t1)).toFixed(1)}`;

  const frac = (e: React.MouseEvent) => {
    const r = svgRef.current!.getBoundingClientRect();
    return Math.min(1, Math.max(0, ((e.clientX - r.left) / r.width) * W - PAD_L) / plotW);
  };
  const hoverT = hoverFrac !== null ? t0 + hoverFrac * span : null;
  const hoverPt = hoverT !== null ? lastAtOrBefore(points, hoverT) : null;

  const bandL = Math.max(PAD_L, X(dayStart)), bandR = Math.min(W - PAD_R, X(dayStart + 86400));

  return (
    <div>
      <svg ref={svgRef} viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label="Polymarket 1-minute Yes price" style={{ userSelect: "none", cursor: "crosshair" }}>
        {bandR > bandL && (
          <g>
            <rect x={bandL} y={PAD_T} width={bandR - bandL} height={plotH} fill="var(--axis)" opacity={0.3} />
            <text x={bandL + 4} y={PAD_T + 11} fontSize={10} fill="var(--muted)">Report day (UTC)</text>
          </g>
        )}
        {yTicks.map((v) => {
          const yy = yMode === "logit" ? Y(v) : PAD_T + (1 - (v - lo) / (hi - lo)) * plotH;
          return (
            <g key={v}>
              <line x1={PAD_L} x2={W - PAD_R} y1={yy} y2={yy} stroke="var(--grid)" />
              <text x={PAD_L - 6} y={yy + 3} fontSize={10} fill="var(--muted)" textAnchor="end">{(v * 100).toFixed(yMode === "fit" ? 1 : 0)}%</text>
            </g>
          );
        })}
        {xTicks.map((t, i) => (
          <text key={i} x={X(t)} y={H - 10} fontSize={10} fill="var(--muted)" textAnchor={i === 0 ? "start" : i === 5 ? "end" : "middle"}>{utc(t, span > 2 * 86400 || i === 0)}</text>
        ))}
        {showHorizons && HORIZONS.map((h) => {
          const ts = dayStart - h * 3600;
          return ts > t0 && ts < t1 ? (
            <g key={h}>
              <line x1={X(ts)} x2={X(ts)} y1={PAD_T} y2={PAD_T + plotH} stroke="var(--muted)" strokeDasharray="2,4" />
              <text x={X(ts) + 3} y={PAD_T + plotH - 4} fontSize={10} fill="var(--muted)">−{h}h</text>
            </g>
          ) : null;
        })}
        {events.filter((ev) => ev.t >= t0 && ev.t <= t1).map((ev, i) => (
          <g key={i}>
            <line x1={X(ev.t)} x2={X(ev.t)} y1={PAD_T} y2={PAD_T + plotH} stroke="var(--client)" strokeWidth={ev.strong ? 2.2 : 1.2} strokeDasharray={ev.strong ? undefined : "1,3"} />
            <path d={`M${X(ev.t)},${PAD_T + 2}l5,6l-5,6l-5,-6z`} fill="var(--client)"><title>{ev.label}</title></path>
            {ev.strong && <text x={X(ev.t) + 8} y={PAD_T + 24} fontSize={10} fill="var(--client)" fontWeight={600}>Client data</text>}
          </g>
        ))}
        <path d={d} fill="none" stroke="var(--pm)" strokeWidth={1.6} />
        {visible.length > 0 && visible.length <= 400 && points.filter((p) => p.t >= t0 && p.t <= t1).map((p) => (
          <circle key={p.t} cx={X(p.t)} cy={Y(p.p)} r={2} fill="var(--pm)" />
        ))}
        {hoverPt && hoverT !== null && (
          <g>
            <line x1={X(hoverT)} x2={X(hoverT)} y1={PAD_T} y2={PAD_T + plotH} stroke="var(--ink-2)" strokeDasharray="3,3" />
            <circle cx={X(Math.max(t0, hoverPt.t))} cy={Y(hoverPt.p)} r={4} fill="var(--pm)" stroke="var(--surface)" strokeWidth={1.5} />
          </g>
        )}
        {brush && <rect x={PAD_L + Math.min(...brush) * plotW} y={PAD_T} width={Math.abs(brush[1] - brush[0]) * plotW} height={plotH} fill="var(--pm)" opacity={0.18} />}
        <line x1={PAD_L} x2={W - PAD_R} y1={PAD_T + plotH} y2={PAD_T + plotH} stroke="var(--axis)" />
        <line x1={PAD_L} x2={PAD_L} y1={PAD_T} y2={PAD_T + plotH} stroke="var(--axis)" />
        <rect x={PAD_L} y={PAD_T} width={plotW} height={plotH} fill="transparent"
          onMouseDown={(e) => { const f = frac(e); setBrush([f, f]); }}
          onMouseMove={(e) => { const f = frac(e); setHoverFrac(f); if (brush) setBrush([brush[0], f]); }}
          onMouseUp={() => {
            if (brush && Math.abs(brush[1] - brush[0]) * plotW > 8) {
              const [a, b] = [Math.min(...brush), Math.max(...brush)];
              onView([Math.round(t0 + a * span), Math.round(t0 + b * span)]);
            }
            setBrush(null);
          }}
          onMouseLeave={() => { setHoverFrac(null); setBrush(null); }}
          onDoubleClick={() => onView(null)} />
      </svg>
      <div className="legend" aria-label="Chart color key">
        <span><i /> Blue line: Polymarket "Yes" price (the market's chance of a beat)</span>
        <span><i className="band" /> Gray band: report day, UTC (exact release time unknown)</span>
        {events.length > 0 && <span><i className="client" /> Purple line ◆: the date the client's data is stamped (this row){events.some((e) => !e.strong) && <>; dotted = their other rows for this ticker</>}</span>}
        {showHorizons && <span><i className="dash" /> Dashed gray: 168 / 72 / 24 / 6 h before the report day</span>}
      </div>
      <div className="label-sm" style={{ minHeight: 18 }}>
        {hoverPt && hoverT !== null
          ? <>{utc(hoverT)} UTC: the market showed <b>{(hoverPt.p * 100).toFixed(1)}%</b> (last print {utc(hoverPt.t)}, {Math.max(0, Math.round((hoverT - hoverPt.t) / 60))} min earlier)</>
          : `${points.filter((p) => p.t >= t0 && p.t <= t1).length} price prints in view · drag to zoom · double-click to reset · times are UTC`}
      </div>
    </div>
  );
}
