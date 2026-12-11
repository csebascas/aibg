// Self-check for lib/mkTests.ts. Synthetic numbers only; reference values come from scipy run locally on invented data.
// Run: npm run check:mktests (esbuild bundles this file and node runs it).
import { aggregateContracts, type MkInput, directionTest, leadTimeLabel, leadTimeResults, pairedT, residuals, runMkTests, tCdf, tQuantile, wilcoxon } from "./mkTests";
import { byPeriod, byVolume, perQuarter, summarize } from "./breakouts";

const ok = (cond: boolean, what: string) => { if (!cond) throw new Error(`FAIL: ${what}`); };
const near = (a: number | null, b: number, tol: number, what: string) => ok(a !== null && Math.abs(a - b) <= tol, `${what}: got ${a}, want ${b}`);

// Reference numbers from scipy 1.18.1 (ttest_rel, wilcoxon, binomtest) on invented data. Regenerate with any scipy; values are not client data.
const REF = {
  exact12: { d: [0.01, 0.019, 0.0018, -0.0167, -0.0036, -0.0197, 0.0118, 0.0502, -0.0048, -0.0086, 0.0247, 0.0207], t: [1.2324445288860522, 0.2434756708908702, -0.005553478175637726, 0.019686811508971058], df: 11, w: 0.30126953125, wMethod: "exact" },
  normal40: { d: [0.0112, -0.0199, 0.0071, 0.0289, -0.0323, -0.0057, -0.049, -0.0307, -0.0473, 0.0009, -0.03, 0.0161, 0.0127, 0.0024, -0.0675, -0.0082, 0.0065, 0.0114, -0.0379, -0.0063, -0.0214, -0.0163, 0.0398, -0.0162, 0.007, 0.0345, -0.0095, 0.0046, 0.0113, 0.0099, -0.0288, 0.0103, 0.0488, -0.0384, 0.0338, 0.0116, -0.0112, 0.068, 0.0309, -0.028], t: [-0.5337818011331525, 0.596521997759094, -0.011602222394781968, 0.006757222394781966], df: 39, w: 0.6769088846820761, wMethod: "normal" },
  ties18: { d: [0.0, 0.0, 0.0, 0.01, -0.0, 0.01, 0.03, -0.01, 0.0, -0.01, 0.0, -0.02, -0.01, -0.0, 0.02, 0.02, -0.03, -0.02], t: [-0.15572755022841211, 0.8780819912578818, -0.00808228903170512, 0.00697117792059401], df: 17, w: 0.9280450629474928, wMethod: "normal" },
  small3: { d: [0.0294, -0.0498, -0.0039], t: [-0.3527980306084903, 0.7579521587827793, -0.10688594574595654, 0.09068594574595655], df: 2, w: 0.75, wMethod: "exact" },
  binom: [[10, 7, 0.34375], [37, 24, 0.09887174959294498], [8, 8, 0.0078125], [50, 25, 1.0]] as [number, number, number][], // [n, hits, p]
};
const ROWS: MkInput[] = [
  {matchKey: "T0|Metric|2026|Q1", tier: "T2", M: 64.9, C: null, K: 67.13, sigmaK: 3.158, A: 63.16, vol: "HIGH_VOL"},
  {matchKey: "T1|Metric|2026|Q1", tier: "T1", M: 138.99, C: 150.01, K: 137.8, sigmaK: 7.019, A: 140.39, vol: "LOW_VOL"},
  {matchKey: "T2|Metric|2026|Q1", tier: "T1", M: 144.8, C: 142.01, K: 140.62, sigmaK: 7.139, A: 142.79, vol: "HIGH_VOL"},
  {matchKey: "T3|Metric|2026|Q1", tier: "T2", M: 114.11, C: 111.88, K: 107.8, sigmaK: 5.708, A: 114.16, vol: "LOW_VOL"},
  {matchKey: "T4|Metric|2026|Q1", tier: "T1", M: 73.88, C: 76.17, K: 76.36, sigmaK: 3.698, A: 73.95, vol: "HIGH_VOL"},
  {matchKey: "T5|Metric|2026|Q1", tier: "T1", M: 104.74, C: 107.51, K: 110.27, sigmaK: 5.238, A: 104.76, vol: "LOW_VOL"},
  {matchKey: "T6|Metric|2026|Q1", tier: "T2", M: 81.33, C: 79.23, K: 88.73, sigmaK: 4.361, A: 87.22, vol: "HIGH_VOL"},
  {matchKey: "T7|Metric|2026|Q1", tier: "T1", M: 116.54, C: 127.48, K: 110.57, sigmaK: 5.789, A: 115.78, vol: "LOW_VOL"},
  {matchKey: "T8|Metric|2026|Q1", tier: "T1", M: 85.11, C: 86.29, K: 81.79, sigmaK: 4.221, A: 84.42, vol: "HIGH_VOL"},
  {matchKey: "T9|Metric|2026|Q1", tier: "T2", M: 104.77, C: null, K: 100.86, sigmaK: 5.096, A: 101.91, vol: "LOW_VOL"},
  {matchKey: "T10|Metric|2026|Q1", tier: "T1", M: 64.9, C: 65.21, K: 61.74, sigmaK: 3.256, A: 65.11, vol: "HIGH_VOL"},
  {matchKey: "T11|Metric|2026|Q1", tier: "T1", M: 126.55, C: 136.78, K: 132.75, sigmaK: 6.553, A: 131.05, vol: "LOW_VOL"},
  {matchKey: "T12|Metric|2026|Q1", tier: "T2", M: 50.21, C: 51.16, K: 51.66, sigmaK: 2.572, A: 51.43, vol: "HIGH_VOL"},
  {matchKey: "T13|Metric|2026|Q1", tier: "T1", M: 124.36, C: 110.84, K: 115.65, sigmaK: 6.129, A: 122.58, vol: "LOW_VOL"},
  {matchKey: "T14|Metric|2026|Q1", tier: "T1", M: 70.0, C: 65.36, K: 62.01, sigmaK: 3.397, A: 67.94, vol: "HIGH_VOL"},
  {matchKey: "T15|Metric|2026|Q1", tier: "T2", M: 78.85, C: 88.73, K: 84.56, sigmaK: 4.201, A: 84.01, vol: "LOW_VOL"},
  {matchKey: "T16|Metric|2026|Q1", tier: "T1", M: 146.42, C: 146.97, K: 147.55, sigmaK: 7.402, A: 148.04, vol: "HIGH_VOL"},
  {matchKey: "T17|Metric|2026|Q1", tier: "T1", M: 121.58, C: 123.99, K: 131.11, sigmaK: 6.214, A: 124.28, vol: "LOW_VOL"},
  {matchKey: "T18|Metric|2026|Q1", tier: "T2", M: 86.5, C: null, K: 88.31, sigmaK: 4.558, A: 91.16, vol: "HIGH_VOL"},
  {matchKey: "T19|Metric|2026|Q1", tier: "T1", M: 96.59, C: 93.06, K: 92.28, sigmaK: 4.65, A: 93.0, vol: "LOW_VOL"},
  {matchKey: "T20|Metric|2026|Q1", tier: "T1", M: 127.67, C: 130.65, K: 128.47, sigmaK: 6.53, A: 130.6, vol: "HIGH_VOL"},
  {matchKey: "T21|Metric|2026|Q1", tier: "T2", M: 78.68, C: 80.25, K: 82.02, sigmaK: 4.163, A: 83.27, vol: "LOW_VOL"},
  {matchKey: "T22|Metric|2026|Q1", tier: "T1", M: 68.28, C: 72.37, K: 68.9, sigmaK: 3.565, A: 71.29, vol: "HIGH_VOL"},
  {matchKey: "T23|Metric|2026|Q1", tier: "T1", M: 97.1, C: 95.13, K: 90.8, sigmaK: 4.896, A: 97.92, vol: "LOW_VOL"},
  {matchKey: "T24|Metric|2026|Q1", tier: "T2", M: 146.0, C: 146.61, K: 151.51, sigmaK: 7.307, A: 146.14, vol: "HIGH_VOL"},
  {matchKey: "T25|Metric|2026|Q1", tier: "T1", M: 66.91, C: 67.95, K: 69.95, sigmaK: 3.42, A: 68.39, vol: "LOW_VOL"},
  {matchKey: "T26|Metric|2026|Q1", tier: "T1", M: 138.55, C: 128.52, K: 123.52, sigmaK: 6.576, A: 131.52, vol: "HIGH_VOL"},
  {matchKey: "T27|Metric|2026|Q1", tier: "T2", M: 127.9, C: null, K: 129.98, sigmaK: 6.51, A: 130.2, vol: "LOW_VOL"},
  {matchKey: "T28|Metric|2026|Q1", tier: "T1", M: 139.85, C: 140.6, K: 146.02, sigmaK: 7.078, A: 141.56, vol: "HIGH_VOL"},
  {matchKey: "T29|Metric|2026|Q1", tier: "T1", M: 77.33, C: 76.58, K: 79.71, sigmaK: 3.764, A: 75.28, vol: "LOW_VOL"},
  {matchKey: "T30|Metric|2026|Q1", tier: "T2", M: 55.95, C: 56.24, K: 50.18, sigmaK: 2.695, A: 53.9, vol: "HIGH_VOL"},
  {matchKey: "T31|Metric|2026|Q1", tier: "T1", M: 53.74, C: 54.06, K: 53.52, sigmaK: 2.606, A: 52.11, vol: "LOW_VOL"},
  {matchKey: "T32|Metric|2026|Q1", tier: "T1", M: 139.11, C: 123.8, K: 128.17, sigmaK: 6.558, A: 131.16, vol: "HIGH_VOL"},
  {matchKey: "T33|Metric|2026|Q1", tier: "T2", M: 111.19, C: 116.52, K: 110.09, sigmaK: 5.372, A: 107.44, vol: "LOW_VOL"},
  {matchKey: "T34|Metric|2026|Q1", tier: "T1", M: 126.25, C: 140.38, K: 127.65, sigmaK: 6.77, A: 135.4, vol: "HIGH_VOL"},
  {matchKey: "T35|Metric|2026|Q1", tier: "T1", M: 63.33, C: 56.74, K: 61.23, sigmaK: 3.064, A: 61.27, vol: "LOW_VOL"},
  {matchKey: "T36|Metric|2026|Q1", tier: "T2", M: 136.52, C: null, K: 138.05, sigmaK: 6.814, A: 136.28, vol: "HIGH_VOL"},
  {matchKey: "T37|Metric|2026|Q1", tier: "T1", M: 122.33, C: 118.06, K: 126.93, sigmaK: 6.335, A: 126.69, vol: "LOW_VOL"},
  {matchKey: "T38|Metric|2026|Q1", tier: "T1", M: 106.38, C: 116.46, K: 108.34, sigmaK: 5.694, A: 113.87, vol: "HIGH_VOL"},
  {matchKey: "T39|Metric|2026|Q1", tier: "T2", M: 108.72, C: 109.85, K: 115.5, sigmaK: 5.66, A: 113.2, vol: "LOW_VOL"},
  {matchKey: "T40|Metric|2026|Q1", tier: "T1", M: 123.16, C: 117.89, K: 116.78, sigmaK: 6.11, A: 122.2, vol: "HIGH_VOL"},
  {matchKey: "T41|Metric|2026|Q1", tier: "T1", M: 56.94, C: 49.37, K: 53.56, sigmaK: 2.634, A: 52.67, vol: "LOW_VOL"},
  {matchKey: "T42|Metric|2026|Q1", tier: "T2", M: 144.4, C: 135.05, K: 143.83, sigmaK: 7.224, A: 144.48, vol: "HIGH_VOL"},
  {matchKey: "T43|Metric|2026|Q1", tier: "T1", M: 115.34, C: 116.14, K: 120.02, sigmaK: 5.786, A: 115.72, vol: "LOW_VOL"},
  {matchKey: "T44|Metric|2026|Q1", tier: "T1", M: 116.14, C: 104.73, K: 122.95, sigmaK: 5.812, A: 116.24, vol: "HIGH_VOL"},
];
// per group key `${tier}|${vol}`: M and C each as { n, t: [stat, p, ciLo, ciHi], w: wilcoxon p, dir: [n, hits, p] }
const E2E: Record<string, Record<'M' | 'C', { n: number; t: number[]; w: number; dir: number[] }>> = {"all|all": {"M": {"n": 45, "t": [1.0561994883578176, 0.2966419823445102, -0.0048032568394023685, 0.015381585059078742], "w": 0.2990583890706696, "dir": [45, 34, 0.0008240823595997425]}, "C": {"n": 40, "t": [-0.5545719734075144, 0.5823540837645423, -0.01583013675786727, 0.00901752155787964], "w": 0.6818356072761534, "dir": [40, 30, 0.0022214337732293643]}}, "T1|all": {"M": {"n": 30, "t": [1.720235535189443, 0.09604559176734426, -0.0019712902973766707, 0.02283987558722346], "w": 0.09987351198833944, "dir": [30, 23, 0.005222879350185395]}, "C": {"n": 30, "t": [0.21882671988125305, 0.8283178057984533, -0.012445593882706996, 0.015427880488961133], "w": 0.7112110447124703, "dir": [30, 24, 0.0014309063553810122]}}, "T2|all": {"M": {"n": 15, "t": [-0.5866381283953735, 0.5667865417306523, -0.023285410135043455, 0.013283224214379018], "w": 0.5614013671875, "dir": [15, 11, 0.11846923828124999]}, "C": {"n": 10, "t": [-1.3756577705824984, 0.20219275886511073, -0.04786043313642095, 0.011663112517708015], "w": 0.232421875, "dir": [10, 6, 0.75390625]}}, "all|HIGH_VOL": {"M": {"n": 23, "t": [1.5751757576105883, 0.1294880013970293, -0.003049069445102635, 0.02231053396100638], "w": 0.16952300071716309, "dir": [23, 17, 0.03468966484069824]}, "C": {"n": 20, "t": [0.7740340980369521, 0.4484355601549138, -0.010054018158772741, 0.02185418818975933], "w": 0.2305126190185547, "dir": [20, 17, 0.0025768280029296875]}}, "T1|HIGH_VOL": {"M": {"n": 15, "t": [1.7337973870036847, 0.10490934963700833, -0.0030591420612240024, 0.028869704528063308], "w": 0.1876220703125, "dir": [15, 10, 0.30175781249999994]}, "C": {"n": 15, "t": [1.9553679682964935, 0.07080159854707235, -0.0012574618861603583, 0.02721900041273617], "w": 0.05535888671875, "dir": [15, 13, 0.00738525390625]}}, "T2|HIGH_VOL": {"M": {"n": 8, "t": [0.3163796945644651, 0.7609400104732466, -0.022600455902856715, 0.02958236176075629], "w": 0.7421875, "dir": [8, 7, 0.0703125]}, "C": {"n": 5, "t": [-0.6925092447076665, 0.5267208804878827, -0.07685180536216732, 0.04616786990638623], "w": 0.625, "dir": [5, 4, 0.375]}}};

