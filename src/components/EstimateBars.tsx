import { type ReactNode, useId, useRef, useState } from "react";
import { type Estimate, type RungRead, type StrikeEdge, type impliedMedian, type settledRange, edgeAt } from "../lib/estimates";
import { niceTicks, useWidth } from "./ContractChart";
import { fmtDuration, fmtNum, fmtUtc, marketLabel } from "./contractNav";
import { LadderCard } from "./EstimateLadder";

export interface EstimateBarsProps {
  /** The selected row (for labels: metric, asOf, dummy flag). */
  row: Estimate;
  /** row's values converted to strike units (inStrikeUnits); null = not known. */
  values: { estimate: number | null; consensus: number | null; reported: number | null };
  /** The ladder at row.asOf (readLadder), ascending strike. */
  reads: RungRead[];
  marketMedian: ReturnType<typeof impliedMedian>;
  /** How the ladder settled, when it has (settledRange). */
  settled: ReturnType<typeof settledRange>;
  /** Error size for the estimate, e.g. 0.03 = the estimate typically misses by 3%. */
  sigmaPct: number;
  /** Drag the estimate bar: the new estimate in strike units. */
  onChangeEstimate: (value: number) => void;
  /** The "typical miss" input, shown inside the collapsed Advanced section next to the chart that uses it. */
  sigmaControl?: ReactNode;
}

type Dom = [number, number];
type Panel = "vals" | "diff";
type Kind = "estimate" | "consensus" | "reported" | "market";
type Span = { lo: number | null; hi: number | null };
/** One bar of chart 1. v = point value; range = reported number known only as a range; open = market guess lies beyond the ladder end (1 above top, -1 below bottom). */
interface BarRow { kind: Kind; label: string; color: string; v: number | null; range?: Span; open?: 1 | -1; note: string; val: string; tip: string }

const MINUS = "−", STALE_SEC = 6 * 3600, BAR_H = 16, LINE = 15, PAD_T = 6;
const compact = (v: number) => v.toLocaleString("en-US", { notation: "compact", maximumFractionDigits: 3 });
const tw = (s: string, px = 6.3) => s.length * px; // rough text width, good enough to place labels
const sg = (n: number, f: (a: number) => string) => `${n < 0 ? MINUS : "+"}${f(Math.abs(n))}`;
const upDown = (n: number) => (n > 0 ? "▲" : "▼");
const fracText = (f: number) => { const a = Math.abs(f) * 100; return `${+a.toFixed(a < 10 ? 1 : 0)}%`; };
const pctText = (f: number) => (Math.abs(f) < 0.0005 ? "0%" : `${upDown(f)} ${sg(f, fracText)}`);
const cStr = (c: number) => { const a = Math.round(Math.abs(c)); return a === 0 ? "0¢" : `${c > 0 ? "+" : MINUS}${a}¢`; };
const centsText = (c: number) => (Math.round(Math.abs(c)) === 0 ? "0¢" : `${cStr(c)} ${upDown(c)}`);
const round5 = (v: number) => +v.toPrecision(5);
const spanText = (q: Span, f: (v: number) => string) => (q.lo !== null && q.hi !== null ? `${f(q.lo)} to ${f(q.hi)}` : q.lo !== null ? `> ${f(q.lo)}` : `≤ ${f(q.hi!)}`);

function wrap(s: string, max: number): string[] {
  const out: string[] = [];
  let cur = "";
  for (const word of s.split(" ")) {
    if (cur && cur.length + 1 + word.length > max) { out.push(cur); cur = word; } else cur = cur ? `${cur} ${word}` : word;
  }
  return cur ? [...out, cur] : out;
}

/** Text next to a mark: right of xR if it fits, else left of xL. */
const put = (xR: number, xL: number, s: string, W: number) => (xR + 6 + tw(s) <= W - 2 || xL - 6 - tw(s) < 2 ? { x: xR + 6, a: "start" as const } : { x: xL - 6, a: "end" as const });

