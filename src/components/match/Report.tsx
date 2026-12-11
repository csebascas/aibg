import { useEffect, useRef, useState } from "react";
import { ReportStudy } from "./ReportStudy";
import { backtestBreakdowns, DEFAULT_RULES, PUB_STATUS_LABEL, runStage1, valueAtDecision, type GroupPnl, type Stage1Summary } from "../../lib/backtest";
import { BOOK_HISTORY_START } from "../../lib/books";
import { byPeriod, byVolume, perQuarter, summarize, type Summary } from "../../lib/breakouts";
import { ERROR_BASES, errorBaseInfo, type ErrorBase } from "../../lib/errorBase";
import { median } from "../../lib/estimateStats";
import { runMkTests } from "../../lib/mkTests";
import type { PipelineResult } from "../../lib/pipeline";
import { loadPublications } from "../../lib/publications";
import type { BacktestVariant, PnlGroup, ReportGroup, ReportSummary } from "../../lib/report";
import { scaleFor } from "../../lib/mkTests";
import { comparisonInputs, K_METHODS, observations, type KMethod } from "../../lib/scoring";
import { NEAR_CLOSE_HOURS } from "../../lib/select";
import type { FunnelKey } from "./Funnel";
import "./report.css";

export interface ReportInput {
  res: PipelineResult; method: KMethod; errorBase: ErrorBase; excluded: Set<string>;
  funnel: FunnelKey[];
  analysisRevision: string;
  indexBuiltAt: string;
  /** Same-quarter candidates that look like real matches (Matching tab). */
  likely: number;
  /** Linked contract-quarters whose Kalshi settlement disagrees with the reported number, still included. */
  suspects: number | null;
}

const BLOCK_WORDS: Record<string, string> = {
  fiscal_window: "Kalshi event outside the allowed fiscal window",
  near_close: "Estimate too close to market close",
  unit_kind: "A percentage matched to a count or dollar ladder, or the reverse",
  unit_bracket: "Estimate nowhere near Kalshi's range (likely a units mix-up)",
  one_to_one: "More than one Kalshi event fits; a person needs to pick",
};
// The Backtest tab's alternate price bands and publication-selection rules.
const BANDS = [[10, 90], [20, 80]] as const;
const USES = [["every", "every estimate"], ["first", "first per quarter"], ["latest", "latest per quarter"]] as const;

const mean = (v: number[]) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : null);
const group = (label: string, s: Summary): ReportGroup => ({ label, n: s.n, mErr: s.mErr, kErr: s.kErr, mCloser: s.mCloser });

