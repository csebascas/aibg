// Step 2: exact-key join of the uploaded M Science rows against the Kalshi contract index, plus the three
// safety checks (1-to-1, fiscal window, unit bracket). Every decision is written to the audit log as it happens.
// Pure function: no network, no React. Audit records carry the match key, rule names and ratios only, never CSV text.

import { aliasTicker } from "./keys";
import { asOfFor } from "./prices";
import { type AuditLog, DEFAULT_THRESHOLDS, type Thresholds } from "./audit";
import type { MsRow } from "./ingest";
import { type IndexRow, type MatchIndex, groupByKey } from "./matchIndex";
import { AUTO_MARGIN, AUTO_SCORE, FIT_SCORE, REVIEW_SCORE, fitsLadder, metricSimilarity, unitClash } from "./similar";

export interface Matched { row: MsRow; event: IndexRow; /** Days from the metric period end to the company report, falling back to settlement when necessary. */ daysAfterPeriodEnd: number | null; via: "exact_key" | "auto_series_key" | "auto_exact_key" | "auto_similar_key" | "auto_fit_key" }
export interface Blocked { row: MsRow; rule: string; reason: string }
/** similarity: events were found by similar wording (best first), not an exact phrase; scores line up with events. */
/** why: short reasons per event ("same quarter", "wording 67%", "size fits ladder", "next quarter"). */
export interface ReviewCandidate { row: MsRow; events: IndexRow[]; similarity?: number[]; why?: string[][] }
export interface Selection { matched: Matched[]; noContract: MsRow[]; pendingReview: MsRow[]; reviewCandidates: ReviewCandidate[]; blocked: Blocked[] }

/** How far (in units of the ladder's own span, at least 25% of its top strike) M or C may sit outside the strikes. */
const BRACKET_SLACK = 0.25;

/** Estimates this close to (or after) the market close are not counted: see accept(). */
export const NEAR_CLOSE_HOURS = 48;
const dayMs = 86400000;
const periodEndMs = (iso: string) => Date.parse(`${iso}T00:00:00Z`);
const phrase = (s: string) => s.normalize("NFC").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/**
 * True when M or C sits inside the strike range widened by a margin. A units bug is off by 1000x or 1e6x, so a loose
 * band catches it without blocking the normal case of M a little beyond a 3-4 rung ladder.
 */
export function bracketsLadder(strikes: number[], M: number, C: number | null): boolean {
  if (!strikes.length) return false;
  const lo = Math.min(...strikes), hi = Math.max(...strikes);
  const margin = Math.max(hi - lo, BRACKET_SLACK * Math.max(Math.abs(lo), Math.abs(hi)));
  const inside = (v: number) => v >= lo - margin && v <= hi + margin;
  return inside(M) || (C !== null && inside(C));
}

