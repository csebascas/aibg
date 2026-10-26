// How accurate was the client's own number? The file itself holds the answer key: for one company, metric and
// fiscal quarter it has forecast rows ("Consensus", "Estimate") and a "Reported" row (the actual). We pair them.
// Pure arithmetic in the browser; nothing here touches the network.

import { CLIENT_COLS, UNIT_COL, bareTicker, parseUnit, toIsoDate } from "./clientSchema";

export type Role = "forecast" | "actual" | "other";

export interface RowAcc {
  role: Role;
  /** Why this row can't be paired (no period columns, no Reported row yet, ...). */
  note: string | null;
  /** Same-period rows in the file (including this one): used for the "same period" table. */
  group: number[];
  /** Reported value, in this row's own units. */
  actual: number | null;
  actualDate: string | null;
  /** (forecast - actual) / |actual|. Negative = the forecast was too low. */
  pctErr: number | null;
  /** Days between this forecast's date and the actual's date. */
  leadDays: number | null;
  /** Consensus for the same period, in this row's units (for Estimate and Reported rows). */
  consensus: number | null;
  /** Estimate rows only: was |estimate - actual| smaller than |consensus - actual|? */
  closerThanConsensus: boolean | null;
  /** Reported rows only: (actual - consensus) / |consensus|, and whether it beat. */
  surprisePct: number | null;
  beatConsensus: boolean | null;
}

const EMPTY: Omit<RowAcc, "role" | "note" | "group"> = {
  actual: null, actualDate: null, pctErr: null, leadDays: null, consensus: null,
  closerThanConsensus: null, surprisePct: null, beatConsensus: null,
};

function roleOf(kind: string): { role: Role; k: "reported" | "consensus" | "estimate" | "other" } {
  const k = kind.trim().toLowerCase();
  if (k === "reported" || k === "actual") return { role: "actual", k: "reported" };
  if (k === "consensus") return { role: "forecast", k: "consensus" };
  if (k === "estimate") return { role: "forecast", k: "estimate" };
  return { role: "other", k: "other" };
}

export function computeAccuracy(headers: string[], rows: string[][], cols: { ticker: string; date: string; value: string }): RowAcc[] {
  const ix = (n: string) => headers.indexOf(n);
  const ti = ix(cols.ticker), di = ix(cols.date), vi = ix(cols.value);
  const ki = ix(CLIENT_COLS.metricType), ni = ix(CLIENT_COLS.metricName), ui = ix(UNIT_COL);
  const yi = ix("AF_YEAR_NUM"), qi = ix("AF_QUARTER_NUM");
  const pairable = ti >= 0 && ki >= 0 && ni >= 0 && yi >= 0 && qi >= 0;

  const info = rows.map((r) => {
    const u = ui >= 0 ? parseUnit(r[ui] ?? "") : null;
    const scale = u?.scale ?? 1;
    const v = Number(r[vi]);
    const { role, k } = roleOf(ki >= 0 ? r[ki] ?? "" : "");
    const key = pairable ? [bareTicker(r[ti] ?? ""), r[ni], r[yi], r[qi], u?.group ?? (ui >= 0 ? `?${r[ui]}` : "")].join("|") : null;
    return { role, k, key, base: Number.isFinite(v) ? v * scale : null, scale, date: di >= 0 ? toIsoDate(r[di] ?? "") : null };
  });

  const groups = new Map<string, number[]>();
  info.forEach((o, i) => { if (o.key) groups.set(o.key, [...(groups.get(o.key) ?? []), i]); });
  const latest = (idxs: number[], k: string) =>
    idxs.filter((i) => info[i].k === k && info[i].base !== null)
      .sort((a, b) => (info[b].date ?? "").localeCompare(info[a].date ?? ""))[0];

  return info.map((o, i) => {
    const group = o.key ? groups.get(o.key) ?? [i] : [i];
    const base = { ...EMPTY, role: o.role, note: null as string | null, group };
    if (!pairable) return { ...base, note: "The file needs TICKER_SYMBOL, METRIC_NAME, METRIC_TYPE, AF_YEAR_NUM and AF_QUARTER_NUM to pair a forecast with its actual." };
    if (o.role === "other") return { ...base, note: `Kind "${rows[i][ki]}" is not a forecast or an actual.` };
    if (o.base === null) return { ...base, note: "No numeric value on this row." };
    const a = latest(group, "reported"), c = latest(group, "consensus");
    const inRow = (b: number) => b / o.scale;
    if (o.role === "actual") {
      if (c === undefined) return { ...base, note: "No Consensus row for this period, so there's no forecast to compare the actual with." };
      const cons = info[c].base!;
      return { ...base, actual: inRow(o.base), actualDate: o.date, consensus: inRow(cons),
        surprisePct: cons !== 0 ? (o.base - cons) / Math.abs(cons) : null, beatConsensus: o.base > cons };
    }
    if (a === undefined) return { ...base, note: "No Reported row for this period yet, so the forecast can't be scored." };
    const act = info[a].base!;
    const lead = o.date && info[a].date ? Math.round((Date.parse(info[a].date!) - Date.parse(o.date)) / 86_400_000) : null;
    const cons = c !== undefined ? info[c].base! : null;
    return { ...base, actual: inRow(act), actualDate: info[a].date, leadDays: lead,
      pctErr: act !== 0 ? (o.base - act) / Math.abs(act) : null,
      consensus: cons !== null ? inRow(cons) : null,
      closerThanConsensus: o.k === "estimate" && cons !== null ? Math.abs(o.base - act) < Math.abs(cons - act) : null };
  });
}

