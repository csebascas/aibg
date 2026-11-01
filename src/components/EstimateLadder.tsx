import { useRef, useState } from "react";
import { monotone } from "../lib/estimates";
import { niceTicks, useWidth } from "./ContractChart";
import { fmtNum, fmtUtc } from "./contractNav";
import type { EstimateBarsProps } from "./EstimateBars";

// The Kalshi contract rebuilt as one picture: the market's chance of "above X" at each strike when MScience published,
// with the estimate, consensus and reported number marked on the same axis.

const H = 300, PAD = { l: 46, r: 18, t: 14, b: 34 };
const compact = (v: number) => v.toLocaleString("en-US", { notation: "compact", maximumFractionDigits: 3 });

export function LadderCard({ row, values, reads, marketMedian }: EstimateBarsProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const w = useWidth(wrapRef);
  const [hov, setHov] = useState<number | null>(null);

  const priced = reads.filter((r) => r.p !== null);
  if (!priced.length) {
    return <div className="card card-pad"><h4 className="cp-h">Contract rebuilt</h4><p className="cp-p" style={{ margin: 0 }}>No trades yet by {fmtUtc(row.asOf)}.</p></div>;
  }
  const fixed = monotone(priced.map((r) => r.p!));
  const marks = [
    { key: "estimate", name: row.dummy ? "Dummy estimate" : "MScience estimate", v: values.estimate, color: "var(--client)", dash: "" },
    { key: "consensus", name: "Consensus", v: values.consensus, color: "var(--plain)", dash: "4 3" },
    { key: "reported", name: "Reported", v: values.reported, color: "var(--ink)", dash: "" },
  ].filter((m): m is typeof m & { v: number } => m.v !== null);
  const strikes = priced.map((r) => r.strike);
  const vals = [...strikes, ...marks.map((m) => m.v)];
  const span = Math.max(...vals) - Math.min(...vals) || Math.abs(Math.max(...vals)) * 0.1 || 1;
  const lo = Math.min(...vals) - span * 0.06, hi = Math.max(...vals) + span * 0.06;
  const pw = Math.max(80, w - PAD.l - PAD.r), ph = H - PAD.t - PAD.b;
  const X = (v: number) => PAD.l + ((v - lo) / (hi - lo)) * pw, Y = (p: number) => PAD.t + (1 - p) * ph;
  const xt = niceTicks(lo, hi, Math.max(3, Math.round(pw / 90)));
  const rep = values.reported;
  const path = priced.map((r, i) => `${i ? "L" : "M"}${X(r.strike)},${Y(fixed[i])}`).join(" ");
  const h = hov === null ? null : priced[hov];

  return (
    <div className="card card-pad">
      <h4 className="cp-h">Contract rebuilt, with reported value</h4>
      <p className="cp-p">
        Each dot is one &ldquo;Above X?&rdquo; contract: the market&rsquo;s chance at {fmtUtc(row.asOf)}.
        {rep !== null ? " The dashed line is how it settled." : " Not reported yet."}
      </p>
      <div ref={wrapRef} className="cp-chart" style={{ position: "relative" }}>
        {w > 0 && (
          <svg width={w} height={H} viewBox={`0 0 ${w} ${H}`} role="img" aria-label="Market chance of the reported number being above each strike, with the MScience estimate, consensus and reported number marked">
            {[0, 0.25, 0.5, 0.75, 1].map((p) => (
              <g key={p}>
                <line x1={PAD.l} x2={PAD.l + pw} y1={Y(p)} y2={Y(p)} stroke={p === 0.5 ? "var(--axis)" : "var(--grid)"} strokeDasharray={p === 0.5 ? "2 3" : undefined} />
                <text x={PAD.l - 6} y={Y(p) + 4} textAnchor="end" fontSize={11} fill="var(--muted)">{Math.round(p * 100)}%</text>
              </g>
            ))}
            {xt.map((t) => <text key={t} x={X(t)} y={H - 12} textAnchor="middle" fontSize={11} fill="var(--muted)">{compact(t)}</text>)}
            {rep !== null && <path d={`M${X(lo)},${Y(1)} H${X(rep)} V${Y(0)} H${X(hi)}`} fill="none" stroke="var(--ink-2)" strokeWidth={1.5} strokeDasharray="5 3" />}
            <path d={path} fill="none" stroke="var(--kalshi)" strokeWidth={1.5} opacity={0.5} />
            {marketMedian && <line x1={X(marketMedian.value)} x2={X(marketMedian.value)} y1={PAD.t} y2={PAD.t + ph} stroke="var(--kalshi)" strokeWidth={1.5} strokeDasharray="2 3" />}
            {marks.map((m) => <line key={m.key} x1={X(m.v)} x2={X(m.v)} y1={PAD.t} y2={PAD.t + ph} stroke={m.color} strokeWidth={m.key === "reported" ? 2.5 : 2} strokeDasharray={m.dash || undefined} />)}
            {priced.map((r, i) => {
              const stale = r.ageSec !== null && r.ageSec > 6 * 3600;
              return (
                <g key={r.market.id} onPointerEnter={() => setHov(i)} onPointerLeave={() => setHov(null)}>
                  <circle cx={X(r.strike)} cy={Y(r.p!)} r={hov === i ? 7 : 5} fill={stale ? "var(--surface)" : "var(--kalshi)"} stroke="var(--kalshi)" strokeWidth={2} />
                  <circle cx={X(r.strike)} cy={Y(r.p!)} r={12} fill="transparent" />
                </g>
              );
            })}
          </svg>
        )}
        {h && (
          <div className="cp-tip" style={{ left: Math.min(w - 230, Math.max(8, X(h.strike) + 12)), top: Math.max(4, Y(h.p!) - 60) }}>
            <div className="cp-tip-t">Above {fmtNum(h.strike, 4)}?</div>
            <div className="cp-tip-p"><span style={{ color: "var(--kalshi)" }}>●</span> Market <b>{Math.round(h.p! * 100)}%</b></div>
            {rep !== null && <div className="cp-tip-s">Settled <b>{rep > h.strike ? "Yes" : "No"}</b> (reported {fmtNum(rep, 4)})</div>}
          </div>
        )}
      </div>
      <div className="legend" aria-label="Chart color key">
        <span><i style={{ width: 10, height: 10, border: 0, borderRadius: "50%", background: "var(--kalshi)" }} /> Market chance of &ldquo;above&rdquo; (hollow = last trade over 6 h old)</span>
        {marketMedian && <span><i style={{ width: 0, height: 12, border: 0, borderLeft: "2px dotted var(--kalshi)" }} /> Market expected value (chance crosses 50%)</span>}
        {marks.map((m) => <span key={m.key}><i style={{ width: 0, height: 12, border: 0, borderLeft: `3px ${m.dash ? "dashed" : "solid"} ${m.color}` }} /> {m.name} {fmtNum(m.v, 4)}</span>)}
        {rep !== null && <span><i style={{ width: 18, height: 0, border: 0, borderTop: "2px dashed var(--ink-2)" }} /> Settled</span>}
      </div>
    </div>
  );
}