// Student t: textbook values (scipy.stats.t.ppf(0.975, df))
near(tQuantile(0.975, 1), 12.706204736432095, 1e-6, "t crit df=1");
near(tQuantile(0.975, 11), 2.200985160082949, 1e-9, "t crit df=11");
near(tQuantile(0.975, 1000), 1.9623390808264078, 1e-9, "t crit df=1000");
near(tCdf(0, 5), 0.5, 1e-12, "t cdf at 0");
near(tCdf(-1, 1), 0.25, 1e-12, "Cauchy cdf at -1");

// the four hand sets: paired t, CI, Wilcoxon
for (const k of ["exact12", "normal40", "ties18", "small3"] as const) {
  const ref = REF[k], t = pairedT(ref.d), w = wilcoxon(ref.d);
  near(t.t, ref.t[0], 1e-9, `${k} t`); near(t.p, ref.t[1], 1e-9, `${k} t p`);
  near(t.ci![0], ref.t[2], 1e-9, `${k} CI low`); near(t.ci![1], ref.t[3], 1e-9, `${k} CI high`);
  ok(t.df === ref.df, `${k} df`);
  near(w.p, ref.w, 5e-7, `${k} wilcoxon p`);
  ok(w.method === ref.wMethod, `${k} wilcoxon method (${w.method})`);
}
const zeros = REF.ties18.d.filter((x) => x === 0).length;
ok(zeros >= 3 && wilcoxon(REF.ties18.d).nZero === zeros && wilcoxon(REF.ties18.d).n === 18 - zeros, "zeros are dropped and counted");
ok(pairedT(REF.small3.d).hint && !pairedT(REF.small3.d).tooFew, "3 pairs: runs, flagged as a hint");

