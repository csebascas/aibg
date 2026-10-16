import { AS_OF, Source } from "../data/sources";

// The two data priorities from the project brief, scored 0-3 from a source's
// fields so the ranking is transparent and changes when the data changes.

/** Priority 1: contract price at a given time. */
export function priceScore(s: Source): number {
  const g = s.price.seconds;
  if (g === null) return s.trades ? 1 : 0; // must derive from last trade
  if (g <= 60) return 3; // 1-min or finer
  if (g <= 3600) return 2; // hourly
  return 1;
}

/** Priority 2: order flow / buy-sell spreads. One point each. */
export function flowScore(s: Source): number {
  let n = 0;
  if (s.trades) n += 1; // order flow from the trade tape
  if (s.topOfBook === "minute" || s.topOfBook === "sub-minute") n += 1;
  else if (s.topOfBook === "hourly") n += 0.5;
  if (s.depth === "full-L2") n += 1;
  else if (s.depth === "hourly-L2") n += 0.5;
  return n;
}

export const SCORE_RUBRIC = {
  price: "3 = 1-min or finer, 2 = hourly, 1 = derive from last trade, 0 = none",
  flow: "+1 trade tape, +1 historical bid/ask at minute level (½ if hourly), +1 historical full depth (½ if hourly)",
};

const DAY = 86_400_000;

export function historyMonths(s: Source): number | null {
  if (!s.historyStart) return null;
  const end = s.historyEnd ? Date.parse(s.historyEnd) : Date.parse(AS_OF);
  return Math.max(0, (end - Date.parse(s.historyStart)) / (DAY * 30.44));
}

/** Approximate US earnings seasons: reports cluster ~10 Jan-Feb, Apr-May, Jul-Aug, Oct-Nov. */
export interface Season {
  label: string;
  start: string;
  end: string;
}

export function earningsSeasons(fromYear = 2021, asOf = AS_OF): Season[] {
  const out: Season[] = [];
  const windows: [string, string, string][] = [
    ["Q4", "01-10", "02-28"],
    ["Q1", "04-10", "05-31"],
    ["Q2", "07-10", "08-31"],
    ["Q3", "10-10", "11-30"],
  ];
  const lastYear = Number(asOf.slice(0, 4));
  for (let y = fromYear; y <= lastYear; y++) {
    for (const [q, a, b] of windows) {
      const start = `${y}-${a}`;
      if (start > asOf) continue;
      // Jan-Feb reports cover the previous calendar year's Q4.
      const fy = q === "Q4" ? y - 1 : y;
      out.push({ label: `${q} ${fy}`, start, end: `${y}-${b}` });
    }
  }
  return out;
}

/** Seasons that start on or after the source's history start and before its end. */
export function seasonsCovered(s: Source): number | null {
  if (!s.historyStart) return null;
  const end = s.historyEnd ?? AS_OF;
  return earningsSeasons().filter((x) => x.start >= s.historyStart! && x.start <= end).length;
}
