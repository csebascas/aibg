// Self-check for lib/approvals.ts (synthetic names only): a shared approval links an unlabelled event for any file
// that carries the approved metric, and nothing else.
import { applyApprovals, metricFingerprint, parseApprovals } from "./approvals";
import { AuditLog } from "./audit";
import type { MsRow } from "./ingest";
import { buildKey, normalizeKey } from "./keys";
import { type IndexRow, parseMatchIndex } from "./matchIndex";
import { selectContracts } from "./select";

const ok = (c: boolean, what: string) => { if (!c) throw new Error(`FAIL: ${what}`); };
const row = (ticker: string, metric: string, fiscalQuarter: 1 | 2 | 3 | 4): MsRow => {
  const parts = { ticker, metric, fiscalYear: 2026, fiscalQuarter };
  return { line: 2, matchKey: normalizeKey(buildKey(parts)), keyDisplay: buildKey(parts), parts, periodEnd: "2026-01-01", periodEndTrusted: false, estimateType: "END_OF_QUARTER",
    estimateTs: null, estimateDate: "2026-01-01", dateOnly: true, M: 100, C: null, A: null, unit: "", unitKind: "count", tier: "T1" };
};
const ev = (eventTicker: string, ticker: string, fiscalQuarter: number, phrase: string): IndexRow => ({
  eventTicker, marketTickers: [`${eventTicker}-1`], matchKey: null, ticker, metric: null, fiscalYear: 2026, fiscalQuarter, kalshiTitle: "", kalshiRulesText: "",
  kalshiMetricPhrase: phrase, strikeType: "ABOVE", strikes: [90, 110], closeTs: null, settlementTs: null, settlementValue: null,
  labelSource: "PARSER", labelStatus: "UNLABELED", reviewedBy: null, reviewedAt: null, definitionNote: null, r2Paths: [`kalshi/${eventTicker}-1`],
});

const index = parseMatchIndex({ version: "1", builtAt: "x", rows: [
  ev("KXDEMO-26MAYWIDG", "DEMO", 1, "widgets shipped"), ev("KXDEMO-26AUGWIDG", "DEMO", 2, "widgets shipped"), ev("KXDEMO-26AUGOTHER", "DEMO", 2, "gizmos"),
] });
const shared = parseApprovals({ approvals: [
  { eventTicker: "KXDEMO-26MAYWIDG", status: "APPROVED", ticker: "DEMO", fiscalYear: 2026, fiscalQuarter: 1, metricSha256: await metricFingerprint("  Units  SHIPPED ") },
  { eventTicker: "KXDEMO-26AUGOTHER", status: "REJECTED" },
  { eventTicker: "BROKEN", status: "APPROVED", ticker: "DEMO" }, // malformed: dropped
] });
ok(shared.length === 2, "malformed entries are dropped");
ok(!JSON.stringify(shared).toLowerCase().includes("units shipped"), "no metric name in the shared record");

const rows = [row("DEMO", "Units Shipped", 1), row("DEMO", "Units Shipped", 2)];
const merged = await applyApprovals(index, shared, rows);
const by = new Map(merged.rows.map((r) => [r.eventTicker, r]));
ok(by.get("KXDEMO-26MAYWIDG")!.labelStatus === "APPROVED" && by.get("KXDEMO-26MAYWIDG")!.matchKey === "DEMO|Units Shipped|2026|Q1", "approval re-finds the metric by fingerprint");
ok(by.get("KXDEMO-26AUGOTHER")!.labelStatus === "REJECTED", "shared rejection applies");
ok(index.rows[0].labelStatus === "UNLABELED", "the loaded index is not mutated");

const sel = selectContracts(rows, merged, new AuditLog("t"));
ok(sel.matched.length === 2 && sel.matched.some((m) => m.via === "exact_key") && sel.matched.some((m) => m.via === "auto_series_key"), "approved quarter links; series memory carries the next quarter");

const other = await applyApprovals(index, shared, [row("DEMO", "Something Else", 1)]);
ok(other.rows[0].labelStatus === "UNLABELED", "a file without the approved metric gets no link");
console.log("approvals.check: ok");
