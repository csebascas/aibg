// Synthetic estimates exercise the strategy without loading client data or market prices.
import assert from "node:assert/strict";
import type { MkInput } from "./mkTests";
import { buildPortfolio, threePeriodSummary, type PortfolioExclusionReason } from "./strategy";

const reportTs = Date.UTC(2026, 9, 20) / 1000;
const input = (matchKey: string, days: number, M: number, C: number | null, K: number | null): MkInput => ({
  matchKey, tier: "T1", reportTs, estimateTs: reportTs - days * 86400,
  M, C, K, sigmaK: 5, A: 100,
});
const near = (actual: number | null, expected: number, description: string) => {
  assert.ok(actual !== null && Math.abs(actual - expected) < 1e-12, `${description}: got ${actual}, expected ${expected}`);
};

const summary = threePeriodSummary([
  input("a", 90, 120, 130, 100),
  input("a", 80, 60, null, 140),
  input("b", 31, 110, null, null),
  input("c", 60, 150, 110, null),
  input("d", 32, NaN, 100, 110),
  input("e", 65, 110, null, null),
  input("a", 30, 110, 120, 105),
  input("b", 15, 120, null, 120),
  input("a", 14, 135, null, 100),
  input("b", 3, 165, null, 0),
  input("too early", 90.01, 900, 900, 900),
  input("too late", 2.99, 900, 900, 900),
  { ...input("unknown report time", 7, 900, 900, 900), reportTs: null },
  { ...input("unknown estimate time", 7, 900, 900, 900), estimateTs: null },
  { ...input("not reported", 20, 900, 900, 900), A: null },
  { ...input("zero actual", 20, 900, 900, 900), A: 0 },
  { ...input("nonfinite actual", 20, 900, 900, 900), A: Infinity },
]);
const [early, mid, late] = summary.periods;
assert.deepEqual(summary.periods.map(({ label, window }) => [label, window]), [
  ["Early", "90–31"], ["Mid", "30–15"], ["Late", "14–3"],
]);
assert.deepEqual(summary.excluded, { noReportTime: 2, tooLate: 1, tooEarly: 1 });
assert.deepEqual([early.m.n, early.c.n, early.k.n], [4, 3, 2], "each source counts its own usable contracts");
near(early.m.mean, 0.25, "opposite-signed revisions average by absolute error, with one vote per contract");
near(early.m.median, 0.2, "median uses contract-level errors");
near(early.c.mean, 2 / 15, "missing consensus revisions do not dilute the mean");
near(early.c.median, 0.1, "consensus median includes a valid zero error");
near(early.k.mean, 0.15, "Kalshi counts a forecast even if M Science is missing");
near(early.k.median, 0.15, "Kalshi median uses its own set of contracts");
assert.deepEqual([early.mMinusC.n, early.mMinusK.n], [2, 1], "paired counts require both forecasts in the same revision");
assert.equal(early.mMinusK.ci, null, "one paired contract cannot establish a confidence interval");
assert.equal(late.mMinusC.meanD, null, "no shared revisions leave the comparison unavailable");
assert.deepEqual(early.m.changeFromEarly, { mean: null, median: null });
assert.deepEqual([mid.m.n, mid.c.n, mid.k.n], [2, 1, 2]);
near(mid.m.mean, 0.15, "a contract can count again in another period");
near(mid.m.changeFromEarly.mean, -0.25, "Mid mean change is the error difference divided by Early mean APE");
near(mid.m.changeFromEarly.median, -0.25, "median change uses Early median APE");
near(mid.c.changeFromEarly.mean, -1 / 3, "consensus change uses its own baseline");
near(mid.k.changeFromEarly.mean, -0.75, "Kalshi change uses its own baseline");
assert.deepEqual([late.m.n, late.c.n, late.k.n], [2, 0, 2]);
near(late.m.changeFromEarly.mean, 1.5, "Late mean change can be positive");
near(late.k.mean, 0.5, "a finite zero Kalshi estimate has defined APE");
assert.equal(late.c.n, 0);
assert.deepEqual(late.c.changeFromEarly, { mean: null, median: null });
assert.equal(late.m.earlyMinusCurrent.n, 2);
near(late.m.earlyMinusCurrent.meanD, -0.3, "early minus late uses identical contract sets");

