# Match & Test explanation audit

Use this map to check the live explanations against the implementation. The [README](../README.md) covers how to run the study, and the [methodology](METHODOLOGY.md) defines the rules and formulas.

| What a reader sees | Where the number or decision comes from |
|---|---|
| Import counts and timestamps | [Ingest](../src/lib/ingest.ts) converts long-form exports into candidate estimate updates and validates them. [Price sampling](../src/lib/prices.ts) applies the previous-day cutoff for date-only records. |
| Matching coverage and settlement flags | [Selection](../src/lib/select.ts) applies approval, automatic linking, timing and unit rules. The [funnel](../src/components/match/Funnel.tsx) counts distinct periods from 2024 onward. [Settlement review](../src/components/match/LinkReview.tsx) checks linked periods with a reported outcome, including zero, even when forecast accuracy is unavailable. |
| Selected market forecast and accuracy | [Scoring](../src/lib/scoring.ts) selects the Kalshi method for Results, Contracts, and the PDF. [Paired tests](../src/lib/mkTests.ts) calculate errors on matched publications and average those errors within each period. Each period contributes equal weight. Every miss is divided by the selected [error base](../src/lib/errorBase.ts): MASE (default, from earlier reported values in the file), Steps (Kalshi ladder spacing) or % of reported. The [pipeline](../src/lib/pipeline.ts) attaches each publication's Steps and MASE scale. Zero actuals are excluded only from % of reported. A zero market forecast is eligible. |
| Timing and trading-volume groups | [Breakouts](../src/lib/breakouts.ts) use the shared timing windows and rank periods by mean cumulative ladder volume for the headline and PDF. The detailed Results high-volume selection uses the separate publication volume tags. |
| Backtest eligibility and returns | The [publication loader](../src/lib/publications.ts) starts with linked updates after exclusions. The [simulator](../src/lib/backtest.ts) applies clock, ladder, and order-book rules, then separately counts selections, fills, and resolved fills. It can trade without a usable Kalshi forecast or reported value if a stored market outcome resolves the fill. |
| PDF and slide inputs | The [report tab](../src/components/match/Report.tsx) assembles all-tier results, waits for settlement review, and passes the current run to the [PDF generator](../src/lib/report.ts). The [Results export](../src/components/match/Results.tsx) follows the detailed subgroup. Both use the shared five-quarter performance threshold. |
| Packaged data | The [distribution allowlist](../vite-distribution-assets.ts) selects market files and match fields for the build, removes reviewer details, and keeps two baseline counts. |

## How to verify

Run `npm run check:research` for the synthetic study and PDF, `npm run check:keys` for the individual rules (including `errorBase.check.ts`, whose MASE reference values come from an independent brute-force calculation), and `npm run check:distribution` for the packaging allowlist. These checks use synthetic records. Real coverage depends on the local contract store, and raw export timestamps remain proxies for when forecasts became available.
