# Methodology: how MScience estimates are matched to Kalshi and tested

The single place to check **what the app does to a row, what it throws out, and how the numbers are computed**.
If you change any rule, threshold or formula in the code, change this file in the same commit (see the changelog at the bottom).

Plain-words version of the question: *when MScience published an estimate before a company reported, was MScience or the Kalshi market closer to the number the company finally reported?*

No client values are in this file. Client data never leaves the machine (see CLAUDE.md "Hard rules").

---

## 1. The pipeline at a glance

```
MScience file ──► 1 Ingest ──► 2 Select (match to a Kalshi event) ──► 3 Prices at the estimate time
                                                                          │
              6 Statistics ◄── 5 Compare to the reported number ◄── 4 Kalshi's "middle guess" (K)
```

Code: `src/lib/pipeline.ts` runs the stages in order. Everything runs in the browser tab, in memory. The page on `#match` is `src/components/match/`.
Every decision is written to an audit log (the "Audit record" section on the page), holding match keys and rule names, never cell text.

## 2. Stage 1: Ingest (`src/lib/ingest.ts`)

Reads the raw MScience export. Rows with `METRIC_TYPE` Estimate / Consensus / Reported for the same ticker, metric, fiscal year and quarter are combined into one row (M = MScience estimate, C = consensus, A = reported).

| Rule | What happens | Row outcome |
|---|---|---|
| Missing required column, bad date, bad number, unknown unit, tier not T1/T2 | Named by line and column, never the cell value | **Rejected** |
| MScience estimate ≤ 0 | Not allowed | Rejected |
| Match key | `TICKER|Metric|FiscalYear|Qn`, built the same way on both sides. Ticker aliases applied (`FB→META`, `GOOG→GOOGL`, `SQ→XYZ`); metric compared by trimming, collapsing spaces and ignoring case. **No synonyms.** | n/a |
| Units | The unit column is parsed (`USD`, `%`, `COUNT (M)`, `Unit (000's)`…). Different scales of one unit are converted to a base unit; **different currencies are never converted**. | Values rescaled |
| Estimate time | `LAST_MODIFIED` (read as New York time). A date with no time of day = the **previous day 23:59 ET** (earliest possible, so it never leaks later prices). | n/a |
| Duplicate snapshot | Same key **and** same estimate time: the later line is kept. Several estimates at *different* times for one contract are intentional: each is compared separately. | Older copy dropped (`duplicate_snapshot`) |
| Optional earnings/report date column | An estimate dated on or after it is excluded. | Dropped (`after_earnings`) |

> **Open question (important):** `LAST_MODIFIED` may mean "last edited", not "first published". A number made before the report but re-saved after it would look like a post-report estimate. Ask MScience what the column means.

Raw joins use fiscal-quarter observations, geographic scope and compatible physical or currency units. Scale each support row using its own unit. Conflicting support values at the same latest timestamp make that value unavailable. An observed release blocks updates at or after it, conservatively including same-day updates when intraday order is unknown. Publication dates on or after the public report-date proxy are also blocked during selection.

## 3. Stage 2: Select, matching an estimate to one Kalshi event (`src/lib/select.ts`, `src/lib/similar.ts`)

The Kalshi side is the local index `public/data/contracts/match_index.json` (git-ignored), built by `scripts/kalshi_index.py` from public Kalshi metadata. A row is matched in this order:

1. **Approved event with the same key** → use it (`exact_key`). More than one approved event for a key → blocked (`one_to_one`), a person must pick.
2. **Only a proposed event** with the key → waits for a person (`pending_review`).
3. **Unlabelled Kalshi event, same ticker + fiscal year + quarter, and the same metric phrase** (compared after lowercasing and removing punctuation) → if exactly one, auto-match (`auto_exact_key`); several → review (`auto_metric_review`).
4. **Similar wording** (`src/lib/similar.ts`), among unlabelled events of that ticker and quarter only:
   - Score = shared words ÷ all words, after dropping filler (`the, of, and, in, a, an, for, to, by, total, consolidated, company, overall, reported, number`) and a trailing plural "s".
   - **Meaning-changing words** (US/domestic/global/…, growth/change/margin/rate, adjusted/organic/net/gross/ex/excl, digital…) on only one side set a *conflict*, which can never auto-match.
   - Score ≥ **0.8**, no conflict, and ahead of the runner-up by ≥ **0.25** → auto-match (`auto_similar_key`).
   - Score ≥ **0.5** → review, best first (`similar_metric_review`). Lower → no contract.
   - If two *different* MScience metrics are auto-matched to the same Kalshi event, **both** are blocked (`one_to_one`).
