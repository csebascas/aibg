# Liquidity-aware portfolio strategy Implementation Plan

> Historical design or implementation plan. See the [current Match & Test methodology](../../METHODOLOGY.md) for the shipped workflow, timing windows, trading simulation, and exports.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a no-look-ahead strategy dashboard that compares M Science, consensus, and Kalshi across three lead-time periods and ranks capacity-constrained candidate signals.

**Architecture:** Keep the existing upload/pipeline as the source of truth. Add a pure strategy-analysis module over enriched `MkInput` rows, then render it below the accuracy results with local controls.

**Tech Stack:** TypeScript, React 18, Vite, existing esbuild self-check scripts; no new dependencies.

**Spec:** `docs/superpowers/specs/2026-11-19-liquidity-aware-portfolio-strategy-design.md`

## Global Constraints

- Uploaded M Science data remains browser-memory-only; no persistence or external data sources.
- Use Kalshi values at the M Science publication timestamp only; never substitute a live/current snapshot.
- Do not alter matching, as-of pricing, or primary accuracy calculations.
- Describe dollar amounts only as estimated capacity/upside proxy, never P&L, return, or executable liquidity.
- Preserve the existing three-day leakage guard and responsive table behavior.

## Review Focus

- A zero/missing Period 1 M Science APE renders unavailable percentage change; Task 1.
- Multiple same-contract updates within one period average to one observation; Task 1.
- A duplicate event appears once, using newest eligible snapshot; Task 2.
- Low-quality or zero-volume candidates are excluded with a reason; Task 2.
- The strategy view preserves selected forecast method and contract exclusions; Task 3.

---

## File structure

- `src/lib/mkTests.ts` — carries as-of volume, event ID, and quality flags in inputs.
- `src/lib/strategy.ts` — pure period summaries, eligibility, deduplication, and sizing.
- `src/lib/strategy.check.ts` — synthetic self-checks for calculations and exclusions.
- `src/lib/pipeline.ts` / `src/lib/pipeline.check.ts` — thread strategy metadata from `KResult`.
- `src/components/match/StrategyPortfolio.tsx` — controls, comparison tiles, and ranked table.
- `src/components/match/Results.tsx` / `src/components/match/match.css` — mount and style the section.
- `package.json` — run strategy self-check under `check:keys`.

### Task 1: Enrich inputs and build three-period summaries

**Files:**

- Modify: `src/lib/mkTests.ts`
- Modify: `src/lib/pipeline.ts`
- Modify: `src/lib/pipeline.check.ts`
- Create: `src/lib/strategy.ts`
- Create: `src/lib/strategy.check.ts`
- Modify: `package.json`

**Interfaces:**

- Consumes: `MkInput` and `KResult` from the existing pipeline.
- Produces: `threePeriodSummary(inputs: MkInput[]): ThreePeriodSummary`; adds optional `eventTicker`, `volume`, `flags`, and `snapshotQuality` to `MkInput`.

- [ ] **Step 1: Write failing strategy self-checks**

