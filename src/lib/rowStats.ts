// Per-report statistics from one market's minute-by-minute Yes-price series.
// Everything here is plain arithmetic on public market prices (no client data).

export interface Pt { t: number; p: number }

export const HORIZONS = [168, 72, 24, 6] as const;

export interface HorizonRead {
  hours: number;
  /** Last observed Yes price at or before (report day start - hours); null if the market had no print yet. */
  price: number | null;
  /** How stale that price is, in minutes (a quiet market can hold an old price for hours). */
  ageMin: number | null;
}

export interface RowStats {
  reads: HorizonRead[];
  /** Percentage-point change between the 168h and 24h readings. */
  drift168to24: number | null;
  /** Lowest / highest price in the 7 days before the report day. */
  range7d: [number, number] | null;
  /** Share of minutes in the 7 days before the report day that have a price print (illiquid markets are sparse). */
  coverage7d: number;
  /** Std. dev. of hourly price changes (percentage points) in the 7 days before: how jumpy the market is. */
  hourlySd: number | null;
}

/** Binary search: last point with t <= ts. */
export function lastAtOrBefore(pts: Pt[], ts: number): Pt | null {
  let lo = 0, hi = pts.length - 1, best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (pts[mid].t <= ts) { best = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return best >= 0 ? pts[best] : null;
}

export function rowStats(pts: Pt[], reportDayStart: number): RowStats {
  const reads: HorizonRead[] = HORIZONS.map((h) => {
    const ts = reportDayStart - h * 3600;
    const pt = lastAtOrBefore(pts, ts);
    return { hours: h, price: pt ? pt.p : null, ageMin: pt ? Math.round((ts - pt.t) / 60) : null };
  });
  const p168 = reads[0].price, p24 = reads[2].price;
  const week = pts.filter((p) => p.t >= reportDayStart - 7 * 86400 && p.t < reportDayStart);
  const range7d: [number, number] | null = week.length ? [Math.min(...week.map((p) => p.p)), Math.max(...week.map((p) => p.p))] : null;
  const distinctMinutes = new Set(week.map((p) => Math.floor(p.t / 60))).size;
  // hourly series (last price in each hour) -> sd of consecutive changes
  const hourly: number[] = [];
  for (let h = 7 * 24; h >= 1; h--) {
    const pt = lastAtOrBefore(pts, reportDayStart - h * 3600);
    if (pt) hourly.push(pt.p);
  }
  const diffs = hourly.slice(1).map((v, i) => (v - hourly[i]) * 100);
  const md = diffs.length ? diffs.reduce((s, v) => s + v, 0) / diffs.length : 0;
  const hourlySd = diffs.length > 2 ? Math.sqrt(diffs.reduce((s, v) => s + (v - md) ** 2, 0) / (diffs.length - 1)) : null;
  return {
    reads,
    drift168to24: p168 !== null && p24 !== null ? (p24 - p168) * 100 : null,
    range7d,
    coverage7d: distinctMinutes / (7 * 24 * 60),
    hourlySd,
  };
}

/** How well a stated probability p matched what happened (y = 1 beat, 0 miss). */
export function scoreOne(p: number, y: 0 | 1) {
  const c = Math.min(0.999, Math.max(0.001, p));
  return {
    error: p - y,
    /** Brier contribution: squared miss. 0 = perfect, 0.25 = a 50/50 shrug, 1 = confidently wrong. */
    brier: (p - y) ** 2,
    /** Log loss: -ln(probability given to what happened). Punishes confident misses much harder than Brier. */
    logLoss: -Math.log(y ? c : 1 - c),
    leanedRight: y ? p > 0.5 : p < 0.5,
  };
}

export const logit = (p: number) => { const c = Math.min(0.995, Math.max(0.005, p)); return Math.log(c / (1 - c)); };
