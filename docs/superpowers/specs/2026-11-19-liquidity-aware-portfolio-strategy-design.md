# Liquidity-aware portfolio strategy dashboard

> Historical design or implementation plan. See the [current Match & Test methodology](../../METHODOLOGY.md) for the shipped workflow, timing windows, trading simulation, and exports.

## Intent

Give a research user a single, honest view of whether M Science's proprietary
estimate produces a more useful signal than both its accompanying consensus
row and Kalshi, and whether that finding changes based on how long before the
company reports the estimate was published.  The dashboard must also rank
candidate signals by a conservative liquidity proxy without presenting a
volume-derived figure as realised or executable trading P&L.

## Goals

- Use the `Consensus` records from the uploaded M Science export.  For every
  M Science estimate, use only the latest consensus record whose timestamp is
  at or before that estimate's timestamp (the importer already enforces this).
- Compare absolute percentage error for M Science, consensus, and Kalshi in
  three report-relative periods, so a user can determine whether period 1 has
  lower error than period 3.
- Construct a candidate portfolio from unreported, matched rows using the
  current M Science/Kalshi divergence and a volume-based capacity proxy.
- Surface the assumptions and exclude unusable/low-quality observations rather
  than turning them into a trade recommendation.
- Keep uploaded M Science values in browser memory only.

## Non-goals

- No broker execution, order placement, or claim of realised P&L.
- No fill/slippage model: cumulative trade volume and open interest are not
  order-book depth and cannot establish executable size.
- No new external data source or persistence of client-uploaded data.

## Approaches considered

1. **Timing-only research scorecard.** Answers the error question but gives no
   portfolio or sizing context.
2. **Trade-level P&L backtest.** Would look most like a trading system, but
   needs historical executable quotes, order-book depth, and a way to convert
   a point estimate into a fair probability for each binary contract; those
   are not available with sufficient reliability today.
3. **Liquidity-aware strategy dashboard (chosen).** Keeps the existing
   as-of-market methodology, adds a three-period comparison, and ranks
   research candidates by normalized forecast divergence and conservative
   volume capacity.  It clearly calls the dollar number an estimated capacity
   / upside proxy, not return.

## Data and calculations

### Three report-relative periods

Collapse the existing valid 90-to-3-day lead-time windows into these three
periods, presented left-to-right as 1, 2, 3:

| Period | Estimate published before report |
| --- | --- |
| 1 — Early | 90–31 calendar days |
| 2 — Mid | 30–15 calendar days |
| 3 — Late | 14–3 calendar days |

Each estimate remains paired with the Kalshi snapshot at its own timestamp.
Within a period, average multiple revisions for the same contract-quarter, so
frequently updated companies do not carry extra weight.  An estimate without a
report date, earlier than 90 days, or fewer than 3 days before the report stays
out of the timing comparison and is counted in the exclusions.

For each period, calculate the mean and median absolute percentage error for
M Science, consensus (where present), and Kalshi.  Show M Science's delta to
consensus and to Kalshi, with the existing confidence/sample-size safeguards.
The headline comparison is `M Science error in period 1 minus period 3`;
negative means the early estimate was more accurate.  Each metric should say
`—` instead of silently mixing missing consensus values into its denominator.

### Candidate signal and portfolio rank

Candidates use the immutable Kalshi snapshot at the M Science publication time,
not a newly fetched live price.  This preserves the app's no-look-ahead rule
and makes the portfolio results reproducible.  Candidates are matched rows
with a valid Kalshi fit (`K`, `sigmaK > 0`), a reliable as-of price snapshot,
and no reported outcome.  A candidate's
signal is:

`signal z = |M Science − Kalshi K| / sigmaK`

The direction is `above` when M Science is above K and `below` when it is
below K.  Consensus is shown as corroboration only: its signed divergence from
K and whether it agrees with M Science's direction.  Consensus does not alter
the rank because the intended signal is M Science versus market, not a blended
forecast.

Exclude a candidate when its snapshot carries `LOW_QUALITY`, its fit has
`INVERTED` or `OUT_OF_LADDER`, volume is zero or unavailable, or M Science and
Kalshi are exactly equal (there is no directional trade signal). `POOR_FIT`,
`FEW_STRIKES`, and sanity flags remain visible warnings but do not silently
remove a candidate.  A zero consensus/Kalshi divergence is shown as `neutral`,
not as confirmation.  List every exclusion and warning reason.

### Capacity / upside proxy

The portfolio controls include a participation-rate input, defaulting to 5%
and constrained to 1–10%.  For an eligible candidate:

`capacity contracts = floor(cumulative event volume at estimate time × participation rate)`

`capacity dollars = capacity contracts × $1 maximum payout`

`upside proxy dollars = capacity dollars × min(1, signal z / 2)`

This is an intentionally capped ranking proxy: it is *not* expected P&L,
available liquidity, or an assertion that the user could fill this quantity.
The UI labels it `estimated capacity / upside proxy` and explains that volume
is cumulative traded contracts across the event ladder, not live depth.

The portfolio takes the top N eligible candidates by upside proxy, with a
default of 10 and a 1–25 control.  It displays total capacity, total upside
proxy, count of consensus-confirmed candidates, and a table containing signal
direction, z-score, consensus agreement, volume, capacity, and proxy.  It does
not aggregate contracts with duplicate events twice; the newest eligible
snapshot per event wins.

The available volume is the cumulative count of contracts traded across all
strike markets in the event ladder at the as-of timestamp; it is not dollar
notional.  The `$1` multiplier therefore represents a binary contract's
maximum payout.  This remains only a capacity proxy because summed historical
volume does not reveal live book depth or the side on which a fill is possible.

## UI

Add a `Strategy & portfolio` card after the existing accuracy section:

```
Strategy & portfolio
  [Top 10] [5% volume participation]
  Estimated capacity  $…   Upside proxy  $…   Consensus-confirmed  …
  ┌ Period 1 ─────┬ Period 2 ─────┬ Period 3 ─────┐
  │ M / C / K APE │ M / C / K APE │ M / C / K APE │
  │ early vs late percentage-change comparison     │
  └────────────────────────────────────────────────┘
  Ranked candidates
  Direction | Signal z | Consensus | Volume | Capacity | Upside proxy
```

The timing panel uses bars for the three M Science error values and overlays
consensus and Kalshi markers.  It includes an explicit `% change from period
1` label for periods 2 and 3, calculated as `(period APE − period 1 APE) /
period 1 APE`; negative is an error reduction.  If period 1 is zero or has no
valid rows, show `—` rather than fabricate a percentage.  Small samples
retain the app's directional-only warning.

## Implementation boundaries

- Extend `MkInput`/`Resid` with the per-snapshot volume needed by the strategy
  view; keep values local to the running tab.
- Add pure strategy/time-period helpers with unit tests for period assignment,
  per-contract aggregation, deduplication, capacity calculation, and missing
  consensus/volume cases.
- Render the new section from the existing `PipelineResult`; do not change the
  match, as-of pricing, or primary accuracy calculations.
- Use existing `Results` controls/styles where possible and retain responsive
  table behavior.

## Builder calls

- The selected early/mid/late boundaries are a product call, chosen by
  collapsing the app's existing validated five windows while retaining the
  existing three-day leakage guard.
- A volume-based amount is deliberately constrained to capacity/upside proxy;
  it must never be named P&L or return.
- The M Science consensus row is contemporaneous as defined by the current
  ingestion logic, not a later consensus revision.