// direction: exact binomial against 50%
for (const [n, hits, p] of REF.binom) {
  const est = Array.from({ length: n }, (_, i) => (i < hits ? 1 : -1)), truth = new Array<number>(n).fill(1);
  const r = directionTest(est, truth);
  ok(r.n === n && r.hits === hits, "direction counts"); near(r.p, p, 1e-12, `binom ${hits}/${n}`);
}
const dz = directionTest([1, 0, -1, null], [1, 1, 0, 1]);
ok(dz.n === 1 && dz.nSkipped === 3, "zero or missing signs are skipped, not counted as misses");

// tiny n: no NaN anywhere, tooFew set
for (const d of [[], [0.02], [0, 0], [0.01, 0.01, 0.01]]) {
  const t = pairedT(d), w = wilcoxon(d);
  for (const v of [t.meanD, t.sd, t.se, t.t, t.p, w.p]) ok(v === null || !Number.isNaN(v), "no NaN for tiny n");
  ok(d.length < 2 ? t.tooFew : true, "tooFew when under 2 pairs");
}
const same = pairedT([0.01, 0.01, 0.01]);
ok(same.p === 0 && same.ci![0] === 0.01, "identical differences: p 0, CI a point");
ok(pairedT([0, 0, 0]).p === 1, "all-zero differences: p 1");
ok(runMkTests([]).groups.every((g) => g.m.paired.tooFew && g.m.plain.paired.startsWith("Not enough")), "empty input is handled");