export function selectContracts(rows: MsRow[], index: MatchIndex, audit: AuditLog, thresholds: Thresholds = DEFAULT_THRESHOLDS): Selection {
  const byKey = groupByKey(index);
  const out: Selection = { matched: [], noContract: [], pendingReview: [], reviewCandidates: [], blocked: [] };

  // The same event approved under two different keys (an index error): neither key may use it.
  const eventKeys = new Map<string, Set<string>>();
  for (const [k, evs] of byKey) for (const e of evs) if (e.labelStatus === "APPROVED") {
    const s = eventKeys.get(e.eventTicker) ?? new Set<string>();
    s.add(k); eventKeys.set(e.eventTicker, s);
  }

  const block = (row: MsRow, rule: string, reason: string, inputs: Record<string, unknown>, result: Record<string, unknown>, eventTicker?: string) => {
    out.blocked.push({ row, rule, reason });
    audit.log({ stage: "select", matchKey: row.matchKey, eventTicker, action: "BLOCKED", rule, inputs, result, reason });
  };
  const accept = (row: MsRow, ev: IndexRow, rule: Matched["via"], extra: Record<string, unknown> = {}) => {
    // Fiscal-quarter window: use the company report timestamp when present.
    // Kalshi can settle materially later, so settlement is only a fallback.
    // This still catches fiscal-vs-calendar labelling mistakes without
    // rejecting a valid report solely because Kalshi processed it late.
    const [minD, maxD] = thresholds.fiscalWindowDays;
    const fiscalAnchor = ev.reportTs ?? ev.settlementTs;
    const days = fiscalAnchor === null ? null : (fiscalAnchor * 1000 - periodEndMs(row.periodEnd)) / dayMs;
    if (row.periodEndTrusted !== false && days !== null && (days < minD || days > maxD)) {
      block(row, "fiscal_window", `Report/settlement ${Math.round(days)} days after period end (allowed ${minD} to ${maxD}); likely a calendar/fiscal mismatch.`,
        { period_end_date: row.periodEnd, fiscal_anchor_ts: fiscalAnchor, anchor: ev.reportTs === null ? "settlement" : "report" }, { days_after_period_end: Math.round(days), max_allowed: maxD }, ev.eventTicker);
      return;
    }
    // Kalshi can remain open after a company reports. Preserve the 48-hour
    // buffer only when the source supplied an actual clock time. A date-only
    // raw export is already compared at the preceding market close; applying
    // another arbitrary two-day exclusion would discard valid date-level data.
    const closeBufferHours = row.dateOnly || row.sourceTimeReliable === false ? 0 : NEAR_CLOSE_HOURS;
    if (ev.closeTs !== null && asOfFor(row) >= ev.closeTs - closeBufferHours * 3600) {
      block(row, "near_close", `The estimate was made within ${closeBufferHours} hours of Kalshi's market closing (or after it); the company may already have reported, so it is not treated as a forecast.`,
        { estimate_as_of: asOfFor(row), market_close_ts: ev.closeTs }, { hours_before_close: Math.round((ev.closeTs - asOfFor(row)) / 3600), close_buffer_hours: closeBufferHours }, ev.eventTicker);
      return;
    }
    if (unitClash(row.unitKind, ev.kalshiRulesText ?? "", ev.kalshiMetricPhrase ?? "", ev.strikes)) {
      block(row, "unit_kind", row.unitKind === "percent" ? "M Science reports a percentage but this Kalshi ladder is a count or amount; probably the level vs growth version of the metric." : "M Science reports a count or amount but this Kalshi ladder is in percent; probably the growth vs level version of the metric.",
        { unit_kind: row.unitKind }, { kalshi_percent: row.unitKind !== "percent" }, ev.eventTicker);
      return;
    }
    if (!bracketsLadder(ev.strikes, row.M, row.C)) {
      const hi = Math.max(...ev.strikes, 0);
      block(row, "unit_bracket", "Neither M nor C is anywhere near the strike range; probably a units bug.",
        { strike_min: ev.strikes.length ? Math.min(...ev.strikes) : null, strike_max: ev.strikes.length ? hi : null }, { m_over_strike_max: hi ? row.M / hi : null }, ev.eventTicker);
      return;
    }
    out.matched.push({ row, event: ev, daysAfterPeriodEnd: days === null ? null : Math.round(days), via: rule });
    audit.log({ stage: "select", matchKey: row.matchKey, eventTicker: ev.eventTicker, action: "ACCEPTED", rule, inputs: { period_end_date: row.periodEnd },
      result: { days_after_period_end: days === null ? null : Math.round(days), n_strikes: ev.strikes.length, ...extra }, reason: rule === "auto_series_key" ? "Another quarter of this Kalshi series was approved by a person for the same M Science metric; fiscal window and unit bracket passed." : rule === "auto_fit_key" ? "Only same-quarter Kalshi ladder whose strikes bracket the number, with overlapping wording; fiscal window and unit bracket passed." : rule === "auto_similar_key" ? "Similar wording, clearly the best candidate for this ticker and quarter; fiscal window and unit bracket passed." : days === null ? "Exact Kalshi match on an active event; settlement timing will be checked when it resolves." : rule === "auto_exact_key" ? "Unique exact Kalshi phrase match passed safety checks." : "Exact key match on an APPROVED event; fiscal window and unit bracket passed." });
  };

  // Series memory: once a person approves a Kalshi series (or phrase) for an M Science metric, the same
  // series' other quarters belong to that metric too. Keyed by ticker + metric, never across companies.
  // Series = event-code prefix + the metric code after the date (KXLOW-26AUGCOMP -> KXLOW|COMP). The prefix alone is not
  // enough: 36 Kalshi prefixes carry several metrics (Lowe's comps and customer transactions are both KXLOW).
  const seriesOf = (e: IndexRow) => {
    const [prefix, second = ""] = e.eventTicker.split("-");
    const code = /^\d{2}[A-Z]{3}/.test(second) ? second.replace(/^\d{2}[A-Z]{3}/, "") : "";
    return code ? `${prefix}|${code}` : prefix;
  };
  const tm = (ticker: string, metric: string) => `${aliasTicker(ticker)}|${phrase(metric)}`;
  const known = new Map<string, { series: Set<string>; phrases: Set<string> }>();
  for (const e of index.rows) {
    if (e.labelStatus !== "APPROVED" || !e.matchKey) continue;
    const metric = e.matchKey.split("|")[1];
    if (!metric) continue;
    const k = known.get(tm(e.ticker, metric)) ?? { series: new Set<string>(), phrases: new Set<string>() };
    k.series.add(seriesOf(e));
    if (e.kalshiMetricPhrase) k.phrases.add(phrase(e.kalshiMetricPhrase));
    known.set(tm(e.ticker, metric), k);
  }
  // A series approved for two different metrics of one company is ambiguous: it carries nothing.
  const seriesMetrics = new Map<string, Set<string>>();
  for (const [key, k] of known) for (const sr of k.series) seriesMetrics.set(`${key.split("|")[0]}|${sr}`, new Set([...(seriesMetrics.get(`${key.split("|")[0]}|${sr}`) ?? []), key]));

  // Sibling metrics: every M Science metric of the same ticker and quarter. An automatic link must be the best of
  // them for that Kalshi event (a company total beats one brand's figure for a total ladder), never just "good enough".
  const siblings = new Map<string, Set<string>>();
  for (const r of rows) {
    const k = `${aliasTicker(r.parts.ticker)}|${r.parts.fiscalYear}|${r.parts.fiscalQuarter}`;
    siblings.set(k, new Set([...(siblings.get(k) ?? []), r.parts.metric]));
  }
  const beatenBySibling = (row: MsRow, e: IndexRow, score: number) => {
    for (const m of siblings.get(`${aliasTicker(row.parts.ticker)}|${row.parts.fiscalYear}|${row.parts.fiscalQuarter}`) ?? []) {
      if (phrase(m) === phrase(row.parts.metric)) continue;
      const o = metricSimilarity(m, e.kalshiMetricPhrase ?? "");
      if (!o.conflict && o.score >= score) return m;
    }
    return null;
  };
  // The file also carries this metric for that quarter: a neighbouring-quarter event belongs to that row, not this one.
  const fileHas = (row: MsRow, fy: number | null, fq: number | null) =>
    [...(siblings.get(`${aliasTicker(row.parts.ticker)}|${fy}|${fq}`) ?? [])].some((m) => phrase(m) === phrase(row.parts.metric));

  for (const row of rows) {
    const cands = byKey.get(row.matchKey) ?? [];
    const approved = cands.filter((e) => e.labelStatus === "APPROVED");

    if (approved.length > 1) {
      block(row, "one_to_one", "Key matches more than one approved Kalshi event; needs a human to pick.", {}, { events: approved.map((e) => e.eventTicker) });
      continue;
    }
    if (approved.length === 0) {
      if (cands.some((e) => e.labelStatus === "PROPOSED")) {
        out.pendingReview.push(row);
        const events = cands.filter((e) => e.labelStatus === "PROPOSED");
        out.reviewCandidates.push({ row, events });
        audit.log({ stage: "select", matchKey: row.matchKey, eventTicker: events[0]!.eventTicker, action: "FLAGGED", rule: "pending_review", inputs: {}, result: { statuses: cands.map((e) => e.labelStatus) }, reason: "Only a PROPOSED label matches this key; it is not used until a person approves it." });
      } else {
        // A same-ticker, same-quarter event whose public Kalshi phrase exactly
        // equals the imported metric is a review candidate, not a silent miss.
        // It remains unscored until a person verifies the settlement definition.
        // Kalshi event/series codes are not a reliable company identity (a
        // Tesla-deliveries event can carry a legacy KXAMZN code). The index's
        // public title/rules-derived ticker is the identity used here.
        const mem = known.get(tm(row.parts.ticker, row.parts.metric));
        if (mem) {
          const same = index.rows.filter((e) => e.labelStatus === "UNLABELED" && aliasTicker(e.ticker) === aliasTicker(row.parts.ticker) && e.fiscalYear === row.parts.fiscalYear && e.fiscalQuarter === row.parts.fiscalQuarter
            && ((mem.series.has(seriesOf(e)) && (seriesMetrics.get(`${aliasTicker(e.ticker)}|${seriesOf(e)}`)?.size ?? 0) === 1) || (e.kalshiMetricPhrase !== null && mem.phrases.has(phrase(e.kalshiMetricPhrase)))));
          if (same.length === 1) { accept(row, same[0]!, "auto_series_key", { series: seriesOf(same[0]!) }); continue; }
        }
        const events = index.rows.filter((e) => e.labelStatus === "UNLABELED" && aliasTicker(e.ticker) === aliasTicker(row.parts.ticker) && e.fiscalYear === row.parts.fiscalYear && e.fiscalQuarter === row.parts.fiscalQuarter && e.kalshiMetricPhrase !== null && phrase(e.kalshiMetricPhrase) === phrase(row.parts.metric));
        if (events.length === 1) {
          accept(row, events[0]!, "auto_exact_key");
          continue;
        }
        if (events.length) {
          out.pendingReview.push(row);
          out.reviewCandidates.push({ row, events });
          audit.log({ stage: "select", matchKey: row.matchKey, eventTicker: events[0]!.eventTicker, action: "FLAGGED", rule: "auto_metric_review", inputs: {}, result: { candidates: events.map((e) => e.eventTicker) }, reason: "An unlabelled Kalshi event has the same ticker, fiscal quarter, and metric phrase; review its rules before approving." });
        } else {
          // No exact phrase. Candidates: this ticker's unlabelled events in the same fiscal quarter, plus the
          // quarter either side when that event closes after the estimate and the file has no row of this metric for
          // that quarter (fiscal vs calendar labels differ by company). Evidence: wording (with KPI shorthand spelled out) and whether consensus, else the
          // estimate, sits inside the ladder's strikes. Only same-quarter events can link automatically.
          // Quarter index for the neighbour rule; a full year (quarter 0) has no neighbours, only itself.
          const qi = (fy: number | null, fq: number | null) => (fy === null || fq === null ? null : fq === 0 ? fy * 4 + 1000 : fy * 4 + fq);
          const rowQ = qi(row.parts.fiscalYear, row.parts.fiscalQuarter)!;
          const T = asOfFor(row);
          const pool = index.rows.filter((e) => e.labelStatus === "UNLABELED" && aliasTicker(e.ticker) === aliasTicker(row.parts.ticker) && e.kalshiMetricPhrase !== null && qi(e.fiscalYear, e.fiscalQuarter) !== null)
            .map((e) => {
              const dq = qi(e.fiscalYear, e.fiscalQuarter)! - rowQ;
              const near = row.parts.fiscalQuarter !== 0 && e.fiscalQuarter !== 0 && Math.abs(dq) === 1 && e.closeTs !== null && e.closeTs > T && e.closeTs - T < 150 * 86400 && !fileHas(row, e.fiscalYear, e.fiscalQuarter);
              const sim = metricSimilarity(row.parts.metric, e.kalshiMetricPhrase!), clash = unitClash(row.unitKind, e.kalshiRulesText ?? "", e.kalshiMetricPhrase ?? "", e.strikes);
              return { e, same: dq === 0, near, score: sim.score, conflict: sim.conflict || clash, clash, fits: fitsLadder(e.strikes, row.C ?? row.M) };
            })
            .filter((x) => x.same || x.near)
            .sort((a, b) => Number(b.same) - Number(a.same) || b.score - a.score || Number(b.fits) - Number(a.fits));
          const ranked = pool.filter((x) => x.same).sort((a, b) => b.score - a.score);
          const best = ranked[0], second = ranked[1];
          if (best && best.score >= AUTO_SCORE && !best.conflict && (!second || second.score <= best.score - AUTO_MARGIN) && !beatenBySibling(row, best.e, best.score)) {
            accept(row, best.e, "auto_similar_key", { similarity: Math.round(best.score * 100) / 100 });
            continue;
          }
          // Size evidence: exactly one same-quarter ladder the number fits, with real wording overlap and no conflict.
          const fitting = ranked.filter((x) => x.fits);
          if (fitting.length === 1 && fitting[0].score >= FIT_SCORE && !fitting[0].conflict && !beatenBySibling(row, fitting[0].e, fitting[0].score)) {
            accept(row, fitting[0].e, "auto_fit_key", { similarity: Math.round(fitting[0].score * 100) / 100, fits_ladder: true });
            continue;
          }
          const maybe = pool.filter((x) => !x.conflict ? x.score >= REVIEW_SCORE || (x.fits && x.score > 0) : x.score >= REVIEW_SCORE);
          if (maybe.length) {
            const why = maybe.map((x) => { const sib = beatenBySibling(row, x.e, x.score); return [x.same ? (row.parts.fiscalQuarter === 0 ? "same fiscal year" : "same quarter") : "next/previous quarter", `wording ${Math.round(x.score * 100)}%`, ...(x.fits ? ["size fits ladder"] : []), ...(x.clash ? ["% vs level"] : x.conflict ? ["meaning differs"] : []), ...(sib ? [`"${sib}" fits better`] : [])]; });
            out.pendingReview.push(row);
            out.reviewCandidates.push({ row, events: maybe.map((x) => x.e), similarity: maybe.map((x) => Math.round(x.score * 100) / 100), why });
            audit.log({ stage: "select", matchKey: row.matchKey, eventTicker: maybe[0]!.e.eventTicker, action: "FLAGGED", rule: "similar_metric_review", inputs: {}, result: { candidates: maybe.map((x) => x.e.eventTicker), similarity: maybe.map((x) => Math.round(x.score * 100) / 100), fits_ladder: maybe.map((x) => x.fits), same_quarter: maybe.map((x) => x.same), meaning_conflict: maybe[0]!.conflict }, reason: "A Kalshi event for this ticker in this or a neighbouring quarter is a plausible match; review its rules before approving." });
          } else {
            out.noContract.push(row);
            audit.log({ stage: "select", matchKey: row.matchKey, action: "REJECTED", rule: "no_contract", inputs: {}, result: { candidates: cands.length, same_quarter_events: ranked.length }, reason: cands.length ? "Only UNLABELED or REJECTED events carry this key." : ranked.length ? "Kalshi has events for this ticker and quarter, but none is close in wording or size." : "No Kalshi event in the index has this key (normal: many KPIs have no market)." });
          }
        }
      }
      continue;
    }

    const ev = approved[0];
    const keysOfEvent = eventKeys.get(ev.eventTicker);
    if (keysOfEvent && keysOfEvent.size > 1) {
      block(row, "one_to_one", "This Kalshi event is approved under more than one key; index error.", {}, { keys: keysOfEvent.size }, ev.eventTicker);
      continue;
    }

    accept(row, ev, "exact_key");
  }

  // Two different M Science metrics landing on one Kalshi event without a person approving it is a wording error: neither keeps it.
  const byEvent = new Map<string, Matched[]>();
  for (const m of out.matched) if (m.via !== "exact_key") byEvent.set(m.event.eventTicker, [...(byEvent.get(m.event.eventTicker) ?? []), m]);
  for (const [evTicker, ms] of byEvent) {
    if (new Set(ms.map((m) => m.row.matchKey)).size < 2) continue;
    for (const m of ms) {
      out.matched.splice(out.matched.indexOf(m), 1);
      block(m.row, "one_to_one", "Several different M Science metrics were matched to this Kalshi event automatically; needs a human to pick.", {}, { event: evTicker }, evTicker);
    }
  }

  // A suggestion whose every Kalshi event is already linked to another key is not a question for a person: no contract.
  const linked = new Map<string, string[]>();
  for (const m of out.matched) linked.set(m.event.eventTicker, [...(linked.get(m.event.eventTicker) ?? []), m.row.matchKey]);
  const taken = new Set(out.reviewCandidates.filter((c) => c.events.every((e) => (linked.get(e.eventTicker) ?? []).some((k) => k !== c.row.matchKey))).map((c) => c.row));
  for (const r of taken) {
    out.noContract.push(r);
    audit.log({ stage: "select", matchKey: r.matchKey, action: "REJECTED", rule: "linked_elsewhere", inputs: {}, result: {}, reason: "Every suggested Kalshi event is already linked to another M Science metric or quarter." });
  }
  out.reviewCandidates = out.reviewCandidates.filter((c) => !taken.has(c.row));
  out.pendingReview = out.pendingReview.filter((r) => !taken.has(r));
  return out;
}
