import { useEffect, useRef, useState } from "react";
import { DEFAULT_RULES, PUB_STATUS_LABEL, runStage1, valueAtDecision, type Stage1Summary } from "../../lib/backtest";
import { BOOK_HISTORY_START } from "../../lib/books";
import { byPeriod, byVolume, perQuarter, summarize, type Summary } from "../../lib/breakouts";
import { median } from "../../lib/estimateStats";
import { runMkTests } from "../../lib/mkTests";
import type { PipelineResult } from "../../lib/pipeline";
import { loadPublications } from "../../lib/publications";
import type { BacktestVariant, ReportGroup, ReportSummary } from "../../lib/report";
import { comparisonInputs, K_METHODS, MIN_REPORT_QUARTERS, observations, type KMethod } from "../../lib/scoring";
import { NEAR_CLOSE_HOURS } from "../../lib/select";
import type { FunnelKey } from "./Funnel";
import "./report.css";

// The Report tab: gathers the numbers the other tabs show into a plain summary, and lib/report.ts turns it into a PDF.
// The PDF is a Blob in this tab's memory (shown in the browser's own viewer through a blob: URL) until the person
// downloads it. Nothing is sent anywhere; the order books it reads are public files on this machine.

export interface ReportInput {
  res: PipelineResult; method: KMethod; excluded: Set<string>;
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
export async function gatherReport({ res, method, excluded, funnel, likely, suspects, analysisRevision, indexBuiltAt }: ReportInput, today = new Date()): Promise<ReportSummary> {
  const tests = runMkTests(comparisonInputs(res, method, excluded));
  const g = tests.groups.find((x) => x.tier === "all" && x.vol === "all")!;
  const rows = tests.rows;
  // Side of Kalshi, timing and volume: the Results tab's headline (Headline.tsx).
  const obs = observations(res, method, excluded);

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
      selected: s.selected, settled: s.settled, settledQuarters: settledQuarters(results), spent: s.cost + s.fees, pnl: s.pnl, roi: s.roi,
      skipped: skipReasons.flatMap((key) => s.skipped[key] ? [{ label: PUB_STATUS_LABEL[key], n: s.skipped[key] }] : []) }));
    const standard = runs.findIndex((r) => r.standard);
    const results = runs[standard].results;
    const { n, avgMid, avgEdge, capturedPerContract } = valueAtDecision(results);
    backtest = { budget: DEFAULT_RULES.budget, feeRate: DEFAULT_RULES.feeRate, maxBookAgeHours: DEFAULT_RULES.maxBookAgeHours, variants, standard,
      bookHistoryStart: new Date(BOOK_HISTORY_START * 1000).toISOString().slice(0, 10),
      value: { n, avgMid, avgEdge, capturedPerContract,
        quarters: new Set(results.filter((r) => valueAtDecision([r]).n > 0).map((r) => r.pub.key)).size } };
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
      mMedian: rows.length ? median(rows.map((r) => r.absErrM)) : null, kMedian: rows.length ? median(rows.map((r) => r.absErrK)) : null,
      mMean: mean(rows.map((r) => r.absErrM)), kMean: mean(rows.map((r) => r.absErrK)),
      mCloser: rows.filter((r) => r.mMinusK < 0).length, kCloser: rows.filter((r) => r.mMinusK > 0).length, ties: rows.filter((r) => r.mMinusK === 0).length,
      // mkTests stores Kalshi error minus M Science error; flip it to "M Science minus Kalshi" like the Results tab.
      meanDiff: g.m.paired.meanD === null ? null : -g.m.paired.meanD, ci: g.m.paired.ci ? [-g.m.paired.ci[1], -g.m.paired.ci[0]] : null, p: g.m.paired.p,
      side: (({ hits, n, p }) => ({ hits, n, p }))(summarize(perQuarter(obs)).side),
      byTiming: byPeriod(obs).map((p) => group(p.period.label, p.quarters)),
      byVolume: byVolume(obs).groups.map((v) => group(v.label, v.summary)),
    },
    backtest,
  };
}

export function Report(props: ReportInput) {
  const { res, method, excluded, funnel, likely, suspects, analysisRevision, indexBuiltAt } = props;
  const [pdf, setPdf] = useState<{ url: string; name: string; from: ReportInput } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const live = useRef(true);
  const autoStarted = useRef(false);

  const build = async () => {
    setBusy(true); setErr(null); setPdf(null);
    try {
      const summary = await gatherReport(props);
      const { buildReportPdf } = await import("../../lib/report"); // pdf-lib loads only when a report is built
      const bytes = await buildReportPdf(summary);
      const url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
      if (!live.current) { URL.revokeObjectURL(url); return; }
      setPdf({ url, name: `mscience-kalshi-report-${summary.generatedAt}-${summary.provenance.runId.slice(0, 8)}.pdf`, from: props });
    } catch (e) { if (live.current) setErr(e instanceof Error ? e.message : "The report could not be built."); }
    finally { if (live.current) setBusy(false); }
  };
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  useEffect(() => {
    if (suspects === null || autoStarted.current) return;
    autoStarted.current = true;
    void build();
  }, [suspects]);
  useEffect(() => () => { if (pdf) URL.revokeObjectURL(pdf.url); }, [pdf]); // free the old PDF when replaced or the tab closes
  const stale = pdf !== null && (pdf.from.res !== res || pdf.from.method !== method || pdf.from.excluded !== excluded || pdf.from.funnel !== funnel
    || pdf.from.likely !== likely || pdf.from.suspects !== suspects || pdf.from.analysisRevision !== analysisRevision || pdf.from.indexBuiltAt !== indexBuiltAt);

  return <section className="card card-pad mt-report" aria-labelledby="report-title">
    <h3 id="report-title">Report</h3>
    <p>Build a PDF for external readers with aggregate results, sample counts, and methods. Accuracy and trading results require at least {MIN_REPORT_QUARTERS} contributing contract-quarters. Accuracy uses the selected Kalshi method across all tiers after manual exclusions. The backtest uses the agreed default and shows alternate rules as sensitivity checks. Matching coverage describes the full input from 2024 onward.</p>
    <div className="mt-report-bar">
      <button className="btn" onClick={() => void build()} disabled={busy || suspects === null}>{busy ? "Building…" : pdf ? "Build report again" : "Build report"}</button>
      {pdf && !stale && !busy && <a className="btn primary mt-report-dl" href={pdf.url} download={pdf.name}>Download PDF</a>}
    </div>
    {suspects === null && <p role="status">Checking settlement links before building the report…</p>}
    {stale && <p className="mt-warn">The analysis or link checks changed. Build the report again for the current results.</p>}
    {err && <p className="mt-warn"><b>The report could not be built.</b> {err}</p>}
    {pdf && !stale && !busy && <iframe className="mt-report-frame" src={pdf.url} title="Report preview" />}
  </section>;
}
