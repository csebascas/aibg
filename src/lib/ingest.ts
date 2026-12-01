// Step 1 of the match-key pipeline: parse + validate the M Science CSV.
// Runs in the browser, memory only. Errors name line + column and never the cell's
// value; the audit log gets the match key and rule names only (CLAUDE.md rule 4).
import { parseCsv } from "./csv";
import { parseUnit, toIsoDate } from "./clientSchema";
import { TICKER_ALIASES, buildKey, normalizeKey, validateKey, type KeyParts } from "./keys";
import type { AuditLog } from "./audit";

export type Tier = "T1" | "T2";
export interface MsRow {
  line: number; matchKey: string /*normalized*/; keyDisplay: string; parts: KeyParts;
  periodEnd: string /*YYYY-MM-DD*/; estimateType: "END_OF_QUARTER";
  /** False for raw M Science exports whose END_DATE is the publication date, not a fiscal period end. */
  periodEndTrusted?: boolean;
  /** False when the source supplied only a date or incomplete time. */
  sourceTimeReliable?: boolean;
  estimateTs: number | null /*unix s UTC; null when date-only*/; estimateDate: string /*YYYY-MM-DD, ET calendar date*/; dateOnly: boolean;
  M: number; C: number | null; A: number | null; // BASE units (parseUnit scale applied)
  unit: string; unitKind: "currency" | "count" | "percent" | "unknown"; tier: Tier;
  /** Raw MScience ENTITY_NAME, kept only in browser memory for public Kalshi-series discovery. */
  companyName?: string;
}
export interface IngestResult {
  clean: MsRow[];
  rejected: { line: number; column: string; reason: string }[];
  dropped: { line: number; matchKey: string; reason: string }[];
  summary: { rowsIn: number; clean: number; rejected: number; droppedDuplicates: number };
}

// A match key is accepted when present, but it is no longer a required hand-made
// spreadsheet column: native MScience ticker / metric / fiscal-period columns can
// generate it locally during import.
const REQUIRED = ["period_end_date", "estimate_ts", "mscience_estimate", "unit", "tier"];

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

