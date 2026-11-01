import { useMemo, useRef, useState } from "react";
import type { Estimate, Lane } from "../lib/estimates";
import { Seg } from "./ui";
import { tickLabel, timeTicks, useWidth } from "./ContractChart";
import { fmtDay, fmtNum, fmtUtc } from "./contractNav";

export interface EstimateTimelineProps {
  /** One lane per Kalshi event of the company, oldest first (lanesOf). */
  lanes: Lane[];
  selectedEventId: string;
  /** Rows whose eventId is one of the lanes. */
  estimates: Estimate[];
  selectedId: string | null;
  /** unix s, for the "today" line and to clamp drags on open events. */
  now: number;
  onPickEvent: (eventId: string) => void;
  onSelect: (estimateId: string) => void;
  /** While dragging and on drop. asOf is clamped to the lane's [start, min(end, now)] and rounded to the minute. */
  onMove: (estimateId: string, asOf: number) => void;
}

const DAY = 86400;
const PAD_T = 24, PAD_B = 26, PAD_R = 18, BAR_H = 18, R = 7, R_SEL = 10;
const STATUS = {
  resolved: { glyph: "●", word: "settled", long: "settled (the result is final)" },
  open: { glyph: "○", word: "open", long: "open (still trading)" },
  closed: { glyph: "○", word: "closed", long: "closed (trading stopped, not settled yet)" },
} as const;
const halo = { paintOrder: "stroke", stroke: "var(--surface)", strokeWidth: 3 } as const;

const dia = (x: number, y: number, r: number) => `M${x},${y - r}L${x + r},${y}L${x},${y + r}L${x - r},${y}Z`;
const cut = (s: string, px: number) => { const n = Math.floor(px / 6.4); return s.length > n ? s.slice(0, Math.max(1, n - 1)) + "…" : s; };
const dayOf = (t: number) => fmtDay(new Date(t * 1000).toISOString().slice(0, 10), true);

/** Where an estimate on this lane may sit: whole minutes between the lane's opening and min(close, now). */
function clampT(l: Lane, t: number, now: number) {
  const lo = Math.ceil(l.start / 60) * 60, hi = Math.max(lo, Math.floor(Math.min(l.end, now) / 60) * 60);
  return Math.min(hi, Math.max(lo, Math.round(t / 60) * 60));
}

type Tip = { kind: "lane" | "report" | "mark"; id: string; x: number; y: number };

