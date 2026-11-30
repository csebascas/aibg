# Lead-Time Accuracy and Contract Coverage Implementation Plan

> Historical design or implementation plan. See the [current Match & Test methodology](../../METHODOLOGY.md) for the shipped workflow, timing windows, trading simulation, and exports.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add statistically fair report-relative accuracy analysis and a reproducible audit that verifies Cloudflare R2 contains all currently discoverable eligible Kalshi quarterly KPI contracts.

**Architecture:** Extend the existing residual layer with report-relative timing and a grouping key so lead-time results reuse the established paired-test machinery without changing the main contract-quarter result. Add a Python coverage-audit command that uses the same conservative series discovery policy as `--all-kpi`, compares public Kalshi IDs with local/R2 stores, and produces a non-client manifest.

**Tech Stack:** TypeScript, React 18, existing executable TypeScript self-checks, Python 3, requests, boto3, Cloudflare R2/S3 API.

**Spec:** `docs/lead-time-accuracy-design.md`

## Global Constraints

- Client M Science data remains browser-memory-only and is never sent to R2 or any network endpoint.
- Lead-time windows are 90–61, 60–31, 30–15, 14–8, and 7–3 days before the event report date.
- One contract-quarter contributes once per lead-time window, by averaging its valid snapshots in that window.
- Main all-up grouping and eligibility rules remain unchanged.
- R2 publication remains limited to `meta.json`, `raw.json`, and `prices.parquet` below `contracts/`; no deletes.
- Discovery must retain current conservative company ownership and API rate-limit behavior.
- Desktop releases are Tauri 2 bundles for macOS and Windows; the Vite site remains development-only.
- Desktop sidecar arguments are structured and allow-listed; no renderer-to-shell bridge or arbitrary filesystem path execution.
- Installed apps store only public contract data in platform app-data; M Science CSV contents remain in memory unless explicitly exported.

## Review Focus

- Date-only estimate timestamps must be bucketed from their existing conservative ET interpretation; test in Task 1.
- An estimate without a trustworthy event report date must remain out of lead-time results, with a visible reason; test in Task 2.
- Multiple snapshots for a contract in the same window must yield one observation, while snapshots in separate windows yield one each; test in Task 2.
- Estimates fewer than three days before a report must not appear in a lead-time window; test in Task 2.
- A bucket object with a valid name but missing `prices.parquet` must be reported as incomplete rather than complete; test in Task 4.
- Desktop command requests containing arbitrary paths, shell text, or CSV data must be rejected before sidecar launch; test in Task 7.

---

### Task 1: Expose report-relative timing in the pipeline

**Files:**
- Modify: `src/lib/pipeline.ts`
- Modify: `src/lib/mkTests.ts`
- Modify: `src/lib/mkTests.check.ts`

**Interfaces:**
- Consumes: matched `MsRow`, `IndexRow.reportDate` (or the canonical event report timestamp), and `KResult`.
- Produces: `MkInput.reportTs: number | null` and `Resid.daysBeforeReport: number | null`.

- [ ] **Step 1: Write failing residual tests**

Add synthetic assertions showing a timestamp 61.5 days before a report produces `61.5`, and null report time produces null.

- [ ] **Step 2: Run the self-check to verify it fails**

Run: `npx esbuild src/lib/mkTests.check.ts --bundle --platform=node --format=esm --log-level=warning | node --input-type=module`

Expected: FAIL because timing fields are absent.

- [ ] **Step 3: Add timing fields to `MkInput` and `Residual`**

Calculate `daysBeforeReport = (reportTs - estimateTs) / 86400` only when both timestamps are finite. Thread the exact effective estimate timestamp and the event report timestamp through `runPipeline`; do not substitute market close time.

- [ ] **Step 4: Run the self-check to verify it passes**

