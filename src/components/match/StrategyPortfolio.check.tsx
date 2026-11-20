import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { Phi } from "../../lib/distribution";
import type { IndexRow, MatchIndex } from "../../lib/matchIndex";
import type { MkInput } from "../../lib/mkTests";
import { runPipeline, type PipelineResult } from "../../lib/pipeline";
import { StrategyPortfolio } from "./StrategyPortfolio";
import { Results, type KMethod, type Split } from "./Results";

const strikes = [90, 95, 100, 105, 110];
const earlier = Date.parse("2026-10-20T18:00Z") / 1000;
const closeTs = Date.parse("2026-11-15T00:00Z") / 1000;
const event = (ticker: string): IndexRow => ({
  eventTicker: `KX${ticker}-SALES`, marketTickers: strikes.map((strike) => `KX${ticker}-${strike}`),
  matchKey: `${ticker}|Demo Sales|2026|Q3`, ticker, metric: "Demo Sales", fiscalYear: 2026, fiscalQuarter: 3,
  kalshiTitle: "Synthetic sales", kalshiRulesText: "", kalshiMetricPhrase: null, strikeType: "ABOVE", strikes,
  reportTs: closeTs, closeTs, settlementTs: closeTs, settlementValue: null, labelSource: "MANUAL", labelStatus: "APPROVED",
  reviewedBy: null, reviewedAt: null, definitionNote: null, r2Paths: [],
});
const index: MatchIndex = {
  version: "synthetic", builtAt: "2026-11-01T00:00:00Z", rows: [event("ENDED"), event("OPEN")],
};
const csv = [
  "match_key,period_end_date,estimate_type,estimate_ts,mscience_estimate,consensus,reported,unit,tier",
  "ENDED|Demo Sales|2026|Q3,2026-09-30,END_OF_QUARTER,2026-10-20T18:00Z,110,105,,USD,T1",
  "ENDED|Demo Sales|2026|Q3,2026-09-30,END_OF_QUARTER,2026-11-14T18:00Z,110,105,104,USD,T1",
  "OPEN|Demo Sales|2026|Q3,2026-09-30,END_OF_QUARTER,2026-10-20T18:00Z,108,103,,USD,T1",
].join("\n");
const loadTicks = async (row: IndexRow) => strikes.map((strike, i) => {
  const p = 1 - Phi((strike - 100) / 5);
  return { marketTicker: row.marketTickers[i], strike, ticks: [{ t: earlier - 3600, p, bid: p - 0.01, ask: p + 0.01, oi: 20, vol: 400 }] };
});
const pipeline = runPipeline(csv, index, { loadTicks });

const noop = () => {};
function renderResults(res: PipelineResult, method: KMethod, split: Split = "all") {
  return renderToStaticMarkup(
    <Results res={res} method={method} excludedKeys={new Set()} onMethod={noop} split={split} onSplit={noop}
      traceKey="" onTrace={noop} onDrill={noop} onToggleExcluded={noop} onExcludeKeys={noop} onRestoreAll={noop} />,
  );
}
for (const method of ["median", "pdf"] as const) {
  test(`${method} excludes a candidate whose blocked revision reports the outcome`, async () => {
    const res = await pipeline;
    assert.deepEqual(res.rows.map(({ status, rule }) => [status, rule]), [
      ["unreported", undefined], ["blocked", "near_close"], ["unreported", undefined],
    ]);
    assert.equal(res.ingest.clean[1].A, 104);
    assert.equal(res.tests.updates.length, 0, "a blocked revision supplies no primary accuracy observation");

    const markup = renderResults(res, method);
    const candidateTable = markup.match(/aria-label="Ranked candidates table"[^>]*>(<table[\s\S]*?<\/table>)/)?.[1];
    assert.ok(candidateTable, "the ranked candidate table is present");
    assert.match(candidateTable, /KXOPEN-SALES/, "the genuinely unreported event remains ranked");
    assert.ok(!candidateTable.includes("KXENDED-SALES"), "the already reported event must stay out of the ranking");
    assert.match(markup, /Outcome already reported/);
  });
}

const header = "match_key,period_end_date,estimate_type,estimate_ts,mscience_estimate,consensus,reported,unit,tier,earnings_date";
const publication = (ticker: string, date: string, actual = "", earnings = "") =>
  `${ticker}|Demo Sales|2026|Q3,2026-09-30,END_OF_QUARTER,${date}T18:00Z,110,105,${actual},USD,T1,${earnings}`;

const blank = publication("ENDED", "2026-10-20");
const scenarios = [
  { name: "after earnings", revisions: [blank, publication("ENDED", "2026-11-15", "104", "2026-11-15")], settlementValue: null, dropped: 1 },
  { name: "duplicate", revisions: [publication("ENDED", "2026-10-20", "104"), blank], settlementValue: null, dropped: 1 },
  { name: "public settlement", revisions: [blank], settlementValue: 0, dropped: 0 },
];
for (const { name, revisions, settlementValue, dropped } of scenarios) {
  const result = runPipeline([header, ...revisions, publication("SCORED", "2026-10-20", "102")].join("\n"), {
    ...index, rows: [{ ...event("ENDED"), settlementValue }, event("SCORED")],
  }, { loadTicks });
  for (const method of ["median", "pdf"] as const) {
    test(`${method} excludes outcome evidence from ${name} without scoring the blank estimate`, async () => {
      const res = await result;
      assert.equal(res.counts.dropped, dropped);
      assert.equal(res.counts.scored, 1);
      assert.deepEqual(res.tests.updates.map(({ matchKey }) => matchKey), [res.rows.at(-1)!.key]);
      assert.equal(res.inputs.find(({ eventTicker }) => eventTicker === "KXENDED-SALES")!.A, null);
      const markup = renderResults(res, method, "T2");
      assert.match(markup, /0 contracts · 1 estimate update/, "the selected method scores just the T1 control");
      assert.match(markup, /Includes all groups/, "the strategy section identifies its scope under the T2 filter");
      assert.match(markup, /No eligible candidates/);
      assert.match(markup, /Estimated capacity \(proxy\)<\/dt><dd>\$0<small>0 contracts/);
      assert.match(markup, /Upside proxy<\/dt><dd>\$0</);
      assert.match(markup, /KXENDED-SALES<\/small><\/td><td>[^<]+<\/td><td>Outcome already reported/);
    });
  }
}

test("period comparisons use paired revisions and give each contract one vote", () => {
  const revision = (matchKey: string, day: number, M: number, C: number | null, K: number | null): MkInput => ({
    matchKey, M, C, K, A: 100, tier: "T1", sigmaK: 5, reportTs: closeTs, estimateTs: closeTs - day * 86400,
  });
  const markup = renderToStaticMarkup(<StrategyPortfolio keyDisplay={new Map()} reportedMatchKeys={new Set()} inputs={[
    revision("a", 60, 100, 110, 120), revision("a", 50, 100, 120, 140),
    revision("a", 45, 300, null, null), revision("b", 52, 110, 115, 120),
    revision("unpaired", 40, 300, null, null),
  ]} />);
  // Independent means would put M above both benchmarks. On shared revisions
  // the two contract differences are (-15, -5) pp and (-30, -10) pp.
  assert.match(markup, /M Science − consensus <b>-10 pp<\/b>/);
  assert.match(markup, /M Science − Kalshi <b>-20 pp<\/b>/);
  assert.match(markup, /2 paired contracts/);
  assert.match(markup, /95% CI/);
  assert.match(markup, /directional only/i);
});
