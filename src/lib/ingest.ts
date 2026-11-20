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
  /** Validated uploads with an outcome, including publications dropped before forecast matching. */
  reportedMatchKeys: ReadonlySet<string>;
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
  const t = rest.match(/^(\d{1,2}):(\d{2})(?::(\d{2})(\.\d+)?)?\s*(Z|[+-]\d{2}:?\d{2}|ET|EST|EDT)?$/i);
  if (!t) return null;
  const h = +t[1], mi = +t[2], sec = t[3] ? +t[3] : 0;
  if (h > 23 || mi > 59 || sec > 59) return null;
  const fraction = Number(t[4] ?? "0");
  const zone = (t[5] ?? "").toUpperCase();
  let ts: number;
  if (zone === "" || zone === "ET") ts = etWallToUnix(y, mo, d, h, mi, sec);
  else if (zone === "EST" || zone === "EDT") ts = Date.UTC(y, mo - 1, d, h + (zone === "EST" ? 5 : 4), mi, sec) / 1000;
  else if (zone === "Z") ts = Date.UTC(y, mo - 1, d, h, mi, sec) / 1000;
  else {
    const z = zone.match(/^([+-])(\d{2}):?(\d{2})$/)!;
    if (+z[2] > 23 || +z[3] > 59) return null;
    ts = Date.UTC(y, mo - 1, d, h, mi, sec) / 1000 - (z[1] === "-" ? -1 : 1) * (+z[2] * 3600 + +z[3] * 60);
  }
  ts += fraction;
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
 * or Reported value. Pivot quarterly rows with compatible scope and units.
 *
 * END_DATE is the period end supplied by this export. The source must contain
 * an Estimate row; Consensus-only and Reported-only groups are supporting data,
 * not estimate updates to compare with Kalshi.
 */
interface RawImport {
  csv: string;
  rejectionByLine: Map<number, { column: string; rule: string; reason: string }>;
  reportedByLine: Set<number>;
  afterReport: Set<number>;
}

