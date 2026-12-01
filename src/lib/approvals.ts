// Team-wide approvals, shared by everyone who opens the site (public/match_approvals.json, committed to git).
// The local match index is per machine; this file is the one record every copy of the site applies on load.
//
// M Science metric names never appear in it: each approval stores the SHA-256 fingerprint of the normalised metric
// name, and the browser re-finds the name among the uploaded file's own rows. A fingerprint hides the name from a
// casual reader; it is not encryption (a short guessable name can be found by trying candidates).
//
// Writers: `scripts/kalshi_index.py approve|reject` (also what the Approve / Reject buttons call through the dev
// server). A hosted backend only has to serve GET /match_approvals.json and accept the same approve / reject posts.

import { sha256Hex } from "./audit";
import type { MsRow } from "./ingest";
import { aliasTicker, buildKey, type FiscalQuarter } from "./keys";
import type { IndexRow, MatchIndex } from "./matchIndex";

export interface SharedApproval {
  eventTicker: string; status: "APPROVED" | "REJECTED";
  /** APPROVED only: the M Science key, metric as a fingerprint. fiscalYear/Quarter are M Science's labels. */
  ticker?: string; fiscalYear?: number; fiscalQuarter?: number; metricSha256?: string;
  /** Kalshi's own period label when an approval shifted it by one quarter (fiscal vs calendar). */
  kalshiFiscalLabel?: string | null;
}

/** Same normalisation as the metric part of normalizeKey (keys.ts) and kalshi_index.py's metric_fingerprint. */
export const metricFingerprint = (metric: string) => sha256Hex(metric.replace(/\s+/g, " ").trim().normalize("NFC").toLowerCase());

/** Shape check; a malformed entry is dropped, never half-applied. */
export function parseApprovals(json: unknown): SharedApproval[] {
  const list = (json as { approvals?: unknown } | null)?.approvals;
  if (!Array.isArray(list)) return [];
  return list.filter((a): a is SharedApproval => {
    if (!a || typeof a.eventTicker !== "string") return false;
    if (a.status === "REJECTED") return true;
    return a.status === "APPROVED" && typeof a.ticker === "string" && Number.isInteger(a.fiscalYear) && [0, 1, 2, 3, 4].includes(a.fiscalQuarter)
      && typeof a.metricSha256 === "string" && /^[0-9a-f]{64}$/.test(a.metricSha256);
  });
}

export async function loadApprovals(url = "/match_approvals.json"): Promise<SharedApproval[]> {
  const r = await fetch(url, { cache: "no-store" }).catch(() => null);
  return r && r.ok && (r.headers.get("content-type") ?? "").includes("json") ? parseApprovals(await r.json().catch(() => null)) : [];
}

/**
 * The index with the team's approvals applied for THIS file: an approval links its Kalshi event only when the
 * uploaded rows contain the approved metric (same ticker and fingerprint). A shared decision overrides the local one.
 */
export async function applyApprovals(index: MatchIndex, approvals: SharedApproval[], rows: MsRow[]): Promise<MatchIndex> {
  if (!approvals.length) return index;
  const tickers = new Set(approvals.flatMap((a) => (a.ticker ? [aliasTicker(a.ticker)] : [])));
  const metricOf = new Map<string, string>();
  for (const r of rows) {
    const t = aliasTicker(r.parts.ticker);
    if (!tickers.has(t)) continue;
    const fp = `${t}|${await metricFingerprint(r.parts.metric)}`;
    if (!metricOf.has(fp)) metricOf.set(fp, r.parts.metric);
  }
  const byEvent = new Map(approvals.map((a) => [a.eventTicker, a])); // later entries win
  const applied = index.rows.map((e): IndexRow => {
    const a = byEvent.get(e.eventTicker);
    if (!a) return e;
    if (a.status === "REJECTED") return { ...e, labelStatus: "REJECTED", labelSource: "MANUAL", matchKey: null };
    const metric = metricOf.get(`${aliasTicker(a.ticker!)}|${a.metricSha256}`);
    if (!metric) return e; // this file does not carry that metric
    const fiscalQuarter = a.fiscalQuarter as FiscalQuarter;
    return { ...e, matchKey: buildKey({ ticker: a.ticker!, metric, fiscalYear: a.fiscalYear!, fiscalQuarter }), metric,
      fiscalYear: a.fiscalYear!, fiscalQuarter, labelStatus: "APPROVED", labelSource: "MANUAL" };
  });
  return { ...index, rows: applied };
}
