const W = 480, H = 320, PAD_L = 50, PAD_B = 30, PAD_T = 14, PAD_R = 14;

export function ScatterChart({
  points, xLabel, yLabel,
}: { points: { x: number; y: number; label: string; group?: 0 | 1 }[]; xLabel: string; yLabel: string }) {
  if (points.length === 0) return <div className="empty">No matched rows to plot.</div>;
  const xs = points.map((p) => p.x), ys = points.map((p) => p.y);
  const [xLo, xHi] = pad(Math.min(...xs), Math.max(...xs));
  const [yLo, yHi] = pad(Math.min(...ys), Math.max(...ys));
  const plotW = W - PAD_L - PAD_R, plotH = H - PAD_T - PAD_B;
  const x = (v: number) => PAD_L + ((v - xLo) / (xHi - xLo)) * plotW;
  const y = (v: number) => PAD_T + (1 - (v - yLo) / (yHi - yLo)) * plotH;

  return (
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label={`Scatter of ${xLabel} vs ${yLabel}`}>
      {[0, 0.5, 1].map((f) => (
        <g key={f}>
          <line x1={PAD_L} x2={W - PAD_R} y1={PAD_T + f * plotH} y2={PAD_T + f * plotH} stroke="var(--grid)" />
          <text x={PAD_L - 6} y={PAD_T + f * plotH + 3} fontSize={10} fill="var(--muted)" textAnchor="end">{(yHi - f * (yHi - yLo)).toFixed(2)}</text>
        </g>
      ))}
      {points.map((p, i) => {
        const cx = x(p.x), cy = y(p.y);
        const tip = <title>{p.label} ({p.group === 1 ? "beat" : p.group === 0 ? "missed" : "open"}): ({p.x.toFixed(3)}, {p.y.toFixed(3)})</title>;
        // shape + color: green ● beat, red ✕ missed, hollow blue ○ open (never color alone)
        return p.group === 0
          ? <path key={i} d={`M${cx - 4},${cy - 4}L${cx + 4},${cy + 4}M${cx + 4},${cy - 4}L${cx - 4},${cy + 4}`} stroke="var(--bad)" strokeWidth={2} opacity={0.9}>{tip}</path>
          : <circle key={i} cx={cx} cy={cy} r={3.5} fill={p.group === 1 ? "var(--good)" : "none"} stroke={p.group === 1 ? "var(--good)" : "var(--pm)"} strokeWidth={1.5} opacity={0.85}>{tip}</circle>;
      })}
      <line x1={PAD_L} x2={W - PAD_R} y1={PAD_T + plotH} y2={PAD_T + plotH} stroke="var(--axis)" />
      <line x1={PAD_L} x2={PAD_L} y1={PAD_T} y2={PAD_T + plotH} stroke="var(--axis)" />
      <text x={PAD_L + plotW / 2} y={H - 4} fontSize={11} fill="var(--muted)" textAnchor="middle">{xLabel}</text>
      <text x={12} y={PAD_T + plotH / 2} fontSize={11} fill="var(--muted)" textAnchor="middle" transform={`rotate(-90 12 ${PAD_T + plotH / 2})`}>{yLabel}</text>
    </svg>
  );
}

function pad(lo: number, hi: number): [number, number] {
  if (lo === hi) return [lo - 1, hi + 1];
  const m = (hi - lo) * 0.08;
  return [lo - m, hi + m];
}
