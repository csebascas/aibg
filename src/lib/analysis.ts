// "Would the market have informed the client better than their own signal?"
// Pure functions, run in the browser, no network. Inputs are the client's
// pre-report signal (x), the market's pre-report Yes price (p = its probability
// of a beat) and what actually happened (y = 1 beat, 0 miss).

import { tTwoTailedP } from "./correlation";

export interface Obs { x: number; p: number; y: 0 | 1; label: string }

export interface CalibrationBin { lo: number; hi: number; n: number; meanP: number; rate: number }

export interface Analysis {
  n: number;
  nBeat: number;
  baseRate: number;
  /** Brier score = average squared miss between the probability and the 0/1 outcome. Lower is better. */
  brier: { baseline: number; market: number; marketRecal: number; client: number; combined: number };
  /** 1 - brier/baselineBrier. 0 = no better than always guessing the base rate, 1 = perfect, <0 = worse. */
  skill: { market: number; client: number; combined: number };
  /** Chance a random beat is ranked above a random miss. 0.5 = coin flip, 1 = perfect. */
  auc: { market: number | null; client: number | null };
  /** client minus market squared error, per row. Positive mean = market was closer to the truth. */
  paired: { meanDiff: number; ci: [number, number]; p: number | null };
  /** Likelihood-ratio tests (nested logistic models), one degree of freedom each. */
  lr: { marketAddsToClient: { stat: number; p: number }; clientAddsToMarket: { stat: number; p: number } };
  calibration: CalibrationBin[];
  folds: number;
}

const clamp = (p: number, lo = 0.01, hi = 0.99) => Math.min(hi, Math.max(lo, p));
const sigmoid = (z: number) => 1 / (1 + Math.exp(-z));
const logit = (p: number) => { const c = clamp(p); return Math.log(c / (1 - c)); };
const mean = (a: number[]) => a.reduce((s, v) => s + v, 0) / a.length;

function solve(A: number[][], b: number[]): number[] {
  const n = b.length;
  const M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
    [M[c], M[piv]] = [M[piv], M[c]];
    if (Math.abs(M[c][c]) < 1e-12) M[c][c] = 1e-12;
    for (let r = c + 1; r < n; r++) {
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  const x = new Array(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = M[r][n];
    for (let k = r + 1; k < n; k++) s -= M[r][k] * x[k];
    x[r] = s / M[r][r];
  }
  return x;
}

interface Model { w: number[]; mu: number[]; sd: number[] }

/** Logistic regression (Newton-Raphson, tiny ridge so it still converges when the classes separate perfectly). */
function fit(F: number[][], y: number[]): Model {
  const k = F[0]?.length ?? 0;
  const mu = Array.from({ length: k }, (_, j) => mean(F.map((r) => r[j])));
  const sd = Array.from({ length: k }, (_, j) => Math.sqrt(mean(F.map((r) => (r[j] - mu[j]) ** 2))) || 1);
  const X = F.map((r) => [1, ...r.map((v, j) => (v - mu[j]) / sd[j])]);
  const d = k + 1, ridge = 1e-2;
  let w = new Array(d).fill(0);
  for (let it = 0; it < 50; it++) {
    const g = new Array(d).fill(0);
    const H = Array.from({ length: d }, () => new Array(d).fill(0));
    for (let i = 0; i < X.length; i++) {
      const p = sigmoid(X[i].reduce((s, v, j) => s + v * w[j], 0));
      for (let a = 0; a < d; a++) {
        g[a] += (p - y[i]) * X[i][a];
        for (let b = 0; b < d; b++) H[a][b] += p * (1 - p) * X[i][a] * X[i][b];
      }
    }
    for (let a = 1; a < d; a++) { g[a] += ridge * w[a]; H[a][a] += ridge; }
    H[0][0] += 1e-9;
    const step = solve(H, g);
    w = w.map((v, j) => v - step[j]);
    if (Math.max(...step.map(Math.abs)) < 1e-8) break;
  }
  return { w, mu, sd };
}

function predict(m: Model, row: number[]): number {
  return sigmoid(m.w[0] + row.reduce((s, v, j) => s + (m.w[j + 1] * (v - m.mu[j])) / m.sd[j], 0));
}

function logLik(m: Model, F: number[][], y: number[]): number {
  return F.reduce((s, r, i) => { const p = clamp(predict(m, r), 1e-9, 1 - 1e-9); return s + (y[i] ? Math.log(p) : Math.log(1 - p)); }, 0);
}

/** K-fold out-of-sample predictions: every row is predicted by a model that never saw it. */
function crossVal(n: number, K: number, make: (train: number[]) => (i: number) => number): number[] {
  const out = new Array(n).fill(0);
  for (let f = 0; f < K; f++) {
    const train: number[] = [], test: number[] = [];
    for (let i = 0; i < n; i++) (i % K === f ? test : train).push(i);
    const pred = make(train);
    for (const i of test) out[i] = clamp(pred(i));
  }
  return out;
}

const brier = (q: number[], y: number[]) => mean(q.map((v, i) => (v - y[i]) ** 2));

function auc(score: number[], y: number[]): number | null {
  let pos = 0, neg = 0, wins = 0;
  for (let i = 0; i < score.length; i++) {
    if (!y[i]) continue;
    pos++;
    for (let j = 0; j < score.length; j++) if (!y[j]) wins += score[i] > score[j] ? 1 : score[i] === score[j] ? 0.5 : 0;
  }
  neg = score.length - pos;
  return pos && neg ? wins / (pos * neg) : null;
}

/** Complementary error function (Numerical Recipes erfcc, fractional error < 1.2e-7). */
export function erfc(x: number): number {
  const z = Math.abs(x), t = 1 / (1 + 0.5 * z);
  const r = t * Math.exp(-z * z - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418 + t * (-0.18628806 +
    t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))))));
  return x >= 0 ? r : 2 - r;
}
const chi2Df1P = (stat: number) => erfc(Math.sqrt(Math.max(0, stat) / 2));

