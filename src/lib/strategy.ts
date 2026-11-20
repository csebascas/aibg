import { median } from "./estimateStats";
import type { KFlag } from "./kEstimate";
import { estimateLeadTime, leadTimeLabel, pairedT, percentageError, type PairedT, type LeadTimeExcluded, type LeadTimeWindow, type MkInput } from "./mkTests";

export const PERIODS = [
  { label: "Early", window: "90–31" },
  { label: "Mid", window: "30–15" },
  { label: "Late", window: "14–3" },
] as const;

type PeriodIndex = 0 | 1 | 2;
export const PERIOD_INDEX: Record<LeadTimeWindow["label"], PeriodIndex> = {
  "90–61": 0,
  "60–31": 0,
  "30–15": 1,
  "14–8": 2,
  "7–3": 2,
};

type Source = "m" | "c" | "k";
type Comparison = "mMinusC" | "mMinusK";
type Revisions = Record<Source | Comparison, number[]>;
type Contracts = Map<string, Revisions>;

export interface ApeSummary {
  /** Contracts with a usable estimate for this source. */
  n: number;
  /** Absolute percentage errors and changes are fractions (0.05 is 5%). */
  mean: number | null;
  median: number | null;
  changeFromEarly: { mean: number | null; median: number | null };
  earlyMinusCurrent: PairedT;
}

export type PeriodSummary = (typeof PERIODS)[number] & Record<Source, ApeSummary> & Record<Comparison, PairedT>;

export interface ThreePeriodSummary {
  periods: [early: PeriodSummary, mid: PeriodSummary, late: PeriodSummary];
  excluded: LeadTimeExcluded;
}

const mean = (values: number[]): number => values.reduce((sum, value) => sum + value, 0) / values.length;

function absoluteError(estimate: number | null, actual: number): number | null {
  if (estimate === null || !Number.isFinite(estimate)) return null;
  const ape = Math.abs(percentageError(estimate, actual));
  return Number.isFinite(ape) ? ape : null;
}

function relativeChange(current: number | null, early: number | null | undefined): number | null {
  return current !== null && early ? (current - early) / early : null;
}

function contractMeans(contracts: Contracts, source: keyof Revisions): number[] {
  const means: number[] = [];
  for (const revisions of contracts.values()) {
    if (revisions[source].length) means.push(mean(revisions[source]));
  }
  return means;
}

function summarizeSource(contracts: Contracts, source: Source, early?: Contracts): ApeSummary {
  const means = contractMeans(contracts, source);
  const pairedEarly: number[] = [], pairedCurrent: number[] = [];
  for (const [key, revisions] of contracts) {
    const baseline = early?.get(key)?.[source];
    if (baseline?.length && revisions[source].length) {
      pairedEarly.push(mean(baseline));
      pairedCurrent.push(mean(revisions[source]));
    }
  }
  return {
    n: means.length, mean: means.length ? mean(means) : null, median: means.length ? median(means) : null,
    earlyMinusCurrent: pairedT(pairedEarly.map((value, i) => value - pairedCurrent[i])),
    changeFromEarly: {
      mean: pairedEarly.length ? relativeChange(mean(pairedCurrent), mean(pairedEarly)) : null,
      median: pairedEarly.length ? relativeChange(median(pairedCurrent), median(pairedEarly)) : null,
    },
  };
}