// residuals: formulas and exclusions
const one = residuals([
  { matchKey: "X|M|2026|Q1", tier: "T1", M: 110, C: 90, K: 100, sigmaK: 5, A: 104 },
  { matchKey: "NOA", tier: "T1", M: 1, C: null, K: 1, sigmaK: 1, A: null },
  { matchKey: "ZERO", tier: "T1", M: 1, C: null, K: 1, sigmaK: 1, A: 0 },
  { matchKey: "NOK", tier: "T2", M: 1, C: null, K: null, sigmaK: null, A: 1 },
]);
ok(one.rows.length === 1 && one.excluded.length === 3, "exclusions listed");
const r0 = one.rows[0];
near(r0.errM, 6 / 104, 1e-12, "err_M"); near(r0.errK, -4 / 104, 1e-12, "err_K"); near(r0.errC!, -14 / 104, 1e-12, "err_C");
near(r0.d, 4 / 104 - 6 / 104, 1e-12, "d = absErrK - absErrM"); near(r0.zA!, 0.8, 1e-12, "z_A"); near(r0.gapMK, 0.1, 1e-12, "gap_MK");
near(r0.mMinusK, 6 / 104 - 4 / 104, 1e-12, "mMinusK = absErrM - absErrK");
ok(r0.sgnM === 1 && r0.sgnA === 1 && r0.sgnC === -1, "direction signs");

