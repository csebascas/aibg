// Stage 1 of the Phase 2 methodology: the all-in, rule-based portfolio on M Science's calls, held to settlement.
// Pure functions over numbers (no React, no network). The page passes in each publication with its ladder's
// historical order books; nothing here is stored or sent. See docs/METHODOLOGY.md section 8.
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

export interface StrikeLeg {
  marketTicker: string; strike: number;
  /** Kalshi's settled result for this strike; null when not settled or unknown. */
  outcome: "yes" | "no" | null;
  book: BookFile | null;
}
export interface Publication {
  key: string; display: string; eventTicker: string;
  /** Effective time the estimate is priced at (unix s), the same as the accuracy comparison. */
  T: number; M: number;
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
  /** Which publications of a contract-quarter trade: every one, or only the first / latest. */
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
export type PubStatus = "traded" | "before_history" | "no_book" | "nothing_in_band" | "unsettled";
export interface PubResult {
  pub: Publication; status: PubStatus; legs: LegResult[]; fills: Fill[];
  contracts: number; cost: number; fees: number; payout: number | null; pnl: number | null;
}
export interface Stage1Summary {
  publications: number; traded: number; settled: number;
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
  const empty = (status: PubStatus, legs: LegResult[] = []): PubResult => ({ pub, status, legs, fills: [], contracts: 0, cost: 0, fees: 0, payout: null, pnl: null });
  if (pub.T < BOOK_HISTORY_START) return empty("before_history");

  type Pool = { leg: number; side: "YES" | "NO"; px: number; sz: number };
  const pool: Pool[] = [];
  const legs: LegResult[] = pub.legs.map((leg, i) => {
    const side = sideFor(pub.M, leg.strike);
    const base: LegResult = { marketTicker: leg.marketTicker, strike: leg.strike, side, note: null, bookAgeHours: null, bestAsk: null, contracts: 0, cost: 0, fee: 0, won: null, resultFrom: null, mid: null };
    if (!side) return { ...base, note: "Estimate equals the strike" };
    if (!leg.book) return { ...base, note: "No order book pulled" };
    const at = bookAt(leg.book, pub.T);
    if (!at) return { ...base, note: "No book yet at this time" };
    const age = at.ageSec / 3600;
    if (age > r.maxBookAgeHours) return { ...base, bookAgeHours: age, note: `Book older than ${r.maxBookAgeHours} h` };
    const asks = asksFor(at.book, side);
    const bb = at.book.bidPx[0], ba = at.book.askPx[0];
    if (bb !== undefined && ba !== undefined) base.mid = side === "YES" ? (bb + ba) / 2 : 100 - (bb + ba) / 2;
    const inBand = asks.filter((l) => l.px > r.minPx && l.px < r.maxPx);
    for (const l of inBand) pool.push({ leg: i, side, px: l.px, sz: Math.floor(l.sz) });
    return { ...base, bookAgeHours: age, bestAsk: asks[0]?.px ?? null, note: !asks.length ? "No sellers" : !inBand.length ? `All asks outside ${r.minPx}-${r.maxPx}¢` : null };
  });
  if (legs.every((l) => l.note === "No order book pulled" || l.note === "Estimate equals the strike")) return empty("no_book", legs);

  // Cheapest first = best payout multiple first. Ties: the strike further from the estimate (safer) first.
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
  if (!fills.length) return empty("nothing_in_band", legs);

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

/** Keep every publication, or only the first / latest per contract-quarter. */
export function choosePublications(pubs: Publication[], use: Stage1Rules["use"]): Publication[] {
  if (use === "every") return pubs;
  const by = new Map<string, Publication>();
  for (const p of pubs) {
    const cur = by.get(p.key);
    if (!cur || (use === "first" ? p.T < cur.T : p.T > cur.T)) by.set(p.key, p);
  }
  return [...by.values()];
}

export function runStage1(pubs: Publication[], r: Stage1Rules): { results: PubResult[]; summary: Stage1Summary; curve: CurvePoint[] } {
  const results = choosePublications(pubs, r.use).map((p) => tradePublication(p, r)).sort((a, b) => a.pub.T - b.pub.T);
  const settled = results.filter((x) => x.status === "traded");
  const skipped = { before_history: 0, no_book: 0, nothing_in_band: 0, unsettled: 0 };
  for (const x of results) if (x.status !== "traded") skipped[x.status]++;
  const cost = round2(settled.reduce((s, x) => s + x.cost, 0)), fees = round2(settled.reduce((s, x) => s + x.fees, 0));
  const payout = round2(settled.reduce((s, x) => s + (x.payout ?? 0), 0));
  const contracts = settled.reduce((s, x) => s + x.contracts, 0);
  const pnl = round2(payout - cost - fees);
  const curve: CurvePoint[] = [];
  let cum = 0;
  for (const x of [...settled].sort((a, b) => (a.pub.settleTs ?? a.pub.T) - (b.pub.settleTs ?? b.pub.T))) {
    cum = round2(cum + x.pnl!);
    curve.push({ t: x.pub.settleTs ?? x.pub.T, pnl: x.pnl!, cum, label: x.pub.display });
  }
  return {
    results, curve,
    summary: {
      publications: results.length, traded: results.filter((x) => x.fills.length).length, settled: settled.length, skipped,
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
