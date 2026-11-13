import { useRef } from "react";
import type { MatchIndex } from "../../lib/matchIndex";
import { CodeLine, TEMPLATE_CSV, downloadText } from "./shared";

// The file is read with FileReader in this tab and handed to runPipeline. It is never fetched, posted or stored.

export function Upload({ index, indexState, busy, fileName, onFile }: {
  index: MatchIndex | null; indexState: "loading" | "missing" | "error" | "ready"; busy: boolean; fileName: string | null;
  onFile: (name: string, text: string) => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <div className="card card-pad mt-sec" id="mt-upload">
      <h3>1. Upload an estimate file</h3>
      <p>Upload a CSV or TSV of M Science estimates. The app validates each row, finds the matching Kalshi contract, reads the market at your estimate time, and compares both forecasts with the reported value. Your file is read in this tab only: nothing is uploaded, saved, or logged.</p>
      {indexState === "missing" && (
        <div className="mt-warn" style={{ marginBottom: 10 }}>
          <b>No contract list yet.</b> Build it once from the repo root, then reload this page:
          <div style={{ marginTop: 6 }}><CodeLine text="python scripts/kalshi_index.py build" /></div>
        </div>
      )}
      {indexState === "error" && <div className="mt-warn" style={{ marginBottom: 10 }}><b>The contract list could not be read.</b> Rebuild it with <code>python scripts/kalshi_index.py build --force</code>.</div>}
      {indexState === "ready" && index && <p className="muted">Contract list: {index.rows.length} Kalshi events, version {index.version}, built {index.builtAt.slice(0, 10)}.</p>}
      <div className="mt-row">
        <input ref={ref} type="file" accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values" hidden
          onChange={async (e) => {
            const f = e.target.files?.[0];
            if (!f) return;
            onFile(f.name, await f.text());
            e.target.value = "";
          }} />
        <button className="btn primary" disabled={busy || indexState !== "ready"} onClick={() => ref.current?.click()}>{busy ? "Working…" : fileName ? "Choose another file" : "Choose file"}</button>
        <button className="btn" onClick={() => downloadText("mscience_template.csv", TEMPLATE_CSV, "text/csv")}>Download template</button>
        {fileName && <span className="muted">Last run: {fileName}</span>}
      </div>
      <details style={{ marginTop: 10 }}>
        <summary>New here? What happens after I upload?</summary>
        <ol className="mt-upload-steps">
          <li><b>Validate:</b> required fields and units are checked; invalid or duplicate rows are called out by line.</li>
          <li><b>Match:</b> each valid <code>match_key</code> is matched to one reviewed Kalshi contract.</li>
          <li><b>Read the market:</b> Kalshi prices from just before <code>estimate_ts</code> become a point forecast.</li>
          <li><b>Compare fairly:</b> once <code>reported</code> is present, both forecasts’ absolute relative errors are compared on that same result. The final model is <code>M Science error − Kalshi error</code>: below zero favors M Science; above zero favors Kalshi.</li>
        </ol>
      </details>
      <details style={{ marginTop: 10 }}>
        <summary>Required columns and file format</summary>
        <ul style={{ margin: "6px 0 0", paddingLeft: 18, color: "var(--ink-2)" }}>
          <li><b>Use the raw M Science export.</b> Do not add a <code>match_key</code> column or reshape the spreadsheet.</li>
          <li>The importer uses <b>TICKER_SYMBOL</b>, <b>METRIC_NAME</b>, <b>AF_YEAR_NUM</b>, and <b>AF_QUARTER_NUM</b> to build the match key locally.</li>
          <li><b>METRIC_VALUE</b> provides the number; <b>AF_METRIC_UNIT</b> provides its unit; <b>LAST_MODIFIED</b> is the estimate timestamp; and <b>END_DATE</b> is the period end.</li>
          <li>Rows with <b>METRIC_TYPE</b> = <code>Estimate</code>, <code>Consensus</code>, and <code>Reported</code> are combined for the same ticker, metric, fiscal year, and quarter. Location and other metadata columns are safely ignored.</li>
          <li>A hand-made analysis CSV with <b>match_key</b> remains supported for legacy files, but it is no longer needed for M Science exports.</li>
        </ul>
      </details>
      <p className="mt-warn" style={{ marginTop: 10 }}>
        <b>Trying the demo file?</b> Its numbers are invented (<code>python scripts/make_demo_mscience_file.py</code>, then choose <code>~/client-data/demo_mscience.csv</code>). Only the contract names and how they settled are real. Do not read the results as findings.
      </p>
    </div>
  );
}