const dated = threePeriodSummary([{ ...input("date only", 30.5, 105, null, 102), publicationTs: reportTs - 30 * 86400 }]);
assert.deepEqual(dated.periods.map(period => period.m.n), [0, 1, 0], "date-only publication date chooses the timing window independently of the pricing cutoff");
const fractional = threePeriodSummary([
  input("before month", 30.5, 110, null, null),
  input("before fortnight", 14.5, 110, null, null),
  input("before week", 7.5, 110, null, null),
]).periods;
assert.deepEqual(fractional.map((period) => period.m.n), [1, 1, 1], "collapsed periods preserve fractional day boundaries");

const zeroOrMissingEarly = threePeriodSummary([
  input("a", 40, 100, null, 100),
  input("a", 20, 120, 110, 110),
  input("a", 10, 100, 100, 100),
]).periods;
assert.equal(zeroOrMissingEarly[0].m.mean, 0, "zero baseline remains a measured APE");
assert.equal(zeroOrMissingEarly[0].c.mean, null, "a missing baseline remains unavailable");
for (const period of zeroOrMissingEarly.slice(1)) {
  for (const source of [period.m, period.c, period.k]) {
    assert.deepEqual(source.changeFromEarly, { mean: null, median: null }, "no change is calculable from zero or missing Early APE");
  }
}
const openEstimate = (eventTicker: string, overrides: Partial<MkInput> = {}): MkInput => ({
  ...input(eventTicker, 3, 110, 105, 100),
  eventTicker, A: null, sigmaK: 10, volume: 139, snapshotQuality: "ok", ...overrides,
});
const options = { participationRate: 0.05, limit: 10 };

const signals = buildPortfolio([
  openEstimate("above", { flags: ["POOR_FIT", "FEW_STRIKES", "SANITY_RANGE", "SANITY_C"] }),
  openEstimate("below", { M: 70, C: 105, volume: 300 }),
  openEstimate("neutral", { M: 75, C: 100, volume: 70 }),
  openEstimate("missing", { M: 80, C: null, volume: 1, reportTs: null }),
], options);
assert.deepEqual(signals.candidates.map((candidate) => candidate.eventTicker), ["below", "neutral", "above", "missing"],
  "rank by upside proxy, using normalized divergence for ties");
const [below, neutral, above, missing] = signals.candidates;
assert.deepEqual(signals.candidates.map(({ direction, signalZ, consensusDivergence, consensusAgreement }) =>
  [direction, signalZ, consensusDivergence, consensusAgreement]), [
  ["below", 3, 5, "disagrees"],
  ["below", 2.5, 0, "neutral"],
  ["above", 1, 5, "agrees"],
  ["below", 2, null, "missing"],
]);
assert.deepEqual(signals.candidates.map(({ volume, capacityContracts, capacityDollars, upsideProxyDollars }) =>
  [volume, capacityContracts, capacityDollars, upsideProxyDollars]), [
  [300, 15, 15, 15],
  [70, 3, 3, 3],
  [139, 6, 6, 3],
  [1, 0, 0, 0],
], "floor participation size before applying the capped proxy");
assert.deepEqual(above.warnings, ["POOR_FIT", "FEW_STRIKES", "SANITY_RANGE", "SANITY_C"]);
assert.deepEqual([below.warnings, neutral.warnings, missing.warnings], [[], [], []]);
assert.deepEqual(signals.totals, { capacityContracts: 24, capacityDollars: 24, upsideProxyDollars: 21, consensusConfirmed: 1 });
assert.deepEqual(signals.exclusions, []);

const ranked = buildPortfolio([
  openEstimate("revised", { matchKey: "old", estimateTs: reportTs - 6 * 86400, M: 140, volume: 1000 }),
  openEstimate("stronger", { M: 130, C: 150, volume: 200 }),
  openEstimate("revised", { matchKey: "new", estimateTs: reportTs - 4 * 86400, volume: 90 }),
  openEstimate("revised", { matchKey: "low quality", snapshotQuality: "low" }),
  openEstimate("revised", { matchKey: "mid", estimateTs: reportTs - 5 * 86400 }),
  openEstimate("outside top N", { M: 95, volume: 30 }),
], { participationRate: 0.1, limit: 2 });
assert.deepEqual(ranked.candidates.map(({ matchKey, volume }) => [matchKey, volume]), [["stronger", 200], ["new", 90]],
  "use the newest eligible revision's own signal and volume before ranking and limiting");
