import { Fragment, useEffect, useMemo, useState } from "react";
import { DEFAULT_RULES, runStage1, valueAtDecision, type CurvePoint, type Publication, type PubResult, type Stage1Rules, type StrikeLeg } from "../../lib/backtest";
import { BOOK_HISTORY_START, loadBook } from "../../lib/books";
import { loadMeta } from "../../lib/contracts";
import { strikeFor, type IndexRow } from "../../lib/matchIndex";
import type { PipelineResult } from "../../lib/pipeline";
import { asOfFor } from "../../lib/prices";
import { CodeLine, compact, pctTxt } from "./shared";

// Stage 1 case study: "a trader who bet everything on M Science every time". Uses the historical Kalshi order
// book at each publication time. All in this tab's memory; the books are public files on this machine.

const usd = (v: number | null | undefined) => (v === null || v === undefined ? "–" : `${v < 0 ? "−" : ""}$${Math.abs(v).toLocaleString("en-US", { maximumFractionDigits: 0 })}`);
const day = (t: number) => new Date(t * 1000).toISOString().slice(0, 10);
const idOf = (path: string) => path.split("/").pop()!;

async function legsFor(ev: IndexRow): Promise<StrikeLeg[]> {
  const legs = await Promise.all(ev.r2Paths.map(async (path, i) => {
    const id = idOf(path);
    const meta = await loadMeta("kalshi", id).catch(() => null);
    const strike = strikeFor(ev, meta?.strike, i);
    if (strike === undefined || strike === null) return null;
    return { marketTicker: id, strike, outcome: meta?.outcome ?? null, book: await loadBook(id) };
  }));
  return legs.filter((l): l is StrikeLeg => l !== null).sort((a, b) => a.strike - b.strike);
}

