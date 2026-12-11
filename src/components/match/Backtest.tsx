import { Fragment, useEffect, useMemo, useState } from "react";
import { backtestBreakdowns, DEFAULT_RULES, PUB_STATUS_LABEL, runStage1, type GroupPnl, valueAtDecision, type CurvePoint, type Publication, type PubResult, type Stage1Rules } from "../../lib/backtest";
import type { PipelineResult } from "../../lib/pipeline";
import { loadPublications } from "../../lib/publications";
import { CodeLine, compact, pctTxt } from "./shared";

const usd = (v: number | null) => (v === null ? "–" : `${v < 0 ? "−" : ""}$${Math.abs(v).toLocaleString("en-US", { maximumFractionDigits: 2 })}`);
const day = (t: number) => new Date(t * 1000).toISOString().slice(0, 10);

export function Backtest({ res, excluded }: { res: PipelineResult; excluded: Set<string> }) {
  const [rules, setRules] = useState<Stage1Rules>(DEFAULT_RULES);
  const [budgetInput, setBudgetInput] = useState(String(DEFAULT_RULES.budget));
  const [pubs, setPubs] = useState<Publication[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [open, setOpen] = useState<number | null>(null);

  useEffect(() => {
    let live = true;
    setPubs(null); setOpen(null); setLoadFailed(false);
    void loadPublications(res, excluded).then((out) => { if (live) setPubs(out); })
      .catch(() => { if (live) setLoadFailed(true); });
    return () => { live = false; };
  }, [res, excluded]);

  const run = useMemo(() => (pubs ? runStage1(pubs, rules) : null), [pubs, rules]);
  const needBooks = useMemo(() => {
    return [...new Set(run?.results.filter(({ pub, status }) => status === "no_book" && pub.legs.length && pub.legs.every((l) => !l.book))
      .map(({ pub }) => pub.eventTicker))].sort();
  }, [run]);

  const vd = useMemo(() => (run ? valueAtDecision(run.results) : null), [run]);
  // Average cumulative ladder volume at the estimate times, per quarter: the same number the accuracy volume thirds use.
  const volumeByKey = useMemo(() => {
    const sums = new Map<string, { t: number; n: number }>();
    for (const r of res.rows) if (r.k && Number.isFinite(r.k.volume)) { const v = sums.get(r.key) ?? { t: 0, n: 0 }; v.t += r.k.volume; v.n++; sums.set(r.key, v); }
    return new Map([...sums].map(([k, v]) => [k, v.t / v.n]));
  }, [res]);
  const split = useMemo(() => (run ? backtestBreakdowns(run.results, volumeByKey) : null), [run, volumeByKey]);

  if (!run || !vd) return <section className="card card-pad"><h3>Backtest</h3><p className="muted" role="status">
    {loadFailed ? "The local order-book data could not be loaded." : "Loading local order books…"}
  </p></section>;
  const s = run.summary;
  const set = (patch: Partial<Stage1Rules>) => setRules((r) => ({ ...r, ...patch }));
  const isDefault = rules.budget === DEFAULT_RULES.budget && rules.minPx === DEFAULT_RULES.minPx
    && rules.maxPx === DEFAULT_RULES.maxPx && rules.use === DEFAULT_RULES.use;
  const skipCounts = Object.entries(s.skipped) as [keyof typeof s.skipped, number][];

  return <section className="mt-backtest" aria-labelledby="bt-title">
    <div className="card card-pad">
      <h3 id="bt-title">Backtest of the M Science trading rule</h3>
      <p>The agreed default simulates every eligible publication with a fresh {usd(DEFAULT_RULES.budget)} budget, exclusive {DEFAULT_RULES.minPx}–{DEFAULT_RULES.maxPx}¢ price limits, a {DEFAULT_RULES.maxBookAgeHours}-hour order-book limit, and the {pctTxt(DEFAULT_RULES.feeRate, 0)} taker-fee multiplier.</p>
      <p>A strike is the threshold named in a Kalshi contract. Buy YES when the published forecast exceeds it and NO when the forecast falls below it. Skip ties. Use the latest eligible snapshot, buy the cheapest offers first, and hold through resolution.</p>
      <h4>Settings</h4>
      <p className="muted">{isDefault ? "Showing the agreed default." : "Showing an alternative to the agreed default."} Change the budget, price limits, or publication timing to see how the simulation changes.</p>
      <div className="mt-bt-controls">
        <label>Budget per publication in dollars
          <input className="mt-in" type="number" min={10} step="0.01" value={budgetInput} onChange={(e) => {
            const { value, valueAsNumber, validity } = e.currentTarget;
            setBudgetInput(value);
            if (validity.valid && Number.isFinite(valueAsNumber)) set({ budget: valueAsNumber });
          }} onBlur={() => setBudgetInput(String(rules.budget))} />
        </label>
        <div role="group" aria-labelledby="bt-band">
          <div id="bt-band" className="muted">Exclusive price limits</div>
          <span className="seg">{[[DEFAULT_RULES.minPx, DEFAULT_RULES.maxPx], [20, 80]].map(([lo, hi]) => <button type="button" key={lo} aria-pressed={rules.minPx === lo && rules.maxPx === hi} onClick={() => set({ minPx: lo, maxPx: hi })}>{lo}–{hi}¢</button>)}</span>
        </div>
        <div role="group" aria-labelledby="bt-publications">
          <div id="bt-publications" className="muted">Eligible publications</div>
          <span className="seg">{(["every", "first", "latest"] as const).map((u) => <button type="button" key={u} aria-pressed={rules.use === u} onClick={() => set({ use: u })}>{u === "every" ? "Every publication" : u === "first" ? "First per contract-quarter" : "Latest per contract-quarter"}</button>)}</span>
        </div>
      </div>
    </div>

    {s.assumedTime > 0 && <div className="mt-warn" role="note">
      <b>{s.assumedTime} of {s.selected} estimates have only a date, no time.</b> They trade at 11:59 p.m. New York time on that date: the latest possible time, so the simulation never trades before M Science published. If M Science published earlier in the day, the real prices could have been better or worse. A study-format CSV with real times (<code>estimate_ts</code>, e.g. <code>2026-04-06 14:30</code>) removes this assumption.
    </div>}

    <div className="mt-kpis">
      <div className="mt-kpi lead"><span>Simulated net profit</span><b className={s.pnl > 0 ? "pos" : s.pnl < 0 ? "neg" : ""}>{usd(s.settled ? s.pnl : null)}</b><small>{s.settled} estimates with resolved fills{s.settled > 0 && ` · ${pctTxt(s.roi)} return on ${usd(s.cost + s.fees)} spent`}</small></div>
      <div className="mt-kpi"><span>Profitable publications</span><b>{s.settled ? `${s.profitable} of ${s.settled}` : "–"}</b><small>{s.losing} lost money</small></div>
      <div className="mt-kpi"><span>Contracts that paid $1</span><b>{pctTxt(s.contractHitRate, 0)}</b><small>among publications with fully resolved fills</small></div>
      <div className="mt-kpi"><span>Simulated fees</span><b>{usd(s.settled ? s.fees : null)}</b><small>for publications with fully resolved fills</small></div>
    </div>

    <ValueCard vd={vd} rules={rules} />

    {split && s.settled > 0 && <div className="card card-pad">
      <h4 style={{ marginTop: 0 }}>Profit by timing and by contract volume</h4>
      <p className="muted">The same settled trades as above, split the way the Results tab splits accuracy. The error base does not change the backtest: trades only compare the forecast with each strike, so there is no error-base split.</p>
      <div className="mt-two">
        <div><h4>By timing</h4><PnlTable rows={split.timing} />
          <p className="muted">Days from the trade time to midnight UTC on the report day. Trades less than 1 day or more than 90 days out are left out of this table.</p></div>
        <div><h4>By how much the contract traded</h4><PnlTable rows={split.volume.map((g) => ({ ...g, sub: g.range ? `${compact(g.range[0], 1)}–${compact(g.range[1], 1)} contracts` : undefined }))} />
          <p className="muted">Quarters that traded, ranked by average cumulative trading volume at their estimate times and cut into equal thirds.{split.noVolume > 0 && ` ${split.noVolume} trades without a volume reading are left out.`}</p></div>
      </div>
    </div>}

    <div className="card card-pad">
      <h4 style={{ marginTop: 0 }}>Simulated profit by settlement day</h4>
      <Curve points={run.curve} />
      {run.curve.length > 0 && <p className="muted">Each marker shows the net profit for one publication on its settlement day. The line adds those profits.</p>}
      {s.settled > run.curve.length && <p className="muted">{s.settled - run.curve.length} publications with known outcomes and missing settlement dates contribute to the profit total only.</p>}
    </div>

    <div className="card card-pad">
      <h4 style={{ marginTop: 0 }}>Publication coverage</h4>
      <p aria-live="polite">{s.publications} linked · {s.eligible} eligible · {s.selected} selected · {s.traded} with simulated fills · {s.settled} with resolved fills</p>
      <p className="muted">Eligibility requires a publication time, an above-threshold ladder, and a time within order-book history (from Jan 8, 2026). An estimate with only a date uses 11:59 p.m. New York time that day. A clock time marked unverified is not eligible. When a public report day is known, the estimate must precede 00:00 UTC on that day. First and latest select among eligible publications before checking each snapshot for fills.</p>
      <ul className="mt-skip">
        {skipCounts.map(([status, count]) => <li key={status}><b>{count}</b> · {PUB_STATUS_LABEL[status]}</li>)}
      </ul>
      {needBooks.length > 0 && <>
        <p>Pull the missing books (sends only these public Kalshi event codes to Predexon, needs <code>PREDEXON_API_KEY</code> in <code>.env</code>):</p>
        <CodeLine text={`python scripts/fetch_kalshi_books.py --event ${needBooks.join(" ")}`} />
      </>}
    </div>

    <div className="card card-pad">
      <h4 style={{ marginTop: 0 }}>Linked publications</h4>
      {run.results.length === 0 ? <p className="muted">There are no linked publications in this analysis.</p> : <div className="mt-scroll"><table className="mt-table">
        <thead><tr><th>Publication date or time</th><th>Contract-quarter</th><th>Status</th><th className="num">Strikes bought</th><th className="num">Spent incl. fees</th><th className="num">Payout</th><th className="num">Net profit</th></tr></thead>
        <tbody>{run.results.map((x) => <Fragment key={x.pub.line}>
          <tr className={open === x.pub.line ? "sel" : undefined}>
            <td>{publicationDate(x.pub)}</td>
            <td>{x.legs.length ? <button type="button" className="btn" aria-expanded={open === x.pub.line}
              aria-label={`${open === x.pub.line ? "Hide" : "Show"} strike details for ${x.pub.display}, ${publicationDate(x.pub)}`}
              onClick={() => setOpen(open === x.pub.line ? null : x.pub.line)}><code>{x.pub.display}</code></button> : <code>{x.pub.display}</code>}</td>
            <td>{PUB_STATUS_LABEL[x.status]}</td>
            <td className="num">{x.fills.length ? new Set(x.fills.map((f) => f.marketTicker)).size : "–"}</td>
            <td className="num">{x.fills.length ? usd(x.cost + x.fees) : "–"}</td>
            <td className="num">{usd(x.payout)}</td>
            <td className={`num ${x.pnl === null ? "" : x.pnl > 0 ? "mt-delta-good" : x.pnl < 0 ? "mt-delta-bad" : ""}`}>{x.pnl === null ? "–" : `${x.pnl > 0 ? "▲ " : x.pnl < 0 ? "▼ " : ""}${usd(x.pnl)}`}</td>
          </tr>
          {open === x.pub.line && x.legs.length > 0 && <tr><td colSpan={7}><Legs x={x} /></td></tr>}
        </Fragment>)}</tbody>
      </table></div>}
    </div>
  </section>;
}

const cents = (v: number | null, signed = false) => (v === null ? "–" : `${signed && v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toFixed(1)}¢`);
const publicationDate = (p: Publication) => p.timeAssumed ? `${p.date} (date only, traded 11:59 p.m. ET)`
  : p.T === null || !p.sourceTimeReliable || !Number.isFinite(p.T) ? p.date : `${new Date(p.T * 1000).toISOString().slice(0, 19).replace("T", " ")} UTC`;

function ValueCard({ vd, rules }: { vd: ReturnType<typeof valueAtDecision>; rules: Stage1Rules }) {
  const paid = vd.avgMid === null || vd.avgEdge === null ? null : vd.avgMid + vd.avgEdge;
  return <div className="card card-pad mt-value">
    <h4 style={{ marginTop: 0 }}>How much value was there at decision time?</h4>
    <p className="muted">Price is the midpoint of the best bid and ask for the indicated side. Payout is 100¢ if the side wins and 0¢ otherwise. Value is payout minus price, in cents per $1 contract before fees.</p>
    {vd.n === 0 ? <p className="muted">No decisions with a known outcome and a two-sided book. {vd.noMid} eligible decisions lacked a bid or ask.</p> : <>
      <p>The indicated side had an average midpoint of <b>{cents(vd.avgMid)}</b> and an average payout of <b>{cents(paid)}</b>, for an average value of <b className={vd.avgEdge! >= 0 ? "pos" : "neg"}>{cents(vd.avgEdge, true)}</b>.</p>
      <div className="mt-kpis">
        <div className="mt-kpi"><span>Decisions</span><b>{vd.n}</b><small>{vd.noMid} skipped: no buy or no sell offer in the book</small></div>
        <div className="mt-kpi"><span>Average value</span><b className={vd.avgEdge! >= 0 ? "pos" : "neg"}>{cents(vd.avgEdge, true)}</b><small>average of (payout − price)</small></div>
        <div className="mt-kpi"><span>Median value</span><b>{cents(vd.medianEdge, true)}</b><small>the typical decision</small></div>
        <div className="mt-kpi"><span>Decisions with value</span><b>{pctTxt(vd.positiveShare, 0)}</b><small>payout above the price</small></div>
        <div className="mt-kpi"><span>Average price</span><b>{cents(vd.avgMid)}</b><small>midpoint for the indicated side</small></div>
      </div>
      <table className="mt-table"><thead><tr><th>Side</th><th className="num">Decisions</th><th className="num">Average price</th><th className="num">Average value</th></tr></thead>
        <tbody>{([["YES", vd.yes], ["NO", vd.no]] as const).map(([k, e]) => <tr key={k}><td>{k}</td><td className="num">{e.n}</td><td className="num">{cents(e.avgMid)}</td><td className="num">{cents(e.avgEdge, true)}</td></tr>)}</tbody></table>
    </>}
    {vd.capturedPerContract !== null && <p>Simulated net profit after fills at the ask and fees was <b>{cents(vd.capturedPerContract, true)}</b> per resolved contract.</p>}
    <p className="muted">Each decision counts once. It requires an indicated side, a snapshot at most {rules.maxBookAgeHours} hours old, an available contract strictly inside {rules.minPx}–{rules.maxPx}¢, and a known outcome. It counts even when the budget does not reach that offer.</p>
  </div>;
}

function Legs({ x }: { x: PubResult }) {
  return <div className="mt-legs">
    <p className="muted">M Science said <b>{compact(x.pub.M, 6)}</b>{x.pub.A !== null && <> · reported <b>{compact(x.pub.A, 6)}</b></>}</p>
    <table className="mt-table"><thead><tr><th>Strike</th><th>Indicated side</th><th className="num">Cheapest ask</th><th className="num">Simulated contracts</th><th className="num">Avg fill price</th><th className="num">Spent incl. fee</th><th>Paid?</th><th>Note</th></tr></thead>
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
  if (!points.length) return <p className="muted">No resolved fills with settlement dates to plot.</p>;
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
    <svg viewBox={`0 0 ${W} ${H}`} role="group" aria-label="Cumulative simulated profit by settlement date">
      {ticks.map((v) => <g key={v}><line x1={L} x2={W - R} y1={y(v)} y2={y(v)} className={v === 0 ? "zero" : "grid"} /><text x={L - 6} y={y(v) + 4} textAnchor="end">{usd(v)}</text></g>)}
      <text x={L} y={H - 6}>{day(t0)}</text><text x={W - R} y={H - 6} textAnchor="end">{day(t1)}</text>
      <path d={d} className="cum" />
      {points.map((p, i) => <g key={i} tabIndex={0} aria-label={`${p.label}, ${day(p.t)}, ${usd(p.pnl)} profit, ${usd(p.cum)} cumulative`}
        onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)} onFocus={() => setHover(i)} onBlur={() => setHover(null)}>
        {p.pnl > 0 ? <circle cx={x(p.t)} cy={y(p.pnl)} r={4} className="win" /> : p.pnl < 0
          ? <path d={`M${x(p.t) - 4},${y(p.pnl) - 4}l8,8m0,-8l-8,8`} className="loss" />
          : <rect x={x(p.t) - 3} y={y(0) - 3} width={6} height={6} className="even" />}
        <title>{`${p.label}\n${day(p.t)} · ${usd(p.pnl)} (total ${usd(p.cum)})`}</title>
      </g>)}
    </svg>
    <div className="mt-curve-legend">
      <span><svg width="16" height="10" aria-hidden><line x1="0" x2="16" y1="5" y2="5" className="cum" /></svg>Total profit so far</span>
      <span><svg width="10" height="10" aria-hidden><circle cx="5" cy="5" r="4" className="win" /></svg>Profit</span>
      <span><svg width="10" height="10" aria-hidden><path d="M1,1l8,8m0,-8l-8,8" className="loss" /></svg>Loss</span>
      <span><svg width="10" height="10" aria-hidden><rect x="2" y="2" width="6" height="6" className="even" /></svg>Break-even</span>
      {h && <span className="mt-curve-hover"><b>{h.label}</b> · {day(h.t)} · {usd(h.pnl)} · total {usd(h.cum)}</span>}
    </div>
  </div>;
}

function PnlTable({ rows }: { rows: (GroupPnl & { sub?: string })[] }) {
  return <div className="mt-scroll"><table className="mt-table">
    <thead><tr><th scope="col">Group</th><th scope="col" className="num">Quarters</th><th scope="col" className="num">Trades</th><th scope="col" className="num">Made money</th><th scope="col" className="num">Net profit</th><th scope="col" className="num">Spent</th><th scope="col" className="num">Return</th></tr></thead>
    <tbody>{rows.map((g) => <tr key={g.id}>
      <td>{g.label}{g.sub && <small className="mt-sub">{g.sub}</small>}</td>
      <td className="num">{g.quarters}</td><td className="num">{g.trades}</td>
      <td className="num">{g.trades ? `${g.profitable} of ${g.trades}` : "–"}</td>
      <td className={`num ${g.pnl > 0 ? "mt-delta-good" : g.pnl < 0 ? "mt-delta-bad" : ""}`}>{g.trades ? usd(g.pnl) : "–"}</td>
      <td className="num">{g.trades ? usd(g.spent) : "–"}</td><td className="num">{pctTxt(g.roi)}</td>
    </tr>)}</tbody></table></div>;
}
