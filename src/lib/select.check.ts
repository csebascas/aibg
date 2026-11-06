// Self-check for lib/select.ts + matchIndex.ts (synthetic numbers only): the outline's selection test.
import { AuditLog } from "./audit";
import type { MsRow } from "./ingest";
import { buildKey, normalizeKey } from "./keys";
import { type IndexRow, groupByKey, parseMatchIndex } from "./matchIndex";
import { bracketsLadder, selectContracts } from "./select";

const ok = (c: boolean, what: string) => { if (!c) throw new Error(`FAIL: ${what}`); };
const day = (s: string) => Date.parse(`${s}T00:00:00Z`) / 1000;

const row = (ticker: string, metric: string, periodEnd: string, M: number, C: number | null = null): MsRow => {
  const parts = { ticker, metric, fiscalYear: 2026, fiscalQuarter: 3 as const };
  return { line: 2, matchKey: normalizeKey(buildKey(parts)), keyDisplay: buildKey(parts), parts, periodEnd, estimateType: "END_OF_QUARTER", estimateTs: null,
    estimateDate: "2026-10-01", dateOnly: true, M, C, A: null, unit: "", unitKind: "unknown", tier: "T1" };
};
const ev = (eventTicker: string, ticker: string, metric: string, settle: string | null, strikes: number[], status: IndexRow["labelStatus"] = "APPROVED"): IndexRow => ({
  eventTicker, marketTickers: strikes.map((_, i) => `${eventTicker}-${i}`), matchKey: buildKey({ ticker, metric, fiscalYear: 2026, fiscalQuarter: 3 }), ticker, metric, fiscalYear: 2026, fiscalQuarter: 3,
  kalshiTitle: "", kalshiRulesText: "", kalshiMetricPhrase: null, strikeType: "ABOVE", strikes, closeTs: null, settlementTs: settle ? day(settle) : null, settlementValue: null,
  labelSource: "PARSER", labelStatus: status, reviewedBy: null, reviewedAt: null, definitionNote: null, r2Paths: strikes.map((_, i) => `kalshi/${eventTicker}-${i}`),
});

const index = parseMatchIndex({ version: "v1", builtAt: "x", rows: [
  ev("E-AAL", "AAL", "Passenger Load Factor", "2026-10-20", [80, 82, 84, 86]),            // exact match, 20 days after period end
  ev("E-NVDA", "NVDA", "Revenue", "2027-03-05", [100, 110]),                              // settles ~125 days after 2026-10-31
  ev("E-TSLA1", "TSLA", "Deliveries", "2026-10-05", [400, 450]),                          // two approved events, same key
  ev("E-TSLA2", "TSLA", "Deliveries", "2026-10-06", [400, 450]),
  ev("E-HOOD", "HOOD", "Gold Subscribers", "2026-10-30", [3, 4], "PROPOSED"),             // not reviewed
  ev("E-GMS", "COST", "Card Members", "2026-10-20", [8_000_000_000, 11_000_000_000]),     // unit bug target
  { ...ev("E-AUTO", "AUTO", "placeholder", "2026-10-20", [80, 90], "UNLABELED"), matchKey: null, metric: null, kalshiMetricPhrase: "Total Deliveries" },
  // Kalshi's public event code can name a legacy/category series rather than the company.
  { ...ev("KXAMZN-26OCTDELIV", "LEGIT", "placeholder", "2026-10-20", [80, 90], "UNLABELED"), matchKey: null, metric: null, kalshiMetricPhrase: "Total Deliveries" },
  { ...ev("KXOPEN-26OCTDELIV", "OPEN", "placeholder", null, [80, 90], "UNLABELED"), matchKey: null, metric: null, kalshiMetricPhrase: "Total Deliveries" },
] });
ok(groupByKey(index).size === 5, "grouped by normalized key");

