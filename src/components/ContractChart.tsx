import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { HORIZONS, Pt, lastAtOrBefore } from "../lib/rowStats";
import type { Trade, Venue } from "../lib/contracts";
import { Seg } from "./ui";
import { VENUE_NAME, fmtDay, fmtMoney, fmtUtc, paidPrice, venueColor } from "./contractNav";

export type Range = "1H" | "6H" | "1D" | "1W" | "1M" | "ALL";
export const RANGES: Range[] = ["1H", "6H", "1D", "1W", "1M", "ALL"];
const RANGE_SECS: Record<Exclude<Range, "ALL">, number> = { "1H": 3600, "6H": 6 * 3600, "1D": 86400, "1W": 7 * 86400, "1M": 30 * 86400 };

/** Best bid / best ask (0-1) at one minute. Kalshi only. */
export interface Band { t: number; bid: number; ask: number }

/** The time window a range button shows: measured back from the last stored price, not from today. */
export function viewFor(r: Range, firstT: number, lastT: number): [number, number] {
  const start = r === "ALL" ? firstT : Math.max(firstT, lastT - RANGE_SECS[r]);
  return lastT - start < 60 ? [lastT - 300, lastT] : [start, lastT];
}

const PAD_L = 8, PAD_R = 50, PAD_T = 14, PAD_B = 26;

function useWidth(ref: React.RefObject<HTMLElement>) {
  const [w, setW] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => setW(Math.floor(el.getBoundingClientRect().width));
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return w;
}

function niceTicks(lo: number, hi: number, n: number): number[] {
  const raw = (hi - lo) / n, mag = 10 ** Math.floor(Math.log10(raw || 1));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(+v.toFixed(6));
  return out;
}

const TSTEPS = [60, 300, 900, 1800, 3600, 3 * 3600, 6 * 3600, 12 * 3600, 86400, 2 * 86400, 3 * 86400, 7 * 86400, 14 * 86400, 30 * 86400, 90 * 86400];
function timeTicks(t0: number, t1: number, maxN: number) {
  const span = t1 - t0;
  const step = TSTEPS.find((s) => span / s <= maxN) ?? TSTEPS[TSTEPS.length - 1];
  const ticks: number[] = [];
  for (let k = Math.ceil(t0 / step) * step; k <= t1; k += step) ticks.push(k);
  return { step, ticks };
}
const tickLabel = (t: number, step: number, withYear: boolean) => {
  const iso = new Date(t * 1000).toISOString();
  return step >= 86400 || t % 86400 === 0 ? fmtDay(iso.slice(0, 10), withYear) : iso.slice(11, 16);
};

/**
 * Keep a line with far more points than pixel columns readable: per pixel column keep the first, last, lowest
 * and highest point, so a one-minute spike is never averaged away.
 */
function downsample(pts: Pt[], t0: number, t1: number, cols: number): Pt[] {
  if (pts.length <= cols * 4) return pts;
  const span = Math.max(1, t1 - t0), colOf = (t: number) => Math.floor(((t - t0) / span) * cols);
  const out: Pt[] = [];
  for (let i = 0; i < pts.length; ) {
    const c = colOf(pts[i].t);
    let j = i, lo = i, hi = i;
    while (j + 1 < pts.length && colOf(pts[j + 1].t) === c) {
      j++;
      if (pts[j].p < pts[lo].p) lo = j;
      if (pts[j].p > pts[hi].p) hi = j;
    }
    for (const k of [...new Set([i, lo, hi, j])].sort((a, b) => a - b)) out.push(pts[k]);
    i = j + 1;
  }
  return out;
}

