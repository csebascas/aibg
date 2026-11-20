import { DEFAULT_THRESHOLDS } from "./audit";
import type { MsRow } from "./ingest";
import { leadTimeLabel } from "./mkTests";
import type { PipelineRow } from "./pipeline";
import { etWallToUnix, lastIdxAtOrBefore, type LadderTicks, type Tick } from "./prices";
import type { Matched } from "./select";
import { PERIOD_INDEX, PERIODS } from "./strategy";

export type ReplaySignal = "mscience" | "consensus" | "agreement";
type Side = "yes" | "no";

interface ReplayEntry {
  marketTicker: string;
  strike: number;
  bid: number;
  ask: number;
  quoteTs: number;
  volumeAtDecision: number;
  outcome: Side;
}
export type ReplayObservation = { entry: ReplayEntry } | { reason: string };
const DAY = 86400;
// The contract store records YES quotes to four decimal places in dollars.
const PRICE_SCALE = 10_000;
const MAX_SPREAD = DEFAULT_THRESHOLDS.spreadCapCents / 100;
const MAX_AGE = DEFAULT_THRESHOLDS.staleHours * 3600;
/** A date-only forecast is usable after its entire New York publication day has elapsed. */
export function replayDecisionTime(row: MsRow): number {
  if (!row.dateOnly) return row.estimateTs ?? NaN;
  const tomorrow = new Date(Date.parse(row.estimateDate + "T00:00:00Z") + DAY * 1000);
  return etWallToUnix(tomorrow.toISOString().slice(0, 10), 0, 0);
}

function twoSided(tick: Tick): tick is Tick & { bid: number; ask: number } {
  return tick.bid != null && tick.ask != null && tick.bid > 0 && tick.ask < 1 &&
    tick.ask >= tick.bid && tick.ask - tick.bid <= MAX_SPREAD + 1e-12;
}

/** Choose the strike using only public candles that had ended by the decision.
 * Then observe the first qualifying quote on that same strike after the decision.
 * A final outcome is read only after both the strike and entry have been fixed. */
export function replayObservation({ row, event }: Matched, ladder: LadderTicks[]): ReplayObservation {
  const T = replayDecisionTime(row);
  if (!Number.isFinite(T)) return { reason: "Publication date unavailable" };
  if (event.reportTs == null || T >= event.reportTs) return { reason: "Pre-report timing unavailable" };
  if (event.strikeType !== "ABOVE") return { reason: "Unsupported contract threshold" };

  let selected: { market: LadderTicks; index: number; distance: number } | null = null;
  for (const market of ladder) {
    if (!Number.isFinite(market.strike) || (market.closeTs != null && T >= market.closeTs)) continue;
    const index = lastIdxAtOrBefore(market.ticks, T);
    const tick = market.ticks[index];
    if (!tick || T - tick.t > MAX_AGE || !twoSided(tick)) continue;
    const distance = Math.abs(Math.round(tick.bid * PRICE_SCALE) + Math.round(tick.ask * PRICE_SCALE) - PRICE_SCALE);
    if (!selected || distance < selected.distance ||
       (distance === selected.distance && market.marketTicker < selected.market.marketTicker)) {
      selected = { market, index, distance };
    }
  }
  if (!selected) return { reason: "No fresh two-sided quote at decision" };
  const { market, index } = selected;
  const cutoff = Math.min(event.reportTs, event.closeTs ?? Infinity, event.settlementTs ?? Infinity, market.closeTs ?? Infinity);
  for (let i = index + 1; i < market.ticks.length; i++) {
    const tick = market.ticks[i];
    if (tick.t > T + DAY || tick.t >= cutoff) break;
    if (!twoSided(tick)) continue;
    if (market.outcome !== "yes" && market.outcome !== "no") return { reason: "Official strike settlement unavailable" };
    let volumeAtDecision = 0;
    // Compensated addition preserves whole-contract boundaries when hundreds of
    // fractional minute volumes are summed (100 × 0.2 is exactly 20).
    let correction = 0;
    for (let j = 0; j <= index; j++) {
      const adjusted = (market.ticks[j].vol ?? 0) - correction;
      const sum = volumeAtDecision + adjusted;
      correction = (sum - volumeAtDecision) - adjusted;
      volumeAtDecision = sum;
    }
    return { entry: { marketTicker: market.marketTicker, strike: market.strike, quoteTs: tick.t,
      bid: tick.bid, ask: tick.ask, volumeAtDecision, outcome: market.outcome } };
  }
  return { reason: "No qualifying entry quote within 24 hours before report and close" };
}

