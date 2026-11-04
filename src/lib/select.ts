// Step 2: exact-key join of the uploaded M Science rows against the Kalshi contract index, plus the three
// safety checks (1-to-1, fiscal window, unit bracket). Every decision is written to the audit log as it happens.
// Pure function: no network, no React. Audit records carry the match key, rule names and ratios only, never CSV text.

import { type AuditLog, DEFAULT_THRESHOLDS, type Thresholds } from "./audit";
import type { MsRow } from "./ingest";
import { type IndexRow, type MatchIndex, groupByKey } from "./matchIndex";

export interface Matched { row: MsRow; event: IndexRow; daysAfterPeriodEnd: number }
export interface Blocked { row: MsRow; rule: string; reason: string }
export interface Selection { matched: Matched[]; noContract: MsRow[]; pendingReview: MsRow[]; blocked: Blocked[] }

/** How far (in units of the ladder's own span, at least 25% of its top strike) M or C may sit outside the strikes. */
const BRACKET_SLACK = 0.25;

const dayMs = 86400000;
const periodEndMs = (iso: string) => Date.parse(`${iso}T00:00:00Z`);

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
  const out: Selection = { matched: [], noContract: [], pendingReview: [], blocked: [] };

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
        audit.log({ stage: "select", matchKey: row.matchKey, eventTicker: cands.find((e) => e.labelStatus === "PROPOSED")!.eventTicker, action: "FLAGGED", rule: "pending_review", inputs: {}, result: { statuses: cands.map((e) => e.labelStatus) }, reason: "Only a PROPOSED label matches this key; it is not used until a person approves it." });
      } else {
        out.noContract.push(row);
        audit.log({ stage: "select", matchKey: row.matchKey, action: "REJECTED", rule: "no_contract", inputs: {}, result: { candidates: cands.length }, reason: cands.length ? "Only UNLABELED or REJECTED events carry this key." : "No Kalshi event in the index has this key (normal: many KPIs have no market)." });
      }
      continue;
    }

    const ev = approved[0];
    const keysOfEvent = eventKeys.get(ev.eventTicker);
    if (keysOfEvent && keysOfEvent.size > 1) {
      block(row, "one_to_one", "This Kalshi event is approved under more than one key; index error.", {}, { keys: keysOfEvent.size }, ev.eventTicker);
      continue;
    }

    // Fiscal-quarter window: settlement 0..75 days after period_end_date. Catches fiscal-vs-calendar labelling mistakes.
    const [minD, maxD] = thresholds.fiscalWindowDays;
    if (ev.settlementTs === null) {
      block(row, "fiscal_window", "Event has no settlement date, so the fiscal window cannot be checked.", { period_end_date: row.periodEnd }, {}, ev.eventTicker);
      continue;
    }
    const days = (ev.settlementTs * 1000 - periodEndMs(row.periodEnd)) / dayMs;
    if (days < minD || days > maxD) {
      block(row, "fiscal_window", `Settlement ${Math.round(days)} days after period end (allowed ${minD} to ${maxD}); likely a calendar/fiscal mismatch.`,
        { period_end_date: row.periodEnd, settlement_ts: ev.settlementTs }, { days_after_period_end: Math.round(days), max_allowed: maxD }, ev.eventTicker);
      continue;
    }

    // Unit bracket: strikes live in base units, so M must already be in base units here (ingest scales it).
    if (!bracketsLadder(ev.strikes, row.M, row.C)) {
      const hi = Math.max(...ev.strikes, 0);
      block(row, "unit_bracket", "Neither M nor C is anywhere near the strike range; probably a units bug.",
        { strike_min: ev.strikes.length ? Math.min(...ev.strikes) : null, strike_max: ev.strikes.length ? hi : null }, { m_over_strike_max: hi ? row.M / hi : null }, ev.eventTicker);
      continue;
    }

    out.matched.push({ row, event: ev, daysAfterPeriodEnd: Math.round(days) });
    audit.log({ stage: "select", matchKey: row.matchKey, eventTicker: ev.eventTicker, action: "ACCEPTED", rule: "exact_key", inputs: { period_end_date: row.periodEnd },
      result: { days_after_period_end: Math.round(days), n_strikes: ev.strikes.length }, reason: "Exact key match on an APPROVED event; fiscal window and unit bracket passed." });
  }
  return out;
}