5. Nothing → `no_contract` (normal: most KPIs have no Kalshi market).

Ticker aliases apply to the Kalshi side too (Kalshi's `GOOG` matches MScience's `GOOGL`).

### Safety checks on every match (a failure blocks the row, never silently drops it)

| Rule | Check | Why |
|---|---|---|
| `fiscal_window` | Kalshi settled 0 to 75 days after the period end | Catches fiscal-vs-calendar quarter mistakes |
| `near_close` | Estimate made **within 48 hours of Kalshi's market close, or after it** | Kalshi leaves a market open about a day after a company reports (e.g. DoorDash released 4:05 pm ET, market closed the next afternoon), so an estimate in that window may have been made after the answer was public |
| `unit_bracket` | M or C within the strike range plus a margin (max of the range, 25% of the top strike) | Catches a units bug (×1000, ×1e6) |
| `one_to_one` | One key ↔ one event; an event can't be approved under two keys | Prevents double counting |

**Human sign-off.** An event is only used from an approved label (or the two auto rules above). Approving means: *Kalshi settles on the same number MScience reports.* Segment vs total, GAAP vs adjusted, units vs revenue, level vs growth are **not** the same. Commands: `scripts/kalshi_index.py approve <event> --by <name> --key "<TICKER|Metric|FY|Qn>" --note "<why>"`. The index records who approved and why.

## 4. Stage 3: Kalshi prices at the estimate time (`src/lib/prices.ts`)

- Kalshi lists one "above X?" contract per strike. For each strike take the **last price at or before the estimate time**. Nothing later is ever used (a code assertion stops the run if it is).
- Price = bid/ask middle if the spread ≤ **10 cents**, else the last trade. A price older than **24 hours** is marked stale.
- Public minute prices come from the local contract store (`public/data/contracts/kalshi/…/prices.parquet`).

## 5. Stage 4: Kalshi's "middle guess" K (`src/lib/distribution.ts`, `src/lib/kEstimate.ts`)

1. Convert prices to a "chance the reported number ends above each strike" curve.
2. **Clean it**: force it to fall as the strike rises (weighted isotonic fit, weights = volume), then clip to 1%–99%.
3. Fit a normal curve (probit regression). Flags: `INVERTED` (slope ≤ 0, excluded), `POOR_FIT` (R² < 0.9 with ≥3 strikes), `FEW_STRIKES` (<3 usable strikes), `OUT_OF_LADDER` (curve never crosses 50%).
4. **K, the market's estimate** has two versions; the page default is the first:
   - **50% threshold** (`KMedianInterp`): where the cleaned curve crosses 50% (straight lines between strikes).
   - **Distribution mean**: the fitted normal's mean.
5. Sanity flags (logged, not blocking): K outside the strike range, or more than 20% away from consensus.
6. Volume tag HIGH_VOL / LOW_VOL: split at the median of volume traded up to the estimate time within the uploaded batch.

## 6. Stage 5: Errors against the reported number (`src/lib/mkTests.ts`)

For each estimate time, with A = reported number:

- error of a forecast X = `(X − A) / |A|`; **miss** = its absolute value (a percent of the reported number).
- **d (page: "MScience error − Kalshi error")** = `|M−A|/|A| − |K−A|/|A|`. **Negative = MScience closer; positive = Kalshi closer.**
- Excluded, and listed in the audit log: not reported yet, reported number 0, no K, no M.
- **One observation per contract-quarter.** All estimate times for a contract are averaged into one point so a frequently updated contract doesn't count extra.

## 7. Stage 6: Statistics (`src/lib/mkTests.ts`, `src/components/match/Results.tsx`)

- **Main test:** two-sided paired t-test on d across contracts (H₀: average d = 0), with a 95% interval. Under 30 contracts the page says "a hint, not a result".
- **Supporting:** Wilcoxon signed-rank test (exact for n ≤ 25 with no ties), and a direction test (when MScience and the market disagree, how often was MScience on the right side of the reported number).
- **Win counts and median** ("Does one contract change the answer?" panel): how many contracts MScience was closer on vs Kalshi, median and mean difference.
- **Without the extreme contract(s):** a checkbox on the results panel ("Leave out the far-out contract") switches the one chart and its numbers to the same results with any contract more than **30 points** from zero set aside (`EXTREME_CUT` in `Results.tsx`). **Chosen after seeing one large contract (Best Buy), so it is a robustness check, not a pre-registered rule.** The with-outlier result is the primary one; both are always shown.
- **Timing check panel:** lists scored estimates made within 3 days of the market close, or that equal the reported number to 0.05%. Informational.
- Groups: All / T1 / T2 / High-volume only. Consensus is tested against the market the same way.

