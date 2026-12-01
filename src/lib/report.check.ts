// Synthetic report QA. Set AIBG_REPORT_FIXTURE_PDF to also write the rendered fixture to that path.
import { writeFileSync } from "node:fs";
import { PDFArray, PDFDocument, PDFRawStream, decodePDFRawStream } from "pdf-lib";
import { buildReportPdf, pdfSafe, type BacktestVariant, type ReportSummary } from "./report";

const ok = (condition: boolean, what: string) => { if (!condition) throw new Error(`FAIL: ${what}`); };

ok(pdfSafe("−5% ≈ ✓ ✕ ≥ “q” ‘s’") === "-5% ~ yes no >= \"q\" 's'", "known substitutions");
ok(pdfSafe("café – 50¢ · ×") === "café – 50¢ · ×", "WinAnsi characters");
ok(pdfSafe("a😀b中c") === "abc", "remove unsupported characters safely");

const variant = (label: string, pnl: number, settledQuarters = 8): BacktestVariant => ({
  label, publications: 14, eligible: 13, selected: 13, settled: 10, settledQuarters, spent: 4000, pnl, roi: pnl / 4000,
  skipped: [{ label: "Before order-book history began", n: 1 }, { label: "No qualifying fill", n: 2 }, { label: "Outcomes still unknown", n: 1 }],
});
const summary: ReportSummary = {
  generatedAt: "2026-11-30", synthetic: true, methodLabel: "50% threshold", errorBase: "pct",
  provenance: { runId: "synthetic-run-id", indexVersion: "synthetic-index", indexBuiltAt: "2026-11-30T00:00:00Z", analysisRevision: "synthetic-revision" },
  excluded: { quarters: 1, estimates: 2 },
  rules: { spreadCapCents: 10, staleHours: 24, nearCloseHours: 48, fiscalWindowDays: [0, 75] },
  coverage: {
    rowsRead: 120, rejected: 2, duplicates: 3, tickers: 12,
    funnel: [{ label: "In the file, 2024 on", note: "contract-quarters", n: 40 }, { label: "Company is on Kalshi", note: "public markets", n: 30 }, { label: "Same quarter on Kalshi", note: "event present", n: 22 }, { label: "Linked to a Kalshi event", note: "safety checks passed", n: 15 }],
    notLinkedSameQuarter: 7, needsReview: 2, suspectLinks: 1, blocked: [{ why: "Estimate too close to market close", n: 2 }],
  },
  accuracy: {
    quarters: 12, estimates: 24, noScale: 3, mMedian: 0.031, kMedian: 0.052, mMean: 0.04, kMean: 0.06, mCloser: 7, kCloser: 4, ties: 1,
    meanDiff: -0.02, ci: [-0.04, 0.001], p: 0.06, side: { hits: 7, n: 11, p: 0.55 },
    byTiming: [{ label: "90–61 days before", n: 7, mErr: 0.05, kErr: 0.07, mCloser: 0.6 }, { label: "60–31 days before", n: 0, mErr: null, kErr: null, mCloser: null }, { label: "30–15 days before", n: 6, mErr: 0.02, kErr: 0.03, mCloser: 0.55 }, { label: "14–8 days before", n: 5, mErr: 0.07, kErr: 0.03, mCloser: 0.55 }, { label: "7–3 days before", n: 5, mErr: 0.02, kErr: 0.03, mCloser: 0.55 }],
    byVolume: [{ label: "Lower third", n: 4, mErr: 0.123456, kErr: 0.09, mCloser: 1 }, { label: "Middle third", n: 4, mErr: 0.03, kErr: 0.05, mCloser: 0.67 }, { label: "Upper third", n: 4, mErr: 0.02, kErr: 0.02, mCloser: 0.5 }],
  },
  backtest: {
    budget: 1000, feeRate: 0.07, maxBookAgeHours: 24, bookHistoryStart: "2026-01-08",
    variants: [variant("10–90¢, every estimate", 310), variant("10–90¢, first per quarter", 120), variant("10–90¢, latest per quarter", 420),
      variant("20–80¢, every estimate", 240), variant("20–80¢, first per quarter", 550), variant("20–80¢, latest per quarter", 999, 4)],
    standard: 0,
    value: { quarters: 6, n: 12, avgEdge: -5, avgMid: 55, capturedPerContract: -8.2 },
  },
};

function extractPages(doc: PDFDocument) {
  return doc.getPages().map((page) => {
    const contents = page.node.Contents();
    const streams = contents instanceof PDFArray ? contents.asArray().map((ref) => doc.context.lookup(ref)) : [contents];
    return streams.flatMap((stream) => {
      if (!(stream instanceof PDFRawStream)) return [];
      const ops = Buffer.from(decodePDFRawStream(stream).decode()).toString("latin1");
      return [...ops.matchAll(/<([a-f\d]*)>\s*Tj/gi)].map((match) => Buffer.from(match[1], "hex").toString("latin1"));
    }).join(" ");
  });
}

