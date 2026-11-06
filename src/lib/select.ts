// Step 2: exact-key join of the uploaded M Science rows against the Kalshi contract index, plus the three
// safety checks (1-to-1, fiscal window, unit bracket). Every decision is written to the audit log as it happens.
// Pure function: no network, no React. Audit records carry the match key, rule names and ratios only, never CSV text.

import { type AuditLog, DEFAULT_THRESHOLDS, type Thresholds } from "./audit";
import type { MsRow } from "./ingest";
import { type IndexRow, type MatchIndex, groupByKey } from "./matchIndex";

export interface Matched { row: MsRow; event: IndexRow; /** null while an active Kalshi event has not settled. */ daysAfterPeriodEnd: number | null }
export interface Blocked { row: MsRow; rule: string; reason: string }
export interface ReviewCandidate { row: MsRow; events: IndexRow[] }
export interface Selection { matched: Matched[]; noContract: MsRow[]; pendingReview: MsRow[]; reviewCandidates: ReviewCandidate[]; blocked: Blocked[] }

/** How far (in units of the ladder's own span, at least 25% of its top strike) M or C may sit outside the strikes. */
const BRACKET_SLACK = 0.25;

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
  const accept = (row: MsRow, ev: IndexRow, rule: "exact_key" | "auto_exact_key") => {
    // Fiscal-quarter window: settlement 0..75 days after period_end_date. Catches fiscal-vs-calendar labelling mistakes.
    const [minD, maxD] = thresholds.fiscalWindowDays;
    const days = ev.settlementTs === null ? null : (ev.settlementTs * 1000 - periodEndMs(row.periodEnd)) / dayMs;
    if (days !== null && (days < minD || days > maxD)) {
      block(row, "fiscal_window", `Settlement ${Math.round(days)} days after period end (allowed ${minD} to ${maxD}); likely a calendar/fiscal mismatch.`,
        { period_end_date: row.periodEnd, settlement_ts: ev.settlementTs }, { days_after_period_end: Math.round(days), max_allowed: maxD }, ev.eventTicker);
      return;
    }
    if (!bracketsLadder(ev.strikes, row.M, row.C)) {
      const hi = Math.max(...ev.strikes, 0);
      block(row, "unit_bracket", "Neither M nor C is anywhere near the strike range; probably a units bug.",
        { strike_min: ev.strikes.length ? Math.min(...ev.strikes) : null, strike_max: ev.strikes.length ? hi : null }, { m_over_strike_max: hi ? row.M / hi : null }, ev.eventTicker);
      return;
    }
    out.matched.push({ row, event: ev, daysAfterPeriodEnd: days === null ? null : Math.round(days) });
    audit.log({ stage: "select", matchKey: row.matchKey, eventTicker: ev.eventTicker, action: "ACCEPTED", rule, inputs: { period_end_date: row.periodEnd },
      result: { days_after_period_end: days === null ? null : Math.round(days), n_strikes: ev.strikes.length }, reason: days === null ? "Exact Kalshi match on an active event; settlement timing will be checked when it resolves." : rule === "auto_exact_key" ? "Unique exact Kalshi phrase match passed safety checks." : "Exact key match on an APPROVED event; fiscal window and unit bracket passed." });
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
        const tickerToken = row.parts.ticker.replace(/[^A-Z0-9]/g, "");
        const identityMatches = (e: IndexRow) => e.eventTicker.toUpperCase().replace(/[^A-Z0-9]/g, "").includes(tickerToken);
        // Some older shared-store records have an incorrect company folder. The
        // event ticker is Kalshi's own identity, so never let a cross-ticker
        // record block or create a match just because its copied meta label is wrong.
        const events = index.rows.filter((e) => e.labelStatus === "UNLABELED" && e.ticker === row.parts.ticker && e.fiscalYear === row.parts.fiscalYear && e.fiscalQuarter === row.parts.fiscalQuarter && e.kalshiMetricPhrase !== null && phrase(e.kalshiMetricPhrase) === phrase(row.parts.metric) && identityMatches(e));
        if (events.length === 1 && identityMatches(events[0]!)) {
          accept(row, events[0]!, "auto_exact_key");
          continue;
        }
        if (events.length) {
          out.pendingReview.push(row);
          out.reviewCandidates.push({ row, events });
          audit.log({ stage: "select", matchKey: row.matchKey, eventTicker: events[0]!.eventTicker, action: "FLAGGED", rule: "auto_metric_review", inputs: {}, result: { candidates: events.map((e) => e.eventTicker) }, reason: "An unlabelled Kalshi event has the same ticker, fiscal quarter, and metric phrase; review its rules before approving." });
        } else {
          out.noContract.push(row);
          audit.log({ stage: "select", matchKey: row.matchKey, action: "REJECTED", rule: "no_contract", inputs: {}, result: { candidates: cands.length }, reason: cands.length ? "Only UNLABELED or REJECTED events carry this key." : "No Kalshi event in the index has this key (normal: many KPIs have no market)." });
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
  return out;
}
