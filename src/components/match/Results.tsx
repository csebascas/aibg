import { useMemo, useRef, useState } from "react";
import { HINT_BELOW, runMkTests, type GroupResult, type MkInput, type Resid, type SideTests } from "../../lib/mkTests";
import type { PipelineResult } from "../../lib/pipeline";
import { niceTicks, useWidth } from "../ContractChart";
import { pTxt, pctTxt } from "./shared";

export type Split = "all" | "T1" | "T2" | "high";
const SPLITS: { id: Split; label: string }[] = [{ id: "all", label: "All" }, { id: "T1", label: "T1" }, { id: "T2", label: "T2" }, { id: "high", label: "High-volume only" }];
export type KMethod = "median" | "pdf";
const METHODS: { id: KMethod; label: string }[] = [{ id: "median", label: "50% threshold" }, { id: "pdf", label: "Distribution mean" }];

const inSplit = (r: Resid, s: Split) => s === "all" || (s === "high" ? r.vol === "HIGH_VOL" : r.tier === s);
const groupOf = (groups: GroupResult[], s: Split) =>
  groups.find((g) => (s === "high" ? g.tier === "all" && g.vol === "HIGH_VOL" : g.tier === (s === "all" ? "all" : s) && g.vol === "all"));

export function Results({ res, split, onSplit, onTrace, onDrill, traceKey, method, onMethod }: {
  res: PipelineResult; split: Split; onSplit: (s: Split) => void; onTrace: (key: string) => void; onDrill: (key: string) => void; traceKey: string;
  method: KMethod; onMethod: (method: KMethod) => void;
}) {
  const [numbers, setNumbers] = useState(false);
  const inputs = useMemo<MkInput[]>(() => method === "pdf" ? res.inputs : res.rows.flatMap((r) =>
    r.input && r.k ? [{ ...r.input, K: r.k.KMedianInterp }] : []), [method, res]);
  const tests = useMemo(() => method === "pdf" ? res.tests : runMkTests(inputs), [inputs, method, res]);
  const rows = useMemo(() => tests.rows.filter((r) => inSplit(r, split)), [split, tests]);
  const disp = useMemo(() => new Map(res.rows.map((r) => [r.key, r.keyDisplay])), [res]);
  const g = groupOf(tests.groups, split);
  const n = rows.length;

  return (
    <div className="card card-pad mt-sec" id="mt-results">
      <h3>3. Which forecast was more accurate?</h3>
      <p>Each dot is one reported outcome. The model compares the two forecasts on that exact same outcome.</p>
      <div className="mt-row" role="group" aria-label="Split rows">
        <span className="muted">Market forecast:</span>
        <span className="seg">{METHODS.map((m) => <button key={m.id} aria-pressed={method === m.id} onClick={() => onMethod(m.id)}>{m.label}</button>)}</span>
        <span className="muted">Group:</span>
        <span className="seg">{SPLITS.map((s) => <button key={s.id} aria-pressed={split === s.id} onClick={() => onSplit(s.id)}>{s.label}</button>)}</span>
        <span className="muted">{n} {n === 1 ? "contract" : "contracts"} · {tests.updates.length} estimate updates</span>
      </div>
      {n < HINT_BELOW && <p className="mt-warn" style={{ marginTop: 8 }}><b>Only {n} reports: a hint, not a result.</b> Below {HINT_BELOW} the answers can flip with one more row.</p>}
      <p className="muted" style={{ marginTop: 6 }}>{method === "median" ? "50% threshold uses the point where the cleaned Kalshi ladder crosses 50%." : "Distribution mean uses the mean of Kalshi’s reconstructed probability curve."}</p>
      {tests.excluded.length > 0 && <p className="muted" style={{ marginTop: 6 }}>{tests.excluded.length} {tests.excluded.length === 1 ? "row" : "rows"} could not be compared (for example a reported number of 0). They are listed in the audit log.</p>}

      {g && n > 0 && <ErrorDifferenceModel s={g.m} rows={rows} disp={disp} onPick={(k) => { onTrace(k); onDrill(k); }} />}

      {n === 0 ? <div className="empty">No scored reports in this group yet.</div> : (
        <details className="mt-how mt-detail-list">
          <summary><b>View individual reports and forecast values</b></summary>
          <div className="mt-two" style={{ marginTop: 10 }}>
          <div>
            <h4>Contract-level averages</h4>
            <div className="mt-scroll">
              <table className="mt-table">
                <thead><tr><th>Contract</th><th className="num">Updates</th><th>Tier</th><th className="num">Avg miss: K</th><th className="num">Avg miss: M</th><th className="num">M error − K error</th><th>Closer</th></tr></thead>
                <tbody>
                  {rows.map((r) => {
                    return (
                      <tr key={r.matchKey} className={`click${r.matchKey === traceKey ? " sel" : ""}`} onClick={() => { onTrace(r.matchKey); onDrill(r.matchKey); }} title="Click to open the contract and trace">
                        <td><code>{disp.get(r.matchKey) ?? r.matchKey}</code></td>
                        <td className="num">{r.updates}</td><td>{r.tier}</td>
                        <td className="num">{pctTxt(r.absErrK)}</td><td className="num">{pctTxt(r.absErrM)}</td>
                        <td className={`num ${r.mMinusK < 0 ? "mt-delta-good" : r.mMinusK > 0 ? "mt-delta-bad" : ""}`}>{pctTxt(r.mMinusK)}</td>
                        <td>{r.d > 0 ? "◆ MScience" : r.d < 0 ? "● Market" : "= Same"}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <p className="muted" style={{ marginTop: 4 }}>Each row averages every timestamped MScience/Kalshi comparison for that contract. Miss = absolute distance from the reported number, as a share of it.</p>
          </div>
          <div>
            <h4>Misses side by side</h4>
            <Dumbbell rows={rows} disp={disp} onPick={(k) => { onTrace(k); onDrill(k); }} />
          </div>
          </div>
        </details>
      )}

      {g && n > 0 && (
          <details className="mt-how"><summary><b>How the significance test works</b></summary>
          <div>
          <h4 style={{ marginTop: 10 }}>Supporting checks</h4>
          <SideSentences title="MScience against the market" s={g.m} />
          <SideSentences title="Consensus against the market" s={g.c} />
          {method === "pdf" && g.medianAbsZ !== null && <p className="mt-sent">The market&rsquo;s own spread: the reported number landed a typical <b>{g.medianAbsZ.toFixed(2)}</b> spreads from its middle guess.</p>}
          <button className="btn" aria-expanded={numbers} onClick={() => setNumbers(!numbers)}>{numbers ? "Hide numbers" : "Show numbers"}</button>
          {numbers && <NumbersTable g={g} />}
          </div>
          </details>
      )}
    </div>
  );
}

/** The primary model, stated in the direction users naturally ask for: MScience error minus Kalshi error. */
function ErrorDifferenceModel({ s, rows, disp, onPick }: { s: SideTests; rows: Resid[]; disp: Map<string, string>; onPick: (key: string) => void }) {
  const p = s.paired.p;
  if (s.paired.tooFew || s.paired.meanD === null || s.paired.ci === null || p === null) {
    return <div className="mt-error-model"><h4>Error-difference model</h4><p>There are not yet enough paired reported values to estimate MScience error − Kalshi error.</p></div>;
  }
  // mkTests internally stores Kalshi minus MScience so positive means MScience wins.
  // Negate and reverse the interval to expose the requested MScience minus Kalshi model.
  const delta = -s.paired.meanD;
  const ci: [number, number] = [-s.paired.ci[1], -s.paired.ci[0]];
  const significant = p < 0.05;
  const winner = delta < 0 ? "MScience had the lower error" : delta > 0 ? "Kalshi had the lower error" : "They had the same average error";
  const evidence = significant ? "The difference is statistically significant at the 5% level." : "The data do not establish a statistically significant difference at the 5% level.";
  return (
    <section className="mt-error-model" aria-labelledby="error-model-title">
      <h4 id="error-model-title">Average contract-level error difference</h4>
      <div className="mt-callout-row">
        <div className="mt-big-callout"><b className={delta < 0 ? "mt-delta-good" : delta > 0 ? "mt-delta-bad" : ""}>{pctTxt(delta)}</b><span>MScience error − Kalshi error</span></div>
        <div className="mt-n-callout" aria-label={`Sample size: ${s.n} contract-quarters`}><span>N</span><b>{s.n}</b><small>contract-quarters</small></div>
      </div>
      <p className="mt-sent">Across <b>{s.n}</b> contracts. Negative means MScience was closer; positive means Kalshi was closer. Each contract contributes once, after averaging all of its timestamped estimate updates.</p>
      <p className="muted">Formula: <code>|MScience − reported| / |reported| − |Kalshi − reported| / |reported|</code>.</p>
      <ErrorDifferencePlot rows={rows} disp={disp} mean={delta} ci={ci} onPick={onPick} />
      <div className="mt-model-grid">
        <div><span>95% confidence interval</span><b>{pctTxt(ci[0])} to {pctTxt(ci[1])}</b></div>
        <div><span>Paired-test p-value</span><b>{pTxt(p)}</b></div>
        <div><span>Decision at α = 0.05</span><b>{significant ? "Reject H₀" : "Do not reject H₀"}</b></div>
      </div>
      <div className="mt-hypothesis">
        <b>Paired hypothesis test</b>
        <span><i>H</i><sub>0</sub>: E[<i>d</i>] = 0</span>
        <span><i>H</i><sub>A</sub>: E[<i>d</i>] ≠ 0</span>
        <p>For each contract-quarter, <i>d</i> = average MScience absolute percent error − average Kalshi absolute percent error across all estimate timestamps. Two-sided paired t-test{ s.paired.t !== null && s.paired.df !== null ? `: t(${s.paired.df}) = ${s.paired.t.toFixed(2)}.` : "."}</p>
      </div>
      <p className="muted">{winner}. {evidence}{s.paired.hint ? ` Only ${s.n} contracts are available, so treat this as directional evidence rather than a durable finding.` : ""} Each point first averages all same-contract MScience/Kalshi comparisons made at their respective timestamps.</p>
    </section>
  );
}

/** Horizontal dot plot of the paired error differences, with the paired-test estimate and its confidence interval. */
function ErrorDifferencePlot({ rows, disp, mean, ci, onPick }: {
  rows: Resid[]; disp: Map<string, string>; mean: number; ci: [number, number]; onPick: (key: string) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const w = useWidth(ref);
  const points = [...rows].sort((a, b) => a.mMinusK - b.mMinusK);
  const extent = Math.max(0.02, ...points.map((r) => Math.abs(r.mMinusK)), Math.abs(ci[0]), Math.abs(ci[1])) * 1.15;
  const pad = { l: 36, r: 22, t: 22, b: 38 }, h = 190, pw = Math.max(80, w - pad.l - pad.r);
  const x = (v: number) => pad.l + ((v + extent) / (2 * extent)) * pw;
  const ticks = niceTicks(-extent, extent, Math.max(3, Math.round(pw / 100)));
  return (
    <figure className="mt-difference-plot" ref={ref}>
      {w > 0 && <svg width={w} height={h} role="img" aria-label={`Dot plot of ${points.length} MScience error minus Kalshi error differences. The mean is ${pctTxt(mean)} and the 95 percent confidence interval is ${pctTxt(ci[0])} to ${pctTxt(ci[1])}.`}>
        {ticks.map((t) => <g key={t}><line x1={x(t)} x2={x(t)} y1={pad.t} y2={h - pad.b} stroke={t === 0 ? "var(--ink)" : "var(--grid)"} strokeWidth={t === 0 ? 1.5 : 1} /><text x={x(t)} y={h - 14} textAnchor="middle" fontSize={11} fill="var(--muted)">{Math.round(t * 100)}%</text></g>)}
        <line x1={x(ci[0])} x2={x(ci[1])} y1={36} y2={36} stroke="var(--ink)" strokeWidth={4} strokeLinecap="round" />
        <line x1={x(ci[0])} x2={x(ci[0])} y1={29} y2={43} stroke="var(--ink)" strokeWidth={2} /><line x1={x(ci[1])} x2={x(ci[1])} y1={29} y2={43} stroke="var(--ink)" strokeWidth={2} />
        <path d={`M${x(mean)},28 l6,8 l-6,8 l-6,-8 z`} fill="var(--client)" /><text x={x(mean)} y={20} textAnchor="middle" fontSize={11} fill="var(--ink)">mean</text>
        {points.map((r, i) => {
          const y = 70 + ((i * 37) % 82);
          const mWins = r.mMinusK < 0;
          return <g key={r.matchKey} onClick={() => onPick(r.matchKey)} style={{ cursor: "pointer" }}><title>{disp.get(r.matchKey) ?? r.matchKey}: MScience error − Kalshi error {pctTxt(r.mMinusK)}. Click to inspect.</title><circle cx={x(r.mMinusK)} cy={y} r={5.5} fill={mWins ? "var(--client)" : r.mMinusK > 0 ? "var(--kalshi)" : "var(--plain)"} stroke="var(--surface)" strokeWidth={1.5} /></g>;
        })}
        <text x={pad.l} y={h - 2} textAnchor="start" fontSize={11} fill="var(--client)">MScience closer</text><text x={w - pad.r} y={h - 2} textAnchor="end" fontSize={11} fill="var(--kalshi)">Kalshi closer</text>
      </svg>}
      <figcaption>Dots are contracts, not estimate updates. Each dot averages the timestamped comparisons for that contract; the diamond and line are the paired mean and 95% confidence interval. Click a dot for contract details.</figcaption>
    </figure>
  );
}

function SideSentences({ title, s }: { title: string; s: SideTests }) {
  return (
    <div style={{ marginBottom: 10 }}>
      <b>{title}</b> <span className="muted">({s.n} reports)</span>
      <p className="mt-sent" style={{ margin: "2px 0" }}>{s.plain.paired}</p>
      <p className="mt-sent" style={{ margin: "2px 0" }}>{s.plain.wilcoxon}</p>
      <p className="mt-sent" style={{ margin: "2px 0" }}>{s.plain.direction}</p>
    </div>
  );
}

function NumbersTable({ g }: { g: GroupResult }) {
  const f = (v: number | null, d = 4) => (v === null || !Number.isFinite(v) ? "–" : v.toFixed(d));
  const line = (name: string, s: SideTests) => (
    <tr key={name}>
      <td>{name}</td><td className="num">{s.n}</td>
      <td className="num">{f(s.paired.meanD)}</td>
      <td className="num">{s.paired.ci ? `${f(s.paired.ci[0])} to ${f(s.paired.ci[1])}` : "–"}</td>
      <td className="num">{pTxt(s.paired.p)}</td>
      <td className="num">{pTxt(s.wilcoxon.p)}</td>
      <td className="num">{s.direction.rate === null ? "–" : `${s.direction.hits}/${s.direction.n}`}</td>
      <td className="num">{pTxt(s.direction.p)}</td>
    </tr>
  );
  return (
    <div className="mt-scroll" style={{ marginTop: 8, maxHeight: "none" }}>
      <table className="mt-table">
        <thead><tr><th>Side vs market</th><th className="num">Reports</th><th className="num">Avg gap in miss</th><th className="num">95% range</th><th className="num">p (average)</th><th className="num">p (ranked)</th><th className="num">Right side</th><th className="num">p (direction)</th></tr></thead>
        <tbody>{line("MScience (M)", g.m)}{line("Consensus (C)", g.c)}</tbody>
      </table>
      <p className="muted" style={{ padding: "4px 8px" }}>Gap in miss = market miss minus the side&rsquo;s miss, as a share of the reported number; above 0 means the side was closer. p under 0.05 means unlikely to be luck. Mean gap between M and K: {pctTxt(g.meanGapMK)}.</p>
    </div>
  );
}

const ROW_H = 22, PAD = { l: 8, r: 14, t: 10, b: 30 };
/** One line per report. x = (value - reported) / reported, so 0 is "exactly right" and rows with different units share an axis. */
function Dumbbell({ rows, disp, onPick }: { rows: Resid[]; disp: Map<string, string>; onPick: (k: string) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const w = useWidth(ref);
  const sorted = [...rows].sort((a, b) => b.absErrK - a.absErrK).slice(0, 80);
  const vals = sorted.flatMap((r) => [r.errK, r.errM, r.errC ?? 0]);
  const lim = Math.max(0.02, ...vals.map(Math.abs)) * 1.08;
  const H = PAD.t + PAD.b + sorted.length * ROW_H;
  const pw = Math.max(80, w - PAD.l - PAD.r);
  const X = (v: number) => PAD.l + ((v + lim) / (2 * lim)) * pw;
  const xt = niceTicks(-lim, lim, Math.max(3, Math.round(pw / 80)));
  return (
    <div>
      <div ref={ref} style={{ maxHeight: 420, overflow: "auto" }}>
        {w > 0 && (
          <svg width={w} height={H} role="img" aria-label="For each report, how far the market, MScience and the consensus were from the reported number, as a percentage of it">
            {xt.map((t) => (
              <g key={t}><line x1={X(t)} x2={X(t)} y1={PAD.t} y2={H - PAD.b} stroke={t === 0 ? "var(--ink)" : "var(--grid)"} strokeWidth={t === 0 ? 1.5 : 1} />
                <text x={X(t)} y={H - 12} textAnchor="middle" fontSize={11} fill="var(--muted)">{Math.round(t * 100)}%</text></g>
            ))}
            {sorted.map((r, i) => {
              const y = PAD.t + i * ROW_H + ROW_H / 2;
              const xs = [r.errK, r.errM, r.errC].filter((v): v is number => v !== null);
              return (
                <g key={r.matchKey} onClick={() => onPick(r.matchKey)} style={{ cursor: "pointer" }}>
                  <title>{disp.get(r.matchKey) ?? r.matchKey}: market {pctTxt(r.errK)}, MScience {pctTxt(r.errM)}{r.errC !== null ? `, consensus ${pctTxt(r.errC)}` : ""} (signed, vs reported)</title>
                  <line x1={X(Math.min(...xs))} x2={X(Math.max(...xs))} y1={y} y2={y} stroke="var(--axis)" strokeWidth={2} />
                  {r.errC !== null && <rect x={X(r.errC) - 4} y={y - 4} width={8} height={8} fill="var(--plain)" />}
                  <circle cx={X(r.errK)} cy={y} r={5} fill="var(--kalshi)" />
                  <path d={`M${X(r.errM)},${y - 6} l6,6 l-6,6 l-6,-6 z`} fill="var(--client)" />
                  <rect x={0} y={y - ROW_H / 2} width={w} height={ROW_H} fill="transparent" />
                </g>
              );
            })}
          </svg>
        )}
      </div>
      <div className="mt-legend" aria-label="Chart key">
        <span><i style={{ width: 10, height: 10, borderRadius: "50%", background: "var(--kalshi)" }} />● Market (K)</span>
        <span><i style={{ width: 10, height: 10, background: "var(--client)", transform: "rotate(45deg)" }} />◆ MScience (M)</span>
        <span><i style={{ width: 9, height: 9, background: "var(--plain)" }} />■ Consensus (C)</span>
        <span><i style={{ width: 0, height: 12, borderLeft: "2px solid var(--ink)" }} />Reported (0% = exactly right)</span>
      </div>
      <p className="muted" style={{ marginTop: 4 }}>Left of the line = guessed too low, right = too high. Worst market misses first{rows.length > 80 ? " (first 80 shown)" : ""}.</p>
    </div>
  );
}