Run: `npx esbuild src/lib/mkTests.check.ts --bundle --platform=node --format=esm --log-level=warning | node --input-type=module`

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/pipeline.ts src/lib/mkTests.ts src/lib/mkTests.check.ts
git commit -m "feat: retain report-relative estimate timing"
```

### Task 2: Compute lead-time groups without changing the primary result

**Files:**
- Modify: `src/lib/mkTests.ts`
- Modify: `src/lib/mkTests.check.ts`

**Interfaces:**
- Consumes: `Resid.daysBeforeReport` from Task 1.
- Produces: `LEAD_TIME_WINDOWS`, `leadTimeLabel(daysBeforeReport: number): string | null`, and `leadTimeResults(inputs: MkInput[]): LeadTimeGroupResult[]`.

- [ ] **Step 1: Write failing grouping tests**

Use one synthetic contract with two snapshots in 30–15 days and one in 60–31 days. Assert exactly one grouped row in each applicable window, the within-window average is used, 2.9-day and null-report snapshots are excluded, and `runMkTests` keeps its current all-up output.

- [ ] **Step 2: Run the self-check to verify it fails**

Run: `npx esbuild src/lib/mkTests.check.ts --bundle --platform=node --format=esm --log-level=warning | node --input-type=module`

Expected: FAIL because lead-time exports are absent.

- [ ] **Step 3: Implement `leadTimeResults(inputs: MkInput[]): LeadTimeGroupResult[]`**

Use intervals `(60, 90]`, `(30, 60]`, `(14, 30]`, `(7, 14]`, and `[3, 7]` represented and labelled as 90–61, 60–31, 30–15, 14–8, 7–3. Reuse `residuals`, group by `window.label + matchKey`, call `aggregateContracts` on each window's rows, then construct statistics with the same group-summary helper used by `runMkTests`. Return excluded timing counts separately.

- [ ] **Step 4: Run the self-check to verify it passes**

Run: `npx esbuild src/lib/mkTests.check.ts --bundle --platform=node --format=esm --log-level=warning | node --input-type=module`

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/mkTests.ts src/lib/mkTests.check.ts
git commit -m "feat: analyze accuracy by report lead time"
```

### Task 3: Present the lead-time results and document methodology

**Files:**
- Modify: `src/lib/pipeline.ts`
- Modify: `src/components/match/Results.tsx`
- Modify: `docs/METHODOLOGY.md`

**Interfaces:**
- Consumes: `PipelineResult.leadTime` populated with `LeadTimeGroupResult[]`.
- Produces: a compact lead-time table and expandable window detail in the match results page.

- [ ] **Step 1: Add a render-focused test or fixture assertion**

Extend an existing pipeline self-check or create a focused pure view-model helper test proving all five ordered labels are returned, including empty windows and the timing-exclusion counts.

- [ ] **Step 2: Run the relevant check to verify it fails**

Run: `npm run check:keys`

Expected: FAIL because `PipelineResult.leadTime` is not populated or the view model does not exist.

- [ ] **Step 3: Thread results and render the summary**

Populate `leadTime` once in `runPipeline`. In `Results.tsx`, add an “Accuracy by timing” section after the primary result: one row per fixed window, N contract-quarters, mean MScience-minus-Kalshi error, MScience/Kalshi win counts, 95% interval, and a directional warning below 30. Make rows with no report date or late estimates visibly counted as excluded. Keep all-up outputs unchanged.

- [ ] **Step 4: Update `docs/METHODOLOGY.md`**

Describe report-relative windows, within-window contract-quarter averaging, exclusions, and the exploratory/non-marketing-claim constraint. Update the pipeline overview and changelog.

- [ ] **Step 5: Run verification**

Run: `npm run typecheck && npm run check:keys && npm run build`

Expected: all commands exit 0.

- [ ] **Step 6: Commit**

```bash
git add src/lib/pipeline.ts src/components/match/Results.tsx docs/METHODOLOGY.md
git commit -m "feat: show accuracy by report lead time"
```

### Task 4: Add a read-only Kalshi/R2 completeness audit

