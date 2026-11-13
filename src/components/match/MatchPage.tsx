import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type MatchIndex, loadMatchIndex } from "../../lib/matchIndex";
import { publicSeriesFor } from "../../lib/kalshiSeries";
import { type PipelineResult, runPipeline } from "../../lib/pipeline";
import { Decisions } from "./Decisions";
import { Refresh, type RefreshState } from "./Refresh";
import { idxCatalog, idxJob, idxRefresh, idxStatus, tickersOf } from "./idxApi";
import { LadderDrill } from "./LadderDrill";
import { ContractWorkbench } from "./ContractWorkbench";
import { ReviewQueue } from "./ReviewQueue";
import { type KMethod, type Split, Results } from "./Results";
import { type Filter, Summary } from "./Summary";
import { Trace } from "./Trace";
import { Upload } from "./Upload";
import "./match.css";

// M Science rows are CLIENT DATA (CLAUDE.md rule 4): the file text goes straight into runPipeline in this tab and is not kept.
// Only the results live in React state; nothing is written to web storage, logged or fetched.

export function MatchPage() {
  const [index, setIndex] = useState<MatchIndex | null>(null);
  const [indexState, setIndexState] = useState<"loading" | "missing" | "error" | "ready">("loading");
  const [res, setRes] = useState<PipelineResult | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [split, setSplit] = useState<Split>("all");
  const [method, setMethod] = useState<KMethod>("median");
  const [traceKey, setTraceKey] = useState("");
  const [drillKey, setDrillKey] = useState<string | null>(null);
  const [api, setApi] = useState(false);
  const [name, setName] = useState(""); // tab session only, memory only
  const [rf, setRf] = useState<RefreshState>({ phase: "idle", lines: [], tickers: [] });
  // The file text stays in this ref (memory only, never stored or sent) so a decision can re-run the match in place.
  const csvRef = useRef<string | null>(null);
  const apiP = useRef<Promise<boolean>>(Promise.resolve(false));
  const alive = useRef(true);
  // StrictMode runs mount -> cleanup -> mount in dev, so the flag must be set back to true on every mount
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => { apiP.current = idxStatus().then((s) => { const ok = !!s; if (alive.current) setApi(ok); return ok; }); }, []);

  useEffect(() => {
    let live = true;
    loadMatchIndex().then((i) => { if (!live) return; setIndex(i); setIndexState(i ? "ready" : "missing"); }).catch(() => live && setIndexState("error"));
    return () => { live = false; };
  }, []);

  // Re-read the index file and re-run on the kept text. Keeps filter, trace and scroll (no view jump).
  const rerun = useCallback(async () => {
    const text = csvRef.current;
    if (text === null) return;
    const fresh = await loadMatchIndex(`/data/contracts/match_index.json?t=${Date.now()}`).catch(() => null);
    const ix = fresh ?? index;
    if (!ix) return;
    const y = window.scrollY;
    try {
      const r = await runPipeline(text, ix);
      if (!alive.current) return;
      if (fresh) setIndex(fresh);
      setRes(r);
      requestAnimationFrame(() => window.scrollTo({ top: y }));
    } catch (e) { setErr(e instanceof Error ? e.message : "The run failed."); }
  }, [index]);

  const runRefresh = useCallback(async (tickers: string[], seriesFor: Record<string, string[]> = {}) => {
    setRf({ phase: "running", lines: [], tickers });
    const job = await idxRefresh(tickers, seriesFor);
    if (!job) { setRf({ phase: "error", lines: ["Could not start the update."], tickers }); return; }
    for (;;) {
      await new Promise((ok) => setTimeout(ok, 800));
      if (!alive.current) return;
      const j = await idxJob(job.jobId);
      if (!j) { setRf({ phase: "error", lines: ["Lost contact with the update."], tickers }); return; }
      if (j.state === "running") { setRf({ phase: "running", lines: j.lines, tickers }); continue; }
      if (j.state === "error") { setRf({ phase: "error", lines: j.lines, tickers }); return; }
      setRf({ phase: "done", lines: j.lines, tickers });
      await rerun();
      return;
    }
  }, [rerun]);

  const onFile = async (fname: string, text: string) => {
    if (!index) return;
    setBusy(true); setErr(null);
    try {
      const r = await runPipeline(text, index);
      csvRef.current = text;
      setRes(r); setFileName(fname); setFilter("all"); setTraceKey(""); setDrillKey(null);
      const tickers = tickersOf(r.ingest.clean.map((c) => c.parts)); // tickers only
      setRf({ phase: "idle", lines: [], tickers });
      if (tickers.length && (await apiP.current)) {
        const catalog = await idxCatalog();
        // Company names are used only here in browser memory. The refresh receives
        // public ticker + public Kalshi series IDs, never the company names.
        void runRefresh(tickers, catalog ? publicSeriesFor(r.ingest.clean, catalog) : {});
      }
    } catch (e) {
      // our own messages only; they never include cell text
      setErr(e instanceof Error ? e.message : "The run failed.");
    } finally { setBusy(false); }
  };

  const drillRow = useMemo(() => (res && drillKey ? res.rows.find((r) => r.key === drillKey && r.k) ?? null : null), [res, drillKey]);
  const trace = (k: string) => {
    const r = res?.rows.find((x) => x.key === k);
    setTraceKey(r?.keyDisplay ?? k);
    setDrillKey(r?.k ? r.key : null);
    document.getElementById(r?.k ? "mt-drill" : "mt-trace")?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  return (
    <div className="mt">
      <Upload index={index} indexState={indexState} busy={busy} fileName={fileName} onFile={onFile} />
      {err && <div className="mt-warn"><b>The run stopped.</b> {err}</div>}
      {rf.phase === "error" && <div className="mt-warn"><b>Kalshi contract update did not finish.</b> The match below uses the previous local contract list. Open “Resolve unmatched rows or update Kalshi data” to see the public-update log and retry.</div>}
      {res && (
        <>
          <Summary res={res} filter={filter} onFilter={setFilter} onTrace={trace} traceKey={res.rows.find((r) => r.keyDisplay === traceKey)?.key ?? traceKey} />
          <ContractWorkbench res={res} onOpen={(key) => { const row = res.rows.find((r) => r.key === key); setTraceKey(row?.keyDisplay ?? key); setDrillKey(key); }} />
          <details className="mt-advanced">
            <summary>Analysis and methodology</summary>
            <Results res={res} split={split} onSplit={setSplit} method={method} onMethod={setMethod} onTrace={(k) => { const r = res.rows.find((x) => x.key === k); setTraceKey(r?.keyDisplay ?? k); }}
              onDrill={setDrillKey} traceKey={res.rows.find((r) => r.keyDisplay === traceKey)?.key ?? traceKey} />
          </details>
          {drillRow && <LadderDrill row={drillRow} res={res} method={method} onClose={() => setDrillKey(null)} />}
        </>
      )}
      {(res || index) && <details className="mt-advanced"><summary>Resolve unmatched rows or update Kalshi data</summary>
        {res && <Refresh api={api} st={rf} onRun={() => void runRefresh(rf.tickers)} />}
        {res && api && <Decisions res={res} name={name} onName={setName} onChanged={rerun} />}
        {index && <ReviewQueue index={index} res={res} api={api} name={name} onName={setName} />}
      </details>}
      {res && <details className="mt-advanced"><summary>Audit record and technical details</summary><Trace res={res} keyText={traceKey} onKey={setTraceKey} /></details>}
    </div>
  );
}
