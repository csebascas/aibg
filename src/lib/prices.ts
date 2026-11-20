// Step 3: the as-of price snapshot. For each strike of a matched event, the last observation AT OR BEFORE time T.
//
// What our store really has (checked in scripts/contract_store.py + fetch_kalshi_contracts.py): per-minute rows with
//   t, p (close of the trade price in that minute, null if no trade), bid, ask (best Yes quote at the end of the minute),
//   vol (contracts traded that minute), oi (open interest). A row exists only for minutes where something happened.
// So, against the outline's price ladder:
//   1. mid of bid/ask when spread <= cap ........ AVAILABLE for Kalshi (not for Polymarket); source "mid"
//   2. close of the last candlestick ............ the same number as 3 here, because p IS the trade close; not a separate source
//   3. last trade price ......................... source "last_trade" (p of the latest row that has one)
// Note estimates.loadLadder() throws bid/ask/vol/oi away (it keeps only t and p), so this module reads the parquet
// itself (loadTicks). We do not keep the quote history of an empty book: a row with no bid/ask can mean "no quotes".

import type { AuditLog, Thresholds } from "./audit";
import { DEFAULT_THRESHOLDS } from "./audit";
import { type Minute, loadMeta, loadMinutes } from "./contracts";
import type { IndexRow } from "./matchIndex";
import type { MsRow } from "./ingest";

export type Tick = Minute; // { t, p, bid?, ask?, vol?, oi? }, ascending t

export type PriceSource = "mid" | "last_trade" | "none";

export interface StrikeObs {
  marketTicker: string; strike: number;
  /** Yes price 0-1; null when nothing had printed or quoted yet. */
  p: number | null; source: PriceSource;
  /** Timestamp of the observation used (unix s), always <= T. */
  obsT: number | null; ageSec: number | null; stale: boolean;
  /** Spread in cents of the quote that was looked at (null when no two-sided quote existed). */
  spreadCents: number | null;
  /** Contracts traded up to and including T, and the last open interest at or before T. */
  volume: number; oi: number | null;
}

export interface Snapshot { T: number; strikes: StrikeObs[]; flags: "LOW_QUALITY"[]; volume: number }

export interface LadderTicks { marketTicker: string; strike: number; ticks: Tick[]; outcome?: "yes" | "no" | null; closeTs?: number | null }

// ── time ──

/** Offset of America/New_York from UTC (minutes, negative) at a UTC instant. Uses the platform tz database, so DST is right. */
function etOffsetMin(ms: number): number {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
    .formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return (Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(ms / 1000) * 1000) / 60000;
}

/** Wall clock time in New York -> unix s. Two passes so the DST edge lands on the right side. */
export function etWallToUnix(date: string, hour: number, minute: number): number {
  const [y, m, d] = date.split("-").map(Number);
  const guess = Date.UTC(y, m - 1, d, hour, minute);
  const t1 = guess - etOffsetMin(guess) * 60000;
  return (guess - etOffsetMin(t1) * 60000) / 1000;
}

/** Outline's date-only rule: last price at or before 23:59 ET on the DAY BEFORE the estimate date. */
export function asOfFor(row: Pick<MsRow, "estimateTs" | "estimateDate" | "dateOnly">): number {
  if (!row.dateOnly && row.estimateTs !== null) return row.estimateTs;
  const prev = new Date(Date.parse(`${row.estimateDate}T00:00:00Z`) - 86400000).toISOString().slice(0, 10);
  return etWallToUnix(prev, 23, 59);
}

// ── leakage ──

/** The hard rule: nothing from after T may enter a snapshot. Throws, so a bug stops the run instead of flattering K. */
export function assertNotAfter(obsT: number, T: number, what: string): void {
  if (obsT > T) throw new Error(`LEAKAGE: ${what} observation at ${obsT} is after the as-of time ${T}.`);
}

// ── snapshot ──

/** Index of the last tick with t <= T (-1 if none). Backward as-of only; never "nearest". */
export function lastIdxAtOrBefore(ticks: Tick[], T: number): number {
  let lo = 0, hi = ticks.length - 1, best = -1;
  while (lo <= hi) { const mid = (lo + hi) >> 1; if (ticks[mid].t <= T) { best = mid; lo = mid + 1; } else hi = mid - 1; }
  return best;
}

