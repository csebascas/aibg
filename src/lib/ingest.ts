// Step 1 of the match-key pipeline: parse + validate the M Science CSV.
// Runs in the browser, memory only. Errors name line + column and never the cell's
// value; the audit log gets the match key and rule names only (CLAUDE.md rule 4).
import { parseCsv } from "./csv";
import { parseUnit, toIsoDate } from "./clientSchema";
import { TICKER_ALIASES, normalizeKey, validateKey, type KeyParts } from "./keys";
import type { AuditLog } from "./audit";

export type Tier = "T1" | "T2";
export interface MsRow {
  line: number; matchKey: string /*normalized*/; keyDisplay: string; parts: KeyParts;
  periodEnd: string /*YYYY-MM-DD*/; estimateType: "END_OF_QUARTER";
  estimateTs: number | null /*unix s UTC; null when date-only*/; estimateDate: string /*YYYY-MM-DD, ET calendar date*/; dateOnly: boolean;
  M: number; C: number | null; A: number | null; // BASE units (parseUnit scale applied)
  unit: string; unitKind: "currency" | "count" | "percent" | "unknown"; tier: Tier;
}
export interface IngestResult {
  clean: MsRow[];
  rejected: { line: number; column: string; reason: string }[];
  dropped: { line: number; matchKey: string; reason: string }[];
  summary: { rowsIn: number; clean: number; rejected: number; droppedDuplicates: number };
}

const REQUIRED = ["match_key", "period_end_date", "estimate_ts", "mscience_estimate", "unit", "tier"];

// ── America/New_York <-> unix, via Intl (no tz library) ──
const ET_FMT = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
function etFields(ms: number) {
  const o: Record<string, number> = {};
  for (const p of ET_FMT.formatToParts(new Date(ms))) if (p.type !== "literal") o[p.type] = Number(p.value);
  return o;
}
/** ET offset from UTC in ms at an instant (negative: -4h in summer, -5h in winter). */
function etOffsetMs(ms: number): number {
  const f = etFields(ms);
  return Date.UTC(f.year, f.month - 1, f.day, f.hour, f.minute, f.second) - Math.floor(ms / 1000) * 1000;
}
/** Wall-clock time in New York -> unix seconds. In the autumn repeat hour the first (EDT) reading wins; spring gap times shift forward. */
export function etWallToUnix(y: number, mo: number, d: number, h: number, mi: number, s: number): number {
  const guess = Date.UTC(y, mo - 1, d, h, mi, s);
  let t = guess - etOffsetMs(guess);
  const off2 = etOffsetMs(t);
  if (guess - off2 !== t) t = guess - off2;
  return Math.round(t / 1000);
}
export function etDateOf(unix: number): string {
  const f = etFields(unix * 1000);
  return `${f.year}-${String(f.month).padStart(2, "0")}-${String(f.day).padStart(2, "0")}`;
}

const validYmd = (y: number, m: number, d: number) => { const t = new Date(Date.UTC(y, m - 1, d)); return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d; };

/** Datetime without a zone = ET. With Z / +hh:mm = that zone. Date only = dateOnly. Null if unparseable. */
export function parseEstimateTs(raw: string): { ts: number | null; date: string; dateOnly: boolean } | null {
  const s = raw.trim();
  let y: number, mo: number, d: number, rest: string;
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ]+(.*))?$/);
  if (m) { y = +m[1]; mo = +m[2]; d = +m[3]; rest = (m[4] ?? "").trim(); }
  else {
    m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})(?:\s+(.*))?$/);
    if (!m) return null;
    mo = +m[1]; d = +m[2]; y = m[3].length === 2 ? 2000 + +m[3] : +m[3]; rest = (m[4] ?? "").trim();
  }
  if (!validYmd(y, mo, d)) return null;
  if (rest === "") return { ts: null, date: `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`, dateOnly: true };
  const t = rest.match(/^(\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?\s*(Z|[+-]\d{2}:?\d{2}|ET|EST|EDT)?$/i);
  if (!t) return null;
  const h = +t[1], mi = +t[2], sec = t[3] ? +t[3] : 0;
  if (h > 23 || mi > 59 || sec > 59) return null;
  const zone = (t[4] ?? "").toUpperCase();
  let ts: number;
  if (zone === "" || zone === "ET" || zone === "EST" || zone === "EDT") ts = etWallToUnix(y, mo, d, h, mi, sec);
  else if (zone === "Z") ts = Date.UTC(y, mo - 1, d, h, mi, sec) / 1000;
  else {
    const z = zone.match(/^([+-])(\d{2}):?(\d{2})$/)!;
    ts = Date.UTC(y, mo - 1, d, h, mi, sec) / 1000 - (z[1] === "-" ? -1 : 1) * (+z[2] * 3600 + +z[3] * 60);
  }
  return { ts, date: etDateOf(ts), dateOnly: false };
}

