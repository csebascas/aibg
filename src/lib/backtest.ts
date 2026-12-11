// Stage 1 of the Phase 2 methodology: the all-in, rule-based portfolio on M Science's calls, held to settlement.
// Pure functions over numbers (no React, no network). The page passes in each publication with its ladder's
// historical order books; nothing here is stored or sent. See docs/METHODOLOGY.md section 7c.
//
// The rules (Phase 2 deck, slides 4-5, and the Nov 24 meeting):
//   1. For every strike "above X?": M Science above X -> buy YES; below X -> buy NO; equal -> skip.
//   2. Use the order book at the publication time (newest snapshot at or before it, never later).
//   3. Walk the asks of every aligned strike together, cheapest first (= best payout multiple first),
//      until the budget for this publication runs out.
//   4. Never buy a level priced at or below MIN or at or above MAX cents (agreed starting band 10-90).
//   5. Pay Kalshi's taker fee on every fill. Hold everything to settlement.
// The deck's 2-sigma hard stop is not used: its sigma is still "to finalize". The price band replaces it for now.

import { asksFor, bookAt, BOOK_HISTORY_START, type BookFile } from "./books";
import { LEAD_TIME_WINDOWS, leadTimeLabel } from "./mkTests";

export interface StrikeLeg {
  marketTicker: string; strike: number;
  /** Kalshi's settled result for this strike; null when not settled or unknown. */
  outcome: "yes" | "no" | null;
  book: BookFile | null;
}
export interface Publication {
  line: number; key: string; display: string; eventTicker: string; date: string;
  /** Published time (unix s). The accuracy comparison's synthetic as-of time is never used here. */
  T: number | null; sourceTimeReliable: boolean; M: number;
  /** True when the source gave only a date and T is the assumed time 11:59 p.m. New York time that day. */
  timeAssumed?: boolean;
  /** Public report day begins at 00:00 UTC. */
  reportTs: number | null;
  strikeType: "ABOVE" | "RANGE";
  /** Reported number, used only when Kalshi's own result is missing. */
  A: number | null;
  settleTs: number | null;
  legs: StrikeLeg[];
}
export interface Stage1Rules {
  /** Dollars spent per publication ("all available capital" for that release). */
  budget: number;
  /** Price band in cents of the side bought: levels at or below minPx or at or above maxPx are skipped. */
  minPx: number; maxPx: number;
  /** Kalshi taker fee multiplier: fee = ceil(rate x contracts x P x (1 - P)) to the cent. */
  feeRate: number;
  /** A book older than this at the publication time is treated as missing. */
  maxBookAgeHours: number;
  /** Which eligible publications of a contract-quarter to simulate. */
  use: "every" | "first" | "latest";
}
export const DEFAULT_RULES: Stage1Rules = { budget: 1000, minPx: 10, maxPx: 90, feeRate: 0.07, maxBookAgeHours: 24, use: "every" };