### Accuracy by timing (exploratory)

The page also breaks results into fixed calendar-day windows before the public report date: **90–61, 60–31, 30–15, 14–8, and 7–3 days**. Every snapshot is compared to Kalshi at its own timestamp. Within each window, all snapshots for the same contract-quarter are averaged before testing, so a frequently revised estimate never receives extra weight. A contract-quarter may appear once in more than one window when it has estimates at different points in the quarter.

Snapshots without a public report date, made fewer than 3 days before the report date, or more than 90 days before it are excluded from this breakdown and counted visibly. The all-up contract-quarter result remains the primary result. Timing-window results are exploratory—especially below 30 observations—and are not a standalone marketing claim.

The publication overview uses the same continuous timing bands as the contract-level analysis. Date-only forecasts use their stated publication day for accuracy timing. Percentage changes and the early-minus-late headline compare contract-quarters present in both periods for that source. Within a period, a comparison of two sources uses only revisions with both forecasts. The Kalshi report date may come from market close. An independently verified release calendar would improve the timing comparison.

### Historical Kalshi trade replay

Each timing window is a separate experiment. For each matched event the replay takes its earliest decision in the window. Conflicting forecasts at that decision skip the affected forecast rules. Conflicting match keys skip the event. The rules compare M Science alone, the consensus available at the same forecast date, and agreement between both. Coverage is conditional on a matched M Science publication even for the consensus-only rule.

A full publication timestamp sets the decision time. A date-only forecast waits until midnight in New York at the start of the following day. During raw CSV ingestion, a date-only consensus is considered available at the end of its New York date. For example, a morning estimate can use the prior day's consensus when today's consensus has an unknown publication hour. Decision time determines the timing window.

For above-threshold markets, select the strike with its latest candle showing a two-sided quote within 24 hours and a spread of at most 10 cents, choosing the YES midpoint nearest 50 cents. A forecast above the strike chooses YES, below chooses NO, and an exact tie abstains. On that fixed strike, take the first qualifying candle close strictly after the decision within 24 hours and before the report, market close and settlement. YES pays the recorded ask to enter. NO pays one dollar less the YES bid. Only an official YES or NO settlement can score the trade.

Quantity is the smaller of the whole contracts affordable under the per-trade premium budget and the whole contracts allowed by the selected fraction of cumulative volume on that strike at decision time. Each winning contract pays one dollar. Gross profit equals payout minus premium. Adjusted profit also deducts the user-entered cost per contract. Adjusted return divides adjusted profit by total premium and assumed costs. Each rule and period has its own trades and capital allocation. Historical quotes and volume establish neither fill size nor a common portfolio bankroll.

A market whose public close time has passed at dashboard evaluation is excluded from live capacity even when its numeric settlement value is missing. The historical replay and accuracy summaries apply the user's contract exclusions. The requested Domino’s FY2026 Q2 scope exclusion starts enabled. The dashboard identifies its selection after outcome review and supports restoration and a full-sample accuracy comparison.

## 8. Public Kalshi data (`scripts/`)

| Script | Does |
|---|---|
| `fetch_kalshi_contracts.py`, `discover_kalshi_contracts.py` | Public series/event/market metadata and minute prices. Only tickers and Kalshi codes are sent, never client values. `--all-kpi` pulls every quarterly KPI series whose owner can be named from its series code. |
| `kalshi_index.py` | Parses each event's rules text into fiscal year, quarter and metric phrase, builds `match_index.json`, applies approvals. `update` never overwrites approved/rejected rows. |
| `sync_store.py` | Shares the contract store through the team's R2 bucket. |
| `make_findings_deck.py` | Builds the Early Findings + Next Steps slides from the page's anonymous `findings_summary.json` (numbers only). |

Kalshi rule-text parser handles the current wording ("reports above X … in Q2 2026", including negative strikes) and the older wording ("has more than X … in 2024 Q1", "adds X … or more in 2024 Q1"). Annual figures are kept but cannot match a quarterly key.

## 9. Known limits and open questions

