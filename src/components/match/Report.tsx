import { useEffect, useRef, useState } from "react";
import { DEFAULT_THRESHOLDS } from "../../lib/audit";
import { DEFAULT_RULES, runStage1, valueAtDecision, type Publication, type StrikeLeg } from "../../lib/backtest";
import { byPeriod, byVolume, perQuarter, summarize, type Summary } from "../../lib/breakouts";
import { loadBook } from "../../lib/books";
import { loadMeta } from "../../lib/contracts";
import { median } from "../../lib/estimateStats";
import { strikeFor, type IndexRow } from "../../lib/matchIndex";
import { runMkTests, type MkInput } from "../../lib/mkTests";
import type { PipelineResult } from "../../lib/pipeline";
import { asOfFor } from "../../lib/prices";
import type { BacktestVariant, ReportGroup, ReportSummary } from "../../lib/report";
import { NEAR_CLOSE_HOURS } from "../../lib/select";
import type { FunnelKey } from "./Funnel";
import { observations } from "./Headline";
import type { KMethod } from "./Results";
import { compact } from "./shared";
import "./report.css";

// The Report tab: gathers the numbers the other tabs show into a plain summary, and lib/report.ts turns it into a PDF.
// The PDF is a Blob in this tab's memory (shown in the browser's own viewer through a blob: URL) until the person
// downloads it. Nothing is sent anywhere; the order books it reads are public files on this machine.

export interface ReportInput {
  res: PipelineResult; method: KMethod; excluded: Set<string>;
  funnel: FunnelKey[];
  /** Same-quarter candidates that look like real matches (Matching tab). */
  likely: number;
  /** Linked contract-quarters whose Kalshi settlement disagrees with the reported number, still included. */
  suspects: number;
}

const BLOCK_WORDS: Record<string, string> = {
  fiscal_window: "Kalshi settled too long after the quarter ended (likely a fiscal vs calendar quarter mix-up)",
  near_close: `Estimate made within ${NEAR_CLOSE_HOURS} hours of Kalshi closing`,
  unit_kind: "A percentage matched to a count or dollar ladder, or the reverse",
  unit_bracket: "Estimate nowhere near Kalshi's range (likely a units mix-up)",
  one_to_one: "More than one Kalshi event fits; a person needs to pick",
};
// The Backtest tab's rule options (price band x which estimates trade); the report runs them all and names the best.
const BANDS = [[10, 90], [20, 80]] as const;
const USES = [["every", "every estimate"], ["first", "first per quarter"], ["latest", "latest per quarter"]] as const;

/** Same glue as the Backtest tab: each linked estimate with its ladder's strikes, results and order books. */
async function legsFor(ev: IndexRow): Promise<StrikeLeg[]> {
  const legs = await Promise.all(ev.r2Paths.map(async (path, i) => {
    const id = path.split("/").pop()!;
    const meta = await loadMeta("kalshi", id).catch(() => null);
    const strike = strikeFor(ev, meta?.strike, i);
    if (strike === undefined || strike === null) return null;
    return { marketTicker: id, strike, outcome: meta?.outcome ?? null, book: await loadBook(id) };
  }));
  return legs.filter((l): l is StrikeLeg => l !== null).sort((a, b) => a.strike - b.strike);
}
export async function loadPublications(res: PipelineResult, excluded: Set<string>): Promise<Publication[]> {
  const cache = new Map<string, Promise<StrikeLeg[]>>();
  const out: Publication[] = [];
  for (const r of res.rows) {
    if ((r.status !== "scored" && r.status !== "unreported") || !r.row || !r.event || excluded.has(r.key)) continue;
    const ev = r.event;
    if (!cache.has(ev.eventTicker)) cache.set(ev.eventTicker, legsFor(ev));
    out.push({ key: r.key, display: r.keyDisplay, eventTicker: ev.eventTicker, T: asOfFor(r.row), M: r.row.M, A: r.row.A,
      settleTs: ev.settlementTs ?? ev.closeTs, legs: await cache.get(ev.eventTicker)! });
  }
  return out;
}

/** "TSLA|Deliveries|2026|Q3" -> "TSLA · Deliveries · 2026 Q3" for print. */
const readable = (key: string) => { const p = key.split("|"); return p.length === 4 ? `${p[0]} · ${p[1]} · ${p[2]} ${p[3]}` : key; };
const mean = (v: number[]) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : null);
const group = (label: string, sub: string | undefined, s: Summary): ReportGroup => ({ label, sub, n: s.n, mErr: s.mErr, kErr: s.kErr, mCloser: s.mCloser });