export interface Fill { marketTicker: string; strike: number; side: "YES" | "NO"; px: number; qty: number; cost: number; fee: number }
export interface LegResult {
  marketTicker: string; strike: number; side: "YES" | "NO" | null;
  /** Why nothing was bought on this strike, if nothing was. */
  note: string | null;
  bookAgeHours: number | null; bestAsk: number | null;
  contracts: number; cost: number; fee: number;
  won: boolean | null; resultFrom: "kalshi" | "reported" | null;
  /** Midpoint of best bid and best ask at the decision snapshot, in cents of the chosen side (NO = 100 - YES mid). Null if either side of the book is empty. */
  mid: number | null;
}
type IneligibleStatus = "date_only" | "unreliable_time" | "report_day_reached" | "unsupported_ladder" | "before_history";
export type PubStatus = IneligibleStatus | "not_selected" | "traded" | "no_book" | "no_aligned_strikes" | "nothing_in_band" | "no_fill" | "unsettled";
export const PUB_STATUS_LABEL: Record<PubStatus, string> = {
  date_only: "Publication date without a clock time",
  unreliable_time: "Unverified publication time",
  report_day_reached: "On or after the public report day (UTC)",
  unsupported_ladder: "Ladder uses a rule other than “above”",
  before_history: "Before order-book history began (Jan 8, 2026)",
  not_selected: "Outside the selected publication timing",
  no_book: "No fresh order-book snapshot for an aligned strike",
  no_aligned_strikes: "No strike with an aligned side",
  nothing_in_band: "No available whole contracts inside the price band",
  no_fill: "Budget too small for an available contract plus fee",
  unsettled: "Simulated fills with outcomes still unknown",
  traded: "Resolved simulated trade",
};
export interface PubResult {
  pub: Publication; status: PubStatus; legs: LegResult[]; fills: Fill[];
  contracts: number; cost: number; fees: number; payout: number | null; pnl: number | null;
}
export interface Stage1Summary {
  /** Linked publications, publications eligible by timing and ladder, then publications selected by mode. */
  publications: number; eligible: number; selected: number;
  /** Publications with simulated fills and publications with an outcome for every fill. */
  traded: number; settled: number;
  /** Selected publications whose time is the assumed end of their date (date-only source). */
  assumedTime: number;
  skipped: Record<Exclude<PubStatus, "traded">, number>;
  cost: number; fees: number; payout: number; pnl: number;
  /** pnl / (cost + fees) over settled trades. */
  roi: number | null;
  profitable: number; losing: number;
  /** Share of contracts bought that paid $1. */
  contractHitRate: number | null;
}
export interface CurvePoint { t: number; pnl: number; cum: number; label: string }

const round2 = (x: number) => Math.round(x * 100) / 100;

export function publicationSkipReason(p: Publication): IneligibleStatus | null {
  if (p.T === null) return "date_only";
  if ((!p.sourceTimeReliable && !p.timeAssumed) || !Number.isFinite(p.T)) return "unreliable_time";
  if (p.reportTs !== null && p.T >= p.reportTs) return "report_day_reached";
  if (p.strikeType !== "ABOVE") return "unsupported_ladder";
  if (p.T < BOOK_HISTORY_START) return "before_history";
  return null;
}

function emptyResult(pub: Publication, status: PubStatus, legs: LegResult[] = []): PubResult {
  return { pub, status, legs, fills: [], contracts: 0, cost: 0, fees: 0, payout: null, pnl: null };
}

/** Kalshi taker fee in dollars for one fill: 7% x contracts x P x (1 - P), rounded UP to the next cent. */
export function kalshiFee(qty: number, pxCents: number, rate: number): number {
  const p = pxCents / 100;
  return Math.ceil(rate * qty * p * (1 - p) * 100 - 1e-9) / 100;
}

/** Which side M Science's estimate says to buy on an "above X?" strike. */
export const sideFor = (M: number, strike: number): "YES" | "NO" | null => (M > strike ? "YES" : M < strike ? "NO" : null);

/** Did this strike pay YES? Kalshi's own result first; else the reported number (above X = YES). */
function resultOf(leg: StrikeLeg, A: number | null): { yes: boolean | null; from: LegResult["resultFrom"] } {
  if (leg.outcome) return { yes: leg.outcome === "yes", from: "kalshi" };
  if (A !== null) return { yes: A > leg.strike, from: "reported" };
  return { yes: null, from: null };
}