// K=0 is a valid estimate. The relative-to-K diagnostic alone is undefined.
const zeroMarket = residuals([{ matchKey: "ZERO_K", tier: "T1", M: -3, C: null, K: 0, sigmaK: null, A: -2 }]);
ok(zeroMarket.excluded.length === 0 && zeroMarket.rows[0].gapMK === null, "zero K enters paired accuracy");
near(zeroMarket.rows[0].errM, -0.5, 1e-12, "signed error correctly represents a negative actual");

// Consensus excludes late revisions without consensus from both sides of its comparison.
const partialConsensus = runMkTests([
  { matchKey: "PARTIAL", tier: "T1", M: 90, C: 95, K: 85, sigmaK: null, A: 100 },
  { matchKey: "PARTIAL", tier: "T1", M: 100, C: null, K: 135, sigmaK: null, A: 100 },
]);
near(partialConsensus.groups[0].c.paired.meanD, 0.1, 1e-12, "consensus and Kalshi misses use identical publications");
ok(partialConsensus.groups[0].c.direction.hits === 1, "consensus direction uses the same publications");

// Headline and report breakouts reuse paired quarter errors and continuous elapsed timing.
const paired = [
  { matchKey: "VARYING", tier: "T1", M: 90, C: null, K: 105, sigmaK: null, A: 100, estimateTs: 0, reportTs: 14.5 * 86400 },
  { matchKey: "VARYING", tier: "T1", M: 110, C: null, K: 105, sigmaK: null, A: 100, estimateTs: 0, reportTs: 30.5 * 86400 },
] satisfies MkInput[];
const obs = residuals(paired).rows.map((r) => ({ ...r, volume: 25 }));
const headline = summarize(perQuarter(obs));
near(headline.mErr, 0.1, 1e-12, "headline revising estimates average misses and do not cancel");
near(headline.kErr, 0.05, 1e-12, "headline Kalshi miss");
ok(headline.mCloser === 0, "headline names the same winner as detailed results");
ok(byVolume(obs).groups.find((group) => group.summary.n > 0)?.summary.mCloser === 0, "volume groups retain paired quarter ranking");
const breakout = byPeriod(obs);
ok(breakout[0].quarters.n === 1 && breakout[1].quarters.n === 1, "fractional timing gaps enter a window");

