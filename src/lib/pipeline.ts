// The whole match-key pipeline in one call: ingest -> select -> prices -> K -> M/K tests.
// Pure of React, memory only. loadTicks reads the PUBLIC contract store; nothing from the CSV is sent anywhere.
// One AuditLog for the run; the manifest holds a hash of the CSV, never its contents.
import { AuditLog, buildManifest, sha256Hex, type RunManifest, type Thresholds, DEFAULT_THRESHOLDS } from "./audit";
import { ingestMScienceCsv, type IngestResult, type MsRow, type Tier } from "./ingest";
import { applyApprovals } from "./approvals";
import type { IndexRow, MatchIndex } from "./matchIndex";
import { selectContracts, type Selection } from "./select";
import { loadTicks as defaultLoadTicks, type LadderTicks } from "./prices";
import { estimateK, tagVolumes, type KResult } from "./kEstimate";
import { ladderStep, maseScales } from "./errorBase";
import { leadTimeResults, runMkTests, type MkInput } from "./mkTests";

export interface PipelineRow {
  key: string; keyDisplay: string; tier: Tier;
  status: "scored" | "unreported" | "unscorable" | "no_contract" | "pending_review" | "blocked" | "rejected" | "dropped" | "k_failed";
  rule?: string; reason: string;
  row?: MsRow; event?: IndexRow; k?: KResult; input?: MkInput;
  reviewEvents?: IndexRow[];
}
export interface PipelineResult {
  /** The index this run matched against: the local one with the team's shared approvals applied. */
  index: MatchIndex;
  audit: AuditLog; manifest: RunManifest; ingest: IngestResult; selection: Selection;
  /** One per CSV data line, input order; every row accounted for. */
  rows: PipelineRow[];
  ks: KResult[]; inputs: MkInput[]; tests: ReturnType<typeof runMkTests>; leadTime: ReturnType<typeof leadTimeResults>;
  counts: { uploaded: number; matched: number; noContract: number; pendingReview: number; blocked: number; rejected: number; dropped: number; scored: number;
    /** matched / valid uploaded keys (rows that passed ingest) */ matchRate: number };
}

export interface PipelineOpts {
  loadTicks?: (ev: IndexRow) => Promise<LadderTicks[]>;
  thresholds?: Partial<Thresholds>;
  indexVersion?: string;
}

