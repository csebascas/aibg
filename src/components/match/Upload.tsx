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
      <p>Upload a CSV or TSV of MScience estimates. The app validates each row, finds the matching Kalshi contract, reads the market at your estimate time, and compares both forecasts with the reported value. Your file is read in this tab only: nothing is uploaded, saved, or logged.</p>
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
          <li><b>Compare fairly:</b> once <code>reported</code> is present, both forecasts’ absolute relative errors are compared on that same result. The final model is <code>MScience error − Kalshi error</code>: below zero favors MScience; above zero favors Kalshi.</li>
        </ol>
      </details>
      <details style={{ marginTop: 10 }}>
        <summary>Required columns and file format</summary>
        <ul style={{ margin: "6px 0 0", paddingLeft: 18, color: "var(--ink-2)" }}>
          <li><b>match_key</b>: <code>TICKER|Metric|YYYY|QN</code> using the fiscal year and quarter, e.g. <code>AAL|Passenger Load Factor|2026|Q3</code>. The metric is spelled exactly as in your data.</li>
          <li><b>period_end_date</b>: last day of that quarter (YYYY-MM-DD).</li>
          <li><b>estimate_type</b>: <code>END_OF_QUARTER</code>.</li>
          <li><b>estimate_ts</b>: when the estimate was published. A date alone means the market price is read at 23:59 New York time the day before.</li>
          <li><b>mscience_estimate</b>, <b>consensus</b>, <b>reported</b>: numbers. Leave reported empty if the quarter is not reported yet.</li>
          <li><b>unit</b>: e.g. <code>COUNT (M)</code>, <code>USD (B)</code>, <code>%</code>. <b>tier</b>: <code>T1</code> or <code>T2</code>.</li>
          <li>Optional: <b>ticker</b>, <b>fiscal_year</b>, <b>fiscal_quarter</b> (must agree with the key).</li>
        </ul>
      </details>
      <p className="mt-warn" style={{ marginTop: 10 }}>
        <b>Trying the demo file?</b> Its numbers are invented (<code>python scripts/make_demo_mscience_file.py</code>, then choose <code>~/client-data/demo_mscience.csv</code>). Only the contract names and how they settled are real. Do not read the results as findings.
      </p>
    </div>
  );
}