/** Everything the PDF says, from the pipeline result and what the Results, Matching and Backtest tabs compute. */
export async function gatherReport({ res, method, excluded, funnel, likely, suspects }: ReportInput, today = new Date()): Promise<ReportSummary> {
  // Accuracy: the Results tab's inputs and tests (one observation per contract-quarter).
  const inputs: MkInput[] = (method === "pdf" ? res.inputs : res.rows.flatMap((r) => (r.input && r.k ? [{ ...r.input, K: r.k.KMedianInterp }] : [])))
    .filter((i) => !excluded.has(i.matchKey));
  const tests = runMkTests(inputs);
  const g = tests.groups.find((x) => x.tier === "all" && x.vol === "all")!;
  const rows = tests.rows;
  // Side of Kalshi, timing and volume: the Results tab's headline (Headline.tsx).
  const obs = observations(res, method, excluded);
  const display = new Map(res.rows.map((r) => [r.key, r.keyDisplay]));

  const blocked = new Map<string, number>();
  for (const k of funnel) if (!k.linked && k.status === "blocked") blocked.set(k.rule ?? "", (blocked.get(k.rule ?? "") ?? 0) + 1);

  let backtest: ReportSummary["backtest"] = null;
  const pubs = await loadPublications(res, excluded);
  if (pubs.length) {
    const variants: BacktestVariant[] = BANDS.flatMap(([minPx, maxPx]) => USES.map(([use, word]) => {
      const { summary: s, curve } = runStage1(pubs, { ...DEFAULT_RULES, minPx, maxPx, use });
      return { label: `${minPx}–${maxPx}¢, ${word}`, band: `${minPx}–${maxPx}¢`, use: word, publications: s.publications, settled: s.settled,
        profitable: s.profitable, losing: s.losing, spent: s.cost + s.fees, fees: s.fees, pnl: s.pnl, roi: s.roi, skipped: s.skipped,
        curve: curve.map(({ t, pnl, cum }) => ({ t, pnl, cum })) };
    }));
    const settled = variants.map((v, i) => [v, i] as const).filter(([v]) => v.settled > 0 && v.roi !== null);
    const best = settled.sort(([a], [b]) => b.roi! - a.roi! || b.pnl - a.pnl)[0]?.[1] ?? -1;
    const standard = BANDS.flatMap(([lo, hi]) => USES.map(([use]) => lo === DEFAULT_RULES.minPx && hi === DEFAULT_RULES.maxPx && use === DEFAULT_RULES.use)).indexOf(true);
    backtest = { budget: DEFAULT_RULES.budget, feeRate: DEFAULT_RULES.feeRate, maxBookAgeHours: DEFAULT_RULES.maxBookAgeHours, variants, best, standard: Math.max(0, standard),
      value: valueAtDecision(runStage1(pubs, DEFAULT_RULES).results) };
  }

  const steps = [
    { label: "In the file, 2024 on", note: "ticker + metric + year + quarter", n: funnel.length },
    { label: "Company is on Kalshi", note: "Kalshi lists some company-figure market", n: funnel.filter((k) => k.tickerOnKalshi).length },
    { label: "Same quarter on Kalshi", note: "a Kalshi event for that fiscal year and quarter", n: funnel.filter((k) => k.quarterOnKalshi).length },
    { label: "Linked to a Kalshi event", note: "approved, or an exact / clear wording match", n: funnel.filter((k) => k.linked).length },
  ];
  return {
    generatedAt: today.toISOString().slice(0, 10),
    methodLabel: method === "median" ? "50% threshold" : "Distribution mean",
    excluded: { quarters: excluded.size, estimates: res.rows.filter((r) => excluded.has(r.key) && r.status === "scored").length },
    rules: { spreadCapCents: DEFAULT_THRESHOLDS.spreadCapCents, staleHours: DEFAULT_THRESHOLDS.staleHours, nearCloseHours: NEAR_CLOSE_HOURS, fiscalWindowDays: DEFAULT_THRESHOLDS.fiscalWindowDays },
    coverage: {
      rowsRead: res.counts.uploaded, rejected: res.counts.rejected, duplicates: res.counts.dropped,
      tickers: new Set(res.ingest.clean.map((r) => r.parts.ticker)).size, funnel: steps,
      notLinkedSameQuarter: funnel.filter((k) => k.quarterOnKalshi && !k.linked).length, needsReview: likely, suspectLinks: suspects,
      blocked: [...blocked.entries()].sort((a, b) => b[1] - a[1]).map(([rule, n]) => ({ why: BLOCK_WORDS[rule] ?? `Safety check "${rule}"`, n })),
    },
    accuracy: {
      linkedQuarters: steps[3].n, quarters: rows.length, estimates: tests.updates.length,
      mMedian: rows.length ? median(rows.map((r) => r.absErrM)) : null, kMedian: rows.length ? median(rows.map((r) => r.absErrK)) : null,
      mMean: mean(rows.map((r) => r.absErrM)), kMean: mean(rows.map((r) => r.absErrK)),
      mCloser: rows.filter((r) => r.mMinusK < 0).length, kCloser: rows.filter((r) => r.mMinusK > 0).length, ties: rows.filter((r) => r.mMinusK === 0).length,
      // mkTests stores Kalshi error minus M Science error; flip it to "M Science minus Kalshi" like the Results tab.
      meanDiff: g.m.paired.meanD === null ? null : -g.m.paired.meanD, ci: g.m.paired.ci ? [-g.m.paired.ci[1], -g.m.paired.ci[0]] : null, p: g.m.paired.p,
      side: (({ hits, n, p }) => ({ hits, n, p }))(summarize(perQuarter(obs)).side),
      byTiming: byPeriod(obs).map((p) => group(p.period.label, undefined, p.publications)),
      byVolume: byVolume(obs).groups.map((v) => group(v.label, v.range ? `${compact(Math.round(v.range[0]), 1)}–${compact(Math.round(v.range[1]), 1)} contracts` : undefined, v.summary)),
      diffs: rows.map((r) => r.mMinusK),
    },
    backtest,
    rows: rows.map((r) => ({ label: readable(display.get(r.matchKey) ?? r.matchKey), updates: r.updates, mErr: r.absErrM, kErr: r.absErrK })),
  };
}

