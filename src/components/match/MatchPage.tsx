import { useEffect, useState } from "react";
import { type MatchIndex, loadMatchIndex } from "../../lib/matchIndex";
import { type PipelineResult, runPipeline } from "../../lib/pipeline";
import { AccuracyOverview } from "./AccuracyOverview";
import { ContractQuarterDetail } from "./ContractQuarterDetail";
import { ContractWorkbench } from "./ContractWorkbench";
import { Results, type KMethod, type Split } from "./Results";
import { Upload } from "./Upload";
import "./match.css";

// M Science files remain in tab memory only; no client values are persisted or sent.
export function MatchPage() {
  const [index, setIndex] = useState<MatchIndex | null>(null);
  const [indexState, setIndexState] = useState<"loading" | "missing" | "error" | "ready">("loading");
  const [res, setRes] = useState<PipelineResult | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [contractKey, setContractKey] = useState<string | null>(null);
  const [split, setSplit] = useState<Split>("all");
  const [method, setMethod] = useState<KMethod>("median");

  useEffect(() => {
    let live = true;
    loadMatchIndex().then((value) => { if (!live) return; setIndex(value); setIndexState(value ? "ready" : "missing"); }).catch(() => live && setIndexState("error"));
    return () => { live = false; };
  }, []);

  const onFile = async (name: string, text: string) => {
    if (!index) return;
    setBusy(true); setErr(null);
    try {
      const result = await runPipeline(text, index);
      const first = result.rows.find((row) => row.status === "scored" && row.k) ?? null;
      setRes(result); setFileName(name); setContractKey(first?.key ?? null);
    } catch (e) { setErr(e instanceof Error ? e.message : "The run failed."); }
    finally { setBusy(false); }
  };

  return <div className="mt">
    <Upload index={index} indexState={indexState} busy={busy} fileName={fileName} onFile={onFile} />
    {err && <div className="mt-warn"><b>The run stopped.</b> {err}</div>}
    {res && <>
      <AccuracyOverview res={res} method={method} />
      <section className="mt-workspace" aria-label="Contract-quarter explorer">
        <ContractWorkbench res={res} selectedKey={contractKey} onOpen={setContractKey} />
        {contractKey ? <ContractQuarterDetail key={contractKey} res={res} contractKey={contractKey} method={method} onTrace={() => undefined} /> : <aside className="mt-inspector-empty"><h3>No reported contract-quarter selected</h3><p>Choose a scored quarter to compare each M Science estimate with Kalshi at that same publication time.</p></aside>}
      </section>
      <section className="mt-evidence-section"><h3>Evidence and robustness checks</h3><p>These graphs show the contract-level distribution, confidence range, and the effect of the far-out observation.</p><Results res={res} split={split} onSplit={setSplit} method={method} onMethod={setMethod} onTrace={() => undefined} onDrill={setContractKey} traceKey={contractKey ?? ""} /></section>
    </>}
  </div>;
}
