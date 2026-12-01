// The downloadable study report: a plain summary object in, PDF bytes out. Pure (no React, no fetch, no DOM),
// so it runs in node for checks. Built with pdf-lib and the PDF-standard Times family (no font files embedded).
// Charts are drawn from the numbers with lines, rectangles and circles. The bytes never leave the browser until
// the person downloads them. Colors are the light-theme values of the tokens in src/styles.css.

import { PDFDocument, PDFString, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import { errorBaseInfo, errorBaseSentence, errorName, errTxt, MASE_MIN_CHANGES, NEEDS, signedErrTxt, tickTxt, type ErrorBase } from "./errorBase";
import { MIN_REPORT_QUARTERS } from "./scoring";
import { FUNNEL_COLORS, FUNNEL_HEIGHT, funnelSegment } from "./reportFunnel";
import { REPORT_LIMITATIONS, REPORT_REFERENCES } from "./reportReferences";

export interface ReportGroup {
  label: string;
  /** Distinct contract-quarters in the group. */
  n: number;
  mErr: number | null; kErr: number | null;
  /** Share of the group where M Science was closer. */
  mCloser: number | null;
}
export interface BacktestVariant {
  label: string;
  publications: number; eligible: number; selected: number; settled: number; settledQuarters: number;
  /** Amount paid for contracts plus fees, dollars. */
  spent: number; pnl: number;
  /** pnl / spent; null when nothing settled. */
  roi: number | null;
  skipped: { label: string; n: number }[];
}
export interface ReportSummary {
  /** YYYY-MM-DD. */
  generatedAt: string;
  synthetic?: true;
  /** How Kalshi's number was read: "50% threshold" or "Distribution mean". */
  methodLabel: string;
  /** What every miss is divided by (errorBase.ts). */
  errorBase: ErrorBase;
  provenance: { runId: string; indexVersion: string; indexBuiltAt: string; analysisRevision: string };
  excluded: { quarters: number; estimates: number };
  rules: { spreadCapCents: number; staleHours: number; nearCloseHours: number; fiscalWindowDays: [number, number] };
  coverage: {
    rowsRead: number; rejected: number; duplicates: number; tickers: number;
    /** The matching funnel, contract-quarters at each step (2024 on). */
    funnel: { label: string; note: string; n: number }[];
    notLinkedSameQuarter: number; needsReview: number; suspectLinks: number | null;
    blocked: { why: string; n: number }[];
  };
  accuracy: {
    /** Contract-quarters and estimates with a reported number, scored. */
    quarters: number; estimates: number;
    /** Linked contract-quarters with a market estimate and a reported value that the error base cannot score. */
    noScale: number;
    mMedian: number | null; kMedian: number | null; mMean: number | null; kMean: number | null;
    mCloser: number; kCloser: number; ties: number;
    /** Paired test on M Science error minus Kalshi error, per contract-quarter (below 0 = M Science closer). */
    meanDiff: number | null; ci: [number, number] | null; p: number | null;
    side: { hits: number; n: number; p: number | null };
    byTiming: ReportGroup[]; byVolume: ReportGroup[];
  };
  backtest: null | {
    budget: number; feeRate: number; maxBookAgeHours: number; bookHistoryStart: string;
    variants: BacktestVariant[];
    /** Index of the agreed default rules. */
    standard: number;
    /** Value at decision time under the default rules (the Backtest tab's card): middle price vs payout, per decision. */
    value?: { n: number; avgMid: number | null; avgEdge: number | null; quarters: number; capturedPerContract: number | null };
  };
}

export const HINT_N = 30;

// ── text that the standard fonts can draw ──

const SWAP: Record<string, string> = {
  "−": "-", "≈": "~", "≥": ">=", "≤": "<=", "≠": "!=", "✓": "yes", "✔": "yes", "✕": "no", "✗": "no", "✖": "no",
  "‘": "'", "’": "'", "‚": "'", "“": '"', "”": '"', "„": '"', "→": "->", "←": "<-", "↔": "<->", "▲": "+", "▼": "-",
  "σ": "sigma", "α": "alpha", "₀": "0", "\n": " ", "\r": " ", "\t": " ", " ": " ", " ": " ", "​": "",
};
const WIN_ANSI_EXTRA = new Set("€ƒ…†‡ˆ‰Š‹ŒŽ•–—˜™š›œžŸ");

/** WinAnsi-only text for pdf-lib's standard fonts (it throws on anything else): known symbols become words, the rest is dropped. */
export function pdfSafe(s: string): string {
  let out = "";
  for (const ch of s.normalize("NFC")) {
    const swap = SWAP[ch];
    if (swap !== undefined) { out += swap; continue; }
    const c = ch.codePointAt(0)!;
    if ((c >= 0x20 && c <= 0x7e) || (c >= 0xa0 && c <= 0xff) || WIN_ANSI_EXTRA.has(ch)) out += ch;
  }
  return out;
}

// ── numbers in words ──

const pct = (v: number | null | undefined, d = 1) => (v === null || v === undefined || !Number.isFinite(v) ? "-" : `${(v * 100).toFixed(d)}%`);
const usd = (v: number) => `${v < 0 ? "-" : ""}$${Math.abs(v).toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
const signedUsd = (v: number) => `${v > 0 ? "+" : ""}${usd(v)}`;
const cents = (v: number | null, signed = false) => (v === null ? "-" : `${signed && v > 0 ? "+" : v < 0 ? "-" : ""}${Math.abs(v).toFixed(1)}¢`);
const payout = (e: { avgMid: number | null; avgEdge: number | null }) => (e.avgMid === null || e.avgEdge === null ? null : e.avgMid + e.avgEdge);
const pTxt = (p: number | null) => (p === null ? "p = -" : p < 0.001 ? "p < 0.001" : `p = ${p.toFixed(3)}`);
const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

// ── palette (light theme of src/styles.css) ──

const hex = (h: string) => rgb(parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255);
type Color = ReturnType<typeof rgb>;
const C = {
  ink: hex("#122943"), ink2: hex("#3d5466"), muted: hex("#566b7a"), grid: hex("#dbe5eb"), axis: hex("#a5b7c5"),
  panel: hex("#eaf1f4"), plain: hex("#718899"), kalshi: hex("#be4e29"), client: hex("#006c70"),
  good: hex("#006c70"), goodInk: hex("#006c70"), bad: hex("#a32d39"),
};

/** Round-number axis ticks from at or below lo to at or above hi; the first and last are the axis ends. */
function ticks(lo: number, hi: number, n = 5): number[] {
  if (!(hi > lo)) return [lo, lo + 1];
  const raw = (hi - lo) / n, mag = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw)!;
  const out: number[] = [];
  for (let i = Math.floor(lo / step + 1e-9); i <= Math.ceil(hi / step - 1e-9); i++) out.push(i === 0 ? 0 : i * step);
  return out;
}

// ── the document ──

const W = 612, H = 792, ML = 66, MR = 66, MT = 74, MB = 66, CW = W - ML - MR; // US Letter, points
const TITLE = "M Science estimates vs Kalshi prediction markets";

type Cell = string | { t: string; color?: Color; bold?: boolean };
interface Tok { t: string; f: PDFFont; glue: boolean }
type Swatch = "box" | "dot" | "line" | "x" | "diamond";

export async function buildReportPdf(s: ReportSummary): Promise<Uint8Array> {
  const eb = s.errorBase;
  const err = (v: number | null) => (v === null ? "-" : errTxt(v, eb)), sErr = (v: number | null) => (v === null ? "-" : signedErrTxt(v, eb));
  // Hyndman & Koehler [4] covers percentage errors and MASE, not the Steps ruler.
  const cite = (sentence: string) => (eb === "steps" ? sentence : sentence.replace(/\.$/, " [4]."));
  const doc = await PDFDocument.create();
  const R = await doc.embedFont(StandardFonts.TimesRoman);
  const B = await doc.embedFont(StandardFonts.TimesRomanBold);
  const I = await doc.embedFont(StandardFonts.TimesRomanItalic);
  const S = await doc.embedFont(StandardFonts.Helvetica);
  const SB = await doc.embedFont(StandardFonts.HelveticaBold);
  doc.setTitle(TITLE);
  doc.setSubject("Accuracy and backtest report");
  doc.setCreator("Prediction-market data explorer (local)");
  doc.setProducer("pdf-lib");
  doc.setCreationDate(new Date(`${s.generatedAt}T00:00:00Z`));

  let page: PDFPage = doc.addPage([W, H]);
  let y = H - MT;
  let figNo = 0;
  const newPage = () => { page = doc.addPage([W, H]); y = H - MT; };
  let measuring = false;
  const ensure = (h: number) => {
    if (!measuring && y - h < MB && y < H - MT) newPage();
  };
  // Lay out the block without emitting PDF operations before deciding where it fits.
  const keepTogether = (draw: () => void) => {
    const start = y;
    measuring = true;
    draw();
    const height = start - y;
    measuring = false;
    y = start;
    if (height <= H - MT - MB) ensure(height);
    draw();
  };

  const width = (t: string, f: PDFFont, size: number) => f.widthOfTextAtSize(t, size);
  const put = (t: string, x: number, yy: number, size: number, f: PDFFont = R, color: Color = C.ink, align: "l" | "r" | "c" = "l") => {
    const text = pdfSafe(t);
    if (!text) return 0;
    const w = width(text, f, size);
    if (!measuring) page.drawText(text, { x: align === "l" ? x : align === "r" ? x - w : x - w / 2, y: yy, size, font: f, color });
    return w;
  };
  /** Longest prefix that fits, with an ellipsis when cut. */
  const fit = (t: string, f: PDFFont, size: number, max: number) => {
    let text = pdfSafe(t);
    if (width(text, f, size) <= max) return text;
    while (text.length > 1 && width(`${text}…`, f, size) > max) text = text.slice(0, -1);
    return `${text.trimEnd()}…`;
  };
  const line = (x1: number, y1: number, x2: number, y2: number, color: Color = C.axis, thickness = 0.75, dash?: number[]) =>
    !measuring && page.drawLine({ start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, color, thickness, dashArray: dash });
  const rect = (x: number, yy: number, w: number, h: number, color: Color) => !measuring && page.drawRectangle({ x, y: yy, width: w, height: h, color });

  // `**bold**` inside a string switches to bold; punctuation right after a bold run stays attached to it.
  const tokens = (text: string, base: PDFFont): Tok[] => {
    const out: Tok[] = [];
    let prevSpace = true;
    pdfSafe(text).split("**").forEach((part, i) => {
      const f = i % 2 ? B : base;
      part.split(/(\s+)/).forEach((w, j) => {
        if (!w || /^\s+$/.test(w)) return;
        out.push({ t: w, f, glue: j === 0 && !prevSpace && out.length > 0 });
      });
      if (part) prevSpace = /\s$/.test(part);
    });
    return out;
  };
  const layout = (toks: Tok[], size: number, max: number, base: PDFFont): Tok[][] => {
    const space = width(" ", base, size), lines: Tok[][] = [[]];
    let x = 0;
    for (const tk of toks) {
      const w = width(tk.t, tk.f, size), gap = tk.glue || !lines.at(-1)!.length ? 0 : space;
      if (x + gap + w > max && lines.at(-1)!.length && !tk.glue) { lines.push([tk]); x = w; }
      else { lines.at(-1)!.push(tk); x += gap + w; }
    }
    return lines.filter((l) => l.length);
  };
  const drawLines = (lines: Tok[][], x0: number, size: number, lead: number, base: PDFFont, color: Color, onFirst?: (baseline: number) => void) => {
    if (measuring) { y -= lines.length * lead; return; }
    const space = width(" ", base, size);
    lines.forEach((ln, i) => {
      ensure(lead);
      const baseline = y - size * 0.92;
      if (i === 0) onFirst?.(baseline);
      let x = x0;
      ln.forEach((tk, j) => {
        if (j > 0 && !tk.glue) x += space;
        page.drawText(tk.t, { x, y: baseline, size, font: tk.f, color });
        x += width(tk.t, tk.f, size);
      });
      y -= lead;
    });
  };

  const para = (text: string, o: { size?: number; font?: PDFFont; color?: Color; indent?: number; gap?: number; bullet?: boolean } = {}) => {
    const size = o.size ?? 11, base = o.font ?? R, indent = (o.indent ?? 0) + (o.bullet ? 14 : 0);
    const lines = layout(tokens(text, base), size, CW - indent, base);
    ensure(lines.length * size * 1.36 + (o.gap ?? 6));
    drawLines(lines, ML + indent, size, size * 1.36, base, o.color ?? C.ink,
      o.bullet ? (bl) => put("•", ML + indent - 11, bl, size, R, C.ink2) : undefined);
    y -= o.gap ?? 6;
  };
  const bullet = (text: string) => para(text, { bullet: true, gap: 3 });

  /** `keep` = room needed below the heading, so it never sits alone at the bottom of a page. */
  const heading = (text: string, level: 1 | 2 = 1, keep = 70) => {
    const size = level === 1 ? 15 : 12;
    ensure(size + keep);
    y -= level === 1 ? 12 : 6;
    put(text, ML, y - size, size, SB);
    y -= size + (level === 1 ? 6 : 6);
    if (level === 1) { line(ML, y, ML + CW, y, C.axis, 0.75); y -= 10; }
  };

  const swatch = (kind: Swatch, x: number, cy: number, color: Color) => {
    if (kind === "box") rect(x, cy - 4, 9, 8, color);
    else if (kind === "dot") page.drawCircle({ x: x + 4.5, y: cy, size: 3.4, color });
    else if (kind === "line") line(x, cy, x + 14, cy, color, 2);
    else if (kind === "x") { line(x + 1, cy - 3.5, x + 8, cy + 3.5, color, 1.6); line(x + 1, cy + 3.5, x + 8, cy - 3.5, color, 1.6); }
    else page.drawSvgPath("M 0 -4.5 L 4.5 0 L 0 4.5 L -4.5 0 Z", { x: x + 4.5, y: cy, color });
    return kind === "line" ? 14 : 9;
  };
  /** One-row chart key: swatch + words, as every dashboard chart has. */
  const legend = (items: { kind: Swatch; color: Color; label: string }[], x: number, cy: number) => {
    let cx = x;
    for (const it of items) { cx += swatch(it.kind, cx, cy, it.color) + 4; cx += put(it.label, cx, cy - 3, 9, R, C.ink2) + 14; }
  };
  const figure = (h: number, caption: string, draw: (x: number, top: number, w: number, h: number) => void) => {
    const cap = layout(tokens(`**Figure ${figNo + 1}.** ${caption}`, I), 9.5, CW, I);
    ensure(h + cap.length * 12.5 + 16);
    if (!measuring) {
      figNo++;
      draw(ML, y, CW, h);
    }
    y -= h + 6;
    drawLines(cap, ML, 9.5, 12.5, I, C.ink2);
    y -= 10;
  };

  const table = (cols: { head: string; w: number; align?: "l" | "r" }[], rows: Cell[][], size = 9.5) => {
    const rh = size + 6;
    ensure(rh * (Math.min(rows.length, 12) + 1) + 12); // a short table stays on one page
    const head = () => {
      ensure(rh * 2.2);
      line(ML, y, ML + CW, y, C.ink, 0.9);
      let x = ML;
      for (const c of cols) { put(fit(c.head, B, size, c.w - 8), c.align === "r" ? x + c.w - 4 : x + 4, y - size - 1.5, size, B, C.ink, c.align === "r" ? "r" : "l"); x += c.w; }
      y -= rh;
      line(ML, y, ML + CW, y, C.axis, 0.6);
    };
    head();
    rows.forEach((r, i) => {
      if (!measuring && y - rh < MB) { newPage(); head(); }
      if (i % 2) rect(ML, y - rh, CW, rh, C.panel);
      let x = ML;
      r.forEach((cell, j) => {
        const c = cols[j], o = typeof cell === "string" ? { t: cell } : cell, f = o.bold ? B : R;
        put(fit(o.t, f, size, c.w - 8), c.align === "r" ? x + c.w - 4 : x + 4, y - size - 1.5, size, f, o.color ?? C.ink, c.align === "r" ? "r" : "l");
        x += c.w;
      });
      y -= rh;
    });
    line(ML, y, ML + CW, y, C.ink, 0.9);
    y -= 12;
  };

  // ── charts ──

  /** Two bars per group (M Science, Kalshi) on one percent axis. */
  const groupedBars = (x: number, top: number, w: number, h: number, groups: ReportGroup[], unit: string) => {
    legend([{ kind: "box", color: C.client, label: "M Science, average miss" }, { kind: "box", color: C.kalshi, label: "Kalshi, average miss" }], x + 40, top - 8);
    const L = x + 40, T = top - 30, Bm = top - h + 34, pw = w - 40 - 6, ph = T - Bm;
    const vals = groups.flatMap((g) => [g.mErr, g.kErr]).filter((v): v is number => v !== null && Number.isFinite(v));
    const tk = ticks(0, Math.max(0.01, ...vals) * 1.12, 4), Y = (v: number) => Bm + (v / tk.at(-1)!) * ph;
    for (const t of tk) { line(L, Y(t), L + pw, Y(t), t === 0 ? C.axis : C.grid, t === 0 ? 0.9 : 0.6); put(eb === "pct" ? `${Math.round(t * 1000) / 10}%` : tickTxt(t, eb), L - 5, Y(t) - 3, 8.5, R, C.muted, "r"); }
    const slot = pw / groups.length, bw = Math.min(36, slot * 0.27);
    groups.forEach((g, i) => {
      const cx = L + slot * (i + 0.5);
      put(fit(g.label, R, 9.5, slot - 6), cx, Bm - 13, 9.5, R, C.ink, "c");
      put(fit(plural(g.n, unit), R, 8.5, slot - 6), cx, Bm - 24, 8.5, R, C.muted, "c");
      if (!g.n || g.mErr === null || g.kErr === null) { put("no data", cx, Bm + ph / 2, 9, I, C.muted, "c"); return; }
      ([[g.mErr, C.client, -1], [g.kErr, C.kalshi, 1]] as const).forEach(([v, color, side]) => {
        const bx = side < 0 ? cx - bw - 2 : cx + 2;
        rect(bx, Bm, bw, Math.max(0.8, Y(v) - Bm), color);
        put(err(v), bx + bw / 2, Y(v) + 3, 8.5, B, C.ink, "c");
      });
    });
  };

  const forest = (x: number, top: number, w: number, h: number, mean: number, ci: [number, number]) => {
    const bound = Math.max(0.02, Math.abs(mean), Math.abs(ci[0]), Math.abs(ci[1])) * 1.05;
    const tk = ticks(-bound, bound, 6), ext = Math.max(-tk[0], tk.at(-1)!);
    const left = x + 18, pw = w - 36, bottom = top - h + 24;
    const X = (v: number) => left + ((v + ext) / (2 * ext)) * pw;
    for (const t of tk) {
      line(X(t), bottom, X(t), top - 12, t === 0 ? C.ink : C.grid, t === 0 ? 1.1 : 0.6);
      put(eb === "pct" ? `${Math.round(t * 1000) / 10}` : tickTxt(t, eb), X(t), bottom - 12, 8.5, R, C.muted, "c");
    }
    const mid = top - 28;
    line(X(ci[0]), mid, X(ci[1]), mid, C.ink, 2.2);
    line(X(ci[0]), mid - 4, X(ci[0]), mid + 4, C.ink, 1);
    line(X(ci[1]), mid - 4, X(ci[1]), mid + 4, C.ink, 1);
    swatch("diamond", X(mean) - 4.5, mid, C.ink);
  };

  const a = s.accuracy, cov = s.coverage, bt = s.backtest;
  const standard = bt?.variants[bt.standard];
  const showAccuracy = a.quarters >= MIN_REPORT_QUARTERS;
  const showTrade = (v: BacktestVariant) => v.settledQuarters >= MIN_REPORT_QUARTERS;
  const suppressed = `Results are withheld for groups with fewer than ${MIN_REPORT_QUARTERS} contributing contract-quarters.`;

  // ── abstract ──
  rect(ML, y + 4, 30, 3, C.client);
  put(`${s.synthetic ? "Synthetic demonstration" : "Study report"} · generated ${s.generatedAt} · Kalshi method: ${s.methodLabel} · Error base: ${errorBaseInfo(eb).label}`, ML, y - 9, 9.5, S, C.muted);
  y -= 20;
  drawLines(layout(tokens(TITLE, SB), 27, CW, SB), ML, 27, 31, SB, C.ink);
  y -= 5;
  line(ML, y, ML + CW, y, C.ink, 1.2);
  y -= 10;
  heading("Abstract");
  para(s.synthetic
    ? "This demonstration uses synthetic forecast, market, and order book records to exercise the paired accuracy and historical trading workflows."
    : "This study compares M Science forecasts with what Kalshi prices implied at the time of each update. Both forecasts are evaluated against the same reported company metric. A historical trading simulation estimates the return from trading on the M Science forecast using stored order books.");
  if (standard && showTrade(standard)) {
    const bh = 62;
    rect(ML, y - bh, CW, bh, C.panel);
    rect(ML, y - bh, 3, bh, standard.pnl >= 0 ? C.good : C.bad);
    put(`Agreed default backtest · ${standard.label}`, ML + 16, y - 18, 10.5, B, C.ink);
    put(`${signedUsd(standard.pnl)} net profit and ${pct(standard.roi)} return`, ML + 16, y - 43, 16, B, standard.pnl >= 0 ? C.goodInk : C.bad);
    put(`${standard.settledQuarters} quarters · ${standard.settled} resolved updates`, ML + CW - 12, y - 18, 9, R, C.ink2, "r");
    y -= bh + 12;
  } else {
    bullet(`Agreed default backtest: ${standard?.settledQuarters ?? 0} contract-quarters with resolved trades. ${suppressed}`);
  }
  bullet(`Accuracy sample: **${plural(a.quarters, "contract-quarter")}** and **${plural(a.estimates, "paired publication")}**. A contract-quarter is one company, metric and fiscal period.${a.noScale ? ` ${plural(a.noScale, "further linked contract-quarter")} could not be scored because ${errorBaseInfo(eb).label} needs ${NEEDS[eb]}.` : ""}`);
  if (showAccuracy) {
    bullet(`Median ${errorName(eb)}: **${err(a.mMedian)}** for M Science and **${err(a.kMedian)}** for Kalshi. M Science was closer for ${a.mCloser} quarters, Kalshi for ${a.kCloser}, with ${a.ties} ties.`);
    bullet(`Mean paired error difference (M Science minus Kalshi): **${sErr(a.meanDiff)}**${a.ci ? ` (95% CI ${sErr(a.ci[0])} to ${sErr(a.ci[1])}; ${pTxt(a.p)})` : ""}.`);
  } else bullet(suppressed);
  if (a.quarters < HINT_N) para(`**Small sample.** With fewer than ${HINT_N} contract-quarters, treat accuracy estimates and tests as exploratory.`, { font: I, size: 10.5, color: C.bad });
  para("The sample covers only metrics with eligible Kalshi markets. Simulated returns depend on historical data coverage and assumptions about order execution.", { size: 10.5, color: C.ink2 });

  // ── 1. coverage ──
  newPage();
  heading("1. Data and matching coverage");
  para(`**Unit counted.**  An estimate record is one candidate forecast update. Long-form exports are converted to estimate records before this count. Of **${plural(cov.rowsRead, "estimate record")}**, ingest rejected ${cov.rejected} and removed ${cov.duplicates} under the duplicate-observation or earnings-date rules. Accepted estimate rows covered ${plural(cov.tickers, "ticker")}. The funnel counts distinct contract-quarters from 2024 onward and includes matches without a usable Kalshi forecast or actual.`);
  if (cov.funnel.length) figure(170, "Matching stages from the full input to linked events. Labels give exact counts and share of the initial input. The taper shows stage order.", (x, top, w) => {
    const stages = cov.funnel.length;
    const slot = w / stages;
    const initial = cov.funnel[0].n;
    cov.funnel.forEach(({ label, note, n }, i) => {
      const cx = x + slot * (i + 0.5);
      page.drawSvgPath(funnelSegment(i, stages, w), { x, y: top, color: hex(FUNNEL_COLORS[Math.min(i, FUNNEL_COLORS.length - 1)]) });
      const share = initial ? pct(n / initial) : "-";
      put(`${n.toLocaleString("en-US")}  ·  ${share}`, cx, top - FUNNEL_HEIGHT - 7, 10.5, SB, C.ink, "c");
      put(fit(label, B, 9.5, slot - 8), cx, top - FUNNEL_HEIGHT - 23, 9.5, B, C.ink, "c");
      layout(tokens(note, I), 8.5, slot - 12, I).forEach((row, j) => {
        put(row.map(({ t }) => t).join(" "), cx, top - FUNNEL_HEIGHT - 36 - j * 11, 8.5, I, C.muted, "c");
      });
    });
  });
  bullet(`${plural(cov.notLinkedSameQuarter, "contract-quarter")} had a Kalshi event for the same company and fiscal period and remained unlinked. ${plural(cov.needsReview, "candidate")} were flagged for manual review.`);
  if (cov.suspectLinks === null) bullet("Settlement-link checks were still pending when this report was built.");
  else bullet(`Settlement checks flagged ${plural(cov.suspectLinks, "potential mismatch", "potential mismatches")} that had yet to be manually excluded.`);
  const blockedN = cov.blocked.reduce((t, b) => t + b.n, 0);
  if (blockedN) {
    bullet(`Safety checks blocked ${plural(blockedN, "unlinked contract-quarter")}.`);
    for (const b of cov.blocked) para(`${b.why}: ${b.n}`, { indent: 14, bullet: true, size: 10.5, gap: 2 });
  }
  if (s.excluded.quarters) bullet(`Manual exclusions covered ${plural(s.excluded.quarters, "contract-quarter")} and ${plural(s.excluded.estimates, "linked publication")}. They apply to accuracy and backtesting. The matching funnel covers the full input.`);

  // ── 2. accuracy ──
  newPage();
  heading("2. Forecast accuracy");
  para(`**Error base: ${errorBaseInfo(eb).label}.** ${cite(errorBaseSentence(eb))} Average each forecaster's scaled misses within the period using the same updates. Give each period equal weight. The paired difference subtracts Kalshi's error from M Science's error, in ${eb === "pct" ? "percentage points" : errorBaseInfo(eb).unit}. Negative values favor M Science. Within a period both forecasters are divided by the same number, so the base never changes which was closer; it sets how much each period weighs.`);
  if (showAccuracy) {
    table([{ head: "", w: 175 }, { head: "M Science", w: 79, align: "r" }, { head: "Kalshi", w: 75, align: "r" }, { head: "Difference", w: CW - 329, align: "r" }], [
      [`Median ${errorName(eb)}`, err(a.mMedian), err(a.kMedian), sErr(a.mMedian !== null && a.kMedian !== null ? a.mMedian - a.kMedian : null)],
      [`Mean ${errorName(eb)}`, err(a.mMean), err(a.kMean), sErr(a.meanDiff)],
      ["Quarters with smaller error", String(a.mCloser), String(a.kCloser), `${a.ties} tied`],
      ["95% CI for mean paired difference", "", "", a.ci ? `${sErr(a.ci[0])} to ${sErr(a.ci[1])}` : "-"],
      ["Two-sided paired t-test", "", "", pTxt(a.p)],
    ]);
    if (a.meanDiff !== null && a.ci) {
      const mean = a.meanDiff, ci = a.ci;
      figure(75, `Mean paired difference (diamond) and its 95% confidence interval, in ${eb === "pct" ? "percentage points" : errorBaseInfo(eb).unit}. Zero is the reference for equal average errors.`, (x, top, w, h) => forest(x, top, w, h, mean, ci));
    }
    if (a.side.n >= MIN_REPORT_QUARTERS) {
      para(`Direction check: M Science pointed to the correct side of Kalshi in ${a.side.hits} of ${a.side.n} non-tied contract-quarters (${pct(a.side.hits / a.side.n, 0)}). The exact two-sided binomial test compares the hit rate with 50% (${pTxt(a.side.p)}).`, { size: 10.5 });
    } else para(`Direction check: ${plural(a.side.n, "non-tied contract-quarter")}. ${suppressed}`, { size: 10.5 });
  } else para(suppressed);

  for (const { title, description, groups } of [
    { title: "By time before the company report", description: "Elapsed 24-hour days from the market observation cutoff to midnight UTC on the indexed public report day. The windows use cutoffs at 3, 7, 14, 30, 60 and 90 days. Each upper bound and the overall 3-day floor are inclusive. Revisions within a window are averaged by quarter. A quarter can contribute to multiple windows.", groups: a.byTiming },
    { title: "By trading volume", description: "Contract-quarters are ranked into thirds by cumulative contracts traded across strikes through each observation cutoff, averaged over paired publications in the quarter.", groups: a.byVolume },
  ]) {
    keepTogether(() => {
      heading(title, 2, 105);
      para(description, { size: 10.5 });
      const release = showAccuracy && groups.every((g) => g.n === 0 || g.n >= MIN_REPORT_QUARTERS);
      if (!release) para(suppressed, { size: 10, color: C.ink2 });
      else if (groups.some((g) => g.n)) figure(190, `Mean ${errorName(eb)} by group. Lower bars indicate smaller errors.`, (x, top, w, h) => groupedBars(x, top, w, h, groups, "quarter"));
      table([{ head: "Group", w: 178 }, { head: "Quarters", w: 55, align: "r" }, { head: "M Science closer", w: 85, align: "r" }, { head: "M Science error", w: 81, align: "r" }, { head: "Kalshi error", w: CW - 399, align: "r" }],
        groups.map((g) => [g.label, String(g.n), release ? pct(g.mCloser, 0) : "-", release ? err(g.mErr) : "-", release ? err(g.kErr) : "-"]));
    });
  }

  // ── 3. backtest ──
  newPage();
  heading("3. Historical trading simulation");
  if (!bt || !standard) para("There were no eligible linked publications for the simulation.");
  else {
    para("The simulation tests a rule for trading on each M Science forecast update. A strike is the threshold named in a Kalshi contract. YES pays $1 if the reported outcome exceeds that threshold. NO pays $1 otherwise.");
    heading("Eligibility and execution", 2, 86);
    bullet(`**Require a verified publication time.** Use linked above-threshold markets and verified times from the study-format file. Require publication before midnight UTC on the indexed report day when known. The local Predexon order book archive [3] begins ${bt.bookHistoryStart}. Coverage varies by market.`);
    bullet(`**Read the order book.** For each strike, use the newest snapshot at or before publication, at most ${bt.maxBookAgeHours} hours old. The order book records offers and how many contracts each offer can supply.`);
    bullet("**Choose a side.** Buy YES when the forecast exceeds the strike or NO when it falls below. Skip that strike when the two are equal.");
    bullet(`**Simulate purchases.** The agreed default is ${standard.label}, with both price bounds excluded. Take the cheapest eligible offers across strikes first, up to the recorded number of contracts and a fresh ${usd(bt.budget)} budget per update, including fees. At equal prices, start with the strike farther from the forecast.`);
    bullet(`**Charge fees.** For each purchase, multiply ${Math.round(bt.feeRate * 100)}% by the number of contracts bought, the price in dollars, and one minus that price. Round the fee up to the nearest cent.`);
    bullet("**Resolve and measure returns.** Use the recorded Kalshi outcome when available. Otherwise apply the strike rule to the reported value. Include an update in the return only when all its purchases have a known outcome.");
    const resultsTable = (variants: BacktestVariant[]) => table([
      { head: "Trading rules", w: 155 }, { head: "Resolved updates", w: 82, align: "r" }, { head: "Quarters", w: 48, align: "r" }, { head: "Spent", w: 61, align: "r" }, { head: "Net profit", w: 64, align: "r" }, { head: "Return", w: CW - 410, align: "r" },
    ], variants.map((v) => [v.label, String(v.settled), String(v.settledQuarters), showTrade(v) ? usd(v.spent) : "-", showTrade(v) ? signedUsd(v.pnl) : "-", showTrade(v) ? pct(v.roi) : "-"]));
    keepTogether(() => {
      heading("Default simulation results", 2, 125);
      para(`The default considered ${plural(standard.publications, "linked update")}. Of these, ${standard.eligible} met the eligibility rules, ${standard.selected} were selected, and ${standard.settled} had purchases that all resolved. Those resolved updates span ${standard.settledQuarters} contract-quarters.`, { size: 10.5 });
      for (const skip of standard.skipped) para(`${skip.label}: ${skip.n}`, { indent: 14, bullet: true, size: 10, gap: 1 });
      resultsTable([standard]);
      para("Spent is the cost of the purchases plus fees. Net profit is settlement payout minus spending. Return divides net profit by the amount spent.", { size: 10.5 });
    });
    keepTogether(() => {
      heading("Retrospective sensitivity analysis", 2, 185);
      para(`These variants change the price band or publication selection on the same historical sample. They provide sensitivity checks and have no independent validation. ${suppressed}`, { size: 10.5 });
      resultsTable(bt.variants.filter((_, i) => i !== bt.standard));
      const reportable = bt.variants.filter((variant) => showTrade(variant) && variant.roi !== null);
      if (reportable.length > 1) {
        const extent = Math.max(0.01, ...reportable.map((variant) => Math.abs(variant.roi!)));
        figure(32 + reportable.length * 22, "Net return on simulated spending, including fees. The teal bar marks the default rules. Variants reuse historical outcomes. Only settings meeting the reporting threshold are shown.", (x, top, w, h) => {
          const plotLeft = x + 180, plotWidth = w - 237;
          const X = (value: number) => plotLeft + (value + extent) / (2 * extent) * plotWidth;
          const zero = X(0);
          line(zero, top - h + 8, zero, top - 16, C.axis);
          put("0%", zero, top - 11, 8.5, R, C.muted, "c");
          reportable.forEach((variant, i) => {
            const row = top - 30 - i * 22;
            const roi = variant.roi!;
            const end = X(roi);
            const baseline = variant === standard;
            put(fit(variant.label, baseline ? B : R, 10, 172), x, row - 3, 10, baseline ? B : R);
            if (end !== zero) rect(Math.min(zero, end), row - 4, Math.abs(end - zero), 8, baseline ? C.client : C.plain);
            put(pct(roi), x + w, row - 3, 9.5, baseline ? B : R, C.ink, "r");
          });
        });
        const highest = Math.max(...reportable.map((variant) => variant.roi!));
        const leaders = reportable.filter((variant) => variant.roi === highest);
        const names = leaders.length === reportable.length ? "All displayed settings tied" : leaders.map((variant) => variant.label).join(" / ");
        para(`Highest observed return among reportable settings, including the default: ${pct(highest)}. ${names}. Ranking used the same historical outcomes.`, { size: 10.5 });
      }
    });
    const v = bt.value;
    if (v) {
      keepTogether(() => {
        heading("Realized payout minus midpoint", 2, 92);
        para("For each strike with an outcome, a two-sided book and a qualifying ask, subtract the decision-time midpoint from the realized payout (100¢ or 0¢). The YES midpoint averages the best YES bid and ask. The NO midpoint is 100¢ minus that. Each eligible publication-strike counts once, regardless of fill size. Related strikes and revisions can move together.");
        if (v.quarters >= MIN_REPORT_QUARTERS) {
          para(`Across ${v.n} strike decisions in ${v.quarters} quarters, the mean midpoint was ${cents(v.avgMid)}, the mean payout was ${cents(payout(v))}, and the mean difference was ${cents(v.avgEdge, true)} per $1 contract before fees.`);
        } else para(`Midpoints were available for decisions in ${plural(v.quarters, "contract-quarter")}. ${suppressed}`);
        if (showTrade(standard)) para(`Simulated net profit per contract bought and resolved, including fees, was ${cents(v.capturedPerContract, true)}.`);
      });
    }
  }

  // ── 4. methods ──
  newPage();
  heading("4. Methods and reproducibility");
  keepTogether(() => {
    heading("Linking and timing requirements", 2);
    bullet("Match by company, metric definition, and fiscal period. Check that the metric and strike units agree.");
    bullet(`For trusted fiscal period ends, require the indexed report day or, if unavailable, settlement to occur ${s.rules.fiscalWindowDays[0]}–${s.rules.fiscalWindowDays[1]} days later.`);
    bullet("Require the forecast or consensus to fall within the strike range, allowing a margin equal to the larger of the range's width and 25% of the largest absolute strike.");
    bullet("Set the market observation cutoff to the supplied timestamp. Raw export timestamps are proxies. When the record provides only a date, use 23:59 New York time on the preceding day.");
    bullet(`When Kalshi's close is known, require an exact and verified cutoff more than ${s.rules.nearCloseHours} hours before close. Date-only and unverified cutoffs must precede close.`);

  });
  keepTogether(() => {
    heading("Estimating the Kalshi forecast", 2);
    bullet(`**Select one price per strike.** Use the midpoint of the latest two-sided quote at or before the cutoff when the spread is at most ${s.rules.spreadCapCents}¢. Otherwise use the last trade at or before the cutoff [2].`);
    bullet(`**Exclude stale and missing prices.** Discard selected prices more than ${s.rules.staleHours} hours old. Require at least two remaining strike prices.`);
    bullet("**Pool adjacent strikes when prices rise with the threshold.** A higher threshold should be harder to exceed. Average the pooled prices, weighting by contracts traded through the cutoff (minimum weight one). Bound the smoothed prices to 1–99¢.");
    bullet(s.methodLabel === "50% threshold"
      ? "**Read the 50% threshold.** Interpolate between the strikes that bracket 50¢. If the smoothed prices do not reach 50¢ within the observed strike range, this method provides no forecast."
      : "**Estimate the distribution mean.** Convert the smoothed exceedance probabilities to normal quantiles and regress those quantiles on strike. Take the negative intercept divided by the slope. A positive slope is required.");

  });
  keepTogether(() => {
    heading("Statistical analysis", 2);
    bullet(`**Error base (${errorBaseInfo(eb).label}).** ${cite(errorBaseSentence(eb))}`);
    bullet(`Include a paired update when both forecasts are available, the reported value is finite, and the error base is defined for it${eb === "pct" ? " (a nonzero reported value)" : eb === "steps" ? " (a ladder with two or more strikes)" : ` (at least ${MASE_MIN_CHANGES} earlier same-period-last-year changes)`}. Average the paired errors within each quarter before testing the mean difference.`);
    bullet("For the direction check, subtract the Kalshi forecast from the M Science forecast and from the reported value. Scale both gaps by the error base and average each gap within the quarter. Count matching signs as hits and omit ties. Test the hit rate against 50%.");
    bullet(`The report publishes aggregate outcomes and sample counts. ${suppressed}`);

  });
  keepTogether(() => {
    heading("Data and reproducibility", 2);
    para(`Run ID ${s.provenance.runId}. Analysis revision ${s.provenance.analysisRevision}. Kalshi match index ${s.provenance.indexVersion}, built ${s.provenance.indexBuiltAt}.`, { size: 10 });

  });
  keepTogether(() => {
    heading("5. Limitations");
    for (const { title, detail } of REPORT_LIMITATIONS) bullet(`**${title}.** ${detail}`);

  });
  heading("6. References");
  if (s.synthetic) para("These references describe the production inputs and methods. The demonstration uses synthetic data.", { size: 10 });
  for (const { id, title, detail, url } of REPORT_REFERENCES) {
    keepTogether(() => {
      para(`[${id}] **${title}** ${detail}`, { size: 10, gap: url ? 2 : 7 });
      if (url) {
        ensure(14);
        const x = ML + 14, baseline = y - 9;
        const linkWidth = put(url, x, baseline, 9, S, C.client);
        const annotation = doc.context.obj({
          Type: "Annot", Subtype: "Link", Rect: [x, baseline - 2, x + linkWidth, baseline + 8],
          Border: [0, 0, 0], A: { S: "URI", URI: PDFString.of(url) },
        });
        if (!measuring) page.node.addAnnot(doc.context.register(annotation));
        y -= 18;
      }
    });
  }

  // ── running header and page numbers ──
  const pages = doc.getPages();
  pages.forEach((p, i) => {
    page = p;
    if (i > 0) { put(TITLE, ML, H - 44, 8.5, I, C.muted); put(s.generatedAt, W - MR, H - 44, 8.5, I, C.muted, "r"); line(ML, H - 50, W - MR, H - 50, C.grid, 0.6); }
    put(`Page ${i + 1} of ${pages.length}`, W / 2, 34, 9, R, C.muted, "c");
  });
  return doc.save();
}
