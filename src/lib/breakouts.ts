import { aggregateContracts, directionTest, leadTimeLabel, LEAD_TIME_WINDOWS, type Direction, type Resid } from "./mkTests";

export type Obs = Resid & { volume: number };
export type SideOfK = Pick<Direction, "n" | "hits" | "rate" | "p">;

export interface Summary {
  n: number;
  mCloser: number | null;
  mErr: number | null;
  kErr: number | null;
  side: SideOfK;
}

const mean = (v: number[]) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : null);

export function summarize(rows: Resid[]): Summary {
  return {
    n: rows.length,
    mCloser: rows.length ? rows.filter((r) => r.mMinusK < 0).length / rows.length : null,
    mErr: mean(rows.map((r) => r.absErrM)),
    kErr: mean(rows.map((r) => r.absErrK)),
    side: directionTest(rows.map((r) => r.sgnM), rows.map((r) => r.sgnA)),
  };
}

export const perQuarter = aggregateContracts;

export function byPeriod(rows: Obs[]) {
  return LEAD_TIME_WINDOWS.map((window) => {
    const inP = rows.filter((r) => r.daysBeforeReport !== null && leadTimeLabel(r.daysBeforeReport) === window.label);
    const period = { id: window.label, label: `${window.label} days before` };
    return { period, quarters: summarize(perQuarter(inP)) };
  });
}

/** Equal-sized groups by average cumulative ladder volume over the quarter's paired publications. */
export function byVolume(rows: Obs[]) {
  const volume = new Map<string, { total: number; n: number }>();
  for (const row of rows) {
    const v = volume.get(row.matchKey) ?? { total: 0, n: 0 };
    v.total += row.volume;
    v.n++;
    volume.set(row.matchKey, v);
  }
  const q = perQuarter(rows).map((row) => {
    const v = volume.get(row.matchKey)!;
    return { ...row, volume: v.total / v.n };
  }).sort((a, b) => a.volume - b.volume || a.matchKey.localeCompare(b.matchKey));
  const n = q.length;
  const groups = [
    { id: "low", label: "Lower third", rows: q.slice(0, Math.round(n / 3)) },
    { id: "mid", label: "Middle third", rows: q.slice(Math.round(n / 3), Math.round((2 * n) / 3)) },
    { id: "high", label: "Upper third", rows: q.slice(Math.round((2 * n) / 3)) },
  ];
  return { groups: groups.map((g) => ({ ...g, range: g.rows.length ? [g.rows[0].volume, g.rows.at(-1)!.volume] as const : null, summary: summarize(g.rows) })) };
}