**Files:**
- Create: `scripts/audit_kalshi_contract_coverage.py`
- Create: `scripts/test_audit_kalshi_contract_coverage.py`
- Modify: `README.md`
- Modify: `docs/METHODOLOGY.md`

**Interfaces:**
- Consumes: public Kalshi Financials series/events/markets, local `contract_store`, and R2 credentials read through the existing `sync_store.env()` logic.
- Produces: `public/data/contracts/coverage_audit.json` locally (git-ignored) plus a stdout summary; `--check` exits nonzero when gaps remain and never mutates stores.

- [ ] **Step 1: Write failing Python unit tests**

Test pure comparison functions with synthetic public market IDs and synthetic local/R2 object keys. Assert a complete contract needs all three permitted files, a contract absent from R2 is reported, and non-allow-listed keys are ignored.

- [ ] **Step 2: Run the test to verify it fails**

Run: `.venv/bin/python -m unittest scripts/test_audit_kalshi_contract_coverage.py`

Expected: FAIL because the audit module does not exist.

- [ ] **Step 3: Implement `audit_kalshi_contract_coverage.py`**

Import the existing `Api`, `quarterly_kpi_series`, and R2 config/listing helpers rather than duplicating owner matching or credentials. Enumerate all eligible series/events/markets, map each public market ticker to its local Kalshi contract directory, compare file completeness in local and R2, write a public-only manifest with discovery timestamp/counts/gaps, and support `--check`, `--json PATH`, `--sleep`, and `--no-r2`.

- [ ] **Step 4: Run the unit test to verify it passes**

Run: `.venv/bin/python -m unittest scripts/test_audit_kalshi_contract_coverage.py`

Expected: PASS.

- [ ] **Step 5: Document the operational runbook**

In `README.md` and methodology, document `pull → audit → discover/fetch gaps → rebuild index → audit --check → push`, explicitly stating that a clean audit is the completion criterion and that it does not assess M Science matching.

- [ ] **Step 6: Commit**

```bash
git add scripts/audit_kalshi_contract_coverage.py scripts/test_audit_kalshi_contract_coverage.py README.md docs/METHODOLOGY.md
git commit -m "feat: audit Kalshi contract coverage before R2 sync"
```

### Task 5: Reconcile the live public contract store and publish gaps

**Files:**
- Generated locally: `public/data/contracts/coverage_audit.json`
- Generated locally: `public/data/contracts/**/{meta.json,raw.json,prices.parquet}`

**Interfaces:**
- Consumes: Task 4 audit command and existing discovery/fetch/sync commands.
- Produces: a clean `--check` audit against R2 after a successful additive sync.

- [ ] **Step 1: Pull current shared data**

Run: `python scripts/sync_store.py pull --venue kalshi`

Expected: completes without overwriting a newer local public file.

- [ ] **Step 2: Run the read-only audit**

Run: `python scripts/audit_kalshi_contract_coverage.py --check`

Expected: reports exact missing series/contracts/files and exits nonzero if any exist.

- [ ] **Step 3: Discover and fetch only reported gaps**

Use the audit manifest to pass explicit series/event identifiers to the established discovery/fetch scripts. Preserve their rate limiting; inspect errors and rerun only incomplete items.

- [ ] **Step 4: Rebuild and re-audit**

Run: `python scripts/kalshi_index.py update && python scripts/audit_kalshi_contract_coverage.py --check`

Expected: audit exits 0 before publication; otherwise report the remaining public API gaps rather than claiming completeness.

- [ ] **Step 5: Preview then publish public contract files**

Run: `python scripts/sync_store.py push --venue kalshi --dry-run`, inspect paths, then `python scripts/sync_store.py push --venue kalshi`.

Expected: only allow-listed public paths are uploaded and R2 never has files deleted.

- [ ] **Step 6: Verify the bucket state**

Run: `python scripts/audit_kalshi_contract_coverage.py --check`

Expected: exit 0 and a manifest showing no R2 gaps.

### Task 6: Establish a desktop-safe app boundary