Add synthetic `MkInput` rows for Early (90–31), Mid (30–15), and Late (14–3) periods. Assert per-contract aggregation, independent M/consensus/Kalshi denominators, the exact percentage-change formula, and null behavior for zero/missing Early APE.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx esbuild src/lib/strategy.check.ts --bundle --platform=node --format=esm --log-level=warning | node --input-type=module`

Expected: FAIL because `strategy.ts` does not exist.

- [ ] **Step 3: Extend `MkInput` and pipeline metadata**

Add `eventTicker?: string`, `volume?: number`, `flags?: readonly KFlag[]`, and `snapshotQuality?: "ok" | "low"` fields. In `pipeline.ts`, map them from the selected event and `KResult`; existing `mkTests` functions must ignore them. Extend `pipeline.check.ts` to assert the values arrive.

- [ ] **Step 4: Implement `threePeriodSummary`**

In `strategy.ts`, assign report-relative windows to Early/Mid/Late; reuse residual semantics; group by period and contract then average revisions. Return mean/median APE separately for M Science, consensus, and Kalshi, plus Mid/Late versus Early `(periodAPE - earlyAPE) / earlyAPE`, or `null` if Early is unavailable/zero.

- [ ] **Step 5: Run focused checks**

Run: `npm run check:keys`

Expected: PASS, including strategy, pipeline, and existing checks.

- [ ] **Step 6: Commit**

```bash
git add package.json src/lib/mkTests.ts src/lib/pipeline.ts src/lib/pipeline.check.ts src/lib/strategy.ts src/lib/strategy.check.ts
git commit -m "feat: add strategy timing summaries"
```

### Task 2: Add portfolio eligibility, sizing, and ranking

**Files:**

- Modify: `src/lib/strategy.ts`
- Modify: `src/lib/strategy.check.ts`

**Interfaces:**

- Consumes: enriched `MkInput[]`, `participationRate: number`, `limit: number`.
- Produces: `buildPortfolio(inputs, { participationRate, limit }): PortfolioResult` with candidates, exclusions, and aggregate totals.

- [ ] **Step 1: Write failing portfolio self-checks**

Assert z-score and direction, consensus agreement/neutral/missing state, floor of volume × participation, capped `signalZ / 2` proxy, newest eligible event deduplication, and all specified exclusions.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx esbuild src/lib/strategy.check.ts --bundle --platform=node --format=esm --log-level=warning | node --input-type=module`

Expected: FAIL because `buildPortfolio` is not exported.

- [ ] **Step 3: Implement `buildPortfolio`**

Eligible rows require an unreported outcome, finite `K`, positive `sigmaK`, positive finite volume, nonzero M/K divergence, and no `LOW_QUALITY`, `INVERTED`, or `OUT_OF_LADDER` flag. Keep `POOR_FIT`, `FEW_STRIKES`, and sanity flags as warnings. Deduplicate by event ticker, retain newest eligible estimate timestamp, sort descending by upside proxy then z-score, then apply the limit.

- [ ] **Step 4: Run the strategy check**

Run: `npx esbuild src/lib/strategy.check.ts --bundle --platform=node --format=esm --log-level=warning | node --input-type=module`

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/strategy.ts src/lib/strategy.check.ts
git commit -m "feat: rank liquidity-aware strategy candidates"
```

### Task 3: Render strategy dashboard controls and results

**Files:**

- Create: `src/components/match/StrategyPortfolio.tsx`
- Modify: `src/components/match/Results.tsx`
- Modify: `src/components/match/match.css`

**Interfaces:**

- Consumes: `inputs: MkInput[]` and `keyDisplay: Map<string, string>`.
- Produces: `StrategyPortfolio` section with local top-N and participation controls.

- [ ] **Step 1: Add `StrategyPortfolio`**

Render the `Strategy & portfolio` card with 1–25 top-candidate and 1–10% participation controls. Show Early/Mid/Late M Science, consensus, and Kalshi APE plus Mid/Late percentage change from Early. Use `buildPortfolio` for totals/table and show the capacity/proxy limitation beside values.

- [ ] **Step 2: Mount and style the section**

Mount it immediately after `LeadTimeTable` in `Results.tsx`, using the existing filtered/method-selected inputs and display-name map. Add desktop three-column/mobile stacked tiles and an existing-style scroll table, with textual labels for direction, consensus state, warnings, and unavailable values.

- [ ] **Step 3: Verify build and browser behavior**

Run: `npm run typecheck && npm run build`

Expected: both commands exit 0. Start Vite and upload the redacted/demo file; verify placement, control updates, explanatory empty state, and narrow layout.

- [ ] **Step 4: Commit**

```bash
git add src/components/match/StrategyPortfolio.tsx src/components/match/Results.tsx src/components/match/match.css
git commit -m "feat: add portfolio strategy dashboard"
```

## Self-review

- Tasks 1–3 cover contemporaneous consensus, three periods, change comparison, no-look-ahead candidates, volume proxy, ranking, exclusions, and UI wording.
- Metadata is optional on `MkInput`, so existing primary analysis remains unchanged.
- Every review-focus risk is assigned to a Task 1–3 test or verification step.
