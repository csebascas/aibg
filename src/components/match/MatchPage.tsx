import { useEffect, useMemo, useRef, useState } from "react";
import { DEFAULT_ERROR_BASE, ERROR_BASES, type ErrorBase } from "../../lib/errorBase";
import { type MatchIndex, loadMatchIndex } from "../../lib/matchIndex";
import { type PipelineResult, runPipeline } from "../../lib/pipeline";
import { comparisons, K_METHODS } from "../../lib/scoring";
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
import { SortingPie } from "./SortingPie";
import { Upload } from "./Upload";
import "./match.css";

// Bump when a browser-resident result must be recomputed after a pipeline or
// public-data correction.  Uploads are deliberately memory-only, so HMR keeps
// the source text but would otherwise also keep a misleading old result.
const ANALYSIS_REVISION = "2026-11-30-error-base";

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
  const scoringRequest = useRef(0);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [contractKey, setContractKey] = useState<string | null>(null);
  const [split, setSplit] = useState<Split>("all");
  const [method, setMethod] = useState<KMethod>("median");
  const [errorBase, setErrorBase] = useState<ErrorBase>(DEFAULT_ERROR_BASE);
  const [noticeOpen, setNoticeOpen] = useState(true);
  const [excludedKeys, setExcludedKeys] = useState<Set<string>>(() => new Set());
  const [baseline, setBaseline] = useState<BaselineAudit | null>(null);
  const [tab, setTab] = useState<Tab>("results");
  const [reviewer, setReviewer] = useState("");
  const tabButtons = useRef(new Map<Tab, HTMLButtonElement>());
  const selectTab = (next: Tab) => {
    setTab(next);
    tabButtons.current.get(next)?.focus();
  };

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
    const request = ++scoringRequest.current;
    setBusy(true); setErr(null);
    try {
      const result = await runPipeline(text, nextIndex);
      if (request !== scoringRequest.current) return;
      const updates = new Map<string, number>();
      for (const row of result.rows) if (row.status === "scored" && row.k) updates.set(row.key, (updates.get(row.key) ?? 0) + 1);
      const richest = [...updates.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
      setRes(result); setFileName(name); setFileText(text); setRunIndexBuiltAt(nextIndex.builtAt); setRunRevision(ANALYSIS_REVISION); setContractKey(richest); setExcludedKeys(new Set());
    } catch (e) { if (request === scoringRequest.current) { setErr(e instanceof Error ? e.message : "The run failed."); setRes(null); } }
    finally { if (request === scoringRequest.current) setBusy(false); }
  };

  // Re-read the contract list and team approvals on every upload, so a new file never runs against a stale copy.
  const onFile = async (name: string, text: string) => {
    const next = (await loadMatchIndex().catch(() => null)) ?? index;
    if (!next) return;
    setIndex(next);
    await score(name, text, next);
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
  const linkRows = useLinkChecks(res, method);
  const suspects = useMemo(() => suspectKeys(linkRows), [linkRows]);
  const suspectsIn = suspects.filter((k) => !excludedKeys.has(k));
  const activeContractKey = useMemo(() => {
    if (!res || tab !== "contracts") return null;
    const counts = new Map<string, number>();
    for (const {row} of comparisons(res, method, undefined, errorBase)) counts.set(row.key, (counts.get(row.key) ?? 0) + 1);
    if (contractKey && counts.has(contractKey)) return contractKey;
    return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  }, [res, tab, method, errorBase, contractKey]);
  const toggleExcluded = (key: string) => setExcludedKeys((old) => { const next = new Set(old); next.has(key) ? next.delete(key) : next.add(key); return next; });
  const needFile = <section className="card card-pad"><p className="muted">Choose an M Science file above first.</p></section>;

  return <div className="mt">
    {noticeOpen && <div className="mt-warn mt-notice" role="note">
      <p><b>Testing a new error base called &ldquo;Steps&rdquo;:</b> misses measured in the size of the Kalshi ladder&rsquo;s interval (the median gap between neighbouring strikes) instead of as a % of the reported value. Results now default to <b>MASE</b> (miss &divide; the metric&rsquo;s typical change from a year earlier), with Steps as the check and the old % of reported kept for comparison. Switch with <b>Error base</b> above the Results, Contracts and Report tabs; <b>How it&rsquo;s calculated</b> explains all three.</p>
      <button type="button" className="mt-notice-close" aria-label="Dismiss this notice" onClick={() => setNoticeOpen(false)}>&times;</button>
    </div>}
    <Upload index={index} indexState={indexState} busy={busy} fileName={fileName} onFile={onFile} onRerun={rerun} corner={res ? <SortingPie res={res} /> : undefined} />
    {err && <div className="mt-warn"><b>The run stopped.</b> {err}</div>}
    <div className="tabs mt-tabs" role="tablist" aria-label="Sections" onKeyDown={(e) => {
      const i = TABS.findIndex((t) => t.id === tab);
      const last = TABS.length - 1;
      const next = e.key === "Home" ? 0 : e.key === "End" ? last :
        e.key === "ArrowLeft" ? (i + last) % TABS.length : e.key === "ArrowRight" ? (i + 1) % TABS.length : null;
      if (next === null) return;
      e.preventDefault();
      selectTab(TABS[next].id);
    }}>
      {TABS.map((t) => <button key={t.id} type="button" id={`tab-${t.id}`} ref={(button) => { if (button) tabButtons.current.set(t.id, button); else tabButtons.current.delete(t.id); }} role="tab" className="tab" aria-controls={`panel-${t.id}`} tabIndex={tab === t.id ? 0 : -1} aria-selected={tab === t.id} onClick={() => setTab(t.id)}>{t.label}{t.id === "matching" && res && (suspectsIn.length > 0 || likely > 0) && <span className="count">{suspectsIn.length > 0 ? `${suspectsIn.length} wrong links?` : `${likely} to check`}</span>}</button>)}
    </div>
    {TABS.filter((t) => t.id !== tab).map((t) => <div key={t.id} id={`panel-${t.id}`} role="tabpanel" aria-labelledby={`tab-${t.id}`} hidden />)}
    <div id={`panel-${tab}`} role="tabpanel" aria-labelledby={`tab-${tab}`} tabIndex={0}>
    {res && (tab === "results" || tab === "contracts" || tab === "report") && <div className="mt-row mt-method-control">
      <span className="mt-row" role="group" aria-label="Kalshi estimate method"><span className="muted">Kalshi estimate</span>
        <span className="seg">{K_METHODS.map((m) => <button key={m.id} type="button" aria-pressed={method === m.id} onClick={() => setMethod(m.id)}>{m.label}</button>)}</span></span>
      <span className="mt-row" role="group" aria-label="Error base"><span className="muted" title="What each miss is divided by before misses from different metrics are averaged">Error base</span>
        <span className="seg">{ERROR_BASES.map((b) => <button key={b.id} type="button" aria-pressed={errorBase === b.id} title={`Miss ÷ ${b.what}`} onClick={() => setErrorBase(b.id)}>{b.label}</button>)}</span></span>
    </div>}
    {tab === "results" && (res ? <>
      {suspectsIn.length > 0 && <div className="mt-warn"><b>{suspectsIn.length} linked contract-quarters may use different measures or units.</b> Their settlement data disagrees with the reported value. <button className="btn" onClick={() => selectTab("matching")}>Review them</button> <button className="btn" onClick={() => setExcludedKeys((old) => new Set([...old, ...suspectsIn]))}>Leave them out</button></div>}
      <Headline res={res} method={method} base={errorBase} excluded={excludedKeys} />
      <details className="mt-advanced"><summary>Detailed checks: significance tests, leaving contracts out, every contract&rsquo;s numbers</summary>
        <Results res={res} split={split} onSplit={setSplit} method={method} base={errorBase} onDrill={(k) => { setContractKey(k); selectTab("contracts"); }} traceKey={contractKey ?? ""} excludedKeys={excludedKeys} onToggleExcluded={toggleExcluded} onExcludeKeys={(keys) => setExcludedKeys((old) => new Set([...old, ...keys]))} onRestoreAll={() => setExcludedKeys(new Set())} />
      </details>
    </> : needFile)}
    {tab === "contracts" && (res ? <section className="mt-workspace" aria-label="Contract-quarter explorer">
      <ContractWorkbench res={res} method={method} base={errorBase} selectedKey={activeContractKey} onOpen={setContractKey} />
      {activeContractKey ? <ContractQuarterDetail key={activeContractKey} res={res} contractKey={activeContractKey} method={method} base={errorBase} /> : <aside className="mt-inspector-empty"><h3>No scored contract-quarters</h3><p>Choose another Kalshi estimate method or error base. MASE needs earlier reported values for the same metric; Steps works for any ladder with two or more strikes.</p></aside>}
    </section> : needFile)}
    {tab === "matching" && (res && index ? <>
      <LinkReview rows={linkRows} excluded={excludedKeys} onToggle={toggleExcluded} onExclude={(keys) => setExcludedKeys((old) => new Set([...old, ...keys]))} name={reviewer} onChanged={rerun} />
      <Funnel keys={funnel} likely={likely} />
      <Decisions res={res} index={res.index} name={reviewer} onName={setReviewer} onChanged={rerun} priority={sameQuarter} />
      <AutoLinked res={res} name={reviewer} onChanged={rerun} />
      <BlockedList keys={funnel} />
      {baseline && <p className="muted">Reference list from the PM review: {baseline.approvedMappings} of {baseline.expectedContractQuarters} contract-quarters have an approved Kalshi event.</p>}
    </> : needFile)}
    {tab === "backtest" && (res ? <Backtest res={res} excluded={excludedKeys} /> : needFile)}
    {tab === "report" && (busy || indexState !== "ready" ? <p role="status">The report will be available after the analysis finishes with the current index.</p> : res ? <Report res={res} method={method} errorBase={errorBase} excluded={excludedKeys} funnel={funnel} likely={likely} suspects={linkRows === null ? null : suspectsIn.length} analysisRevision={ANALYSIS_REVISION} indexBuiltAt={runIndexBuiltAt ?? "unavailable"} /> : needFile)}
    {tab === "method" && <Method />}
    </div>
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
