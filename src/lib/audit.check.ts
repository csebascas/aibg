// Self-check for lib/audit.ts (synthetic numbers only). Run: npm run check:keys
import { AuditLog, DEFAULT_THRESHOLDS, buildManifest, newRunId, sha256Hex } from "./audit";

const ok = (cond: boolean, what: string) => { if (!cond) throw new Error(`FAIL: ${what}`); };

ok(/^\d{4}-\d{2}-\d{2}_\d{4}_[0-9a-f]{4}$/.test(newRunId()) && newRunId() !== newRunId(), "run id shape, and two differ");
const a = new AuditLog("2026-11-05_1402_a3f9");
ok(a.runId === "2026-11-05_1402_a3f9" && /^\d{4}-\d{2}-\d{2}_\d{4}_[0-9a-f]{4}$/.test(new AuditLog().runId), "run id given or generated");

const K = "AAL|Passenger Load Factor|2026|Q3";
const inputs = { period_end_date: "2026-09-30" };
a.log({ stage: "ingest", matchKey: K, action: "ACCEPTED", rule: "row_valid", inputs: {}, result: {}, reason: "ok" });
a.log({ stage: "select", matchKey: "aal | passenger  load factor|2026|q3", eventTicker: "EV1", action: "BLOCKED", rule: "fiscal_window", inputs, result: { days: 120 }, reason: "too late" });
a.log({ stage: "select", matchKey: "DAL|Seats|2026|Q3", action: "ACCEPTED", rule: "matched", inputs: {}, result: {}, reason: "ok" });
a.log({ stage: "select", action: "REJECTED", rule: "no_key", inputs: {}, result: {}, reason: "x" });
a.log({ stage: "select", matchKey: K, action: "BLOCKED", rule: "fiscal_window", inputs: {}, result: {}, reason: "again" });
ok(a.all().length === 5, "five records");
ok(a.all().every(r => r.runId === a.runId && !Number.isNaN(Date.parse(r.ts))), "ts and runId stamped");

// append-only: no edit/delete API, and outside changes don't touch the log
const view = a.all() as any[]; view.pop(); view.length = 0;
ok(a.all().length === 5, "dropping from the returned array leaves the log alone");
inputs.period_end_date = "tampered";
ok((a.all()[1].inputs as any).period_end_date === "2026-09-30", "later edits to the caller's object do not change the record");
let threw = false; try { (a.all()[0] as any).rule = "x"; } catch { threw = true; }
ok(threw || a.all()[0].rule === "row_valid", "records are frozen");
ok(!("delete" in a) && !("clear" in a) && !("edit" in a) && !("remove" in a), "no delete/edit API");

const t = a.forKey("AAL|passenger load factor|2026|Q3");
ok(t.length === 3 && t[0].stage === "ingest" && t[1].eventTicker === "EV1" && t[2].reason === "again", "forKey: normalized match, time order");
ok(a.forKey("AAL|Passenger Load|2026|Q3").length === 0, "forKey: near miss finds nothing");

const s = a.summary();
ok(s.length === 4, "summary groups by stage/action/rule");
const fw = s.find(x => x.rule === "fiscal_window")!;
ok(fw.n === 2 && fw.stage === "select" && fw.action === "BLOCKED", "summary counts");
ok(s[0].stage === "ingest" && s.reduce((x, y) => x + y.n, 0) === 5, "summary ordered by stage; counts add up");

const lines = a.toJsonl().trim().split("\n");
ok(lines.length === 5 && JSON.parse(lines[1]).rule === "fiscal_window" && a.toJsonl().endsWith("\n") && new AuditLog().toJsonl() === "", "jsonl");

// sha256 (known vectors) via crypto.subtle
ok(await sha256Hex("abc") === "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", "sha256 abc");
ok(await sha256Hex("") === "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", "sha256 empty");

const man = buildManifest({ csvHash: "h", indexVersion: "v1", runId: a.runId, thresholds: { staleHours: 12 } });
ok(man.thresholds.staleHours === 12 && man.thresholds.spreadCapCents === 10 && man.gitCommit === "unknown" && man.runId === a.runId, "manifest merges thresholds");
ok(DEFAULT_THRESHOLDS.staleHours === 24 && DEFAULT_THRESHOLDS.r2Cutoff === 0.9 && DEFAULT_THRESHOLDS.fiscalWindowDays[1] === 75 && man.thresholds !== DEFAULT_THRESHOLDS, "defaults intact");
console.log("audit.check: ok");
