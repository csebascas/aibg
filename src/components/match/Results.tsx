import { useMemo, useRef, useState } from "react";
import { HINT_BELOW, leadTimeResults, runMkTests, type GroupResult, type LeadTimeGroupResult, type Resid, type SideTests } from "../../lib/mkTests";
import type { PipelineResult } from "../../lib/pipeline";
import { comparisonInputs, comparisons, MIN_REPORT_QUARTERS, type KMethod } from "../../lib/scoring";
import { niceTicks, useWidth } from "../ContractChart";
import { pTxt, pctTxt } from "./shared";

export type Split = "all" | "T1" | "T2" | "high";
const SPLITS: { id: Split; label: string }[] = [{ id: "all", label: "All" }, { id: "T1", label: "T1" }, { id: "T2", label: "T2" }, { id: "high", label: "High-volume only" }];
export type { KMethod } from "../../lib/scoring";

/** A contract whose M Science-minus-Kalshi miss is more than 30 points from zero is shown separately, never silently dropped. Chosen AFTER seeing one such contract, so it is a robustness check, not a pre-registered rule. */
const EXTREME_CUT = 0.3;

/** Anonymous summary of one set of contracts: numbers only, no tickers, metrics or keys. */
function summarize(s: SideTests, rows: Resid[]) {
  const d = rows.map((r) => r.mMinusK);
  const lo = s.paired.ci ? -s.paired.ci[1] : null, hi = s.paired.ci ? -s.paired.ci[0] : null;
  return {
    n: rows.length,
    meanDiff: s.paired.meanD === null ? null : -s.paired.meanD, ci: lo === null || hi === null ? null : [lo, hi],
    pPaired: s.paired.p, pRanked: s.wilcoxon.p, medianDiff: s.medianD === null ? null : -s.medianD,
    mscienceCloser: d.filter((x) => x < 0).length, kalshiCloser: d.filter((x) => x > 0).length, tied: d.filter((x) => x === 0).length,
    diffs: d,
  };
}

const inSplit = (r: Resid, s: Split) => s === "all" || (s === "high" ? r.vol === "HIGH_VOL" : r.tier === s);
const groupOf = (groups: GroupResult[], s: Split) =>
  groups.find((g) => (s === "high" ? g.tier === "all" && g.vol === "HIGH_VOL" : g.tier === (s === "all" ? "all" : s) && g.vol === "all"));

