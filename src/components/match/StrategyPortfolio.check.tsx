import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { Phi } from "../../lib/distribution";
import type { IndexRow, MatchIndex } from "../../lib/matchIndex";
import { runPipeline } from "../../lib/pipeline";
import { Results } from "./Results";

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
const pipeline = runPipeline(csv, index, {
  loadTicks: async (row) => strikes.map((strike, i) => {
    const p = 1 - Phi((strike - 100) / 5);
    return { marketTicker: row.marketTickers[i], strike, ticks: [{ t: earlier - 3600, p, bid: p - 0.01, ask: p + 0.01, oi: 20, vol: 400 }] };
  }),
});

const noop = () => {};
for (const method of ["median", "pdf"] as const) {
  test(`${method} excludes a candidate whose blocked revision reports the outcome`, async () => {
    const res = await pipeline;
    assert.deepEqual(res.rows.map(({ status, rule }) => [status, rule]), [
      ["unreported", undefined], ["blocked", "near_close"], ["unreported", undefined],
    ]);
    assert.equal(res.ingest.clean[1].A, 104);
    assert.equal(res.tests.updates.length, 0, "a blocked revision supplies no primary accuracy observation");

    const markup = renderToStaticMarkup(
      <Results res={res} method={method} excludedKeys={new Set()} onMethod={noop} split="all" onSplit={noop}
        traceKey="" onTrace={noop} onDrill={noop} onToggleExcluded={noop} onExcludeKeys={noop} onRestoreAll={noop} />,
    );
    const candidateTable = markup.match(/aria-label="Ranked candidates table"[^>]*>(<table[\s\S]*?<\/table>)/)?.[1];
    assert.ok(candidateTable, "the ranked candidate table is present");
    assert.match(candidateTable, /KXOPEN-SALES/, "the genuinely unreported event remains ranked");
    assert.ok(!candidateTable.includes("KXENDED-SALES"), "the already reported event must stay out of the ranking");
    assert.match(markup, /Outcome already reported/);
  });
}
