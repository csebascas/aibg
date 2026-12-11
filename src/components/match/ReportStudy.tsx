import { useState, type ReactNode } from "react";
import { errorBaseInfo, errorBaseSentence, errorName, errTxt, NEEDS, signedErrTxt, type ErrorBase } from "../../lib/errorBase";
import type { ReportSummary } from "../../lib/report";
import { FUNNEL_COLORS, FUNNEL_HEIGHT, funnelSegment } from "../../lib/reportFunnel";
import { REPORT_LIMITATIONS, REPORT_REFERENCES } from "../../lib/reportReferences";
import { MIN_REPORT_QUARTERS } from "../../lib/scoring";

const number = new Intl.NumberFormat("en-US");
const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const count = (n: number) => number.format(n);
const pct = (n: number | null) => n === null ? "—" : `${(n * 100).toFixed(1)}%`;
const money = (n: number | null) => n === null ? "—" : dollars.format(n);
const pValue = (n: number | null) => n === null ? "p-value unavailable" : n < 0.001 ? "p < 0.001" : `p = ${n.toFixed(3)}`;
const minimum = `Results are withheld for groups with fewer than ${MIN_REPORT_QUARTERS} contributing contract-quarters.`;

type Series = { label: string; value: number | null; tone?: "client" | "market" | "loss" };
type PlotRow = { label: string; detail?: string; series: Series[] };

function ReportBars({ title, rows, format, caption }: {
  title: string; rows: PlotRow[]; format: (n: number) => string; caption: ReactNode;
}) {
  const [selected, setSelected] = useState<string | null>(null);
  const values = rows.flatMap((r) => r.series.flatMap((s) => s.value === null ? [] : [s.value]));
  const lo = Math.min(0, ...values);
  const hi = Math.max(0, ...values);
  const span = hi - lo || 1;
  const position = (v: number) => (v - lo) / span * 100;
  const zero = position(0);
  const active = rows.find((r) => r.label === selected) ?? rows[0];
  const split = lo < 0 && hi > 0;
  return <figure className="report-figure" aria-label={title}>
    <div className="report-chart">
      {rows.map((row) => <button className="report-chart-row" type="button" key={row.label}
        aria-pressed={active?.label === row.label} onClick={() => setSelected(row.label)}
        aria-label={`${row.label}. ${row.series.map((s) => `${s.label}: ${s.value === null ? "unavailable" : format(s.value)}`).join(". ")}`}>
        <span className="report-chart-label">{row.label}</span>
        <span className="report-chart-series" aria-hidden="true">
          {row.series.map((s) => <span className="report-chart-track" key={s.label}>
            {lo < 0 && <span className="report-chart-zero" style={{ left: `${zero}%` }} />}
            {s.value !== null && <span className={`report-chart-fill ${s.tone ?? "client"}`} style={{
              left: `${Math.min(zero, position(s.value))}%`, width: `${Math.abs(s.value) / span * 100}%`,
            }} />}
            <span className="report-chart-value">{s.value === null ? "—" : format(s.value)}</span>
          </span>)}
        </span>
      </button>)}
      <div className="report-chart-axis" aria-hidden="true">
        <span />
        <span><span>{format(lo)}</span>{split && zero > 12 && zero < 88 && <span className="report-chart-axis-zero" style={{ left: `${zero}%` }}>{format(0)}</span>}<span>{hi === lo ? "" : format(hi)}</span></span>
      </div>
    </div>
    {active && <div className="report-chart-readout" aria-live="polite">
      <div><strong>{active.label}</strong>{active.detail && <small>{active.detail}</small>}</div>
      <div className="report-key">{active.series.map((s) => <span key={s.label}><i className={`report-swatch ${s.tone ?? "client"}`} />{s.label} <b>{s.value === null ? "—" : format(s.value)}</b></span>)}</div>
    </div>}
    <figcaption>{caption}</figcaption>
  </figure>;
}