/** Average revisions within each period and contract before summarizing each forecast's APE. */
export function threePeriodSummary(inputs: MkInput[]): ThreePeriodSummary {
  const groups: [Contracts, Contracts, Contracts] = [new Map(), new Map(), new Map()];
  const excluded: LeadTimeExcluded = { noReportTime: 0, tooLate: 0, tooEarly: 0 };
  for (const row of inputs) {
    if (row.A === null || !Number.isFinite(row.A) || row.A === 0) continue;
    const m = absoluteError(row.M, row.A), c = absoluteError(row.C, row.A), k = absoluteError(row.K, row.A);
    if (m === null && c === null && k === null) continue;

    const days = estimateLeadTime(row);
    if (days === null) { excluded.noReportTime++; continue; }
    const label = leadTimeLabel(days);
    if (label === null) {
      if (days < 3) excluded.tooLate++;
      else if (days > 90) excluded.tooEarly++;
      continue;
    }
    const contracts = groups[PERIOD_INDEX[label]];
    let revisions = contracts.get(row.matchKey);
    if (!revisions) {
      revisions = { m: [], c: [], k: [], mMinusC: [], mMinusK: [] };
      contracts.set(row.matchKey, revisions);
    }
    if (m !== null) revisions.m.push(m);
    if (c !== null) revisions.c.push(c);
    if (k !== null) revisions.k.push(k);
    if (m !== null && c !== null) revisions.mMinusC.push(m - c);
    if (m !== null && k !== null) revisions.mMinusK.push(m - k);
  }

  const summarize = (period: PeriodIndex, early?: Contracts): PeriodSummary => ({
    ...PERIODS[period],
    mMinusC: pairedT(contractMeans(groups[period], "mMinusC")),
    mMinusK: pairedT(contractMeans(groups[period], "mMinusK")),
    m: summarizeSource(groups[period], "m", early),
    c: summarizeSource(groups[period], "c", early),
    k: summarizeSource(groups[period], "k", early),
  });
  const early = summarize(0);
  return { periods: [early, summarize(1, groups[0]), summarize(2, groups[0])], excluded };
}

const BLOCKING_FLAGS = ["LOW_QUALITY", "INVERTED", "OUT_OF_LADDER"] as const;

export type PortfolioExclusionReason = (typeof BLOCKING_FLAGS)[number]
  | "REPORTED" | "CLOSED" | "MISSING_EVENT_TICKER" | "MISSING_ESTIMATE_TIME" | "TOO_LATE"
  | "INVALID_M" | "INVALID_K" | "INVALID_SIGMA_K" | "INVALID_VOLUME"
  | "NO_DIVERGENCE" | "SUPERSEDED";

export interface PortfolioExclusion {
  matchKey: string;
  eventTicker: string | null;
  estimateTs: number | null;
  reasons: PortfolioExclusionReason[];
  warnings: KFlag[];
}

export interface PortfolioCandidate {
  matchKey: string;
  eventTicker: string;
  estimateTs: number;
  direction: "above" | "below";
  signalZ: number;
  /** Consensus minus K, in the same units as K. */
  consensusDivergence: number | null;
  consensusAgreement: "agrees" | "disagrees" | "neutral" | "missing";
  /** Cumulative contracts traded across the event ladder through the as-of cutoff. */
  volume: number;
  capacityContracts: number;
  /** Capacity proxy using the $1 maximum payout per contract. */
  capacityDollars: number;
  upsideProxyDollars: number;
  warnings: KFlag[];
}

interface PortfolioOptions {
  /** Fraction of cumulative as-of volume used in the capacity proxy. */
  participationRate: number;
  limit: number;
  /** Uploaded outcomes may come from revisions missing an eligible Kalshi snapshot. */
  reportedMatchKeys?: ReadonlySet<string>;
}

export interface PortfolioResult {
  candidates: PortfolioCandidate[];
  exclusions: PortfolioExclusion[];
  /** Totals across the selected candidates after event deduplication and the limit. */
  totals: {
    capacityContracts: number;
    capacityDollars: number;
    upsideProxyDollars: number;
    consensusConfirmed: number;
  };
}

const finite = (value: number | null | undefined): value is number => typeof value === "number" && Number.isFinite(value);