export async function runPipeline(csvText: string, index: MatchIndex, opts: PipelineOpts = {}): Promise<PipelineResult> {
  const th: Thresholds = { ...DEFAULT_THRESHOLDS, ...opts.thresholds };
  const load = opts.loadTicks ?? defaultLoadTicks;
  const audit = new AuditLog();
  const manifest = buildManifest({ csvHash: await sha256Hex(csvText), indexVersion: opts.indexVersion ?? index.version, runId: audit.runId, thresholds: th });

  const ingest = ingestMScienceCsv(csvText, audit);
  index = await applyApprovals(index, index.approvals ?? [], ingest.clean);
  const selection = selectContracts(ingest.clean, index, audit, th);

  // Prices -> K, one matched row at a time (a failed load must not sink the batch).
  // M Science often publishes several revisions for a contract-quarter. Those rows
  // need separate as-of calculations, but they all read the same immutable ladder.
  const ladderCache = new Map<string, Promise<LadderTicks[]>>();
  const loadForEvent = (event: IndexRow) => {
    let pending = ladderCache.get(event.eventTicker);
    if (!pending) {
      pending = load(event);
      ladderCache.set(event.eventTicker, pending);
    }
    return pending;
  };
  const ks: KResult[] = [];
  const kByLine = new Map<number, KResult>();
  const failByLine = new Map<number, string>();
  for (const m of selection.matched) {
    try {
      const k = estimateK(m, await loadForEvent(m.event), audit, th);
      ks.push(k); kByLine.set(m.row.line, k);
    } catch (e) {
      // message only (ours or the store's), never CSV values
      const why = e instanceof Error ? e.message : "unknown error";
      failByLine.set(m.row.line, why);
      audit.log({ stage: "estimate", matchKey: m.row.matchKey, eventTicker: m.event.eventTicker, action: "REJECTED", rule: "k_failed", inputs: {}, result: {}, reason: `Could not compute K: ${why}` });
    }
  }
  // volume split over the events that have a usable K, so empty ladders don't drag the median
  tagVolumes(ks.filter((k) => k.K !== null || k.KMedianInterp !== null), audit);

  // Error-base scales: MASE from every reported value in the file (all periods, matched or not), Steps from the event's full ladder.
  const mase = maseScales(ingest.clean);
  const inputByLine = new Map<number, MkInput>();
  for (const m of selection.matched) {
    const k = kByLine.get(m.row.line); if (!k) continue;
    inputByLine.set(m.row.line, { matchKey: m.row.matchKey, tier: m.row.tier, estimateTs: k.T, reportTs: m.event.reportTs ?? null,
      M: m.row.M, C: m.row.C, K: k.K, sigmaK: k.sigmaK, A: m.row.A, vol: k.volumeTag,
      step: ladderStep(m.event.strikes), maseScale: mase.get(m.row.matchKey) ?? null });
  }
  const inputs = [...inputByLine.values()];
  const tests = runMkTests(inputs);
  const leadTime = leadTimeResults(inputs);
  audit.log({ stage: "analysis", action: "COMPUTED", rule: "mk_tests", inputs: { n_inputs: inputs.length }, result: { groups: tests.groups.length, excluded: tests.excluded.length }, reason: "M vs K tests run." });

  // one PipelineRow per CSV data line
  const matchedByLine = new Map(selection.matched.map((m) => [m.row.line, m]));
  const blockedByLine = new Map(selection.blocked.map((b) => [b.row.line, b]));
  const noContract = new Set(selection.noContract.map((r) => r.line));
  const pending = new Set(selection.pendingReview.map((r) => r.line));
  const reviewEventsByLine = new Map(selection.reviewCandidates.map((r) => [r.row.line, r.events]));
  const similarByLine = new Set(selection.reviewCandidates.filter((r) => r.similarity).map((r) => r.row.line));
  const cleanByLine = new Map(ingest.clean.map((r) => [r.line, r]));
  const rejByLine = new Map(ingest.rejected.map((r) => [r.line, r]));
  const dropByLine = new Map(ingest.dropped.map((d) => [d.line, d]));
  const headerReject = ingest.rejected.find((r) => r.line === 1);

  const rows: PipelineRow[] = [];
  for (let line = 2; line <= ingest.summary.rowsIn + 1; line++) {
    const c = cleanByLine.get(line);
    if (c) {
      const base = { key: c.matchKey, keyDisplay: c.keyDisplay, tier: c.tier, row: c };
      const m = matchedByLine.get(line), b = blockedByLine.get(line);
      if (m) {
        const k = kByLine.get(line), input = inputByLine.get(line);
        if (!k) rows.push({ ...base, event: m.event, status: "k_failed", rule: "k_failed", reason: `Could not compute K: ${failByLine.get(line) ?? "unknown error"}` });
        else if (k.K === null && k.KMedianInterp === null) rows.push({ ...base, event: m.event, k, input, status: "k_failed", rule: "fit_excluded", reason: `Neither market method could produce an estimate (${k.flags.join(", ") || "no flags"}).` });
        else if (c.A === null) rows.push({ ...base, event: m.event, k, input, status: "unreported", reason: "Not reported yet; K is shown but not scored." });
        else if (c.A === 0) rows.push({ ...base, event: m.event, k, input, status: "unscorable", rule: "zero_actual", reason: "The reported value is zero: scored under MASE and Steps, but % of reported is undefined." });
        else rows.push({ ...base, event: m.event, k, input, status: "scored", reason: "Scored." });
      } else if (b) rows.push({ ...base, status: "blocked", rule: b.rule, reason: b.reason });
      else if (pending.has(line)) {
        const reviewEvents = reviewEventsByLine.get(line);
        rows.push({ ...base, status: "pending_review", rule: reviewEvents?.length ? (similarByLine.has(line) ? "similar_metric_review" : "auto_metric_review") : "pending_review", reviewEvents,
          reason: reviewEvents?.length ? (similarByLine.has(line) ? "A same-ticker, same-quarter Kalshi event has similar wording (best first); review its rules before approving." : "A same-ticker, same-quarter Kalshi candidate has the same metric phrase; review its rules before approving.") : "Only a PROPOSED label matches this key; waiting for a person to approve it." });
      }
      else if (noContract.has(line)) rows.push({ ...base, status: "no_contract", rule: "no_contract", reason: "No approved Kalshi event has this key." });
      else rows.push({ ...base, status: "blocked", rule: "unaccounted", reason: "Row was not placed by selection." });
      continue;
    }
    const d = dropByLine.get(line);
    if (d) { rows.push({ key: d.matchKey, keyDisplay: d.matchKey, tier: "T1", status: "dropped", rule: "duplicate_key", reason: d.reason }); continue; }
    const r = rejByLine.get(line) ?? headerReject;
    // a rejected row has no usable key or tier; tier is a placeholder
    rows.push({ key: `line ${line}`, keyDisplay: `line ${line}`, tier: "T1", status: "rejected", rule: "ingest", reason: r ? `${r.column}: ${r.reason}` : "Rejected at ingest." });
  }

  const scored = rows.filter((r) => r.status === "scored").length;
  const counts = {
    uploaded: ingest.summary.rowsIn, matched: selection.matched.length, noContract: selection.noContract.length,
    pendingReview: selection.pendingReview.length, blocked: selection.blocked.length, rejected: ingest.rejected.length,
    dropped: ingest.dropped.length, scored, matchRate: ingest.clean.length ? selection.matched.length / ingest.clean.length : 0,
  };
  return { index, audit, manifest, ingest, selection, rows, ks, inputs, tests, leadTime, counts };
}
