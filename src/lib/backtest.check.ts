// Self-check for lib/books.ts + lib/backtest.ts (synthetic numbers only).
import { asksFor, bookAt, parseBookFile } from "./books";
import { choosePublications, DEFAULT_RULES, kalshiFee, runStage1, sideFor, tradePublication, valueAtDecision, type Publication } from "./backtest";

const ok = (c: boolean, what: string) => { if (!c) throw new Error(`FAIL: ${what}`); };
const near = (a: number | null, b: number, what: string) => ok(a !== null && Math.abs(a - b) < 1e-6, `${what}: got ${a}, want ${b}`);
const T0 = Date.UTC(2026, 5, 1) / 1000; // inside the book history

// A book file with two snapshots: one an hour before T0, one an hour after (must never be used at T0).
const file = (bidPx: number[], bidSz: number[], askPx: number[], askSz: number[]) => parseBookFile({
  from: T0 - 86400, to: T0 + 86400, complete: true,
  snaps: [[T0 - 3600, bidPx, bidSz, askPx, askSz], [T0 + 3600, [1], [1], [99], [1]]],
});

// ── books ──
const f = file([60, 58], [10, 20], [62, 65], [5, 30]);
ok(bookAt(f, T0)!.book.t === T0 - 3600, "bookAt takes the snapshot before T, not after");
ok(bookAt(f, T0 - 7200) === null, "no book before the first snapshot");
near(bookAt(f, T0)!.ageSec, 3600, "book age");
const yes = asksFor(bookAt(f, T0)!.book, "YES"), no = asksFor(bookAt(f, T0)!.book, "NO");
ok(yes[0].px === 62 && yes[1].px === 65, "YES asks are the YES asks, cheapest first");
ok(no[0].px === 40 && no[0].sz === 10 && no[1].px === 42, "NO asks are 100 - YES bids, cheapest first");

// ── fee and side ──
near(kalshiFee(100, 50, 0.07), 1.75, "fee 100 @ 50c = 0.07*100*.25");
near(kalshiFee(1, 50, 0.07), 0.02, "fee rounds UP to the cent");
ok(sideFor(450, 440) === "YES" && sideFor(450, 460) === "NO" && sideFor(450, 450) === null, "side from estimate vs strike");

// ── the deck's example: estimate 450k against strikes 420/440/460/480 ──
const leg = (strike: number, bidPx: number, askPx: number, outcome: "yes" | "no") =>
  ({ marketTicker: `X-${strike}`, strike, outcome, book: file([bidPx], [1000], [askPx], [1000]) });
const pub: Publication = { key: "K", display: "K", eventTicker: "X", T: T0, M: 450, A: 455, settleTs: T0 + 10 * 86400,
  legs: [leg(420, 84, 85, "yes"), leg(440, 61, 62, "yes"), leg(460, 34, 35, "no"), leg(480, 11, 12, "no")] };
const r = tradePublication(pub, { ...DEFAULT_RULES, budget: 100 });
ok(r.status === "traded", "deck example trades");
ok(r.legs[0].side === "YES" && r.legs[1].side === "YES" && r.legs[2].side === "NO" && r.legs[3].side === "NO", "aligned sides");
// Prices bought: YES 420 @85, YES 440 @62, NO 460 @66, NO 480 @89 -> cheapest first is the 440 YES at 62c.
ok(r.fills[0].strike === 440 && r.fills[0].px === 62, "cheapest (best multiple) level first");
ok(r.fills.every((x) => x.px > 10 && x.px < 90), "band respected");
ok(r.cost + r.fees <= 100 + 1e-9, "never spends more than the budget");
ok(r.pnl! > 0 && r.legs.filter((l) => l.contracts).every((l) => l.won), "every aligned strike paid when A = 455");

// Band: with 80-cent max the 85c and 89c levels are skipped.
const tight = tradePublication(pub, { ...DEFAULT_RULES, budget: 10000, maxPx: 80 });
ok(!tight.fills.some((x) => x.px >= 80), "80c cap skips expensive levels");
ok(tight.legs[0].note?.startsWith("All asks outside") === true, "skipped strike says why");

// Wrong call: reported 430 -> 440 YES loses, 460 NO and 480 NO win, 420 YES wins.
const wrong = tradePublication({ ...pub, A: 430, legs: pub.legs.map((l) => ({ ...l, outcome: null })) }, { ...DEFAULT_RULES, budget: 100 });
ok(wrong.legs[1].won === false && wrong.legs[1].resultFrom === "reported", "result falls back to the reported number");

// Before the book history and with no books.
ok(tradePublication({ ...pub, T: Date.UTC(2025, 11, 1) / 1000 }, DEFAULT_RULES).status === "before_history", "before Jan 8 2026");
ok(tradePublication({ ...pub, legs: pub.legs.map((l) => ({ ...l, book: null })) }, DEFAULT_RULES).status === "no_book", "no books pulled");

// Stale book (older than the limit).
const stale = tradePublication(pub, { ...DEFAULT_RULES, maxBookAgeHours: 0.5 });
ok(stale.status === "nothing_in_band" && stale.legs[0].note!.startsWith("Book older"), "stale book is not traded");

// ── choosing publications and the curve ──
const p2 = { ...pub, T: T0 + 1800, M: 470 };
ok(choosePublications([pub, p2], "first")[0].T === T0 && choosePublications([pub, p2], "latest")[0].T === T0 + 1800, "first / latest");
const run = runStage1([pub, p2], { ...DEFAULT_RULES, budget: 100 });
ok(run.summary.settled === 2 && run.curve.length === 2, "two settled trades on the curve");
near(run.curve[1].cum, run.results[0].pnl! + run.results[1].pnl!, "curve is cumulative");
near(run.summary.pnl, run.summary.payout - run.summary.cost - run.summary.fees, "pnl = payout - cost - fees");

// ── value at decision time: hand-computed ──
// Mids 40c (YES, wins) and 70c (YES, loses) -> edges +60 and -70 -> average -5. Third leg (NO) has bids but no YES ask, so no midpoint: skipped, counted.
const vp: Publication = { key: "V", display: "V", eventTicker: "V", T: T0, M: 500, A: null, settleTs: T0 + 86400, legs: [
  { marketTicker: "V1", strike: 400, outcome: "yes", book: file([39], [100], [41], [100]) },
  { marketTicker: "V2", strike: 450, outcome: "no", book: file([69], [100], [71], [100]) },
  { marketTicker: "V3", strike: 520, outcome: "no", book: file([50], [100], [], []) },
] };
const vd = valueAtDecision([tradePublication(vp, DEFAULT_RULES)]);
ok(vd.n === 2 && vd.noMid === 1, "two decisions, one-sided book skipped and counted");
near(vd.avgEdge, -5, "average edge"); near(vd.medianEdge, -5, "median edge"); near(vd.positiveShare, 0.5, "share positive");
near(vd.avgMid, 55, "average mid"); ok(vd.yes.n === 2 && vd.no.n === 0 && vd.no.avgEdge === null, "YES/NO split");
// NO side: YES mid 30 -> NO mid 70; NO wins -> edge +30.
const vn = valueAtDecision([tradePublication({ ...vp, M: 100, legs: [{ marketTicker: "N", strike: 200, outcome: "no", book: file([29], [100], [31], [100]) }] }, DEFAULT_RULES)]);
near(vn.no.avgMid, 70, "NO mid = 100 - YES mid"); near(vn.avgEdge, 30, "NO edge");

console.log("backtest.check: all passed");
