// Synthetic estimates exercise the timing summary without loading client data or market prices.
import assert from "node:assert/strict";
import type { MkInput } from "./mkTests";
import { threePeriodSummary } from "./strategy";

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
assert.deepEqual(early.m.changeFromEarly, { mean: null, median: null });
assert.deepEqual([mid.m.n, mid.c.n, mid.k.n], [2, 1, 2]);
near(mid.m.mean, 0.15, "a contract can count again in another period");
near(mid.m.changeFromEarly.mean, -0.4, "Mid mean change is the error difference divided by Early mean APE");
near(mid.m.changeFromEarly.median, -0.25, "median change uses Early median APE");
near(mid.c.changeFromEarly.mean, 0.5, "consensus change uses its own baseline");
near(mid.k.changeFromEarly.mean, -1 / 6, "Kalshi change uses its own baseline");
assert.deepEqual([late.m.n, late.c.n, late.k.n], [2, 0, 2]);
near(late.m.changeFromEarly.mean, 1, "Late mean change can be positive");
near(late.k.mean, 0.5, "a finite zero Kalshi estimate has defined APE");
assert.deepEqual(late.c, { n: 0, mean: null, median: null, changeFromEarly: { mean: null, median: null } });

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
console.log("strategy.check: all passed");
