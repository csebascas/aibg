// The downloadable study report: a plain summary object in, PDF bytes out. Pure (no React, no fetch, no DOM),
// so it runs in node for checks. Built with pdf-lib and the PDF-standard Times family (no font files embedded).
// Charts are drawn from the numbers with lines, rectangles and circles. The bytes never leave the browser until
// the person downloads them. Colors are the light-theme values of the tokens in src/styles.css.

import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import type { ValueAtDecision } from "./backtest";

export interface ReportGroup {
  label: string; sub?: string;
  /** Estimates (timing) or contract-quarters (volume) in the group. */
  n: number;
  mErr: number | null; kErr: number | null;
  /** Share of the group where M Science was closer. */
  mCloser: number | null;
}
export interface BacktestVariant {
  label: string; band: string; use: string;
  publications: number; settled: number; profitable: number; losing: number;
  /** Amount paid for contracts plus fees, dollars. */
  spent: number; fees: number; pnl: number;
  /** pnl / spent; null when nothing settled. */
  roi: number | null;
  skipped: { before_history: number; no_book: number; nothing_in_band: number; unsettled: number };
  curve: { t: number; pnl: number; cum: number }[];
}
export interface ReportSummary {
  /** YYYY-MM-DD. */
  generatedAt: string;
  /** How Kalshi's number was read: "50% threshold" or "Distribution mean". */
  methodLabel: string;
  excluded: { quarters: number; estimates: number };
  rules: { spreadCapCents: number; staleHours: number; nearCloseHours: number; fiscalWindowDays: [number, number] };
  coverage: {
    rowsRead: number; rejected: number; duplicates: number; tickers: number;
    /** The matching funnel, contract-quarters at each step (2024 on). */
    funnel: { label: string; note: string; n: number }[];
    notLinkedSameQuarter: number; needsReview: number; suspectLinks: number;
    blocked: { why: string; n: number }[];
  };
  accuracy: {
    /** Contract-quarters linked to a Kalshi event (before anything is left out). */
    linkedQuarters: number;
    /** Contract-quarters and estimates with a reported number, scored. */
    quarters: number; estimates: number;
    mMedian: number | null; kMedian: number | null; mMean: number | null; kMean: number | null;
    mCloser: number; kCloser: number; ties: number;
    /** Paired test on M Science error minus Kalshi error, per contract-quarter (below 0 = M Science closer). */
    meanDiff: number | null; ci: [number, number] | null; p: number | null;
    side: { hits: number; n: number; p: number | null };
    byTiming: ReportGroup[]; byVolume: ReportGroup[];
    /** M Science error minus Kalshi error, one per contract-quarter. */
    diffs: number[];
  };
  backtest: null | {
    budget: number; feeRate: number; maxBookAgeHours: number;
    variants: BacktestVariant[];
    /** Index of the best variant by return on money spent; -1 when none settled. */
    best: number;
    /** Index of the agreed default rules. */
    standard: number;
    /** Value at decision time under the default rules (the Backtest tab's card): middle price vs payout, per decision. */
    value?: ValueAtDecision;
  };
  /** Appendix: one row per scored contract-quarter. */
  rows: { label: string; updates: number; mErr: number; kErr: number }[];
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
const pts = (v: number) => `${(Math.abs(v) * 100).toFixed(1)}`;
const usd = (v: number) => `${v < 0 ? "-" : ""}$${Math.abs(v).toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
const signedUsd = (v: number) => `${v > 0 ? "+" : ""}${usd(v)}`;
const cents = (v: number | null, signed = false) => (v === null ? "-" : `${signed && v > 0 ? "+" : v < 0 ? "-" : ""}${Math.abs(v).toFixed(1)}¢`);
const payout = (e: { avgMid: number | null; avgEdge: number | null }) => (e.avgMid === null || e.avgEdge === null ? null : e.avgMid + e.avgEdge);
const pTxt = (p: number | null) => (p === null ? "p = -" : p < 0.001 ? "p < 0.001" : `p = ${p.toFixed(3)}`);
const luck = (p: number | null) => (p === null ? "not enough data for a test" : p < 0.05 ? "unlikely to be luck" : "could still be luck");
const day = (t: number) => new Date(t * 1000).toISOString().slice(0, 10);
const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

// ── palette (light theme of src/styles.css) ──

const hex = (h: string) => rgb(parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255);
type Color = ReturnType<typeof rgb>;
const C = {
  ink: hex("#0b0b0b"), ink2: hex("#52514e"), muted: hex("#6f6d68"), grid: hex("#e1e0d9"), axis: hex("#c3c2b7"),
  panel: hex("#f3f2ee"), plain: hex("#a9a79f"), kalshi: hex("#eb6834"), client: hex("#7c4dd6"),
  good: hex("#0ca30c"), goodInk: hex("#006300"), bad: hex("#d03b3b"), white: rgb(1, 1, 1),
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
  const doc = await PDFDocument.create();
  const R = await doc.embedFont(StandardFonts.TimesRoman);
  const B = await doc.embedFont(StandardFonts.TimesRomanBold);
  const I = await doc.embedFont(StandardFonts.TimesRomanItalic);
  doc.setTitle(TITLE);
  doc.setSubject("Accuracy and backtest report");
  doc.setCreator("Prediction-market data explorer (local)");
  doc.setProducer("pdf-lib");
  doc.setCreationDate(new Date(`${s.generatedAt}T00:00:00Z`));

  let page: PDFPage = doc.addPage([W, H]);
  let y = H - MT;
  let figNo = 0;
  const newPage = () => { page = doc.addPage([W, H]); y = H - MT; };
  const ensure = (h: number) => { if (y - h < MB) newPage(); };

  const width = (t: string, f: PDFFont, size: number) => f.widthOfTextAtSize(t, size);
  const put = (t: string, x: number, yy: number, size: number, f: PDFFont = R, color: Color = C.ink, align: "l" | "r" | "c" = "l") => {
    const text = pdfSafe(t);
    if (!text) return 0;
    const w = width(text, f, size);
    page.drawText(text, { x: align === "l" ? x : align === "r" ? x - w : x - w / 2, y: yy, size, font: f, color });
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
    page.drawLine({ start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, color, thickness, dashArray: dash });
  const rect = (x: number, yy: number, w: number, h: number, color: Color) => page.drawRectangle({ x, y: yy, width: w, height: h, color });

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
    put(text, ML, y - size, size, B);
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
    ensure(h + cap.length * 13 + 14);
    figNo++;
    draw(ML, y, CW, h);
    y -= h + 6;
    drawLines(cap, ML, 9.5, 12.5, I, C.ink2);
    y -= 10;
  };

  const table = (cols: { head: string; w: number; align?: "l" | "r" }[], rows: Cell[][], size = 9.5) => {
    const rh = size + 6;
    ensure(rh * (Math.min(rows.length, 12) + 1.5)); // a short table stays on one page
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
      if (y - rh < MB) { newPage(); head(); }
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

  /** Horizontal bars with a label column, e.g. the matching funnel. */
  const hbars = (x: number, top: number, w: number, rows: { label: string; note?: string; v: number; text: string; color: Color }[], max: number, lw = 170) => {
    const vw = 54, bx = x + lw, bw = w - lw - vw - 8;
    rows.forEach((r, i) => {
      const cy = top - 30 - i * 30;
      put(fit(r.label, R, 10.5, lw - 8), x, cy + (r.note ? 1 : -3.5), 10.5);
      if (r.note) put(fit(r.note, I, 8.5, lw - 8), x, cy - 9, 8.5, I, C.muted);
      rect(bx, cy - 6, bw, 12, C.panel);
      if (max > 0 && r.v > 0) rect(bx, cy - 6, Math.max(1.5, (r.v / max) * bw), 12, r.color);
      put(r.text, x + w, cy - 3.5, 10.5, B, C.ink, "r");
    });
  };

  /** Two bars per group (M Science, Kalshi) on one percent axis. */
  const groupedBars = (x: number, top: number, w: number, h: number, groups: ReportGroup[], unit: string) => {
    legend([{ kind: "box", color: C.client, label: "M Science, average miss" }, { kind: "box", color: C.kalshi, label: "Kalshi, average miss" }], x + 40, top - 8);
    const L = x + 40, T = top - 30, Bm = top - h + 34, pw = w - 40 - 6, ph = T - Bm;
    const vals = groups.flatMap((g) => [g.mErr, g.kErr]).filter((v): v is number => v !== null && Number.isFinite(v));
    const tk = ticks(0, Math.max(0.01, ...vals) * 1.12, 4), Y = (v: number) => Bm + (v / tk.at(-1)!) * ph;
    for (const t of tk) { line(L, Y(t), L + pw, Y(t), t === 0 ? C.axis : C.grid, t === 0 ? 0.9 : 0.6); put(`${Math.round(t * 1000) / 10}%`, L - 5, Y(t) - 3, 8.5, R, C.muted, "r"); }
    const slot = pw / groups.length, bw = Math.min(36, slot * 0.27);
    groups.forEach((g, i) => {
      const cx = L + slot * (i + 0.5);
      put(fit(g.label, R, 9.5, slot - 6), cx, Bm - 13, 9.5, R, C.ink, "c");
      put(fit(`${g.sub ? `${g.sub} · ` : ""}${plural(g.n, unit)}`, R, 8.5, slot - 6), cx, Bm - 24, 8.5, R, C.muted, "c");
      if (!g.n || g.mErr === null || g.kErr === null) { put("no data", cx, Bm + ph / 2, 9, I, C.muted, "c"); return; }
      ([[g.mErr, C.client, -1], [g.kErr, C.kalshi, 1]] as const).forEach(([v, color, side]) => {
        const bx = side < 0 ? cx - bw - 2 : cx + 2;
        rect(bx, Bm, bw, Math.max(0.8, Y(v) - Bm), color);
        put(pct(v), bx + bw / 2, Y(v) + 3, 8.5, B, C.ink, "c");
      });
    });
  };

  /** Each contract-quarter's M Science error minus Kalshi error on one line, with the average and its 95% range. */
  const diffStrip = (x: number, top: number, w: number, h: number, d: number[], mean: number | null, ci: [number, number] | null) => {
    legend([{ kind: "dot", color: C.client, label: "M Science closer" }, { kind: "dot", color: C.kalshi, label: "Kalshi closer" }, { kind: "diamond", color: C.ink, label: "Average, with its 95% range" }], x + 10, top - 8);
    const m = Math.max(0.02, ...d.map(Math.abs), ...(ci ? ci.map(Math.abs) : [])) * 1.05, tk = ticks(-m, m, 6), ext = Math.max(-tk[0], tk.at(-1)!);
    const L = x + 10, pw = w - 20, Bm = top - h + 30, X = (v: number) => L + ((v + ext) / (2 * ext)) * pw;
    for (const t of tk) { line(X(t), Bm, X(t), top - 24, t === 0 ? C.ink : C.grid, t === 0 ? 1.1 : 0.6); put(`${Math.round(t * 1000) / 10}%`, X(t), Bm - 11, 8.5, R, C.muted, "c"); }
    const my = top - 38;
    if (mean !== null && ci) {
      line(X(ci[0]), my, X(ci[1]), my, C.ink, 2.2);
      line(X(ci[0]), my - 4, X(ci[0]), my + 4, C.ink, 1); line(X(ci[1]), my - 4, X(ci[1]), my + 4, C.ink, 1);
      page.drawSvgPath("M 0 -5 L 5 0 L 0 5 L -5 0 Z", { x: X(mean), y: my, color: C.ink, borderColor: C.white, borderWidth: 0.6 });
    }
    const lanes = Math.max(1, Math.floor((my - 12 - (Bm + 8)) / 9));
    [...d].sort((a, b) => a - b).forEach((v, i) => {
      page.drawCircle({ x: X(v), y: Bm + 8 + ((i * 7) % lanes) * 9, size: 3.2, color: v < 0 ? C.client : v > 0 ? C.kalshi : C.plain, borderColor: C.white, borderWidth: 0.6 });
    });
    put("<- M Science closer", L, Bm - 23, 8.5, B, C.client);
    put("Kalshi closer ->", L + pw, Bm - 23, 8.5, B, C.kalshi, "r");
  };

  /** Running total of backtest profit by settlement day; one marker per bet. */
  const curve = (x: number, top: number, w: number, h: number, pts0: { t: number; pnl: number; cum: number }[]) => {
    legend([{ kind: "line", color: C.client, label: "Total profit so far" }, { kind: "dot", color: C.good, label: "Bet made money" }, { kind: "x", color: C.bad, label: "Bet lost money" }], x + 52, top - 8);
    const L = x + 52, T = top - 26, Bm = top - h + 22, pw = w - 52 - 8;
    const t0 = pts0[0].t, t1 = Math.max(pts0.at(-1)!.t, t0 + 86400);
    const ys = [0, ...pts0.flatMap((p) => [p.cum, p.pnl])];
    const tk = ticks(Math.min(...ys), Math.max(...ys), 5), lo = tk[0], hi = tk.at(-1)!;
    const X = (t: number) => L + ((t - t0) / (t1 - t0)) * pw, Y = (v: number) => Bm + ((v - lo) / (hi - lo)) * (T - Bm);
    for (const t of tk) { line(L, Y(t), L + pw, Y(t), t === 0 ? C.axis : C.grid, t === 0 ? 0.9 : 0.6, t === 0 ? [3, 3] : undefined); put(usd(t), L - 5, Y(t) - 3, 8.5, R, C.muted, "r"); }
    [t0, (t0 + t1) / 2, t1].forEach((t, i) => put(day(t), X(t), Bm - 13, 8.5, R, C.muted, i === 0 ? "l" : i === 2 ? "r" : "c"));
    let px = X(t0), py = Y(0);
    for (const p of pts0) { line(px, py, X(p.t), py, C.client, 1.8); line(X(p.t), py, X(p.t), Y(p.cum), C.client, 1.8); px = X(p.t); py = Y(p.cum); }
    for (const p of pts0) {
      if (p.pnl >= 0) page.drawCircle({ x: X(p.t), y: Y(p.pnl), size: 2.8, color: C.good });
      else { const cx = X(p.t), cy = Y(p.pnl); line(cx - 3, cy - 3, cx + 3, cy + 3, C.bad, 1.4); line(cx - 3, cy + 3, cx + 3, cy - 3, C.bad, 1.4); }
    }
  };

  const a = s.accuracy, cov = s.coverage, bt = s.backtest;
  const best = bt && bt.best >= 0 ? bt.variants[bt.best] : null;
  const hint = a.quarters < HINT_N;

  // ── title block ──
  put(`Study report · generated ${s.generatedAt} · Kalshi read with the ${s.methodLabel.toLowerCase()} method`, ML, y - 9, 9.5, I, C.muted);
  y -= 20;
  drawLines(layout(tokens(TITLE, B), 24, CW, B), ML, 24, 28, B, C.ink);
  y -= 2;
  para("Who came closer to the reported number, and what trading on it would have earned", { size: 13, font: I, color: C.ink2, gap: 2 });
  line(ML, y, ML + CW, y, C.ink, 1.2);
  y -= 12;
  para("M Science publishes estimates of company figures such as deliveries, subscribers or sales before the company reports them. Kalshi is a regulated prediction market where people trade on questions like \"will the company report more than X?\", so its prices show what the crowd expects. For every M Science estimate we read Kalshi at the moment the estimate came out, turn its prices into one number, and check which was closer once the company reported. We also test a simple rule: buy the Kalshi contracts M Science's number points to, at the prices on offer at that moment, and hold them to the end.", { gap: 6 });

  // ── abstract ──
  heading("Abstract");
  if (a.quarters > 0 && a.mMedian !== null && a.kMedian !== null) {
    const diff = a.mMedian - a.kMedian, mBetter = diff < 0, tie = diff === 0;
    const ph = 100;
    ensure(ph + 10);
    rect(ML, y - ph, CW, ph, C.panel);
    rect(ML, y - ph, 3, ph, tie ? C.plain : mBetter ? C.client : C.kalshi);
    const top = y;
    put("Typical miss (median per contract-quarter)", ML + 16, top - 20, 9.5, I, C.muted);
    swatch("box", ML + 16, top - 44, C.client); put("M Science", ML + 30, top - 48, 12, R); put(pct(a.mMedian), ML + 190, top - 48, 14, B, C.ink, "r");
    swatch("box", ML + 16, top - 68, C.kalshi); put("Kalshi", ML + 30, top - 72, 12, R); put(pct(a.kMedian), ML + 190, top - 72, 14, B, C.ink, "r");
    put("of the reported number", ML + 16, top - 90, 9, I, C.muted);
    const rx = ML + 228;
    line(rx - 14, top - 14, rx - 14, top - ph + 14, C.axis, 0.75);
    put("Difference", rx, top - 20, 9.5, I, C.muted);
    put(tie ? "0.0" : `${pts(diff)} points`, rx, top - 58, 32, B, tie ? C.ink : mBetter ? C.client : C.kalshi);
    put(tie ? "the same typical miss" : mBetter ? "smaller typical miss for M Science" : "smaller typical miss for Kalshi", rx, top - 76, 11.5, B, C.ink);
    put("percentage points of the reported number", rx, top - 90, 9, I, C.muted);
    y -= ph + 12;

    if (best) {
      const bh = 70;
      ensure(bh + 10);
      rect(ML, y - bh, CW, bh, C.panel);
      rect(ML, y - bh, 3, bh, best.pnl >= 0 ? C.good : C.bad);
      const t2 = y;
      put(`Best backtest: ${best.label}`, ML + 16, t2 - 20, 9.5, I, C.muted);
      put(signedUsd(best.pnl), ML + 16, t2 - 52, 26, B, best.pnl >= 0 ? C.goodInk : C.bad);
      put(best.pnl >= 0 ? "profit" : "loss", ML + 20 + width(pdfSafe(signedUsd(best.pnl)), B, 26), t2 - 52, 11, R, C.ink2);
      put(`${pct(best.roi)} return on ${usd(best.spent)} spent`, rx, t2 - 36, 13, B);
      put(`${plural(best.settled, "settled bet")}: ${best.profitable} made money, ${best.losing} lost`, rx, t2 - 53, 10.5, R, C.ink2);
      y -= bh + 12;
    }

    bullet(`**${plural(a.linkedQuarters, "contract-quarter")}** (one company metric for one quarter) were linked to a Kalshi market. **${plural(a.quarters, "contract-quarter")}** already have a reported number and were scored, covering **${plural(a.estimates, "M Science estimate")}**.`);
    bullet(`M Science was closer on **${a.mCloser} of ${a.quarters}** contract-quarters (${pct(a.quarters ? a.mCloser / a.quarters : null, 0)}), Kalshi on **${a.kCloser}**${a.ties ? ` (${a.ties} tied)` : ""}.`);
    if (a.meanDiff !== null) bullet(`On average M Science's miss was **${pts(a.meanDiff)} points ${a.meanDiff <= 0 ? "smaller" : "larger"}** than Kalshi's (paired test ${pTxt(a.p)}: ${luck(a.p)}).`);
    if (a.side.n) bullet(`When M Science and Kalshi disagreed, the reported number landed on M Science's side **${pct(a.side.hits / a.side.n, 0)}** of the time (${a.side.hits} of ${a.side.n}; a coin flip is 50%; ${pTxt(a.side.p)}, ${luck(a.side.p)}).`);
    if (best && bt) bullet(`The best of ${bt.variants.length} backtest variants (**${best.label}**) made **${signedUsd(best.pnl)}**, a **${pct(best.roi)}** return on the money spent. The agreed default rules made ${signedUsd(bt.variants[bt.standard].pnl)} (${pct(bt.variants[bt.standard].roi)}).`);
    else bullet("No backtest bets have settled yet, so there is no trading result.");
    const vd = bt?.value;
    if (vd?.n) bullet(`At the moment M Science published, the side its estimate pointed to was priced at **${cents(vd.avgMid)}** on average and paid out ${cents(payout(vd))}: **${cents(vd.avgEdge, true)} of value per $1 contract** before fees (${plural(vd.n, "decision")}, default rules).`);
    if (s.excluded.quarters) bullet(`${plural(s.excluded.quarters, "contract-quarter")} (${plural(s.excluded.estimates, "estimate")}) ${s.excluded.quarters === 1 ? "was" : "were"} left out by hand and ${s.excluded.quarters === 1 ? "is" : "are"} not in any number in this report.`);
  } else {
    para("No estimate has both a Kalshi link and a reported number yet, so nothing can be scored. The coverage section below shows where the matching stands.");
  }
  para(hint
    ? `**Sample size:** ${plural(a.quarters, "contract-quarter")}. Under ${HINT_N}, a hint, not a result: one more quarter can flip it.`
    : `**Sample size:** ${plural(a.quarters, "contract-quarter")}, enough for the tests to mean something, though results can still change as more quarters report.`,
  { font: I, size: 10.5, color: hint ? C.bad : C.ink2, gap: 4 });

  // ── 1. coverage ──
  heading("1. Data and matching coverage");
  para(`The file had **${plural(cov.rowsRead, "row")}** across **${plural(cov.tickers, "ticker")}**. ${cov.rejected ? `${plural(cov.rejected, "row")} could not be read and ` : ""}${plural(cov.duplicates, "exact duplicate")} ${cov.duplicates === 1 ? "was" : "were"} dropped${cov.rejected ? "" : " (no row was unreadable)"}. Matching works on contract-quarters: one ticker, metric, fiscal year and quarter. Kalshi's company-figure markets start in 2024, so earlier quarters are not counted.`);
  const fmax = Math.max(1, ...cov.funnel.map((f) => f.n));
  figure(cov.funnel.length * 30 + 30, "Matching funnel. Each step keeps the contract-quarters that pass; the drop between the last two bars is where a person needs to look.", (x, top, w) => {
    legend([{ kind: "box", color: C.ink2, label: "Contract-quarters at this step" }], x, top - 8);
    hbars(x, top, w, cov.funnel.map((f) => ({ label: f.label, note: f.note, v: f.n, text: f.n.toLocaleString("en-US"), color: C.ink2 })), fmax);
  });
  bullet(`**${plural(cov.notLinkedSameQuarter, "contract-quarter")}** are for a company and quarter Kalshi trades but are not linked. Most are figures Kalshi has no market for (revenue, margins, segments).`);
  bullet(`**${cov.needsReview}** of those look like real matches and are waiting for a person to approve them in the Matching tab.`);
  if (cov.suspectLinks) bullet(`**${plural(cov.suspectLinks, "linked contract-quarter")}** ${cov.suspectLinks === 1 ? "looks like a wrong link" : "look like wrong links"} (Kalshi settled on a different number than M Science's own reported figure) and ${cov.suspectLinks === 1 ? "is" : "are"} still included.`);
  const blockedN = cov.blocked.reduce((t, b) => t + b.n, 0);
  if (blockedN) {
    bullet(`**${blockedN}** were linked but stopped by a safety check. These are not errors to approve away:`);
    for (const b of cov.blocked) para(`${b.why}: **${b.n}**`, { indent: 14, bullet: true, size: 10.5, gap: 2 });
    y -= 4;
  } else bullet("No link was stopped by a safety check.");

  // ── 2. accuracy ──
  heading("2. Accuracy");
  if (a.quarters > 0) {
    para(`"Off by" means the distance from the reported number as a share of it: |forecast - reported| / |reported|. Each contract-quarter counts once: when M Science revised an estimate several times, each revision is compared with Kalshi at its own moment and the misses are averaged.`);
    table([{ head: "", w: 170 }, { head: "M Science", w: 80, align: "r" }, { head: "Kalshi", w: 80, align: "r" }, { head: "Difference (M - K)", w: CW - 330, align: "r" }], [
      ["Typical miss (median)", pct(a.mMedian), pct(a.kMedian), a.mMedian !== null && a.kMedian !== null ? `${a.mMedian - a.kMedian <= 0 ? "-" : "+"}${pts(a.mMedian - a.kMedian)} pts` : "-"],
      ["Average miss (mean)", pct(a.mMean), pct(a.kMean), a.meanDiff !== null ? `${a.meanDiff <= 0 ? "-" : "+"}${pts(a.meanDiff)} pts` : "-"],
      ["Closer on", `${a.mCloser} of ${a.quarters}`, `${a.kCloser} of ${a.quarters}`, a.ties ? `${a.ties} tied` : ""],
      ["95% range of the average difference", "", "", a.ci ? `${pct(a.ci[0])} to ${pct(a.ci[1])}` : "-"],
      ["Paired test", "", "", `${pTxt(a.p)}: ${luck(a.p)}`],
    ]);
    figure(130, `Every contract-quarter's M Science miss minus Kalshi's miss, in points of the reported number. Left of zero (purple) M Science was closer; right of zero (orange) Kalshi was. The bar is the 95% range of the average: if it crosses zero the gap could be luck.`, (x, top, w, h) => diffStrip(x, top, w, h, a.diffs, a.meanDiff, a.ci));

    heading("By timing: how long before the report", 2, 290);
    para("Counts estimates, grouped by how many days before the company's report they came out. Estimates under 3 days before the report are left out (the market may already know).", { size: 10.5 });
    figure(190, "Average miss of M Science and Kalshi, by how early the estimate came out. Lower bars are better. Kalshi is read at the same moment as each estimate.", (x, top, w, h) => groupedBars(x, top, w, h, a.byTiming, "estimate"));
    table([{ head: "Published before the report", w: 194 }, { head: "Estimates", w: 52, align: "r" }, { head: "M Science closer", w: 85, align: "r" }, { head: "M Science off by", w: 81, align: "r" }, { head: "Kalshi off by", w: CW - 412, align: "r" }],
      a.byTiming.map((g) => [g.label, String(g.n), pct(g.mCloser, 0), pct(g.mErr), pct(g.kErr)]));

    heading("By how much the contract traded", 2, 290);
    para("Counts contract-quarters, split into thirds by how many contracts had traded on the whole Kalshi ladder before the estimate. A busier market is usually a better-informed one.", { size: 10.5 });
    figure(190, "Average miss of M Science and Kalshi, by trading volume (thirds of this file's contract-quarters). Lower bars are better.", (x, top, w, h) => groupedBars(x, top, w, h, a.byVolume, "quarter"));
    table([{ head: "Trading volume", w: 194 }, { head: "Quarters", w: 52, align: "r" }, { head: "M Science closer", w: 85, align: "r" }, { head: "M Science off by", w: 81, align: "r" }, { head: "Kalshi off by", w: CW - 412, align: "r" }],
      a.byVolume.map((g) => [g.sub ? `${g.label} (${g.sub})` : g.label, String(g.n), pct(g.mCloser, 0), pct(g.mErr), pct(g.kErr)]));
  } else para("Nothing scored yet.");

  // ── 3. backtest ──
  heading("3. Backtest: bet on M Science every time");
  if (!bt || !bt.variants.length) para("No backtest: no linked estimate could be paired with Kalshi order books on this machine.");
  else {
    para("A simple, mechanical trading rule shows whether M Science's numbers were worth money against the prices Kalshi traders were actually offering. The rules, in plain words:");
    bullet("Kalshi lists a ladder of yes/no questions for each figure: \"above 100?\", \"above 110?\" and so on. For every step, if M Science's estimate is above it we buy YES, if below we buy NO, if equal we skip.");
    bullet(`Prices come from the real Kalshi order book at the moment the estimate came out (the newest snapshot before it, at most ${bt.maxBookAgeHours} hours old). Order-book history starts on 8 January 2026, so earlier estimates cannot be tested.`);
    bullet(`We spend up to **${usd(bt.budget)} per estimate**, buying the cheapest offers first (the cheapest contracts pay the most per dollar if they win), and skip anything priced outside the chosen band (for example 10 to 90 cents).`);
    bullet(`Kalshi's fee is paid on every purchase: ${Math.round(bt.feeRate * 100)}% x contracts x price x (1 - price), rounded up to the cent. Everything is held until Kalshi settles it: a winning contract pays $1, a losing one $0.`);
    y -= 3;
    table([{ head: "Variant", w: 184 }, { head: "Settled bets", w: 62, align: "r" }, { head: "Made money", w: 64, align: "r" }, { head: "Spent", w: 58, align: "r" }, { head: "Profit", w: 58, align: "r" }, { head: "Return", w: CW - 426, align: "r" }],
      bt.variants.map((v, i) => [
        { t: `${v.label}${i === bt.best && i === bt.standard ? " (best, default)" : i === bt.best ? " (best)" : i === bt.standard ? " (default)" : ""}`, bold: i === bt.best },
        String(v.settled), v.settled ? `${v.profitable} of ${v.settled}` : "-", usd(v.spent),
        { t: v.settled ? signedUsd(v.pnl) : "-", color: v.pnl > 0 ? C.goodInk : v.pnl < 0 ? C.bad : C.ink, bold: i === bt.best },
        { t: pct(v.roi), bold: i === bt.best },
      ]));
    para(`"Return" is profit divided by the money spent, fees included. Picking the best of ${bt.variants.length} variants after the fact flatters it; the agreed default is ${bt.variants[bt.standard].label}.`, { size: 10, color: C.ink2 });
    const v = bt.value;
    if (v) {
      heading("How much value was there at the moment of each decision?", 2, 170);
      if (!v.n) para("No decision had both a buy and a sell offer in the order book at that moment, so the market's middle price cannot be read.");
      else {
        para(`Under the default rules (${bt.variants[bt.standard].label}), every strike where the rules would buy counts once, however much money went into it. For each one we take the market's middle price at that moment (halfway between the best offer to buy and the best offer to sell) for the side M Science pointed to, and compare it with what the contract paid at the end: 100¢ if that side won, 0¢ if it lost. This is the value on the table at the market's own price, not the average price actually paid.`);
        y -= 3;
        const rowsV = [["All decisions", v], ["Bought YES", v.yes], ["Bought NO", v.no]] as const;
        table([{ head: "Side", w: 130 }, { head: "Decisions", w: 80, align: "r" }, { head: "Average price", w: 95, align: "r" }, { head: "Average payout", w: 95, align: "r" }, { head: "Average value", w: CW - 400, align: "r" }],
          rowsV.map(([k, e]) => [{ t: k, bold: e === v }, String(e.n), cents(e.avgMid), cents(payout(e)),
            { t: cents(e.avgEdge, true), color: (e.avgEdge ?? 0) > 0 ? C.goodInk : (e.avgEdge ?? 0) < 0 ? C.bad : C.ink, bold: e === v }]));
        para(`Median value per decision: ${cents(v.medianEdge, true)}. Decisions where the payout beat the price: ${pct(v.positiveShare, 0)}.${v.noMid ? ` ${plural(v.noMid, "decision")} skipped because the book had no buy or no sell offer.` : ""} For contrast, the trades actually made ${cents(v.capturedPerContract, true)} per contract bought, after paying the asking price and fees.`, { size: 10.5 });
        para("value = payout (100¢ or 0¢) - middle price of the side bought. Middle price = (best YES bid + best YES ask) / 2; for NO, 100¢ minus that.", { size: 10, color: C.ink2 });
      }
    }
    if (best) {
      figure(200, `Backtest profit over time for the best variant (${best.label}). Each marker is one bet, placed on the day Kalshi settled it; the line adds them up.`, (x, top, w, h) => curve(x, top, w, h, best.curve));
      const sk = best.skipped;
      para(`Of ${plural(best.publications, "estimate")} in this variant, ${best.settled} settled. Not traded: ${sk.before_history} before order-book history begins, ${sk.no_book} with no order book on this machine, ${sk.nothing_in_band} with nothing for sale in the price band, and ${sk.unsettled} not settled yet.`, { size: 10.5 });
    } else para("No bet has settled yet in any variant, so there is no profit curve.");
  }

  // ── 4. method ──
  heading("4. Method in brief and caveats");
  heading("How Kalshi becomes one number", 2);
  bullet(`Each step of a Kalshi ladder ("will the company report above X?") trades between 1 and 99 cents, which reads as the market's chance that the answer is yes. We use the middle of the best bid and ask when they are within ${s.rules.spreadCapCents} cents of each other, otherwise the last trade. A price older than ${s.rules.staleHours} hours is marked stale.`);
  bullet("The chances must fall as the step rises; out-of-order ones are smoothed with their neighbours. Kalshi's number is where that ladder crosses a 50% chance: the level the market thought equally likely to be beaten or missed, read off a straight line between the two steps either side.");
  if (s.methodLabel !== "50% threshold") bullet(`This report uses the ${s.methodLabel.toLowerCase()} option instead: the centre of a bell curve fitted to the whole ladder.`);
  bullet("Kalshi is read at the estimate's own timestamp. When the file only has a date, we use 23:59 New York time the day before. No price from after that moment is ever used.");
  heading("What is left out", 2);
  bullet(`Estimates made within ${s.rules.nearCloseHours} hours of Kalshi closing (the company may already have reported), and links where Kalshi settled outside ${s.rules.fiscalWindowDays[0]} to ${s.rules.fiscalWindowDays[1]} days of the quarter end, or where the estimate is nowhere near Kalshi's range (a likely units mix-up).`);
  bullet(`Quarters before 2024, quarters not reported yet, and reported numbers of 0 (a percentage miss is undefined).${s.excluded.quarters ? ` ${plural(s.excluded.quarters, "contract-quarter")} left out by hand.` : ""}`);
  heading("Limits", 2);
  bullet("Kalshi only has markets for some companies and some figures, so the sample is small and not a random draw of M Science's coverage.");
  bullet("The backtest does not move the order book after our own purchases, and treats each estimate as having fresh money. Real trading would get worse prices on large orders.");
  bullet(`Under ${HINT_N} contract-quarters any result is a hint, not a result. p-values under 0.05 mean a gap is unlikely to be luck; they do not say the gap is large.`);
  bullet("Every number was computed on one machine from the file and public Kalshi data; the full rule book is in the dashboard's \"How it's calculated\" tab.");

  // ── appendix ──
  if (s.rows.length) {
    newPage();
    heading("Appendix A. Every scored contract-quarter");
    para("One row per contract-quarter. Off by = |forecast - reported| / |reported|, averaged over the estimates for that quarter. Sorted by name.", { size: 10.5 });
    table([{ head: "Contract-quarter", w: 222 }, { head: "Estimates", w: 56, align: "r" }, { head: "M Science off by", w: 76, align: "r" }, { head: "Kalshi off by", w: 66, align: "r" }, { head: "Closer", w: CW - 420 }],
      [...s.rows].sort((p, q) => p.label.localeCompare(q.label)).map((r) => [r.label, String(r.updates), pct(r.mErr), pct(r.kErr),
        r.mErr < r.kErr ? { t: "M Science", color: C.client, bold: true } : r.mErr > r.kErr ? { t: "Kalshi", color: C.kalshi, bold: true } : { t: "tied", color: C.muted }]), 9);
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
