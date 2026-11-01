// Self-check for lib/estimateStats.ts (synthetic numbers only). Run: npm run check:estimates
import type { ContractSummary } from "./contracts";
import type { Estimate, Lane, RungRead } from "./estimates";
import { compareRow, dummyDataset, median, pctOf, signTestP, spread, summarize } from "./estimateStats";

const ok = (cond: boolean, what: string) => { if (!cond) throw new Error(`FAIL: ${what}`); };
const near = (a: number, b: number, tol = 1e-9) => Math.abs(a - b) <= tol;

ok(near(pctOf(110, 100), 10) && near(pctOf(90, 100), -10) && near(pctOf(-90, -100), 10), "percent of reported, sign follows above/below");
ok(near(median([5, 1, 3]), 3) && near(median([1, 2, 3, 4]), 2.5), "median");
const s = spread([10, -20, 30])!;
ok(s.n === 3 && near(s.meanAbs, 20) && near(s.medianAbs, 20) && near(s.meanSigned, 20 / 3), "spread: abs mean/median and signed bias");
ok(near(signTestP(5, 5), 1) && near(signTestP(10, 0), 2 / 1024) && signTestP(0, 0) === 1, "exact sign test");

const row = (o: Partial<Estimate>): Estimate => ({ id: "x", ticker: "T", eventId: "E", metric: "m", asOf: 0, estimate: 105, consensus: 90, reported: 100, unit: "", note: "", dummy: true, ...o });
const mk = (strike: number, p: number): RungRead => ({ market: { strike } as ContractSummary, strike, p, ageSec: 0 });
const ladder = [mk(90, 0.9), mk(100, 0.7), mk(110, 0.3), mk(120, 0.1)]; // 50% crossing at 105
const c = compareRow(row({}), "lbl", ladder)!;
ok(near(c.estimatePct, 5) && near(c.consensusPct!, -10) && near(c.market!, 105) && near(c.marketPct!, 5) && near(c.diffPts!, 0), "compareRow: est 105 vs reported 100, market 105");
ok(compareRow(row({ reported: null }), "l", ladder) === null && compareRow(row({ reported: 0 }), "l", ladder) === null && compareRow(row({ estimate: null }), "l", ladder) === null, "unscorable rows skipped");
ok(compareRow(row({ unit: "COUNT (M)", estimate: 0.000105, consensus: null, reported: 0.0001 }), "l", null)!.estimate === 105, "units are converted before comparing");
ok(compareRow(row({}), "l", null)!.marketPct === null, "no ladder read = no market number");

const gp = compareRow(row({ estimate: 12, consensus: 11, reported: 10 }), "g", ladder, "points")!;
ok(gp.kind === "points" && near(gp.estimatePct, 2) && near(gp.consensusPct!, 1), "growth-rate contracts: miss in plain points, not % of the %");
const topHeavy = [mk(100, 0.9), mk(110, 0.8)]; // above 50% at every strike: guess is beyond the top
ok(compareRow(row({}), "l", topHeavy)!.marketCensored === true, "censored when beyond the ladder");

const rows = [
  compareRow(row({ estimate: 101 }), "a", ladder)!,   // MScience 1%, market 5% -> closer
  compareRow(row({ estimate: 102 }), "b", ladder)!,   // 2% vs 5%
  compareRow(row({ estimate: 120 }), "c", ladder)!,   // 20% vs 5% -> farther
  compareRow(row({ estimate: 99 }), "d", topHeavy)!,  // censored
];
const all = summarize(rows, { insideOnly: false }), inside = summarize(rows, { insideOnly: true });
ok(all.nScored === 4 && all.nPaired === 4 && all.nCensored === 1 && inside.nPaired === 3, "counts, inside-only drops the censored row");
ok(near(inside.diff!.mean, ((1 - 5) + (2 - 5) + (20 - 5)) / 3) && inside.diff!.mscienceCloser === 2 && inside.diff!.marketCloser === 1, "paired difference and who was closer");
ok(inside.estimatePaired!.n === inside.market!.n, "estimate and market spreads use the same rows");

const evMarkets = (outs: ("yes" | "no")[]) => outs.map((o, i) => ({ strike: 100 + 10 * i, outcome: o, ticker: "T" }) as ContractSummary);
const lane = { event: { id: "KX-E", markets: evMarkets(["yes", "yes", "no", "no"]) }, label: "Q1 2026 · Things", start: 0, end: 9e9, reportDay: 1e7 } as unknown as Lane;
let n = 0;
const d1 = dummyDataset([lane], () => `i${n++}`), d2 = dummyDataset([lane], () => `j${n++}`);
ok(d1.length === 1 && d1[0].dummy && d1[0].reported! > 110 && d1[0].reported! < 120, "dummy reported lies inside the settled range");
ok(d1[0].estimate === d2[0].estimate && d1[0].asOf === d2[0].asOf, "dummy set is the same every time");
const pctLane = { ...lane, event: { id: "KX-G", markets: [10, 12, 14].map((x, i) => ({ strike: x, strikeLabel: `Above ${x}%`, outcome: i < 2 ? "yes" : "no", ticker: "T" }) as ContractSummary) } } as unknown as Lane;
const dg = dummyDataset([pctLane], () => "g")[0];
ok(Math.abs(dg.estimate! - dg.reported!) < 3, "dummy growth rows miss by points, not by a % of the %");
ok(dummyDataset([{ ...lane, reportDay: null }], () => "z").length === 0, "no report day = no dummy row");

console.log("estimateStats.check: all passed");