function CoverageFunnel({ stages }: { stages: ReportSummary["coverage"]["funnel"] }) {
  const [selected, setSelected] = useState(0);
  const initial = stages[0]?.n ?? 0;
  const active = stages[selected] ?? stages[0];
  if (!active) return null;
  return <figure className="report-figure" aria-label="Contract-quarter matching funnel">
    <svg className="report-funnel-shape" viewBox={`0 0 480 ${FUNNEL_HEIGHT}`} aria-hidden="true">
      {stages.map(({ label }, i) => <path key={label} d={funnelSegment(i, stages.length, 480)}
        fill={FUNNEL_COLORS[Math.min(i, FUNNEL_COLORS.length - 1)]} opacity={active === stages[i] ? 1 : 0.78} />)}
    </svg>
    <div className="report-funnel-stages" style={{ gridTemplateColumns: `repeat(${stages.length}, minmax(0, 1fr))` }}>
      {stages.map(({ label, n }, i) => <button key={label} type="button" aria-pressed={active === stages[i]} onClick={() => setSelected(i)}>
        <strong>{count(n)}</strong><small>{initial ? pct(n / initial) : "—"}</small><span>{label}</span>
      </button>)}
    </div>
    <div className="report-chart-readout" aria-live="polite">
      <div><strong>{active.label}</strong><small>{active.note}</small></div>
      <div className="report-key">{count(active.n)} contract-quarters</div>
    </div>
    <figcaption>Counts and percentages are relative to the initial input. The taper shows stage order.</figcaption>
  </figure>;
}

function ReportTable({ label, columns, rows }: { label: string; columns: string[]; rows: string[][] }) {
  return <details className="report-details">
    <summary>{label}</summary>
    <div className="report-table-wrap" role="region" aria-label={label} tabIndex={0}>
      <table>
        <thead><tr>{columns.map((c) => <th key={c} scope="col">{c}</th>)}</tr></thead>
        <tbody>{rows.map(([label, ...cells]) => <tr key={label}><th scope="row">{label}</th>{cells.map((cell, i) => <td key={i}>{cell}</td>)}</tr>)}</tbody>
      </table>
    </div>
  </details>;
}

