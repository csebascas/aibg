import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "aibg-distribution-check-")));
const configFile = fileURLToPath(new URL("../vite.config.ts", import.meta.url));
const write = (file, value) => {
  const target = path.join(root, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, typeof value === "string" ? value : JSON.stringify(value));
};
const output = (file) => path.join(root, "dist", file);
const publicData = "public/data";
const indexFile = "data/contracts/match_index.json";
const baselineFile = "data/contracts/mscience_baseline_audit.json";
const syntheticRows = [{
  eventTicker: "SYNTHETIC-Q1", ticker: "SYNTH", metric: "Paid accounts", matchKey: "SYNTH|Paid accounts|2026|Q1",
  fiscalYear: 2026, fiscalQuarter: 1, labelStatus: "APPROVED", strikeType: "ABOVE",
  strikes: [100], marketTickers: ["SYNTHETIC-Q1-100"], r2Paths: ["kalshi/SYNTHETIC-Q1-100"],
  reviewedBy: "PRIVATE REVIEWER", definitionNote: "PRIVATE NOTE", reviewedAt: "PRIVATE TIME", extra: "PRIVATE EXTRA",
}];

try {
  write("index.html", '<script type="module" src="/app.js"></script>');
  write("app.js", 'document.title = "Distribution check";');
  write(`public/${indexFile}`, { version: "1", builtAt: "2026-01-01", rows: syntheticRows, extra: "PRIVATE INDEX" });
  write("public/match_approvals.json", { version: 1, approvals: [{ eventTicker: "SYNTHETIC-Q1", status: "APPROVED", ticker: "SYNTH", fiscalYear: 2026, fiscalQuarter: 1, metricSha256: "a".repeat(64), by: "PRIVATE REVIEWER", at: "PRIVATE TIME" }] });
  write(`public/${baselineFile}`, { approvedMappings: 1, expectedContractQuarters: 2, rows: [{ note: "PRIVATE BASELINE" }] });
  const marketInputs = [
    "contracts/kalshi/SYNTHETIC-Q1-100/meta.json", "contracts/kalshi/SYNTHETIC-Q1-100/prices.parquet",
    "contracts/kalshi/SYNTHETIC-Q1-100/book.json", "contracts/polymarket/synth/meta.json",
    "contracts/index.json", "markets.json", "priors.json", "events/SYNTH-2026-01-01.json", "tickers/SYNTH.json",
  ];
  for (const file of marketInputs) write(`${publicData}/${file}`, "public market input");
  const excluded = [
    "private-report.pdf", "data/findings_summary.json", "data/contracts/private-audit.json",
    "data/contracts/kalshi/SYNTHETIC-Q1-100/raw.json", "data/contracts/kalshi/SYNTHETIC-Q1-100/export.csv",
    "data/contracts/kalshi/linked-market/meta.json", "data/tickers/LINK.json",
  ];
  for (const file of excluded.slice(0, -2)) write(`public/${file}`, "PRIVATE FILE");
  write("private/meta.json", "PRIVATE SYMLINK");
  fs.symlinkSync(path.join(root, "private"), path.join(root, publicData, "contracts/kalshi/linked-market"), "dir");
  fs.symlinkSync(path.join(root, "private/meta.json"), path.join(root, publicData, "tickers/LINK.json"));
  write("dist/data/private-existing.json", "PRIVATE OLD BUILD");

  await build({ root, configFile, logLevel: "silent" });
  const packaged = JSON.parse(fs.readFileSync(output(indexFile), "utf8"));
  assert.equal(packaged.rows[0].matchKey, syntheticRows[0].matchKey);
  assert.equal(packaged.rows[0].metric, syntheticRows[0].metric);
  assert.equal(packaged.rows[0].labelStatus, "APPROVED");
  assert.deepEqual(packaged.rows[0].r2Paths, syntheticRows[0].r2Paths);
  assert.doesNotMatch(JSON.stringify(packaged), /PRIVATE/);
  assert.deepEqual(JSON.parse(fs.readFileSync(output(baselineFile), "utf8")), { approvedMappings: 1, expectedContractQuarters: 2 });
  const approvalsOut = fs.readFileSync(output("match_approvals.json"), "utf8");
  assert.equal(JSON.parse(approvalsOut).approvals[0].metricSha256, "a".repeat(64));
  assert.doesNotMatch(approvalsOut, /PRIVATE/);
  for (const file of marketInputs) assert.ok(fs.existsSync(output(`data/${file}`)), file);
  for (const file of [...excluded, "data/private-existing.json"]) assert.ok(!fs.existsSync(output(file)), file);
  const source = JSON.parse(fs.readFileSync(path.join(root, "public", indexFile), "utf8"));
  assert.deepEqual(source.rows, syntheticRows);
  console.log("OK  distribution assets preserve public market inputs and omit internal review material");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