/** Tiers used for colors everywhere (the numbers are always shown too). */
export function errTier(pctErr: number | null): "close" | "fair" | "far" | null {
  if (pctErr === null) return null;
  const a = Math.abs(pctErr);
  return a <= 0.05 ? "close" : a <= 0.15 ? "fair" : "far";
}

function binomTwoSided(k: number, n: number): number {
  // P(X <= min(k, n-k)) * 2 for X ~ Bin(n, 0.5), computed in logs.
  const lf = (m: number) => { let s = 0; for (let i = 2; i <= m; i++) s += Math.log(i); return s; };
  const m = Math.min(k, n - k);
  let p = 0;
  for (let i = 0; i <= m; i++) p += Math.exp(lf(n) - lf(i) - lf(n - i) - n * Math.LN2);
  return Math.min(1, 2 * p);
}

export interface AccSummary {
  nForecasts: number;
  medianAbsPct: number | null;
  meanAbsPct: number | null;
  within5: number | null;
  /** Estimate rows that also have a consensus: how often the estimate was closer to the actual. */
  pairs: number;
  wins: number;
  signTestP: number | null;
  /** Reported rows with a consensus: how often the actual beat consensus. */
  nActual: number;
  beats: number;
}

export function summarize(accs: RowAcc[]): AccSummary {
  const f = accs.filter((a) => a.role === "forecast" && a.pctErr !== null);
  const abs = f.map((a) => Math.abs(a.pctErr!)).sort((x, y) => x - y);
  const pairs = accs.filter((a) => a.closerThanConsensus !== null);
  const wins = pairs.filter((a) => a.closerThanConsensus).length;
  const act = accs.filter((a) => a.role === "actual" && a.beatConsensus !== null);
  return {
    nForecasts: f.length,
    medianAbsPct: abs.length ? (abs.length % 2 ? abs[(abs.length - 1) / 2] : (abs[abs.length / 2 - 1] + abs[abs.length / 2]) / 2) : null,
    meanAbsPct: abs.length ? abs.reduce((s, v) => s + v, 0) / abs.length : null,
    within5: abs.length ? abs.filter((v) => v <= 0.05).length / abs.length : null,
    pairs: pairs.length, wins,
    signTestP: pairs.length >= 5 ? binomTwoSided(wins, pairs.length) : null,
    nActual: act.length, beats: act.filter((a) => a.beatConsensus).length,
  };
}
