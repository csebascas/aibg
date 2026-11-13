import { useRef } from "react";
import type { MatchIndex } from "../../lib/matchIndex";
import { CodeLine } from "./shared";

// The file is read with FileReader in this tab and handed to runPipeline. It is never fetched, posted or stored.

export function Upload({ index, indexState, busy, fileName, onFile, onRerun }: {
  index: MatchIndex | null; indexState: "loading" | "missing" | "error" | "ready"; busy: boolean; fileName: string | null;
  onFile: (name: string, text: string) => void; onRerun: () => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <section className="mt-intake" id="mt-upload">
      <div><h3>Start with an M Science export</h3><p>Drop in the raw CSV or TSV. It stays on this machine; the app matches each forecast to Kalshi at its published time.</p></div>
      {indexState === "missing" && (
        <div className="mt-warn" style={{ marginBottom: 10 }}>
          <b>No contract list yet.</b> Build it once from the repo root, then reload this page:
          <div style={{ marginTop: 6 }}><CodeLine text="python scripts/kalshi_index.py build" /></div>
        </div>
      )}
      {indexState === "error" && <div className="mt-warn" style={{ marginBottom: 10 }}><b>The contract list could not be read.</b> Rebuild it with <code>python scripts/kalshi_index.py build --force</code>.</div>}
      {indexState === "ready" && index && <p className="muted">Ready: {index.rows.length} reviewed Kalshi events · contract list built {index.builtAt.slice(0, 10)}</p>}
      <div className="mt-dropzone" role="group" aria-label="Choose estimate file">
        <input ref={ref} type="file" accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values" hidden
          onChange={async (e) => {
            const f = e.target.files?.[0];
            if (!f) return;
            onFile(f.name, await f.text());
            e.target.value = "";
          }} />
        <div><b>{fileName ? "Run another file" : "Choose an estimate file"}</b><small>CSV or TSV · raw M Science export</small></div>
        <div className="mt-dropzone-actions">
          {fileName && <button className="btn" disabled={busy || indexState !== "ready"} onClick={onRerun}>Re-run with latest data</button>}
          <button className="btn primary" disabled={busy || indexState !== "ready"} onClick={() => ref.current?.click()}>{busy ? "Reading file…" : fileName ? "Choose another" : "Choose file"}</button>
        </div>
      </div>
      <div className="mt-intake-steps"><span>CSV or TSV only</span><span>Raw M Science export</span><span>Nothing leaves this machine</span></div>
    </section>
  );
}
