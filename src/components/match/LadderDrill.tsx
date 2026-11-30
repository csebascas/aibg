import { useRef, useState } from "react";
import { Phi } from "../../lib/distribution";
import type { PipelineResult, PipelineRow } from "../../lib/pipeline";
import { niceTicks, useWidth } from "../ContractChart";
import { compact, utc } from "./shared";
import { AtThatMoment } from "./AtThatMoment";
import { HowWeGotK } from "./HowWeGotK";
import { PdfChart } from "./PdfChart";
import type { KMethod } from "./Results";

// One matched report: the strike ladder the market showed at the moment M was published.
// Hollow dots = raw prices, filled = cleaned prices (made consistent), curve = the normal fit. Lines mark K, M, C, A.

const H = 320, PAD = { l: 46, r: 18, t: 14, b: 34 };

export function LadderDrill({ row, method, onClose, embedded = false }: { row: PipelineRow; res: PipelineResult; method: KMethod; onClose: () => void; embedded?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const w = useWidth(ref);
  const [hov, setHov] = useState<number | null>(null);
  const k = row.k, r = row.row;
  if (!k || !r) return null;
  const fit = k.fit, M = r.M, C = r.C, A = r.A, K = method === "median" ? k.KMedianInterp : k.K;
  const strikes = fit.rows.map((x) => x.strike);
  const marks = [
    { key: "K", name: method === "median" ? "Option A median K" : "Option B PDF mean K", v: K, color: "var(--kalshi)", dash: "" },
    { key: "M", name: "M Science M", v: M, color: "var(--client)", dash: "" },
    { key: "C", name: "Consensus C", v: C, color: "var(--plain)", dash: "4 3" },
    { key: "A", name: "Reported A", v: A, color: "var(--ink)", dash: "" },
  ].filter((m): m is typeof m & { v: number } => m.v !== null && Number.isFinite(m.v));
  const all = [...strikes, ...marks.map((m) => m.v)];
  const span = Math.max(...all) - Math.min(...all) || Math.abs(Math.max(...all)) * 0.1 || 1;
  const lo = Math.min(...all) - span * 0.08, hi = Math.max(...all) + span * 0.08;
  const pw = Math.max(80, w - PAD.l - PAD.r), ph = H - PAD.t - PAD.b;
  const X = (v: number) => PAD.l + ((v - lo) / (hi - lo)) * pw, Y = (p: number) => PAD.t + (1 - p) * ph;
  const xt = niceTicks(lo, hi, Math.max(3, Math.round(pw / 90)));
  const curve = fit.mu !== null && fit.sigma ? Array.from({ length: 61 }, (_, i) => { const x = lo + ((hi - lo) * i) / 60; return `${i ? "L" : "M"}${X(x)},${Y(1 - Phi((x - fit.mu!) / fit.sigma!))}`; }).join(" ") : "";
  const snap = k.snapshot.strikes;
  const h = hov === null ? null : fit.rows[hov];
  const hs = h ? snap.find((s) => s.strike === h.strike) : null;

  return (
    <div className={`card card-pad${embedded ? " mt-inspector-detail" : " mt-sec"}`} id={embedded ? undefined : "mt-drill"}>
      <div className="mt-row" style={{ justifyContent: "space-between" }}>
        <h3 style={{ margin: 0 }}>{embedded ? "Contract detail" : "The contract behind"} <code>{row.keyDisplay}</code></h3>
        <button className="btn" onClick={onClose}>{embedded ? "Clear" : "Close"}</button>
      </div>
      <p className="muted">Kalshi event <code>{k.eventTicker}</code> · prices read at {utc(k.T)} (the latest price at or before M Science published; nothing later) · selected method: {method === "median" ? "Option A 50% threshold" : "Option B PDF mean"} · fit quality R² {fit.r2 === null ? "–" : fit.r2.toFixed(2)}{k.flags.length ? ` · flags: ${k.flags.join(", ")}` : ""}</p>
      <div className="mt-two">
      <div style={{ minWidth: 0 }}>
      <div ref={ref} style={{ position: "relative" }}>
        {w > 0 && (
          <svg width={w} height={H} role="img" aria-label="Market chance of the reported number being above each strike, raw and cleaned, with the fitted curve and the K, M, C and A values marked">
            {[0, 0.25, 0.5, 0.75, 1].map((p) => (
              <g key={p}><line x1={PAD.l} x2={PAD.l + pw} y1={Y(p)} y2={Y(p)} stroke={p === 0.5 ? "var(--axis)" : "var(--grid)"} strokeDasharray={p === 0.5 ? "2 3" : undefined} />
                <text x={PAD.l - 6} y={Y(p) + 4} textAnchor="end" fontSize={11} fill="var(--muted)">{Math.round(p * 100)}%</text></g>
            ))}
            {xt.map((t) => <text key={t} x={X(t)} y={H - 12} textAnchor="middle" fontSize={11} fill="var(--muted)">{compact(t)}</text>)}
            {curve && <path d={curve} fill="none" stroke="var(--kalshi)" strokeWidth={1.5} strokeDasharray="6 3" opacity={0.8} />}
            {marks.map((m) => <line key={m.key} x1={X(m.v)} x2={X(m.v)} y1={PAD.t} y2={PAD.t + ph} stroke={m.color} strokeWidth={m.key === "A" ? 2.5 : 2} strokeDasharray={m.dash || undefined} />)}
            {fit.rows.map((x, i) => (
              <g key={x.strike} onPointerEnter={() => setHov(i)} onPointerLeave={() => setHov(null)}>
                <line x1={X(x.strike)} x2={X(x.strike)} y1={Y(x.raw)} y2={Y(x.clean)} stroke="var(--kalshi)" opacity={0.4} />
                <circle cx={X(x.strike)} cy={Y(x.raw)} r={5} fill="var(--surface)" stroke="var(--kalshi)" strokeWidth={2} />
                <circle cx={X(x.strike)} cy={Y(x.clean)} r={4} fill="var(--kalshi)" />
                <circle cx={X(x.strike)} cy={Y(x.clean)} r={12} fill="transparent" />
              </g>
            ))}
          </svg>
        )}
        {h && (
          <div className="cp-tip" style={{ left: Math.min(w - 240, Math.max(8, X(h.strike) + 12)), top: 20 }}>
            <div className="cp-tip-t">Above {compact(h.strike)}?</div>
            <div className="cp-tip-p">Raw price <b>{Math.round(h.raw * 100)}%</b> · cleaned <b>{Math.round(h.clean * 100)}%</b></div>
            {hs && <div className="cp-tip-s">{hs.source === "none" ? "No price yet" : hs.source === "mid" ? "Middle of bid and ask" : "Last trade"}{hs.ageSec !== null ? `, ${(hs.ageSec / 3600).toFixed(1)} h old` : ""}{hs.stale ? " (stale)" : ""}</div>}
          </div>
        )}
      </div>
      <div className="mt-legend" aria-label="Chart key">
        <span><i style={{ width: 9, height: 9, borderRadius: "50%", border: "2px solid var(--kalshi)" }} />○ Raw Kalshi price</span>
        <span><i style={{ width: 9, height: 9, borderRadius: "50%", background: "var(--kalshi)" }} />● Cleaned price (made consistent)</span>
        <span><i style={{ width: 18, height: 0, borderTop: "2px dashed var(--kalshi)" }} />Fitted curve</span>
        {marks.map((m) => <span key={m.key}><i style={{ width: 0, height: 12, borderLeft: `3px ${m.dash ? "dashed" : "solid"} ${m.color}` }} />{m.name} {compact(m.v)}</span>)}
      </div>
      <p className="muted" style={{ marginTop: 6 }}>Each dot is one &ldquo;above X?&rdquo; contract. The market&rsquo;s middle guess K sits where the curve crosses 50%. Orange is Kalshi, purple is M Science.</p>
      </div>
      <AtThatMoment row={row} method={method} />
      </div>
      <PdfChart row={row} />
      <HowWeGotK row={row} method={method} />
    </div>
  );
}
