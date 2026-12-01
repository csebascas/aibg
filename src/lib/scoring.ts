import type { ErrorBase } from "./errorBase";
import { residuals, type MkInput } from "./mkTests";
import type { PipelineResult, PipelineRow } from "./pipeline";

export type KMethod = "median" | "pdf";
export const MIN_REPORT_QUARTERS = 5;
export const K_METHODS = [
  { id: "median", label: "50% threshold" },
  { id: "pdf", label: "Distribution mean" },
] as const;

export function marketEstimate(k: NonNullable<PipelineRow["k"]>, method: KMethod): number | null {
  return method === "median" ? k.KMedianInterp : k.K;
}

function inputFor(row: PipelineRow, method: KMethod): MkInput | null {
  if (!row.input || !row.k) return null;
  return { ...row.input, K: marketEstimate(row.k, method), sigmaK: method === "pdf" ? row.input.sigmaK : null };
}

export function comparisonInputs(res: PipelineResult, method: KMethod, excluded?: ReadonlySet<string>): MkInput[] {
  return res.rows.flatMap((row) => {
    const input = inputFor(row, method);
    return input && !excluded?.has(row.key) ? [input] : [];
  });
}

/** Every scorable publication under the method and error base (pct by default: "within 0.05% of actual" style checks). */
export function comparisons(res: PipelineResult, method: KMethod, excluded?: ReadonlySet<string>, base: ErrorBase = "pct") {
  return res.rows.flatMap((row) => {
    if (excluded?.has(row.key) || !row.row || !row.event || !row.k) return [];
    const input = inputFor(row, method);
    if (!input || input.K === null || input.A === null) return [];
    const [score] = residuals([input], base).rows;
    return score ? [{ row, input: { ...input, K: input.K, A: input.A }, score, volume: row.k.volume }] : [];
  });
}

export function observations(res: PipelineResult, method: KMethod, excluded: ReadonlySet<string> | undefined, base: ErrorBase) {
  return comparisons(res, method, excluded, base).map(({ score, volume }) => ({ ...score, volume }));
}