/** Open-ended marker: a short arrow leaving x, with a halo so it shows on top of a bar of its own color. */
function Arrow({ x, y, d, color }: { x: number; y: number; d: 1 | -1; color: string }) {
  const p = `M${x},${y}H${x + d * 14}M${x + d * 8},${y - 5}L${x + d * 14},${y}L${x + d * 8},${y + 5}`;
  return (
    <g fill="none" strokeLinecap="round" strokeLinejoin="round">
      <path d={p} stroke="var(--surface)" strokeWidth={4.5} />
      <path d={p} stroke={color} strokeWidth={2} />
    </g>
  );
}

function Grid({ ticks, X, y0, y1, text, W }: { ticks: number[]; X: (v: number) => number; y0: number; y1: number; text: (v: number) => string; W: number }) {
  return (
    <>
      {ticks.map((v) => {
        const x = X(v), a = x < 14 ? "start" : x > W - 22 ? "end" : "middle";
        return (
          <g key={v}>
            <line x1={x} x2={x} y1={y0} y2={y1} stroke={v === 0 ? "var(--ink-2)" : "var(--axis)"} strokeDasharray={v === 0 ? undefined : "1 4"} strokeLinecap="round" />
            <text x={x} y={y1 + 16} fontSize={11.5} fill="var(--muted)" textAnchor={a}>{text(v)}</text>
          </g>
        );
      })}
    </>
  );
}

const sw = (bg: string): React.CSSProperties => ({ height: 10, border: 0, background: bg });
const head = (t: string, s: string) => (
  <>
    <div style={{ fontSize: 13, fontWeight: 600 }}>{t}</div>
    <div className="label-sm" style={{ marginBottom: 4 }}>{s}</div>
  </>
);

// ── chart 1: estimate vs consensus vs reported vs market ──

