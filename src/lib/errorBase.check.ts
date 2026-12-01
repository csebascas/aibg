// Self-check for lib/errorBase.ts and the error base in lib/mkTests.ts. Invented numbers only.
// MASE reference values come from an independent brute-force Python implementation run on the same invented series.
import { errorBaseSentence, errTxt, ladderStep, maseScales, signedErrTxt, tickTxt } from "./errorBase";
import { residuals, runMkTests, scaleFor, type MkInput } from "./mkTests";

const ok = (cond: boolean, what: string) => { if (!cond) throw new Error(`FAIL: ${what}`); };
const near = (a: number | null | undefined, b: number, what: string, tol = 1e-12) => ok(typeof a === "number" && Math.abs(a - b) <= tol, `${what}: got ${a}, want ${b}`);

// ── Steps ──
ok(ladderStep([90, 100, 110]) === 10, "even ladder step");
ok(ladderStep([110, 90, 100, 100]) === 10, "unsorted, duplicate strikes");
ok(ladderStep([0, 1, 2, 5, 10]) === 2, "uneven ladder uses the median gap (gaps 1,1,3,5)");
ok(ladderStep([0, 1, 4]) === 2, "odd/even gap count: median of 1 and 3");
ok(ladderStep([-2, -1.5, -1, -0.5, 0, 0.5]) === 0.5, "negative strikes (comps ladder)");
ok(ladderStep([100]) === null && ladderStep([]) === null && ladderStep([5, 5]) === null, "fewer than two distinct strikes -> null");
ok(ladderStep([90, NaN, 110]) === 20, "non-finite strikes ignored");

// ── MASE scale ──
const A = (y: number, q: number) => 50 + 3 * (y - 2014) ** 2 + 7 * q + (y % 3) * 2.5;
const pts: { matchKey: string; A: number | null }[] = [];
for (let y = 2014; y <= 2026; y++) for (const q of [1, 2, 3, 4]) if (!(y === 2022 && q === 2)) pts.push({ matchKey: `ACME|units|${y}|Q${q}`, A: A(y, q) });
for (let y = 2018; y <= 2025; y++) pts.push({ matchKey: `ACME|units|${y}|Q0`, A: 1000 + 40 * (y - 2018) + (y % 2 ? 5 : 0) });
pts.push({ matchKey: "ACME|units|2027|Q1", A: null }); // not reported yet: still gets a scale from history
pts.push({ matchKey: "ACME|units|2026|Q0", A: null });
pts.push({ matchKey: "ACME|other metric|2026|Q3", A: 1 }); // a different metric never borrows ACME units history
for (const y of [2020, 2021, 2022, 2023, 2024, 2025]) pts.push({ matchKey: `FLAT|units|${y}|Q1`, A: 7 });
const mase = maseScales(pts);
near(mase.get("ACME|units|2026|Q3"), 61.75, "window keeps the latest 8 changes");
near(mase.get("ACME|units|2023|Q2"), 42.4375, "gap at 2022Q2 removes the 2022Q2 and 2023Q2 changes");
near(mase.get("ACME|units|2016|Q1"), 5.5, "exactly 4 changes is enough");
ok(mase.get("ACME|units|2015|Q1") === null && mase.get("ACME|units|2015|Q4") === null, "fewer than 4 changes -> null");
near(mase.get("ACME|units|2026|Q0"), 40.714285714285715, "full-year series uses only earlier full years");
near(mase.get("ACME|units|2023|Q0"), 40, "full-year with exactly 4 changes");
ok(mase.get("ACME|units|2022|Q0") === null, "full-year with 3 changes -> null");
ok(typeof mase.get("ACME|units|2027|Q1") === "number", "unreported target still gets a scale");
ok(mase.get("ACME|other metric|2026|Q3") === null, "metrics never mix");
ok(mase.get("FLAT|units|2025|Q1") === null, "all-zero changes -> null, never divide by 0");
ok(maseScales([{ matchKey: "BAD", A: 1 }]).get("BAD") === null, "malformed key -> null, no throw");

