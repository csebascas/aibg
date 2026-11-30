# Lead-Time Accuracy and Contract-Coverage Design

> Historical design or implementation plan. See the [current Match & Test methodology](METHODOLOGY.md) for the shipped workflow, timing windows, trading simulation, and exports.

## Intent

Determine whether M Science has a measurable accuracy advantage over the
contemporaneous Kalshi estimate earlier in the reporting cycle, without letting
frequently revised estimates count more than other company-metric quarters.
Make the set of public Kalshi quarterly KPI contracts in the shared Cloudflare
R2 store auditable and reproducible.

## Goals

- Keep the existing all-up contract-quarter comparison as the primary,
  conservative result.
- Add an exploratory breakdown by days before the company's report date.
- Score each M Science snapshot against Kalshi only at that snapshot's time.
- Give each contract-quarter at most one observation in each lead-time window.
- Report error difference, win counts, sample size, and uncertainty per window.
- Provide a read-only coverage audit identifying quarterly KPI series/contracts
  that are available from Kalshi but absent locally or from R2.
- Fetch and publish only the established public allow-list:
  `meta.json`, `raw.json`, and `prices.parquet` under `contracts/`.

## Non-goals

- Do not turn an early-window result into a causal or production marketing
  claim automatically; small samples remain directional.
- Do not upload M Science files, client values, CSV hashes, or derived client
  results to R2.
- Do not infer company ownership or metric equivalence more loosely than the
  current conservative quarterly-KPI discovery and match review rules.
- Do not replace the all-up analysis or change existing match eligibility.

## Chosen approach

Use fixed, mutually exclusive report-relative windows: **90–61, 60–31, 30–15,
14–8, and 7–3 calendar days before the report date**. Estimates made fewer than
three days before reporting remain excluded from this breakdown, matching the
existing leakage caution. An estimate is placed by its exact timestamp; a
date-only timestamp remains conservatively interpreted as 23:59 ET on that
date, as today.

For every scored snapshot, compute `daysBeforeReport` from the event report
date. Group snapshots by `(lead-time window, contract-quarter match key)` and
average the existing snapshot residuals inside each group. Run the existing
paired tests on those grouped rows. Therefore a quarter can appear once in
each window where it has an estimate, but repeated M Science updates inside one
window never receive additional statistical weight. The all-up view continues
to group only by contract-quarter, exactly as it does now.

The match page will show a compact lead-time table below the primary result,
with a detail view of the contract-quarter observations contributing to a
selected window. Empty and underpowered windows explicitly show their sample
size and directional-evidence warning; no winner headline is shown for them.

For coverage, a new audit command will build the same conservative public
quarterly-KPI series universe used by `discover_kalshi_contracts.py --all-kpi`,
enumerate its events and markets through Kalshi's public API, and compare their
IDs with both the local store and a read-only R2 listing. It emits a JSON
manifest and a human-readable summary of missing series, metadata, and price
history. The operational runbook is: pull R2, audit, discover/fetch gaps,
rebuild the index, rerun the audit, then push. A clean audit is the evidence
for saying the bucket holds all currently discoverable eligible contracts.

## Alternatives considered

- **Calendar-month buckets (January, February, March):** easy to describe but
  not comparable across companies with different fiscal/reporting calendars.
- **Every snapshot as an observation:** provides more rows but overweights
  companies and metrics M Science happens to revise often.
- **One earliest estimate per quarter only:** avoids overweighting but discards
  useful evidence about when accuracy changes.

Report-relative windows with within-window quarter averaging best answer the
early-accuracy question while retaining statistically fair weighting.

## Constraints

- All client data stays in browser memory and is never sent to the network.
- Existing R2 synchronization is additive and never deletes remote objects.
- Public API collection must retain the current rate-limit/backoff behavior.
- The app is TypeScript/React with executable `*.check.ts` self-checks; Python
  handles public-contract discovery and R2 synchronization.

## Desktop distribution

The client-facing delivery will be a **Tauri 2 desktop app** for macOS and
Windows. It bundles the production React build and stores public contract data
in the platform application-data directory, never in the install bundle or a
cloud service. The existing Vite site remains the internal development mode.

The React interface reads local contract data and accepts a M Science CSV only
through a native file picker. Its contents remain in renderer memory unless the
user explicitly exports an audit or result file. A narrowly scoped native
command layer handles only public-data work: coverage audits, R2 sync,
Kalshi discovery/fetch, index rebuilds, and explicitly requested exports. It
returns structured progress and redacted errors—not shell access or arbitrary
path execution.

The current Vite development plugin exposes local HTTP endpoints for discovery
and review. It is not a production dependency. A small TypeScript adapter will
use those endpoints in the browser build and named Tauri invokes in desktop
builds. Existing Python collectors become a versioned sidecar in the first
release: it receives structured, validated arguments and never receives M
Science contents. This preserves the current mature Kalshi rate limiting and
R2 logic without a riskier Rust rewrite.

Client installers must be signed: macOS needs Developer ID signing and
notarization, and Windows needs Authenticode signing for a credible SmartScreen
experience. Before those credentials are available, builds are internal test
artifacts rather than client-ready releases.

