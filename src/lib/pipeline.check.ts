// End-to-end self-check for lib/pipeline.ts with a synthetic CSV, a synthetic index and injected ticks (no network, no client data).
import { Phi } from "./distribution";
import type { IndexRow, MatchIndex } from "./matchIndex";
import type { LadderTicks } from "./prices";
import { runPipeline } from "./pipeline";
import { buildTradeReplay, replayDecisionTime } from "./tradeReplay";

const ok = (c: boolean, what: string) => { if (!c) throw new Error(`FAIL: ${what}`); };
const strikes = [90, 95, 100, 105, 110];
// report 2026-10-20 14:00 ET = 18:00 UTC
const T = Date.UTC(2026, 9, 20, 18, 0) / 1000;
const settle = Date.UTC(2026, 10, 15) / 1000; // 46 days after 2026-09-30

const ev = (ticker: string, status: IndexRow["labelStatus"], metric = "Sales"): IndexRow => ({
  eventTicker: `KX${ticker}-${metric}`, marketTickers: strikes.map((k) => `KX${ticker}-${k}`),
  matchKey: `${ticker}|${metric}|2026|Q3`, ticker, metric, fiscalYear: 2026, fiscalQuarter: 3,
  kalshiTitle: "t", kalshiRulesText: "r", kalshiMetricPhrase: null, strikeType: "ABOVE", strikes,
  reportTs: T + 45 * 86400,
  closeTs: settle, settlementTs: settle, settlementValue: null, labelSource: "PARSER", labelStatus: status,
  reviewedBy: null, reviewedAt: null, definitionNote: null, r2Paths: strikes.map((k) => `kalshi/KX${ticker}-${k}`),
});
const index: MatchIndex = { version: "synthetic-1", builtAt: "2026-11-01T00:00:00Z", rows: [
  ev("AAA", "APPROVED"), ev("BBB", "APPROVED"), ev("CCC", "PROPOSED"), ev("DDD", "APPROVED"), ev("EEE", "APPROVED"),
] };

const ladder = (mu: number, sd: number, vol: number): LadderTicks[] => strikes.map((k) => {
  const p = 1 - Phi((k - mu) / sd);
  return { marketTicker: `m-${k}`, strike: k, ticks: [{ t: T - 7200, p, bid: p - 0.01, ask: p + 0.01, vol, oi: 10 }] };
});
const mu: Record<string, number> = { "KXAAA-Sales": 100, "KXBBB-Sales": 98, "KXEEE-Sales": 102 };
const vols: Record<string, number> = { "KXAAA-Sales": 100, "KXBBB-Sales": 5, "KXEEE-Sales": 50 };
let calls = 0;
const loadTicks = async (e: IndexRow) => {
  calls++;
  if (e.eventTicker === "KXDDD-Sales") throw new Error("store file missing");
  return ladder(mu[e.eventTicker], 5, vols[e.eventTicker]);
};

const hdr = "match_key,period_end_date,estimate_type,estimate_ts,mscience_estimate,consensus,reported,unit,tier";
const line = (k: string, m: number, c: number, a: string, tier = "T1") => `${k},2026-09-30,END_OF_QUARTER,2026-10-20 14:00,${m},${c},${a},USD,${tier}`;
const csv = [
  hdr,
  line("AAA|Sales|2026|Q3", 101, 99, "103"),        // 2 scored
  line("BBB|Sales|2026|Q3", 99, 98, "97", "T2"),     // 3 scored
  line("CCC|Sales|2026|Q3", 100, 100, ""),          // 4 pending review
  line("ZZZ|Sales|2026|Q3", 100, 100, ""),          // 5 no contract
  line("DDD|Sales|2026|Q3", 100, 100, "101"),       // 6 loadTicks throws -> k_failed
  line("EEE|Sales|2026|Q3", 101, 101, ""),          // 7 unreported
  "garbage",                                         // 8 rejected
  line("AAA|Sales|2026|Q3", 90, 99, "103"),         // 9 duplicate of line 2 (older? same ts -> later line wins)
].join("\n");

