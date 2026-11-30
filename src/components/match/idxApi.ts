// Client for the dev-only index endpoints (vite-index-plugin.ts). They do not exist in build/preview:
// every call here fails soft (null) so the page falls back to the CLI commands.
// Only public things go out: tickers, Kalshi event tickers, a metric NAME, a person's name and a note. Never CSV rows or numbers.
import type { IndexRow } from "../../lib/matchIndex";
import type { PublicKalshiSeries } from "../../lib/kalshiSeries";

export interface IdxStatus { version: string; builtAt: string; counts: Record<"APPROVED" | "PROPOSED" | "UNLABELED" | "REJECTED", number>; crosswalkPath: string; crosswalkExists: boolean }
export interface IdxJob { state: "running" | "done" | "error"; lines: string[]; summary?: unknown }

async function json<T>(p: Promise<Response>): Promise<T | null> {
  try {
    const r = await p;
    if (!r.ok) return null;
    if (!(r.headers.get("content-type") ?? "").includes("json")) return null; // SPA fallback html in preview
    return (await r.json()) as T;
  } catch { return null; }
}
/** Review writes: never null. On failure `error` carries the server's own reason (already scrubbed of credentials). */
export interface IdxReview { ok: boolean; row?: IndexRow; warning?: string; error?: string }
async function review(url: string, body: unknown): Promise<IdxReview> {
  try {
    const r = await post(url, body);
    const j = (r.headers.get("content-type") ?? "").includes("json") ? await r.json().catch(() => null) as IdxReview | { error?: unknown } | null : null;
    if (r.ok && j && (j as IdxReview).ok) return j as IdxReview;
    if (j && typeof (j as { error?: unknown }).error === "string") return { ok: false, error: (j as { error: string }).error };
    return { ok: false, error: j ? "The server said no without a reason." : "No answer from the local server. Buttons only work while `npm run dev` is running." };
  } catch { return { ok: false, error: "Could not reach the local server. Is `npm run dev` running?" }; }
}
const post = (url: string, body: unknown) =>
  fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

export const idxStatus = () => json<IdxStatus>(fetch("/api/idx/status"));
export const idxCandidates = (ticker: string, fy?: number, fq?: number) => {
  const q = new URLSearchParams({ ticker });
  if (fy) q.set("fy", String(fy));
  if (fq) q.set("fq", String(fq));
  return json<IndexRow[]>(fetch(`/api/idx/candidates?${q}`));
};
/** period: M Science's fiscal year/quarter when it differs by one quarter from Kalshi's label (fiscal vs calendar). */
export const idxApprove = (eventTicker: string, mscienceMetric: string, by: string, note?: string, period?: { fy: number; fq: number }) =>
  review("/api/idx/approve", { eventTicker, mscienceMetric, by, ...(note ? { note } : {}), ...(period ? { msFiscalYear: period.fy, msFiscalQuarter: period.fq } : {}) });
export const idxReject = (eventTicker: string, by: string, note: string) =>
  review("/api/idx/reject", { eventTicker, by, note });
export const idxRefresh = (tickers: string[], seriesFor: Record<string, string[]> = {}) => json<{ jobId: string }>(post("/api/idx/refresh", { tickers, seriesFor }));
export const idxJob = (id: string) => json<IdxJob>(fetch(`/api/idx/job?id=${encodeURIComponent(id)}`));
export const idxCatalog = () => json<PublicKalshiSeries[]>(fetch("/api/idx/catalog"));

/** Distinct tickers of the valid rows, shape-checked (letters, digits, dot, dash). */
export const tickersOf = (parts: { ticker: string }[]) =>
  [...new Set(parts.map((p) => p.ticker))].filter((t) => /^[A-Z0-9][A-Z0-9.\-]*$/.test(t)).sort();
