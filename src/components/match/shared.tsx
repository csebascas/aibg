import { useState } from "react";
import type { PipelineRow } from "../../lib/pipeline";

// Small pieces the Match & test sections share. Nothing here stores or sends rows anywhere.

// User-selected sensitivity after reviewing the observed error. The source label does
// not establish whether this quarter's estimate covers the U.S. stores in the contract.
export const DOMINOS_SCOPE_KEY = "DPZ|sss (y/y)|2026|Q2";

export function defaultScopeExclusions(rows: ReadonlyArray<Pick<PipelineRow, "key">>) {
  return new Set(rows.some(row => row.key === DOMINOS_SCOPE_KEY) ? [DOMINOS_SCOPE_KEY] : []);
}

export const STATUS: Record<PipelineRow["status"], { icon: string; word: string; cls: string }> = {
  scored: { icon: "✓", word: "Scored", cls: "good" },
  unreported: { icon: "◔", word: "Not reported yet", cls: "mute" },
  no_contract: { icon: "–", word: "No contract", cls: "mute" },
  pending_review: { icon: "⏳", word: "Needs review", cls: "warn" },
  blocked: { icon: "⛔", word: "Blocked", cls: "bad" },
  rejected: { icon: "✕", word: "Rejected", cls: "bad" },
  dropped: { icon: "↷", word: "Older duplicate", cls: "mute" },
  k_failed: { icon: "!", word: "No market number", cls: "warn" },
};

export function StatusChip({ status }: { status: PipelineRow["status"] }) {
  const s = STATUS[status];
  return <span className={`mt-chip ${s.cls}`}><span aria-hidden>{s.icon}</span>{s.word}</span>;
}

export function CopyBtn({ text, label = "Copy" }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button className="btn" onClick={async () => {
      try { await navigator.clipboard.writeText(text); setDone(true); setTimeout(() => setDone(false), 1500); } catch { /* clipboard blocked: the text is selectable */ }
    }}>{done ? "Copied" : label}</button>
  );
}

export function CodeLine({ text }: { text: string }) {
  return <div className="mt-code"><code>{text}</code><CopyBtn text={text} /></div>;
}

export function downloadText(name: string, text: string, type = "text/plain") {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** 1234567 -> 1.23M. Base units, so counts and dollars read the same. */
export const compact = (v: number | null | undefined, digits = 3) =>
  v === null || v === undefined || !Number.isFinite(v) ? "–" : v.toLocaleString("en-US", { notation: "compact", maximumFractionDigits: digits });
export const pctTxt = (v: number | null | undefined, d = 1) => (v === null || v === undefined || !Number.isFinite(v) ? "–" : `${(v * 100).toFixed(d)}%`);
export const ppTxt = (v: number | null | undefined) => v == null || !Number.isFinite(v) ? "–" : `${(v * 100).toFixed(1)} pp`;
export const pTxt = (p: number | null | undefined) => (p === null || p === undefined ? "–" : p < 0.001 ? "<0.001" : p.toFixed(3));
export const utc = (t: number | null | undefined) => (t == null ? "–" : new Date(t * 1000).toISOString().slice(0, 16).replace("T", " ") + "Z");

/** Header row for the template. Example row uses an invented metric name. */
export const TEMPLATE_CSV =
  "match_key,period_end_date,estimate_type,estimate_ts,mscience_estimate,consensus,reported,unit,tier\n" +
  "ACME|DEMO Widgets Sold|2026|Q3,2026-09-30,END_OF_QUARTER,2026-10-15T14:30:00-04:00,1250000,1210000,,COUNT (M),T1\n" +
  "ACME|DEMO Widgets Sold|2026|Q2,2026-06-30,END_OF_QUARTER,2026-07-15T14:30:00-04:00,1180000,1160000,1200000,COUNT (M),T1\n";