// ── residuals under each base ──
const row: MkInput = { matchKey: "X|m|2026|Q1", tier: "T1", M: 105, C: 101, K: 98, sigmaK: null, A: 100, step: 5, maseScale: 20 };
const [s] = residuals([row], "steps").rows, [m] = residuals([row], "mase").rows, [p] = residuals([row], "pct").rows;
near(s.errM, 1, "steps errM = (105-100)/5"); near(s.errK, -0.4, "steps errK"); near(s.errC, 0.2, "steps errC"); near(s.mMinusK, 0.6, "steps M-K");
near(m.errM, 0.25, "mase errM = 5/20"); near(m.errK, -0.1, "mase errK"); near(m.mMinusK, 0.15, "mase M-K");
near(p.errM, 0.05, "pct errM unchanged"); near(p.mMinusK, 0.03, "pct M-K unchanged");
ok(s.sgnM === p.sgnM && s.sgnA === p.sgnA && m.sgnM === p.sgnM && s.gapMK === p.gapMK, "direction and M-vs-K gap do not depend on the base");
near(scaleFor(row, "pct"), 100, "scaleFor pct = |A|"); near(scaleFor({ A: -4 }, "pct"), 4, "scaleFor |negative A|");
ok(scaleFor({ A: 1, step: 0 }, "steps") === null && scaleFor({ A: 1, maseScale: -1 }, "mase") === null, "non-positive scale -> null");

const zero: MkInput = { ...row, matchKey: "Z|m|2026|Q1", A: 0, M: 1, K: -2 };
ok(residuals([zero], "pct").rows.length === 0 && residuals([zero], "pct").excluded[0].reason.includes("percent error undefined"), "A = 0 excluded under pct");
near(residuals([zero], "steps").rows[0].mMinusK, (1 - 2) / 5, "A = 0 is scorable under steps");
ok(residuals([{ ...row, step: null }], "steps").excluded[0].reason.includes("no step size"), "missing step listed with reason");
ok(residuals([{ ...row, maseScale: undefined }], "mase").excluded[0].reason.includes("no MASE scale"), "missing MASE scale listed with reason");
ok(residuals([{ ...row, A: null }], "mase").excluded[0].reason === "not reported yet", "unreported checked before scale");

// Per contract the base only rescales: d_base = d_pct * |A| / scale, so winners never change; averages and tests do.
const contracts: MkInput[] = [];
for (let i = 0; i < 24; i++) {
  const a = 10 + ((i * 37) % 90), step = [0.5, 5, 25, 100][i % 4], q = [1, 3, 8][i % 3];
  for (const rev of [0, 1]) contracts.push({ matchKey: `C${i}|m|2026|Q1`, tier: i % 2 ? "T1" : "T2", M: a * (1 + ((i % 5) - 2) / 40) + rev, C: null, K: a * (1 + ((i % 7) - 3) / 50), sigmaK: null, A: a, step, maseScale: q });
}
const pct = runMkTests(contracts, "pct"), stp = runMkTests(contracts, "steps"), ms = runMkTests(contracts, "mase");
ok(pct.base === "pct" && stp.base === "steps" && ms.base === "mase" && stp.groups.every((g) => g.base === "steps"), "report carries its base");
for (const r of pct.rows) {
  const src = contracts.find((c) => c.matchKey === r.matchKey)!;
  const rs = stp.rows.find((x) => x.matchKey === r.matchKey)!, rm = ms.rows.find((x) => x.matchKey === r.matchKey)!;
  near(rs.mMinusK, r.mMinusK * Math.abs(src.A!) / src.step!, `${r.matchKey} steps rescale`, 1e-9);
  near(rm.mMinusK, r.mMinusK * Math.abs(src.A!) / src.maseScale!, `${r.matchKey} mase rescale`, 1e-9);
  ok(Math.sign(rs.mMinusK) === Math.sign(r.mMinusK) && Math.sign(rm.mMinusK) === Math.sign(r.mMinusK), `${r.matchKey} same winner under every base`);
}
ok(stp.groups[0].m.plain.paired.includes("steps") && ms.groups[0].m.plain.paired.includes("typical yearly change") && pct.groups[0].m.plain.paired.includes("points"), "plain sentence uses the base's unit");
ok(pct.groups[0].m.paired.meanD !== stp.groups[0].m.paired.meanD, "the base does change the average");

// ── text ──
ok(errTxt(0.042, "pct") === "4.2%" && errTxt(1.234, "steps") === "1.23 steps" && errTxt(0.5, "mase") === "0.50×" && errTxt(null, "mase") === "–", "errTxt");
ok(signedErrTxt(-0.012, "pct") === "-1.2 pp" && signedErrTxt(0.4, "steps") === "+0.40 steps" && signedErrTxt(0, "mase") === "0.00×", "signedErrTxt");
ok(tickTxt(0.25, "pct") === "25%" && tickTxt(2, "steps") === "2" && tickTxt(0.5, "mase") === "0.5×", "tickTxt");
ok(errorBaseSentence("steps").includes("Steps") && errorBaseSentence("mase").includes("8") && errorBaseSentence("mase").includes("4"), "method sentences name the parameters");

console.log("errorBase.check: all passed");
