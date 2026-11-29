// Matching coverage report from an M Science export, using NAMES ONLY (ticker, metric, unit, year, quarter).
// Runs the app's own matcher (src/lib/select.ts) against the local Kalshi index, with no values, so the size checks
// cannot run: a link stopped only by the size check is reported as "would link". Prints to this terminal only;
// writes nothing and sends nothing anywhere.
//
//   npm run match:report -- ~/client_data/mscience_no_metric_values.csv
//
// Use it after refreshing Kalshi (kalshi_index.py update) to see new links, suggestions for a person, and links a
// safety rule stops. Values are never read: the metric-value column is ignored even if the file has one.
import { readFileSync } from "node:fs";
import { AuditLog } from "../src/lib/audit";
import { parseCsv } from "../src/lib/csv";
import type { MsRow } from "../src/lib/ingest";
import { aliasTicker, buildKey, normalizeKey } from "../src/lib/keys";
import { parseMatchIndex } from "../src/lib/matchIndex";
import { selectContracts } from "../src/lib/select";

const FIRST_YEAR = 2024;
const path = process.argv[2];
if (!path) { console.error("usage: npm run match:report -- <M Science export (csv)>"); process.exit(1); }

const { headers, rows: raw } = parseCsv(readFileSync(path, "utf8").replace(/^﻿/, ""));
const col = (name: string) => headers.findIndex((h) => h.trim().toLowerCase() === name);
const c = { t: col("ticker_symbol"), m: col("metric_name"), ty: col("metric_type"), u: col("af_metric_unit"), y: col("af_year_num"), q: col("af_quarter_num") };
if (Object.values(c).some((i) => i < 0)) { console.error("needs columns TICKER_SYMBOL, METRIC_NAME, METRIC_TYPE, AF_METRIC_UNIT, AF_YEAR_NUM, AF_QUARTER_NUM"); process.exit(1); }

const index = parseMatchIndex(JSON.parse(readFileSync("public/data/contracts/match_index.json", "utf8")));
const onKalshi = new Set(index.rows.map((r) => aliasTicker(r.ticker)));
const seen = new Set<string>();
const rows: MsRow[] = [];
for (const r of raw) {
  const fy = Number(r[c.y]), fq = Number(r[c.q]);
  if (!(fy >= FIRST_YEAR) || ![0, 1, 2, 3, 4].includes(fq) || !["Estimate", "Consensus", "Reported"].includes((r[c.ty] ?? "").trim())) continue;
  const ticker = aliasTicker(r[c.t] ?? ""), metric = (r[c.m] ?? "").trim();
  if (!onKalshi.has(ticker) || !metric) continue;
  const parts = { ticker, metric, fiscalYear: fy, fiscalQuarter: fq as 0 | 1 | 2 | 3 | 4 };
  let key: string; try { key = buildKey(parts); } catch { continue; }
  if (seen.has(key)) continue;
  seen.add(key);
  const u = r[c.u] ?? "";
  // No dates either: the estimate is placed well before Kalshi's close so the timing checks never fire.
  rows.push({ line: rows.length + 2, matchKey: normalizeKey(key), keyDisplay: key, parts, periodEnd: `${fy}-01-01`, periodEndTrusted: false, estimateType: "END_OF_QUARTER",
    estimateTs: null, estimateDate: "2000-01-01", dateOnly: true, sourceTimeReliable: false, M: NaN, C: null, A: null, unit: u,
    unitKind: u.includes("%") ? "percent" : /USD|RMB|EUR|GBP|JPY|\$|cents/i.test(u) ? "currency" : "count", tier: "T1" });
}

const sel = selectContracts(rows, index, new AuditLog("report"));
const sameQuarter = (r: MsRow) => index.rows.some((e) => aliasTicker(e.ticker) === r.parts.ticker && e.fiscalYear === r.parts.fiscalYear && e.fiscalQuarter === r.parts.fiscalQuarter);
const would = sel.blocked.filter((b) => b.rule === "unit_bracket"), stopped = sel.blocked.filter((b) => b.rule !== "unit_bracket");
const rules = new Map<string, number>();
for (const m of sel.matched) rules.set(m.via, (rules.get(m.via) ?? 0) + 1);

console.log(`\nM Science contract-quarters from ${FIRST_YEAR} on, on Kalshi tickers: ${rows.length}`);
console.log(`  would link (size not checked, no values): ${would.length + sel.matched.length}`);
console.log(`  suggested for a person:                   ${sel.reviewCandidates.length}`);
console.log(`  stopped by a safety rule:                 ${stopped.length}`);
console.log(`  no link, though Kalshi has that quarter:  ${sel.noContract.filter(sameQuarter).length} (mostly metrics Kalshi does not list)\n`);
if (stopped.length) { console.log("Stopped by a rule:"); for (const b of stopped) console.log(`  ${b.row.keyDisplay}  [${b.rule}] ${b.reason}`); console.log(""); }
if (sel.reviewCandidates.length) {
  console.log("For a person (Matching tab > Link by hand):");
  for (const r of sel.reviewCandidates) console.log(`  ${r.row.keyDisplay}\n    ${r.events.map((e, i) => `${e.eventTicker} "${e.kalshiMetricPhrase}" (${(r.why?.[i] ?? []).join("; ")})`).join("\n    ")}`);
}