function mulberry32(seed: number) {
  return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

export const MIN_ROWS = 10;

export function analyze(obs: Obs[]): Analysis | null {
  const n = obs.length;
  if (n < MIN_ROWS) return null;
  const y = obs.map((o) => o.y as number);
  const nBeat = y.reduce((s, v) => s + v, 0);
  const K = Math.min(n, 10);
  const Fx = obs.map((o) => [o.x]);
  const Fp = obs.map((o) => [logit(o.p)]);
  const Fxp = obs.map((o) => [o.x, logit(o.p)]);

  const qBase = crossVal(n, K, (tr) => { const m = mean(tr.map((i) => y[i])); return () => m; });
  const qClient = crossVal(n, K, (tr) => { const m = fit(tr.map((i) => Fx[i]), tr.map((i) => y[i])); return (i) => predict(m, Fx[i]); });
  const qRecal = crossVal(n, K, (tr) => { const m = fit(tr.map((i) => Fp[i]), tr.map((i) => y[i])); return (i) => predict(m, Fp[i]); });
  const qBoth = crossVal(n, K, (tr) => { const m = fit(tr.map((i) => Fxp[i]), tr.map((i) => y[i])); return (i) => predict(m, Fxp[i]); });
  const qMarket = obs.map((o) => clamp(o.p));

  const wClient = fit(Fx, y).w[1];
  const bB = brier(qBase, y), bM = brier(qMarket, y), bR = brier(qRecal, y), bC = brier(qClient, y), bX = brier(qBoth, y);
  const skill = (b: number) => (bB > 0 ? 1 - b / bB : 0);

  // Paired comparison: per row, how much farther was the client from the truth than the market?
  const d = qClient.map((q, i) => (q - y[i]) ** 2 - (qMarket[i] - y[i]) ** 2);
  const md = mean(d);
  const sdv = Math.sqrt(d.reduce((s, v) => s + (v - md) ** 2, 0) / (n - 1));
  const p = sdv > 0 ? tTwoTailedP(md / (sdv / Math.sqrt(n)), n - 1) : null;
  const rng = mulberry32(12345), boots: number[] = [];
  for (let b = 0; b < 2000; b++) { let s = 0; for (let i = 0; i < n; i++) s += d[Math.floor(rng() * n)]; boots.push(s / n); }
  boots.sort((a, b) => a - b);

  // Does the market add information the client's signal doesn't already have (and vice versa)?
  const ll = (F: number[][]) => logLik(fit(F, y), F, y);
  const llX = ll(Fx), llP = ll(Fp), llXP = ll(Fxp);
  const lrMarket = Math.max(0, 2 * (llXP - llX)), lrClient = Math.max(0, 2 * (llXP - llP));

  const bins: CalibrationBin[] = [];
  for (let b = 0; b < 5; b++) {
    const lo = b / 5, hi = (b + 1) / 5;
    const idx = obs.map((_, i) => i).filter((i) => obs[i].p >= lo && (obs[i].p < hi || (b === 4 && obs[i].p <= hi)));
    if (idx.length) bins.push({ lo, hi, n: idx.length, meanP: mean(idx.map((i) => obs[i].p)), rate: mean(idx.map((i) => y[i])) });
  }

  return {
    n, nBeat, baseRate: nBeat / n, folds: K,
    brier: { baseline: bB, market: bM, marketRecal: bR, client: bC, combined: bX },
    skill: { market: skill(bM), client: skill(bC), combined: skill(bX) },
    // Client AUC ranks rows by the signal in the direction the data supports (1 fitted parameter, so no overfitting);
    // cross-validated probabilities would bias a weak signal below 0.5.
    auc: { market: auc(qMarket, y), client: auc(Fx.map((r) => wClient * r[0]), y) },
    paired: { meanDiff: md, ci: [boots[Math.floor(0.025 * boots.length)], boots[Math.floor(0.975 * boots.length)]], p },
    lr: { marketAddsToClient: { stat: lrMarket, p: chi2Df1P(lrMarket) }, clientAddsToMarket: { stat: lrClient, p: chi2Df1P(lrClient) } },
    calibration: bins,
  };
}

/** Plain-English verdict from the numbers. Deliberately cautious about small samples. */
export function verdict(a: Analysis): { headline: string; detail: string[] } {
  const detail: string[] = [];
  const sig = (p: number | null) => p !== null && p < 0.05;
  if (a.n < 30) detail.push(`Only ${a.n} matched reports. With a sample this small, a real effect can easily look like nothing and a fluke can look real. Treat everything below as a hint, not a result.`);
  const addMkt = a.lr.marketAddsToClient;
  let headline: string;
  if (sig(addMkt.p)) headline = "The market added information beyond your signal (statistically significant).";
  else if (a.skill.market > 0 && a.skill.market > a.skill.client) headline = "The market looks more accurate than your signal, but not provably so yet.";
  else if (a.skill.client > a.skill.market) headline = "Your signal did at least as well as the market here.";
  else headline = "Neither your signal nor the market beat simply guessing the base rate.";
  detail.push(`Market probability: Brier ${a.brier.market.toFixed(3)} (skill ${(a.skill.market * 100).toFixed(0)}%). Your signal: Brier ${a.brier.client.toFixed(3)} (skill ${(a.skill.client * 100).toFixed(0)}%). Always guessing ${(a.baseRate * 100).toFixed(0)}%: ${a.brier.baseline.toFixed(3)}. Lower is better.`);
  if (a.paired.p !== null) detail.push(`Head to head, the market was ${a.paired.meanDiff > 0 ? "closer to the truth" : "farther from the truth"} by ${Math.abs(a.paired.meanDiff).toFixed(3)} per report (95% range ${a.paired.ci[0].toFixed(3)} to ${a.paired.ci[1].toFixed(3)}, p = ${a.paired.p.toFixed(3)}). ${sig(a.paired.p) ? "That gap is unlikely to be luck." : "That gap could be luck."}`);
  detail.push(`Adding the market to your signal ${sig(addMkt.p) ? "significantly improves" : "does not significantly improve"} the forecast (p = ${addMkt.p.toFixed(3)}). Adding your signal to the market ${sig(a.lr.clientAddsToMarket.p) ? "significantly improves" : "does not significantly improve"} it (p = ${a.lr.clientAddsToMarket.p.toFixed(3)}).`);
  return { headline, detail };
}