export function Results({ res, split, onSplit, onDrill, traceKey, method, excludedKeys, onToggleExcluded, onExcludeKeys, onRestoreAll }: {
  res: PipelineResult; split: Split; onSplit: (s: Split) => void; onDrill: (key: string) => void; traceKey: string;
  method: KMethod;
  excludedKeys: Set<string>; onToggleExcluded: (key: string) => void; onExcludeKeys: (keys: string[]) => void; onRestoreAll: () => void;
}) {
  const [numbers, setNumbers] = useState(false);
  const baseInputs = useMemo(() => comparisonInputs(res, method), [method, res]);
  const baseTests = useMemo(() => runMkTests(baseInputs), [baseInputs]);
  const baseRows = useMemo(() => baseTests.rows.filter((r) => inSplit(r, split)), [baseTests, split]);
  const inputs = useMemo(() => baseInputs.filter((input) => !excludedKeys.has(input.matchKey)), [baseInputs, excludedKeys]);
  const tests = useMemo(() => runMkTests(inputs), [inputs]);
  const rows = useMemo(() => tests.rows.filter((r) => inSplit(r, split)), [split, tests]);
  const includedKeys = useMemo(() => new Set(rows.map((r) => r.matchKey)), [rows]);
  const leadTime = useMemo(() => leadTimeResults(inputs.filter((r) => includedKeys.has(r.matchKey))), [inputs, includedKeys]);
  const estimateCount = rows.reduce((sum, row) => sum + row.updates, 0);
  const disp = useMemo(() => new Map(res.rows.map((r) => [r.key, r.keyDisplay])), [res]);
  const g = groupOf(tests.groups, split);
  const n = rows.length;
  const extreme = useMemo(() => baseRows.filter((r) => Math.abs(r.mMinusK) > EXTREME_CUT), [baseRows]);
  const excludeSuggested = () => onExcludeKeys(extreme.map((r) => r.matchKey));
  const downloadFindings = () => {
    if (!g) return;
    const { diffs: _diffs, ...aggregate } = summarize(g.m, rows);
    const out = { schemaVersion: 2, method, group: split, excludedContractCount: excludedKeys.size,
      all: aggregate.n >= MIN_REPORT_QUARTERS ? aggregate : { n: aggregate.n } };
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([JSON.stringify(out, null, 1)], { type: "application/json" }));
    a.download = "findings_summary.json"; a.click(); URL.revokeObjectURL(a.href);
  };

  return (
    <div className="card card-pad mt-sec" id="mt-results">
      <h3>Overall accuracy</h3>
      <p>Each publication is compared with Kalshi at the same time. We average each forecaster&rsquo;s misses within a contract-quarter, then give each quarter equal weight.</p>
      <div className="mt-row" role="group" aria-label="Detailed accuracy group">
        <span className="muted">Group</span>
        <span className="seg">{SPLITS.map((s) => <button key={s.id} aria-pressed={split === s.id} onClick={() => onSplit(s.id)}>{s.label}</button>)}</span>
        <span className="muted" role="status">{n} contract-{n === 1 ? "quarter" : "quarters"} · {estimateCount} {estimateCount === 1 ? "estimate" : "estimates"}</span>
      </div>
      {split === "high" && <p className="muted">This group uses contract-quarters with at least half their scored publications above the batch median trading volume.</p>}
      <div className="mt-outlier-controls">
        <span>Use a contract dot or a row&rsquo;s <b>Exclude</b> control to leave a quarter out of accuracy and backtesting. Timeline clicks open the contract for inspection.</span>
        {extreme.length > 0 && <button className="btn" onClick={excludeSuggested} disabled={extreme.every((r) => excludedKeys.has(r.matchKey))}>Exclude {extreme.length} far-out {extreme.length === 1 ? "contract" : "contracts"}</button>}
        {excludedKeys.size > 0 && <><span className="mt-chip warn">{excludedKeys.size} excluded</span><button className="btn" onClick={onRestoreAll}>Restore all</button></>}
      </div>
      {excludedKeys.size > 0 && <div className="mt-excluded-list" aria-label="Excluded contracts">
        <span className="muted">Excluded:</span>
        {[...excludedKeys].sort((a, b) => (disp.get(a) ?? a).localeCompare(disp.get(b) ?? b)).map((key) => <button key={key} className="mt-excluded-chip" onClick={() => onToggleExcluded(key)} title="Restore this contract to the analysis">{disp.get(key) ?? key} <b>×</b></button>)}
      </div>}
      {n > 0 && n < HINT_BELOW && <p className="mt-warn" style={{ marginTop: 8 }}><b>Small sample of {n} contract-quarters.</b> Results can change as more quarters report.</p>}
      {tests.excluded.length > 0 && <details className="mt-how"><summary>{tests.excluded.length} linked {tests.excluded.length === 1 ? "estimate without a comparable value" : "estimates without comparable values"} across all groups</summary>
        <ul>{[...new Set(tests.excluded.map(({ reason }) => reason))].map((reason) => <li key={reason}>{tests.excluded.filter((row) => row.reason === reason).length} · {reason}</li>)}</ul>
      </details>}

      {g && n > 0 && <OverallAnswer rows={rows} g={g} />}

      <LeadTimeTable groups={leadTime} />

      {g && n > 0 && (
        <ErrorDifferenceModel s={g.m} allRows={baseRows} excludedKeys={excludedKeys} disp={disp} onToggle={onToggleExcluded} />
      )}

      {g && n > 0 && (() => {
        const a = summarize(g.m, rows);
        return (
          <p className="mt-sent" style={{ marginTop: 8 }}>
            M Science was closer on <b>{a.mscienceCloser}</b> contracts and Kalshi on <b>{a.kalshiCloser}</b>{a.tied ? ` (${a.tied} tied)` : ""}. Typical (median) gap: <b>{a.medianDiff === null ? "–" : pctTxt(a.medianDiff)}</b>.{" "}
            <button className="btn" onClick={downloadFindings}>Download numbers for the slides</button>
            <span className="muted"> The export uses this group and withholds performance below {MIN_REPORT_QUARTERS} contract-quarters.</span>
          </p>
        );
      })()}

      <TimingCheck res={res} method={method} includedKeys={includedKeys} />

      {n === 0 ? <div className="empty">No scored reports in this group yet.</div> : (
        <details className="mt-how mt-detail-list">
          <summary><b>View individual reports and forecast values</b></summary>
          <div className="mt-two" style={{ marginTop: 10 }}>
          <div>
            <h4>Contract-level averages</h4>
            <div className="mt-scroll">
              <table className="mt-table">
                <thead><tr><th>Contract</th><th className="num">Updates</th><th>Tier</th><th className="num">Avg miss: K</th><th className="num">Avg miss: M</th><th className="num">M error − K error</th><th>Closer</th><th /></tr></thead>
                <tbody>
                  {rows.map((r) => {
                    return (
                      <tr key={r.matchKey} className={r.matchKey === traceKey ? "sel" : undefined}>
                        <td><button type="button" className="btn" onClick={() => onDrill(r.matchKey)}><code>{disp.get(r.matchKey) ?? r.matchKey}</code></button></td>
                        <td className="num">{r.updates}</td><td>{r.tier}</td>
                        <td className="num">{pctTxt(r.absErrK)}</td><td className="num">{pctTxt(r.absErrM)}</td>
                        <td className={`num ${r.mMinusK < 0 ? "mt-delta-good" : r.mMinusK > 0 ? "mt-delta-bad" : ""}`}>{pctTxt(r.mMinusK)}</td>
                        <td>{r.d > 0 ? "◆ M Science" : r.d < 0 ? "● Market" : "= Same"}</td><td><button className="btn mt-exclude" aria-label={`Exclude ${disp.get(r.matchKey) ?? r.matchKey}`} onClick={() => onToggleExcluded(r.matchKey)}>Exclude</button></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <p className="muted" style={{ marginTop: 4 }}>Each row averages every timestamped M Science/Kalshi comparison for that contract. Miss = absolute distance from the reported number, as a share of it.</p>
          </div>
          <div>
            <h4>Misses side by side</h4>
            <Dumbbell rows={rows} disp={disp} onPick={onDrill} />
          </div>
          </div>
        </details>
      )}

      {g && n > 0 && (
          <details className="mt-how"><summary><b>How the significance test works</b></summary>
          <div>
          <h4 style={{ marginTop: 10 }}>Supporting checks</h4>
          <p className="muted">The all-quarter paired comparison is the main test. Other methods, subgroups, and exclusions are exploratory. The p-values are unadjusted for multiple comparisons and assume independent contract-quarters.</p>
          <SideSentences title="M Science against the market" s={g.m} />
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

function OverallAnswer({ rows, g }: { rows: Resid[]; g: GroupResult }) {
  const mWins = rows.filter((r) => r.mMinusK < 0).length;
  const mRate = rows.length ? mWins / rows.length : 0;
  const mean = g.m.paired.meanD;
  const label = mean === null ? "Not enough data for an average-error estimate" : mean > 0 ? `M Science had ${pctTxt(mean)} lower error on average` : mean < 0 ? `Kalshi had ${pctTxt(-mean)} lower error on average` : "M Science and Kalshi had the same average error";
  return <section className="mt-overall-answer"><h4>{label}</h4><div><b>{Math.round(mRate * 100)}%</b><span>M Science was closer on {mWins} of {rows.length} contract-quarters</span></div><p>Each contract-quarter counts once, so frequently revised contracts do not dominate this result.</p></section>;
}

/** Exploratory report-relative view; primary all-up statistics above remain the headline. */
function LeadTimeTable({ groups }: { groups: LeadTimeGroupResult[] }) {
  const excluded = groups[0]?.excluded;
  return (
    <details className="mt-how" style={{ marginTop: 10 }}>
      <summary><b>Accuracy by timing</b> <span className="muted">· exploratory, one contract-quarter per window</span></summary>
      <p className="mt-sent">Each estimate is compared with Kalshi at its own timestamp, then revisions for the same contract-quarter are averaged within a report-relative window. A quarter can appear in more than one window.</p>
      <div className="mt-scroll"><table className="mt-table"><thead><tr><th>Days before report</th><th className="num">N</th><th className="num">M Science − Kalshi error</th><th className="num">M Science / Kalshi wins</th><th className="num">95% range</th></tr></thead>
        <tbody>{groups.map(({ window, rows, group }) => {
          const mean = group.m.paired.meanD === null ? null : -group.m.paired.meanD;
          const ci = group.m.paired.ci ? [-group.m.paired.ci[1], -group.m.paired.ci[0]] : null;
          const wins = rows.filter((r) => r.mMinusK < 0).length, losses = rows.filter((r) => r.mMinusK > 0).length;
          return <tr key={window.label}><td>{window.label}</td><td className="num">{rows.length}</td><td className={`num ${mean !== null && mean < 0 ? "mt-delta-good" : mean !== null && mean > 0 ? "mt-delta-bad" : ""}`}>{mean === null ? "–" : pctTxt(mean)}</td><td className="num">{wins} / {losses}</td><td className="num">{ci ? `${pctTxt(ci[0])} to ${pctTxt(ci[1])}` : "–"}</td></tr>;
        })}</tbody></table></div>
      {excluded && <p className="muted">Excluded from timing windows: {excluded.noReportTime} without a report date, {excluded.tooLate} less than 3 days before the report day or later, and {excluded.tooEarly} more than 90 days early.</p>}
      <p className="muted">Negative means M Science was closer. Windows below {HINT_BELOW} contract-quarters are directional only; do not treat them as a marketing claim.</p>
    </details>
  );
}

/** Were the scored estimates made in time to be forecasts? Runs on the scored rows only, in this tab. */
function TimingCheck({ res, includedKeys, method }: { res: PipelineResult; includedKeys: Set<string>; method: KMethod }) {
  const rows = useMemo(() => comparisons(res, method).filter(({ row }) => includedKeys.has(row.key)), [res, method, includedKeys]);
  const flagged = useMemo(() => {
    const out: { key: string; hoursBefore: number | null; same: boolean; late: boolean }[] = [];
    for (const { row, score } of rows) {
      const closeTs = row.event!.closeTs;
      const hoursBefore = closeTs === null ? null : (closeTs - row.k!.T) / 3600;
      const late = hoursBefore !== null && hoursBefore < 72;
      const same = score.absErrM <= 0.0005;
      if (late || same) out.push({ key: row.keyDisplay, hoursBefore, same, late });
    }
    return out;
  }, [rows]);
  const scored = rows.length;
  const keys = [...new Set(flagged.map((f) => f.key))];
  return (
    <details className="mt-how" id="timing-title">
      <summary><b>Timing check</b> · {flagged.length} of {scored} estimates flagged</summary>
      {flagged.length === 0 ? <p className="mt-sent">The check flags estimates within 0.05% of actual or made fewer than three days before a known market close.</p> : (
        <>
          <p className="mt-sent">Flagged estimates span <b>{keys.length}</b> contract-quarters. Check their timestamps against the public report time to assess whether they were available before the report.</p>
          <div className="mt-scroll"><table className="mt-table"><thead><tr><th>Contract</th><th className="num">Hours before market close</th><th>Why</th></tr></thead>
            <tbody>{flagged.map((f, i) => <tr key={i}><td>{f.key}</td><td className="num">{f.hoursBefore === null ? "–" : Math.round(f.hoursBefore)}</td><td>{[f.same ? "Within 0.05% of actual" : "", f.late ? "Fewer than 3 days before close" : ""].filter(Boolean).join(", ")}</td></tr>)}</tbody></table></div>
        </>
      )}
    </details>
  );
}

/** The primary model, stated in the direction users naturally ask for: M Science error minus Kalshi error. */
function ErrorDifferenceModel({ s, allRows, excludedKeys, disp, onToggle }: { s: SideTests; allRows: Resid[]; excludedKeys: Set<string>; disp: Map<string, string>; onToggle: (key: string) => void }) {
  const title = "Average contract-level error difference";
  const p = s.paired.p, hid = `em-${title.replace(/\W+/g, "-")}`;
  const [scale, setScale] = useState(100);
  if (s.paired.tooFew || s.paired.meanD === null || s.paired.ci === null || p === null) {
    return <div className="mt-error-model"><h4>Error-difference model</h4><p>There are not yet enough paired reported values to estimate M Science error − Kalshi error.</p></div>;
  }
  // mkTests internally stores Kalshi minus MScience so positive means MScience wins.
  // Negate and reverse the interval to expose the requested MScience minus Kalshi model.
  const delta = -s.paired.meanD;
  const ci: [number, number] = [-s.paired.ci[1], -s.paired.ci[0]];
  const significant = p < 0.05;
  const winner = delta < 0 ? "M Science had the lower error" : delta > 0 ? "Kalshi had the lower error" : "They had the same average error";
  const evidence = significant ? "The difference is statistically significant at the 5% level." : "The data do not establish a statistically significant difference at the 5% level.";
  const fullExtent = Math.max(0.02, ...allRows.map((r) => Math.abs(r.mMinusK)), Math.abs(ci[0]), Math.abs(ci[1])) * 1.15;
  // A logarithmic slider gives useful control around zero while preserving a full-range endpoint.
  const minExtent = Math.min(fullExtent, 0.05);
  const displayExtent = minExtent * Math.pow(fullExtent / minExtent, scale / 100);
  return (
    <section className="mt-error-model" aria-labelledby={hid}>
      <h4 id={hid}>{title}</h4>
      <dl className="mt-test-variables">
        <div><dt>M</dt><dd>M Science estimate</dd></div>
        <div><dt>K</dt><dd>Kalshi estimate at the same time</dd></div>
        <div><dt>A</dt><dd>Reported value</dd></div>
        <div><dt>d</dt><dd>Average M Science miss minus average Kalshi miss for one contract-quarter</dd></div>
      </dl>
      <div className="mt-callout-row">
        <div className="mt-big-callout"><b className={delta < 0 ? "mt-delta-good" : delta > 0 ? "mt-delta-bad" : ""}>{pctTxt(delta)}</b><span>M Science error − Kalshi error</span></div>
        <div className="mt-n-callout" aria-label={`Sample size: ${s.n} contract-quarters`}><span>N</span><b>{s.n}</b><small>contract-quarters</small></div>
      </div>
      <p className="mt-sent">Across <b>{s.n}</b> contracts. Negative means M Science was closer; positive means Kalshi was closer. Each contract contributes once, after averaging paired publication-level errors within the period.</p>
      <p className="muted">Formula: <code>|M Science − reported| / |reported| − |Kalshi − reported| / |reported|</code>.</p>
      <div className="mt-scale-control">
        <label htmlFor="error-difference-scale">Graph range <b>±{pctTxt(displayExtent)}</b><input id="error-difference-scale" type="range" min="0" max="100" value={scale} onChange={(e) => setScale(Number(e.currentTarget.value))} /></label>
        <button type="button" className="btn" onClick={() => setScale(100)} disabled={scale === 100}>Show full range</button>
        <span>Changes the view only; calculations stay the same.</span>
      </div>
      <ErrorDifferencePlot allRows={allRows} excludedKeys={excludedKeys} disp={disp} mean={delta} ci={ci} extent={displayExtent} onToggle={onToggle} />
      <div className="mt-model-grid">
        <div><span>95% confidence interval</span><b>{pctTxt(ci[0])} to {pctTxt(ci[1])}</b></div>
        <div><span>Paired-test p-value</span><b>{pTxt(p)}</b></div>
        <div><span>Decision at α = 0.05</span><b>{significant ? "Reject H₀" : "Do not reject H₀"}</b></div>
      </div>
      <div className="mt-hypothesis">
        <b>Paired hypothesis test</b>
        <span><i>H</i><sub>0</sub>: E[<i>d</i>] = 0</span>
        <span><i>H</i><sub>A</sub>: E[<i>d</i>] ≠ 0</span>
        <p>For each contract-quarter, <i>d</i> = average M Science absolute percent error − average Kalshi absolute percent error across all estimate timestamps. Two-sided paired t-test{ s.paired.t !== null && s.paired.df !== null ? `: t(${s.paired.df}) = ${(-s.paired.t).toFixed(2)}.` : "."}</p>
      </div>
      <p className="muted">{winner}. {evidence}{s.paired.hint ? ` Only ${s.n} contracts are available, so treat the result as exploratory.` : ""} Each point first averages all same-contract M Science/Kalshi comparisons made at their respective timestamps.</p>
    </section>
  );
}

/** Horizontal dot plot of the paired error differences, with the paired-test estimate and its confidence interval. */
function ErrorDifferencePlot({ allRows, excludedKeys, disp, mean, ci, extent, onToggle }: {
  allRows: Resid[]; excludedKeys: Set<string>; disp: Map<string, string>; mean: number; ci: [number, number]; extent: number; onToggle: (key: string) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const w = useWidth(ref);
  const points = [...allRows].sort((a, b) => a.mMinusK - b.mMinusK);
  const pad = { l: 36, r: 22, t: 22, b: 38 }, h = 190, pw = Math.max(80, w - pad.l - pad.r);
  const clamp = (v: number) => Math.max(-extent, Math.min(extent, v));
  const x = (v: number) => pad.l + ((clamp(v) + extent) / (2 * extent)) * pw;
  const ticks = niceTicks(-extent, extent, Math.max(3, Math.round(pw / 100)));
  return (
    <figure className="mt-difference-plot" ref={ref}>
      {w > 0 && <svg width={w} height={h} role="img" aria-label={`Dot plot of ${points.length} M Science error minus Kalshi error differences. The mean is ${pctTxt(mean)} and the 95 percent confidence interval is ${pctTxt(ci[0])} to ${pctTxt(ci[1])}.`}>
        {ticks.map((t) => <g key={t}><line x1={x(t)} x2={x(t)} y1={pad.t} y2={h - pad.b} stroke={t === 0 ? "var(--ink)" : "var(--grid)"} strokeWidth={t === 0 ? 1.5 : 1} /><text x={x(t)} y={h - 14} textAnchor="middle" fontSize={11} fill="var(--muted)">{Math.round(t * 100)}%</text></g>)}
        <line x1={x(ci[0])} x2={x(ci[1])} y1={36} y2={36} stroke="var(--ink)" strokeWidth={4} strokeLinecap="round" />
        <line x1={x(ci[0])} x2={x(ci[0])} y1={29} y2={43} stroke="var(--ink)" strokeWidth={2} /><line x1={x(ci[1])} x2={x(ci[1])} y1={29} y2={43} stroke="var(--ink)" strokeWidth={2} />
        <path d={`M${x(mean)},28 l6,8 l-6,8 l-6,-8 z`} fill="var(--client)" /><text x={x(mean)} y={20} textAnchor="middle" fontSize={11} fill="var(--ink)">mean</text>
        {points.map((r, i) => {
          const y = 70 + ((i * 37) % 82);
          const mWins = r.mMinusK < 0;
          const excluded = excludedKeys.has(r.matchKey);
          const clipped = Math.abs(r.mMinusK) > extent;
          const fill = excluded ? "var(--muted)" : mWins ? "var(--client)" : r.mMinusK > 0 ? "var(--kalshi)" : "var(--plain)";
          return <g key={r.matchKey} onClick={() => onToggle(r.matchKey)} style={{ cursor: "pointer" }} opacity={excluded ? 0.58 : 1}><title>{disp.get(r.matchKey) ?? r.matchKey}: M Science error − Kalshi error {pctTxt(r.mMinusK)}{clipped ? " (outside displayed range)" : ""}. Click to {excluded ? "include" : "exclude"}.</title><circle cx={x(r.mMinusK)} cy={y} r={5.5} fill={fill} stroke="var(--surface)" strokeWidth={1.5} />{clipped && <path d={r.mMinusK < 0 ? `M${x(r.mMinusK) + 3},${y - 4} l-6,4 l6,4 z` : `M${x(r.mMinusK) - 3},${y - 4} l6,4 l-6,4 z`} fill={fill} />}</g>;
        })}
        <text x={pad.l} y={h - 2} textAnchor="start" fontSize={11} fill="var(--client)">M Science closer</text><text x={w - pad.r} y={h - 2} textAnchor="end" fontSize={11} fill="var(--kalshi)">Kalshi closer</text>
      </svg>}
      <figcaption>Dots are contracts, not estimate updates. Each dot averages the timestamped comparisons for that contract; the diamond and line use included contracts only. Edge arrows mark dots outside the selected range. Gray dots are excluded; click them to add them back.</figcaption>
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
      <td className="num">{f(s.paired.meanD === null ? null : -s.paired.meanD)}</td>
      <td className="num">{s.paired.ci ? `${f(-s.paired.ci[1])} to ${f(-s.paired.ci[0])}` : "–"}</td>
      <td className="num">{pTxt(s.paired.p)}</td>
      <td className="num">{pTxt(s.wilcoxon.p)}</td>
      <td className="num">{s.direction.rate === null ? "–" : `${s.direction.hits}/${s.direction.n}`}</td>
      <td className="num">{pTxt(s.direction.p)}</td>
    </tr>
  );
  return (
    <div className="mt-scroll" style={{ marginTop: 8, maxHeight: "none" }}>
      <table className="mt-table">
        <thead><tr><th>Side vs market</th><th className="num">Quarters</th><th className="num">Side miss − Kalshi miss</th><th className="num">95% confidence interval</th><th className="num">p (average)</th><th className="num">p (ranked)</th><th className="num">Right side</th><th className="num">p (direction)</th></tr></thead>
        <tbody>{line("M Science (M)", g.m)}{line("Consensus (C)", g.c)}</tbody>
      </table>
      <p className="muted" style={{ padding: "4px 8px" }}>Negative differences favor M Science or consensus. Consensus and Kalshi use only publications with a contemporaneous consensus estimate. Average relative forecast gap between M Science and Kalshi, where Kalshi is nonzero: {pctTxt(g.meanGapMK)}.</p>
    </div>
  );
}

const ROW_H = 22, PAD = { l: 8, r: 14, t: 10, b: 30 };
/** One line per report. x = (value - reported) / |reported|, with each signed difference averaged across revisions. */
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
          <svg width={w} height={H} role="img" aria-label="Signed percentage differences from actual, averaged over estimate times for each contract-quarter">
            {xt.map((t) => (
              <g key={t}><line x1={X(t)} x2={X(t)} y1={PAD.t} y2={H - PAD.b} stroke={t === 0 ? "var(--ink)" : "var(--grid)"} strokeWidth={t === 0 ? 1.5 : 1} />
                <text x={X(t)} y={H - 12} textAnchor="middle" fontSize={11} fill="var(--muted)">{Math.round(t * 100)}%</text></g>
            ))}
            {sorted.map((r, i) => {
              const y = PAD.t + i * ROW_H + ROW_H / 2;
              const xs = [r.errK, r.errM, r.errC].filter((v): v is number => v !== null);
              return (
                <g key={r.matchKey} onClick={() => onPick(r.matchKey)} style={{ cursor: "pointer" }}>
                  <title>{disp.get(r.matchKey) ?? r.matchKey}: market {pctTxt(r.errK)}, M Science {pctTxt(r.errM)}{r.errC !== null ? `, consensus ${pctTxt(r.errC)}` : ""} (signed, vs reported)</title>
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
        <span><i style={{ width: 10, height: 10, background: "var(--client)", transform: "rotate(45deg)" }} />◆ M Science (M)</span>
        <span><i style={{ width: 9, height: 9, background: "var(--plain)" }} />■ Consensus (C)</span>
        <span><i style={{ width: 0, height: 12, borderLeft: "2px solid var(--ink)" }} />Reported (0% = exactly right)</span>
      </div>
      <p className="muted">Signed differences can cancel across revisions. The table shows average absolute misses.</p>
      <p className="muted" style={{ marginTop: 4 }}>Left of the line = guessed too low, right = too high. Worst market misses first{rows.length > 80 ? " (first 80 shown)" : ""}.</p>
    </div>
  );
}
