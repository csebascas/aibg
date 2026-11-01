// MScience estimates against Kalshi KPI ladders ("Above X" strike markets for one company metric and period).
// The estimate rows are CLIENT DATA (CLAUDE.md rule 4): they live only in browser memory and in CSV files the user
// loads from / saves to ~/client-data/ by hand. Nothing here touches the network except loadLadder, which reads the
// local contract store (public market data).

import { type ContractSummary, loadMeta, loadMinutes } from "./contracts";
import { type Pt, lastAtOrBefore } from "./rowStats";
import { erfc } from "./analysis";
import { parseCsv } from "./csv";
import { parseUnit, toIsoDate } from "./clientSchema";
import { type EventInfo, periodOf } from "../components/contractNav";

export interface Estimate {
  /** Local row id (not saved meaning, just a handle). */
  id: string;
  ticker: string;
  /** Kalshi event the estimate is for, e.g. KXTSLA-26OCTDELIV = Tesla deliveries in Q3 2026 (one strike ladder). */
  eventId: string;
  metric: string;
  /** When MScience published it, unix seconds UTC. A date with no time means 00:00 UTC, the earliest it could have been known. */
  asOf: number;
  /** Values as typed, in `unit`. null = not known (reported stays null until the company releases it). */
  estimate: number | null;
  consensus: number | null;
  reported: number | null;
  /** Unit label for the three values, parsed by parseUnit ("COUNT (M)", "USD (B)", "%"); "" = same unit as the Kalshi strikes. */
  unit: string;
  note: string;
  /** An invented placeholder to try the page with, never real data. */
  dummy: boolean;
}

// ── units ──

/** True when the contract's strikes are themselves percentages ("Above 10%", e.g. growth rates). Misses on these are shown in points. */
export const isPercentEvent = (markets: ContractSummary[]) => markets.some((m) => /%/.test(m.strikeLabel ?? ""));

/** Multiplier from the row's unit to the Kalshi strike unit; null when the label is not recognised (never guessed). */
export function unitScale(unit: string): number | null {
  return unit.trim() === "" ? 1 : parseUnit(unit)?.scale ?? null;
}

/** Estimate / consensus / reported in strike units (null where unknown or the unit is unrecognised). */
export function inStrikeUnits(e: Estimate): { estimate: number | null; consensus: number | null; reported: number | null } {
  const k = unitScale(e.unit);
  const f = (v: number | null) => (v === null || k === null ? null : v * k);
  return { estimate: f(e.estimate), consensus: f(e.consensus), reported: f(e.reported) };
}

// ── time ──