function ReportSection({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return <section className="report-section" id={id} aria-labelledby={`${id}-title`}>
    <h4 id={`${id}-title`}>{title}</h4>
    {children}
  </section>;
}

function ComparisonPlot({ accuracy, base }: { accuracy: ReportSummary["accuracy"]; base: ErrorBase }) {
  const err = (n: number | null) => n === null ? "—" : errTxt(n, base);
  const [view, setView] = useState<"overall" | "timing" | "volume">("overall");
  const showAccuracy = accuracy.quarters >= MIN_REPORT_QUARTERS;
  const groups = view === "overall" ? [
    { label: "Median error", n: accuracy.quarters, mErr: accuracy.mMedian, kErr: accuracy.kMedian },
    { label: "Mean error", n: accuracy.quarters, mErr: accuracy.mMean, kErr: accuracy.kMean },
  ] : view === "timing" ? accuracy.byTiming : accuracy.byVolume;
  // Match the PDF: withhold the whole breakdown if a nonempty group is below the threshold.
  const release = showAccuracy && groups.every((g) => g.n === 0 || g.n >= MIN_REPORT_QUARTERS);
  return <>
    {showAccuracy && <div className="report-control">
      <label htmlFor="report-accuracy-view">Compare forecasts by</label>
      <select id="report-accuracy-view" value={view} onChange={(e) => setView(e.target.value as typeof view)}>
        <option value="overall">Overall results</option><option value="timing">Time before report</option><option value="volume">Trading volume</option>
      </select>
    </div>}
    {!release ? <p className="report-note">{minimum}</p> : groups.some((g) => g.n > 0) ?
      <ReportBars key={view} title={errorName(base)[0].toUpperCase() + errorName(base).slice(1)} format={(n) => err(n)}
        rows={groups.map((g) => ({ label: g.label, detail: `${count(g.n)} contract-quarters`, series: [
          { label: "M Science", value: g.mErr }, { label: "Kalshi", value: g.kErr, tone: "market" },
        ] }))}
        caption={view === "timing" ? "Mean error in each lead-time window. A contract-quarter can contribute to multiple windows." :
          view === "volume" ? "Mean error across thirds ranked by market trading volume through the forecast cutoff." :
            `${errorName(base)[0].toUpperCase() + errorName(base).slice(1)} from paired forecasts, in ${errorBaseInfo(base).unit}. Lower values indicate closer forecasts.`} /> :
      <p className="report-note">No contributing contract-quarters in this breakdown.</p>}
    <ReportTable label="Forecast accuracy data" columns={["Group", "Quarters", "M Science", "Kalshi"]}
      rows={groups.map((g) => [g.label, count(g.n), release ? err(g.mErr) : "—", release ? err(g.kErr) : "—"])} />
  </>;
}

function PairedDifference({ accuracy: a, base }: { accuracy: ReportSummary["accuracy"]; base: ErrorBase }) {
  if (a.meanDiff === null || a.ci === null) return null;
  const points = (n: number) => signedErrTxt(n, base);
  const [low, high] = a.ci;
  const extent = (Math.max(Math.abs(low), Math.abs(high), Math.abs(a.meanDiff)) || 0.001) * 1.14;
  const x = (v: number) => 50 + 50 * v / extent;
  return <figure className="report-interval" aria-label={`Paired difference ${points(a.meanDiff)}. 95% confidence interval ${points(low)} to ${points(high)}.`}>
    <div><h5>Mean paired error difference</h5><b>{points(a.meanDiff)}</b></div>
    <div className="report-interval-plot" aria-hidden="true">
      <span className="report-interval-baseline" /><span className="report-interval-zero" />
      <span className="report-interval-range" style={{ left: `${x(low)}%`, width: `${x(high) - x(low)}%` }} />
      <span className="report-interval-estimate" style={{ left: `${x(a.meanDiff)}%` }} />
    </div>
    <div className="report-interval-labels"><span>Lower error for M Science</span><span>Equal error</span><span>Lower error for Kalshi</span></div>
    <figcaption>95% confidence interval {points(low)} to {points(high)}. Two-sided paired t-test, {pValue(a.p)}.</figcaption>
  </figure>;
}

function Simulation({ backtest }: { backtest: ReportSummary["backtest"] }) {
  const [metric, setMetric] = useState<"roi" | "pnl" | "settledQuarters">("roi");
  const baseline = backtest?.variants[backtest.standard];
  if (!backtest || !baseline) return <p className="report-note">No eligible linked publications for the simulation.</p>;
  const show = baseline.settledQuarters >= MIN_REPORT_QUARTERS;
  const format = metric === "roi" ? pct : metric === "pnl" ? money : count;
  const label = metric === "roi" ? "Return" : metric === "pnl" ? "Net profit" : "Resolved quarters";
  return <>
    <p>Simulated purchases use historical order books at publication time and a {money(backtest.budget)} budget per update. Default rules use {baseline.label}. <a href="#report-ref-3">[3]</a></p>
    {!!baseline.assumedTime && <p className="report-note">{count(baseline.assumedTime)} of {count(baseline.selected)} updates have only a date. They trade at 11:59 p.m. New York time that day, the latest possible time, so no trade happens before the estimate existed.</p>}
    <dl className="report-metrics">
      <div><dt>Default return</dt><dd>{show ? pct(baseline.roi) : "—"}</dd></div>
      <div><dt>Default net profit</dt><dd>{show ? money(baseline.pnl) : "—"}</dd></div>
      <div><dt>Resolved updates</dt><dd>{count(baseline.settled)}</dd></div>
      <div><dt>Resolved contract-quarters</dt><dd>{count(baseline.settledQuarters)}</dd></div>
    </dl>
    <div className="report-control">
      <label htmlFor="report-simulation-metric">Compare trading rules by</label>
      <select id="report-simulation-metric" value={metric} onChange={(e) => setMetric(e.target.value as typeof metric)}>
        <option value="roi">Return</option><option value="pnl">Net profit</option><option value="settledQuarters">Resolved quarters</option>
      </select>
    </div>
    {metric !== "settledQuarters" && backtest.variants.every((v) => v.settledQuarters < MIN_REPORT_QUARTERS) ?
      <p className="report-note">{minimum}</p> : <ReportBars title={`Historical simulation by ${label.toLowerCase()}`} format={format}
        rows={backtest.variants.map((v, i) => {
          const value = metric === "settledQuarters" || v.settledQuarters >= MIN_REPORT_QUARTERS ? v[metric] : null;
          return { label: i === backtest.standard ? `${v.label} (default)` : v.label,
            detail: `${count(v.settled)} resolved updates across ${count(v.settledQuarters)} quarters${value === null ? " · result unavailable" : ""}`,
            series: [{ label, value, tone: value !== null && value < 0 ? "loss" : i === backtest.standard ? "client" : "market" }] };
        })}
        caption={`Sensitivity checks reuse the same historical sample. Return is net profit divided by purchase costs plus fees. ${minimum}`} />}
    {backtest.value && backtest.value.quarters >= MIN_REPORT_QUARTERS && backtest.value.avgEdge !== null &&
      <p className="report-note">For {count(backtest.value.n)} strike decisions across {count(backtest.value.quarters)} quarters, average realized payout minus the decision-time midpoint was {backtest.value.avgEdge.toFixed(1)}¢ per $1 contract, before fees.</p>}
    <ReportTable label="Simulation data" columns={["Trading rules", "Resolved updates", "Quarters", "Spent", "Net profit", "Return"]}
      rows={backtest.variants.map((v, i) => {
        const available = v.settledQuarters >= MIN_REPORT_QUARTERS;
        return [i === backtest.standard ? `${v.label} (default)` : v.label, count(v.settled), count(v.settledQuarters),
          available ? money(v.spent) : "—", available ? money(v.pnl) : "—", available ? pct(v.roi) : "—"];
      })} />
    {!!baseline.skipped.length && <ReportTable label="Default rule exclusions" columns={["Reason", "Updates"]}
      rows={baseline.skipped.map(({ label, n }) => [label, count(n)])} />}
  </>;
}

const sections = [
  ["report-overview", "Overview"], ["report-coverage", "Coverage"], ["report-accuracy", "Accuracy"],
  ["report-simulation", "Simulation"], ["report-methods", "Methods"], ["report-references", "References"],
] as const;

export function ReportStudy({ summary: s }: { summary: ReportSummary }) {
  const { accuracy: a, coverage: c, provenance: p, rules } = s;
  const showAccuracy = a.quarters >= MIN_REPORT_QUARTERS;
  return <>
    <nav className="report-nav" aria-label="In this report">
      {sections.map(([id, label]) => <a key={id} href={`#${id}`}>{label}</a>)}
    </nav>
    <ReportSection id="report-overview" title="Study overview">
      <p>This study compares forecasts on linked company metrics and tests a trading rule on historical order books. Each company–metric fiscal period counts as one contract-quarter.</p>
      <dl className="report-metrics">
        <div><dt>Estimate records read</dt><dd>{count(c.rowsRead)}</dd></div>
        <div><dt>Scored contract-quarters</dt><dd>{count(a.quarters)}</dd></div>
        <div><dt>Median error · M Science</dt><dd>{showAccuracy && a.mMedian !== null ? errTxt(a.mMedian, s.errorBase) : "—"}</dd></div>
        <div><dt>Median error · Kalshi</dt><dd>{showAccuracy && a.kMedian !== null ? errTxt(a.kMedian, s.errorBase) : "—"}</dd></div>
      </dl>
      {showAccuracy ? <p>{count(a.estimates)} paired updates contributed to the comparison. M Science was closer in {count(a.mCloser)} quarters, Kalshi in {count(a.kCloser)}, with {count(a.ties)} ties.</p> :
        <p className="report-note">{minimum}</p>}
    </ReportSection>
    <ReportSection id="report-coverage" title="Matching coverage">
      <p>The funnel covers the full input from 2024 onward. Manual exclusions apply to forecast accuracy and the simulation. <a href="#report-ref-1">[1]</a> <a href="#report-ref-2">[2]</a></p>
      <CoverageFunnel stages={c.funnel} />
      <dl className="report-metrics">
        <div><dt>Accepted tickers</dt><dd>{count(c.tickers)}</dd></div>
        <div><dt>Rejected records</dt><dd>{count(c.rejected)}</dd></div>
        <div><dt>Duplicate or date-rule removals</dt><dd>{count(c.duplicates)}</dd></div>
        <div><dt>Flagged settlement links still included</dt><dd>{c.suspectLinks === null ? "—" : count(c.suspectLinks)}</dd></div>
      </dl>
      <p>{count(c.notLinkedSameQuarter)} same-quarter contract-quarters remained unlinked. {count(c.needsReview)} candidates were flagged for manual review. Manual exclusions cover {count(s.excluded.quarters)} quarters and {count(s.excluded.estimates)} linked estimates.</p>
      {!!c.blocked.length && <ReportTable label="Blocked matches" columns={["Reason", "Quarters"]} rows={c.blocked.map(({ why, n }) => [why, count(n)])} />}
    </ReportSection>
    <ReportSection id="report-accuracy" title="Forecast accuracy">
      <p><b>Error base: {errorBaseInfo(s.errorBase).label}.</b> {errorBaseSentence(s.errorBase)} Errors are averaged over paired updates within each contract-quarter, then quarters receive equal weight. Within a quarter both forecasters are divided by the same number, so the base never changes which was closer on that quarter.{s.errorBase !== "steps" && <> <a href="#report-ref-4">[4]</a></>}</p>
      {a.noScale > 0 && <p className="report-note">{count(a.noScale)} further linked contract-quarters could not be scored because {errorBaseInfo(s.errorBase).label} needs {NEEDS[s.errorBase]}.</p>}
      <ComparisonPlot accuracy={a} base={s.errorBase} />
      {showAccuracy && <PairedDifference accuracy={a} base={s.errorBase} />}
      {showAccuracy && a.side.n >= MIN_REPORT_QUARTERS && <p>M Science pointed to the correct side of Kalshi in {count(a.side.hits)} of {count(a.side.n)} non-tied quarters ({pct(a.side.hits / a.side.n)}). Exact two-sided binomial test against 50%, {pValue(a.side.p)}.</p>}
    </ReportSection>
    <ReportSection id="report-simulation" title="Historical trading simulation">
      <Simulation backtest={s.backtest} />
    </ReportSection>
    <ReportSection id="report-methods" title="Methods and reproducibility">
      <dl className="report-methods">
        <div><dt>Linking and timing</dt><dd>Match by company, metric definition, strike units, and fiscal period. For trusted period ends, the indexed report or fallback settlement date must follow by {rules.fiscalWindowDays[0]}–{rules.fiscalWindowDays[1]} days. Exact verified cutoffs must be more than {rules.nearCloseHours} hours before market close when known.</dd></div>
        <div><dt>Kalshi forecast</dt><dd>Use the last available quote midpoint within a {rules.spreadCapCents}¢ spread, or fall back to the last trade. Use prices no more than {rules.staleHours} hours old. Smooth strike prices so exceedance probability falls as the strike rises, then apply the {s.methodLabel.toLowerCase()} method.</dd></div>
        <div><dt>Statistical comparison</dt><dd>Include paired forecasts with a finite reported value for which the {errorBaseInfo(s.errorBase).label} error base can be calculated. The paired t-test uses one average error difference per contract-quarter. {minimum} <a href="#report-ref-5">[5]</a></dd></div>
        {s.backtest && <div><dt>Simulation execution</dt><dd>Use the newest order book at or before verified publication, at most {s.backtest.maxBookAgeHours} hours old. Buy eligible offers up to recorded depth and the per-update budget. The fee formula uses a {pct(s.backtest.feeRate)} coefficient on quantity × price × (1 − price), rounded up to the cent. Order-book history begins {s.backtest.bookHistoryStart} and varies by market.</dd></div>}
      </dl>
      <h5>Limitations</h5>
      <ul className="report-limitations">{REPORT_LIMITATIONS.map(({ title, detail }) => <li key={title}><strong>{title}.</strong> {detail}</li>)}</ul>
      <details className="report-details"><summary>Run identifiers</summary>
        <dl className="report-methods report-identifiers">{[
          ["Run ID", p.runId], ["Analysis revision", p.analysisRevision], ["Match index", p.indexVersion], ["Index built", p.indexBuiltAt],
        ].map(([label, value]) => <div key={label}><dt>{label}</dt><dd><code>{value}</code></dd></div>)}</dl>
      </details>
    </ReportSection>
    <ReportSection id="report-references" title="References and data sources">
      <ol className="report-sources">{REPORT_REFERENCES.map(({ id, title, detail, url }) =>
        <li key={id} id={`report-ref-${id}`}><strong>{url ? <a href={url} target="_blank" rel="noreferrer">{title}</a> : title}</strong><p>{detail}</p></li>)}</ol>
    </ReportSection>
  </>;
}
