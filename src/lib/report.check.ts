// Self-check for lib/report.ts (synthetic numbers only): the PDF builds, reloads, paginates, and survives odd characters.
import { PDFDocument } from "pdf-lib";
import { buildReportPdf, pdfSafe, type ReportSummary } from "./report";

const ok = (c: boolean, what: string) => { if (!c) throw new Error(`FAIL: ${what}`); };

// ── sanitizing for the standard (WinAnsi) fonts ──
ok(pdfSafe("−5% ≈ ✓ ✕ ≥ “q” ‘s’") === "-5% ~ yes no >= \"q\" 's'", `swaps: got ${pdfSafe("−5% ≈ ✓ ✕ ≥ “q” ‘s’")}`);
ok(pdfSafe("café – 50¢ · ×") === "café – 50¢ · ×", "WinAnsi characters are kept");
ok(pdfSafe("a😀b中c") === "abc", "unencodable characters are dropped");

const T0 = Date.UTC(2026, 2, 1) / 1000;
const variant = (label: string, pnl: number) => ({
  label, band: "10-90c", use: "every", publications: 6, settled: 4, profitable: 3, losing: 1, spent: 4000, fees: 60, pnl, roi: pnl / 4000,
  skipped: { before_history: 1, no_book: 0, nothing_in_band: 1, unsettled: 0 },
  curve: [{ t: T0, pnl: 120, cum: 120 }, { t: T0 + 5 * 86400, pnl: -80, cum: 40 }, { t: T0 + 20 * 86400, pnl: 210, cum: 250 }, { t: T0 + 40 * 86400, pnl: 60, cum: 310 }],
});
const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ label: `DEMO${i}|DEMO Widgets − sold ≈ ✓|2026|Q${(i % 4) + 1}`, updates: 1 + (i % 3), mErr: 0.01 * (i % 7), kErr: 0.012 * (i % 5) }));
const summary = (n: number): ReportSummary => ({
  generatedAt: "2026-11-30", methodLabel: "50% threshold", excluded: { quarters: 1, estimates: 2 },
  rules: { spreadCapCents: 10, staleHours: 24, nearCloseHours: 72, fiscalWindowDays: [-21, 75] },
  coverage: {
    rowsRead: 120, rejected: 2, duplicates: 3, tickers: 12,
    funnel: [{ label: "In the file, 2024 on", note: "contract-quarters", n: 40 }, { label: "Company is on Kalshi", note: "−", n: 30 }, { label: "Same quarter on Kalshi", note: "≈", n: 22 }, { label: "Linked to a Kalshi event", note: "✓", n: n }],
    notLinkedSameQuarter: 4, needsReview: 2, suspectLinks: 1, blocked: [{ why: "Estimate within 72 hours of Kalshi closing", n: 2 }],
  },
  accuracy: {
    linkedQuarters: n, quarters: n, estimates: n * 2, mMedian: 0.031, kMedian: 0.052, mMean: 0.04, kMean: 0.06, mCloser: Math.ceil(n * 0.6), kCloser: Math.floor(n * 0.4), ties: 0,
    meanDiff: -0.02, ci: [-0.04, 0.001], p: 0.06, side: { hits: 7, n: 11, p: 0.55 },
    byTiming: [{ label: "90–31 days before", n: 5, mErr: 0.05, kErr: 0.07, mCloser: 0.6 }, { label: "30–15 days before", n: 0, mErr: null, kErr: null, mCloser: null }, { label: "14–3 days before", n: 9, mErr: 0.02, kErr: 0.03, mCloser: 0.55 }],
    byVolume: [{ label: "Low volume", sub: "1–10 contracts", n: 3, mErr: 0.03, kErr: 0.09, mCloser: 1 }, { label: "Middle", n: 3, mErr: 0.04, kErr: 0.05, mCloser: 0.67 }, { label: "High volume", n: 4, mErr: 0.02, kErr: 0.02, mCloser: 0.5 }],
    diffs: Array.from({ length: n }, (_, i) => ((i % 9) - 5) / 100),
  },
  backtest: { budget: 1000, feeRate: 0.07, maxBookAgeHours: 24, variants: [variant("10–90¢, every estimate", 310), variant("20–80¢, every estimate", 120)], best: 0, standard: 0,
    value: { n: 2, avgEdge: -5, avgMid: 55, medianEdge: -5, positiveShare: 0.5, noMid: 1, yes: { n: 2, avgEdge: -5, avgMid: 55 }, no: { n: 0, avgEdge: null, avgMid: null }, capturedPerContract: -8.2 } },
  rows: rows(n),
});

const small = await buildReportPdf(summary(12));
ok(new TextDecoder().decode(small.slice(0, 5)) === "%PDF-", "bytes start with %PDF-");
const doc = await PDFDocument.load(small);
const pagesSmall = doc.getPageCount();
ok(pagesSmall >= 4 && pagesSmall <= 8, `small report has 4-8 pages, got ${pagesSmall}`);
ok(doc.getPages().every((p) => Math.round(p.getWidth()) === 612 && Math.round(p.getHeight()) === 792), "US Letter pages");
ok(doc.getTitle() === "M Science estimates vs Kalshi prediction markets", "document title set");

const big = await PDFDocument.load(await buildReportPdf(summary(200)));
ok(big.getPageCount() >= pagesSmall + 3, `a 200-row appendix spills onto more pages (${big.getPageCount()} vs ${pagesSmall})`);

// a backtest whose decisions all lacked a two-sided book still builds
const noMid = summary(5);
await buildReportPdf({ ...noMid, backtest: { ...noMid.backtest!, value: { ...noMid.backtest!.value!, n: 0, avgEdge: null, avgMid: null, medianEdge: null, positiveShare: null, noMid: 4 } } });

// nothing scored and no backtest still builds
const empty = await buildReportPdf({ ...summary(0), backtest: null, rows: [], accuracy: { ...summary(0).accuracy, quarters: 0, mMedian: null, kMedian: null, diffs: [] } });
ok((await PDFDocument.load(empty)).getPageCount() >= 2, "empty report builds");

console.log("report.check: all passed");