assert.deepEqual(ranked.totals, { capacityContracts: 29, capacityDollars: 29, upsideProxyDollars: 24.5, consensusConfirmed: 2 },
  "only the selected candidates contribute to the totals");
assert.deepEqual(new Map(ranked.exclusions.map(({ matchKey, reasons }) => [matchKey, reasons])), new Map([
  ["old", ["SUPERSEDED"]],
  ["low quality", ["LOW_QUALITY"]],
  ["mid", ["SUPERSEDED"]],
]));

const mixedOutcomes = buildPortfolio([
  openEstimate("reported-event", { matchKey: "earlier blank revision", estimateTs: reportTs - 5 * 86400 }),
  openEstimate("open-event"),
  openEstimate("reported-event", { matchKey: "revision with outcome", estimateTs: reportTs - 4 * 86400, A: 104, K: null }),
  openEstimate("reported-event", { matchKey: "later blank revision" }),
], options);
assert.deepEqual(mixedOutcomes.candidates.map(({ eventTicker }) => eventTicker), ["open-event"],
  "an outcome on an unusable fit excludes every revision of that event");
assert.deepEqual(new Map(mixedOutcomes.exclusions.map(({ matchKey, reasons }) => [matchKey, reasons])), new Map([
  ["earlier blank revision", ["REPORTED"]],
  ["revision with outcome", ["REPORTED", "INVALID_K"]],
  ["later blank revision", ["REPORTED"]],
]));

const exclusionCases: [string, Partial<MkInput>, PortfolioExclusionReason[]][] = [
  ["reported", { A: 0 }, ["REPORTED"]],
  ["missing market", { K: null }, ["INVALID_K"]],
  ["invalid market", { K: Infinity }, ["INVALID_K"]],
  ["missing spread", { sigmaK: null }, ["INVALID_SIGMA_K"]],
  ["zero spread", { sigmaK: 0 }, ["INVALID_SIGMA_K"]],
  ["negative spread", { sigmaK: -5 }, ["INVALID_SIGMA_K"]],
  ["invalid spread", { sigmaK: Infinity }, ["INVALID_SIGMA_K"]],
  ["missing volume", { volume: undefined }, ["INVALID_VOLUME"]],
  ["zero volume", { volume: 0 }, ["INVALID_VOLUME"]],
  ["negative volume", { volume: -1 }, ["INVALID_VOLUME"]],
  ["invalid volume", { volume: NaN }, ["INVALID_VOLUME"]],
  ["flat signal", { M: 100 }, ["NO_DIVERGENCE"]],
  ["invalid estimate", { M: NaN }, ["INVALID_M"]],
  ["low quality flag", { flags: ["LOW_QUALITY"] }, ["LOW_QUALITY"]],
  ["inverted fit", { flags: ["INVERTED"] }, ["INVERTED"]],
  ["outside ladder", { flags: ["OUT_OF_LADDER"] }, ["OUT_OF_LADDER"]],
  ["multiple blocking flags", { flags: ["LOW_QUALITY", "INVERTED", "OUT_OF_LADDER", "POOR_FIT"], snapshotQuality: "low" },
    ["LOW_QUALITY", "INVERTED", "OUT_OF_LADDER"]],
  ["missing event ticker", { eventTicker: undefined }, ["MISSING_EVENT_TICKER"]],
  ["missing snapshot time", { estimateTs: null }, ["MISSING_ESTIMATE_TIME"]],
  ["less than three days", { estimateTs: reportTs - 2.99 * 86400 }, ["TOO_LATE"]],
];
const excluded = buildPortfolio(exclusionCases.map(([name, overrides]) => openEstimate(name, overrides)), options);
assert.deepEqual(excluded.candidates, []);
assert.deepEqual(new Map(excluded.exclusions.map(({ matchKey, reasons }) => [matchKey, reasons])),
  new Map(exclusionCases.map(([name, , reasons]) => [name, reasons])),
  "list all applicable reasons for ineligible snapshots");
assert.deepEqual(excluded.exclusions.find(({ matchKey }) => matchKey === "multiple blocking flags")?.warnings, ["POOR_FIT"]);
assert.deepEqual(excluded.totals, { capacityContracts: 0, capacityDollars: 0, upsideProxyDollars: 0, consensusConfirmed: 0 });

console.log("strategy.check: all passed");