export function EstimateTimeline({ lanes, selectedEventId, estimates, selectedId, now, onPickEvent, onSelect, onMove }: EstimateTimelineProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const w = useWidth(wrapRef);
  const [mode, setMode] = useState<"all" | "sel">("all");
  const [tip, setTip] = useState<Tip | null>(null);
  const [ring, setRing] = useState<string | null>(null); // keyboard focus ring: "l:<event id>" or "m:<estimate id>"
  const [frozen, setFrozen] = useState<{ id: string; dom: [number, number] } | null>(null); // x domain held fixed while dragging
  const drag = useRef<{ id: string; lane: Lane; dom: [number, number]; off: number; last: number } | null>(null);

  const n = lanes.length;
  const laneIdx = useMemo(() => new Map(lanes.map((l, i) => [l.event.id, i])), [lanes]);
  const marks = useMemo(() => estimates.flatMap((e) => { const i = laneIdx.get(e.eventId); return i === undefined ? [] : [{ e, i, lane: lanes[i] }]; }), [estimates, laneIdx, lanes]);

  const domain = useMemo<[number, number]>(() => {
    if (!n) return [now - DAY, now];
    let a: number, b: number, pad: number;
    if (mode === "sel") {
      const l = lanes.find((x) => x.event.id === selectedEventId) ?? lanes[n - 1];
      a = l.start; b = Math.min(l.end, now); pad = 0.05;
    } else { // a backstop close in 2028 would squash everything, so look at most 60 days ahead
      a = Math.min(...lanes.map((x) => x.start)); b = Math.max(...lanes.map((x) => Math.min(x.end, now + 60 * DAY))); pad = 0.02;
    }
    if (b - a < 3600) b = a + DAY;
    return [a - (b - a) * pad, b + (b - a) * pad];
  }, [lanes, n, mode, selectedEventId, now]);
  const [t0, t1] = frozen?.dom ?? domain;
  const span = Math.max(1, t1 - t0);

  const narrow = w < 560;
  const laneH = narrow ? 68 : 52;
  const plotL = narrow ? 16 : Math.min(220, Math.round(w * 0.27)) + 8;
  const plotW = Math.max(10, w - plotL - PAD_R), plotR = plotL + plotW;
  const H = PAD_T + n * laneH + PAD_B;
  const X = (t: number) => plotL + ((t - t0) / span) * plotW;
  const cyOf = (i: number) => PAD_T + i * laneH + (narrow ? 38 : 25);

  const withYear = span > 300 * DAY;
  const maxN = Math.max(2, Math.floor(plotW / (withYear ? 84 : 70)));
  const { step, ticks } = timeTicks(t0, t1, maxN);
  const every = Math.ceil(ticks.length / maxN) || 1;
  const shown = ticks.filter((_, i) => i % every === 0);

  const rel = (e: React.PointerEvent) => { const r = svgRef.current!.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  const hover = (kind: Tip["kind"], id: string) => (e: React.PointerEvent) => { if (!drag.current) setTip({ kind, id, ...rel(e) }); };
  const focusRing = (key: string, e: React.FocusEvent) => { if (e.currentTarget.matches(":focus-visible")) setRing(key); };
  const unring = (key: string) => setRing((r) => (r === key ? null : r));

  const markDown = (est: Estimate, lane: Lane) => (e: React.PointerEvent<SVGGElement>) => {
    if (drag.current || (e.pointerType === "mouse" && e.button !== 0)) return;
    const svg = svgRef.current!;
    svg.setPointerCapture(e.pointerId); // on the svg, not the mark: stays attached whatever React re-renders
    e.currentTarget.focus({ preventScroll: true });
    onSelect(est.id);
    const tAt = t0 + ((e.clientX - svg.getBoundingClientRect().left - plotL) / plotW) * span;
    drag.current = { id: est.id, lane, dom: [t0, t1], off: est.asOf - tAt, last: est.asOf };
    setFrozen({ id: est.id, dom: [t0, t1] });
    setTip({ kind: "mark", id: est.id, x: 0, y: 0 });
  };
  const svgMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const t = d.dom[0] + ((e.clientX - svgRef.current!.getBoundingClientRect().left - plotL) / plotW) * (d.dom[1] - d.dom[0]) + d.off;
    const v = clampT(d.lane, t, now);
    if (v !== d.last) { d.last = v; onMove(d.id, v); }
  };
  const endDrag = () => { if (drag.current) { drag.current = null; setFrozen(null); setTip(null); } };
  const keyMove = (est: Estimate, lane: Lane) => (e: React.KeyboardEvent) => {
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelect(est.id); return; }
    const dir = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0;
    if (!dir) return;
    e.preventDefault();
    if (est.id !== selectedId) onSelect(est.id);
    onMove(est.id, clampT(lane, est.asOf + dir * (e.shiftKey ? DAY : 3600), now));
  };

  const glyph = (e: Estimate, x: number, y: number, sel: boolean) => (
    <>
      {sel && <path d={dia(x, y, R_SEL + 5)} fill="var(--client)" fillOpacity={0.18} stroke="var(--client)" strokeOpacity={0.5} />}
      {e.dummy
        ? <path d={dia(x, y, sel ? R_SEL : R)} fill="var(--surface)" stroke="var(--client)" strokeWidth={2} />
        : <path d={dia(x, y, sel ? R_SEL : R)} fill="var(--client)" stroke="var(--surface)" strokeWidth={sel ? 3 : 1.5} style={{ paintOrder: "stroke" }} />}
      {e.dummy && <text x={x} y={y - (sel ? R_SEL + 7 : R + 5)} fontSize={10} fill="var(--client)" textAnchor="middle" style={halo}>dummy</text>}
    </>
  );

  // tooltip
  let tipBox: React.ReactNode = null;
  if (tip && w > 0) {
    const est = tip.kind === "mark" ? estimates.find((e) => e.id === tip.id) : undefined;
    const i = laneIdx.get(est ? est.eventId : tip.id);
    const lane = i === undefined ? undefined : lanes[i];
    if (lane && i !== undefined) {
      const x = est ? X(est.asOf) : tip.x, y = est ? cyOf(i) : tip.y, st = STATUS[lane.event.status];
      const m = lane.event.markets.length;
      tipBox = (
        <div className="cp-tip" style={{ left: x, top: Math.max(4, Math.min(y - 24, H - 140)), transform: x > w * 0.55 ? `translateX(calc(-100% - ${est ? 20 : 12}px))` : `translateX(${est ? 20 : 12}px)` }}>
          {est ? (
            <>
              <div className="cp-tip-t" style={{ color: "var(--ink)", fontWeight: 600 }}>{est.metric || lane.label}{est.dummy ? " (dummy)" : ""}</div>
              <div className="cp-tip-s">Published (UTC): <b>{fmtUtc(est.asOf)}</b></div>
              <div className="cp-tip-s">Estimate: <b>{fmtNum(est.estimate, 4)}</b>{est.unit ? ` ${est.unit}` : ""}</div>
              {est.dummy && <div className="cp-tip-s">Dummy: invented, not MScience data</div>}
              <div className="cp-tip-s" style={{ color: "var(--muted)" }}>Drag left/right to change when it was published</div>
            </>
          ) : tip.kind === "report" && lane.reportDay !== null ? (
            <>
              <div className="cp-tip-t" style={{ color: "var(--ink)", fontWeight: 600 }}>Report day: {dayOf(lane.reportDay)} (UTC)</div>
              <div className="cp-tip-s">The company reports during this day; the time of day is not stored.</div>
            </>
          ) : (
            <>
              <div className="cp-tip-t" style={{ color: "var(--ink)", fontWeight: 600 }}>{lane.event.title}</div>
              <div className="cp-tip-s">Opened {fmtUtc(lane.start)}</div>
              <div className="cp-tip-s">{lane.reportDay !== null ? `Report day ${dayOf(lane.reportDay)} (UTC)` : `Report date not known yet; Kalshi closes by ${fmtUtc(lane.end)}`}</div>
              {lane.reportDay !== null && lane.end > t1 && <div className="cp-tip-s">Closes {fmtUtc(lane.end)} (past the right edge)</div>}
              <div className="cp-tip-s">Status: {st.glyph} {st.long}</div>
              <div className="cp-tip-s">{m} strike market{m === 1 ? "" : "s"}</div>
              <div className="cp-tip-s" style={{ color: "var(--muted)" }}>Click to pick this event</div>
            </>
          )}
        </div>
      );
    }
  }

  const selMark = marks.find((k) => k.e.id === selectedId);
  const inView = (x: number) => x >= plotL - 4 && x <= plotR + 4;
  const todayX = X(now);

  return (
    <div>
      {n > 0 && (
        <div className="cp-controls" style={{ marginTop: 0, marginBottom: 8 }}>
          <Seg label="Time range" value={mode} options={[{ value: "all", label: "All events" }, { value: "sel", label: "Selected event" }]} onChange={setMode} />
        </div>
      )}
      <div ref={wrapRef} className="cp-chart" style={{ minHeight: n ? H : undefined }}>
        {n === 0 && <div className="card card-pad label-sm">No Kalshi events for this company in the contract store yet.</div>}
        {n > 0 && w > 0 && (
          <>
            <svg
              ref={svgRef} width={w} height={H} viewBox={`0 0 ${w} ${H}`} role="group" aria-label="Timeline of Kalshi events and MScience estimates, all times UTC"
              style={frozen ? { cursor: "grabbing" } : undefined}
              onPointerMove={svgMove} onPointerUp={endDrag} onPointerCancel={endDrag} onLostPointerCapture={endDrag}
            >
              {shown.map((t) => {
                const x = X(t), anchor = x < plotL + 22 ? "start" : x > plotR - 22 ? "end" : "middle";
                return (
                  <g key={t}>
                    <line x1={x} x2={x} y1={PAD_T} y2={PAD_T + n * laneH} stroke="var(--axis)" strokeDasharray="1 4" strokeLinecap="round" />
                    <text x={x} y={H - 8} fontSize={11.5} fill="var(--muted)" textAnchor={anchor}>{tickLabel(t, step, withYear)}</text>
                  </g>
                );
              })}

              {lanes.map((l, i) => {
                const id = l.event.id, sel = id === selectedEventId, y0 = PAD_T + i * laneH, cy = cyOf(i), by = cy - BAR_H / 2;
                const out = l.end <= t0 || l.start >= t1, clipR = X(l.end) > plotR + 0.5, clipL = X(l.start) < plotL - 0.5;
                const xs = Math.max(plotL, X(l.start)), xe = Math.min(plotR, X(l.end));
                const solidEnd = l.reportDay === null && l.end > now ? Math.min(xe, Math.max(xs, X(now))) : xe; // past today an unknown report date is only a guess
                const rx0 = l.reportDay !== null ? X(l.reportDay) : 0, rx1 = l.reportDay !== null ? X(l.reportDay + DAY) : 0;
                const showRd = l.reportDay !== null && rx1 >= plotL && rx0 <= plotR;
                const rdx = Math.min(Math.max(plotL, rx0), plotR - 3), rdw = Math.max(3, Math.min(plotR, rx1) - rdx);
                const st = STATUS[l.event.status], short = xe - plotL < 66;
                const parts = l.label.split(" · "), head = parts.length > 1 ? parts[0] : null, rest = head ? parts.slice(1).join(" · ") : l.label;
                const ink = sel ? "var(--ink)" : "var(--ink-2)";
                return (
                  <g key={id}>
                    <rect
                      x={0} y={y0} width={w} height={laneH} fill={sel ? "var(--surface-2)" : "transparent"} role="button" tabIndex={0} aria-pressed={sel}
                      aria-label={`${l.label}: pick this event`} style={{ cursor: "pointer", touchAction: "pan-y", outline: "none" }}
                      onClick={() => onPickEvent(id)} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onPickEvent(id); } }}
                      onPointerEnter={hover("lane", id)} onPointerMove={hover("lane", id)} onPointerLeave={() => setTip(null)}
                      onFocus={(e) => focusRing("l:" + id, e)} onBlur={() => unring("l:" + id)}
                    />
                    <line x1={0} x2={w} y1={y0 + laneH} y2={y0 + laneH} stroke="var(--border)" pointerEvents="none" />
                    {ring === "l:" + id && <rect x={1.5} y={y0 + 1.5} width={w - 3} height={laneH - 3} fill="none" stroke="var(--ink)" strokeWidth={2} strokeDasharray="3 2" pointerEvents="none" />}
                    <g pointerEvents="none">
                      {narrow
                        ? <text x={8} y={y0 + 15} fontSize={12} fill={ink} fontWeight={sel ? 600 : 400}>{cut(l.label, w - 20)}</text>
                        : head
                          ? <><text x={8} y={cy - 2} fontSize={12} fill={ink} fontWeight={600}>{cut(head, plotL - 16)}</text><text x={8} y={cy + 12} fontSize={11.5} fill="var(--muted)">{cut(rest, plotL - 16)}</text></>
                          : <text x={8} y={cy + 4} fontSize={12} fill={ink} fontWeight={sel ? 600 : 400}>{cut(rest, plotL - 16)}</text>}
                      {out && <text x={plotL + 4} y={cy + 4} fontSize={11} fill="var(--muted)">{l.end <= t0 ? "← before this view" : "after this view →"}</text>}
                      {!out && (
                        <>
                          {solidEnd > xs && <rect x={xs} y={by} width={Math.max(2, solidEnd - xs)} height={BAR_H} rx={3} fill="var(--kalshi)" fillOpacity={sel ? 0.42 : 0.25} stroke="var(--kalshi)" strokeOpacity={sel ? 1 : 0.5} strokeWidth={sel ? 2 : 1} />}
                          {xe - solidEnd > 0.5 && <rect x={solidEnd} y={by} width={xe - solidEnd} height={BAR_H} rx={3} fill="var(--kalshi)" fillOpacity={0.08} stroke="var(--kalshi)" strokeOpacity={sel ? 0.9 : 0.55} strokeWidth={sel ? 1.5 : 1} strokeDasharray="4 3" />}
                          {showRd && <rect x={rdx} y={by - 3} width={rdw} height={BAR_H + 6} rx={1} fill="var(--muted)" fillOpacity={0.8} />}
                          {clipR && <text x={plotR + 3} y={cy + 4} fontSize={13} fill="var(--muted)">→</text>}
                          {clipL && <text x={plotL - 3} y={cy + 4} fontSize={13} fill="var(--muted)" textAnchor="end">←</text>}
                          <text x={short ? xs : xe} y={by + BAR_H + 13} fontSize={11} fill={l.event.status === "resolved" ? "var(--ink-2)" : "var(--muted)"} textAnchor={short ? "start" : "end"}>{st.glyph} {st.word}</text>
                        </>
                      )}
                    </g>
                    {!out && showRd && (
                      <rect
                        x={rdx - 4} y={by - 3} width={rdw + 8} height={BAR_H + 6} fill="transparent" style={{ cursor: "pointer" }}
                        onClick={() => onPickEvent(id)} onPointerEnter={hover("report", id)} onPointerMove={hover("report", id)} onPointerLeave={() => setTip(null)}
                      />
                    )}
                  </g>
                );
              })}

              {now > t0 && now < t1 && (
                <g pointerEvents="none">
                  <line x1={todayX} x2={todayX} y1={PAD_T - 6} y2={PAD_T + n * laneH} stroke="var(--muted)" strokeWidth={1.5} strokeDasharray="4 3" />
                  <text x={todayX} y={PAD_T - 9} fontSize={11} fill="var(--muted)" textAnchor={todayX > plotR - 24 ? "end" : "middle"}>today</text>
                </g>
              )}

              {marks.map(({ e, i, lane }) => {
                const x = X(e.asOf), y = cyOf(i), sel = e.id === selectedId, key = "m:" + e.id;
                if (!inView(x)) return null;
                return (
                  <g
                    key={e.id} role="slider" tabIndex={0} aria-orientation="horizontal" aria-label={`${e.metric || lane.label}${e.dummy ? " (dummy)" : ""}, when MScience published this estimate`}
                    aria-valuemin={clampT(lane, 0, now)} aria-valuemax={clampT(lane, now, now)} aria-valuenow={e.asOf} aria-valuetext={fmtUtc(e.asOf)}
                    style={{ cursor: frozen ? "grabbing" : "ew-resize", touchAction: "none", outline: "none" }}
                    onPointerDown={markDown(e, lane)} onPointerEnter={hover("mark", e.id)} onPointerMove={hover("mark", e.id)} onPointerLeave={() => { if (!drag.current) setTip(null); }}
                    onKeyDown={keyMove(e, lane)}
                    onFocus={(ev) => { setTip({ kind: "mark", id: e.id, x: 0, y: 0 }); focusRing(key, ev); }} onBlur={() => { setTip(null); unring(key); }}
                  >
                    <path d={dia(x, y, R + 4)} fill="transparent" />
                    {ring === key && <path d={dia(x, y, (sel ? R_SEL : R) + 8)} fill="none" stroke="var(--ink)" strokeWidth={2} strokeDasharray="3 2" />}
                    {glyph(e, x, y, sel)}
                  </g>
                );
              })}
              {selMark && inView(X(selMark.e.asOf)) && <g pointerEvents="none" aria-hidden="true">{glyph(selMark.e, X(selMark.e.asOf), cyOf(selMark.i), true)}</g>}
            </svg>
            {tipBox}
          </>
        )}
      </div>

      {n > 0 && (
        <>
          <div className="legend" aria-label="Chart color key">
            <span><i className="bidask" /> Kalshi contract trading window (opened → report day)</span>
            {lanes.some((l) => l.reportDay === null) && <span><i className="dash" style={{ borderTopColor: "var(--kalshi)" }} /> Dashed end: report date not known yet, this is only the latest Kalshi would close it</span>}
            <span><i className="band" style={{ width: 4, height: 12 }} /> Report day (UTC)</span>
            <span><b style={{ color: "var(--client)", fontSize: 14, lineHeight: 1 }}>◆</b> MScience estimate (drag to change its publish time)</span>
            <span><b style={{ color: "var(--client)", fontSize: 14, lineHeight: 1 }}>◇</b> Dummy estimate</span>
            <span><i className="dash" /> Today</span>
            <span><b>●</b> settled, <b>○</b> still open (under the end of each bar)</span>
          </div>
          <div className="label-sm cp-caption">All times are UTC. Drag a ◆ along its row; the charts below re-read the market at that moment.</div>
        </>
      )}
    </div>
  );
}