/** Everything the PDF says, from the pipeline result and what the Results, Matching and Backtest tabs compute. */
export async function gatherReport({ res, method, errorBase, excluded, funnel, likely, suspects, analysisRevision, indexBuiltAt }: ReportInput, today = new Date()): Promise<ReportSummary> {
  const tests = runMkTests(comparisonInputs(res, method, excluded), errorBase);
  const g = tests.groups.find((x) => x.tier === "all" && x.vol === "all")!;
  const rows = tests.rows;
  // Side of Kalshi, timing and volume: the Results tab's headline (Headline.tsx).
  const obs = observations(res, method, excluded, errorBase);

  const blocked = new Map<string, number>();
  for (const k of funnel) if (!k.linked && k.status === "blocked") blocked.set(k.rule ?? "", (blocked.get(k.rule ?? "") ?? 0) + 1);

  let backtest: ReportSummary["backtest"] = null;
  const pubs = await loadPublications(res, excluded);
  if (pubs.length) {
    const runs = BANDS.flatMap(([minPx, maxPx]) => USES.map(([use, word]) => {
      const run = runStage1(pubs, { ...DEFAULT_RULES, minPx, maxPx, use });
      return { ...run, label: `${minPx}–${maxPx}¢, ${word}`, standard: minPx === DEFAULT_RULES.minPx && maxPx === DEFAULT_RULES.maxPx && use === DEFAULT_RULES.use };
    }));
    const settledQuarters = (results: ReturnType<typeof runStage1>["results"]) => new Set(results.filter((r) => r.status === "traded").map((r) => r.pub.key)).size;
    const skipReasons = Object.keys(PUB_STATUS_LABEL).filter((key) => key !== "traded") as (keyof Stage1Summary["skipped"])[];
    const variants: BacktestVariant[] = runs.map(({ label, summary: s, results }) => ({ label, publications: s.publications, eligible: s.eligible,
      selected: s.selected, assumedTime: s.assumedTime, settled: s.settled, profitable: results.filter((r) => r.status === "traded" && (r.pnl ?? 0) > 0).length, settledQuarters: settledQuarters(results), spent: s.cost + s.fees, pnl: s.pnl, roi: s.roi,
      skipped: skipReasons.flatMap((key) => s.skipped[key] ? [{ label: PUB_STATUS_LABEL[key], n: s.skipped[key] }] : []) }));
    const standard = runs.findIndex((r) => r.standard);
    const results = runs[standard].results;
    const { n, avgMid, avgEdge, capturedPerContract } = valueAtDecision(results);
    // Average cumulative ladder volume at the estimate times, per quarter: the number the accuracy volume thirds use (as in Backtest.tsx).
    const sums = new Map<string, { t: number; n: number }>();
    for (const r of res.rows) if (r.k && Number.isFinite(r.k.volume)) { const v = sums.get(r.key) ?? { t: 0, n: 0 }; v.t += r.k.volume; v.n++; sums.set(r.key, v); }
    const split = backtestBreakdowns(results, new Map([...sums].map(([k, v]) => [k, v.t / v.n])));
    const pnlGroup = (g: GroupPnl): PnlGroup => ({ label: g.label, trades: g.trades, profitable: g.profitable, quarters: g.quarters, spent: g.spent, pnl: g.pnl, roi: g.roi });
    backtest = { budget: DEFAULT_RULES.budget, feeRate: DEFAULT_RULES.feeRate, maxBookAgeHours: DEFAULT_RULES.maxBookAgeHours, variants, standard,
      bookHistoryStart: new Date(BOOK_HISTORY_START * 1000).toISOString().slice(0, 10),
      value: { n, avgMid, avgEdge, capturedPerContract,
        quarters: new Set(results.filter((r) => valueAtDecision([r]).n > 0).map((r) => r.pub.key)).size },
      breakdown: { timing: split.timing.map(pnlGroup), volume: split.volume.map(pnlGroup) } };
  }

  const steps = [
    { label: "In the file, 2024 on", note: "ticker + metric + year + quarter", n: funnel.length },
    { label: "Company is on Kalshi", note: "Kalshi lists some company-figure market", n: funnel.filter((k) => k.tickerOnKalshi).length },
    { label: "Same quarter on Kalshi", note: "a Kalshi event for that fiscal year and quarter", n: funnel.filter((k) => k.quarterOnKalshi).length },
    { label: "Linked to a Kalshi event", note: "approved, or matched by rule", n: funnel.filter((k) => k.linked).length },
  ];
  return {
    generatedAt: today.toISOString().slice(0, 10),
    methodLabel: K_METHODS.find((option) => option.id === method)!.label,
    errorBase,
    provenance: { runId: res.manifest.runId, indexVersion: res.manifest.indexVersion, indexBuiltAt, analysisRevision },
    excluded: { quarters: excluded.size, estimates: res.selection.matched.filter(({ row }) => excluded.has(row.matchKey)).length },
    rules: { ...res.manifest.thresholds, nearCloseHours: NEAR_CLOSE_HOURS },
    coverage: {
      rowsRead: res.counts.uploaded, rejected: res.counts.rejected, duplicates: res.counts.dropped,
      tickers: new Set(res.ingest.clean.map((r) => r.parts.ticker)).size, funnel: steps,
      notLinkedSameQuarter: funnel.filter((k) => k.quarterOnKalshi && !k.linked).length, needsReview: likely, suspectLinks: suspects,
      blocked: [...blocked.entries()].sort((a, b) => b[1] - a[1]).map(([rule, n]) => ({ why: BLOCK_WORDS[rule] ?? `Safety check "${rule}"`, n })),
    },
    accuracy: {
      quarters: rows.length, estimates: tests.updates.length,
      noScale: new Set(comparisonInputs(res, method, excluded).filter((i) => i.K !== null && i.A !== null && scaleFor(i, errorBase) === null).map((i) => i.matchKey)).size,
      mMedian: rows.length ? median(rows.map((r) => r.absErrM)) : null, kMedian: rows.length ? median(rows.map((r) => r.absErrK)) : null,
      mMean: mean(rows.map((r) => r.absErrM)), kMean: mean(rows.map((r) => r.absErrK)),
      mCloser: rows.filter((r) => r.mMinusK < 0).length, kCloser: rows.filter((r) => r.mMinusK > 0).length, ties: rows.filter((r) => r.mMinusK === 0).length,
      // mkTests stores Kalshi error minus M Science error; flip it to "M Science minus Kalshi" like the Results tab.
      meanDiff: g.m.paired.meanD === null ? null : -g.m.paired.meanD, ci: g.m.paired.ci ? [-g.m.paired.ci[1], -g.m.paired.ci[0]] : null, p: g.m.paired.p,
      side: (({ hits, n, p }) => ({ hits, n, p }))(summarize(perQuarter(obs)).side),
      byTiming: byPeriod(obs).map((p) => group(p.period.label, p.quarters)),
      byVolume: byVolume(obs).groups.map((v) => group(v.label, v.summary)),
      byBase: ERROR_BASES.map((b) => ({ ...group(b.label, summarize(perQuarter(observations(res, method, excluded, b.id)))), base: b.id })),
    },
    backtest,
  };
}