export function Backtest({ res, excluded }: { res: PipelineResult; excluded: Set<string> }) {
  const [rules, setRules] = useState<Stage1Rules>(DEFAULT_RULES);
  const [pubs, setPubs] = useState<Publication[] | null>(null);
  const [open, setOpen] = useState<number | null>(null);

  useEffect(() => {
    let live = true;
    setPubs(null);
    (async () => {
      const cache = new Map<string, Promise<StrikeLeg[]>>();
      const out: Publication[] = [];
      for (const r of res.rows) {
        if ((r.status !== "scored" && r.status !== "unreported") || !r.row || !r.event || excluded.has(r.key)) continue;
        const ev = r.event;
        if (!cache.has(ev.eventTicker)) cache.set(ev.eventTicker, legsFor(ev));
        out.push({ key: r.key, display: r.keyDisplay, eventTicker: ev.eventTicker, T: asOfFor(r.row), M: r.row.M, A: r.row.A,
          settleTs: ev.settlementTs ?? ev.closeTs, legs: await cache.get(ev.eventTicker)! });
      }
      if (live) setPubs(out);
    })();
    return () => { live = false; };
  }, [res, excluded]);

  const run = useMemo(() => (pubs ? runStage1(pubs, rules) : null), [pubs, rules]);
  const needBooks = useMemo(() => {
    if (!pubs) return [];
    return [...new Set(pubs.filter((p) => p.T >= BOOK_HISTORY_START && p.legs.length && p.legs.every((l) => !l.book)).map((p) => p.eventTicker))].sort();
  }, [pubs]);

  const vd = useMemo(() => (run ? valueAtDecision(run.results) : null), [run]);

  if (!pubs || !run || !vd) return <section className="card card-pad"><h3>Backtest</h3><p className="muted">Loading order books…</p></section>;
  const s = run.summary;
  const set = (patch: Partial<Stage1Rules>) => setRules((r) => ({ ...r, ...patch }));

  return <section className="mt-backtest" aria-labelledby="bt-title">
    <div className="card card-pad">
      <h3 id="bt-title">Backtest: bet everything on M Science</h3>
      <p>Every time M Science published, buy every Kalshi strike its number points to (above the strike: YES, below: NO), cheapest first, from the real order book at that moment. Hold to settlement. Fees included.</p>
      <div className="mt-bt-controls">
        <label>Money per estimate <span className="mt-row"><b>$</b><input className="mt-in" type="number" min={10} step={100} value={rules.budget} onChange={(e) => set({ budget: Math.max(10, +e.target.value || 0) })} /></span></label>
        <label>Only buy between
          <span className="seg">{[[10, 90], [20, 80]].map(([lo, hi]) => <button key={lo} aria-pressed={rules.minPx === lo && rules.maxPx === hi} onClick={() => set({ minPx: lo, maxPx: hi })}>{lo}–{hi}¢</button>)}</span>
        </label>
        <label>Which estimates
          <span className="seg">{(["every", "first", "latest"] as const).map((u) => <button key={u} aria-pressed={rules.use === u} onClick={() => set({ use: u })}>{u === "every" ? "Every one" : u === "first" ? "First per quarter" : "Latest per quarter"}</button>)}</span>
        </label>
      </div>
    </div>

    <div className="mt-kpis">
      <div className="mt-kpi lead"><span>Profit</span><b className={s.pnl > 0 ? "pos" : s.pnl < 0 ? "neg" : ""}>{usd(s.pnl)}</b><small>{s.settled} settled bets · {pctTxt(s.roi)} on {usd(s.cost + s.fees)} spent</small></div>
      <div className="mt-kpi"><span>Bets that made money</span><b>{s.profitable} of {s.settled}</b><small>{s.losing} lost money</small></div>
      <div className="mt-kpi"><span>Contracts that paid $1</span><b>{pctTxt(s.contractHitRate, 0)}</b><small>of every contract bought</small></div>
      <div className="mt-kpi"><span>Fees paid</span><b>{usd(s.fees)}</b><small>Kalshi taker fee</small></div>
    </div>

    <ValueCard vd={vd} />

    <div className="card card-pad">
      <h4 style={{ marginTop: 0 }}>Profit over time</h4>
      <Curve points={run.curve} />
      <p className="muted">Each dot is one bet, placed on its settlement day. The line adds them up.</p>
    </div>

    <div className="card card-pad">
      <h4 style={{ marginTop: 0 }}>Why some estimates were not traded</h4>
      <ul className="mt-skip">
        <li><b>{s.skipped.before_history}</b> before Jan 8 2026 (no order-book history exists before then)</li>
        <li><b>{s.skipped.no_book}</b> order book not pulled yet on this machine</li>
        <li><b>{s.skipped.nothing_in_band}</b> nothing for sale in the {rules.minPx}–{rules.maxPx}¢ band (or the book was over {rules.maxBookAgeHours} h old)</li>
        <li><b>{s.skipped.unsettled}</b> not settled yet</li>
      </ul>
      {needBooks.length > 0 && <>
        <p>Pull the missing books (sends only these public Kalshi event codes to Predexon, needs <code>PREDEXON_API_KEY</code> in <code>.env</code>):</p>
        <CodeLine text={`python scripts/fetch_kalshi_books.py --event ${needBooks.join(" ")}`} />
      </>}
    </div>

    <div className="card card-pad">
      <h4 style={{ marginTop: 0 }}>Every bet</h4>
      <div className="mt-scroll"><table className="mt-table">
        <thead><tr><th>Estimate</th><th>Contract-quarter</th><th className="num">Strikes bought</th><th className="num">Spent</th><th className="num">Paid out</th><th className="num">Profit</th></tr></thead>
        <tbody>{run.results.map((x, i) => <Fragment key={i}>
          <tr className={`click${open === i ? " sel" : ""}`} onClick={() => setOpen(open === i ? null : i)}>
            <td>{day(x.pub.T)}</td><td><code>{x.pub.display}</code></td>
            <td className="num">{x.fills.length ? new Set(x.fills.map((f) => f.strike)).size : <span className="muted">{STATUS_WORD[x.status]}</span>}</td>
            <td className="num">{x.fills.length ? usd(x.cost + x.fees) : "–"}</td>
            <td className="num">{usd(x.payout)}</td>
            <td className={`num ${x.pnl === null ? "" : x.pnl > 0 ? "mt-delta-good" : x.pnl < 0 ? "mt-delta-bad" : ""}`}>{x.pnl === null ? "–" : `${x.pnl > 0 ? "▲ " : x.pnl < 0 ? "▼ " : ""}${usd(x.pnl)}`}</td>
          </tr>
          {open === i && <tr><td colSpan={6}><Legs x={x} /></td></tr>}
        </Fragment>)}</tbody>
      </table></div>
      <p className="muted">Click a row to see each strike: the side bought, the price paid and whether it paid out.</p>
    </div>
  </section>;
}