/** "2026-10-15", "2026-10-15 14:30", "2026-10-15T14:30Z", "10/15/2026" or an ISO string with an offset -> unix s (UTC). */
export function parseUtc(raw: string): number | null {
  const s = raw.trim();
  if (/[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?([+-]\d{2}:?\d{2})$/.test(s)) {
    const ms = Date.parse(s.replace(" ", "T"));
    return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
  }
  const d = toIsoDate(s.split(/[T ]/)[0]);
  if (!d) return null;
  const m = /^\S+[T ](\d{2}):(\d{2})(?::(\d{2}))?/.exec(s);
  const ms = Date.parse(`${d}T${m ? `${m[1]}:${m[2]}:${m[3] ?? "00"}` : "00:00:00"}Z`);
  return Number.isFinite(ms) ? ms / 1000 : null;
}

/** unix s -> "2026-10-15T14:30Z" (what the CSV stores; minutes are the finest step the market data has). */
export const fmtAsOf = (t: number) => new Date(t * 1000).toISOString().slice(0, 16) + "Z";

// ── CSV (the hand-entry format; one row per estimate) ──

export const CSV_COLS = ["ticker", "kalshi_event", "metric", "as_of_utc", "estimate", "consensus", "reported", "unit", "note", "dummy"] as const;

const cell = (v: string) => (/[",\n\r\t]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
const num = (v: number | null) => (v === null ? "" : String(v));

export function estimatesToCsv(rows: Estimate[]): string {
  const lines = rows.map((r) => [r.ticker, r.eventId, r.metric, fmtAsOf(r.asOf), num(r.estimate), num(r.consensus), num(r.reported), r.unit, r.note, r.dummy ? "yes" : ""].map(cell).join(","));
  return [CSV_COLS.join(","), ...lines].join("\n") + "\n";
}

let seq = 0;
export const newId = () => `e${Date.now().toString(36)}${(seq++).toString(36)}`;

/** Errors name the row number and column only, never the cell's value. */
export function estimatesFromCsv(text: string): { rows: Estimate[]; errors: string[] } {
  const { headers, rows } = parseCsv(text);
  const col = Object.fromEntries(headers.map((h, i) => [h.trim().toLowerCase(), i]));
  const missing = ["ticker", "kalshi_event", "as_of_utc", "estimate"].filter((c) => !(c in col));
  if (missing.length) return { rows: [], errors: [`Missing column${missing.length > 1 ? "s" : ""}: ${missing.join(", ")}. Download the template for the expected header.`] };
  const out: Estimate[] = [], errors: string[] = [];
  rows.forEach((r, i) => {
    const get = (c: string) => (c in col ? (r[col[c]] ?? "").trim() : "");
    const line = i + 2; // header is line 1
    const n = (c: string) => {
      const s = get(c).replace(/,/g, "");
      if (s === "") return null;
      const v = Number(s);
      if (!Number.isFinite(v)) { errors.push(`Line ${line}: ${c} is not a number.`); return null; }
      return v;
    };
    if (r.every((c) => c === "")) return;
    const asOf = parseUtc(get("as_of_utc"));
    if (asOf === null) { errors.push(`Line ${line}: as_of_utc is not a date (use 2026-10-15 or 2026-10-15T14:30Z, UTC).`); return; }
    if (!get("ticker") || !get("kalshi_event")) { errors.push(`Line ${line}: ticker and kalshi_event are required.`); return; }
    if (unitScale(get("unit")) === null) errors.push(`Line ${line}: unit is not recognised (try COUNT (M), USD (B), % or leave it empty for the strike unit).`);
    out.push({
      id: newId(), ticker: get("ticker").toUpperCase(), eventId: get("kalshi_event").toUpperCase(), metric: get("metric"), asOf,
      estimate: n("estimate"), consensus: n("consensus"), reported: n("reported"), unit: get("unit"), note: get("note"),
      dummy: /^(yes|true|1)$/i.test(get("dummy")),
    });
  });
  return { rows: out, errors };
}

// ── the strike ladder ──

/** One "Above X" market of a ladder with its minute Yes prices (0-1, ascending t). */
export interface Rung { market: ContractSummary; strike: number; pts: Pt[] }

/** Every strike of an event with its minute prices, ascending by strike. Reads the local contract store only. */
export async function loadLadder(markets: ContractSummary[]): Promise<Rung[]> {
  const rungs = await Promise.all(markets.filter((m) => m.strike !== null).map(async (m) => {
    const rows = await loadMinutes(await loadMeta(m.venue, m.id));
    const pts: Pt[] = [];
    for (const r of rows) if (r.p !== null && r.p !== undefined) pts.push({ t: r.t, p: r.p });
    return { market: m, strike: m.strike!, pts };
  }));
  return rungs.sort((a, b) => a.strike - b.strike);
}

/** A rung's last traded Yes price at time t, and how old that trade was. */
export interface RungRead { market: ContractSummary; strike: number; p: number | null; ageSec: number | null }

// ponytail: last trade price, however stale; thin KPI rungs can go days without a trade (ageSec says so).
// Use the bid/ask mid instead if the team decides a quote is a fairer "price at time t".
export function readLadder(rungs: Rung[], t: number): RungRead[] {
  return rungs.map((r) => {
    const pt = lastAtOrBefore(r.pts, t);
    return { market: r.market, strike: r.strike, p: pt?.p ?? null, ageSec: pt ? t - pt.t : null };
  });
}

/** Force "chance of above X" to fall as X rises (pool adjacent violators): thin rungs often contradict each other. */
export function monotone(ps: number[]): number[] {
  const blocks: { v: number; n: number }[] = [];
  for (const p of ps) {
    blocks.push({ v: p, n: 1 });
    while (blocks.length > 1 && blocks[blocks.length - 2].v < blocks[blocks.length - 1].v) {
      const b = blocks.pop()!, a = blocks.pop()!;
      blocks.push({ v: (a.v * a.n + b.v * b.n) / (a.n + b.n), n: a.n + b.n });
    }
  }
  return blocks.flatMap((b) => Array<number>(b.n).fill(b.v));
}

/**
 * The market's middle guess: the strike where the (monotone) chance of "above" crosses 50%, interpolated between
 * the two rungs around it. side = where it lands when the crossing is outside the ladder (value is then the end strike).
 */
export function impliedMedian(reads: RungRead[]): { value: number; side: "inside" | "above-top" | "below-bottom" } | null {
  const rs = reads.filter((r) => r.p !== null);
  if (!rs.length) return null;
  const ps = monotone(rs.map((r) => r.p!));
  if (ps[0] < 0.5) return { value: rs[0].strike, side: "below-bottom" };
  if (ps[ps.length - 1] >= 0.5) return { value: rs[rs.length - 1].strike, side: "above-top" };
  const i = ps.findIndex((p) => p < 0.5); // ps[i-1] >= 0.5 > ps[i]
  const f = (ps[i - 1] - 0.5) / (ps[i - 1] - ps[i]);
  return { value: rs[i - 1].strike + f * (rs[i].strike - rs[i - 1].strike), side: "inside" };
}

/**
 * Chance the reported number lands above `strike` if the estimate is right on average and misses by a normal error
 * with sd = sigmaPct x |estimate|.
 * ponytail: one hand-set error size for every company; swap in the error distribution fitted on MScience's past
 * misses (lib/accuracy.ts already pairs estimates with reported values) once the team picks the method.
 */
export function impliedYes(estimate: number, strike: number, sigmaPct: number): number {
  const sd = Math.abs(estimate) * sigmaPct;
  if (sd === 0) return estimate > strike ? 1 : 0;
  return 0.5 * erfc(-(estimate - strike) / sd / Math.SQRT2);
}

/** Per strike: what the estimate says a Yes share is worth vs what it traded at. cents > 0 = the estimate says Yes is underpriced. */
export interface StrikeEdge extends RungRead { modelP: number; cents: number | null }

export function edgeAt(reads: RungRead[], estimate: number, sigmaPct: number): StrikeEdge[] {
  return reads.map((r) => {
    const modelP = impliedYes(estimate, r.strike, sigmaPct);
    return { ...r, modelP, cents: r.p === null ? null : (modelP - r.p) * 100 };
  });
}

/** From a settled ladder: the reported number is above every strike that resolved Yes and not above the lowest that resolved No. */
export function settledRange(markets: ContractSummary[]): { lo: number | null; hi: number | null } | null {
  const yes = markets.filter((m) => m.outcome === "yes" && m.strike !== null).map((m) => m.strike!);
  const no = markets.filter((m) => m.outcome === "no" && m.strike !== null).map((m) => m.strike!);
  if (!yes.length && !no.length) return null;
  return { lo: yes.length ? Math.max(...yes) : null, hi: no.length ? Math.min(...no) : null };
}

// ── timeline lanes: one per event, oldest first ──

export interface Lane {
  event: EventInfo;
  /** e.g. "Q3 2026 · Tesla total deliveries" */
  label: string;
  /** Trading opened (unix s). */
  start: number;
  /** End of the report day, or the close time when no report date is known (Kalshi's backstop, can be months out). */
  end: number;
  /** 00:00 UTC of the report day; null while the date is unknown. */
  reportDay: number | null;
}

const toSec = (s: string | null | undefined) => { const ms = s ? Date.parse(s) : NaN; return Number.isFinite(ms) ? ms / 1000 : null; };

export function lanesOf(events: EventInfo[]): Lane[] {
  const out: Lane[] = [];
  for (const ev of events) {
    const opens = ev.markets.map((m) => toSec(m.openTime) ?? toSec(m.createdAt) ?? m.firstT).filter((v): v is number => v !== null);
    const closes = ev.markets.map((m) => toSec(m.closeTime) ?? m.lastT).filter((v): v is number => v !== null);
    const rd = ev.markets.find((m) => m.reportDate)?.reportDate ?? null;
    const reportDay = rd ? toSec(`${rd}T00:00:00Z`) : null;
    if (!opens.length) continue;
    const start = Math.min(...opens), end = reportDay !== null ? reportDay + 86400 : closes.length ? Math.max(...closes) : start + 86400;
    const what = ev.title.replace(/\s*\(.*\)\s*$/, "").replace(/\s+(in|during|for)\s+(Q[1-4]|fiscal|20\d\d)\b.*$/i, "").replace(/\?$/, "");
    out.push({ event: ev, label: [periodOf(ev), what].filter(Boolean).join(" · "), start, end, reportDay });
  }
  return out.sort((a, b) => a.start - b.start || a.event.id.localeCompare(b.event.id));
}

// ── dummy estimate: something to drag around before real data is loaded ──

/** Invented numbers anchored on the market so the charts have something sensible to show. Flagged dummy everywhere. */
export function dummyEstimate(lane: Lane, rungs: Rung[], now: number): Estimate {
  const last = Math.min(lane.reportDay ?? now, now);
  const asOf = Math.round(Math.max(lane.start, lane.reportDay !== null ? lane.reportDay - 7 * 86400 : (lane.start + last) / 2) / 60) * 60;
  const mid = impliedMedian(readLadder(rungs, asOf))?.value ?? rungs[Math.floor(rungs.length / 2)]?.strike ?? 0;
  const round = (v: number) => +v.toPrecision(4);
  return {
    id: newId(), ticker: lane.event.markets[0]?.ticker ?? "", eventId: lane.event.id, metric: lane.label.split(" · ").pop() ?? "",
    asOf, estimate: round(mid * 1.02), consensus: round(mid * 0.99), reported: null, // a settled ladder shows its range in the bars instead
    unit: "", note: "DUMMY: invented to try the page, not MScience data", dummy: true,
  };
}