**Files:**
- Create: `src/lib/desktop.ts`
- Modify: `src/components/match/idxApi.ts`
- Modify: `src/components/match/Upload.tsx`
- Modify: `vite.config.ts`
- Test: `src/lib/desktop.check.ts`

**Interfaces:**
- Consumes: browser fetch routes during development and Tauri's typed invoke API at runtime.
- Produces: `desktopApi(): DesktopApi | null`, `refreshKalshi(request: RefreshRequest): Promise<RefreshResult>`, and `pickMscienceFile(): Promise<{ name: string; text: string } | null>`.

- [ ] **Step 1: Write failing adapter tests**

Test environment detection and assert every desktop operation maps to a named, fixed command with a validated request shape—never a shell string.

- [ ] **Step 2: Run the self-check to verify it fails**

Run: `npx esbuild src/lib/desktop.check.ts --bundle --platform=node --format=esm --log-level=warning | node --input-type=module`

Expected: FAIL because the desktop adapter does not exist.

- [ ] **Step 3: Implement a dual-mode TypeScript adapter**

Move direct `/api/idx/*` access and browser file-input handling behind the adapter. Keep browser behavior unchanged; use typed Tauri invokes/file dialog only when the Tauri runtime is present. Do not make Vite API endpoints a production-build dependency.

- [ ] **Step 4: Run verification**

Run: `npm run typecheck && npx esbuild src/lib/desktop.check.ts --bundle --platform=node --format=esm --log-level=warning | node --input-type=module`

Expected: both commands exit 0.

- [ ] **Step 5: Commit**

```bash
git add src/lib/desktop.ts src/lib/desktop.check.ts src/components/match/idxApi.ts src/components/match/Upload.tsx vite.config.ts
git commit -m "refactor: add desktop-safe app adapter"
```

### Task 7: Create the Tauri shell and constrained commands

**Files:**
- Create: `src-tauri/Cargo.toml`
- Create: `src-tauri/tauri.conf.json`
- Create: `src-tauri/capabilities/default.json`
- Create: `src-tauri/src/main.rs`
- Create: `src-tauri/src/commands.rs`
- Create: `src-tauri/src/commands_test.rs`
- Modify: `package.json`
- Modify: `.gitignore`

**Interfaces:**
- Consumes: `RefreshRequest` and coverage/sync action types from Task 6.
- Produces: named Tauri commands `pick_mscience_file`, `refresh_kalshi`, `audit_contract_coverage`, `export_text`, and `app_data_status`.

- [ ] **Step 1: Write failing Rust command-validation tests**

