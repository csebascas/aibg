// Step 2: exact-key join of the uploaded M Science rows against the Kalshi contract index, plus the three
// safety checks (1-to-1, fiscal window, unit bracket). Every decision is written to the audit log as it happens.
// Pure function: no network, no React. Audit records carry the match key, rule names and ratios only, never CSV text.

import { aliasTicker } from "./keys";
import { asOfFor } from "./prices";
import { type AuditLog, DEFAULT_THRESHOLDS, type Thresholds } from "./audit";
import type { MsRow } from "./ingest";
import { type IndexRow, type MatchIndex, groupByKey } from "./matchIndex";
import { AUTO_MARGIN, AUTO_SCORE, REVIEW_SCORE, metricSimilarity } from "./similar";

export interface Matched { row: MsRow; event: IndexRow; /** Days from the metric period end to the company report, falling back to settlement when necessary. */ daysAfterPeriodEnd: number | null; via: "exact_key" | "auto_exact_key" | "auto_similar_key" }
export interface Blocked { row: MsRow; rule: string; reason: string }
/** similarity: events were found by similar wording (best first), not an exact phrase; scores line up with events. */
export interface ReviewCandidate { row: MsRow; events: IndexRow[]; similarity?: number[] }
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
    // The public report field is a calendar date. An intraday release time is
    // unavailable, so same-day estimates cannot establish a pre-report match.
    if (ev.reportTs != null && Number.isFinite(ev.reportTs)) {
      const reportDate = new Date(ev.reportTs * 1000).toISOString().slice(0, 10);
      if (row.estimateDate >= reportDate) {
        block(row, "on_or_after_report", "Publication is on or after the public report date.",
          { publication_date: row.estimateDate, report_date: reportDate }, {}, ev.eventTicker);
        return;
      }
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
    if (!bracketsLadder(ev.strikes, row.M, row.C)) {
      const hi = Math.max(...ev.strikes, 0);
      block(row, "unit_bracket", "Neither M nor C is anywhere near the strike range; probably a units bug.",
        { strike_min: ev.strikes.length ? Math.min(...ev.strikes) : null, strike_max: ev.strikes.length ? hi : null }, { m_over_strike_max: hi ? row.M / hi : null }, ev.eventTicker);
      return;
    }
    out.matched.push({ row, event: ev, daysAfterPeriodEnd: days === null ? null : Math.round(days), via: rule });
    audit.log({ stage: "select", matchKey: row.matchKey, eventTicker: ev.eventTicker, action: "ACCEPTED", rule, inputs: { period_end_date: row.periodEnd },
      result: { days_after_period_end: days === null ? null : Math.round(days), n_strikes: ev.strikes.length, ...extra }, reason: rule === "auto_similar_key" ? "Similar wording, clearly the best candidate for this ticker and quarter; fiscal window and unit bracket passed." : days === null ? "Exact Kalshi match on an active event; settlement timing will be checked when it resolves." : rule === "auto_exact_key" ? "Unique exact Kalshi phrase match passed safety checks." : "Exact key match on an APPROVED event; fiscal window and unit bracket passed." });
  };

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
          // No exact phrase: rank this ticker + quarter's unlabelled events by wording. A clear winner without a
          // meaning-changing word difference matches (still behind the fiscal window and unit bracket); a plausible
          // one goes to review, best first; anything weaker is no contract.
          const pool = index.rows.filter((e) => e.labelStatus === "UNLABELED" && aliasTicker(e.ticker) === aliasTicker(row.parts.ticker) && e.fiscalYear === row.parts.fiscalYear && e.fiscalQuarter === row.parts.fiscalQuarter && e.kalshiMetricPhrase !== null);
          const ranked = pool.map((e) => ({ e, ...metricSimilarity(row.parts.metric, e.kalshiMetricPhrase!) })).sort((a, b) => b.score - a.score);
          const best = ranked[0], second = ranked[1];
          if (best && best.score >= AUTO_SCORE && !best.conflict && (!second || second.score <= best.score - AUTO_MARGIN)) {
            accept(row, best.e, "auto_similar_key", { similarity: Math.round(best.score * 100) / 100 });
            continue;
          }
          const maybe = ranked.filter((x) => x.score >= REVIEW_SCORE);
          if (maybe.length) {
            out.pendingReview.push(row);
            out.reviewCandidates.push({ row, events: maybe.map((x) => x.e), similarity: maybe.map((x) => Math.round(x.score * 100) / 100) });
            audit.log({ stage: "select", matchKey: row.matchKey, eventTicker: maybe[0]!.e.eventTicker, action: "FLAGGED", rule: "similar_metric_review", inputs: {}, result: { candidates: maybe.map((x) => x.e.eventTicker), similarity: maybe.map((x) => Math.round(x.score * 100) / 100), meaning_conflict: maybe[0]!.conflict }, reason: "A same-ticker, same-quarter Kalshi event has similar wording; review its rules before approving." });
          } else {
            out.noContract.push(row);
            audit.log({ stage: "select", matchKey: row.matchKey, action: "REJECTED", rule: "no_contract", inputs: {}, result: { candidates: cands.length }, reason: cands.length ? "Only UNLABELED or REJECTED events carry this key." : "No Kalshi event in the index has this key (normal: many KPIs have no market)." });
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
  return out;
}