- **Coverage is the ceiling.** Kalshi KPI contracts exist only from about 2024 (mostly 2026–27). Older MScience history cannot match.
- **`LAST_MODIFIED` meaning** (section 2) decides whether estimates the guard drops were really post-report.
- **Thin ladders.** With 2 distinct priced strikes a non-flat normal fit has R² = 1 by construction; K can be a weak read (seen on Best Buy).
- **Percent error near zero** blows up for growth/margin metrics. Consider percentage points for those.
- **Owner of newly discovered series** is inferred from the Kalshi series code (SEC's company list needs a contact email, so it is not used). A wrong owner cannot create a false match for a different real ticker, but check odd ones (e.g. a legacy code carrying another company's metric).
- **Sub-segments vs totals** (e.g. a brand's payers vs the parent's total, consumer vs total volume) look similar by wording but are different numbers: do not approve them.
- Only a handful of contracts (~18 in the first real run). Treat results as directional.

## 10. Questions to ask MScience (open)

Tick these off and write the answer next to them. Until the first one is answered, every result is **preliminary**.

- [ ] **What does `LAST_MODIFIED` mean: the first time the estimate was published, or the last time the row was edited?** It is the estimate timestamp. If it is "last edited", an estimate made before a report but re-saved after it looks like a post-report estimate, so our `near_close` guard may be dropping valid forecasts, and a few kept rows may still be post-report. Ask for a "first published" date if one exists.
- [ ] **How was the Best Buy domestic comp-sales estimate (MScience exactly equal to the reported number, made about 15 days before the close) produced, and was that row ever edited after the report?** It is the single contract that flips the average.
- [ ] **Do they have the company's actual report date/time for each estimate row?** That would replace the 48-hour near-close rule with an exact "before the release" test.
- [ ] **Which MScience metric names are segments of a total** (e.g. a brand's payers, consumer vs institutional volume, standalone vs total orders)? We do not match those to Kalshi's totals; a definition list would let us be sure.

## 11. Changelog of rules and decisions

| Date | Change | Why |
|---|---|---|
| 2026-11-08 | Rule-text parser: negative strikes and the older wording | 64 events had no fiscal period; 45 more became readable |
| 2026-11-08 | Wording-similarity matching (≥0.8 auto, ≥0.5 review, margin 0.25, meaning-changing words never auto) | Strict exact-phrase matching left most contracts for manual review |
| 2026-11-08 | Ticker aliases applied to the Kalshi side | Kalshi `GOOG` never matched MScience `GOOGL` |
| 2026-11-08 | `--all-kpi` discovery: 61 more quarterly series | Store held 101 of ~263 Kalshi KPI series |
| 2026-11-08 | Ten events approved by Claude on the user's delegation, comparing Kalshi's rules text with the metric name. Approvals carry a note in the index. Events: KXABNB-26APRNEB, KXABNB-26NOVNEB, CBVOLUME-Q2-24, CBVOLUME-Q3-24, KXCBVOLUME-Q1-25, KXCBVOLUME-Q2-25, KXBBY-26AUGDOMCOMP, KXDKNG-26NOVMARGIN, KXKR-26SEPIDSALES, KXMTN-26JUNSKIER | User asked for automated review. Segment-vs-total candidates were deliberately left unapproved |
| 2026-11-08 | `after_close` guard, then widened to `near_close` (48 h) | Estimates after the market closed were being scored; DoorDash showed the market stays open ~1 day after the release |
| 2026-11-08 | "Without the extreme contract" view, 30-point cutoff | One contract (Best Buy domestic comps, MScience exactly right on a big surprise) flipped the average. Cutoff chosen after seeing it |
| 2026-11-08 | Results page simplified: one chart with a "leave out far-out contract" checkbox, win counts in one line, timing check collapsed unless something is flagged | Page was getting long and busy |
| 2026-11-08 | Timing check panel | Spot estimates equal to the reported number or close to the market close |
| 2026-11-12 | Report-relative timing windows | Test whether MScience is more accurate earlier without allowing repeated revisions to overweight a contract-quarter |
| 2026-11-20 | Added strike-level historical trade replay, delayed date-only entry, point-in-time consensus handling and a reversible contract-scope exclusion | Compare hypothetical dollars by source and period, and show sensitivity to a disputed match |
| 2026-11-20 | Audited raw joins, pre-release eligibility, paired revisions and periods, zero forecasts, price spread boundaries, and replay rounding and conflicts | Prevent mixed units and samples, ambiguous trades and misleading accuracy rankings |