function assessCandidate(row: MkInput, participationRate: number, reported: boolean): PortfolioCandidate | PortfolioExclusion {
  const { matchKey, M, C, K, sigmaK, volume } = row;
  const eventTicker = row.eventTicker?.trim() ? row.eventTicker : null;
  const estimateTs = finite(row.estimateTs) ? row.estimateTs : null;
  const hasM = finite(M);
  const hasK = finite(K);
  const hasSpread = finite(sigmaK) && sigmaK > 0;
  const hasVolume = finite(volume) && volume > 0;
  const days = estimateLeadTime(row);
  const reasons: PortfolioExclusionReason[] = [];
  if (reported) reasons.push("REPORTED");
  else if (row.eventClosedAtRun) reasons.push("CLOSED");
  if (eventTicker === null) reasons.push("MISSING_EVENT_TICKER");
  if (estimateTs === null) reasons.push("MISSING_ESTIMATE_TIME");
  if (days !== null && days < 3) reasons.push("TOO_LATE");
  if (!hasM) reasons.push("INVALID_M");
  if (!hasK) reasons.push("INVALID_K");
  if (!hasSpread) reasons.push("INVALID_SIGMA_K");
  if (!hasVolume) reasons.push("INVALID_VOLUME");
  if (hasM && hasK && M === K) reasons.push("NO_DIVERGENCE");

  const flags = new Set(row.flags);
  if (row.snapshotQuality === "low") flags.add("LOW_QUALITY");
  for (const flag of BLOCKING_FLAGS) {
    if (flags.delete(flag)) reasons.push(flag);
  }
  const warnings = [...flags];

  if (eventTicker === null || estimateTs === null || !hasK || !hasSpread || !hasVolume || reasons.length) {
    return { matchKey, eventTicker, estimateTs, reasons, warnings };
  }

  const divergence = M - K;
  const direction = divergence > 0 ? "above" : "below";
  const signalZ = Math.abs(divergence) / sigmaK;
  const consensusDivergence = finite(C) ? C - K : null;
  let consensusAgreement: PortfolioCandidate["consensusAgreement"] = "missing";
  if (consensusDivergence !== null) {
    if (consensusDivergence === 0) consensusAgreement = "neutral";
    else consensusAgreement = Math.sign(consensusDivergence) === Math.sign(divergence) ? "agrees" : "disagrees";
  }

  const capacityContracts = Math.floor(volume * participationRate);
  // Each binary contract has a maximum payout of $1.
  const capacityDollars = capacityContracts;
  const upsideProxyDollars = capacityDollars * Math.min(1, signalZ / 2);
  return {
    matchKey, eventTicker, estimateTs, direction, signalZ, consensusDivergence, consensusAgreement,
    volume, capacityContracts, capacityDollars, upsideProxyDollars, warnings,
  };
}

function superseded({ matchKey, eventTicker, estimateTs, warnings }: PortfolioCandidate): PortfolioExclusion {
  return { matchKey, eventTicker, estimateTs, reasons: ["SUPERSEDED"], warnings };
}

/** Rank the newest eligible publication snapshot per event by the volume-based upside proxy. */
export function buildPortfolio(inputs: MkInput[], { participationRate, limit, reportedMatchKeys }: PortfolioOptions): PortfolioResult {
  const hasReportedOutcome = ({ A, eventSettled, matchKey }: MkInput) =>
    A !== null || eventSettled === true || reportedMatchKeys?.has(matchKey) === true;
  // A revision can establish the event's outcome even if its own snapshot cannot qualify.
  const reportedEvents = new Set<string>();
  for (const row of inputs) {
    if (row.eventTicker?.trim() && hasReportedOutcome(row)) reportedEvents.add(row.eventTicker);
  }

  const newestByEvent = new Map<string, PortfolioCandidate>();
  const exclusions: PortfolioExclusion[] = [];
  for (const row of inputs) {
    const reported = hasReportedOutcome(row) || reportedEvents.has(row.eventTicker ?? "");
    const candidate = assessCandidate(row, participationRate, reported);
    if ("reasons" in candidate) {
      exclusions.push(candidate);
      continue;
    }

    const previous = newestByEvent.get(candidate.eventTicker);
    if (!previous || candidate.estimateTs > previous.estimateTs) {
      newestByEvent.set(candidate.eventTicker, candidate);
      if (previous) exclusions.push(superseded(previous));
    } else {
      exclusions.push(superseded(candidate));
    }
  }

  const candidates = [...newestByEvent.values()]
    .sort((a, b) => b.upsideProxyDollars - a.upsideProxyDollars || b.signalZ - a.signalZ)
    .slice(0, Math.max(0, limit));
  const totals = { capacityContracts: 0, capacityDollars: 0, upsideProxyDollars: 0, consensusConfirmed: 0 };
  for (const candidate of candidates) {
    totals.capacityContracts += candidate.capacityContracts;
    totals.capacityDollars += candidate.capacityDollars;
    totals.upsideProxyDollars += candidate.upsideProxyDollars;
    if (candidate.consensusAgreement === "agrees") totals.consensusConfirmed++;
  }
  return { candidates, exclusions, totals };
}