Test that an invalid ticker, unapproved action, non-allow-listed output path, and a request containing CSV text are rejected before sidecar launch.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cargo test --manifest-path src-tauri/Cargo.toml`

Expected: FAIL because the Tauri crate is absent.

- [ ] **Step 3: Scaffold the Tauri 2 application**

Configure `beforeBuildCommand` as the Vite build, set the frontend dist directory, restrict capabilities to dialog/fs paths needed for user-selected import/export, and use application-data storage for public contracts. Do not grant shell or broad filesystem plugins to the renderer.

- [ ] **Step 4: Implement named Rust commands**

Validate ticker/action enums and construct sidecar arguments as arrays. `pick_mscience_file` may read a user-chosen file into memory; no command logs or persists the contents. `export_text` writes only after a save dialog. Emit structured progress from sidecar stdout and redact paths/tokens from errors.

- [ ] **Step 5: Run verification**

Run: `cargo test --manifest-path src-tauri/Cargo.toml && npm run typecheck`

Expected: both commands exit 0.

- [ ] **Step 6: Commit**

```bash
git add src-tauri package.json .gitignore
git commit -m "feat: add secure Tauri desktop shell"
```

### Task 8: Package the public-data worker as a sidecar

**Files:**
- Create: `scripts/desktop_worker.py`
- Create: `scripts/test_desktop_worker.py`
- Create: `scripts/build_desktop_sidecar.py`
- Modify: `scripts/sync_store.py`
- Modify: `scripts/contract_store.py`
- Modify: `src-tauri/tauri.conf.json`

**Interfaces:**
- Consumes: fixed JSON requests `{ action, tickers?, series?, event? }` on stdin; credentials only from the desktop application's private configuration.
- Produces: newline-delimited structured progress/results on stdout and explicit failure status on errors.

- [ ] **Step 1: Write failing worker protocol tests**

Use a temporary public contract directory and fake dependencies. Assert accepted `audit`, `refresh`, and `sync` actions invoke only named functions; invalid action/extra keys fail; no request field can provide a filesystem path, shell command, or M Science value.

- [ ] **Step 2: Run the test to verify it fails**

Run: `.venv/bin/python -m unittest scripts/test_desktop_worker.py`

Expected: FAIL because the worker protocol does not exist.

- [ ] **Step 3: Implement a fixed-action worker and per-platform bundle build**

Route structured requests to the established collection, audit, and R2 functions. Parameterize `contract_store` root through a desktop-only environment variable validated as the app-data contracts directory. Build a PyInstaller sidecar per target with pinned dependencies; register target-triple binary names as Tauri external binaries.

- [ ] **Step 4: Run verification**

Run: `.venv/bin/python -m unittest scripts/test_desktop_worker.py && .venv/bin/python scripts/build_desktop_sidecar.py --check`

Expected: protocol tests pass; check reports the host sidecar artifact or the exact unavailable runtime dependency.

- [ ] **Step 5: Commit**

```bash
git add scripts/desktop_worker.py scripts/test_desktop_worker.py scripts/build_desktop_sidecar.py scripts/sync_store.py scripts/contract_store.py src-tauri/tauri.conf.json
git commit -m "feat: package contract tools as desktop sidecar"
```

### Task 9: Build, test, and document distributable desktop releases

**Files:**
- Create: `.github/workflows/desktop-release.yml`
- Create: `docs/DESKTOP_DISTRIBUTION.md`
- Modify: `README.md`

**Interfaces:**
- Consumes: signing/notarization credentials supplied by the owner and built Tauri/sidecar artifacts.
- Produces: macOS `.dmg` and Windows `.msi`/`.exe` artifacts with versioned release notes and checksums.

- [ ] **Step 1: Add a release readiness checklist**

Document local smoke tests: launch with no contract store, import a synthetic CSV, cancel import/export dialogs, run coverage audit, refresh a test ticker, confirm renderer-network policy, and verify no client CSV appears under app-data/logs.

- [ ] **Step 2: Configure CI builds**

Build macOS and Windows matrix artifacts; require TypeScript, Python protocol, Rust, and production-bundle checks before artifact upload. Keep unsigned artifacts clearly labeled internal until signing credentials are configured.

- [ ] **Step 3: Run host verification**

Run: `npm run build && cargo test --manifest-path src-tauri/Cargo.toml && npm run tauri build -- --debug`

Expected: host-target debug installer is generated; record absent signing/notarization as expected for internal testing.

- [ ] **Step 4: Commit**

```bash
git add .github/workflows/desktop-release.yml docs/DESKTOP_DISTRIBUTION.md README.md
git commit -m "docs: add desktop release workflow"
```

## Self-review

- **Spec coverage:** Tasks 1–3 implement timing, fair quarter-level weighting, UI, and methodology. Tasks 4–5 implement the reproducible coverage audit and R2 reconciliation. Tasks 6–9 add a constrained desktop path, sidecar, and signed-release process.
- **Step scan:** Each task begins with an executable failing check, adds one named interface, and closes with its own verification and commit.
- **Type consistency:** Task 1 defines timing fields consumed by Task 2; Task 2 defines the lead-time result returned by Task 3; Task 4's manifest drives Task 5.
- **Review focus:** Each listed failure mode is pinned to Tasks 1, 2, 4, or 7 respectively.
- **Proportion:** The plan defines interfaces, fixed window boundaries, and checks without prescribing implementation bodies.
