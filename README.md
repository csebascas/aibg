# M Science × Kalshi research dashboard

**Match & Test** compares M Science and Kalshi forecasts against reported company metrics. The study matches each forecast update to a Kalshi event, estimates what the market implied at the observation time, and averages the two forecasters’ errors within each company-metric fiscal period. A separate backtest simulates trades on eligible updates using historical order books.

Runs only on your machine (`127.0.0.1`). Client data stays local. Pulled public market data (the contract store) is git-ignored and shared through the team's Cloudflare R2 bucket: `python scripts/sync_store.py pull` / `push` (keys in `.env`, see the script).

Keep the original M Science files, crosswalk, and internal exports in a private local folder. Match & Test reads the selected file into the tab's memory. Downloads are local files and follow your browser's download settings. The PDF and findings JSON contain aggregate data. Contract detail, the review index, and audit exports can contain private values, reviewer details, or row-level diagnostics.

`npm run build` and `npm run desktop:build` package an explicit list of market inputs and a copy of the match index with allowed M Science metric labels and match statuses. The packaged index omits reviewer names, review timestamps, and notes. The baseline shows two aggregate counts. Regenerate any older build before sharing, and run `npm run check:distribution` to verify the packaging rule with synthetic data. Use `chmod 600 .env` for an existing local credentials file.

## Quick start

```bash
npm install
npm run dev
# open http://127.0.0.1:5173
```

When the dashboard opens, choose a local M Science CSV or TSV. The study accepts a raw export or a study-format file with one row per forecast update. Raw export timestamps are used as proxies in the accuracy study. Backtesting requires a study-format file with verified publication times. The matching workflow needs a local contract store and match index. With the market data available, build a missing index with `python scripts/kalshi_index.py build`. Use `python scripts/kalshi_index.py update` to refresh an existing index and preserve reviews.

## Kalshi contract coverage and shared R2 store

Before claiming the shared bucket has every currently discoverable quarterly Kalshi KPI contract, run the reproducible public-data loop:

```bash
python scripts/sync_store.py pull --venue kalshi
python scripts/audit_kalshi_contract_coverage.py --check
# If the audit reports gaps, fetch the indicated series/events and update the index
python scripts/kalshi_index.py update
python scripts/sync_store.py push --venue kalshi --dry-run
python scripts/sync_store.py push --venue kalshi
python scripts/audit_kalshi_contract_coverage.py --check
```

The audit checks public Kalshi IDs and the allowed `meta.json`, `raw.json`, and `prices.parquet` files only. It never reads or uploads M Science data. A clean final `--check` is the evidence that R2 is complete for the current discoverable universe.

## Research workflow

| View | What it measures |
|---|---|
| Results | Paired forecast errors, direction, timing windows and volume groups. Each contract-quarter carries equal weight in the primary analysis. |
| Contracts | Publication-level estimates, prices, and calculations under the selected Kalshi method. Excluded periods remain available for inspection. |
| Matching | Coverage, candidate links, settlement checks and manual review decisions. |
| Backtest | Simulated fills and returns on linked forecasts with verified publication times. Skip counts explain date-only inputs, unverified clocks, and missing or stale books. |
| Report | Downloadable study PDF. The agreed trading rules lead the abstract. Alternative settings appear in retrospective sensitivity analysis. |
| How it’s calculated | Variable definitions, formulas, eligibility rules and data sources. |

The Kalshi method selector applies to Results, Contracts, and the PDF. The default is the 50% threshold of the cleaned price ladder. The distribution mean is an alternative and can use a different set of forecasts.

The **error base** selector (testing since 2026-11-30) sets what each miss is divided by before misses from different metrics are averaged. It applies to the same views and to the findings JSON:

- **MASE** (default): the metric's typical change from the same period a year earlier, averaged over the latest 8 earlier periods in the M Science file. It needs at least 4 such changes. This is the mean absolute scaled error of Hyndman & Koehler (2006).
- **Steps**: the gap between neighbouring strikes on the event's Kalshi ladder (median gap). An error of 1.0 is one rung.
- **% of reported**: the original measure, |forecast − reported| ÷ |reported|. Near-zero metrics such as comps can dominate it.

Within a contract-quarter both forecasters are divided by the same number, so the base never changes who was closer on that quarter. It changes how much each quarter counts, and each base can score a different set of quarters (MASE needs about two years of earlier quarters, or five earlier full years for a full-year row). **Does the error base change the answer?** under Detailed checks compares all three, both on each base's own quarters and on only the quarters all three can score. The timing check flag and the Matching tab's settlement check stay on % of reported. A **contract-quarter** means one company, metric, and fiscal period, including a full fiscal year when the period is Q0.

Use Matching to review settlement conflicts. **Leave out** is reversible and applies to the run’s accuracy, backtest, and report. Approval or rejection updates the private working index where local write tools are available. Re-running starts a fresh set of exclusions.

Both external exports withhold performance for groups with fewer than five contributing contract-quarters. The **PDF** uses all tiers after manual exclusions and records the run ID, index version and build time, and analysis revision. Matching coverage reflects the accepted periods from the full input from 2024 onward. The **findings JSON**, available under Detailed checks in Results, uses the selected Results subgroup. It feeds the slide generator:

```bash
python scripts/make_findings_deck.py /path/to/findings_summary.json --template /path/to/template.pptx --out /path/to/findings.pptx
```

## Reproduce the report checks

Run `npm run check:research` to pass an invented CSV through the study pipeline and report generator. Set `AIBG_STUDY_PDF` to a PDF path to save that study. Run `npm run check:keys` for individual scoring, trading, and PDF checks. To inspect a synthetic report, set `AIBG_REPORT_FIXTURE_PDF` to an output PDF path when running this command. The checks cover the default trading result and caveat on page one, the sensitivity section, and small or empty samples. Run `python scripts/make_findings_deck.py --selftest` to check compatibility with current and legacy findings exports.

See [the methodology](docs/METHODOLOGY.md) for formulas and eligibility rules, and [the explanation audit](docs/EXPLANATION_AUDIT.md) for a map from dashboard claims to the code.