// Lead-time analysis uses the exact effective estimate timestamp and a public report timestamp;
// it must not fall back to market close when the report time is unavailable.
const timed = residuals([
  { matchKey: "TIMED", tier: "T1", M: 101, C: null, K: 100, sigmaK: 1, A: 100, estimateTs: 1_000_000, reportTs: 1_000_000 + 61.5 * 86400 },
  { matchKey: "NO_REPORT_TIME", tier: "T1", M: 101, C: null, K: 100, sigmaK: 1, A: 100, estimateTs: 1_000_000, reportTs: null },
]).rows;
near(timed[0].daysBeforeReport, 61.5, 1e-12, "report-relative lead time");
ok(timed[1].daysBeforeReport === null, "missing report timestamp stays unbucketed");

// Lead-time windows preserve one contract-quarter observation per window, not one per revision.
{
  const reportTs = 20_000_000;
  const snapshots: MkInput[] = [
    { matchKey: "WINDOWED", tier: "T1", M: 110, C: null, K: 100, sigmaK: 1, A: 100, estimateTs: reportTs - 20 * 86400, reportTs },
    { matchKey: "WINDOWED", tier: "T1", M: 100, C: null, K: 110, sigmaK: 1, A: 100, estimateTs: reportTs - 16 * 86400, reportTs },
    { matchKey: "WINDOWED", tier: "T1", M: 105, C: null, K: 100, sigmaK: 1, A: 100, estimateTs: reportTs - 45 * 86400, reportTs },
    { matchKey: "WINDOWED", tier: "T1", M: 110, C: null, K: 100, sigmaK: 1, A: 100, estimateTs: reportTs - 0.9 * 86400, reportTs },
    { matchKey: "WINDOWED", tier: "T1", M: 110, C: null, K: 100, sigmaK: 1, A: 100, estimateTs: reportTs - 20 * 86400, reportTs: null },
  ];
  const lead = leadTimeResults(snapshots);
  const mid = lead.find((x) => x.window.label === "30–15")!;
  const early = lead.find((x) => x.window.label === "90–31")!;
  ok(mid.rows.length === 1 && early.rows.length === 1, "one contract observation in each populated lead-time window");
  near(mid.rows[0].mMinusK, 0, 1e-12, "revisions are averaged within the 30–15 day window");
  near(early.rows[0].mMinusK, 0.05, 1e-12, "90–31 day snapshot is retained independently");
  ok(lead[0].excluded.tooLate === 1 && lead[0].excluded.noReportTime === 1, "late and undated snapshots are counted outside windows");
  ok(leadTimeLabel(0.9) === null && leadTimeLabel(1) === "14–1" && leadTimeLabel(14) === "14–1" && leadTimeLabel(14.1) === "30–15" && leadTimeLabel(31) === "90–31" && leadTimeLabel(90.1) === null, "lead-time boundaries are inclusive only where specified");
  const primary = runMkTests(snapshots);
  ok(primary.rows.length === 1 && primary.updates.length === 5, "primary contract-quarter analysis remains unchanged");
}

