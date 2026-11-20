// Self-check for lib/distribution.ts (synthetic numbers only). Run: npm run check:match (once wired) or esbuild like check:estimates.
import { AuditLog } from "./audit";
import { Phi, PhiInv, fitLadder, isotonicDecreasing, medianFromSurvival, toSurvival } from "./distribution";
import { monotone } from "./estimates";

const ok = (c: boolean, what: string) => { if (!c) throw new Error(`FAIL: ${what}`); };
const near = (a: number, b: number, tol = 1e-6) => Math.abs(a - b) <= tol;

// normal helpers
for (const p of [0.001, 0.02, 0.3, 0.5, 0.9, 0.999]) ok(near(Phi(PhiInv(p)), p, 1e-6), `Phi(PhiInv(${p}))`);
ok(near(PhiInv(0.975), 1.959964, 1e-5), "PhiInv(0.975) = 1.96");

// synthetic ladder: truth Normal(100, 5), seeded +/-0.012 noise, 5 strikes
let seed = 7; const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
const strikes = [90, 95, 100, 105, 110];
const pts = strikes.map((k) => ({ strike: k, p: 1 - Phi((k - 100) / 5) + (rnd() - 0.5) * 0.024, weight: 10 }));
const a = new AuditLog("t");
const fit = fitLadder(pts, "ABOVE", a, { matchKey: "AAL|X|2026|Q3" });
ok(fit.mu !== null && Math.abs(fit.mu - 100) < 1, `noisy ladder recovers mu (got ${fit.mu})`);
ok(fit.sigma !== null && Math.abs(fit.sigma - 5) < 1.5, `and sigma (got ${fit.sigma})`);
ok(fit.r2! > 0.97 && !fit.flags.length, "good fit, no flags");
ok(fit.medianInterp !== null && Math.abs(fit.medianInterp - 100) < 1, "piecewise median near 100");
ok(a.all().some((r) => r.rule === "probit_fit"), "fit is audited");
const exact = fitLadder(strikes.map((k) => ({ strike: k, p: 1 - Phi((k - 100) / 5), weight: 1 })), "ABOVE", new AuditLog("t"), { matchKey: "AAL|X|2026|Q3" });
ok(near(exact.mu!, 100, 0.01) && near(exact.sigma!, 5, 0.05), "noise-free ladder recovers exactly (clip does not bite)");

// out-of-order ladder is fixed by isotonic
const bad = [0.9, 0.5, 0.7, 0.2];
const fixed = isotonicDecreasing(bad, [1, 1, 1, 1]);
ok(fixed.every((v, i) => i === 0 || v <= fixed[i - 1] + 1e-12), "isotonic output is non-increasing");
ok(JSON.stringify(fixed) === JSON.stringify(monotone(bad)), "equal weights agree with estimates.monotone");
const w = isotonicDecreasing([0.5, 0.7], [3, 1]);
ok(near(w[0], 0.55) && near(w[1], 0.55), "weights pull the pooled value toward the heavy rung");
const a2 = new AuditLog("t");
const f2 = fitLadder([{ strike: 90, p: 0.9, weight: 1 }, { strike: 95, p: 0.5, weight: 1 }, { strike: 100, p: 0.7, weight: 1 }, { strike: 105, p: 0.2, weight: 1 }], "ABOVE", a2, { matchKey: "K|x|2026|Q1" });
ok(f2.rows.every((r, i) => i === 0 || r.clean <= f2.rows[i - 1].clean + 1e-12) && a2.all().filter((r) => r.action === "ADJUSTED").length === 2, "violating rungs are adjusted and each adjustment logged");

// clip
const c = fitLadder([{ strike: 1, p: 1, weight: 1 }, { strike: 2, p: 0.5, weight: 1 }, { strike: 3, p: 0, weight: 1 }], "ABOVE", new AuditLog("t"), { matchKey: "K|x|2026|Q1" });
ok(c.rows[0].clean === 0.99 && c.rows[2].clean === 0.01, "clipped to [0.01, 0.99]");

// flags
const inv = fitLadder([{ strike: 1, p: 0.3, weight: 1 }, { strike: 2, p: 0.3, weight: 1 }, { strike: 3, p: 0.3, weight: 1 }], "ABOVE", new AuditLog("t"), { matchKey: "K|x|2026|Q1" });
ok(inv.flags.includes("INVERTED") && inv.mu === null, "flat ladder = INVERTED, excluded");
const top = fitLadder([{ strike: 1, p: 0.9, weight: 1 }, { strike: 2, p: 0.8, weight: 1 }, { strike: 3, p: 0.7, weight: 1 }], "ABOVE", new AuditLog("t"), { matchKey: "K|x|2026|Q1" });
ok(top.flags.includes("OUT_OF_LADDER") && top.medianInterp === null && top.mu !== null, "median above the top rung = OUT_OF_LADDER (normal fit still extrapolates)");
const poor = fitLadder([{ strike: 1, p: 0.95, weight: 1 }, { strike: 2, p: 0.9, weight: 1 }, { strike: 3, p: 0.2, weight: 1 }, { strike: 4, p: 0.15, weight: 1 }], "ABOVE", new AuditLog("t"), { matchKey: "K|x|2026|Q1" });
ok(poor.flags.includes("POOR_FIT"), `step-shaped ladder = POOR_FIT (r2 ${poor.r2})`);
ok(fitLadder([{ strike: 1, p: 0.5, weight: 1 }], "ABOVE", new AuditLog("t"), { matchKey: "K|x|2026|Q1" }).flags.includes("FEW_STRIKES"), "one rung = FEW_STRIKES");
ok(near(medianFromSurvival([110, 120], [0.7, 0.3])!, 115), "piecewise median interpolates");

// RANGE: buckets 0.2/0.5/0.5 sum to 1.2 -> normalised 1/6, 5/12, 5/12; S(lower_i) = tail sums
const s = toSurvival([{ strike: 10, p: 0.2, weight: 1 }, { strike: 20, p: 0.5, weight: 1 }, { strike: 30, p: 0.5, weight: 1 }], "RANGE");
ok(near(s[0].p, 1) && near(s[1].p, 1 - 0.2 / 1.2) && near(s[2].p, 0.5 / 1.2), "RANGE overround removed, tail sums");

console.log("distribution.check: all passed");

ok(medianFromSurvival([1, 2, 3], [.5, .5, .5]) === null, "flat 50% ladder cannot identify a unique market median");