const r = await runPipeline(csv, index, { loadTicks });
ok(r.rows.length === 8, `one PipelineRow per CSV line (got ${r.rows.length})`);
const st = (n: number) => r.rows[n - 2].status;
ok(st(3) === "scored" && st(4) === "pending_review" && st(5) === "no_contract" && st(6) === "k_failed" && st(7) === "unreported" && st(8) === "rejected", `statuses ${r.rows.map((x) => x.status).join()}`);
ok((st(2) === "dropped" && st(9) === "scored") || (st(2) === "scored" && st(9) === "dropped"), "duplicate pair: one kept, one dropped");
ok(r.counts.uploaded === 8 && r.counts.rejected === 1 && r.counts.dropped === 1 && r.counts.noContract === 1 && r.counts.pendingReview === 1 && r.counts.blocked === 0, `counts ${JSON.stringify(r.counts)}`);
ok(r.counts.matched === 4 && r.counts.scored === 2 && Math.abs(r.counts.matchRate - 4 / 6) < 1e-9, "matched 4 of 6 valid keys, scored 2");
ok(calls === 4, "loadTicks only for matched rows");
ok(r.ks.length === 3 && r.inputs.length === 3, "failed load has no K or input");
ok(r.rows[4].reason.includes("store file missing") && !r.rows[4].k, "k_failed reason kept");
const bbb = r.rows.find((x) => x.key.startsWith("BBB"))!;
ok(Math.abs(bbb.k!.K! - 98) < 0.5 && bbb.input!.vol === "LOW_VOL", "K recovered, low volume tag mapped to MkInput.vol");
ok(bbb.input!.eventTicker === "KXBBB-Sales" && bbb.input!.volume === 25 && bbb.input!.snapshotQuality === "ok",
  "selected event, as-of volume, and quality mapped to MkInput");
const eee = r.rows.find((x) => x.key.startsWith("EEE"))!;
ok(eee.input!.A === null, "unreported keeps A null");
ok(r.inputs.find((i) => i.tier === "T2")!.matchKey.startsWith("BBB"), "tier carried");
ok(/^[0-9a-f]{64}$/.test(r.manifest.csvHash) && r.manifest.runId === r.audit.runId && r.manifest.indexVersion === "synthetic-1", "manifest");
ok(!JSON.stringify(r.manifest).includes("garbage"), "manifest holds hash only");
ok(r.audit.all().some((x) => x.stage === "ingest") && r.audit.all().some((x) => x.stage === "select") && r.audit.all().some((x) => x.rule === "k_estimate") && r.audit.all().some((x) => x.rule === "k_failed"), "one log across stages");
ok(r.tests.groups.length > 0, "tests ran");
ok(r.leadTime.some((x) => x.window.label === "60–31" && x.rows.length > 0), "pipeline exposes ordered lead-time groups");

// Several M Science revisions of one contract use different timestamps, but share one
// immutable Kalshi ladder file. The loader must only be called once for that event.
let revisionCalls = 0;
const revisions = [
  hdr,
  line("AAA|Sales|2026|Q3", 100, 99, "103"),
  "AAA|Sales|2026|Q3,2026-09-30,END_OF_QUARTER,2026-10-21 14:00,101,75,103,USD,T1",
].join("\n");
const revisionResult = await runPipeline(revisions, index, {
  thresholds: { staleHours: 3 },
  loadTicks: async (event) => {
    revisionCalls++;
    return ladder(mu[event.eventTicker], 5, vols[event.eventTicker]).map((strike) => ({
      ...strike, ticks: [...strike.ticks, { ...strike.ticks[0], t: T + 12 * 3600, vol: 50 }],
    }));
  },
});
ok(revisionResult.counts.scored === 2, "two separately timestamped revisions are both scored");
ok(revisionCalls === 1, "one ladder read is shared by all revisions of an event");
const [firstRevision, secondRevision] = revisionResult.inputs;
ok(firstRevision.volume === 500 && secondRevision.volume === 750, "each revision gets volume as of its own estimate time");
ok(firstRevision.snapshotQuality === "ok" && !firstRevision.flags?.includes("LOW_QUALITY")
  && secondRevision.snapshotQuality === "low" && secondRevision.flags?.includes("LOW_QUALITY") === true,
  "snapshot quality and flags reflect the prices used for each revision");
