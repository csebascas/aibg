import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { Phi } from "../../lib/distribution";
import type { IndexRow, MatchIndex } from "../../lib/matchIndex";
import type { MkInput } from "../../lib/mkTests";
import { runPipeline, type PipelineResult } from "../../lib/pipeline";
import { StrategyPortfolio } from "./StrategyPortfolio";
import { HistoricalTradeReplay } from "./HistoricalTradeReplay";
import { defaultScopeExclusions, DOMINOS_SCOPE_KEY } from "./shared";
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
const pipeline = runPipeline(csv, index, { loadTicks, nowTs: earlier });

const noop = () => {};
function renderResults(res: PipelineResult, method: KMethod, split: Split = "all", excludedKeys = new Set<string>()) {
  return renderToStaticMarkup(
    <Results res={res} method={method} excludedKeys={excludedKeys} onMethod={noop} split={split} onSplit={noop}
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
      assert.match(markup, /0 contracts · 0 estimate updates/, "the T2 count excludes T1 control revisions");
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

test("Domino’s scope review targets only FY2026 Q2 SSS and preserves the full sample", async () => {
  const other = "DPZ|sss (y/y)|2026|Q3";
  assert.deepEqual([...defaultScopeExclusions([{ key: other }, { key: "DPZ|revenue|2026|Q2" }])], []);
  const keys = [DOMINOS_SCOPE_KEY, other];
  const input = (matchKey: string, M: number): MkInput => ({
    matchKey, M, A: 100, K: 100, C: null, sigmaK: null, tier: "T1",
  });
  const res = { ...await pipeline, inputs: [input(keys[0], 160), input(keys[1], 120)] };
  const excluded = defaultScopeExclusions(keys.map(key => ({ key })));
  assert.deepEqual([...excluded], [DOMINOS_SCOPE_KEY]);
  const filtered = renderResults(res, "pdf", "all", excluded);
  assert.match(filtered, /All 2 contract-quarters: <b>40.0 pp<\/b>/);
  assert.match(filtered, /Included 1: <b>20.0 pp<\/b>/);
  assert.match(filtered, /Restore all/);
  const full = renderResults(res, "pdf");
  assert.match(full, /2 contracts · 2 estimate updates/);
  assert.doesNotMatch(full, /Exclusion sensitivity/);
});

test("historical replay displays dollar gains, losses, abstentions and contract exclusions", async () => {
  const settled = event("REPLAY");
  const result = await runPipeline([
    header,
    "REPLAY|Demo Sales|2026|Q3,2026-09-30,END_OF_QUARTER,2026-10-20T18:00Z,110,95,104,USD,T1,",
  ].join("\n"), { ...index, rows: [settled] }, {
    loadTicks: async row => (await loadTicks(row)).map(market => ({
      ...market, closeTs, outcome: market.strike < 104 ? "yes" : "no",
      ticks: [...market.ticks, { t: earlier + 60, p: 0.56, bid: 0.55, ask: 0.58, oi: 20, vol: 80 }],
    })),
  });
  const render = (excludedKeys: Set<string>) => renderToStaticMarkup(
    <HistoricalTradeReplay rows={result.rows} excludedKeys={excludedKeys} />,
  );
  const markup = render(new Set());
  assert.match(markup, /Historical trade results by period and forecast rule/);
  const mid = markup.split("Period 2 · Mid")[1].split("</tbody>")[0];
  assert.match(mid, /M Science only[\s\S]*?\+\$8\.40/);
  assert.match(mid, /Consensus only[\s\S]*?-\$9\.00/);
  assert.match(mid, /Both agree[\s\S]*?No qualifying trade/);
  assert.match(render(new Set([result.rows[0].key])), /No qualifying historical trades/);
});

test("the portfolio excludes a closed market even without a numeric actual", async () => {
  const result = await runPipeline(csv, index, { loadTicks, nowTs: closeTs });
  const markup = renderResults(result, "median");
  assert.match(markup, /Market closed before this analysis/);
  assert.match(markup, /No eligible candidates/);
});
