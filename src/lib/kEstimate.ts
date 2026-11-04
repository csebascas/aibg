// Step 5: K, the market-implied estimate, from one event's snapshot + fitted ladder at the same instant as M.
// Runs in the browser on a matched M Science row; the audit log gets the numbers (it is local, like the CSV).

import { type AuditLog, DEFAULT_THRESHOLDS, type Thresholds } from "./audit";
import { type DistFit, fitLadder, pointsFromSnapshot } from "./distribution";
import type { Matched } from "./select";
import { type LadderTicks, type Snapshot, asOfFor, snapshotAt } from "./prices";

export type KFlag = "INVERTED" | "POOR_FIT" | "OUT_OF_LADDER" | "FEW_STRIKES" | "LOW_QUALITY" | "SANITY_RANGE" | "SANITY_C";

export interface KResult {
  matchKey: string; eventTicker: string; T: number;
  /** Market-implied estimate (normal mean); null when the fit was excluded. */
  K: number | null; sigmaK: number | null; KMedianInterp: number | null;
  /** K - KMedianInterp (base units); how non-normal the ladder looks. */
  gap: number | null;
  r2: number | null;
  volume: number; volumeTag: "HIGH_VOL" | "LOW_VOL" | null;
  flags: KFlag[];
  snapshot: Snapshot; fit: DistFit;
}

/** K should sit inside the strike range and within +/-20% of C; outside is logged as a suspected unit or matching bug. */
export const SANITY_C_FRAC = 0.2;

export function estimateK(m: Matched, ladder: LadderTicks[], audit: AuditLog, th: Thresholds = DEFAULT_THRESHOLDS): KResult {
  const { row, event } = m;
  const T = asOfFor(row);
  const ctx = { matchKey: row.matchKey, eventTicker: event.eventTicker };
  const snapshot = snapshotAt(ladder, T, audit, ctx, th);
  const fit = fitLadder(pointsFromSnapshot(snapshot.strikes), event.strikeType, audit, ctx, th);
  const flags: KFlag[] = [...snapshot.flags, ...fit.flags];
  const K = fit.mu, sigmaK = fit.sigma;

  if (K !== null) {
    const lo = Math.min(...fit.rows.map((r) => r.strike)), hi = Math.max(...fit.rows.map((r) => r.strike));
    const outRange = K < lo || K > hi;
    const outC = row.C !== null && row.C !== 0 && Math.abs(K - row.C) / Math.abs(row.C) > SANITY_C_FRAC;
    if (outRange) flags.push("SANITY_RANGE");
    if (outC) flags.push("SANITY_C");
    audit.log({ stage: "estimate", matchKey: row.matchKey, eventTicker: event.eventTicker, action: outRange || outC ? "FLAGGED" : "COMPUTED", rule: "sanity",
      inputs: { strike_min: lo, strike_max: hi }, result: { K, sigmaK, k_in_strike_range: !outRange, k_within_20pct_of_C: row.C === null ? null : !outC },
      reason: outRange || outC ? "K is outside the strike range or more than 20% from consensus; suspected unit or matching bug." : "K is inside the strike range and near consensus." });
  }
  const gap = K !== null && fit.medianInterp !== null ? K - fit.medianInterp : null;
  audit.log({ stage: "estimate", matchKey: row.matchKey, eventTicker: event.eventTicker, action: "COMPUTED", rule: "k_estimate", inputs: { as_of: T },
    result: { K, sigmaK, K_median_interp: fit.medianInterp, gap, r2: fit.r2, volume: snapshot.volume, flags }, reason: K === null ? "No K: the fit was excluded." : "K is the mean of the fitted normal." });
  return { matchKey: row.matchKey, eventTicker: event.eventTicker, T, K, sigmaK, KMedianInterp: fit.medianInterp, gap, r2: fit.r2, volume: snapshot.volume, volumeTag: null, flags, snapshot, fit };
}

/** Median of the volumes (mean of the middle two for an even count). */
const median = (v: number[]) => { const s = [...v].sort((a, b) => a - b), n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : 0; };

/** Tag events HIGH_VOL / LOW_VOL, split at the batch median of volume at t (ties go to LOW so a single-event batch is LOW). */
export function tagVolumes(results: KResult[], audit: AuditLog): number {
  const cut = median(results.map((r) => r.volume));
  for (const r of results) {
    r.volumeTag = r.volume > cut ? "HIGH_VOL" : "LOW_VOL";
    audit.log({ stage: "estimate", matchKey: r.matchKey, eventTicker: r.eventTicker, action: "COMPUTED", rule: "volume_tag", inputs: { volume: r.volume }, result: { batch_median: cut, tag: r.volumeTag }, reason: `Volume to t is ${r.volume > cut ? "above" : "at or below"} the batch median.` });
  }
  return cut;
}
