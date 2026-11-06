import { CodeLine } from "./shared";

export interface RefreshState { phase: "idle" | "running" | "done" | "error"; lines: string[]; tickers: string[] }

// Progress for "Update Kalshi data". Only tickers were sent. Falls back to the CLI command when the endpoint is missing.
export function Refresh({ api, st, onRun }: { api: boolean; st: RefreshState; onRun: () => void }) {
  if (!st.tickers.length) return null;
  const cmd = `.venv/bin/python scripts/sync_store.py pull --venue kalshi --ticker ${st.tickers.join(" ")} ; .venv/bin/python scripts/discover_kalshi_contracts.py --ticker ${st.tickers.join(" ")} && .venv/bin/python scripts/kalshi_index.py update`;
  return (
    <div className="card card-pad mt-sec" id="mt-refresh">
      <h3>Kalshi data for your tickers</h3>
      {!api && (
        <>
          <p>This page cannot update Kalshi data by itself here. Run this at the repo root, reload, and choose the file again:</p>
          <CodeLine text={cmd} />
        </>
      )}
      {api && (
        <>
          <p>
            {st.phase === "running" && <>Checking and discovering Kalshi contracts for {st.tickers.length} tickers (public data, only the ticker is sent)…</>}
            {st.phase === "done" && <>Updated {st.tickers.length} tickers. The match below uses the newly discovered contracts.</>}
            {st.phase === "error" && <b>The update failed. Your earlier data is still used.</b>}
            {st.phase === "idle" && <>Ready to update {st.tickers.length} tickers.</>}
          </p>
          {st.lines.length > 0 && <pre className="mt-rules" aria-live="polite">{st.lines.slice(-8).join("\n")}</pre>}
          <button className="btn" disabled={st.phase === "running"} onClick={onRun}>{st.phase === "idle" ? "Update Kalshi data" : "Update again"}</button>
        </>
      )}
    </div>
  );
}
