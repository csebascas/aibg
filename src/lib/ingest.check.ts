// Self-check for lib/ingest.ts (synthetic rows only).
// Run: esbuild src/lib/ingest.check.ts --bundle --platform=node --format=esm --log-level=warning | node --input-type=module
import { AuditLog } from "./audit";
import { etWallToUnix, ingestMScienceCsv, parseEstimateTs } from "./ingest";

const ok = (cond: boolean, what: string) => { if (!cond) throw new Error(`FAIL: ${what}`); };
const H = "match_key,period_end_date,estimate_type,estimate_ts,mscience_estimate,consensus,reported,unit,tier";
const run = (body: string, header = H, sep = ",") => {
  const a = new AuditLog("test");
  const text = [header, ...body.trim().split("\n")].map((l) => l.split(",").join(sep)).join("\n");
  return { r: ingestMScienceCsv(text, a), a };
};
const KEY = "ZZZZ|Total Widgets|2026|Q3";
const row = (o: Partial<Record<string, string>> = {}) => {
  const d = { key: KEY, pe: "2026-09-30", type: "END_OF_QUARTER", ts: "2026-10-15 14:30", m: "9.5", c: "9.4", a: "", unit: "USD (B)", tier: "T1", ...o };
  return [d.key, d.pe, d.type, d.ts, d.m, d.c, d.a, d.unit, d.tier].join(",");
};

// ET conversion: EDT (UTC-4) in October, EST (UTC-5) in January, across the DST change.
ok(etWallToUnix(2026, 10, 15, 14, 30, 0) === Date.UTC(2026, 9, 15, 18, 30) / 1000, "EDT = UTC-4");
ok(etWallToUnix(2026, 1, 15, 14, 30, 0) === Date.UTC(2026, 0, 15, 19, 30) / 1000, "EST = UTC-5");
ok(etWallToUnix(2026, 11, 1, 12, 0, 0) === Date.UTC(2026, 10, 1, 17, 0) / 1000, "day after fall-back is EST");
ok(parseEstimateTs("2026-10-15T14:30Z")!.ts === Date.UTC(2026, 9, 15, 14, 30) / 1000, "explicit Z respected");
ok(parseEstimateTs("2026-10-16T01:00Z")!.date === "2026-10-15", "ET calendar date of a UTC-next-day instant");
ok(parseEstimateTs("2026-10-15")!.dateOnly && parseEstimateTs("2026-10-15")!.ts === null, "date only");
ok(parseEstimateTs("2026-02-30") === null && parseEstimateTs("soon") === null && parseEstimateTs("2026-10-15 25:00") === null, "junk datetimes rejected");

// Happy path + unit conversion (USD (B) -> dollars) + audit.
{
  const { r, a } = run(row());
  ok(r.clean.length === 1 && r.rejected.length === 0, "good row clean");
  const c = r.clean[0];
  ok(c.M === 9.5e9 && c.C === 9.4e9 && c.A === null, "converted to base units, reported null allowed");
  ok(c.unitKind === "currency" && c.tier === "T1" && !c.dateOnly, "kind/tier/dateOnly");
  ok(c.estimateTs === Date.UTC(2026, 9, 15, 18, 30) / 1000 && c.estimateDate === "2026-10-15", "ET -> unix");
  ok(a.all().some((x) => x.rule === "unit_conversion" && x.matchKey === c.matchKey), "unit conversion logged");
  ok(!a.toJsonl().includes("9.5"), "audit holds no cell values");
}
ok(run(row({ unit: "%", m: "12.5" })).r.clean[0].M === 12.5, "percent stays percent");
ok(run(row({ unit: "%" })).a.all().every((x) => x.rule !== "unit_conversion"), "no conversion log when scale is 1");
ok(run(row({ unit: "COUNT (M)", m: "2" })).r.clean[0].unitKind === "count", "count kind");
{ const d = run(row({ ts: "2026-10-15" })).r.clean[0]; ok(d.dateOnly && d.estimateTs === null && d.estimateDate === "2026-10-15", "date-only row"); }

// Rejections: line + column, never the value.
const bad = (o: Partial<Record<string, string>>, col: string, secret?: string) => {
  const { r } = run(row(o));
  ok(r.clean.length === 0 && r.rejected.length === 1 && r.rejected[0].column === col && r.rejected[0].line === 2, `reject ${col}`);
  if (secret) ok(!r.rejected[0].reason.includes(secret), `no value in ${col} message`);
};
bad({ key: "" }, "match_key");
bad({ key: "not a key" }, "match_key", "not a key");
bad({ ts: "yesterdayish" }, "estimate_ts", "yesterdayish");
ok(run(row({ unit: "%", m: "0" })).r.clean[0]?.M === 0, "zero percent forecast accepted");
ok(run(row({ unit: "%", m: "-3" })).r.clean[0]?.M === -3, "negative percent forecast accepted");
bad({ m: "" }, "mscience_estimate");
bad({ m: "12abc" }, "mscience_estimate", "12abc");
bad({ c: "oops" }, "consensus", "oops");
bad({ unit: "parsecs" }, "unit", "parsecs");
bad({ tier: "T3" }, "tier");
bad({ pe: "tomorrow" }, "period_end_date");
bad({ type: "MID_QUARTER" }, "estimate_type");