function rawMscienceToCanonicalCsv(text: string): RawImport | null {
  const { headers: rawHeaders, rows } = parseCsv(text);
  const headers = rawHeaders.map((h) => h.trim().toLowerCase());
  const col = (name: string) => headers.indexOf(name);
  const required = ["metric_value", "start_date", "end_date", "last_modified", "af_metric_unit", "af_year_num", "af_quarter_num", "ticker_symbol", "metric_name", "metric_type"];
  if (!required.every((name) => col(name) >= 0)) return null;
  const idx = Object.fromEntries(required.map((name) => [name, col(name)])) as Record<string, number>;
  const entityNameCol = col("entity_name");
  const periodCol = col("period");
  const geoCols = ["metro_area", "county", "city", "state", "us_region", "country", "world_region"].map(col).filter(i => i >= 0);
  const get = (cells: string[], name: string) => cells[idx[name]]?.trim() ?? "";
  const timestamp = (lastModified: string, startDate: string) => {
    if (parseEstimateTs(lastModified)) return lastModified;
    const date = toIsoDate(startDate);
    if (!date) return lastModified;
    // A time-only cell has no hour or timezone. Do not fabricate midnight and
    // label it an exact publication time; use the conservative date-only rule.
    if (/^(\d{1,2}):(\d{2})(?::\d{2})?(?:\.\d+)?$/.test(lastModified.trim())) return date;
    return lastModified;
  };
  type SourceRow = { key: string; quarterly: boolean; scope: string; dimension: string; timing: ReturnType<typeof parseEstimateTs>; value: string; periodEnd: string; modified: string; unit: string; entityName: string; kind: "estimate" | "consensus" | "reported" | "other" };
  const kindOf = (raw: string): SourceRow["kind"] => {
    const v = raw.trim().toLowerCase();
    if (v === "consensus") return "consensus";
    if (v === "reported" || v === "actual") return "reported";
    return v.includes("estimate") ? "estimate" : "other";
  };
  const groups = new Map<string, SourceRow[]>();
  for (const cells of rows) {
    const ticker = get(cells, "ticker_symbol"), metric = get(cells, "metric_name");
    const year = get(cells, "af_year_num"), quarter = get(cells, "af_quarter_num").replace(/^Q/i, "");
    const key = `${ticker}|${metric}|${year}|Q${quarter}`;
    const unit = get(cells, "af_metric_unit");
    const scope = JSON.stringify(geoCols.map(i => {
      const label = (cells[i] ?? "").trim().toLowerCase();
      return label === "unknown" ? "" : label;
    }));
    const dimension = JSON.stringify([scope, parseUnit(unit)?.group ?? unit]);
    const modified = timestamp(get(cells, "last_modified"), get(cells, "start_date"));
    const r: SourceRow = {
      key, quarterly: periodCol < 0 || cells[periodCol]?.trim().toLowerCase() === "fiscal_quarter",
      scope, dimension, timing: parseEstimateTs(modified),
      value: get(cells, "metric_value"), periodEnd: get(cells, "end_date"), modified, unit,
      entityName: entityNameCol >= 0 ? (cells[entityNameCol]?.trim() ?? "") : "", kind: kindOf(get(cells, "metric_type")),
    };
    const normalized = normalizeKey(key);
    const group = groups.get(normalized); if (group) group.push(r); else groups.set(normalized, [r]);
  }
  // Date-only availability is uncertain until the entire New York day has elapsed.
  const bounds = new Map<string, [number, number]>();
  function timeOf(r: SourceRow, endOfDay = true): number {
    if (!r.timing) return NaN;
    if (r.timing.ts !== null) return r.timing.ts;
    const date = r.timing.date;
    let bound = bounds.get(date);
    if (!bound) {
      bound = [parseEstimateTs(date + " 00:00:00")!.ts!, parseEstimateTs(date + " 23:59:59")!.ts! + 0.999];
      bounds.set(date, bound);
    }
    return bound[endOfDay ? 1 : 0];
  }
  // Canonical inputs carry one shared unit. Convert the support value from
  // its own compatible scale before passing it through the common parser.
  function valueAt(source: SourceRow[], unitLabel: string, cutoff = Infinity): string {
    const target = parseUnit(unitLabel);
    if (!target) return "";
    let latest = -Infinity, value = "", conflict = false;
    for (const row of source) {
      const time = timeOf(row);
      const number = parseNum(row.value);
      const unit = parseUnit(row.unit);
      if (!Number.isFinite(time) || time > cutoff || time < latest || number == null || !unit || unit.group !== target.group) continue;
      const converted = String(number * (unit.scale / target.scale));
      if (time > latest) {
        latest = time; value = converted; conflict = false;
      } else if (converted !== value) conflict = true;
    }
    return conflict ? "" : value;
  }

  const out: string[][] = [];
  const rejectionByLine: RawImport["rejectionByLine"] = new Map();
  const afterReport = new Set<number>(), reportedByLine = new Set<number>();
  for (const rowsForKey of groups.values()) {
    const estimates = rowsForKey.filter(r => r.kind === "estimate");
    const dimensions = new Set(estimates.filter(r => r.quarterly).map(r => r.dimension));
    for (const estimate of estimates) {
      const line = out.length + 2;
      if (!estimate.quarterly) {
        rejectionByLine.set(line, { column: "period", rule: "non_quarterly", reason: "Only fiscal-quarter observations can be compared with quarterly markets." });
      } else if (dimensions.size > 1) {
        rejectionByLine.set(line, { column: "match_key", rule: "ambiguous_dimension", reason: "Multiple geographic scopes or incompatible units share this quarterly forecast key." });
      }
      const comparable = rowsForKey.filter(r => r.quarterly && r.dimension === estimate.dimension);
      const reports = comparable.filter(r => r.kind === "reported" && parseNum(r.value) != null);
      const consensus = comparable.filter(r => r.kind === "consensus");
      const estimateTime = timeOf(estimate);
      if (reports.length && estimate.quarterly) reportedByLine.add(line);
      // Post-release updates may already incorporate the actual. Unknown
      // release hours use the earliest possible instant on the report day.
      if (reports.some(r => estimateTime >= timeOf(r, false))) afterReport.add(line);
      out.push([estimate.key, estimate.periodEnd, "END_OF_QUARTER", estimate.modified, estimate.value,
        valueAt(consensus, estimate.unit, estimateTime), valueAt(reports, estimate.unit),
        estimate.unit, "T1", estimate.entityName]);
    }
  }
  const csv = [CANONICAL_HEADER.join(","), ...out.map(r => r.map(csvCell).join(","))].join("\n");
  return { csv, rejectionByLine, reportedByLine, afterReport };
}