function lastBefore<T extends { t: number }>(rows: T[], ts: number): T | null {
  let lo = 0, hi = rows.length - 1, best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (rows[mid].t <= ts) { best = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return best >= 0 ? rows[best] : null;
}

/** Visible slice of a time-sorted series, plus the row in force at the left edge (so the line starts at t0, not later). */
function windowOf<T extends { t: number }>(rows: T[], t0: number, t1: number): { rows: T[]; inside: number } {
  const carry = lastBefore(rows, t0);
  const inside = rows.filter((r) => r.t > t0 && r.t <= t1);
  return { rows: carry ? [{ ...carry, t: t0 }, ...inside] : inside, inside: inside.length + (carry && carry.t === t0 ? 1 : 0) };
}

const fmtPrice = (p: number) => `${(p * 100).toFixed(1).replace(/\.0$/, "")}%`;

export function ContractChart({
  points, bands, trades, venue, dayStart, dataEnd, view, range, onRange, onZoom,
}: {
  /** Yes price per minute that has one (ascending). On Kalshi, minutes with no trade have none. */
  points: Pt[];
  bands: Band[];
  trades: Trade[];
  venue: Venue;
  /** 00:00 UTC of the report day (unix s), null when the contract has no report date. */
  dayStart: number | null;
  /** Time of the last stored minute (any row); the line holds its last price up to here. */
  dataEnd: number;
  view: [number, number];
  /** null while a drag-zoom is active */
  range: Range | null;
  onRange: (r: Range) => void;
  onZoom: (v: [number, number] | null) => void;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const clipId = "cp" + useId().replace(/:/g, "");
  const w = useWidth(wrapRef);
  const [yMode, setYMode] = useState<"prob" | "fit">("prob");
  const [showHor, setShowHor] = useState(true);
  const [hoverX, setHoverX] = useState<number | null>(null);
  const [brush, setBrush] = useState<[number, number] | null>(null);

  const color = venueColor(venue);
  const H = w < 520 ? 250 : 340;
  const plotW = Math.max(10, w - PAD_L - PAD_R), plotH = H - PAD_T - PAD_B;
  const [t0, t1] = view;
  const span = Math.max(1, t1 - t0);
  const X = (t: number) => PAD_L + ((t - t0) / span) * plotW;
  const lastT = dataEnd;

  const win = useMemo(() => windowOf(points, t0, t1), [points, t0, t1]);
  const bandWin = useMemo(() => windowOf(bands, t0, t1), [bands, t0, t1]);

  // y range
  let lo = 0, hi = 1;
  if (yMode === "fit" && (win.rows.length || bandWin.rows.length)) {
    const vs = win.rows.map((r) => r.p);
    for (const b of bandWin.rows) vs.push(b.bid, b.ask);
    lo = Math.min(...vs); hi = Math.max(...vs);
    const pad = Math.max(0.02, (hi - lo) * 0.12);
    lo = Math.max(0, lo - pad); hi = Math.min(1, hi + pad);
  }
  const Y = (p: number) => PAD_T + (1 - (p - lo) / (hi - lo)) * plotH;
  const yTicks = yMode === "prob" ? (H >= 300 ? [0, 0.2, 0.4, 0.6, 0.8, 1] : [0, 0.25, 0.5, 0.75, 1]) : niceTicks(lo, hi, Math.max(3, Math.round(plotH / 62)));
  const tickDigits = yMode === "fit" && yTicks.length > 1 && yTicks[1] - yTicks[0] < 0.01 ? 1 : 0;

  const linePath = useMemo(() => {
    if (!win.rows.length || w === 0) return "";
    const pts = downsample(win.rows, t0, t1, Math.round(plotW));
    let d = "";
    pts.forEach((pt, i) => {
      const x = (PAD_L + ((pt.t - t0) / span) * plotW).toFixed(1), y = (PAD_T + (1 - (pt.p - lo) / (hi - lo)) * plotH).toFixed(1);
      d += i === 0 ? `M${x},${y}` : `H${x}V${y}`;
    });
    const end = Math.min(t1, lastT);
    return d + `H${(PAD_L + ((end - t0) / span) * plotW).toFixed(1)}`;
  }, [win, t0, t1, span, plotW, plotH, lo, hi, lastT, w]);

  const bandPath = useMemo(() => {
    if (!bandWin.rows.length || w === 0) return "";
    let rows = bandWin.rows;
    const cols = Math.round(plotW);
    if (rows.length > cols * 2) { // many minutes per pixel: keep the widest bid-ask envelope in each pixel column
      const m = new Map<number, Band>();
      for (const b of rows) {
        const c = Math.floor(((b.t - t0) / span) * cols), o = m.get(c);
        if (!o) m.set(c, { ...b }); else { o.bid = Math.min(o.bid, b.bid); o.ask = Math.max(o.ask, b.ask); }
      }
      rows = [...m.entries()].sort((a, b) => a[0] - b[0]).map(([, b]) => b);
    }
    const x = (t: number) => (PAD_L + ((Math.max(t0, t) - t0) / span) * plotW).toFixed(1);
    const y = (p: number) => (PAD_T + (1 - (p - lo) / (hi - lo)) * plotH).toFixed(1);
    const n = rows.length;
    let d = "";
    rows.forEach((b, i) => { d += i === 0 ? `M${x(b.t)},${y(b.ask)}` : `H${x(b.t)}V${y(b.ask)}`; });
    d += `H${x(Math.min(t1, rows[n - 1].t))}V${y(rows[n - 1].bid)}`;
    for (let i = n - 1; i >= 1; i--) d += `H${x(rows[i].t)}V${y(rows[i - 1].bid)}`;
    return d + `H${x(rows[0].t)}Z`;
  }, [bandWin, t0, t1, span, plotW, plotH, lo, hi, w]);

  const maxN = Math.max(2, Math.floor(plotW / 70));
  const { step, ticks } = timeTicks(t0, t1, maxN);
  const withYear = span > 300 * 86400;

  const hoverT = hoverX !== null ? t0 + ((hoverX - PAD_L) / plotW) * span : null;
  const hoverPt = hoverT !== null ? lastAtOrBefore(points, hoverT) : null;
  const hoverBand = hoverT !== null ? lastBefore(bands, hoverT) : null;

  const xOf = (e: React.PointerEvent) => {
    const r = svgRef.current!.getBoundingClientRect();
    return Math.min(PAD_L + plotW, Math.max(PAD_L, e.clientX - r.left));
  };

  // report-day band + horizon markers, with labels staggered so close markers don't overprint
  const dayL = dayStart !== null ? Math.max(PAD_L, X(dayStart)) : 0, dayR = dayStart !== null ? Math.min(PAD_L + plotW, X(dayStart + 86400)) : 0;
  const markers = dayStart !== null && showHor
    ? HORIZONS.map((h) => ({ h, ts: dayStart - h * 3600 })).filter((m) => m.ts > t0 && m.ts < t1).map((m) => ({ ...m, x: X(m.ts) }))
    : [];
  const rowEnd: number[] = [];
  const labelRow = markers.map((m) => {
    let r = rowEnd.findIndex((e) => m.x >= e);
    if (r < 0) r = rowEnd.length;
    rowEnd[r] = m.x + 40;
    return r;
  });

  const dot = points.length && lastT >= t0 && lastT <= t1 ? { x: X(lastT), y: Y(points[points.length - 1].p) } : null;
  const halo = { paintOrder: "stroke", stroke: "var(--surface)", strokeWidth: 3 } as const;
  const showBand = bandWin.rows.length > 0;

  return (
    <div>
      <div ref={wrapRef} className="cp-chart" style={{ minHeight: H }}>
        {w > 0 && (
          <>
            <svg ref={svgRef} width={w} height={H} viewBox={`0 0 ${w} ${H}`} role="img" aria-label={`${VENUE_NAME[venue]} Yes price, one point per minute, from ${fmtUtc(t0)} to ${fmtUtc(t1)}`}>
              <defs><clipPath id={clipId}><rect x={PAD_L} y={PAD_T} width={plotW} height={plotH} /></clipPath></defs>
              {dayStart !== null && dayR > dayL && (
                <g>
                  <rect x={dayL} y={PAD_T} width={dayR - dayL} height={plotH} fill="var(--axis)" opacity={0.3} />
                  {dayR - dayL > 90 && <text x={dayL + 4} y={PAD_T + plotH - 5} fontSize={10.5} fill="var(--muted)">Report day (UTC)</text>}
                </g>
              )}
              {yTicks.map((v) => (
                <g key={v}>
                  <line x1={PAD_L} x2={PAD_L + plotW} y1={Y(v)} y2={Y(v)} stroke="var(--axis)" strokeDasharray="1 4" strokeLinecap="round" />
                  <text x={PAD_L + plotW + 8} y={Y(v) + 4} fontSize={11.5} fill="var(--muted)">{(v * 100).toFixed(tickDigits)}%</text>
                </g>
              ))}
              {ticks.map((t) => {
                const x = X(t), anchor = x < PAD_L + 22 ? "start" : x > PAD_L + plotW - 22 ? "end" : "middle";
                return <text key={t} x={x} y={H - 8} fontSize={11.5} fill="var(--muted)" textAnchor={anchor}>{tickLabel(t, step, withYear)}</text>;
              })}
              <g clipPath={`url(#${clipId})`}>
                {markers.map((m, i) => (
                  <g key={m.h}>
                    <line x1={m.x} x2={m.x} y1={PAD_T} y2={PAD_T + plotH} stroke="var(--muted)" strokeDasharray="3 4" />
                    <text x={m.x + 3} y={PAD_T + 11 + labelRow[i] * 12} fontSize={10.5} fill="var(--muted)" style={halo}>−{m.h}h</text>
                  </g>
                ))}
                {showBand && <path d={bandPath} fill="var(--kalshi)" opacity={0.2} />}
                <path d={linePath} fill="none" stroke={color} strokeWidth={1.8} strokeLinejoin="round" />
              </g>
              {dot && (
                <g>
                  <circle cx={dot.x} cy={dot.y} r={8} fill={color} opacity={0.2} />
                  <circle cx={dot.x} cy={dot.y} r={4} fill={color} stroke="var(--surface)" strokeWidth={1.5} />
                </g>
              )}
              {hoverX !== null && hoverPt && (
                <g pointerEvents="none">
                  <line x1={hoverX} x2={hoverX} y1={PAD_T} y2={PAD_T + plotH} stroke="var(--ink-2)" strokeDasharray="3 3" />
                  <circle cx={hoverX} cy={Y(hoverPt.p)} r={4.5} fill={color} stroke="var(--surface)" strokeWidth={2} />
                </g>
              )}
              {hoverX !== null && !hoverPt && (
                <line x1={hoverX} x2={hoverX} y1={PAD_T} y2={PAD_T + plotH} stroke="var(--ink-2)" strokeDasharray="3 3" pointerEvents="none" />
              )}
              {brush && <rect x={Math.min(...brush)} y={PAD_T} width={Math.abs(brush[1] - brush[0])} height={plotH} fill={color} opacity={0.18} pointerEvents="none" />}
              <rect
                x={PAD_L} y={PAD_T} width={plotW} height={plotH} fill="transparent" style={{ cursor: "crosshair", touchAction: "pan-y" }}
                onPointerDown={(e) => {
                  if (e.pointerType === "mouse" && e.button !== 0) return;
                  e.currentTarget.setPointerCapture(e.pointerId);
                  const x = xOf(e);
                  setBrush([x, x]); setHoverX(x);
                }}
                onPointerMove={(e) => { const x = xOf(e); setHoverX(x); if (brush) setBrush([brush[0], x]); }}
                onPointerUp={() => {
                  if (brush && Math.abs(brush[1] - brush[0]) > 8) {
                    const a = Math.min(...brush), b = Math.max(...brush);
                    const ta = Math.round(t0 + ((a - PAD_L) / plotW) * span), tb = Math.round(t0 + ((b - PAD_L) / plotW) * span);
                    if (tb - ta >= 60) onZoom([ta, tb]);
                  }
                  setBrush(null);
                }}
                onPointerLeave={() => { if (!brush) setHoverX(null); }}
                onPointerCancel={() => setBrush(null)}
                onDoubleClick={() => onZoom(null)}
              />
            </svg>
            {hoverX !== null && hoverT !== null && (
              <div className="cp-tip" style={{ left: hoverX, top: Math.min(Math.max(4, hoverPt ? Y(hoverPt.p) - 34 : 8), H - 96), transform: hoverX > w * 0.55 ? "translateX(calc(-100% - 12px))" : "translateX(12px)" }}>
                <div className="cp-tip-t">{fmtUtc(hoverT)}</div>
                {hoverPt ? (
                  <>
                    <div className="cp-tip-p"><i style={{ background: color }} /> Yes price <b>{fmtPrice(hoverPt.p)}</b></div>
                    {hoverT - hoverPt.t > 120 && <div className="cp-tip-s">last price was {Math.round((hoverT - hoverPt.t) / 60) < 90 ? `${Math.round((hoverT - hoverPt.t) / 60)} min` : `${(((hoverT - hoverPt.t) / 3600)).toFixed(1)} h`} earlier</div>}
                  </>
                ) : <div className="cp-tip-s">no price yet</div>}
                {hoverBand && <div className="cp-tip-s">Best bid <b>{fmtPrice(hoverBand.bid)}</b> · best ask <b>{fmtPrice(hoverBand.ask)}</b></div>}
              </div>
            )}
            <VolumeStrip venue={venue} trades={trades} t0={t0} t1={t1} span={span} w={w} plotW={plotW} color={color} hoverX={hoverX} X={X} />
          </>
        )}
      </div>

      <div className="cp-controls">
        <div className="cp-toggles">
          <Seg label="Y scale" value={yMode} options={[{ value: "prob", label: "0–100%" }, { value: "fit", label: "Zoom to data" }]} onChange={setYMode} />
          {dayStart !== null && (
            <label className="chk"><input type="checkbox" checked={showHor} onChange={(e) => setShowHor(e.target.checked)} /> 168 / 72 / 24 / 6 h markers</label>
          )}
        </div>
        <div className="cp-ranges" role="group" aria-label="Time range">
          {range === null && <button className="cp-range reset" onClick={() => onZoom(null)}>Reset zoom</button>}
          {RANGES.map((r) => (
            <button key={r} className="cp-range" aria-pressed={range === r} onClick={() => onRange(r)}>{r}</button>
          ))}
        </div>
      </div>

      <div className="legend" aria-label="Chart color key">
        {points.length > 0 && <span><i className={`line-${venue}`} /> {VENUE_NAME[venue]} Yes price (a step line: each price holds until the next one{bands.length > 0 ? "; minutes with no trade have no price" : ""})</span>}
        {dot && <span><i className={`dot dot-${venue}`} /> Dot: last stored price</span>}
        {dayStart !== null && <span><i className="band" /> Gray band: report day, UTC (release time within the day is not stored)</span>}
        {markers.length > 0 && <span><i className="dash" /> Dashed gray: 168 / 72 / 24 / 6 h before the report day</span>}
        {showBand && <span><i className="bidask" /> Light orange band: best bid (highest buy offer) to best ask (lowest sell offer), i.e. what you could actually trade at</span>}
      </div>
      <div className="label-sm cp-caption">
        {fmtUtc(t0)} to {fmtUtc(t1)} · {win.inside.toLocaleString()} price points in view · drag across the chart to zoom, double-click to reset · all times are UTC
      </div>
    </div>
  );
}

/** Dollars traded per time bucket, on the same x scale as the chart above. */
function VolumeStrip({ venue, trades, t0, t1, span, w, plotW, color, hoverX, X }: {
  venue: Venue; trades: Trade[]; t0: number; t1: number; span: number; w: number; plotW: number; color: string; hoverX: number | null; X: (t: number) => number;
}) {
  const hours = Math.max(1, Math.ceil(span / 3600 / 200));
  const buckets = useMemo(() => {
    const sec = hours * 3600, m = new Map<number, { usd: number; n: number }>();
    for (const tr of trades) {
      if (tr.t < t0 || tr.t > t1) continue;
      const k = Math.floor(tr.t / sec) * sec, o = m.get(k) ?? { usd: 0, n: 0 };
      o.usd += paidPrice(venue, tr.outcome, tr.price) * tr.size; o.n++;
      m.set(k, o);
    }
    return [...m.entries()].map(([t, v]) => ({ t, ...v }));
  }, [venue, trades, t0, t1, hours]);
  if (!trades.length) return null;
  const H = 46, top = 16, max = Math.max(1e-9, ...buckets.map((b) => b.usd));
  const sec = hours * 3600;
  return (
    <svg className="cp-strip" width={w} height={H} viewBox={`0 0 ${w} ${H}`} role="img" aria-label="Dollars traded per time bucket">
      <text x={PAD_L} y={11} fontSize={10.5} fill="var(--muted)">
        {buckets.length ? `Traded per ${hours === 1 ? "hour" : `${hours} hours`} (size × price paid, $) · tallest bar ${fmtMoney(max)}` : "No trades in this window"}
      </text>
      <line x1={PAD_L} x2={PAD_L + plotW} y1={H - 1} y2={H - 1} stroke="var(--axis)" />
      {buckets.map((b) => {
        const x0 = X(Math.max(t0, b.t)), x1 = X(Math.min(t1, b.t + sec)), h = Math.max(1.5, (b.usd / max) * (H - top - 2));
        return (
          <rect key={b.t} x={x0} width={Math.max(1, x1 - x0 - 0.5)} y={H - 1 - h} height={h} fill={color} opacity={0.6}>
            <title>{`${fmtUtc(b.t)}, ${hours === 1 ? "1 hour" : `${hours} hours`}: ${fmtMoney(b.usd)} in ${b.n} trade${b.n === 1 ? "" : "s"}`}</title>
          </rect>
        );
      })}
      {hoverX !== null && <line x1={hoverX} x2={hoverX} y1={top - 2} y2={H - 1} stroke="var(--ink-2)" strokeDasharray="3 3" pointerEvents="none" />}
    </svg>
  );
}

