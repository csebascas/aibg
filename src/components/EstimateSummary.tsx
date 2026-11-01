import { useMemo, useRef, useState } from "react";
import { type Estimate, isPercentEvent, loadLadder, readLadder } from "../lib/estimates";
import { type Compared, compareRow, summarize } from "../lib/estimateStats";
import type { ContractSummary } from "../lib/contracts";
import { niceTicks, useWidth } from "./ContractChart";
import { fmtUtc } from "./contractNav";
import { useAsync } from "./ContractPage";

// All events together. Rows are client data (CLAUDE.md rule 4): only read from props, never stored or logged.

interface Props {
  rows: Estimate[];
  /** Kalshi markets of each event in the store, by event id. Rows for events we do not have are skipped. */
  markets: Map<string, ContractSummary[]>;
  labelOf: (eventId: string) => string;
  onOpen: (row: Estimate) => void;
}

const MINUS = "−", ROW_H = 26, PAD_T = 8, PAD_B = 26, PAD_R = 16;
const pct = (v: number, d = 1) => `${v >= 0 ? "+" : MINUS}${Math.abs(v).toFixed(d)}%`;
const pts = (v: number, d = 1) => `${v >= 0 ? "+" : MINUS}${Math.abs(v).toFixed(d)} pts`;
const plain = (v: number | undefined | null, d = 1) => (v === undefined || v === null ? "n/a" : `${v.toFixed(d)}%`);

