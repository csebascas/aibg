// Self-check for vite-index-plugin.ts. Synthetic temp dirs, fake runner, no network, no R2.
// Run: npx esbuild scripts/idx_plugin.check.ts --bundle --platform=node --format=esm --log-level=warning | node --input-type=module
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createIdxHandler, scrub, type Runner } from "../vite-index-plugin";

const ok = (c: boolean, w: string) => { if (!c) throw new Error(`FAIL: ${w}`); };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "idxcheck-"));
const root = path.join(tmp, "repo"), cw = path.join(tmp, "client-data", "metric_crosswalk.csv");
fs.mkdirSync(path.join(root, "public/data/contracts"), { recursive: true });
const row = (o: object) => ({ ticker: "COST", fiscalYear: 2027, fiscalQuarter: 1, kalshiMetricPhrase: "total revenue", labelStatus: "PROPOSED", periodBasis: "fiscal", parseFlags: [], ...o });
const rows = [
  row({ eventTicker: "KXCOSTREV-26NOV" }),
  row({ eventTicker: "KXCOSTANN", fiscalQuarter: null, labelStatus: "UNLABELED", parseFlags: ["annual_not_quarterly"] }),
  row({ eventTicker: "KXCOSTUNC", periodBasis: "unclear" }),
  row({ eventTicker: "KXHOODX", ticker: "HOOD", fiscalQuarter: 2, labelStatus: "APPROVED" }),
];
fs.writeFileSync(path.join(root, "public/data/contracts/match_index.json"), JSON.stringify({ version: "1", builtAt: "2026-01-01T00:00:00Z", rows }));