ok(secondRevision.flags?.includes("SANITY_C") === true, "sanity flags are retained alongside snapshot flags");

// header-only problem: every line rejected, nothing thrown
const bad = await runPipeline("a,b\n1,2\n3,4", index, { loadTicks });
ok(bad.rows.length === 2 && bad.rows.every((x) => x.status === "rejected") && bad.counts.matchRate === 0, "missing columns -> all rejected");
const empty = await runPipeline(hdr, index, { loadTicks });
ok(empty.rows.length === 0 && empty.counts.matched === 0, "header only");
console.log("pipeline.check: all passed");

// A trader picks a strike from information available at the decision, then pays
// the subsequent quoted ask. The uploaded actual is deliberately inconsistent
// with the exchange outcome to catch accidental settlement from client data.
const replayEvent = ev("AAA", "APPROVED");
const forecast = line(replayEvent.matchKey!, 101, 99, "130");
const replayCsv = [hdr, forecast, forecast.replace("2026-10-20 14:00", "2026-10-21 14:00")].join("\n");
const replayIndex: MatchIndex = { ...index, rows: [replayEvent] };
function replayLadder(): LadderTicks[] {
  return ladder(100, 5, 125).map((market) => ({
    ...market, outcome: market.strike === 100 ? "no" : "yes",
    ticks: [...market.ticks,
      { t: T + 60, p: 0.25, bid: 0.1, ask: 0.7, vol: 1e6 },
      { t: T + 120, p: 0.4, bid: 0.35, ask: 0.45, vol: 1e6 },
      { t: T + 180, p: 0.2, bid: 0.19, ask: 0.21, vol: 1e6 },
    ],
  }));
}
const replayRun = await runPipeline(replayCsv, replayIndex, { loadTicks: async () => replayLadder() });
const observation = replayRun.rows[0].replay;
ok(observation !== undefined && "entry" in observation && observation.entry.marketTicker === "m-100" &&
  observation.entry.quoteTs === T + 120 && observation.entry.volumeAtDecision === 125,
  "chooses strike before forecast, first qualifying later quote, and only pre-decision strike volume");
const replay = buildTradeReplay(replayRun.rows, 5, 0.05);
const early = replay.periods[0];
ok(early.opportunities === 1 && early.delayedDecisions === 0 && early.strategies.agreement.trades === 0,
  "first decision once per window and agreement passes on disagreement");
ok(early.strategies.mscience.contracts === 6 && Math.abs(early.strategies.mscience.grossPnlDollars + 2.7) < 1e-9 &&
  Math.abs(early.strategies.consensus.grossPnlDollars - 2.1) < 1e-9, "yes pays ask, no pays one minus bid; payout uses exchange result");
const budgetLimited = buildTradeReplay(replayRun.rows, 1, 0.50).periods[0].strategies;
ok(budgetLimited.mscience.contracts === 2 && budgetLimited.consensus.contracts === 1, "whole-contract premium budget enforced on both sides");
ok(buildTradeReplay([], 100, 0.05).periods.every(p => p.opportunities === 0), "removed contracts do not enter replay");
const unfilled = replayRun.rows.map((row, idx) => idx === 0 ? { ...row, replay: { reason: "No quote" } } : row);
ok(buildTradeReplay(unfilled.reverse(), 5, 0.05).exclusions["No quote"] === 1, "a later revision cannot replace an unfilled first opportunity");
const dateOnlyCsv = [hdr, forecast.replace("2026-10-20 14:00", "2026-10-20").replace(",101,99,", ",101,102,")].join("\n");
const midnight = Date.UTC(2026, 9, 21, 4) / 1000;
const delayedRun = await runPipeline(dateOnlyCsv, replayIndex, { loadTicks: async () => replayLadder().map((market) => ({
  ...market, ticks: [
    { t: T, p: 0.8, bid: 0.79, ask: 0.81, vol: 5 },
    { t: midnight, p: 0.5, bid: 0.48, ask: 0.52, vol: 100 },
    { t: midnight + 60, p: 0.6, bid: 0.59, ask: 0.61, vol: 200 },
  ],
})) });
const delayed = delayedRun.rows[0].replay;
ok(delayed !== undefined && "entry" in delayed && delayed.entry.quoteTs === midnight + 60 && delayed.entry.volumeAtDecision === 105,
  "date-only execution waits for a recorded quote strictly after next ET midnight");