const cents = (v: number | null, signed = false) => (v === null ? "–" : `${signed && v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toFixed(1)}¢`);

function ValueCard({ vd }: { vd: ReturnType<typeof valueAtDecision> }) {
  const paid = vd.avgMid === null || vd.avgEdge === null ? null : vd.avgMid + vd.avgEdge;
  return <div className="card card-pad mt-value">
    <h4 style={{ marginTop: 0 }}>How much value was there at decision time?</h4>
    {vd.n === 0 ? <p className="muted">No settled decisions with a two-sided order book yet.</p> : <>
      <p>At the moment M Science published, the side its estimate pointed to was priced at <b>{cents(vd.avgMid)}</b> on average (the middle of the best buy and sell offers) and paid out <b>{cents(paid)}</b>: <b className={vd.avgEdge! >= 0 ? "pos" : "neg"}>{cents(vd.avgEdge, true)}</b> of value per $1 contract, before fees. Each decision counts once, however much money was spent on it.</p>
      <div className="mt-kpis">
        <div className="mt-kpi"><span>Decisions</span><b>{vd.n}</b><small>{vd.noMid} skipped: no buy or no sell offer in the book</small></div>
        <div className="mt-kpi"><span>Average value</span><b className={vd.avgEdge! >= 0 ? "pos" : "neg"}>{cents(vd.avgEdge, true)}</b><small>average of (payout − price)</small></div>
        <div className="mt-kpi"><span>Median value</span><b>{cents(vd.medianEdge, true)}</b><small>the typical decision</small></div>
        <div className="mt-kpi"><span>Decisions with value</span><b>{pctTxt(vd.positiveShare, 0)}</b><small>payout above the price</small></div>
        <div className="mt-kpi"><span>Average price</span><b>{cents(vd.avgMid)}</b><small>middle of the book, side bought</small></div>
      </div>
      <table className="mt-table"><thead><tr><th>Side</th><th className="num">Decisions</th><th className="num">Average price</th><th className="num">Average value</th></tr></thead>
        <tbody>{([["YES", vd.yes], ["NO", vd.no]] as const).map(([k, e]) => <tr key={k}><td>{k}</td><td className="num">{e.n}</td><td className="num">{cents(e.avgMid)}</td><td className="num">{cents(e.avgEdge, true)}</td></tr>)}</tbody></table>
      <p className="muted">Contrast, after real fills and fees: the trades above actually made <b>{cents(vd.capturedPerContract, true)}</b> per contract bought (profit ÷ contracts). Fills pay the asking price, not the middle, and fees come off.</p>
      <p className="muted">A decision is a strike where the rules would buy: the estimate is not equal to the strike, a book at most {DEFAULT_RULES.maxBookAgeHours} h old exists, something is for sale inside the price band, and the strike has settled.</p>
      <span className="mt-eq">price = (best YES bid + best YES ask) ÷ 2, for NO: 100 − that{"\n"}payout = 100¢ if the side bought won, else 0¢{"\n"}value = payout − price (average, median, share above 0 over all decisions)</span>
    </>}
  </div>;
}

const STATUS_WORD: Record<PubResult["status"], string> = { traded: "", before_history: "before Jan 2026", no_book: "no book", nothing_in_band: "nothing in band", unsettled: "not settled" };