export function Report(props: ReportInput) {
  const { res, method, errorBase, excluded, funnel, likely, suspects, analysisRevision, indexBuiltAt } = props;
  const [snapshot, setSnapshot] = useState<{ summary: ReportSummary; from: ReportInput; attempt: number } | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (suspects === null) return;
    let current = true;
    setFailure(null);
    const from = { res, method, errorBase, excluded, funnel, likely, suspects, analysisRevision, indexBuiltAt };
    gatherReport(from).then(
      (summary) => { if (current) setSnapshot({ summary, from, attempt }); },
      (error: unknown) => { if (current) setFailure(error instanceof Error ? error.message : "Report data is unavailable."); },
    );
    return () => { current = false; };
  }, [res, method, errorBase, excluded, funnel, likely, suspects, analysisRevision, indexBuiltAt, attempt]);

  const from = snapshot?.from;
  const summary = snapshot?.attempt === attempt && from?.res === res && from.method === method && from.errorBase === errorBase && from.excluded === excluded
    && from.funnel === funnel && from.likely === likely && from.suspects === suspects && from.analysisRevision === analysisRevision
    && from.indexBuiltAt === indexBuiltAt ? snapshot.summary : null;

  return <section className="mt-report" aria-labelledby="report-title">
    <header className="report-hero">
      <div>
        <p className="report-kicker">Research report</p>
        <h3 id="report-title">M Science estimates vs. Kalshi markets</h3>
        <p>Matching coverage, forecast accuracy, and a historical trading simulation.</p>
        {summary && <p className="report-hero-meta">{summary.methodLabel} · Error base: {errorBaseInfo(summary.errorBase).label} · Generated <time dateTime={summary.generatedAt}>{summary.generatedAt}</time> UTC</p>}
      </div>
      {summary && <ReportDownload key={summary.provenance.runId} summary={summary} />}
    </header>
    {summary ? <ReportStudy summary={summary} /> :
      <div className="report-section">
        {failure ? <><p role="alert">{failure}</p><button className="btn" onClick={() => { setFailure(null); setAttempt(attempt + 1); }}>Retry report</button></> :
          <p role="status">{suspects === null ? "Checking linked outcomes…" : "Preparing the report and historical simulation…"}</p>}
      </div>}
  </section>;
}

function ReportDownload({ summary }: { summary: ReportSummary }) {
  const [download, setDownload] = useState<{ url: string; from: ReportSummary } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const live = useRef(false);
  useEffect(() => {
    live.current = true;
    return () => { live.current = false; };
  }, []);
  useEffect(() => () => { if (download) URL.revokeObjectURL(download.url); }, [download]);

  const exportPdf = async () => {
    setBusy(true);
    setError(null);
    try {
      const { buildReportPdf } = await import("../../lib/report");
      const bytes = await buildReportPdf(summary);
      if (!live.current) return;
      const url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
      setDownload({ url, from: summary });
      const link = document.createElement("a");
      link.href = url;
      link.download = filename;
      document.body.append(link);
      link.click();
      link.remove();
    } catch (cause) {
      if (live.current) setError(cause instanceof Error ? cause.message : "PDF export failed.");
    } finally {
      if (live.current) setBusy(false);
    }
  };

  const filename = `mscience-kalshi-report-${summary.generatedAt}-${summary.errorBase}-${summary.provenance.runId.slice(0, 8)}.pdf`;
  return <div className="report-export">
    {download?.from === summary ? <a className="report-download" href={download.url} download={filename}>Download PDF</a> :
      <button className="report-download" type="button" onClick={() => void exportPdf()} disabled={busy}>{busy ? "Preparing PDF…" : "Download PDF"}</button>}
    {error && <p role="alert">{error}</p>}
  </div>;
}