export function observe(l: LadderTicks, T: number, th: Thresholds = DEFAULT_THRESHOLDS): StrikeObs {
  const i = lastIdxAtOrBefore(l.ticks, T);
  let vol = 0;
  for (let j = 0; j <= i; j++) vol += l.ticks[j].vol ?? 0;
  let oi: number | null = null, quote: Tick | null = null, trade: Tick | null = null;
  for (let j = i; j >= 0; j--) {
    const x = l.ticks[j];
    if (oi === null && x.oi != null) oi = x.oi;
    if (!quote && x.bid != null && x.ask != null && x.ask >= x.bid) quote = x;
    if (!trade && x.p != null) trade = x;
    if (oi !== null && quote && trade) break;
  }
  const spreadCents = quote ? (quote.ask! - quote.bid!) * 100 : null;
  let used: Tick | null = null, source: PriceSource = "none", p: number | null = null;
  if (quote && spreadCents! <= th.spreadCapCents + 1e-10) { used = quote; source = "mid"; p = (quote.bid! + quote.ask!) / 2; }
  else if (trade) { used = trade; source = "last_trade"; p = trade.p; }
  if (used) assertNotAfter(used.t, T, `${l.marketTicker} ${source}`);
  const ageSec = used ? T - used.t : null;
  return { marketTicker: l.marketTicker, strike: l.strike, p, source, obsT: used?.t ?? null, ageSec, stale: ageSec === null || ageSec > th.staleHours * 3600, spreadCents, volume: vol, oi };
}

/** All strikes of one event at time T, with audit records per strike and a LOW_QUALITY flag when most strikes are stale or empty. */
export function snapshotAt(ladder: LadderTicks[], T: number, audit: AuditLog, ctx: { matchKey: string; eventTicker: string }, th: Thresholds = DEFAULT_THRESHOLDS): Snapshot {
  const strikes = [...ladder].sort((a, b) => a.strike - b.strike).map((l) => observe(l, T, th));
  for (const s of strikes) {
    audit.log({ stage: "prices", matchKey: ctx.matchKey, eventTicker: ctx.eventTicker, action: s.p === null ? "FLAGGED" : "COMPUTED", rule: "asof_price",
      inputs: { market: s.marketTicker, strike: s.strike, as_of: T }, result: { p: s.p, source: s.source, obs_t: s.obsT, age_h: s.ageSec === null ? null : +(s.ageSec / 3600).toFixed(2), stale: s.stale, spread_cents: s.spreadCents, volume: s.volume, oi: s.oi },
      reason: s.p === null ? "No price at or before the as-of time." : `Used ${s.source}${s.stale ? " (stale)" : ""}.` });
  }
  const nStale = strikes.filter((s) => s.stale).length;
  const flags: "LOW_QUALITY"[] = nStale * 2 > strikes.length ? ["LOW_QUALITY"] : [];
  if (flags.length) audit.log({ stage: "prices", matchKey: ctx.matchKey, eventTicker: ctx.eventTicker, action: "FLAGGED", rule: "low_quality", inputs: { stale_hours: th.staleHours }, result: { stale: nStale, of: strikes.length }, reason: "Most strikes have no recent price." });
  return { T, strikes, flags, volume: strikes.reduce((a, s) => a + s.volume, 0) };
}

// ── reading the store (browser, public data only) ──

/** Minute rows of every strike market of an indexed event, with bid/ask/vol/oi kept. Strike comes from each market's own meta. */
export async function loadTicks(ev: IndexRow): Promise<LadderTicks[]> {
  const out = await Promise.all(ev.r2Paths.map(async (path, i) => {
    // r2Paths look like contracts/kalshi/<TICKER>/<id>; the local store is flat (kalshi/<id>/), so the id is the last segment
    const id = path.split("/").pop()!;
    const meta = await loadMeta("kalshi", id);
    const strike = meta.strike ?? ev.strikes[i];
    if (strike == null) return null;
    const closeTs = meta.closeTime ? Date.parse(meta.closeTime) / 1000 : null;
    const ladder: LadderTicks = { marketTicker: id, strike, ticks: await loadMinutes(meta), outcome: meta.outcome, closeTs };
    return ladder;
  }));
  return out.filter((x): x is LadderTicks => x !== null);
}