const NULLS = new Set(["", "null", "na", "n/a", "nan", "none", "-"]);
/** undefined = not a number, null = blank/null token. */
function parseNum(raw: string): number | null | undefined {
  const s = raw.trim();
  if (NULLS.has(s.toLowerCase())) return null;
  const v = Number(s.replace(/[,\s]/g, ""));
  return Number.isFinite(v) ? v : undefined;
}

const canonTicker = (t: string) => { const u = t.trim().toUpperCase(); return TICKER_ALIASES[u] ?? u; };

export function ingestMScienceCsv(text: string, audit: AuditLog): IngestResult {
  const rejected: IngestResult["rejected"] = [];
  const dropped: IngestResult["dropped"] = [];
  const { headers: rawHeaders, rows } = parseCsv(text);
  const headers = rawHeaders.map((h) => h.trim().toLowerCase());
  const col = (name: string) => headers.indexOf(name);
  const result = (clean: MsRow[]): IngestResult => ({ clean, rejected, dropped, summary: { rowsIn: rows.length, clean: clean.length, rejected: rejected.length, droppedDuplicates: dropped.length } });

  const missing = REQUIRED.filter((c) => col(c) < 0);
  if (missing.length) {
    for (const c of missing) {
      rejected.push({ line: 1, column: c, reason: "Required column is missing from the header." });
      audit.log({ stage: "ingest", action: "REJECTED", rule: "missing_column", inputs: { line: 1, column: c }, result: {}, reason: `Required column ${c} is missing.` });
    }
    return result([]);
  }
  const idx = { key: col("match_key"), pe: col("period_end_date"), type: col("estimate_type"), ts: col("estimate_ts"), m: col("mscience_estimate"), c: col("consensus"), a: col("reported"), unit: col("unit"), tier: col("tier"), tk: col("ticker"), fy: col("fiscal_year"), fq: col("fiscal_quarter"), ed: Math.max(col("earnings_date"), col("report_date")) };

  const parsed: MsRow[] = [];
  const earningsDate = new Map<number, string>(); // line -> optional earnings date from the CSV

  rows.forEach((cells, i) => {
    const line = i + 2; // header is line 1
    const get = (k: number) => (k >= 0 ? cells[k] ?? "" : "");
    let keyForLog: string | undefined;
    const reject = (column: string, rule: string, reason: string) => {
      rejected.push({ line, column, reason });
      audit.log({ stage: "ingest", action: "REJECTED", rule, matchKey: keyForLog, inputs: { line, column }, result: {}, reason });
    };

    const rawKey = get(idx.key);
    if (!rawKey.trim()) return reject("match_key", "key_required", "match_key is required.");
    const v = validateKey(rawKey);
    if (!v.ok) return reject("match_key", "key_invalid", `match_key is not a valid key (${v.reason}).`);
    const matchKey = normalizeKey(v.key);
    keyForLog = matchKey;
    const parts = v.parts;

    // The hand-typed key must agree with the CSV's own ticker / fiscal columns.
    if (idx.tk >= 0 && get(idx.tk).trim() && canonTicker(get(idx.tk)) !== canonTicker(parts.ticker)) return reject("ticker", "key_mismatch", "ticker does not agree with match_key.");
    if (idx.fy >= 0 && get(idx.fy).trim()) {
      const fy = Number(get(idx.fy));
      if (!Number.isInteger(fy)) return reject("fiscal_year", "key_mismatch", "fiscal_year is not a whole number.");
      if (fy !== parts.fiscalYear) return reject("fiscal_year", "key_mismatch", "fiscal_year does not agree with match_key.");
    }
    if (idx.fq >= 0 && get(idx.fq).trim()) {
      const fq = Number(get(idx.fq).replace(/^Q/i, ""));
      if (!Number.isInteger(fq)) return reject("fiscal_quarter", "key_mismatch", "fiscal_quarter is not a whole number (1-4 or Q1-Q4).");
      if (fq !== parts.fiscalQuarter) return reject("fiscal_quarter", "key_mismatch", "fiscal_quarter does not agree with match_key.");
    }

    const periodEnd = toIsoDate(get(idx.pe));
    const pm = periodEnd?.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!periodEnd || !pm || !validYmd(+pm[1], +pm[2], +pm[3])) return reject("period_end_date", "bad_period_end", "period_end_date is not a date (use 2026-09-30).");

    if (idx.type >= 0 && get(idx.type).trim().toUpperCase() !== "END_OF_QUARTER") return reject("estimate_type", "bad_estimate_type", "estimate_type must be END_OF_QUARTER (the only type supported).");

    const when = parseEstimateTs(get(idx.ts));
    if (!when) return reject("estimate_ts", "bad_estimate_ts", "estimate_ts is not a date or datetime (use 2026-10-15 14:30, read as New York time).");

    const unit = parseUnit(get(idx.unit));
    if (!unit) return reject("unit", "bad_unit", "unit is not recognised (try USD (M), COUNT (M), % ).");

    const num = (k: number, column: string): number | null | "bad" => { const x = parseNum(get(k)); if (x === undefined) { reject(column, "bad_number", `${column} is not a number.`); return "bad"; } return x; };
    const mRaw = num(idx.m, "mscience_estimate"); if (mRaw === "bad") return;
    if (mRaw === null) return reject("mscience_estimate", "m_required", "mscience_estimate is required.");
    if (mRaw <= 0) return reject("mscience_estimate", "m_not_positive", "mscience_estimate must be greater than 0.");
    const cRaw = idx.c >= 0 ? num(idx.c, "consensus") : null; if (cRaw === "bad") return;
    const aRaw = idx.a >= 0 ? num(idx.a, "reported") : null; if (aRaw === "bad") return;

    const tierRaw = get(idx.tier).trim().toUpperCase();
    if (tierRaw !== "T1" && tierRaw !== "T2") return reject("tier", "bad_tier", "tier must be T1 or T2.");

    const kind: MsRow["unitKind"] = unit.group === "%" ? "percent" : unit.group === "count" ? "count" : "currency";
    const scale = unit.scale;
    if (scale !== 1) {
      audit.log({ stage: "ingest", action: "ADJUSTED", rule: "unit_conversion", matchKey, inputs: { line, unit: unit.label, group: unit.group }, result: { scale, columns: ["mscience_estimate", "consensus", "reported"] }, reason: `Values multiplied by ${scale} to reach base units (${unit.group}).` });
    }

    const ed = idx.ed >= 0 ? toIsoDate(get(idx.ed)) : null;
    if (ed) earningsDate.set(line, ed);

    parsed.push({
      line, matchKey, keyDisplay: rawKey.trim(), parts, periodEnd, estimateType: "END_OF_QUARTER",
      estimateTs: when.ts, estimateDate: when.date, dateOnly: when.dateOnly,
      M: mRaw * scale, C: cRaw === null ? null : cRaw * scale, A: aRaw === null ? null : aRaw * scale,
      unit: unit.label, unitKind: kind, tier: tierRaw,
    });
  });

  // Several MScience updates for the same contract-quarter are intentional: each is a separate
  // contemporaneous M-vs-K comparison. Only repeated snapshots (same key AND same as-of time)
  // are duplicates; retain the latest CSV line for that snapshot.
  const snapshotId = (r: MsRow) => `${r.matchKey}\u0000${r.estimateTs ?? `date:${r.estimateDate}`}`;
  const groups = new Map<string, MsRow[]>();
  for (const r of parsed) { const id = snapshotId(r), g = groups.get(id); if (g) g.push(r); else groups.set(id, [r]); }

  const keep = new Set<MsRow>();
  for (const [, g] of groups) {
    const eligible = g.filter((r) => { const earnings = earningsDate.get(r.line); return !earnings || r.estimateDate < earnings; });
    const winner = [...eligible].sort((a, b) => b.line - a.line)[0];
    if (winner) keep.add(winner);
    for (const r of g) {
      if (r === winner) continue;
      const afterEarnings = !eligible.includes(r);
      const reason = afterEarnings ? "estimate was made on or after the earnings date" : "a later CSV line with the same contract and estimate time was kept";
      const rule = afterEarnings ? "after_earnings" : "duplicate_snapshot";
      dropped.push({ line: r.line, matchKey: r.matchKey, reason: `${afterEarnings ? "Excluded" : "Duplicate snapshot"}: ${reason}.` });
      audit.log({ stage: "ingest", action: "REJECTED", rule, matchKey: r.matchKey, inputs: { line: r.line, copies: g.length }, result: { keptLine: winner?.line ?? null }, reason: `${afterEarnings ? "Excluded" : "Duplicate snapshot"}: ${reason}.` });
    }
  }

  const clean = parsed.filter((r) => keep.has(r));
  for (const r of clean) audit.log({ stage: "ingest", action: "ACCEPTED", rule: "row_ok", matchKey: r.matchKey, inputs: { line: r.line, tier: r.tier, dateOnly: r.dateOnly }, result: { hasConsensus: r.C !== null, hasReported: r.A !== null }, reason: "Row passed ingest checks." });
  return result(clean);
}