/** Stage 1 for one publication. */
export function tradePublication(pub: Publication, r: Stage1Rules): PubResult {
  const skip = publicationSkipReason(pub);
  if (skip) return emptyResult(pub, skip);
  const T = pub.T!;

  type Pool = { leg: number; side: "YES" | "NO"; px: number; sz: number };
  const pool: Pool[] = [];
  const legs: LegResult[] = pub.legs.map((leg, i) => {
    const side = sideFor(pub.M, leg.strike);
    const base: LegResult = { marketTicker: leg.marketTicker, strike: leg.strike, side, note: null, bookAgeHours: null, bestAsk: null, contracts: 0, cost: 0, fee: 0, won: null, resultFrom: null, mid: null };
    if (!side) return { ...base, note: "Estimate equals the strike" };
    if (!leg.book) return { ...base, note: "No order book pulled" };
    const at = bookAt(leg.book, T);
    if (!at) return { ...base, note: "No book yet at this time" };
    const age = at.ageSec / 3600;
    if (age > r.maxBookAgeHours) return { ...base, bookAgeHours: age, note: `Book older than ${r.maxBookAgeHours} h` };
    const asks = asksFor(at.book, side);
    const bb = at.book.bidPx[0], ba = at.book.askPx[0];
    if (bb !== undefined && ba !== undefined) base.mid = side === "YES" ? (bb + ba) / 2 : 100 - (bb + ba) / 2;
    const inBand = asks.filter((l) => l.px > r.minPx && l.px < r.maxPx && l.sz >= 1);
    for (const l of inBand) pool.push({ leg: i, side, px: l.px, sz: Math.floor(l.sz) });
    return { ...base, bookAgeHours: age, bestAsk: asks[0]?.px ?? null, note: !asks.length ? "No sellers" : !inBand.length ? `No whole contracts inside ${r.minPx}–${r.maxPx}¢` : null };
  });
  if (legs.length && legs.every((l) => !l.side)) return emptyResult(pub, "no_aligned_strikes", legs);
  if (legs.every((l) => !l.side || l.bookAgeHours === null || l.bookAgeHours > r.maxBookAgeHours)) return emptyResult(pub, "no_book", legs);
  if (!pool.length) return emptyResult(pub, "nothing_in_band", legs);

  // Cheapest first. At a tied price, prefer the strike further from the estimate.
  pool.sort((a, b) => a.px - b.px || Math.abs(pub.legs[b.leg].strike - pub.M) - Math.abs(pub.legs[a.leg].strike - pub.M));
  let left = r.budget;
  const fills: Fill[] = [];
  for (const lv of pool) {
    if (left <= 0) break;
    const unit = lv.px / 100 + r.feeRate * (lv.px / 100) * (1 - lv.px / 100);
    let qty = Math.min(lv.sz, Math.floor(left / unit));
    while (qty > 0 && qty * lv.px / 100 + kalshiFee(qty, lv.px, r.feeRate) > left + 1e-9) qty--;
    if (qty <= 0) continue;
    const cost = round2(qty * lv.px / 100), fee = kalshiFee(qty, lv.px, r.feeRate);
    left -= cost + fee;
    const leg = pub.legs[lv.leg];
    fills.push({ marketTicker: leg.marketTicker, strike: leg.strike, side: lv.side, px: lv.px, qty, cost, fee });
    const lr = legs[lv.leg];
    lr.contracts += qty; lr.cost = round2(lr.cost + cost); lr.fee = round2(lr.fee + fee);
  }
  if (!fills.length) return emptyResult(pub, "no_fill", legs);

  let payout = 0, unsettled = false;
  legs.forEach((lr, i) => {
    if (!lr.contracts || !lr.side) return;
    const res = resultOf(pub.legs[i], pub.A);
    lr.resultFrom = res.from;
    if (res.yes === null) { unsettled = true; return; }
    lr.won = (lr.side === "YES") === res.yes;
    if (lr.won) payout += lr.contracts;
  });
  const cost = round2(fills.reduce((s, f) => s + f.cost, 0)), fees = round2(fills.reduce((s, f) => s + f.fee, 0));
  const contracts = fills.reduce((s, f) => s + f.qty, 0);
  if (unsettled) return { pub, status: "unsettled", legs, fills, contracts, cost, fees, payout: null, pnl: null };
  return { pub, status: "traded", legs, fills, contracts, cost, fees, payout, pnl: round2(payout - cost - fees) };
}

