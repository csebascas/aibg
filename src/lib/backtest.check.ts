// Self-check for lib/books.ts + lib/backtest.ts (synthetic numbers only).
import { asksFor, bookAt, parseBookFile } from "./books";
import { backtestBreakdowns, choosePublications, publicationSkipReason, DEFAULT_RULES, kalshiFee, runStage1, sideFor, tradePublication, valueAtDecision, type Publication } from "./backtest";
import type { IndexRow } from "./matchIndex";
import { runPipeline } from "./pipeline";
import { loadPublications } from "./publications";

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
const pub: Publication = { line: 2, key: "K", display: "K", eventTicker: "X", date: "2026-05-31", T: T0, sourceTimeReliable: true,
  M: 450, A: 455, reportTs: T0 + 86400, settleTs: T0 + 10 * 86400, strikeType: "ABOVE",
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
ok(tight.legs[0].note?.startsWith("No whole contracts inside") === true, "skipped strike says why");

// Wrong call: reported 430 -> 440 YES loses, 460 NO and 480 NO win, 420 YES wins.
const wrong = tradePublication({ ...pub, A: 430, legs: pub.legs.map((l) => ({ ...l, outcome: null })) }, { ...DEFAULT_RULES, budget: 100 });
ok(wrong.legs[1].won === false && wrong.legs[1].resultFrom === "reported", "result falls back to the reported number");

// Before the book history and with no books.
ok(tradePublication({ ...pub, T: Date.UTC(2025, 11, 1) / 1000 }, DEFAULT_RULES).status === "before_history", "before Jan 8 2026");
ok(tradePublication({ ...pub, legs: pub.legs.map((l) => ({ ...l, book: null })) }, DEFAULT_RULES).status === "no_book", "no books pulled");

// Stale book (older than the limit).
const stale = tradePublication(pub, { ...DEFAULT_RULES, maxBookAgeHours: 0.5 });
ok(stale.status === "no_book" && stale.legs[0].note!.startsWith("Book older"), "stale book is not traded");
ok(tradePublication({ ...pub, T: T0 - 3601 }, DEFAULT_RULES).status === "no_book", "a later snapshot cannot generate a fill");
ok(tradePublication({ ...pub, legs: [leg(450, 40, 45, "no")] }, DEFAULT_RULES).status === "no_aligned_strikes", "all strikes tied");
ok(tradePublication(pub, { ...DEFAULT_RULES, minPx: 10, maxPx: 62 }).status === "nothing_in_band", "exact price limit is excluded");
ok(tradePublication(pub, { ...DEFAULT_RULES, budget: 0.50 }).status === "no_fill", "available but unaffordable");

// ── choosing publications and the curve ──
const p2 = { ...pub, line: 3, T: T0 + 1800, M: 470 };
ok(choosePublications([pub, p2], "first")[0].T === T0 && choosePublications([pub, p2], "latest")[0].T === T0 + 1800, "first / latest");
const run = runStage1([pub, p2], { ...DEFAULT_RULES, budget: 100 });
ok(run.summary.settled === 2 && run.curve.length === 2, "two settled trades on the curve");
near(run.curve[1].cum, run.results[0].pnl! + run.results[1].pnl!, "curve is cumulative");
near(run.summary.pnl, run.summary.payout - run.summary.cost - run.summary.fees, "pnl = payout - cost - fees");

const candidates: Publication[] = [pub, p2,
  { ...pub, line: 4, T: null },
  { ...pub, line: 5, T: T0 + 3600, sourceTimeReliable: false },
  { ...pub, line: 6, T: T0 + 86400 },
  { ...pub, line: 7, T: T0 - 1, strikeType: "RANGE" },
  { ...pub, line: 8, T: Date.UTC(2025, 11, 1) / 1000 },
];
// A date-only estimate dated the day before the report trades at 11:59 p.m. New York, which is already the report day in UTC.
ok(publicationSkipReason({ ...pub, T: T0 + 86400 + 3 * 3600, timeAssumed: true, sourceTimeReliable: false }) === "report_day_reached", "assumed end-of-day time still respects the report-day cutoff");
const first = runStage1(candidates, { ...DEFAULT_RULES, use: "first" });
const latest = runStage1(candidates, { ...DEFAULT_RULES, use: "latest" });
ok(first.results.find((x) => x.status === "traded")?.pub.line === pub.line && latest.results.find((x) => x.status === "traded")?.pub.line === p2.line, "only eligible publications compete for first and latest");
ok(latest.summary.publications === 7 && latest.summary.eligible === 2 && latest.summary.selected === 1 && latest.summary.traded === 1 && latest.summary.settled === 1, "linked to resolved counts reconcile");
const skips = latest.summary.skipped;
ok(skips.date_only === 1 && skips.unreliable_time === 1 && skips.report_day_reached === 1 && skips.unsupported_ladder === 1 && skips.before_history === 1 && skips.not_selected === 1, "timing, rules and selection statuses remain visible");
ok(latest.results.filter((x) => x.status !== "traded").every((x) => x.fills.length === 0), "ineligible and unselected publications cannot fill");
const noFirstBook = runStage1([{ ...pub, legs: [] }, p2], { ...DEFAULT_RULES, use: "first" });
ok(noFirstBook.summary.selected === 1 && noFirstBook.summary.skipped.no_book === 1 && noFirstBook.summary.traded === 0, "first is chosen before checking book availability");
const unresolved = { ...pub, key: "unresolved", line: 9, A: null, legs: pub.legs.map((l) => ({ ...l, outcome: null })) };
const mixed = runStage1([pub, unresolved, { ...p2, settleTs: null }], DEFAULT_RULES);
ok(mixed.summary.traded === 3 && mixed.summary.settled === 2 && mixed.summary.skipped.unsettled === 1, "unresolved fills are counted outside the profit denominator");
ok(mixed.curve.length === 1 && mixed.summary.pnl !== mixed.curve[0].cum, "missing settlement dates do not enter the chart");

// ── value at decision time: hand-computed ──
// Mids 40c (YES, wins) and 70c (YES, loses) -> edges +60 and -70 -> average -5. Third leg (NO) has bids but no YES ask, so no midpoint: skipped, counted.
const vp: Publication = { ...pub, key: "V", display: "V", eventTicker: "V", M: 500, A: null, settleTs: T0 + 86400, legs: [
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

// The loader uses linked rows even when candle loading fails. Local asset reads use only public market IDs.
const event: IndexRow = {
  eventTicker: "KXDEMO", marketTickers: ["KXDEMO-100"], matchKey: "DEMO|Sales|2026|Q2", ticker: "DEMO",
  metric: "Sales", fiscalYear: 2026, fiscalQuarter: 2, kalshiTitle: "Demo", kalshiRulesText: "Demo",
  kalshiMetricPhrase: "Sales", strikeType: "ABOVE", strikes: [100], reportTs: T0 + 45 * 86400,
  closeTs: T0 + 50 * 86400, settlementTs: T0 + 51 * 86400, settlementValue: null,
  labelSource: "MANUAL", labelStatus: "APPROVED", reviewedBy: null, reviewedAt: null, definitionNote: null,
  r2Paths: ["kalshi/KXDEMO-100"],
};
const csv = [
  "match_key,period_end_date,estimate_type,estimate_ts,mscience_estimate,consensus,reported,unit,tier",
  `${event.matchKey},2026-06-30,END_OF_QUARTER,2026-06-01T00:00Z,101,,0,USD,T1`,
  `${event.matchKey},2026-06-30,END_OF_QUARTER,2026-06-01,102,,,USD,T1`,
].join("\n");
const linked = await runPipeline(csv, { version: "synthetic", builtAt: "", rows: [event] }, {
  loadTicks: async () => { throw new Error("No candle data"); },
});
ok(linked.rows.every((row) => row.status === "k_failed") && linked.selection.matched.length === 2, "test has links and no K");
const requests: string[] = [];
const savedFetch = globalThis.fetch;
globalThis.fetch = async (url) => {
  requests.push(String(url));
  if (String(url).endsWith("/meta.json")) return Response.json({ strike: 100, outcome: "yes" });
  return Response.json({ from: T0 - 3600, to: T0, complete: true, snaps: [[T0 - 3600, [40], [10], [42], [10]]] });
};
try {
  const pubs = await loadPublications(linked, new Set());
  const summary = runStage1(pubs, DEFAULT_RULES).summary;
  ok(summary.publications === 2 && summary.skipped.date_only === 0 && summary.settled === 1 && summary.skipped.no_book === 1, "book and outcome support a trade without candles or nonzero actual");
  // 2026-06-01 is a date only: it trades at 11:59 p.m. New York (EDT, UTC-4) = 03:59 UTC on 06-02, and the only book is older than 24 h.
  ok(pubs[0].T === T0 && !pubs[0].timeAssumed, "a supplied clock is used as is");
  ok(pubs[1].T === Date.UTC(2026, 5, 2, 3, 59) / 1000 && pubs[1].timeAssumed === true && summary.assumedTime === 1, "a date-only row trades at 11:59 p.m. New York on its date");
  ok(requests.length === 2 && requests.every((url) => url.startsWith("/data/contracts/kalshi/KXDEMO-100/")), "only public market assets requested once");
  ok((await loadPublications(linked, new Set([pubs[0].key]))).length === 0 && requests.length === 2, "manual exclusions apply before market reads");
  const original = linked.selection.matched[0];
  const unverified = await loadPublications({ selection: { ...linked.selection,
    matched: [{ ...original, row: { ...original.row, sourceTimeReliable: false } }],
  } }, new Set());
  const rawDateOnly = await loadPublications({ selection: { ...linked.selection,
    matched: [{ ...linked.selection.matched[1], row: { ...linked.selection.matched[1].row, sourceTimeReliable: false } }],
  } }, new Set());
  ok(publicationSkipReason(rawDateOnly[0]) === null, "a raw export's date-only row is eligible at its assumed time (the date is used, not a clock)");
  ok(unverified[0].T === T0 && runStage1(unverified, DEFAULT_RULES).summary.skipped.unreliable_time === 1 && unverified[0].legs.length === 0, "a clock marked unreliable stays visible and cannot request a book or execute");
} finally {
  globalThis.fetch = savedFetch;
}

// Breakdowns: synthetic settled trades split by days to report and by quarter volume thirds.
{
  const R = T0 + 60 * 86400;
  const mk = (key: string, daysOut: number, pnl: number) => ({ status: "traded", pnl, cost: 100, fees: 1, payout: 101 + pnl, legs: [], fills: [], contracts: 1,
    pub: { key, T: R - daysOut * 86400, reportTs: R } }) as unknown as Parameters<typeof backtestBreakdowns>[0][number];
  const rs = [mk("A", 45, 10), mk("A", 5, -4), mk("B", 20, 7), mk("C", 2, 3), mk("D", 0.5, 9)];
  const b = backtestBreakdowns(rs, new Map([["A", 10], ["B", 20], ["C", 30]]));
  ok(b.timing[0].trades === 1 && b.timing[1].trades === 1 && b.timing[2].trades === 2, "trades fall in 90–31 / 30–15 / 14–1; under 1 day is left out");
  near(b.timing[2].pnl, -1, "14–1 window adds its trades");
  ok(b.volume.map((g) => g.quarters).join() === "1,1,1" && b.volume[0].trades === 2, "every trade of a quarter sits in that quarter's third");
  ok(b.noVolume === 1, "trades without a volume reading are counted, not placed");
  near(b.volume[1].roi, 7 / 101, "return = profit / (cost + fees)");
}

console.log("backtest.check: all passed");