function ValuesCard({ row, values, marketMedian: mm, settled, onChangeEstimate }: EstimateBarsProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const w = useWidth(wrapRef);
  const hid = "h" + useId().replace(/:/g, "");
  const [hov, setHov] = useState<{ p: Panel; k: Kind; x: number } | null>(null);
  const [frozen, setFrozen] = useState<Record<Panel, Dom> | null>(null);

  const est = values.estimate;
  const range = values.reported === null ? settled : null;
  const rangeText = range ? [range.lo !== null && `above ${fmtNum(range.lo)}`, range.hi !== null && `at most ${fmtNum(range.hi)}`].filter(Boolean).join(", ") : "";
  const open: 1 | -1 | undefined = mm?.side === "above-top" ? 1 : mm?.side === "below-bottom" ? -1 : undefined;

  const rows: BarRow[] = [
    {
      kind: "estimate", label: row.dummy ? "Dummy estimate (invented)" : "MScience estimate", color: "var(--client)", v: est, note: "No estimate value entered", val: fmtNum(est, 3),
      tip: `Published ${fmtUtc(row.asOf)}. Drag the round handle, or press the left and right arrow keys (Shift for bigger steps), to try another number.`,
    },
    { kind: "consensus", label: "Consensus", color: "var(--plain)", v: values.consensus, note: "not entered", val: fmtNum(values.consensus, 3), tip: "The average forecast of other analysts." },
    values.reported !== null
      ? { kind: "reported", label: "Reported", color: "var(--ink-2)", v: values.reported, note: "", val: fmtNum(values.reported, 3), tip: "The number the company actually reported." }
      : range
        ? { kind: "reported", label: `Reported, from how the Kalshi ladder settled: ${rangeText}`, color: "var(--ink-2)", v: null, range, note: "", val: rangeText, tip: `No reported number yet, but the strikes that already settled show it was ${rangeText}.` }
        : { kind: "reported", label: "Reported", color: "var(--ink-2)", v: null, note: "not reported yet", val: "", tip: "" },
    mm
      ? {
          kind: "market", color: "var(--kalshi)", v: mm.value, open, note: "", val: `${open ? (open > 0 ? "≥ " : "≤ ") : ""}${fmtNum(mm.value, 3)}`,
          label: open ? `Market expected value: ${open > 0 ? "above the top strike (≥" : "below the lowest strike (≤"} ${fmtNum(mm.value)})` : "Market expected value",
          tip: `The strike where the market's chance of "above" crosses 50%, found between the two strikes around it.${open ? ` Here it never crosses inside the ladder, so the real middle guess is ${open > 0 ? "above the top" : "below the lowest"} strike.` : ""}`,
        }
      : { kind: "market", label: "Market expected value", color: "var(--kalshi)", v: null, note: "no trades yet at that moment", val: "", tip: "" },
  ];

  // the zero line of the difference panel: reported, else the middle of the settled range, else consensus
  const ref = values.reported !== null ? { v: values.reported, name: "reported", skip: "reported" as Kind | null }
    : settled && settled.lo !== null && settled.hi !== null ? { v: (settled.lo + settled.hi) / 2, name: "the middle of the settled range", skip: null }
      : values.consensus !== null ? { v: values.consensus, name: "consensus", skip: "consensus" as Kind | null } : null;
  const R = ref && ref.v !== 0 ? ref : null;
  const dRows = R ? rows.filter((r) => r.kind !== R.skip && (r.v !== null || r.range || r.kind === "estimate")) : [];

  const nums = [est, values.consensus, values.reported, range?.lo, range?.hi, mm?.value].filter((n): n is number => typeof n === "number");
  const top = Math.max(0, ...nums), bot = Math.min(0, ...nums);
  const gaps = R ? dRows.flatMap((r) => [r.v, r.range?.lo, r.range?.hi]).filter((n): n is number => typeof n === "number").map((n) => Math.abs((n - R.v) / Math.abs(R.v))) : [];
  const lim = Math.max(0.02, ...gaps) * 1.3;
  const live: Record<Panel, Dom> = { vals: top === bot ? [0, 1] : [bot < 0 ? bot * 1.2 : 0, top > 0 ? top * 1.2 : 0], diff: [-lim, lim] };
  const doms = frozen ?? live; // frozen at pointerdown so the bar follows the pointer

  const wide = w >= 640, pw = wide ? Math.floor((w - 24) / 2) : w;

  const panel = (mode: Panel) => {
    const diff = mode === "diff";
    if (diff && !R) return <div key={mode} style={{ minWidth: 0 }}>{head("Difference", "Needs a reported number, a settled range or a consensus to compare against.")}</div>;
    const dom = doms[mode];
    const to = (v: number) => (diff ? (v - R!.v) / Math.abs(R!.v) : v);
    const from = (x: number) => (diff ? R!.v + x * Math.abs(R!.v) : x);
    const padL = diff ? 62 : 18 + (dom[0] < 0 ? 44 : 0), padR = diff ? 62 : 70;
    const plotW = Math.max(40, pw - padL - padR);
    const X = (x: number) => padL + ((x - dom[0]) / (dom[1] - dom[0])) * plotW;
    const maxCh = Math.max(12, Math.floor((pw - 12) / 6.3));
    let y = PAD_T;
    const laid = (diff ? dRows : rows).map((r) => {
      const lines = wrap(r.label, maxCh), t = y, by = t + lines.length * LINE + 3;
      y = by + BAR_H + 12;
      return { r, lines, t, by, h: y - t };
    });
    const H = y + 24;
    const ticks = niceTicks(dom[0], dom[1], Math.max(2, Math.round(plotW / 80)));
    const hover = (e: React.PointerEvent<SVGElement>, k: Kind) => setHov({ p: mode, k, x: e.clientX - e.currentTarget.ownerSVGElement!.getBoundingClientRect().left });
    const hl = hov?.p === mode ? laid.find((l) => l.r.kind === hov.k) : undefined;
    const gapOf = (v: number) => to(v);

    const tipBody = (r: BarRow): ReactNode => {
      const none = r.v === null && !r.range;
      return (
        <>
          <div className="cp-tip-t">{r.label}</div>
          {none ? <div className="cp-tip-s">{r.note}</div> : !diff ? (
            <div className="cp-tip-p"><i style={{ background: r.color }} /> <b>{r.val}</b></div>
          ) : r.range ? (
            <div className="cp-tip-p"><i style={{ background: r.color }} /> <b>{spanText(r.range, (v) => sg(gapOf(v), fracText))}</b> vs {R!.name}</div>
          ) : (
            <>
              <div className="cp-tip-p"><i style={{ background: r.color }} /> <b>{pctText(gapOf(r.v!))}</b> vs {R!.name}</div>
              <div className="cp-tip-s">{fmtNum(r.v, 3)} − {fmtNum(R!.v, 3)} = {sg(r.v! - R!.v, (a) => fmtNum(a, 3))}</div>
            </>
          )}
          {!diff && r.tip && <div className="cp-tip-s">{r.tip}</div>}
          {diff && r.open && <div className="cp-tip-s">The guess is outside the strikes, so this is only a {r.open > 0 ? "lower" : "upper"} limit.</div>}
          {diff && r.kind === "estimate" && !none && <div className="cp-tip-s">Drag the round handle to try another estimate.</div>}
        </>
      );
    };

    return (
      <div key={mode} style={{ minWidth: 0 }}>
        {head(diff ? `Difference vs ${R!.name}` : "Values", diff ? `Zero line = ${R!.name} (${fmtNum(R!.v, 3)}). ▲ higher than it, ▼ lower than it.` : "Bars start at zero; the number is printed at the end of each bar.")}
        <div className="cp-chart">
          <svg width={pw} height={H} viewBox={`0 0 ${pw} ${H}`} role="group" aria-label={diff ? `Each value as a percent difference from ${R!.name}` : "Estimate, consensus, reported and market expected value as bars"}>
            <defs>
              <pattern id={hid + mode} width={6} height={6} patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                <line x1={0} y1={0} x2={0} y2={6} stroke="var(--ink-2)" strokeWidth={2.5} />
              </pattern>
            </defs>
            <Grid ticks={ticks} X={X} y0={PAD_T} y1={y - 8} W={pw} text={(v) => (diff ? (v === 0 ? "0" : sg(v, fracText)) : compact(v))} />
            {laid.map(({ r, lines, t, by, h }) => {
              const yc = by + BAR_H / 2;
              let body: ReactNode;
              if (r.range) {
                const a = X(r.range.lo !== null ? to(r.range.lo) : dom[0]), b = X(r.range.hi !== null ? to(r.range.hi) : dom[1]);
                const s = spanText(r.range, diff ? (v) => sg(to(v), fracText) : compact), tp = put(b + (r.range.hi === null ? 14 : 0), a - (r.range.lo === null ? 14 : 0), s, pw);
                body = (
                  <>
                    <rect x={a} y={by} width={Math.max(2, b - a)} height={BAR_H} fill={`url(#${hid + mode})`} stroke={r.color} strokeWidth={1.5} />
                    {r.range.hi === null && <Arrow x={b} y={yc} d={1} color={r.color} />}
                    {r.range.lo === null && <Arrow x={a} y={yc} d={-1} color={r.color} />}
                    <text x={tp.x} y={yc + 4} textAnchor={tp.a} fontSize={12} fontWeight={600} fill="var(--ink)">{s}</text>
                  </>
                );
              } else if (r.v !== null) {
                const x0 = X(0), xv = X(to(r.v)), sd = xv >= x0 ? 1 : -1, off = 6 + (r.open === sd ? 16 : 0) + (r.kind === "estimate" ? 7 : 0);
                const s = `${r.open ? (r.open > 0 ? "≥ " : "≤ ") : ""}${diff ? pctText(to(r.v)) : compact(r.v)}`;
                body = (
                  <>
                    <rect x={Math.min(x0, xv)} y={by} width={Math.max(1.5, Math.abs(xv - x0))} height={BAR_H} rx={2} fill={r.color} opacity={r.open ? 0.6 : 1} />
                    {r.open && <Arrow x={xv} y={yc} d={r.open} color={r.color} />}
                    <text x={xv + sd * off} y={yc + 4} textAnchor={sd > 0 ? "start" : "end"} fontSize={12} fontWeight={600} fill="var(--ink)">{s}</text>
                  </>
                );
              } else body = <text x={padL} y={yc + 4} fontSize={12} fontStyle="italic" fill="var(--muted)">{r.note}</text>;

              const handle = r.kind === "estimate" && r.v !== null && (() => {
                const xv = X(to(r.v!)), at = (e: React.PointerEvent<SVGGElement>) => {
                  const x = Math.min(padL + plotW, Math.max(padL, e.clientX - e.currentTarget.ownerSVGElement!.getBoundingClientRect().left));
                  return round5(from(dom[0] + ((x - padL) / plotW) * (dom[1] - dom[0])));
                };
                return (
                  <g
                    transform={`translate(${xv},${yc})`} role="slider" tabIndex={0} aria-label={`MScience estimate${diff ? `, percent difference vs ${R!.name}` : ""}`}
                    aria-valuemin={round5(from(dom[0]))} aria-valuemax={round5(from(dom[1]))} aria-valuenow={r.v!} aria-valuetext={`${fmtNum(r.v, 3)}${diff ? `, ${pctText(to(r.v!))} vs ${R!.name}` : ""}`}
                    style={{ cursor: "ew-resize", touchAction: "none" }}
                    onPointerDown={(e) => { if (e.pointerType === "mouse" && e.button !== 0) return; e.currentTarget.setPointerCapture(e.pointerId); setFrozen(live); hover(e, "estimate"); }}
                    onPointerMove={(e) => { if (e.currentTarget.hasPointerCapture(e.pointerId)) onChangeEstimate(at(e)); hover(e, "estimate"); }}
                    onPointerUp={() => setFrozen(null)}
                    onPointerCancel={() => setFrozen(null)}
                    onPointerLeave={(e) => { if (!e.currentTarget.hasPointerCapture(e.pointerId)) setHov(null); }}
                    onKeyDown={(e) => {
                      const dir = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
                      if (!dir) return;
                      e.preventDefault();
                      onChangeEstimate(round5(r.v! + dir * (e.shiftKey ? 0.05 : 0.005) * (Math.abs(r.v!) || 1)));
                    }}
                  >
                    <circle r={16} fill="transparent" />
                    <circle r={8} fill={r.color} stroke="var(--surface)" strokeWidth={2.5} />
                    <path d="M-2.2,-3.5V3.5M2.2,-3.5V3.5" stroke="var(--surface)" strokeWidth={1.4} strokeLinecap="round" />
                  </g>
                );
              })();

              return (
                <g key={r.kind}>
                  <g pointerEvents="none">
                    {lines.map((l, i) => <text key={i} x={padL > 30 ? 8 : 4} y={t + 11 + i * LINE} fontSize={12} fill="var(--ink-2)">{l}</text>)}
                    {body}
                  </g>
                  <rect x={0} y={t} width={pw} height={h} fill="transparent" onPointerMove={(e) => hover(e, r.kind)} onPointerLeave={() => setHov(null)} />
                  {handle}
                </g>
              );
            })}
          </svg>
          {hl && hov && (
            <div className="cp-tip" style={{ left: hov.x, top: Math.max(4, Math.min(hl.t + 8, H - 110)), transform: hov.x > pw * 0.55 ? "translateX(calc(-100% - 12px))" : "translateX(12px)" }}>
              {tipBody(hl.r)}
            </div>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="card card-pad">
      <h4 className="cp-h">Numbers side by side</h4>
      <p className="cp-p">Each number as of {fmtUtc(row.asOf)}. Right side: % off the reported number (+ above it, − below it).</p>
      <div ref={wrapRef} style={{ display: "grid", gridTemplateColumns: wide ? "minmax(0,1fr) minmax(0,1fr)" : "minmax(0,1fr)", gap: "14px 24px" }}>
        {w > 0 && <>{panel("vals")}{panel("diff")}</>}
      </div>
      <div className="legend" aria-label="Chart color key">
        <span><i style={sw("var(--client)")} /> {row.dummy ? "Dummy estimate (invented)" : "MScience estimate"}{est !== null && " (drag the round handle, or use the arrow keys)"}</span>
        <span><i style={sw("var(--plain)")} /> Consensus</span>
        <span><i style={sw("var(--ink-2)")} /> Reported</span>
        {range && <span><i style={{ height: 10, border: "1px solid var(--ink-2)", background: "repeating-linear-gradient(45deg, var(--ink-2) 0 2px, transparent 2px 5px)" }} /> Hatched: reported number worked out from which Kalshi strikes settled Yes or No</span>}
        <span><i style={sw("var(--kalshi)")} /> Market expected value</span>
        {open && <span>→ Arrow: outside the strike range</span>}
        {R && <span>▲ ▼ Right panel: higher / lower than {R.name}</span>}
      </div>
    </div>
  );
}

// ── chart 2: cents on the dollar, strike by strike ──

function CentsCard({ row, values, reads, sigmaPct }: EstimateBarsProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const w = useWidth(wrapRef);
  const [hov, setHov] = useState<{ p: "dots" | "bars"; i: number; x: number } | null>(null);

  const est = values.estimate;
  const edges = est !== null ? edgeAt(reads, est, sigmaPct) : [];
  const stale = (e: StrikeEdge) => e.ageSec !== null && e.ageSec > STALE_SEC;
  const noteOf = (e: StrikeEdge) => (e.p === null ? "no trade yet" : stale(e) ? `last trade ${fmtDuration(e.ageSec! / 60)} earlier` : "");
  const anyNote = edges.some((e) => noteOf(e));
  const rowH = anyNote ? 38 : 28;
  const LW = Math.min(170, Math.max(86, anyNote ? 146 : 0, ...edges.map((e) => tw(marketLabel(e.market)) + 14)));
  const wide = w >= 640, pw1 = wide ? Math.round((w - 16) * 0.56) : w, pw2 = wide ? w - 16 - pw1 : w;
  const withGap = edges.filter((e) => e.cents !== null);
  const big = withGap.length ? withGap.reduce((a, b) => (Math.abs(b.cents!) > Math.abs(a.cents!) ? b : a)) : null;
  const lim = Math.max(10, Math.ceil((Math.max(0, ...withGap.map((e) => Math.abs(e.cents!))) * 1.1) / 5) * 5);
  const sigma = +(sigmaPct * 100).toFixed(1);

  const panel = (kind: "dots" | "bars") => {
    const pw = kind === "dots" ? pw1 : pw2, labels = kind === "dots" || !wide;
    const padL = kind === "dots" ? LW : (labels ? LW : 0) + 52, padR = kind === "dots" ? 16 : 52;
    const plotW = Math.max(40, pw - padL - padR);
    const dom: Dom = kind === "dots" ? [0, 100] : [-lim, lim];
    const X = (c: number) => padL + ((c - dom[0]) / (dom[1] - dom[0])) * plotW;
    const yEnd = PAD_T + edges.length * rowH, H = yEnd + 24;
    const ticks = kind === "dots" ? [0, 25, 50, 75, 100] : niceTicks(-lim, lim, Math.max(2, Math.round(plotW / 70)));
    const e = hov?.p === kind ? edges[hov.i] : undefined;
    return (
      <div key={kind} style={{ minWidth: 0 }}>
        {head(kind === "dots" ? "Price of a Yes share" : "Difference: estimate's price − market price", kind === "dots" ? "In cents, 0 to 100. A Yes share pays 100¢ if the number lands above the strike." : "In cents per $1 share. ▲ = the estimate thinks Yes is cheap, ▼ = pricey.")}
        <div className="cp-chart">
          <svg width={pw} height={H} viewBox={`0 0 ${pw} ${H}`} role="img" aria-label={kind === "dots" ? "Market price and estimate-implied price of a Yes share at each strike, in cents" : "Estimate's price minus market price at each strike, in cents"}>
            <Grid ticks={ticks} X={X} y0={PAD_T} y1={yEnd} W={pw} text={(v) => (kind === "dots" ? `${v}¢` : v === 0 ? "0" : sg(v, (a) => `${a}¢`))} />
            {edges.map((d, i) => {
              const t = PAD_T + i * rowH, cy = t + rowH / 2, note = noteOf(d), st = stale(d);
              return (
                <g key={d.market.id}>
                  {hov?.i === i && <rect x={0} y={t} width={pw} height={rowH} fill="var(--row-hover)" />}
                  <g pointerEvents="none">
                    {labels && (
                      <>
                        <text x={8} y={note ? cy - 2 : cy + 4} fontSize={12} fill="var(--ink)">{marketLabel(d.market)}</text>
                        {note && <text x={8} y={cy + 11} fontSize={10.5} fill="var(--muted)">{note}</text>}
                      </>
                    )}
                    {kind === "dots" ? (
                      <>
                        {d.p !== null && <line x1={X(d.p * 100)} x2={X(d.modelP * 100)} y1={cy} y2={cy} stroke="var(--ink-2)" strokeWidth={1.5} opacity={0.55} />}
                        <polygon points={`${X(d.modelP * 100)},${cy - 7} ${X(d.modelP * 100) + 7},${cy} ${X(d.modelP * 100)},${cy + 7} ${X(d.modelP * 100) - 7},${cy}`} fill="var(--client)" stroke="var(--surface)" strokeWidth={1.5} />
                        {d.p !== null && <circle cx={X(d.p * 100)} cy={cy} r={5} fill={st ? "var(--surface)" : "var(--kalshi)"} stroke="var(--kalshi)" strokeWidth={2} />}
                      </>
                    ) : d.cents === null ? (
                      <text x={X(0) + 6} y={cy + 4} fontSize={12} fontStyle="italic" fill="var(--muted)">no trade yet</text>
                    ) : (
                      <>
                        <rect x={Math.min(X(0), X(d.cents))} y={cy - 6} width={Math.max(1.5, Math.abs(X(d.cents) - X(0)))} height={12} rx={2} fill="var(--client)" fillOpacity={st ? 0.25 : 0.6} stroke="var(--client)" strokeWidth={1} />
                        <text x={X(d.cents) + (d.cents >= 0 ? 6 : -6)} y={cy + 4} textAnchor={d.cents >= 0 ? "start" : "end"} fontSize={12} fontWeight={600} fill="var(--ink)">{centsText(d.cents)}</text>
                      </>
                    )}
                  </g>
                  <rect x={0} y={t} width={pw} height={rowH} fill="transparent" onPointerMove={(ev) => setHov({ p: kind, i, x: ev.clientX - ev.currentTarget.ownerSVGElement!.getBoundingClientRect().left })} onPointerLeave={() => setHov(null)} />
                </g>
              );
            })}
          </svg>
          {e && hov && (
            <div className="cp-tip" style={{ left: hov.x, top: Math.max(4, Math.min(PAD_T + hov.i * rowH - 10, H - 130)), transform: hov.x > pw * 0.55 ? "translateX(calc(-100% - 12px))" : "translateX(12px)" }}>
              <div className="cp-tip-t">{marketLabel(e.market)}</div>
              <div className="cp-tip-p"><span style={{ color: "var(--kalshi)" }}>●</span> Market paid <b>{e.p === null ? "no trade yet" : `${+(e.p * 100).toFixed(1)}¢`}</b></div>
              <div className="cp-tip-p"><span style={{ color: "var(--client)" }}>◆</span> Estimate says <b>{+(e.modelP * 100).toFixed(1)}¢</b></div>
              {e.cents !== null && <div className="cp-tip-s">Difference <b>{centsText(e.cents)}</b> per $1 share{Math.abs(e.cents) >= 0.5 ? (e.cents > 0 ? ": the estimate thinks Yes is cheap." : ": the estimate thinks Yes is pricey.") : "."}</div>}
              {e.ageSec !== null && stale(e) && (
                <div className="cp-tip-s">Stale: the last trade here was {fmtDuration(e.ageSec / 60)} before {fmtUtc(row.asOf)} ({fmtUtc(row.asOf - e.ageSec)}), so the price may be out of date.</div>
              )}
            </div>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="card card-pad">
      <h4 className="cp-h">Cents on the dollar, strike by strike</h4>
      {est === null ? (
        <p className="cp-p">Enter an estimate value to see what it implies strike by strike.</p>
      ) : reads.length === 0 ? (
        <p className="cp-p">This event has no strikes to compare yet.</p>
      ) : (
        <>
          <p className="cp-p">
            {big ? (
              <b>
                Biggest gap: {marketLabel(big.market)}, the estimate says a Yes share is worth {Math.round(big.modelP * 100)}¢, the market paid {Math.round(big.p! * 100)}¢ ({cStr(big.cents!)}){stale(big) ? `, from a trade ${fmtDuration(big.ageSec! / 60)} earlier` : ""}.
              </b>
            ) : (
              <b>No strike had traded yet at that moment, so there is nothing to compare.</b>
            )}
          </p>
          <p className="cp-p">
            A Yes share pays $1 if the reported number lands above the strike, so its price in cents is the market's chance. The estimate's price assumes MScience is right on average and typically misses by {sigma}%.
            {" "}Difference = estimate's price − market price, in cents per $1 share. A positive number means the estimate thinks Yes is cheap. Market prices are the last trade at or before {fmtUtc(row.asOf)}.
          </p>
        </>
      )}
      <div ref={wrapRef} style={{ display: "grid", gridTemplateColumns: wide ? `${pw1}px ${pw2}px` : "minmax(0,1fr)", gap: "14px 16px" }}>
        {w > 0 && est !== null && edges.length > 0 && <>{panel("dots")}{panel("bars")}</>}
      </div>
      {est !== null && edges.length > 0 && (
        <div className="legend" aria-label="Chart color key">
          <span><i style={{ width: 10, height: 10, border: 0, borderRadius: "50%", background: "var(--kalshi)" }} /> Kalshi price (last trade at that moment)</span>
          <span><i style={{ width: 6, height: 6, border: "2px solid var(--kalshi)", borderRadius: "50%" }} /> Hollow: stale (no trade in the last 6 h)</span>
          <span><i style={{ width: 9, height: 9, border: 0, background: "var(--client)", transform: "rotate(45deg)" }} /> Price implied by the estimate</span>
          <span><i style={{ height: 10, width: 18, border: "1px solid var(--client)", background: "color-mix(in srgb, var(--client) 60%, transparent)" }} /> Difference in cents (paler when the price is stale)</span>
        </div>
      )}
    </div>
  );
}

export function EstimateBars(props: EstimateBarsProps) {
  return (
    <div style={{ display: "grid", gap: 16 }}>
      <LadderCard {...props} />
      <ValuesCard {...props} />
      <details className="card card-pad">
        <summary className="cp-h" style={{ cursor: "pointer", margin: 0 }}>Advanced: price gap at each strike</summary>
        <div style={{ display: "grid", gap: 12, marginTop: 12 }}>
          {props.sigmaControl}
          <CentsCard {...props} />
        </div>
      </details>
    </div>
  );
}