const rows = [
  row("AAL", "Passenger Load Factor", "2026-09-30", 83),                    // exact
  row("AAL", "Passenger Load Factor Total", "2026-09-30", 83),              // near-miss metric: one extra word
  row("NVDA", "Revenue", "2026-10-31", 105),                                // fiscal window
  row("TSLA", "Deliveries", "2026-09-30", 420),                             // duplicate approved
  row("HOOD", "Gold Subscribers", "2026-09-30", 3.5),                       // pending
  row("COST", "Card Members", "2026-09-30", 9_500, 9_400),                  // M in millions, strikes in people
  row("MSFT", "Cloud", "2026-09-30", 1),                                    // no contract
  row("AUTO", "Total Deliveries", "2026-09-30", 85),                         // exact public phrase, not yet approved
  row("LEGIT", "Total Deliveries", "2026-09-30", 85),                        // valid event code does not contain company ticker
  row("OPEN", "Total Deliveries", "2026-09-30", 85),                         // exact active contract, not yet settled
];
const a = new AuditLog("t");
const r = selectContracts(rows, index, a);
ok(r.matched.length === 4 && r.matched.some((x) => x.event.eventTicker === "E-AAL" && x.daysAfterPeriodEnd === 20), "approved and unique exact auto matches get through");
const rule = (k: string) => a.forKey(k).map((x) => `${x.action}:${x.rule}`);
ok(rule("AAL|Passenger Load Factor Total|2026|Q3")[0] === "REJECTED:no_contract", "near-miss = no contract (no fuzzy match)");
ok(r.noContract.length === 2, "near-miss and unknown ticker are noContract");
ok(rule("NVDA|Revenue|2026|Q3")[0] === "BLOCKED:fiscal_window", "fiscal window failure blocked");
ok(rule("TSLA|Deliveries|2026|Q3")[0] === "BLOCKED:one_to_one", "duplicate approved events blocked, none picked");
ok(rule("HOOD|Gold Subscribers|2026|Q3")[0] === "FLAGGED:pending_review" && r.pendingReview.some((x) => x.parts.ticker === "HOOD"), "PROPOSED never joins");
ok(rule("AUTO|Total Deliveries|2026|Q3")[0] === "ACCEPTED:auto_exact_key" && r.matched.some((x) => x.event.eventTicker === "E-AUTO"), "unique exact unlabelled Kalshi phrase auto-matches");
ok(!r.reviewCandidates.some((x) => x.row.parts.ticker === "AUTO"), "unique exact candidate skips the review queue");
ok(r.matched.some((x) => x.event.eventTicker === "KXAMZN-26OCTDELIV"), "a legitimate Kalshi event is not rejected because its code names another series");
ok(rule("OPEN|Total Deliveries|2026|Q3")[0] === "ACCEPTED:auto_exact_key" && r.matched.some((x) => x.event.eventTicker === "KXOPEN-26OCTDELIV" && x.daysAfterPeriodEnd === null), "unique active contract matches before settlement");
ok(rule("COST|Card Members|2026|Q3")[0] === "BLOCKED:unit_bracket", "units bug blocked");
ok(r.blocked.map((b) => b.rule).sort().join() === "fiscal_window,one_to_one,unit_bracket", "blocked list carries the rules");
ok(rule("AAL|Passenger Load Factor|2026|Q3")[0] === "ACCEPTED:exact_key", "accepted is audited");
ok(a.all().every((x) => x.stage === "select") && a.all().length === rows.length, "one record per row");

// The same key at different timestamps is allowed: these are separate estimate updates.
const a2 = new AuditLog("t");
ok(selectContracts([rows[0], { ...rows[0], line: 3, estimateDate: "2026-10-02" }], index, a2).matched.length === 2, "same-contract updates each match");
// REJECTED labels do not join; casing/spacing of the index key is normalized
const idx2 = parseMatchIndex({ version: "v", builtAt: "x", rows: [{ ...ev("E1", "AAL", "Passenger Load Factor", "2026-10-20", [80, 90], "REJECTED") }, { ...ev("E2", "AAL", "Passenger Load Factor", "2026-10-20", [80, 90]), matchKey: "aal|passenger  load factor|2026|Q3" }] });
ok(selectContracts([rows[0]], idx2, new AuditLog("t")).matched[0]?.event.eventTicker === "E2", "REJECTED ignored; mechanical normalization only");

ok(bracketsLadder([80, 90], 85, null) && bracketsLadder([80, 90], 96, null) && !bracketsLadder([80, 90], 85_000, 84_000) && bracketsLadder([80, 90], 8500, 85), "bracket: loose margin, either M or C");
let threw = false; try { parseMatchIndex({ version: "v", rows: [{ eventTicker: "x", marketTickers: [], strikes: [], r2Paths: [], labelStatus: "NOPE", strikeType: "ABOVE" }] }); } catch { threw = true; }
ok(threw, "bad index shape rejected");
console.log("select.check: all passed");