/** Keep every eligible publication, or only the first / latest eligible one per contract-quarter. */
export function choosePublications(pubs: Publication[], use: Stage1Rules["use"]): Publication[] {
  const eligible = pubs.filter((p): p is Publication & { T: number } => publicationSkipReason(p) === null);
  if (use === "every") return eligible;
  const by = new Map<string, (typeof eligible)[number]>();
  for (const p of eligible) {
    const cur = by.get(p.key);
    if (!cur || (use === "first" ? p.T < cur.T : p.T > cur.T)) by.set(p.key, p);
  }
  return [...by.values()];
}

export function runStage1(pubs: Publication[], r: Stage1Rules): { results: PubResult[]; summary: Stage1Summary; curve: CurvePoint[] } {
  const selected = new Set(choosePublications(pubs, r.use));
  const results = pubs.map((p) => selected.has(p) ? tradePublication(p, r) : emptyResult(p, publicationSkipReason(p) ?? "not_selected"))
    .sort((a, b) => a.pub.date.localeCompare(b.pub.date) || (a.pub.T ?? 0) - (b.pub.T ?? 0) || a.pub.line - b.pub.line);
  const settled = results.filter((x) => x.status === "traded");
  const skipped = {
    date_only: 0, unreliable_time: 0, report_day_reached: 0, unsupported_ladder: 0, before_history: 0, not_selected: 0,
    no_book: 0, no_aligned_strikes: 0, nothing_in_band: 0, no_fill: 0, unsettled: 0,
  };
  for (const x of results) if (x.status !== "traded") skipped[x.status]++;
  const cost = round2(settled.reduce((s, x) => s + x.cost, 0)), fees = round2(settled.reduce((s, x) => s + x.fees, 0));
  const payout = round2(settled.reduce((s, x) => s + (x.payout ?? 0), 0));
  const contracts = settled.reduce((s, x) => s + x.contracts, 0);
  const pnl = round2(payout - cost - fees);
  const curve: CurvePoint[] = [];
  let cum = 0;
  const dated = settled.filter((x) => x.pub.settleTs !== null).sort((a, b) => a.pub.settleTs! - b.pub.settleTs!);
  for (const x of dated) {
    cum = round2(cum + x.pnl!);
    curve.push({ t: x.pub.settleTs!, pnl: x.pnl!, cum, label: x.pub.display });
  }
  return {
    results, curve,
    summary: {
      publications: results.length, eligible: selected.size + skipped.not_selected, selected: selected.size,
      traded: settled.length + skipped.unsettled, settled: settled.length, skipped,
      assumedTime: [...selected].filter((p) => p.timeAssumed).length,
      cost, fees, payout, pnl, roi: cost + fees > 0 ? pnl / (cost + fees) : null,
      profitable: settled.filter((x) => x.pnl! > 0).length, losing: settled.filter((x) => x.pnl! < 0).length,
      contractHitRate: contracts ? settled.reduce((s, x) => s + x.legs.reduce((a, l) => a + (l.won ? l.contracts : 0), 0), 0) / contracts : null,
    },
  };
}

export interface EdgeStats { n: number; avgEdge: number | null; avgMid: number | null }
export interface ValueAtDecision extends EdgeStats {
  medianEdge: number | null; positiveShare: number | null;
  /** Decisions dropped because the snapshot had no bid or no ask (no midpoint). */
  noMid: number;
  yes: EdgeStats; no: EdgeStats;
  /** Net profit per contract actually bought (after fills and fees), in cents: the contrast to avgEdge. */
  capturedPerContract: number | null;
}

/**
 * Value at decision time. A decision = a strike leg where the rules would act: a side is chosen, a fresh book exists and
 * has an ask inside the price band (note === null), and the strike's result is known. Counted once each, whether or not
 * the budget reached it. Edge = resolved (100 or 0 cents) - midpoint of the chosen side, in cents per $1 contract.
 */