export function Report(props: ReportInput) {
  const { res, method, excluded } = props;
  const [pdf, setPdf] = useState<{ url: string; name: string; from: [PipelineResult, KMethod, Set<string>] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const live = useRef(true);

  const build = async () => {
    setBusy(true); setErr(null);
    try {
      const summary = await gatherReport(props);
      const { buildReportPdf } = await import("../../lib/report"); // pdf-lib loads only when a report is built
      const bytes = await buildReportPdf(summary);
      const url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
      if (!live.current) { URL.revokeObjectURL(url); return; }
      setPdf({ url, name: `mscience-kalshi-report-${summary.generatedAt}.pdf`, from: [res, method, excluded] });
    } catch (e) { if (live.current) setErr(e instanceof Error ? e.message : "The report could not be built."); }
    finally { if (live.current) setBusy(false); }
  };
  useEffect(() => { live.current = true; void build(); return () => { live.current = false; }; }, []); // first build on opening the tab
  useEffect(() => () => { if (pdf) URL.revokeObjectURL(pdf.url); }, [pdf]); // free the old PDF when replaced or the tab closes
  const stale = pdf !== null && (pdf.from[0] !== res || pdf.from[1] !== method || pdf.from[2] !== excluded);

  return <section className="card card-pad mt-report" aria-labelledby="report-title">
    <h3 id="report-title">Report</h3>
    <p>A PDF of the main findings for people outside the team: a one-page summary first, then matching coverage, accuracy, the backtest, the method and every contract-quarter. It is built in this tab from the same numbers as the other tabs, stays on this machine until you download it, and leaves out what you left out{excluded.size ? ` (${excluded.size} contract-quarter${excluded.size === 1 ? "" : "s"})` : ""}.</p>
    <div className="mt-report-bar">
      <button className="btn" onClick={() => void build()} disabled={busy}>{busy ? "Building…" : pdf ? "Build report again" : "Build report"}</button>
      {pdf && <a className="btn primary mt-report-dl" href={pdf.url} download={pdf.name}>Download PDF</a>}
      {pdf && <span className="muted">{pdf.name}</span>}
    </div>
    {stale && <p className="mt-warn">The numbers changed since this report was built (a different method or contract-quarters left out). Build it again to include the change.</p>}
    {err && <p className="mt-warn"><b>The report could not be built.</b> {err}</p>}
    {pdf ? <iframe className="mt-report-frame" src={pdf.url} title="Report preview" /> : !err && <p className="muted">Building the report…</p>}
  </section>;
}