export function EstimateSummary({ rows, markets, labelOf, onOpen }: Props) {
  const scorable = useMemo(() => rows.filter((r) => r.reported !== null && r.estimate !== null && markets.has(r.eventId)), [rows, markets]);
  const eventIds = useMemo(() => [...new Set(scorable.map((r) => r.eventId))].sort(), [scorable]);
  const ladders = useAsync(eventIds.length ? `summary-ladders:${eventIds.join("|")}` : null, async () => {
    const got = await Promise.all(eventIds.map(async (id) => [id, await loadLadder(markets.get(id)!)] as const));
    return new Map(got);
  });

  const compared = useMemo(() => {
    if (!ladders.data) return [];
    const out: Compared[] = [];
    for (const r of scorable) {
      const rungs = ladders.data.get(r.eventId);
      const kind = r.unit.trim() === "%" || isPercentEvent(markets.get(r.eventId)!) ? "points" : "relative";
      const c = compareRow(r, labelOf(r.eventId), rungs ? readLadder(rungs, r.asOf) : null, kind);
      if (c) out.push(c);
    }
    return out.sort((a, b) => a.ticker.localeCompare(b.ticker) || a.label.localeCompare(b.label));
  }, [ladders.data, scorable, labelOf, markets]);
  // growth-rate contracts are scored in points and kept out of the headline average and the chart
  const rel = useMemo(() => compared.filter((c) => c.kind === "relative"), [compared]);
  const pp = useMemo(() => compared.filter((c) => c.kind === "points"), [compared]);
  const S = useMemo(() => summarize(rel, { insideOnly: false }), [rel]);
  const P = useMemo(() => summarize(pp, { insideOnly: false }), [pp]);
  const dummyOnly = compared.length > 0 && compared.every((c) => c.dummy);

  const head = (
    <>
      <h4 className="cp-h">All events: MScience vs the market</h4>
      <p className="cp-p">% off = how far a number was from what the company reported, as a % of the reported number.</p>
    </>
  );

  if (!scorable.length) {
    return <div className="card card-pad">{head}<p className="label-sm" style={{ margin: 0 }}>No rows yet. Load the dummy dataset, or a CSV that has an estimate and a reported number.</p></div>;
  }
  if (ladders.loading) return <div className="card card-pad">{head}<p className="label-sm" style={{ margin: 0 }}>Loading market prices…</p></div>;
  if (ladders.error) return <div className="card card-pad">{head}<p className="label-sm" style={{ margin: 0 }}>Could not load prices: {ladders.error}</p></div>;

  const d = S.diff;
  const verdict = !d ? "No market prices at those times, so there is nothing to compare."
    : d.mean < 0 ? `MScience was closer to the reported number: ${Math.abs(d.mean).toFixed(1)} points better than the market on average.`
    : d.mean > 0 ? `The market was closer to the reported number: ${d.mean.toFixed(1)} points better than MScience on average.`
    : "MScience and the market were equally close.";

  return (
    <div className="card card-pad">
      {head}
      {dummyOnly && <div className="es-note flag-warn" role="status">Dummy data: made-up numbers, nothing to do with MScience.</div>}
      <div className="es-sum">
        <div className="es-stat">
          <div className="label-sm"><i className="es-dot" style={{ background: "var(--client)" }} /> MScience</div>
          <div className="es-big">{plain(S.estimatePaired?.meanAbs ?? S.estimate?.meanAbs)}</div>
          <div className="label-sm">average % off reported</div>
        </div>
        <div className="es-stat">
          <div className="label-sm"><i className="es-dot" style={{ background: "var(--kalshi)" }} /> Market expected value</div>
          <div className="es-big">{plain(S.market?.meanAbs)}</div>
          <div className="label-sm">average % off reported</div>
        </div>
        <div className="es-stat">
          <div className="label-sm">Difference</div>
          <div className="es-big">{d ? pts(d.mean) : "n/a"}</div>
          <div className="label-sm">{d ? `MScience closer in ${d.mscienceCloser} of ${d.mscienceCloser + d.marketCloser + d.ties} events` : ""}</div>
        </div>
      </div>
      <p className="cp-p" style={{ margin: "0 0 12px" }}><b>{verdict}</b>{S.nPaired < 30 ? ` Only ${S.nPaired} events, so treat it as a hint.` : ""}</p>

      {P.nScored > 0 && (
        <p className="label-sm" style={{ margin: "0 0 12px" }}>
          Growth-rate contracts ({P.nScored}) are in percentage points, so they are not in the numbers above: MScience {(P.estimatePaired?.meanAbs ?? P.estimate?.meanAbs ?? 0).toFixed(1)} pts off, market {(P.market?.meanAbs ?? 0).toFixed(1)} pts off on average.
        </p>
      )}
      <DotChart compared={rel} rows={rows} onOpen={onOpen} />

      <details style={{ marginTop: 12 }}>
        <summary className="label-sm" style={{ cursor: "pointer" }}>Show as a table</summary>
        <div className="table-wrap">
          <table className="grid">
            <thead><tr><th>Event</th><th>Published (UTC)</th><th className="num">Reported</th><th className="num">MScience</th><th className="num">Market</th><th className="num">Consensus</th><th className="num">Difference</th></tr></thead>
            <tbody>
              {compared.map((c) => {
                const r = rows.find((x) => x.id === c.id);
                return (
                  <tr key={c.id} onClick={() => r && onOpen(r)} style={{ cursor: "pointer" }}>
                    <td>{c.ticker} · {c.label}{c.dummy && <> <span className="pill es-dummy">dummy</span></>}</td>
                    <td>{r ? fmtUtc(r.asOf) : ""}</td>
                    <td className="num">{c.reported.toLocaleString("en-US", { maximumSignificantDigits: 6 })}</td>
                    <td className="num">{c.kind === "points" ? pts(c.estimatePct) : pct(c.estimatePct)}</td>
                    <td className="num">{c.marketPct === null ? "no price" : (c.kind === "points" ? pts(c.marketPct) : pct(c.marketPct)) + (c.marketCensored ? " *" : "")}</td>
                    <td className="num">{c.consensusPct === null ? "" : c.kind === "points" ? pts(c.consensusPct) : pct(c.consensusPct)}</td>
                    <td className="num">{c.diffPts === null ? "" : pts(c.diffPts)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <p className="label-sm">
            % columns = % off reported; rows marked "pts" are growth-rate contracts, off by percentage points. Difference = MScience % off minus market % off, ignoring + or −; negative means MScience was closer.
            {S.nCensored > 0 && <> * the market&rsquo;s expected value is outside the strike range, so it is only the end strike ({S.nCensored} of {S.nScored} events).</>}
            {d && <> Sign test p = {d.signP < 0.001 ? "<0.001" : d.signP.toFixed(2)} (below 0.05 would mean the gap is unlikely to be luck).</>}
            {S.consensus && <> Analyst consensus averaged {plain(S.consensus.meanAbs)} off.</>}
          </p>
        </div>
      </details>
    </div>
  );
}

/** Own component so its width is measured when the chart's box actually exists (it only mounts once prices are loaded). */
function DotChart({ compared, rows, onOpen }: { compared: Compared[]; rows: Estimate[]; onOpen: (row: Estimate) => void }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const w = useWidth(wrapRef);
  const [hov, setHov] = useState<number | null>(null);

  const lim = Math.max(5, Math.ceil(Math.max(...compared.flatMap((c) => [Math.abs(c.estimatePct), Math.abs(c.marketPct ?? 0)])) * 1.1 / 5) * 5);
  const LW = Math.min(230, Math.max(120, ...compared.map((c) => (c.ticker.length + c.label.length) * 6.4 + 14)));
  const plotW = Math.max(60, w - LW - PAD_R), X = (v: number) => LW + ((Math.max(-lim, Math.min(lim, v)) + lim) / (2 * lim)) * plotW;
  const yEnd = PAD_T + compared.length * ROW_H, H = yEnd + PAD_B;
  const ticks = niceTicks(-lim, lim, Math.max(3, Math.round(plotW / 80)));
  const h = hov === null ? null : compared[hov];

  return (
    <>
      <div ref={wrapRef} className="cp-chart" style={{ position: "relative" }}>
        {w > 0 && (
          <svg width={w} height={H} viewBox={`0 0 ${w} ${H}`} role="img" aria-label="For each event, how far MScience and the market were from the reported number">
            {ticks.map((t) => (
              <g key={t}>
                <line x1={X(t)} x2={X(t)} y1={PAD_T} y2={yEnd} stroke={t === 0 ? "var(--axis)" : "var(--grid)"} strokeWidth={t === 0 ? 1.5 : 1} />
                <text x={X(t)} y={yEnd + 16} textAnchor="middle" fontSize={11} fill="var(--muted)">{t === 0 ? "reported" : pct(t, 0)}</text>
              </g>
            ))}
            {compared.map((c, i) => {
              const cy = PAD_T + i * ROW_H + ROW_H / 2;
              return (
                <g key={c.id} style={{ cursor: "pointer" }} onClick={() => { const r = rows.find((x) => x.id === c.id); if (r) onOpen(r); }}
                  onPointerEnter={() => setHov(i)} onPointerLeave={() => setHov(null)}>
                  <rect x={0} y={cy - ROW_H / 2} width={w} height={ROW_H} fill={hov === i ? "var(--row-hover)" : "transparent"} />
                  <text x={8} y={cy + 4} fontSize={12} fill="var(--ink)">{c.ticker} · {c.label.length > 34 ? c.label.slice(0, 33) + "…" : c.label}</text>
                  {c.marketPct !== null && <line x1={X(c.estimatePct)} x2={X(c.marketPct)} y1={cy} y2={cy} stroke="var(--ink-2)" strokeWidth={1.5} opacity={0.4} />}
                  {c.marketPct !== null && <circle cx={X(c.marketPct)} cy={cy} r={5} fill={c.marketCensored ? "var(--surface)" : "var(--kalshi)"} stroke="var(--kalshi)" strokeWidth={2} />}
                  <polygon points={`${X(c.estimatePct)},${cy - 7} ${X(c.estimatePct) + 7},${cy} ${X(c.estimatePct)},${cy + 7} ${X(c.estimatePct) - 7},${cy}`} fill="var(--client)" stroke="var(--surface)" strokeWidth={1.5} />
                </g>
              );
            })}
          </svg>
        )}
        {h && (
          <div className="cp-tip" style={{ left: Math.min(w - 250, Math.max(8, X(h.estimatePct) + 14)), top: Math.max(4, PAD_T + (hov ?? 0) * ROW_H - 70) }}>
            <div className="cp-tip-t">{h.ticker} · {h.label}</div>
            <div className="cp-tip-p"><span style={{ color: "var(--client)" }}>◆</span> MScience <b>{pct(h.estimatePct)}</b></div>
            <div className="cp-tip-p"><span style={{ color: "var(--kalshi)" }}>●</span> Market <b>{h.marketPct === null ? "no price yet" : pct(h.marketPct)}</b>{h.marketCensored ? " (outside strike range)" : ""}</div>
            {h.diffPts !== null && <div className="cp-tip-s">{h.diffPts < 0 ? `MScience closer by ${Math.abs(h.diffPts).toFixed(1)} pts` : h.diffPts > 0 ? `Market closer by ${h.diffPts.toFixed(1)} pts` : "Equally close"}. Click to open.</div>}
          </div>
        )}
      </div>
      <div className="legend" aria-label="Chart color key">
        <span><i style={{ width: 9, height: 9, border: 0, background: "var(--client)", transform: "rotate(45deg)" }} /> MScience</span>
        <span><i style={{ width: 10, height: 10, border: 0, borderRadius: "50%", background: "var(--kalshi)" }} /> Market expected value</span>
        <span>Center line = reported. Closer to it is better. Click a row to open that event.</span>
      </div>
    </>
  );
}
