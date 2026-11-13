/**
 * End-to-end structural test for the supplied redacted M Science export.
 *
 * It preserves every real source key, publication date/time and unit, but
 * substitutes a strike-centre placeholder for the removed M Science value and
 * the public Kalshi settlement for the reported value.  Therefore it can prove
 * whether ingestion, keying, selection, price retrieval and ladder fitting can
 * reach each record, without exposing or inventing client data accuracy.
 */
import fs from "node:fs";
import { parseCsv } from "../src/lib/csv";
import { parseUnit, toIsoDate } from "../src/lib/clientSchema";
import { runPipeline } from "../src/lib/pipeline";
import type { IndexRow, MatchIndex } from "../src/lib/matchIndex";

const BASE = "http://127.0.0.1:5173";
const nativeFetch = globalThis.fetch;
globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
  const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  return nativeFetch(raw.startsWith("/") ? `${BASE}${raw}` : raw, init);
}) as typeof fetch;

const [csvPath, ...options] = process.argv.slice(2);
if (!csvPath) throw new Error("Usage: test_redacted_end_to_end.ts <redacted.csv>");
const check = options.includes("--check");
const outputAt = options.indexOf("--output");
const outputPath = outputAt >= 0 ? options[outputAt + 1] : undefined;
if (outputAt >= 0 && !outputPath) throw new Error("--output needs a file path");
const index = JSON.parse(fs.readFileSync("public/data/contracts/match_index.json", "utf8")) as MatchIndex;
const ignoreCloseForDiagnostic = options.includes("--ignore-close");
const runIndex: MatchIndex = ignoreCloseForDiagnostic ? { ...index, rows: index.rows.map((e) => ({ ...e, closeTs: null })) } : index;
const events = new Map(runIndex.rows.filter((e) => e.labelStatus === "APPROVED" && e.matchKey).map((e) => [e.matchKey!.toLowerCase(), e]));
const aliases: Record<string, string> = { FB: "META", GOOG: "GOOGL", SQ: "XYZ" };
const q = (v: string) => `"${v.replaceAll('"', '""')}"`;
const timestamp = (start: string, modified: string) => {
  const date = toIsoDate(start) ?? start;
  const minuteSecond = modified.trim().match(/^(\d{1,2}):(\d{2})(?:\.\d+)?$/);
  return minuteSecond ? `${date} 00:${minuteSecond[1].padStart(2, "0")}:${minuteSecond[2]}` : modified.trim();
};
const midpoint = (event: IndexRow, scale: number) => ((Math.min(...event.strikes) + Math.max(...event.strikes)) / 2 / scale).toString();
const raw = parseCsv(fs.readFileSync(csvPath, "utf8"));
const col = Object.fromEntries(raw.headers.map((h, i) => [h.trim().toLowerCase(), i]));
const get = (row: string[], name: string) => row[col[name]]?.trim() ?? "";
const output = ["METRIC_VALUE,START_DATE,END_DATE,LAST_MODIFIED,AF_METRIC_UNIT,AF_YEAR_NUM,AF_QUARTER_NUM,TICKER_SYMBOL,METRIC_NAME,METRIC_TYPE"];
const reportedKeys = new Set<string>();
let sourceExactRows = 0;
for (const row of raw.rows) {
  if (!get(row, "metric_type").toLowerCase().includes("estimate")) continue;
  const ticker = aliases[get(row, "ticker_symbol").toUpperCase()] ?? get(row, "ticker_symbol").toUpperCase();
  const year = get(row, "af_year_num"), quarter = get(row, "af_quarter_num").replace(/^Q/i, "");
  if (!/^\d{4}$/.test(year) || !/^[1-4]$/.test(quarter)) continue;
  const metric = get(row, "metric_name"), key = `${ticker}|${metric}|${year}|Q${quarter}`.toLowerCase();
  const event = events.get(key), unit = parseUnit(get(row, "af_metric_unit"));
  if (!event || !unit) continue;
  if (!toIsoDate(get(row, "end_date"))) continue;
  sourceExactRows += 1;
  // Deliberately public/synthetic values: these exist only to exercise guards.
  const m = midpoint(event, unit.scale);
  output.push([m, get(row, "start_date"), get(row, "end_date"), get(row, "last_modified"), unit.label, year, quarter, ticker, metric, "Estimate"].map(q).join(","));
  if (event.settlementValue !== null && !reportedKeys.has(key)) {
    reportedKeys.add(key);
    // The report's value is public and synthetic here; its timestamp never
    // enters the as-of price calculation for an Estimate row.
    output.push([(event.settlementValue / unit.scale).toString(), get(row, "start_date"), get(row, "end_date"), get(row, "last_modified"), unit.label, year, quarter, ticker, metric, "Reported"].map(q).join(","));
  }
}
const result = await runPipeline(output.join("\n"), runIndex);
const countBy = <T extends string>(values: T[]) => Object.fromEntries([...new Set(values)].sort().map((key) => [key, values.filter((v) => v === key).length]));
const scored = result.rows.filter((r) => r.status === "scored");
const unique = new Set(scored.map((r) => r.key));
const reasonSamples: Record<string, string[]> = {};
const nonScoreCounts: Record<string, number> = {};
const rejectionReasons: Record<string, number> = {};
const kFailureFlags: Record<string, number> = {};
for (const row of result.rows.filter((r) => r.status !== "scored")) {
  const bucket = `${row.status}:${row.rule ?? ""}`;
  nonScoreCounts[bucket] = (nonScoreCounts[bucket] ?? 0) + 1;
  if (row.status === "rejected") rejectionReasons[row.reason] = (rejectionReasons[row.reason] ?? 0) + 1;
  if (row.status === "k_failed") for (const flag of row.k?.flags ?? ["load_failed"]) kFailureFlags[flag] = (kFailureFlags[flag] ?? 0) + 1;
  if ((reasonSamples[bucket] ?? []).length < 8) (reasonSamples[bucket] ??= []).push(row.event?.eventTicker ?? row.keyDisplay);
}
const report = {
  sourceExactRows,
  ignoreCloseForDiagnostic,
  syntheticRowsFedToPipeline: output.length - 1,
  pipelineCounts: result.counts,
  statusCounts: countBy(result.rows.map((r) => r.status)),
  structurallyScoredPublications: scored.length,
  structurallyScoredContractQuarters: unique.size,
  nonScoreCounts,
  rejectionReasons,
  kFailureFlags,
  nonScoreSamples: reasonSamples,
};
console.log(JSON.stringify(report, null, 2));
if (outputPath) fs.writeFileSync(outputPath, JSON.stringify(report, null, 2) + "\n");
if (check && (report.pipelineCounts.noContract !== 0 || report.pipelineCounts.pendingReview !== 0 || report.structurallyScoredContractQuarters < 72)) {
  throw new Error(`Coverage regression: ${report.structurallyScoredContractQuarters} scoreable contract-quarters; expected at least 72 with no key/review failures.`);
}