// Three MScience updates on one contract remain three contemporaneous comparisons, then become one N.
{
  const updates = residuals([
    { matchKey: "ONE|Metric|2026|Q1", tier: "T1", M: 110, C: null, K: 100, sigmaK: 5, A: 100 }, // M miss 10%, K 0%
    { matchKey: "ONE|Metric|2026|Q1", tier: "T1", M: 100, C: null, K: 110, sigmaK: 5, A: 100 }, // M 0%, K 10%
    { matchKey: "ONE|Metric|2026|Q1", tier: "T1", M: 105, C: null, K: 100, sigmaK: 5, A: 100 }, // M 5%, K 0%
  ]).rows;
  const contracts = aggregateContracts(updates);
  near(contracts[0].absErrM, 0.05, 1e-12, "contract mean M error over updates");
  near(contracts[0].absErrK, 1 / 30, 1e-12, "contract mean K error over updates");
  ok(contracts.length === 1 && contracts[0].updates === 3, "three updates become one contract observation");
  const report = runMkTests(updates.map((r, i) => ({ matchKey: r.matchKey, tier: r.tier, M: [110, 100, 105][i], C: null, K: [100, 110, 100][i], sigmaK: 5, A: 100 })));
  ok(report.rows.length === 1 && report.updates.length === 3, "significance report uses one N for contract");
}

// end to end against scipy, for every tier x volume group, M and C
const rep = runMkTests(ROWS);
ok(rep.groups.length === 6 && rep.excluded.length === 0, "six groups");
for (const g of rep.groups) {
  const ref = E2E[`${g.tier}|${g.vol}`];
  ok(!!ref, `ref for ${g.label}`);
  for (const side of ["M", "C"] as const) {
    const s = g[side === "M" ? "m" : "c"], e = ref[side], tag = `${g.label} ${side}`;
    ok(s.n === e.n, `${tag} n`);
    near(s.paired.t, e.t[0], 1e-9, `${tag} t`); near(s.paired.p, e.t[1], 1e-9, `${tag} t p`);
    near(s.paired.ci![0], e.t[2], 1e-9, `${tag} CI low`); near(s.paired.ci![1], e.t[3], 1e-9, `${tag} CI high`);
    near(s.wilcoxon.p, e.w, 5e-7, `${tag} wilcoxon p`);
    ok(s.direction.n === e.dir[0] && s.direction.hits === e.dir[1], `${tag} direction counts`);
    near(s.direction.p, e.dir[2], 1e-12, `${tag} binomial p`);
    ok(s.plain.paired.length > 0 && s.plain.wilcoxon.length > 0 && s.plain.direction.length > 0, `${tag} plain text`);
  }
}
console.log("mkTests: all checks passed");
console.log(rep.groups[0].m.plain.paired, "\n" + rep.groups[0].m.plain.wilcoxon, "\n" + rep.groups[0].m.plain.direction);