const canonTicker = (t: string) => { const u = t.trim().toUpperCase(); return TICKER_ALIASES[u] ?? u; };

export function ingestMScienceCsv(text: string, audit: AuditLog): IngestResult {
  const raw = rawMscienceToCanonicalCsv(text);
  return ingestCanonical(raw?.csv ?? text, audit, raw);
}

function ingestCanonical(text: string, audit: AuditLog, raw: RawImport | null): IngestResult {
  const reportedMatchKeys = new Set<string>();
  const rejected: IngestResult["rejected"] = [];
  const dropped: IngestResult["dropped"] = [];
  const { headers: rawHeaders, rows } = parseCsv(text);
  const headers = rawHeaders.map((h) => h.trim().toLowerCase());
  const col = (...names: string[]) => headers.findIndex((h) => names.includes(h));
  const result = (clean: MsRow[]): IngestResult => ({ clean, reportedMatchKeys, rejected, dropped, summary: { rowsIn: rows.length, clean: clean.length, rejected: rejected.length, droppedDuplicates: dropped.length } });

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
        rawKey = buildKey({ ticker: get(idx.tk), metric: get(idx.metric), fiscalYear, fiscalQuarter: fiscalQuarter as 1 | 2 | 3 | 4 });
      } catch {
        return reject("match_key", "key_build_failed", "ticker, metric_name, fiscal_year and fiscal_quarter cannot be combined into a valid match_key.");
      }
    }
    if (!rawKey.trim()) return reject("match_key", "key_required", "match_key is required.");
    const v = validateKey(rawKey);
    if (!v.ok) return reject("match_key", "key_invalid", `match_key is not a valid key (${v.reason}).`);
    const matchKey = normalizeKey(v.key);
    keyForLog = matchKey;
    const rawRejection = raw?.rejectionByLine.get(line);
    if (rawRejection) return reject(rawRejection.column, rawRejection.rule, rawRejection.reason);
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

    if (aRaw !== null || raw?.reportedByLine.has(line)) reportedMatchKeys.add(matchKey);
    parsed.push({
      line, matchKey, keyDisplay: rawKey.trim(), parts, periodEnd, estimateType: "END_OF_QUARTER",
      periodEndTrusted: !raw, sourceTimeReliable: !when.dateOnly,
      estimateTs: when.ts, estimateDate: when.date, dateOnly: when.dateOnly,
      M: mRaw * scale, C: cRaw === null ? null : cRaw * scale, A: aRaw === null ? null : aRaw * scale,
      unit: unit.label, unitKind: kind, tier: tierRaw, companyName: get(idx.company).trim() || undefined,
    });
  });

  // Several MScience updates for the same contract-quarter are intentional: each is a separate
  // contemporaneous M-vs-K comparison. Only repeated snapshots (same key AND same as-of time)
  // are duplicates; retain the latest CSV line for that snapshot.
  // Native rows can have indistinguishable publication times. Preserve
  // conflicting forecasts for the replay's per-source ambiguity check and
  // deduplicate repeated copies before they can overweight a quarter.
  const snapshotId = (r: MsRow) => JSON.stringify([
    r.matchKey, r.estimateTs ?? r.estimateDate, ...(raw ? [r.M, r.C] : []),
  ]);
  const groups = new Map<string, MsRow[]>();
  for (const r of parsed) { const id = snapshotId(r), g = groups.get(id); if (g) g.push(r); else groups.set(id, [r]); }

  const keep = new Set<MsRow>();
  for (const [, g] of groups) {
    const eligible = g.filter((r) => { const earnings = earningsDate.get(r.line); return !raw?.afterReport.has(r.line) && (!earnings || r.estimateDate < earnings); });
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