export interface ReplayTotals {
  trades: number;
  contracts: number;
  costDollars: number;
  payoutDollars: number;
  grossPnlDollars: number;
}
const emptyTotals = (): ReplayTotals => ({ trades: 0, contracts: 0, costDollars: 0, payoutDollars: 0, grossPnlDollars: 0 });

function forecastSide(value: number | null, strike: number): Side | null {
  if (value == null || !Number.isFinite(value) || value === strike) return null;
  return value > strike ? "yes" : "no";
}

/** Three independent hold-to-settlement experiments. Budget is per event, per strategy;
 * participation is a fraction of the selected strike's volume through decision time. */
export function buildTradeReplay(rows: readonly PipelineRow[], budgetDollars: number, participation: number) {
  const periods = PERIODS.map((p) => ({
    ...p, opportunities: 0, delayedDecisions: 0,
    strategies: { mscience: emptyTotals(), consensus: emptyTotals(), agreement: emptyTotals() },
  }));
  const exclusions: Record<string, number> = {};
  const exclude = (reason: string) => { exclusions[reason] = (exclusions[reason] ?? 0) + 1; };
  const first = new Map<string, { row: PipelineRow; time: number; period: number; ambiguousKey: boolean; ambiguousM: boolean; ambiguousC: boolean }>();
  for (const row of rows) {
    const { row: forecast, event } = row;
    if (!forecast || !event || event.reportTs == null || !["unreported", "scored", "k_failed"].includes(row.status)) continue;
    const time = replayDecisionTime(forecast);
    const label = leadTimeLabel((event.reportTs - time) / DAY);
    if (!label) continue;
    const period = PERIOD_INDEX[label];
    const key = JSON.stringify([event.eventTicker, period]);
    const previous = first.get(key);
    if (!previous || time < previous.time) first.set(key, { row, time, period, ambiguousKey: false, ambiguousM: false, ambiguousC: false });
    else if (time === previous.time) {
      previous.ambiguousKey ||= row.key !== previous.row.key;
      previous.ambiguousM ||= forecast.M !== previous.row.row?.M;
      previous.ambiguousC ||= forecast.C !== previous.row.row?.C;
    }
  }

  for (const { row, period, ambiguousKey, ambiguousM, ambiguousC } of first.values()) {
    const result = periods[period];
    result.opportunities++;
    if (row.row?.dateOnly) result.delayedDecisions++;
    if (ambiguousKey || (ambiguousM && ambiguousC)) { exclude("Conflicting forecasts at first publication"); continue; }
    const forecast = row.row!;
    const observation = row.replay;
    if (!observation || "reason" in observation) { exclude(observation?.reason ?? "Strike history unavailable"); continue; }
    const entry = observation.entry;
    const volumeCap = Math.floor(entry.volumeAtDecision * participation);
    if (!Number.isFinite(volumeCap) || volumeCap <= 0 || participation > 1) { exclude("Strike volume cap below one contract"); continue; }
    const m = ambiguousM ? null : forecastSide(forecast.M, entry.strike);
    const c = ambiguousC ? null : forecastSide(forecast.C, entry.strike);
    const sides: Record<ReplaySignal, Side | null> = { mscience: m, consensus: c, agreement: m === c ? m : null };
    let anySignal = false;
    let traded = false;
    for (const signal of Object.keys(sides) as ReplaySignal[]) {
      const side = sides[signal];
      if (!side) continue;
      anySignal = true;
      const priceUnits = side === "yes" ? Math.round(entry.ask * PRICE_SCALE) : PRICE_SCALE - Math.round(entry.bid * PRICE_SCALE);
      const qty = Math.min(volumeCap, Math.floor(budgetDollars * PRICE_SCALE / priceUnits));
      if (!Number.isFinite(qty) || qty <= 0) continue;
      const cost = qty * priceUnits / PRICE_SCALE;
      const payout = side === entry.outcome ? qty : 0;
      const totals = result.strategies[signal];
      totals.trades++;
      totals.contracts += qty;
      totals.costDollars += cost;
      totals.payoutDollars += payout;
      totals.grossPnlDollars += payout - cost;
      traded = true;
    }
    if (!traded) exclude(anySignal ? "Budget below one contract" : "No directional forecast");
  }
  return { periods, exclusions };
}
