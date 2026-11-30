// Self-check for lib/linkCheck.ts (synthetic numbers only).
import { checkLink, onStrikeScale } from "./linkCheck";
const ok = (c: boolean, what: string) => { if (!c) throw new Error(`FAIL: ${what}`); };
const ladder = (A: number) => [400, 420, 440, 460].map((strike) => ({ strike, outcome: (A > strike ? "yes" : "no") as "yes" | "no" }));

ok(checkLink(450, ladder(450), 450).verdict === "same", "agreeing strikes and value = same");
ok(checkLink(450, ladder(450), null).verdict === "same", "strikes alone are enough");
const seg = checkLink(300, ladder(450), 450);
ok(seg.verdict === "different" && seg.disagree === 3, "a segment number contradicts the total's strikes");
const units = checkLink(450_000, ladder(450), 450);
ok(units.verdict === "units" && units.unitShift === 3, "1000x too big is a units problem");
ok(checkLink(450, ladder(450), 520).verdict === "different", "strikes agree but settled value 15% away = different");
ok(checkLink(450, ladder(450), 455).verdict === "same", "small revision tolerated");
ok(checkLink(450, [400, 500].map((strike) => ({ strike, outcome: null })), null).verdict === "unknown", "nothing settled = unknown");
ok(onStrikeScale(271e9, [200, 250, 300]) === 271, "Kalshi value on another scale is brought onto the strikes");
ok(Math.abs(onStrikeScale(10.528, [10.3e9, 10.7e9])! - 10.528e9) < 1, "and the other direction");
ok(checkLink(440, ladder(445), null).checked === 3, "a strike within 0.5% of A is not counted");
const openStrikes = [{ strike: 1, outcome: null }];
ok(checkLink(0, openStrikes, 0).verdict === "same", "a recorded zero is evidence");
ok(checkLink(1, openStrikes, 0).verdict === "different", "zero settlement differs from a positive report");
console.log("linkCheck.check: all passed");