const CANONICAL_HEADER = ["match_key", "period_end_date", "estimate_type", "estimate_ts", "mscience_estimate", "consensus", "reported", "unit", "tier", "entity_name"];
const csvCell = (value: string) => /[",\n\r]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;

/**
 * MScience exports are long-form: one source row for each Estimate, Consensus,
 * or Reported value. Pivot them in memory into the analysis format. Geographic
 * columns and other export metadata deliberately stay ignored.
 *
 * END_DATE is the period end supplied by this export. The source must contain
 * an Estimate row; Consensus-only and Reported-only groups are supporting data,
 * not estimate updates to compare with Kalshi.
 */
function rawMscienceToCanonicalCsv(text: string): string | null {
  const { headers: rawHeaders, rows } = parseCsv(text);
  const headers = rawHeaders.map((h) => h.trim().toLowerCase());
  const col = (name: string) => headers.indexOf(name);
  const required = ["metric_value", "start_date", "end_date", "last_modified", "af_metric_unit", "af_year_num", "af_quarter_num", "ticker_symbol", "metric_name", "metric_type"];
  if (!required.every((name) => col(name) >= 0)) return null;
  const idx = Object.fromEntries(required.map((name) => [name, col(name)])) as Record<string, number>;
  const entityNameCol = col("entity_name");
  const get = (cells: string[], name: string) => cells[idx[name]]?.trim() ?? "";
  // START_DATE (= END_DATE in M Science's pulls) is the day each estimate revision is as of. LAST_MODIFIED is a
  // database save time (one bulk value on most rows, often years after START_DATE), so it is never used as the
  // forecast time. A date carries no clock, so the conservative date-only as-of rule applies.
  const timestamp = (startDate: string) => toIsoDate(startDate) ?? "";
  type SourceRow = { value: string; periodEnd: string; modified: string; unit: string; ticker: string; metric: string; year: string; quarter: string; entityName: string; kind: "estimate" | "consensus" | "reported" | "other" };
  const kindOf = (raw: string): SourceRow["kind"] => {
    const v = raw.trim().toLowerCase();
    if (v === "consensus") return "consensus";
    if (v === "reported" || v === "actual") return "reported";
    return v.includes("estimate") ? "estimate" : "other";
  };
  const groups = new Map<string, SourceRow[]>();
  const periodCol = col("period");
  for (const cells of rows) {
    // Half-year figures carry AF_QUARTER_NUM 1/2 and would be keyed as Q1/Q2.
    if (periodCol >= 0 && cells[periodCol]?.trim().toLowerCase() === "fiscal_semiannual") continue;
    const r: SourceRow = {
      value: get(cells, "metric_value"), periodEnd: get(cells, "end_date"), modified: timestamp(get(cells, "start_date")), unit: get(cells, "af_metric_unit"),
      ticker: get(cells, "ticker_symbol"), metric: get(cells, "metric_name"), year: get(cells, "af_year_num"), quarter: get(cells, "af_quarter_num"), entityName: entityNameCol >= 0 ? (cells[entityNameCol]?.trim() ?? "") : "", kind: kindOf(get(cells, "metric_type")),
    };
    const key = [r.ticker, r.metric, r.year, r.quarter].join("\u0000");
    const group = groups.get(key); if (group) group.push(r); else groups.set(key, [r]);
  }
  const timeOf = (r: SourceRow) => parseEstimateTs(r.modified)?.ts ?? Date.parse(r.modified) / 1000;
  // A consensus / reported value in another scale of the estimate's unit (COUNT (K) vs COUNT (M)) is rescaled to it;
  // another currency or unit group never attaches (null).
  const inUnitOf = (estimate: SourceRow, r: SourceRow): string | null => {
    if (r.unit === estimate.unit) return r.value;
    const u = parseUnit(estimate.unit), v = parseUnit(r.unit), x = Number(r.value.replace(/,/g, ""));
    return u && v && u.group === v.group && r.value !== "" && Number.isFinite(x) ? String((x * v.scale) / u.scale) : null;
  };
  const out: string[][] = [];
  for (const rowsForKey of groups.values()) {
    const estimates = rowsForKey.filter((r) => r.kind === "estimate");
    const consensuses = rowsForKey.filter((r) => r.kind === "consensus");
    const reporteds = rowsForKey.filter((r) => r.kind === "reported");
    for (const estimate of estimates) {
      const estimateTime = timeOf(estimate);
      // Do not attach a consensus published after this estimate; that would
      // accidentally use information unavailable at the comparison moment.
      const eligibleConsensus = consensuses.filter((r) => (Number.isFinite(estimateTime) ? timeOf(r) <= estimateTime : true) && inUnitOf(estimate, r) !== null);
      const consensus = [...eligibleConsensus].sort((a, b) => timeOf(b) - timeOf(a))[0];
      const reported = reporteds.filter((r) => inUnitOf(estimate, r) !== null).sort((a, b) => timeOf(b) - timeOf(a))[0];
      const key = `${estimate.ticker}|${estimate.metric}|${estimate.year}|Q${estimate.quarter.replace(/^Q/i, "")}`;
      out.push([key, estimate.periodEnd, "END_OF_QUARTER", estimate.modified, estimate.value, consensus ? inUnitOf(estimate, consensus)! : "", reported ? inUnitOf(estimate, reported)! : "", estimate.unit, "T1", estimate.entityName]);
    }
  }
  return [CANONICAL_HEADER.join(","), ...out.map((r) => r.map(csvCell).join(","))].join("\n");
}

const canonTicker = (t: string) => { const u = t.trim().toUpperCase(); return TICKER_ALIASES[u] ?? u; };

export function ingestMScienceCsv(text: string, audit: AuditLog): IngestResult {
  const canonical = rawMscienceToCanonicalCsv(text);
  if (canonical !== null) {
    const imported = ingestMScienceCsv(canonical, audit);
    // The raw export's START_DATE/END_DATE identify publication/value dates;
    // they are not a reliable fiscal quarter end. Retain them for display but
    // prevent selection from applying a calendar/fiscal sanity gate to them.
    return { ...imported, clean: imported.clean.map((row) => ({ ...row, periodEndTrusted: false, sourceTimeReliable: false })) };
  }
  const rejected: IngestResult["rejected"] = [];
  const dropped: IngestResult["dropped"] = [];
  const { headers: rawHeaders, rows } = parseCsv(text);
  const headers = rawHeaders.map((h) => h.trim().toLowerCase());
  const col = (...names: string[]) => headers.findIndex((h) => names.includes(h));
  const result = (clean: MsRow[]): IngestResult => ({ clean, rejected, dropped, summary: { rowsIn: rows.length, clean: clean.length, rejected: rejected.length, droppedDuplicates: dropped.length } });

  const missing = REQUIRED.filter((c) => col(c) < 0);
  if (missing.length) {
    for (const c of missing) {
      rejected.push({ line: 1, column: c, reason: "Required column is missing from the header." });
      audit.log({ stage: "ingest", action: "REJECTED", rule: "missing_column", inputs: { line: 1, column: c }, result: {}, reason: `Required column ${c} is missing.` });
    }
    return result([]);
  }
  const idx = {
    key: col("match_key"), pe: col("period_end_date"), type: col("estimate_type"), ts: col("estimate_ts"),
    m: col("mscience_estimate"), c: col("consensus"), a: col("reported"), unit: col("unit"), tier: col("tier"),
    tk: col("ticker", "ticker_symbol"), metric: col("metric_name", "metric name", "metricname", "metric"),
    company: col("entity_name", "entity name"),
    fy: col("fiscal_year", "fiscal year", "fiscalyear", "year"), fq: col("fiscal_quarter", "fiscal quarter", "fiscalquarter", "quarter"),
    ed: Math.max(col("earnings_date"), col("report_date")),
  };
  if (idx.key < 0) {
    const keyParts = [[idx.tk, "ticker"], [idx.metric, "metric_name"], [idx.fy, "fiscal_year"], [idx.fq, "fiscal_quarter"]] as const;
    for (const [i, name] of keyParts) {
      if (i >= 0) continue;
      rejected.push({ line: 1, column: name, reason: "Required when match_key is not supplied, so the app can build it." });
      audit.log({ stage: "ingest", action: "REJECTED", rule: "missing_key_part_column", inputs: { line: 1, column: name }, result: {}, reason: `Required key part column ${name} is missing.` });
    }
    if (rejected.length) return result([]);
  }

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

    let rawKey = get(idx.key);
    if (idx.key < 0) {
      const fiscalYear = Number(get(idx.fy));
      const fiscalQuarter = Number(get(idx.fq).trim().replace(/^Q/i, ""));
      try {
        rawKey = buildKey({ ticker: get(idx.tk), metric: get(idx.metric), fiscalYear, fiscalQuarter: fiscalQuarter as 0 | 1 | 2 | 3 | 4 });
      } catch {
        return reject("match_key", "key_build_failed", "ticker, metric_name, fiscal_year and fiscal_quarter cannot be combined into a valid match_key.");
      }
    }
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
      if (!Number.isInteger(fq)) return reject("fiscal_quarter", "key_mismatch", "fiscal_quarter is not a whole number (0-4 or Q0-Q4; 0 = full year).");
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
    // A forecast can legitimately be zero or negative: percentage growth,
    // net additions and comparable sales are common examples. parseNum already
    // rejects non-finite input; selection later checks that the value is in a
    // plausible range for the matched Kalshi ladder.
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
      periodEndTrusted: true, sourceTimeReliable: true,
      estimateTs: when.ts, estimateDate: when.date, dateOnly: when.dateOnly,
      M: mRaw * scale, C: cRaw === null ? null : cRaw * scale, A: aRaw === null ? null : aRaw * scale,
      unit: unit.label, unitKind: kind, tier: tierRaw, companyName: get(idx.company).trim() || undefined,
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