// Key vs ticker / fiscal columns.
{
  const h = H + ",ticker,fiscal_year,fiscal_quarter";
  ok(run(row() + ",ZZZZ,2026,3", h).r.clean.length === 1, "agreeing columns accepted");
  ok(run(row() + ",ZZZZ,2026,Q3", h).r.clean.length === 1, "Q3 spelling accepted");
  const t = run(row() + ",YYYY,2026,3", h).r; ok(t.rejected[0]?.column === "ticker", "ticker disagreement rejected");
  const y = run(row() + ",ZZZZ,2025,3", h).r; ok(y.rejected[0]?.column === "fiscal_year", "fiscal_year disagreement rejected");
  const q = run(row() + ",ZZZZ,2026,4", h).r; ok(q.rejected[0]?.column === "fiscal_quarter", "fiscal_quarter disagreement rejected");
}

// Native MScience-style columns can supply the four match-key pieces directly;
// the import must build the app's internal key rather than requiring a hand-made
// TICKER|Metric|Year|Quarter column in the spreadsheet.
{
  const h = "ticker,metric_name,fiscal_year,fiscal_quarter,period_end_date,estimate_ts,mscience_estimate,consensus,reported,unit,tier";
  const native = "ZZZZ,Total Widgets,2026,Q3,2026-09-30,2026-10-15 14:30,9.5,9.4,,USD (B),T1";
  const { r } = run(native, h);
  ok(r.clean.length === 1, "native columns accepted without match_key");
  ok(r.clean[0].keyDisplay === KEY && r.clean[0].matchKey === "ZZZZ|total widgets|2026|Q3", "match_key built from native columns");
}

// A raw long-form MScience export has one row per Estimate / Consensus /
// Reported value. It is pivoted locally into the analysis row; no match_key
// column belongs in the source spreadsheet.
{
  const h = "METRIC_VALUE,START_DATE,END_DATE,LAST_MODIFIED,AF_METRIC_UNIT,AF_YEAR_NUM,AF_QUARTER_NUM,TICKER_SYMBOL,METRIC_NAME,METRIC_TYPE,PERIOD,COUNTRY,ENTITY_NAME";
  const raw = [
    "9.5,2026-01-01,2026-09-30,2026-08-15 10:00,USD (B),2026,3,ZZZZ,Total Widgets,Estimate,fiscal_quarter,US,Example Widgets Inc",
    "9.4,2026-01-01,2026-09-30,2026-08-14 10:00,USD (B),2026,3,ZZZZ,Total Widgets,Consensus,fiscal_quarter,US,Example Widgets Inc",
    "9.7,2026-01-01,2026-09-30,2026-10-20 10:00,USD (B),2026,3,ZZZZ,Total Widgets,Reported,fiscal_quarter,US,Example Widgets Inc",
  ].join("\n");
  const { r } = run(raw, h);
  ok(r.clean.length === 1 && r.rejected.length === 0, "raw MScience rows are pivoted into one analysis row");
  const x = r.clean[0];
  ok(x.keyDisplay === KEY && x.periodEnd === "2026-09-30" && x.periodEndTrusted === false && x.sourceTimeReliable === false, "raw fields build the expected key while marking export dates untrusted as fiscal period ends");
  ok(x.companyName === "Example Widgets Inc", "company name remains browser-local for public-series discovery");
  ok(x.M === 9.5e9 && x.C === 9.4e9 && x.A === 9.7e9, "estimate consensus and reported values are mapped by metric type");
}

// Some exports format LAST_MODIFIED as a time only. It is not a full timestamp,
// so retain the source date but use the conservative date-only as-of rule.
{
  const h = "METRIC_VALUE,START_DATE,END_DATE,LAST_MODIFIED,AF_METRIC_UNIT,AF_YEAR_NUM,AF_QUARTER_NUM,TICKER_SYMBOL,METRIC_NAME,METRIC_TYPE";
  const raw = "9.5,8/6/25,2025-09-30,33:35.0,USD (B),2025,3,ZZZZ,Total Widgets,Estimate";
  const { r } = run(raw, h);
  ok(r.clean.length === 1 && r.rejected.length === 0, "time-only last modified is accepted using start date");
  ok(r.clean[0].estimateDate === "2025-08-06" && r.clean[0].estimateTs === null && r.clean[0].dateOnly, "time-only last modified becomes a date-only observation");
}

