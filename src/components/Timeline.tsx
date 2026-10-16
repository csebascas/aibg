import { useMemo, useState } from "react";
import { AS_OF, SOURCES, Source } from "../data/sources";
import { earningsSeasons, flowScore, seasonsCovered } from "../lib/score";
import { Seg } from "./ui";

const W = 1000;
const LABEL_W = 230;
const ROW_H = 30;
const BAR_H = 12;
const TOP = 28;

type Range = "recent" | "all";
type Color = "venue" | "depth";

const t = (iso: string) => Date.parse(iso);

export function Timeline() {
  const [range, setRange] = useState<Range>("recent");
  const [colorBy, setColorBy] = useState<Color>("venue");
  const [tip, setTip] = useState<{ x: number; y: number; s: Source } | null>(null);

  const dated = useMemo(
    () => SOURCES.filter((s) => s.historyStart).sort((a, b) => a.historyStart!.localeCompare(b.historyStart!)),
    [],
  );
  const undated = SOURCES.filter((s) => !s.historyStart);

  const d0 = range === "recent" ? "2025-06-01" : "2021-06-01";
  const d1 = "2026-12-01";
  const x = (iso: string) => {
    const v = (t(iso) - t(d0)) / (t(d1) - t(d0));
    return LABEL_W + Math.max(0, Math.min(1, v)) * (W - LABEL_W - 12);
  };
  const H = TOP + dated.length * ROW_H + 24;

  const seasons = earningsSeasons(range === "recent" ? 2025 : 2021).filter((s) => s.end >= d0);
  const ticks: { iso: string; label: string }[] = [];
  if (range === "recent") {
    for (let y = 2025; y <= 2026; y++)
      for (const m of ["01", "04", "07", "10"]) {
        const iso = `${y}-${m}-01`;
        if (iso >= d0 && iso <= d1) ticks.push({ iso, label: `${["Jan", "", "", "Apr", "", "", "Jul", "", "", "Oct"][Number(m) - 1]} ${String(y).slice(2)}` });
      }
  } else {
    for (let y = 2022; y <= 2026; y++) ticks.push({ iso: `${y}-01-01`, label: String(y) });
  }

  const barColor = (s: Source) => {
    if (colorBy === "venue") return s.venue === "Polymarket" ? "var(--pm)" : "var(--kalshi)";
    // depth: full history of spreads/depth vs trades/prices only
    return flowScore(s) >= 2 ? "var(--s3)" : "var(--plain)";
  };

  return (
    <div className="card card-pad">
      <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap", marginBottom: 12 }}>
        <Seg label="Range" value={range} onChange={setRange} options={[{ value: "recent", label: "Since mid-2025" }, { value: "all", label: "All history" }]} />
        <Seg label="Color by" value={colorBy} onChange={setColorBy} options={[{ value: "venue", label: "Color: venue" }, { value: "depth", label: "Color: has spreads" }]} />
        <span style={{ flex: 1 }} />
        <div className="chart-legend">
          {colorBy === "venue" ? (
            <>
              <span><span className="sw" style={{ background: "var(--pm)" }} />Polymarket</span>
              <span><span className="sw" style={{ background: "var(--kalshi)" }} />Kalshi</span>
            </>
          ) : (
            <>
              <span><span className="sw" style={{ background: "var(--s3)" }} />Historical spreads/depth</span>
              <span><span className="sw" style={{ background: "var(--plain)" }} />Prices/trades only</span>
            </>
          )}
          <span><span className="sw" style={{ background: "var(--season)", outline: "1px solid var(--grid)" }} />Earnings season</span>
        </div>
      </div>

      <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label="History window per data source" style={{ display: "block" }}>
        {seasons.map((s) => (
          <rect key={s.start} x={x(s.start)} y={TOP - 6} width={Math.max(1, x(s.end) - x(s.start))} height={H - TOP - 10} fill="var(--season)" />
        ))}
        {ticks.map((tk) => (
          <g key={tk.iso}>
            <line x1={x(tk.iso)} x2={x(tk.iso)} y1={TOP - 6} y2={H - 16} stroke="var(--grid)" strokeWidth={1} />
            <text x={x(tk.iso)} y={14} fontSize={11} fill="var(--muted)" textAnchor="middle">{tk.label}</text>
          </g>
        ))}
        <line x1={x(AS_OF)} x2={x(AS_OF)} y1={TOP - 6} y2={H - 16} stroke="var(--ink-2)" strokeDasharray="3 3" />
        <text x={x(AS_OF)} y={H - 4} fontSize={10.5} fill="var(--ink-2)" textAnchor="middle">today</text>

        {dated.map((s, i) => {
          const y = TOP + i * ROW_H;
          const start = s.historyStart!;
          const end = s.historyEnd ?? AS_OF;
          const clipped = start < d0;
          const x0 = x(start);
          const x1 = x(end);
          return (
            <g
              key={s.id}
              onMouseMove={(e) => setTip({ x: e.clientX, y: e.clientY, s })}
              onMouseLeave={() => setTip(null)}
            >
              <rect x={0} y={y} width={W} height={ROW_H} fill="transparent" />
              <text x={LABEL_W - 10} y={y + ROW_H / 2 + 4} fontSize={12} fill="var(--ink)" textAnchor="end">
                {s.name}
              </text>
              <rect
                x={x0}
                y={y + (ROW_H - BAR_H) / 2}
                width={Math.max(4, x1 - x0)}
                height={BAR_H}
                rx={4}
                fill={barColor(s)}
                opacity={tip && tip.s.id !== s.id ? 0.45 : 1}
              />
              {clipped && (
                <text x={x0 + 6} y={y + ROW_H / 2 + 4} fontSize={10.5} fill="#fff" fontWeight={600}>
                  ◀ {start.slice(0, 7)}
                </text>
              )}
            </g>
          );
        })}
      </svg>

      {undated.length > 0 && (
        <p className="label-sm" style={{ margin: "10px 0 0" }}>
          History not disclosed (not drawn): {undated.map((s) => s.name).join(", ")}.
        </p>
      )}

      {tip && (
        <div className="tooltip" style={{ left: tip.x + 14, top: tip.y + 14 }}>
          <b>{tip.s.name}</b>
          <div>{tip.s.historyStart} → {tip.s.historyEnd ?? "today"}</div>
          <div className="muted">{seasonsCovered(tip.s)} earnings seasons · {tip.s.price.label}</div>
          {tip.s.historyNote && <div className="muted" style={{ marginTop: 4 }}>{tip.s.historyNote}</div>}
        </div>
      )}
    </div>
  );
}