export function valueAtDecision(results: PubResult[]): ValueAtDecision {
  const rows: { side: "YES" | "NO"; mid: number; edge: number }[] = [];
  let noMid = 0;
  for (const x of results) x.legs.forEach((l, i) => {
    if (l.note !== null || !l.side) return;
    const res = resultOf(x.pub.legs[i], x.pub.A);
    if (res.yes === null) return;
    if (l.mid === null) { noMid++; return; }
    rows.push({ side: l.side, mid: l.mid, edge: ((l.side === "YES") === res.yes ? 100 : 0) - l.mid });
  });
  const avg = (a: number[]) => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : null);
  const stats = (r: typeof rows): EdgeStats => ({ n: r.length, avgEdge: avg(r.map((v) => v.edge)), avgMid: avg(r.map((v) => v.mid)) });
  const e = rows.map((v) => v.edge).sort((a, b) => a - b), h = e.length >> 1;
  const traded = results.filter((x) => x.status === "traded");
  const contracts = traded.reduce((s, x) => s + x.contracts, 0);
  return {
    ...stats(rows), noMid,
    medianEdge: e.length ? (e.length % 2 ? e[h] : (e[h - 1] + e[h]) / 2) : null,
    positiveShare: e.length ? e.filter((v) => v > 0).length / e.length : null,
    yes: stats(rows.filter((v) => v.side === "YES")), no: stats(rows.filter((v) => v.side === "NO")),
    capturedPerContract: contracts ? (traded.reduce((s, x) => s + x.pnl!, 0) / contracts) * 100 : null,
  };
}

/** Settled trades of one group: how many, how many made money, total profit and return on money spent. */
export interface GroupPnl { id: string; label: string; sub?: string; trades: number; profitable: number; pnl: number; spent: number; roi: number | null; quarters: number }

function groupPnl(id: string, label: string, rows: PubResult[], sub?: string): GroupPnl {
  const spent = round2(rows.reduce((a, x) => a + x.cost + x.fees, 0)), pnl = round2(rows.reduce((a, x) => a + (x.pnl ?? 0), 0));
  return { id, label, sub, trades: rows.length, profitable: rows.filter((x) => x.pnl! > 0).length, pnl, spent, roi: spent > 0 ? pnl / spent : null, quarters: new Set(rows.map((x) => x.pub.key)).size };
}

/**
 * Settled trades split the same two ways as the accuracy results.
 * Timing: elapsed days from the trade time to 00:00 UTC on the report day, in the accuracy windows (mkTests).
 * Volume: quarters ranked by their average cumulative ladder volume at the estimate times (the accuracy pipeline's
 * number, passed in by match key), cut into equal thirds of the quarters that traded. Every trade of a quarter
 * falls in that quarter's third.
 */
export function backtestBreakdowns(results: PubResult[], volumeByKey: ReadonlyMap<string, number>) {
  const settled = results.filter((x) => x.status === "traded");
  const timing = LEAD_TIME_WINDOWS.map((w) => groupPnl(w.label, `${w.label} days before`, settled.filter((x) =>
    x.pub.T !== null && x.pub.reportTs !== null && leadTimeLabel((x.pub.reportTs - x.pub.T) / 86400) === w.label)));
  const keys = [...new Set(settled.map((x) => x.pub.key))].filter((k) => volumeByKey.has(k))
    .sort((a, b) => volumeByKey.get(a)! - volumeByKey.get(b)! || a.localeCompare(b));
  const n = keys.length, cuts = [0, Math.round(n / 3), Math.round((2 * n) / 3), n];
  const names = ["Lower third", "Middle third", "Upper third"];
  const volume = names.map((label, i) => {
    const ks = keys.slice(cuts[i], cuts[i + 1]), set = new Set(ks);
    const range = ks.length ? [volumeByKey.get(ks[0])!, volumeByKey.get(ks.at(-1)!)!] as const : null;
    return { ...groupPnl(["low", "mid", "high"][i], label, settled.filter((x) => set.has(x.pub.key))), range };
  });
  return { timing, volume, noVolume: settled.filter((x) => !volumeByKey.has(x.pub.key)).length };
}