// LAST_MODIFIED is a bulk save time: revisions sharing it but dated differently by START_DATE are separate
// estimates, never duplicates. Units never mix inside a key's pivot, and half-year rows are not quarters.
{
  const h = "METRIC_VALUE,START_DATE,END_DATE,LAST_MODIFIED,AF_METRIC_UNIT,AF_YEAR_NUM,AF_QUARTER_NUM,TICKER_SYMBOL,METRIC_NAME,METRIC_TYPE,PERIOD";
  const raw = [
    "9.1,2026-08-01,2026-08-01,2026-11-20 03:00,USD (B),2026,3,ZZZZ,Total Widgets,Estimate,fiscal_quarter",
    "9.3,2026-09-01,2026-09-01,2026-11-20 03:00,USD (B),2026,3,ZZZZ,Total Widgets,Estimate,fiscal_quarter",
    "8.0,2026-08-15,2026-08-15,2026-11-20 03:00,USD (B),2026,3,ZZZZ,Total Widgets,Consensus,fiscal_quarter",
    "7700,2026-10-20,2026-10-20,2026-11-20 03:00,USD (M),2026,3,ZZZZ,Total Widgets,Reported,fiscal_quarter",
    "9.9,2026-10-21,2026-10-21,2026-11-20 03:00,EUR (B),2026,3,ZZZZ,Total Widgets,Reported,fiscal_quarter",
    "19,2026-09-01,2026-09-01,2026-11-20 03:00,USD (B),2026,1,ZZZZ,Total Widgets,Estimate,fiscal_semiannual",
  ].join("\n");
  const { r } = run(raw, h);
  ok(r.clean.length === 2 && r.dropped.length === 0, "revisions on different START_DATEs survive a shared LAST_MODIFIED; half-year row skipped");
  ok(r.clean.map((x) => x.estimateDate).join() === "2026-08-01,2026-09-01" && r.clean.every((x) => x.dateOnly), "START_DATE is the date-only forecast time");
  ok(r.clean[0].C === null && r.clean[1].C === 8e9, "a consensus dated after the estimate is not attached");
  ok(r.clean.every((x) => x.A !== null && Math.abs(x.A - 7.7e9) < 1), "an actual in another scale of the same unit is rescaled; another currency never attaches");
}

// Missing required column.
{ const a = new AuditLog("t"); const r = ingestMScienceCsv("match_key,unit\nx,USD\n", a); ok(r.clean.length === 0 && r.rejected.some((x) => x.column === "tier"), "missing column reported"); }

// Different estimate times are distinct updates and must all remain available for contract-level averaging.
{
  const { r, a } = run([row({ ts: "2026-09-01 10:00", m: "9" }), row({ ts: "2026-10-01 10:00", m: "9.6" }), row({ ts: "2026-09-20 10:00", m: "9.2" })].join("\n"));
  ok(r.clean.length === 3 && r.clean.map((x) => x.M).join() === [9e9, 9.6e9, 9.2e9].join(), "different-timestamp updates retained");
  ok(r.dropped.length === 0 && r.summary.droppedDuplicates === 0 && r.summary.rowsIn === 3, "no updates dropped");
  ok(a.forKey(KEY).length >= 3, "audit forKey finds key");
}
// Same normalized key at the same timestamp is one duplicate snapshot; latest line wins.
{
  const { r, a } = run([row({ key: "zzzz|total widgets|2026|Q3", ts: "2026-09-01", m: "9" }), row({ ts: "2026-09-01", m: "9.7" })].join("\n"));
  ok(r.clean.length === 1 && r.clean[0].M === 9.7e9 && r.dropped.length === 1, "normalized duplicate snapshot detected");
  ok(a.all().some((x) => x.rule === "duplicate_snapshot"), "duplicate snapshot audited");
}
// With an earnings_date column, estimates on/after it are not eligible.
{
  const h = H + ",earnings_date";
  const { r } = run([row({ ts: "2026-10-10 09:00", m: "9" }) + ",2026-10-20", row({ ts: "2026-10-25 09:00", m: "9.9" }) + ",2026-10-20"].join("\n"), h);
  ok(r.clean.length === 1 && r.clean[0].M === 9e9 && r.dropped.length === 1, "after-earnings estimate loses");
}

// Tab separated and BOM.
{ const t = run(row() + "\n" + row({ key: "AAAA|Subs|2026|Q1", pe: "2026-03-31" }), H, "\t"); ok(t.r.clean.length === 2, "tab separated"); }
{ const a = new AuditLog("t"); const r = ingestMScienceCsv("﻿" + H + "\n" + row() + "\n", a); ok(r.clean.length === 1, "BOM stripped"); }

console.log("ingest.check: all passed");
// Unit labels seen in real exports (2026-11-27): "COUNT (#)" was rejected, dropping approved customer-count links.
import { parseUnit as pu } from "./clientSchema";
{ const a = pu("COUNT (#)"), b = pu("Cents"); if (!a || a.group !== "count" || a.scale !== 1 || !b || b.group !== "USD" || b.scale !== 0.01) throw new Error("FAIL: COUNT (#) and Cents units"); }
console.log("ingest.check: real unit labels ok");