const pdf = await buildReportPdf(summary);
ok(new TextDecoder().decode(pdf.slice(0, 5)) === "%PDF-", "PDF signature");
const doc = await PDFDocument.load(pdf);
const pages = extractPages(doc);
const content = pages.join(" ");
ok(pages.length >= 4 && pages.length <= 8, "report paginates");
ok(doc.getPages().every((p) => Math.round(p.getWidth()) === 612 && Math.round(p.getHeight()) === 792), "US Letter pages");
ok(doc.getTitle() === "M Science estimates vs Kalshi prediction markets", "document title");
ok(pages[0].includes("Synthetic demonstration") && pages[0].includes("Agreed default backtest") && pages[0].includes("$310") && pages[0].includes("Small sample"), "labeled fixture, default and sample caveat on first page");
ok(!pages[0].includes("$550") && !pages[0].includes("Data and matching coverage"), "abstract has its own page");
ok(pages.some((p) => p.includes("2. Forecast accuracy") && p.includes("Figure 2.") && p.includes("95% confidence interval")), "accuracy explanation and confidence interval share a page");
ok(pages.some((p) => p.includes("By time before the company report") && p.includes("Figure 3.") && p.includes("days before")), "lead-time heading, chart and table share a page");
ok(pages.some((p) => p.includes("Retrospective sensitivity analysis") && p.includes("Net return on simulated spending") && p.includes("Highest observed return")), "simulation explanation, chart and result share a page");
ok(pages.some((p) => p.includes("Matching stages") && p.includes("37.5%") && p.includes("Linked to a Kalshi event")), "funnel preserves stage labels and exact counts and shares");
ok(content.includes("Retrospective sensitivity analysis") && content.includes("$550"), "release eligible retrospective results only in sensitivity section");
ok(content.includes("Highest observed return") && !pages[0].includes("Highest observed return"), "rank reportable outcomes only in the sensitivity section");
ok(!content.includes("$999") && !content.includes("12.3%"), "suppress small backtest and volume subgroup outcomes");
ok(content.includes("synthetic-index") && content.includes("synthetic-revision"), "provenance appears in the report");
ok(doc.getPages().reduce((count, page) => count + (page.node.Annots()?.size() ?? 0), 0) === 4, "public references have clickable PDF annotations");
ok(content.includes("6. References") && content.includes("10.1016/j.ijforecast.2006.03.001") && content.includes("5. Limitations"), "sources and limitations accompany exported results");
ok(content.includes("Net return on simulated spending"), "sensitivity chart caption describes the measured return");
ok(content.includes("Manual exclusions") && content.includes("full input"), "exclusion scope is visible");
ok(!content.includes("Appendix") && !content.includes("Every quarter"), "individual outcomes remain outside the shareable report");

ok(content.includes("Error base: % of reported") && content.includes("-2.0 pp") && content.includes("Median absolute percentage error"), "% of reported base is labeled and in percentage points");
for (const [base, label, diff, unitWord] of [["steps", "Steps", "-0.02 steps", "Kalshi ladder steps"], ["mase", "MASE", "-0.02×", "typical yearly change"]] as const) {
  const text = extractPages(await PDFDocument.load(await buildReportPdf({ ...summary, errorBase: base }))).join(" ");
  ok(text.includes(`Error base: ${label}`) && text.includes(diff) && text.includes(unitWord), `${label} base: label, signed difference and unit appear`);
  ok(!text.includes("-2.0 pp") && !text.includes("Median absolute percentage error"), `${label} base: no leftover percentage wording`);
}
ok(content.includes("MASE"), "reference [4] names MASE");
ok(content.includes("3 further linked contract-quarters could not be scored"), "quarters the base cannot score are counted, not dropped silently");
ok(content.includes("are excluded [4].") && !content.includes("[1, 4]") && !content.includes("excluded. ["), "citation sits inside the sentence");

const limited = await buildReportPdf({
  ...summary, coverage: { ...summary.coverage, suspectLinks: null },
  accuracy: { ...summary.accuracy, quarters: 4 },
  backtest: { ...summary.backtest!, variants: [variant("10–90¢, every estimate", 1944, 4)], value: { ...summary.backtest!.value!, quarters: 4 } },
});
const limitedText = extractPages(await PDFDocument.load(limited)).join(" ");
ok(limitedText.includes("withheld") && limitedText.includes("still pending"), "disclose low sample size and unfinished settlement checks");
ok(!limitedText.includes("3.1%") && !limitedText.includes("$1,944") && !limitedText.includes("8.2¢"), "no small-sample outcomes");

const empty = await buildReportPdf({ ...summary, backtest: null, accuracy: { ...summary.accuracy, quarters: 0, estimates: 0, byTiming: [], byVolume: [] } });
ok(extractPages(await PDFDocument.load(empty)).some((p) => p.includes("no eligible linked publications")), "empty analysis remains readable");

if (process.env.AIBG_REPORT_FIXTURE_PDF) writeFileSync(process.env.AIBG_REPORT_FIXTURE_PDF, pdf);
console.log("report.check: all passed");
