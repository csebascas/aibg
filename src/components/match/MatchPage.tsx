import { useEffect, useState } from "react";
import { type MatchIndex, loadMatchIndex } from "../../lib/matchIndex";
import { type PipelineResult, runPipeline } from "../../lib/pipeline";
import { AccuracyOverview } from "./AccuracyOverview";
import { ContractQuarterDetail } from "./ContractQuarterDetail";
import { ContractWorkbench } from "./ContractWorkbench";
import { Results, type KMethod, type Split } from "./Results";
import { defaultScopeExclusions, DOMINOS_SCOPE_KEY } from "./shared";
import { Upload } from "./Upload";
import "./match.css";

// Bump when a browser-resident result must be recomputed after a pipeline or
// public-data correction.  Uploads are deliberately memory-only, so HMR keeps
// the source text but would otherwise also keep a misleading old result.
const ANALYSIS_REVISION = "2026-11-20-calculation-audit";

type BaselineAudit = {
  expectedContractQuarters: number;
  approvedMappings: number;
  withReportedOutcome: number;
  withoutReportedOutcome: number;
};
type StructuralAudit = { structurallyScoredContractQuarters: number; structurallyScoredPublications: number; pipelineCounts: { noContract: number; pendingReview: number } };

// M Science files remain in tab memory only; no client values are persisted or sent.
export function MatchPage() {
  const [index, setIndex] = useState<MatchIndex | null>(null);
  const [indexState, setIndexState] = useState<"loading" | "missing" | "error" | "ready">("loading");
  const [res, setRes] = useState<PipelineResult | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [fileText, setFileText] = useState<string | null>(null);
  const [runIndexBuiltAt, setRunIndexBuiltAt] = useState<string | null>(null);
  const [runRevision, setRunRevision] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [contractKey, setContractKey] = useState<string | null>(null);
  const [split, setSplit] = useState<Split>("all");
  const [method, setMethod] = useState<KMethod>("median");
  const [excludedKeys, setExcludedKeys] = useState<Set<string>>(() => new Set());
  const [baseline, setBaseline] = useState<BaselineAudit | null>(null);
  const [structuralAudit, setStructuralAudit] = useState<StructuralAudit | null>(null);

  useEffect(() => {
    let live = true;
    loadMatchIndex().then((value) => { if (!live) return; setIndex(value); setIndexState(value ? "ready" : "missing"); }).catch(() => live && setIndexState("error"));
    return () => { live = false; };
  }, []);
  useEffect(() => {
    fetch("/data/contracts/mscience_structural_audit.json")
      .then((r) => r.ok ? r.json() : null)
      .then((value: StructuralAudit | null) => setStructuralAudit(value))
      .catch(() => setStructuralAudit(null));
  }, []);

  useEffect(() => {
    fetch("/data/contracts/mscience_baseline_audit.json")
      .then((r) => r.ok ? r.json() : null)
      .then((value: BaselineAudit | null) => setBaseline(value))
      .catch(() => setBaseline(null));
  }, []);

  const score = async (name: string, text: string, nextIndex: MatchIndex, preserveExclusions = false) => {
    setBusy(true); setErr(null);
    try {
      const result = await runPipeline(text, nextIndex);
      const updates = new Map<string, number>();
      for (const row of result.rows) if (row.status === "scored" && row.k) updates.set(row.key, (updates.get(row.key) ?? 0) + 1);
      const richest = [...updates.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
      setRes(result); setFileName(name); setFileText(text); setRunIndexBuiltAt(nextIndex.builtAt); setRunRevision(ANALYSIS_REVISION); setContractKey(richest);
      if (!preserveExclusions) setExcludedKeys(defaultScopeExclusions(result.rows));
    } catch (e) { setErr(e instanceof Error ? e.message : "The run failed."); }
    finally { setBusy(false); }
  };

  const onFile = async (name: string, text: string) => {
    if (index) await score(name, text, index);
  };

  const rerun = async () => {
    if (!fileName || !fileText) return;
    setIndexState("loading");
    try {
      const next = await loadMatchIndex();
      if (!next) { setIndexState("missing"); return; }
      setIndex(next); setIndexState("ready");
      await score(fileName, fileText, next, true);
    } catch { setIndexState("error"); }
  };

  // A file remains only in this tab's memory. If Vite refreshes the app or a
  // newly built local index arrives while that memory is still available,
  // recompute instead of presenting a stale result as current coverage.
  useEffect(() => {
    if (res && fileName && fileText && index && (runIndexBuiltAt !== index.builtAt || runRevision !== ANALYSIS_REVISION) && !busy) {
      void score(fileName, fileText, index, runRevision === ANALYSIS_REVISION || runRevision === "2026-11-20-dominos-scope-review" || runRevision === "2026-11-20-historical-trade-replay");
    }
  }, [index, fileName, fileText, res, runIndexBuiltAt, runRevision, busy]);

  return <div className="mt">
    <Upload index={index} indexState={indexState} busy={busy} fileName={fileName} onFile={onFile} onRerun={rerun} />
    {baseline && <section className="mt-baseline" aria-label="Reviewed match coverage">
      <div><b>Reviewed coverage</b><span>{baseline.approvedMappings} of {baseline.expectedContractQuarters} PM-reviewed contract-quarters have approved Kalshi mappings.</span></div>
      <div className="mt-baseline-stats"><span><b>{baseline.withReportedOutcome}</b> outcome values</span><span><b>{baseline.withoutReportedOutcome}</b> pending outcome data</span></div>
      {!res && <small>This checks the public contract index. Uploading an export is still required to score M Science estimates at their publication times.</small>}
    </section>}
    {structuralAudit && <section className="mt-baseline mt-source-reconciliation" aria-label="Supplied M Science export structural audit">
      <div><b>Supplied export: pipeline check</b><span>{structuralAudit.structurallyScoredContractQuarters} contract-quarters and {structuralAudit.structurallyScoredPublications} publications reach the full matching, pricing, and ladder-fit path.</span></div>
      <div className="mt-baseline-stats"><span><b>{structuralAudit.pipelineCounts.noContract}</b> key misses</span><span><b>{structuralAudit.pipelineCounts.pendingReview}</b> waiting for review</span></div>
      <small>This is a value-free structural test of the supplied export. It uses public Kalshi outcomes only to test the path; it is not an M Science-versus-Kalshi accuracy result.</small>
    </section>}
    {err && <div className="mt-warn"><b>The run stopped.</b> {err}</div>}
    {res && <>
      {baseline && <p className="mt-score-context">This file produced its own scored subset below. It is not the coverage denominator: the reviewed baseline is {baseline.approvedMappings} contract-quarters.</p>}
      {excludedKeys.has(DOMINOS_SCOPE_KEY) && <p className="mt-filter-live">
        <b>Scope review excludes Domino’s Q2 FY2026 same-store sales.</b> The Kalshi contract covers U.S. stores. The M Science label leaves geography unspecified.
        This exclusion was chosen after reviewing the result.{" "}
        <button className="btn" onClick={() => setExcludedKeys(old => {
          const next = new Set(old);
          next.delete(DOMINOS_SCOPE_KEY);
          return next;
        })}>Include Domino’s Q2</button>
      </p>}
      <AccuracyOverview res={res} method={method} excludedKeys={excludedKeys} />
      <section className="mt-workspace" aria-label="Contract-quarter explorer">
        <ContractWorkbench res={res} selectedKey={contractKey} onOpen={setContractKey} />
        {contractKey ? <ContractQuarterDetail key={contractKey} res={res} contractKey={contractKey} method={method} onTrace={() => undefined} /> : <aside className="mt-inspector-empty"><h3>No reported contract-quarter selected</h3><p>Choose a scored quarter to compare each M Science estimate with Kalshi at that same publication time.</p></aside>}
      </section>
      <section className="mt-evidence-section"><h3>Evidence and robustness checks</h3><p>These graphs show the contract-level distribution, confidence range, and the effect of the far-out observation.</p><Results res={res} split={split} onSplit={setSplit} method={method} onMethod={setMethod} onTrace={() => undefined} onDrill={setContractKey} traceKey={contractKey ?? ""} excludedKeys={excludedKeys} onToggleExcluded={(key) => setExcludedKeys((old) => { const next = new Set(old); next.has(key) ? next.delete(key) : next.add(key); return next; })} onExcludeKeys={(keys) => setExcludedKeys((old) => new Set([...old, ...keys]))} onRestoreAll={() => setExcludedKeys(new Set())} /></section>
    </>}
  </div>;
}
