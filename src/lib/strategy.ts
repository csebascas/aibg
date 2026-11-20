import { median } from "./estimateStats";
import { estimateLeadTime, leadTimeLabel, percentageError, type LeadTimeExcluded, type LeadTimeWindow, type MkInput } from "./mkTests";

const PERIODS = [
  { label: "Early", window: "90–31" },
  { label: "Mid", window: "30–15" },
  { label: "Late", window: "14–3" },
] as const;

type PeriodIndex = 0 | 1 | 2;
const PERIOD_INDEX: Record<LeadTimeWindow["label"], PeriodIndex> = {
  "90–61": 0,
  "60–31": 0,
  "30–15": 1,
  "14–8": 2,
  "7–3": 2,
};

type Source = "m" | "c" | "k";
type Revisions = Record<Source, number[]>;
type Contracts = Map<string, Revisions>;

export interface ApeSummary {
  /** Contracts with a usable estimate for this source. */
  n: number;
  /** Absolute percentage errors and changes are fractions (0.05 is 5%). */
  mean: number | null;
  median: number | null;
  changeFromEarly: { mean: number | null; median: number | null };
}

export type PeriodSummary = (typeof PERIODS)[number] & Record<Source, ApeSummary>;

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

function summarizeSource(contracts: Contracts, source: Source, early?: ApeSummary): ApeSummary {
  const contractApes: number[] = [];
  for (const revisions of contracts.values()) {
    if (revisions[source].length) contractApes.push(mean(revisions[source]));
  }
  const n = contractApes.length;
  const meanApe = n ? mean(contractApes) : null;
  const medianApe = n ? median(contractApes) : null;
  return {
    n, mean: meanApe, median: medianApe,
    changeFromEarly: { mean: relativeChange(meanApe, early?.mean), median: relativeChange(medianApe, early?.median) },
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
      revisions = { m: [], c: [], k: [] };
      contracts.set(row.matchKey, revisions);
    }
    if (m !== null) revisions.m.push(m);
    if (c !== null) revisions.c.push(c);
    if (k !== null) revisions.k.push(k);
  }

  const summarize = (period: PeriodIndex, early?: PeriodSummary): PeriodSummary => ({
    ...PERIODS[period],
    m: summarizeSource(groups[period], "m", early?.m),
    c: summarizeSource(groups[period], "c", early?.c),
    k: summarizeSource(groups[period], "k", early?.k),
  });
  const early = summarize(0);
  return { periods: [early, summarize(1, early), summarize(2, early)], excluded };
}
