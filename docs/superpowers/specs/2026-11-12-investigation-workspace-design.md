# Investigation workspace redesign

> Historical design or implementation plan. See the [current Match & Test methodology](../../METHODOLOGY.md) for the shipped workflow, timing windows, trading simulation, and exports.

## Intent

Make Match & Test feel like a fast analyst tool: choose a contract, see the
M Science and Kalshi comparison immediately, and inspect the exact ladder only
when useful. The default screen must not be a report or a wall of tables.

## Approaches considered

1. Keep the current stacked dashboard and improve its cards. This leaves the
   investigation workflow hidden below summary text, so it does not meet the goal.
2. Add a small contract table above the existing dashboard. This is the prior
   attempt; it improves access but still feels clunky because selection and detail
   are separated vertically.
3. Use a master-detail workspace. A compact run strip sits above a searchable
   contract list; the selected contract's ladder stays visible beside it. Chosen
   because it makes comparison and inspection one action.

## Design

- Replace the large coverage table with a compact run strip: matched, scored,
  needs review, and unmatched counts.
- Keep a selected contract in state. After a run, select the first scored
  snapshot automatically.
- The main workspace is two columns on desktop and a single column on narrow
  screens. The list is one row per contract-quarter, not one row per revision.
- The detail panel is a chronological estimate timeline: each row records the
  M Science number, Kalshi at that exact publication time, actual, and winner.
  A quiet line chart makes revisions and actual immediately legible.
- The strike ladder is supporting evidence inside a closed disclosure for the
  selected timestamp, not the primary comparison view.
- The aggregate accuracy analysis, matching queue, and audit log remain available
  in disclosures below the workspace; none block the primary flow.

## Non-goals

- Do not change matching or scoring definitions.
- Do not auto-approve fuzzy metric matches.
