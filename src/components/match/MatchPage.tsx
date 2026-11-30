import { useEffect, useMemo, useState } from "react";
import { type MatchIndex, loadMatchIndex } from "../../lib/matchIndex";
import { type PipelineResult, runPipeline } from "../../lib/pipeline";
import { Backtest } from "./Backtest";
import { Decisions, reviewTiers } from "./Decisions";
import { AutoLinked, BlockedList, Funnel, funnelKeys } from "./Funnel";
import { Headline } from "./Headline";
import { LinkReview, suspectKeys, useLinkChecks } from "./LinkReview";
import { Method } from "./Method";
import { ContractQuarterDetail } from "./ContractQuarterDetail";
import { ContractWorkbench } from "./ContractWorkbench";
import { Report } from "./Report";
import { Results, type KMethod, type Split } from "./Results";
import { Upload } from "./Upload";
import "./match.css";

// Bump when a browser-resident result must be recomputed after a pipeline or
// public-data correction.  Uploads are deliberately memory-only, so HMR keeps
// the source text but would otherwise also keep a misleading old result.
const ANALYSIS_REVISION = "2026-11-13-match-coverage-reconciliation";

type BaselineAudit = {
  expectedContractQuarters: number;
  approvedMappings: number;
  withReportedOutcome: number;
  withoutReportedOutcome: number;
};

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
  const [tab, setTab] = useState<Tab>("results");
  const [reviewer, setReviewer] = useState("");

  useEffect(() => {
    let live = true;
    loadMatchIndex().then((value) => { if (!live) return; setIndex(value); setIndexState(value ? "ready" : "missing"); }).catch(() => live && setIndexState("error"));
    return () => { live = false; };
  }, []);
  useEffect(() => {
    fetch("/data/contracts/mscience_baseline_audit.json")
      .then((r) => r.ok ? r.json() : null)
      .then((value: BaselineAudit | null) => setBaseline(value))
      .catch(() => setBaseline(null));
  }, []);

  const score = async (name: string, text: string, nextIndex: MatchIndex) => {
    setBusy(true); setErr(null);
    try {
      const result = await runPipeline(text, nextIndex);
      const updates = new Map<string, number>();
      for (const row of result.rows) if (row.status === "scored" && row.k) updates.set(row.key, (updates.get(row.key) ?? 0) + 1);
      const richest = [...updates.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
      setRes(result); setFileName(name); setFileText(text); setRunIndexBuiltAt(nextIndex.builtAt); setRunRevision(ANALYSIS_REVISION); setContractKey(richest); setExcludedKeys(new Set());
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
      await score(fileName, fileText, next);
    } catch { setIndexState("error"); }
  };

  // A file remains only in this tab's memory. If Vite refreshes the app or a
  // newly built local index arrives while that memory is still available,
  // recompute instead of presenting a stale result as current coverage.
  useEffect(() => {
    if (res && fileName && fileText && index && (runIndexBuiltAt !== index.builtAt || runRevision !== ANALYSIS_REVISION) && !busy) {
      void score(fileName, fileText, index);
    }
  }, [index, fileName, fileText, res, runIndexBuiltAt, runRevision, busy]);

  const funnel = useMemo(() => (res && index ? funnelKeys(res, index) : []), [res, index]);
  const sameQuarter = useMemo(() => new Set(funnel.filter((k) => k.quarterOnKalshi && !k.linked).map((k) => k.key)), [funnel]);
  const likely = useMemo(() => (res ? [...reviewTiers(res).entries()].filter(([, t]) => t === "likely").length : 0), [res]);
  const linkRows = useLinkChecks(res);
  const suspects = useMemo(() => suspectKeys(linkRows), [linkRows]);
  const suspectsIn = suspects.filter((k) => !excludedKeys.has(k));
  const toggleExcluded = (key: string) => setExcludedKeys((old) => { const next = new Set(old); next.has(key) ? next.delete(key) : next.add(key); return next; });
  const needFile = <section className="card card-pad"><p className="muted">Choose an M Science file above first.</p></section>;

  return <div className="mt">
    <Upload index={index} indexState={indexState} busy={busy} fileName={fileName} onFile={onFile} onRerun={rerun} />
    {err && <div className="mt-warn"><b>The run stopped.</b> {err}</div>}
    <nav className="tabs mt-tabs" role="tablist" aria-label="Sections">
      {TABS.map((t) => <button key={t.id} role="tab" className="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)}>{t.label}{t.id === "matching" && res && (suspectsIn.length > 0 || likely > 0) && <span className="count">{suspectsIn.length > 0 ? `${suspectsIn.length} wrong links?` : `${likely} to check`}</span>}</button>)}
    </nav>
    {tab === "results" && (res ? <>
      {suspectsIn.length > 0 && <div className="mt-warn"><b>{suspectsIn.length} linked contract-quarters look like wrong links</b> (Kalshi settled against M Science&rsquo;s own reported number), and they are still in these numbers. <button className="btn" onClick={() => setTab("matching")}>Review them</button> <button className="btn" onClick={() => setExcludedKeys((old) => new Set([...old, ...suspectsIn]))}>Leave them out</button></div>}
      <Headline res={res} method={method} excluded={excludedKeys} />
      <details className="mt-advanced"><summary>Detailed checks: significance tests, leaving contracts out, every contract&rsquo;s numbers</summary>
        <Results res={res} split={split} onSplit={setSplit} method={method} onMethod={setMethod} onTrace={() => undefined} onDrill={(k) => { setContractKey(k); setTab("contracts"); }} traceKey={contractKey ?? ""} excludedKeys={excludedKeys} onToggleExcluded={toggleExcluded} onExcludeKeys={(keys) => setExcludedKeys((old) => new Set([...old, ...keys]))} onRestoreAll={() => setExcludedKeys(new Set())} />
      </details>
    </> : needFile)}
    {tab === "contracts" && (res ? <section className="mt-workspace" aria-label="Contract-quarter explorer">
      <ContractWorkbench res={res} selectedKey={contractKey} onOpen={setContractKey} />
      {contractKey ? <ContractQuarterDetail key={contractKey} res={res} contractKey={contractKey} method={method} onTrace={() => undefined} /> : <aside className="mt-inspector-empty"><h3>Pick a contract-quarter</h3><p>See each M Science estimate next to Kalshi at that moment, and rebuild every number by hand.</p></aside>}
    </section> : needFile)}
    {tab === "matching" && (res && index ? <>
      <LinkReview rows={linkRows} excluded={excludedKeys} onToggle={toggleExcluded} onExclude={(keys) => setExcludedKeys((old) => new Set([...old, ...keys]))} name={reviewer} onChanged={rerun} />
      <Funnel keys={funnel} likely={likely} />
      <Decisions res={res} index={index} name={reviewer} onName={setReviewer} onChanged={rerun} priority={sameQuarter} />
      <AutoLinked res={res} name={reviewer} onChanged={rerun} />
      <BlockedList keys={funnel} />
      {baseline && <p className="muted">Reference list from the PM review: {baseline.approvedMappings} of {baseline.expectedContractQuarters} contract-quarters have an approved Kalshi event.</p>}
    </> : needFile)}
    {tab === "backtest" && (res ? <Backtest res={res} excluded={excludedKeys} /> : needFile)}
    {tab === "report" && (res ? <Report res={res} method={method} excluded={excludedKeys} funnel={funnel} likely={likely} suspects={suspectsIn.length} /> : needFile)}
    {tab === "method" && <Method />}
  </div>;
}

const TABS = [
  { id: "results", label: "Results" },
  { id: "contracts", label: "Contracts" },
  { id: "matching", label: "Matching" },
  { id: "backtest", label: "Backtest" },
  { id: "report", label: "Report" },
  { id: "method", label: "How it’s calculated" },
] as const;
type Tab = typeof TABS[number]["id"];