ok(buildTradeReplay(delayedRun.rows, 100, 0.05).periods[0].delayedDecisions === 1 &&
  buildTradeReplay(delayedRun.rows, 100, 0.05).periods[0].strategies.agreement.trades === 1, "agreement enters and delayed decisions counted");
ok(replayDecisionTime({ ...delayedRun.rows[0].row!, estimateDate: "2026-11-01" }) === Date.UTC(2026,10,2,5) / 1000,
  "delayed decision follows New York daylight saving transition");
const unknownResult = await runPipeline(replayCsv, replayIndex, { loadTicks: async () =>
  replayLadder().map(market => market.strike === 100 ? { ...market, outcome: null } : market) });
ok(buildTradeReplay(unknownResult.rows, 5, 0.05).exclusions["Official strike settlement unavailable"] === 1,
  "missing selected strike result is unscored, with no substitution of another known outcome");
const perWindowRows = [45, 20, 7].map(days => ({
  ...replayRun.rows[0], row: { ...replayRun.rows[0].row!, estimateTs: replayEvent.reportTs! - days * 86400 },
}));
ok(buildTradeReplay(perWindowRows, 5, 0.05).periods.every(period => period.opportunities === 1 &&
  period.strategies.mscience.trades === 1), "the same event can contribute once to each independent timing scenario");
const closedRun = await runPipeline(replayCsv, replayIndex, { loadTicks: async () =>
  replayLadder().map(market => ({ ...market, closeTs: T + 120 })) });
ok(!("entry" in closedRun.rows[0].replay!), "a quote at the selected strike's close cannot fill");
const ambiguousConsensus = { ...replayRun.rows[0], row: { ...replayRun.rows[0].row!, C: 105 } };
const ambiguousMScience = { ...replayRun.rows[0], row: { ...replayRun.rows[0].row!, M: 97 } };
const onlyM = buildTradeReplay([ambiguousConsensus, replayRun.rows[0]], 5, 0.05).periods[0].strategies;
const onlyC = buildTradeReplay([replayRun.rows[0], ambiguousMScience], 5, 0.05).periods[0].strategies;
ok(onlyM.mscience.trades === 1 && onlyM.consensus.trades === 0 && onlyM.agreement.trades === 0 &&
  onlyC.consensus.trades === 1 && onlyC.mscience.trades === 0 && onlyC.agreement.trades === 0,
  "a conflicting revision suppresses only the rules that rely on its source");

// Midpoints of 45¢ and 55¢ have equal distance from 50¢. The ticker tie-break
// should pick the same strike regardless of binary floating-point representation.
const tiedQuotes = await runPipeline(replayCsv, replayIndex, { loadTicks: async () =>
  [ {marketTicker:"B", strike:100, bid:0.44, ask:0.46}, {marketTicker:"A", strike:95, bid:0.54, ask:0.56} ].map(m => ({
    ...m, outcome: "yes", ticks: [
      ...Array.from({length:100}, (_, i) => ({ t:T-6000+i*60, p:null, bid:m.bid, ask:m.ask, vol:0.2 })),
      {t:T+60, p:null, bid:0.3, ask:0.4, vol:1},
    ],
  })) });
const tiedEntry = tiedQuotes.rows[0].replay;
ok(tiedEntry != null && "entry" in tiedEntry && tiedEntry.entry.marketTicker === "A" && tiedEntry.entry.volumeAtDecision === 20,
  "decimal midpoint tie and fractional-volume sum match exact arithmetic");
ok(buildTradeReplay(tiedQuotes.rows,10,0.05).periods[0].strategies.mscience.contracts === 1,
  "5% of exactly 20 contracts admits one whole contract");
console.log("Historical trade replay checks passed");