function Legs({ x }: { x: PubResult }) {
  return <div className="mt-legs">
    <p className="muted">M Science said <b>{compact(x.pub.M, 6)}</b>{x.pub.A !== null && <> · reported <b>{compact(x.pub.A, 6)}</b></>}</p>
    <table className="mt-table"><thead><tr><th>Strike</th><th>Bought</th><th className="num">Cheapest ask</th><th className="num">Contracts</th><th className="num">Avg price</th><th className="num">Spent incl. fee</th><th>Paid?</th><th>Note</th></tr></thead>
      <tbody>{x.legs.map((l) => <tr key={l.marketTicker}>
        <td className="num">above {compact(l.strike, 6)}</td>
        <td>{l.side ?? "–"}</td>
        <td className="num">{l.bestAsk === null ? "–" : `${l.bestAsk}¢`}</td>
        <td className="num">{l.contracts || "–"}</td>
        <td className="num">{l.contracts ? `${((l.cost / l.contracts) * 100).toFixed(1)}¢` : "–"}</td>
        <td className="num">{l.contracts ? `$${(l.cost + l.fee).toFixed(2)}` : "–"}</td>
        <td>{l.won === null ? "–" : l.won ? "✓ yes" : "✕ no"}{l.resultFrom === "reported" && <small className="mt-sub">from reported number</small>}</td>
        <td className="muted">{l.note ?? ""}{l.bookAgeHours !== null && ` book ${l.bookAgeHours.toFixed(1)} h old`}</td>
      </tr>)}</tbody></table>
  </div>;
}

function Curve({ points }: { points: CurvePoint[] }) {
  const [hover, setHover] = useState<number | null>(null);
  if (!points.length) return <p className="muted">No settled bets yet.</p>;
  const W = 900, H = 240, L = 56, R = 12, T = 12, B = 26;
  const t0 = points[0].t, t1 = Math.max(points.at(-1)!.t, t0 + 86400);
  const ys = [0, ...points.flatMap((p) => [p.cum, p.pnl])];
  const lo = Math.min(...ys), hi = Math.max(...ys), pad = (hi - lo || 1) * 0.08;
  const x = (t: number) => L + ((t - t0) / (t1 - t0)) * (W - L - R);
  const y = (v: number) => T + ((hi + pad - v) / (hi - lo + 2 * pad)) * (H - T - B);
  let d = `M${x(t0)},${y(0)}`;
  for (const p of points) d += `H${x(p.t)}V${y(p.cum)}`;
  const ticks = [lo, 0, hi].filter((v, i, a) => a.indexOf(v) === i);
  const h = hover === null ? null : points[hover];
  return <div className="mt-curve">
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Cumulative profit by settlement date">
      {ticks.map((v) => <g key={v}><line x1={L} x2={W - R} y1={y(v)} y2={y(v)} className={v === 0 ? "zero" : "grid"} /><text x={L - 6} y={y(v) + 4} textAnchor="end">{usd(v)}</text></g>)}
      <text x={L} y={H - 6}>{day(t0)}</text><text x={W - R} y={H - 6} textAnchor="end">{day(t1)}</text>
      <path d={d} className="cum" />
      {points.map((p, i) => <g key={i} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
        {p.pnl >= 0 ? <circle cx={x(p.t)} cy={y(p.pnl)} r={4} className="win" /> : <path d={`M${x(p.t) - 4},${y(p.pnl) - 4}l8,8m0,-8l-8,8`} className="loss" />}
        <title>{`${p.label}\n${day(p.t)}: ${usd(p.pnl)} (total ${usd(p.cum)})`}</title>
      </g>)}
    </svg>
    <div className="mt-curve-legend">
      <span><svg width="16" height="10" aria-hidden><line x1="0" x2="16" y1="5" y2="5" className="cum" /></svg>Total profit so far</span>
      <span><svg width="10" height="10" aria-hidden><circle cx="5" cy="5" r="4" className="win" /></svg>Bet made money</span>
      <span><svg width="10" height="10" aria-hidden><path d="M1,1l8,8m0,-8l-8,8" className="loss" /></svg>Bet lost money</span>
      {h && <span className="mt-curve-hover"><b>{h.label}</b> · {day(h.t)} · {usd(h.pnl)} · total {usd(h.cum)}</span>}
    </div>
  </div>;
}
