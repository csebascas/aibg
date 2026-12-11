// Exercise the real CSV -> matching -> accuracy/backtest -> shareable PDF path with invented observations.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { funnelKeys } from "../src/components/match/Funnel";
import { gatherReport } from "../src/components/match/Report";
import type { IndexRow, MatchIndex } from "../src/lib/matchIndex";
import { runPipeline } from "../src/lib/pipeline";
import { buildReportPdf } from "../src/lib/report";

const day = 86400;
const reportDay = Date.UTC(2026, 10, 15) / 1000;
const strikes = [90, 100, 110];
const index: MatchIndex = { version: "synthetic-1", builtAt: "2026-11-16T00:00:00Z", rows: [] };
const csv = ["match_key,period_end_date,estimate_type,estimate_ts,mscience_estimate,consensus,reported,unit,tier"];
const assets = new Map<string, unknown>();
const iso = (t: number) => new Date(t * 1000).toISOString();

for (let i = 0; i < 18; i++) {
  const ticker = "DEMO" + String.fromCharCode(65 + i);
  const key = `${ticker}|Simulated units|2026|Q3`;
  const eventTicker = "SIM-" + ticker;
  const marketTickers = strikes.map((x) => eventTicker + "-" + x);
  const event: IndexRow = {
    ticker, eventTicker, metric: "Simulated units", matchKey: key, marketTickers,
    r2Paths: marketTickers.map((id) => "kalshi/" + id), strikes, strikeType: "ABOVE",
    kalshiTitle: "Synthetic unit count", kalshiMetricPhrase: "Simulated units", kalshiRulesText: "",
    fiscalYear: 2026, fiscalQuarter: 3, reportTs: reportDay, closeTs: reportDay,
    settlementTs: reportDay + day, settlementValue: null, labelSource: "PARSER",
    labelStatus: "APPROVED", reviewedBy: null, reviewedAt: null, definitionNote: null,
  };
  index.rows.push(event);
  const actual = 97 + i % 9;
  const t = reportDay - [45, 21, 6][i % 3] * day;
  for (const revision of [0, 1]) {
    const asOf = iso(t + revision * 3600);
    const timestamp = i === 17 && revision === 0 ? asOf.slice(0, 10) : asOf;
    csv.push([key, "2026-09-30", "END_OF_QUARTER", timestamp, 99 + i % 4 + revision,
      101, actual, "COUNT (#)", "T1"].join(","));
  }
  strikes.forEach((strike, k) => {
    const path = "/data/contracts/kalshi/" + marketTickers[k];
    assets.set(path + "/meta.json", { strike, outcome: actual > strike ? "yes" : "no" });
    const mid = [84, 49, 15][k];
    const snaps = [t, t + 3600].map((at, rev) => [at - 60, [mid - 3 + rev], [100], [mid + 3 + rev], [100]]);
    assets.set(path + "/book.json", { from: t - day, to: t + day, complete: true, snaps });
  });
}
globalThis.fetch = async (url) => {
  assert.equal(typeof url, "string");
  assert.ok(assets.has(String(url)), "Unexpected request outside synthetic market fixtures");
  return Response.json(assets.get(String(url)));
};
const res = await runPipeline(csv.join("\n"), index, { loadTicks: async (event) => {
  const i = index.rows.indexOf(event);
  if (i === 16) throw new Error("Synthetic event with books and no candles");
  const t = reportDay - [45, 21, 6][i % 3] * day;
  return strikes.map((strike, k) => ({
    marketTicker: event.marketTickers[k], strike,
    ticks: [t - day, t - 60, t + 3540].map((at, revision) => ({ t: at, p: [0.82, 0.44 + i / 250 + revision * .005, 0.16][k],
      bid: null, ask: null, vol: 15 + i * 10, oi: 100 })),
  }));
} });
const summary = await gatherReport({ res, method: "median", errorBase: "pct", excluded: new Set(), funnel: funnelKeys(res, index),
  likely: 0, suspects: 0, analysisRevision: "synthetic-study", indexBuiltAt: index.builtAt }, new Date("2026-11-30T00:00:00Z"));
assert.equal(summary.accuracy.quarters, 17);
assert.equal(summary.accuracy.estimates, 34);
assert.equal(summary.backtest?.variants.length, 6);
const baseline = summary.backtest.variants[summary.backtest.standard];
assert.equal(baseline.publications, 36);
// Row 17's first revision has only a date: it trades at 11:59 p.m. New York on that date (backtest.ts, METHODOLOGY 7c).
assert.equal(baseline.selected, 36);
assert.equal(baseline.assumedTime, 1);
assert.equal(baseline.settledQuarters, 18);
assert.equal(baseline.settled, 35); // the date-only update is selected; one selected update does not settle in this synthetic set
// Same study under the other bases. Every ladder is 90/100/110 (Steps = 10); the file has no earlier years, so MASE scores nothing.
const steps = await gatherReport({ res, method: "median", errorBase: "steps", excluded: new Set(), funnel: funnelKeys(res, index),
  likely: 0, suspects: 0, analysisRevision: "synthetic-study", indexBuiltAt: index.builtAt }, new Date("2026-11-30T00:00:00Z"));
assert.equal(steps.errorBase, "steps");
assert.equal(steps.accuracy.quarters, 17);
assert.equal(steps.accuracy.mCloser + steps.accuracy.kCloser + steps.accuracy.ties, summary.accuracy.mCloser + summary.accuracy.kCloser + summary.accuracy.ties);
assert.equal(steps.accuracy.mCloser, summary.accuracy.mCloser, "the base never changes who was closer");
const mase = await gatherReport({ res, method: "median", errorBase: "mase", excluded: new Set(), funnel: funnelKeys(res, index),
  likely: 0, suspects: 0, analysisRevision: "synthetic-study", indexBuiltAt: index.builtAt }, new Date("2026-11-30T00:00:00Z"));
assert.equal(mase.accuracy.quarters, 0);
for (const s of [steps, mase]) assert.ok((await buildReportPdf({ ...s, synthetic: true })).length > 10000);
const bytes = await buildReportPdf({ ...summary, synthetic: true });
assert.ok(bytes.length > 10000);
if (process.env.AIBG_STUDY_PDF) writeFileSync(process.env.AIBG_STUDY_PDF, bytes);
console.log("Synthetic study passed. 36 publications, 17 accuracy quarters, 18 simulated trading quarters.");
