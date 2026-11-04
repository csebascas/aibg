// Audit log: one record per decision, append-only. Client rows are referenced by match key and rule name only,
// never by raw cell text (same rule as estimatesFromCsv errors). Kept in memory; toJsonl() is the export.
import { normalizeKey } from "./keys";

export type AuditAction = "ACCEPTED" | "REJECTED" | "BLOCKED" | "ADJUSTED" | "FLAGGED" | "COMPUTED";
export type AuditStage = "label" | "ingest" | "select" | "prices" | "distribution" | "estimate" | "analysis";
export interface AuditRecord {
  ts: string; runId: string; stage: AuditStage; matchKey?: string; eventTicker?: string; action: AuditAction;
  rule: string; inputs: Record<string, unknown>; result: Record<string, unknown>; reason: string;
}

const STAGE_ORDER: AuditStage[] = ["label", "ingest", "select", "prices", "distribution", "estimate", "analysis"];

// 2026-11-05_1402_a3f9 (New York clock, like the outline's example; the suffix keeps two runs in one minute apart)
export const newRunId = (): string => {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", hourCycle: "h23",
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(new Date()).map(x => [x.type, x.value]));
  const rnd = new Uint8Array(2); globalThis.crypto.getRandomValues(rnd);
  return `${p.year}-${p.month}-${p.day}_${p.hour}${p.minute}_${Array.from(rnd, b => b.toString(16).padStart(2, "0")).join("")}`;
};

export class AuditLog {
  readonly runId: string;
  #records: AuditRecord[] = [];
  constructor(runId?: string) { this.runId = runId ?? newRunId(); }

  // Copies the record (and freezes it) so later edits to the caller's objects cannot rewrite history.
  log(r: Omit<AuditRecord, "ts" | "runId">): void {
    const rec = JSON.parse(JSON.stringify({ ts: new Date().toISOString(), runId: this.runId, ...r })) as AuditRecord;
    this.#records.push(Object.freeze(rec));
  }

  all(): readonly AuditRecord[] { return this.#records.slice(); }

  // Insertion order = time order.
  forKey(matchKey: string): AuditRecord[] {
    const want = normalizeKey(matchKey);
    return this.#records.filter(r => r.matchKey !== undefined && normalizeKey(r.matchKey) === want);
  }

  summary(): { stage: AuditStage; action: AuditAction; rule: string; n: number }[] {
    const m = new Map<string, { stage: AuditStage; action: AuditAction; rule: string; n: number }>();
    for (const r of this.#records) {
      const id = `${r.stage}\u0000${r.action}\u0000${r.rule}`;
      const e = m.get(id); if (e) e.n++; else m.set(id, { stage: r.stage, action: r.action, rule: r.rule, n: 1 });
    }
    return [...m.values()].sort((a, b) => STAGE_ORDER.indexOf(a.stage) - STAGE_ORDER.indexOf(b.stage) || a.action.localeCompare(b.action) || a.rule.localeCompare(b.rule));
  }

  toJsonl(): string { return this.#records.map(r => JSON.stringify(r)).join("\n") + (this.#records.length ? "\n" : ""); }
}

export interface Thresholds { staleHours: number; spreadCapCents: number; r2Cutoff: number; fiscalWindowDays: [number, number]; volumeSplit: "median" }
export const DEFAULT_THRESHOLDS: Thresholds = { staleHours: 24, spreadCapCents: 10, r2Cutoff: 0.9, fiscalWindowDays: [0, 75], volumeSplit: "median" };

export interface RunManifest { runId: string; csvHash: string; indexVersion: string; gitCommit: string; thresholds: Thresholds; createdAt: string }

// csvHash is a hash only, never the contents. The browser can't know the git commit, so it defaults to "unknown".
export async function sha256Hex(text: string): Promise<string> {
  const d = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(d), b => b.toString(16).padStart(2, "0")).join("");
}

export function buildManifest(p: { csvHash: string; indexVersion: string; runId: string; thresholds?: Partial<Thresholds>; gitCommit?: string }): RunManifest {
  return { runId: p.runId, csvHash: p.csvHash, indexVersion: p.indexVersion, gitCommit: p.gitCommit ?? "unknown",
    thresholds: { ...DEFAULT_THRESHOLDS, ...p.thresholds }, createdAt: new Date().toISOString() };
}
