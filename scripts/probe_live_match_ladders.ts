/**
 * Diagnostic only: loads the actual local public Kalshi ladders for every
 * exact approved, pre-release M Science publication. It reads no metric value
 * from the CSV; fabricated midpoint values are used only to satisfy the type
 * shape while testing the price/fit stage.
 *
 * Run while `npm run dev` serves http://127.0.0.1:5173.
 */
import fs from "node:fs";
import { parseCsv } from "../src/lib/csv";
import { AuditLog } from "../src/lib/audit";
import { estimateK } from "../src/lib/kEstimate";
import { loadTicks } from "../src/lib/prices";
import { normalizeKey } from "../src/lib/keys";
import type { IndexRow } from "../src/lib/matchIndex";
import { selectContracts, type Matched } from "../src/lib/select";
import type { MatchIndex } from "../src/lib/matchIndex";

const BASE = "http://127.0.0.1:5173";
const nativeFetch = globalThis.fetch;
globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
  const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  return nativeFetch(raw.startsWith("/") ? `${BASE}${raw}` : raw, init);
}) as typeof fetch;

const [csvPath] = process.argv.slice(2);
if (!csvPath) throw new Error("give the redacted CSV path");
const idx = JSON.parse(fs.readFileSync("public/data/contracts/match_index.json", "utf8")).rows as IndexRow[];
const alias: Record<string, string> = { FB: "META", GOOG: "GOOGL", SQ: "XYZ" };
const canonTicker = (s: string) => alias[s.trim().toUpperCase()] ?? s.trim().toUpperCase();
const isoFrom = (value: string) => {
  const m = value.trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/);
  if (!m) return null;
  return `${m[3].length === 2 ? 2000 + +m[3] : +m[3]}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}`;
};
const tsFrom = (start: string, modified: string) => {
  const day = isoFrom(start); if (!day) return null;
  let m = modified.trim().match(/^(\d{1,2}):(\d{2})(?:\.\d+)?$/);
  const time = m ? `00:${m[1].padStart(2, "0")}:${m[2]}` : modified.trim();
  m = time.match(/^(\d{2}):(\d{2}):(\d{2})$/); if (!m) return null;
  // The application's ingestion treats zone-less exports as New York time.
  return Math.floor(new Date(`${day}T${time}-04:00`).getTime() / 1000);
};
const eventOpen = (event: IndexRow) => Math.min(...event.marketTickers.map((m) => {
  const meta = JSON.parse(fs.readFileSync(`public/data/contracts/kalshi/${m}/meta.json`, "utf8"));
  return Date.parse(meta.openTime) / 1000;
}));
const byKey = new Map(idx.filter((e) => e.labelStatus === "APPROVED" && e.matchKey).map((e) => [e.matchKey!, e]));
const { headers, rows } = parseCsv(fs.readFileSync(csvPath, "utf8"));
const col = Object.fromEntries(headers.map((h, i) => [h.trim().toLowerCase(), i]));
const get = (r: string[], name: string) => r[col[name]]?.trim() ?? "";
const seen = new Set<string>();
const candidates: Matched[] = [];
for (const r of rows) {
  if (!get(r, "metric_type").toLowerCase().includes("estimate")) continue;
  const ticker = canonTicker(get(r, "ticker_symbol")), year = get(r, "af_year_num"), q = get(r, "af_quarter_num").replace(/^Q/i, "");
  if (!/^\d{4}$/.test(year) || !/^[1-4]$/.test(q)) continue;
  const key = `${ticker}|${get(r, "metric_name")}|${year}|Q${q}`;
  const event = byKey.get(key); if (!event) continue;
  const ts = tsFrom(get(r, "start_date"), get(r, "last_modified"));
  const id = `${key}\0${ts}`; if (seen.has(id)) continue; seen.add(id);
  if (ts === null || ts < eventOpen(event) || (event.reportTs !== null && ts >= event.reportTs)) continue;
  const midpoint = (Math.min(...event.strikes) + Math.max(...event.strikes)) / 2;
  candidates.push({ event, daysAfterPeriodEnd: null, via: "exact_key", row: {
    line: candidates.length + 2, matchKey: normalizeKey(key), keyDisplay: key,
    parts: { ticker, metric: get(r, "metric_name"), fiscalYear: +year, fiscalQuarter: +q as 1 | 2 | 3 | 4 },
    periodEnd: isoFrom(get(r, "end_date")) ?? `${year}-12-31`, estimateType: "END_OF_QUARTER",
    estimateTs: ts, estimateDate: new Date(ts * 1000).toISOString().slice(0, 10), dateOnly: false,
    M: midpoint, C: midpoint, A: midpoint, unit: "USD", unitKind: "currency", tier: "T1",
  }});
}
const cache = new Map<string, ReturnType<typeof loadTicks>>();
const counts: Record<string, number> = {}; const samples: Record<string, string[]> = {};
for (const match of candidates) {
  let ladders = cache.get(match.event.eventTicker);
  if (!ladders) { ladders = loadTicks(match.event); cache.set(match.event.eventTicker, ladders); }
  try {
    const result = estimateK(match, await ladders, new AuditLog("coverage-probe"));
    const priced = result.snapshot.strikes.filter((s) => s.p !== null).length;
    const bucket = result.K === null ? `fit_failed:${result.flags.join(",") || "none"}` : priced ? "usable_k" : "no_priced_strikes";
    counts[bucket] = (counts[bucket] ?? 0) + 1;
    if ((samples[bucket] ?? []).length < 6) (samples[bucket] ??= []).push(match.event.eventTicker);
  } catch (e) {
    const bucket = `load_failed:${e instanceof Error ? e.message.split("\n")[0].slice(0, 70) : "unknown"}`;
    counts[bucket] = (counts[bucket] ?? 0) + 1;
    if ((samples[bucket] ?? []).length < 6) (samples[bucket] ??= []).push(match.event.eventTicker);
  }
}
const selection = selectContracts(candidates.map((c) => c.row), { version: "probe", builtAt: "", rows: idx } as MatchIndex, new AuditLog("selection-probe"));
const blocked = selection.blocked.reduce<Record<string, number>>((out, row) => ({ ...out, [row.rule]: (out[row.rule] ?? 0) + 1 }), {});
console.log(JSON.stringify({ candidateSnapshots: candidates.length, distinctEvents: new Set(candidates.map((c) => c.event.eventTicker)).size,
  selection: { matched: selection.matched.length, blocked, noContract: selection.noContract.length, pendingReview: selection.pendingReview.length },
  ladderStage: { counts, samples } }, null, 2));