const calls: string[][] = [];
let gate: (() => void) | null = null;
let failSub: { sub: string; line: string } | null = null; // make one script subcommand refuse
const run: Runner = async (_c, args, onLine) => {
  calls.push(args);
  if (failSub && args[1] === failSub.sub) return { code: 1, lines: [failSub.line] };
  onLine?.("hello"); 
  if (args[0].endsWith("sync_store.py") && gate === null) await new Promise<void>((r) => { gate = r; });
  return { code: 0, lines: args.includes("update") ? ["wrote x: 4 events"] : [] };
};
const handler = createIdxHandler({ root, python: "py", crosswalkPath: cw, run });
const server = http.createServer((q, s) => { q.url = q.url!.replace(/^\/api\/idx/, ""); void handler(q, s); });
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/idx`;
const J = { "content-type": "application/json" };
const post = (p: string, b: unknown, h: Record<string, string> = J) => fetch(base + p, { method: "POST", headers: h, body: JSON.stringify(b) });

let r = await fetch(base + "/status"); let j = await r.json() as any;
ok(j.counts.PROPOSED === 2 && j.counts.UNLABELED === 1 && j.counts.APPROVED === 1 && j.crosswalkExists === false && j.crosswalkPath === cw, "status");
ok((await (await fetch(base + "/candidates?ticker=COST")).json() as any[]).length === 3, "candidates by ticker");
ok((await (await fetch(base + "/candidates?ticker=COST&fy=2027&fq=1")).json() as any[]).length === 2, "candidates fy/fq filter");
ok((await fetch(base + "/candidates?ticker=co%20st")).status === 400, "bad ticker");
ok((await fetch(base + "/candidates?ticker=COST&fq=5")).status === 400, "bad fq");
ok((await fetch(base + "/status", { headers: { "sec-fetch-site": "cross-site" } })).status === 403, "cross-site blocked");
ok((await post("/approve", {}, { ...J, origin: "http://evil.example" })).status === 403, "foreign origin blocked");
ok((await post("/reject", { eventTicker: "X" }, { "content-type": "text/plain" })).status === 415, "needs json");
ok((await fetch(base + "/approve")).status === 405, "GET approve refused");

// approve validation
const good = { eventTicker: "KXCOSTREV-26NOV", mscienceMetric: "Total Revenue", by: "Ana" };
for (const bad of [{ ...good, mscienceMetric: "a|b" }, { ...good, mscienceMetric: "" }, { ...good, by: "x;rm" }, { ...good, eventTicker: "../x" }, { ...good, mscienceMetric: "x".repeat(121) }])
  ok((await post("/approve", bad)).status === 400, "rejects " + JSON.stringify(bad).slice(0, 50));
ok((await post("/approve", { ...good, eventTicker: "NOPE" })).status === 404, "unknown event");
ok((await post("/approve", { ...good, eventTicker: "KXCOSTUNC" })).status === 422, "unclear refused");
ok(calls.length === 0, "nothing spawned for refused requests");
r = await post("/approve", good);
ok(r.status === 200 && calls.length === 2, "approve runs approve then crosswalk-add");
ok(calls[1][1] === "crosswalk-add" && calls[1].includes("--ticker=COST") && calls[1].includes("--phrase=total revenue") && calls[1].includes(`--crosswalk=${cw}`), "crosswalk-add args");
ok(calls[0][1] === "approve" && calls[0].includes("--key=COST|Total Revenue|2027|Q1") && calls[0].includes("--by=Ana"), "approve key from the event's own period");
calls.length = 0;
ok((await post("/approve", { ...good, eventTicker: "KXCOSTANN" })).status === 200 && calls[0]?.includes("--key=COST|Total Revenue|2027|Q0"), "a yearly market is approved as Q0, the full fiscal year");
// a refused approve must leave NO crosswalk row behind (it used to, and then every retry with another metric was refused) and must pass the reason on
calls.length = 0; failSub = { sub: "approve", line: "--key disagrees with the ticker / period" };
r = await post("/approve", good); j = await r.json();
ok(r.status === 422 && /disagrees/.test(j.error) && calls.length === 1 && calls[0][1] === "approve", "refused approve writes no crosswalk row and returns the script's reason");
// a crosswalk clash after a good approve must not undo or hide the approval
calls.length = 0; failSub = { sub: "crosswalk-add", line: "already mapped to a different metric" };
r = await post("/approve", good); j = await r.json();
ok(r.status === 200 && j.ok && /already mapped/.test(j.warning), "crosswalk clash is a warning, not a failure");
failSub = null;
ok((await post("/reject", { eventTicker: "KXCOSTREV-26NOV", by: "Ana" })).status === 400, "reject needs a note");
ok((await post("/reject", { eventTicker: "KXCOSTREV-26NOV", by: "Ana", note: "wrong" })).status === 200, "reject");

// refresh validation + single job
for (const t of [[], ["cost"], ["A;B"], ["-x"], "COST", ["A".repeat(11)]])
  ok((await post("/refresh", { tickers: t })).status === 400, "bad tickers " + JSON.stringify(t).slice(0, 30));
calls.length = 0;
const refreshResponse = await post("/refresh", { tickers: [...Array(61).fill("COST"), "HOOD", "BRK.B"] });
ok(refreshResponse.status === 200, "refresh accepts an upload with more than sixty ticker entries");
const jid = ((await refreshResponse.json()) as any).jobId;
await new Promise((x) => setTimeout(x, 50));
ok(calls[0].slice(1).join(" ") === "pull --venue kalshi --ticker COST HOOD BRK.B", "sync args fixed");
ok((await post("/refresh", { tickers: ["COST"] })).status === 409, "second job refused");
ok((await post("/approve", good)).status === 409, "review blocked during refresh");
ok(((await (await fetch(base + "/job?id=" + jid)).json()) as any).state === "running", "running");
gate!();
for (let i = 0; i < 40; i++) { j = await (await fetch(base + "/job?id=" + jid)).json(); if (j.state !== "running") break; await new Promise((x) => setTimeout(x, 25)); }
ok(j.state === "done" && j.summary === "wrote x: 4 events" && j.lines.length <= 50, "job done");
ok(calls[1][0].endsWith("discover_kalshi_contracts.py") && calls[1].slice(1).join(" ") === "--ticker COST HOOD BRK.B", "metadata discovery ran after shared-store pull");
ok(calls[2].includes("update"), "index update ran after discovery");
// A real MScience export can contain far more than one discovery-safe batch.
// The endpoint must process it serially rather than refusing the whole refresh.
calls.length = 0;
r = await post("/refresh", { tickers: Array.from({ length: 251 }, (_, i) => `T${i}`) });
ok(r.status === 200, "251 tickers are batched");
const batchJob = ((await r.json()) as any).jobId;
for (let i = 0; i < 80; i++) { j = await (await fetch(base + "/job?id=" + batchJob)).json(); if (j.state !== "running") break; await new Promise((x) => setTimeout(x, 25)); }
ok(j.state === "done", "batched job done");
ok(calls.filter((a) => a[0].endsWith("sync_store.py")).length === 2, "two shared-store batches");
ok(calls.filter((a) => a[0].endsWith("discover_kalshi_contracts.py")).length === 2, "two discovery batches");
ok(calls.filter((a) => a.includes("update")).length === 1, "one index rebuild after all batches");
ok((await fetch(base + "/job?id=nope")).status === 404, "unknown job");
server.close();

// scrub
ok(scrub("using R2_SECRET_ACCESS_KEY=abc") .startsWith("[line hidden"), "scrub env names");
ok(!scrub("token " + "a".repeat(40)).includes("aaaa"), "scrub long tokens");

// real python: crosswalk-add (touches only the temp crosswalk)
const py = (...a: string[]) => execFileSync(fs.existsSync(".venv/bin/python") ? ".venv/bin/python" : "python3", ["scripts/kalshi_index.py", "crosswalk-add", ...a], { encoding: "utf8", stdio: "pipe" });
py("--ticker=COST", "--phrase=total revenue", "--metric=Total Revenue", `--crosswalk=${cw}`);
py("--ticker=COST", "--phrase=Total  Revenue", "--metric=Total Revenue", `--crosswalk=${cw}`); // same pair, idempotent
py("--ticker=COST", "--phrase=members", "--metric=Members", `--crosswalk=${cw}`);
const txt = fs.readFileSync(cw, "utf8");
ok(txt.split("\n").filter(Boolean).length === 3 && txt.startsWith("ticker,kalshi_metric_phrase,mscience_metric"), "crosswalk file: header + 2 rows");
let failed = false; try { py("--ticker=COST", "--phrase=members", "--metric=Other", `--crosswalk=${cw}`); } catch { failed = true; } ok(failed, "conflicting metric refused");
failed = false; try { py("--ticker=COST", "--phrase=x", "--metric=a|b", `--crosswalk=${cw}`); } catch { failed = true; } ok(failed, "pipe in metric refused");
failed = false; try { py("--ticker=COST", "--phrase=x", "--metric=M", `--crosswalk=${path.join(process.cwd(), "inside.csv")}`); } catch { failed = true; } ok(failed, "crosswalk inside repo refused");
ok(!fs.existsSync(path.join(process.cwd(), "inside.csv")), "nothing written in repo");
fs.rmSync(tmp, { recursive: true });
console.log("idx_plugin.check: ok");
