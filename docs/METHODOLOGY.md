# Match & Test methodology

The single place to check **what the app does to a row, what it throws out, and how the numbers are computed**.
If you change any rule, threshold or formula in the code, change this file in the same commit (see the changelog at the bottom).

Plain-words version of the question: *when M Science published an estimate before a company reported, was M Science or the Kalshi market closer to the number the company finally reported?*

No client values are in this file. Client data never leaves the machine (see CLAUDE.md "Hard rules").

---

## 1. The pipeline at a glance

```
M Science file ──► 1 Ingest ──► 2 Select (match to a Kalshi event) ──► 3 Prices at the estimate time
                                                                          │
              6 Statistics ◄── 5 Compare to the reported number ◄── 4 Kalshi's "middle guess" (K)
```

Code: `src/lib/pipeline.ts` runs the stages in order. Everything runs in the browser tab, in memory. The page on `#match` is `src/components/match/`.
The pipeline records ingest, matching, price, and scoring decisions in a local audit log. Treat row-level audit records as private because they can contain forecast values or derived diagnostics. The Results and Backtest tabs answer different questions using different eligibility rules.

## 2. Stage 1: Ingest (`src/lib/ingest.ts`)

The importer accepts a long-form M Science export or a study-format CSV/TSV. For each long-form Estimate row it attaches the latest available consensus at or before the supplied estimate time and the latest reported value for the same ticker, metric, fiscal year, and fiscal period. M is the estimate, C is consensus, and A is the reported outcome. Raw exports default to T1 and their dates are treated as source proxies.

A study-format file needs `period_end_date`, `estimate_ts`, `mscience_estimate`, `unit`, and `tier`, plus either `match_key` or the four fields `ticker`, `metric_name`, `fiscal_year`, and `fiscal_quarter`. Optional outcome fields are `consensus` and `reported`. The app takes the timestamp field in this format as supplied. Use actual verified publication times when preparing a file for the backtest. For example, this invented row shows the format:

```csv
match_key,period_end_date,estimate_ts,mscience_estimate,consensus,reported,unit,tier
DEMO|Deliveries|2026|Q1,2026-03-31,2026-04-06T14:30:00Z,104,102,101,COUNT (#),T1
```

A matching event and market data are still required.

| Rule | What happens | Row outcome |
|---|---|---|
| Missing required column, bad date, bad number, unknown unit, tier not T1/T2 | Named by line and column, never the cell value | **Rejected** |
| M Science estimate missing | A finite estimate is required. Zero and negative forecasts are valid. | Rejected |
| Match key | `TICKER\|Metric\|FiscalYear\|Qn`, where **Q0 = the full fiscal year** (M Science `AF_QUARTER_NUM` 0; Kalshi yearly markets "in fiscal 2026"), built the same way on both sides. Ticker aliases applied (`FB→META`, `GOOG→GOOGL`, `SQ→XYZ`); metric compared by trimming, collapsing spaces and ignoring case. **No synonyms.** | n/a |
| Units | The unit column is parsed (`USD`, `%`, `COUNT (M)`, `COUNT (#)`, `Unit (000's)`, `Cents` = USD ÷ 100…). Different scales of one unit are converted to a base unit; **different currencies are never converted**. | Values rescaled |
| Estimate time | Use study-format `estimate_ts`, or the raw export’s `START_DATE` as a **date only** (it equals `END_DATE` and dates each estimate revision). `LAST_MODIFIED` is never used: in the latest pull most rows share one bulk save time, often years after `START_DATE`. Times without an explicit offset use New York time. A date-only value sets the market cutoff to **23:59 New York time on the previous day**. | Raw exports work for forecast comparison; with no clock time they are not eligible for the backtest. |
| Raw export pivot | Estimate, Consensus and Reported rows are grouped by ticker, metric, year and quarter. A consensus or reported value in another scale of the estimate’s unit is rescaled to it; another currency never attaches. `PERIOD = fiscal_semiannual` rows are skipped (their `AF_QUARTER_NUM` 1/2 would read as Q1/Q2). | Half-year rows ignored |
| Duplicate snapshot | Same key **and** same estimate time: the later line is kept. Several estimates at *different* times for one contract are intentional: each is compared separately. | Older copy dropped (`duplicate_snapshot`) |
| Optional earnings/report date column | In study-format input, an estimate whose New York calendar date is on or after the supplied date is excluded. | Dropped (`after_earnings`) |

> **Open question (important):** `START_DATE` is read as the day each estimate was available. If M Science publishes a day or more after that date, raw-export comparisons give M Science a small head start. Ask M Science for a first-published timestamp per revision. `LAST_MODIFIED` looks like a database save time and is ignored.

## 3. Stage 2: Select, matching an estimate to one Kalshi event (`src/lib/select.ts`, `src/lib/similar.ts`)

The Kalshi side is the local index `public/data/contracts/match_index.json` (git-ignored), built by `scripts/kalshi_index.py` from public Kalshi metadata. A row is matched in this order:

1. **Approved event with the same key** → use it (`exact_key`). More than one approved event for a key → blocked (`one_to_one`), a person must pick. Approvals come from two places: the local index, and the **team file `public/match_approvals.json`** (committed, shared by every copy of the site). The team file never holds an M Science metric name: each approval stores the ticker, M Science's fiscal year and quarter, and a SHA-256 fingerprint of the metric name (spaces collapsed, lower case). On each run the browser re-finds the metric among the uploaded rows by that fingerprint and applies the approval (`src/lib/approvals.ts`); a team decision overrides the local one. A fingerprint hides a name from a casual reader but is not encryption.
2. **Only a proposed event** with the key → waits for a person (`pending_review`).
3. **Series memory** (`auto_series_key`): if a person approved another quarter of the same Kalshi series (event-code prefix **plus the metric code after the date**, e.g. `KXLOW|COMP`; 36 prefixes such as `KXLOW` carry several metrics) or the same Kalshi phrase, for the same ticker and the same M Science metric, the unlabelled event for this quarter links automatically. A series approved for two different metrics of one company carries nothing. Still behind the fiscal-window and unit checks.
4. **Unlabelled Kalshi event, same ticker + fiscal year + quarter, and the same metric phrase** (compared after lowercasing and removing punctuation) → if exactly one, auto-match (`auto_exact_key`); several → review (`auto_metric_review`).
5. **Similar wording and size** (`src/lib/similar.ts`), among this ticker's unlabelled events:
   - **Same concept, one spelling** (`PHRASES` / `SAME` in `similar.ts`): SSS / comps / comparable / same-store / same-restaurant / identical sales → "comp" (always a % change; "store / restaurant / brand / sales" then only say which comp); Y/Y / YoY / change / increase → growth; "excl. / ex- / without fuel" → one token; constant currency → one token; US & Canada / UCAN → one token; unit sales / units sold → volume; traffic / trans → transaction; membership → member; additions / adds → add; GMV = gross merchandise **volume**; GTV, GPV, TPV, MUP, ASM, RPM, DAU, MAU spelled out.
   - **Wording that says nothing** (added 2026-11-30 from real misses): level markers ("period-ending", "end of period"), whole-company words ("global", "worldwide", like "total"), threshold wording ("with", "contributing", "over"; the figure itself must still match), "only" ("digital-only" = "digital"), "average" before monthly/daily/weekly, "trading volume" = "volume". Brackets: a scale hint ("(000s)") is dropped, a known acronym ("(MUPs)") replaces the spelled-out words before it when the initials match, and a geography glossing a geography ("Domestic (US)") is dropped. Adds are net unless called gross or new, and "subscribers" / "paid" add nothing to an add. For comps, "retail" and "segment" only say where comps are measured, and transaction / ticket changes drop "comp". New meaning-changing words: consumer, institutional, enterprise, commercial, business, rest of world.
   - Common KPI shorthand is spelled out first (subs → subscribers, GMV → gross merchandise volume, GMS → gross merchandise sales, comps → comparable sales, MAU/DAU, ARPU…), and plurals are made singular (deliveries → delivery). Shorthand only maps spellings of the same measure, never two different measures.
   - Score = shared words ÷ all words, after dropping filler (`the, of, and, in, a, an, for, to, by, total, consolidated, company, overall, reported, number`).
   - **Meaning-changing words** (US/domestic/global/…, growth/margin/rate/share/mix/per, adjusted/organic/net/gross/ex-fuel/constant currency, digital/online/store/wholesale/retail/franchise/standalone/segment, new/net adds vs a level, revenue/sales/bookings vs a count…) on only one side set a *conflict*, which can never auto-match.
   - **% vs level** (`unitClash`): an M Science % metric against a count/amount ladder, or the reverse, is a conflict in matching and **blocks even an approved link** (`unit_kind`). Kalshi counts as % when its rules say "%"/percent, its phrase is a rate word (growth, comps, margin, rate, share), or a strike is negative.
   - **Best sibling wins**: an automatic link (wording or size rule) must be the best of all this company's M Science metrics for that quarter. If another metric fits the Kalshi event as well or better (a company total vs one brand's figure, on a total ladder), it goes to a person, with the reason shown.
   - **Size evidence:** the ladder "fits" when consensus (else the M Science estimate) is inside the strike range widened by 15% of the largest strike.
   - Same fiscal quarter, score ≥ **0.8**, no conflict, ahead of the runner-up by ≥ **0.25** → auto-match (`auto_similar_key`).
   - Same fiscal quarter, the **only** ladder in that quarter that fits, score ≥ **0.6**, no conflict → auto-match (`auto_fit_key`). GMV vs GMS scores 0.5, so it always goes to a person.
   - **Neighbouring quarter** (one quarter either side, Kalshi closes after the estimate and within 150 days): catches fiscal vs calendar labels. **Review only, never automatic.** Not offered when the uploaded file also has this metric for the event's own quarter: that row gets the event as a same-quarter candidate instead.
   - Review list (`similar_metric_review`): score ≥ **0.5**, or any word overlap plus a size fit with no conflict. Each suggestion carries its reasons (same/neighbouring quarter, wording %, size fits, meaning differs).
   - **Already linked elsewhere** (`linked_elsewhere`): after every row is placed, a suggestion whose Kalshi events are *all* linked to another key (another metric, or the same metric's other quarter) leaves the review list and counts as `no_contract`. A suggestion with at least one free event stays, with all its events shown.
   - Every automatic link is listed on the Matching tab ("Linked automatically by a rule") with a Reject button.
6. Nothing → `no_contract` (normal: most KPIs have no Kalshi market).

Ticker aliases apply to the Kalshi side too (Kalshi's `GOOG` matches M Science's `GOOGL`).

### Safety checks on every match (a failure blocks the row, never silently drops it)

| Rule | Check | Why |
|---|---|---|
| `fiscal_window` | If the input has a trusted fiscal period end, require 0–75 elapsed days to the indexed company report day, falling back to settlement when needed. Raw export dates are treated as untrusted period ends. | Catches fiscal-vs-calendar quarter mistakes |
| `near_close` | For a known market close, require the observation cutoff to be earlier than close by more than 48 hours for exact, trusted timestamps. Date-only and unverified clocks must precede close. | The company can report before Kalshi closes. |
| `unit_bracket` | M or C within the strike range plus a margin (max of the range, 25% of the top strike) | Catches a units bug (×1000, ×1e6) |
| `one_to_one` | One key ↔ one event; an event can't be approved under two keys | Prevents double counting |

**Human sign-off.** An event is only used from an approved label (or one of the automatic rules above). `approve` / `reject` (CLI or the Matching tab's buttons) write both the local index and the team file; free-text notes and metric names stay local. A hosted version only needs to serve `GET /match_approvals.json` and accept the same approve / reject requests. Approving means: *Kalshi settles on the same number M Science reports.* Segment vs total, GAAP vs adjusted, units vs revenue, level vs growth are **not** the same. Commands: `scripts/kalshi_index.py approve <event> --by <name> --key "<TICKER|Metric|FY|Qn>" --note "<why>"`. The index records who approved and why.

### Link check against Kalshi's settlement (`src/lib/linkCheck.ts`, Matching tab "Settlement consistency")

For each linked contract-quarter with an available reported outcome, including zero, compare the reported value with settlement evidence. This check runs independently of forecast scoring.
- Each resolved strike provides a check. A above the strike implies YES. Values within 0.5% of one another on a relative scale are treated as rounding ties.
- Kalshi's settled value, brought onto the strike scale (Kalshi sometimes stores it ×1e9 or ÷1e9).
- Review outcomes distinguish a plausible power-of-ten unit mismatch, conflicting evidence, consistent evidence, and insufficient evidence. A recorded zero settlement is compared directly. Agreement on resolved strikes may establish only a range.
- A flagged link is not removed automatically. A person leaves it out of the results (reversible) or rejects the link (written to the index with a note).
- Approving a Kalshi event whose quarter label is one quarter off M Science's (fiscal vs calendar) needs `--period-shift`; both labels go into the approval note and the event's original label is kept in `kalshiFiscalLabel`.

### Full-year markets

Kalshi's yearly KPI markets ("Above 3.4% … in fiscal 2027") are read as quarter 0 and match M Science's full-year rows (quarter 0) of the same fiscal year. A full year never pairs with a neighbouring quarter. Approving one needs a `Q0` key; `kalshi_index.py approve` refuses a quarter key on a yearly market and the reverse.

### Kalshi ladders written in millions (`strikeScaleOf` in `src/lib/matchIndex.ts`)

Older Kalshi series state strikes as "more than 236 million subscribers" but store 236. When a strike value appears in the rules text followed by thousand / million / billion / trillion (and no strike is already ≥ 100,000), all strikes of that event are multiplied by it on load, and each market's own strike with it. No unit word → the ladder borrows the scale of another event in the same Kalshi series when that one states it and the raw strikes are the same size (within 3×); this fixes Coinbase Q4 2025 ("above 200 trading volume", siblings say "360 billion"). Otherwise no change.

## 4. Stage 3: Kalshi prices at the estimate time (`src/lib/prices.ts`)

- Kalshi lists one "above X?" contract per strike. For each strike take the **last price at or before the estimate time**. Nothing later is ever used (a code assertion stops the run if it is).
- Use the midpoint of the latest available valid two-sided quote when its spread is at most **10 cents**. Otherwise use the most recent available trade. Exclude prices older than **24 hours** and strikes without a price before pooling or fitting. Stale prices remain available in the inspector. A ladder with a majority of stale or missing prices is flagged as low quality.
- Public minute prices come from the local contract store (`public/data/contracts/kalshi/…/prices.parquet`).

## 5. Stage 4: Kalshi's "middle guess" K (`src/lib/distribution.ts`, `src/lib/kEstimate.ts`)

1. Convert prices to a "chance the reported number ends above each strike" curve.
2. **Clean it**: force it to fall as the strike rises (weighted isotonic fit, weights = volume), then clip to 1%–99%.
3. Fit a normal curve (probit regression). Flags: `INVERTED` (slope ≤ 0, excluded), `POOR_FIT` (R² < 0.9 with ≥3 strikes), `FEW_STRIKES` (<3 usable strikes), `OUT_OF_LADDER` (curve never crosses 50%).
4. **K, the market's estimate** has two versions; the page default is the first:
   - **50% threshold** (`KMedianInterp`): where the cleaned curve crosses 50% (straight lines between strikes).
   - **Distribution mean**: the fitted normal's mean.
5. The two methods qualify independently. A ladder can provide a 50% crossing without a usable normal fit, or a fitted mean without crossing 50% inside the observed strikes. The selected method defines which estimates enter the accuracy sample. Sanity flags for the fitted mean are informational.
6. Volume tag HIGH_VOL / LOW_VOL: split at the median cumulative ladder volume among batch estimates with at least one usable market estimate.

## 6. Stage 5: Errors against the reported number (`src/lib/mkTests.ts`, `src/lib/errorBase.ts`)

For each estimate time, with A = reported number and **B = the error base** (the number every miss is divided by):

- Signed error of a forecast X = `(X − A) / B`. Its absolute value is the **miss**, in the base's unit.
- **d (page: "M Science error − Kalshi error")** = `|M−A|/B − |K−A|/B`. **Negative = M Science closer; positive = Kalshi closer.**
- Accuracy requires a reported value, a usable M Science and selected Kalshi estimate, and a defined, positive B. A zero Kalshi estimate still qualifies. The separate relative gap `(M − K)/K` is unavailable when K = 0.

### Error base B (selector above the Results, Contracts and Report tabs; testing since 2026-11-30)

| Base | B = | Unit of a miss | Needs |
|---|---|---|---|
| **MASE** (default) | the metric's typical change from the same period a year earlier: mean of `\|A(y, q) − A(y − 1, q)\|` over the **8** most recent such changes strictly before this period (with gaps in the file these can reach further back), for the same ticker and metric in the M Science file. Quarterly and full-year (Q0) series are kept apart. | × typical yearly change | ≥ **4** such changes (about two years of earlier quarters for a quarterly row; five earlier full years for a full-year row) and a nonzero mean |
| **Steps** | the gap between neighbouring strikes on the matched event's Kalshi ladder: sort the distinct strikes (base units, after the rules-text scale), take the gaps, use the **median** gap. Strikes 90, 100, 110 → Steps = 10. | Kalshi ladder steps (1.0 = one rung) | ≥ 2 distinct strikes |
| **% of reported** (original) | `\|A\|` | % of the reported number; differences in percentage points | A ≠ 0 |

- **Why.** With `|A|`, metrics near zero (comps, growth rates, margins) dominate the average. Across the 431 Kalshi KPI ladders in the store, one step is a median 1.8% of the value, but ranges from 0.07% (store counts) to 100–200% (comps ladders centred near zero), a ~3,000× spread. MASE is the scaled error recommended by Hyndman & Koehler (2006) for this problem; Steps is a market-defined ruler kept as a check.
- **What it can and can't change.** B is the same for M Science, consensus and Kalshi within a contract-quarter (one event, one ladder, one MASE scale), so it never changes who was closer on any one quarter or the direction test (for % of reported this assumes the file gives one reported value per quarter, as it should), and on a common set of quarters it leaves win counts unchanged. It changes how much each quarter weighs in means, the t-test, the Wilcoxon ranks and the far-out shortcut. Each base can score a different set of quarters, so overall counts can still move. Quarters without a scale for the chosen base are counted on the Results headline and in the PDF ("could not be scored because …") and listed with the reason under detailed checks, never dropped silently.
- **MASE uses every reported value among the file's accepted rows** (after ingest's rejections and earnings-date drops), including periods with no Kalshi event, and only periods before the scored one. Rows whose metric has fewer than four earlier same-period changes are excluded under MASE (the Results tab shows how many). A zero reported value is scorable under MASE and Steps.
- **Consensus and Kalshi**, the timing windows, the headline, the Contracts tab, the PDF and the findings JSON all use the selected base. The **timing check** runs on the publications the selected base scores, but its "within 0.05% of actual" flag is always % of reported (a reported 0 is flagged only when M is also 0), because it is a red flag on timestamps, not an accuracy score. The **Matching** tab's settlement check also stays on % of reported and says so in its column headings. The findings JSON is `schemaVersion: 3` with an `errorBase` field; `make_findings_deck.py` reads older exports as % of reported.
- **Does the error base change the answer?** (Results, detailed checks) runs all three bases twice: each on the quarters it can score, and all three on only the quarters every base can score (so differences there come from the ruler alone). Each row shows N, mean difference, 95% interval, p-value and win counts, plus the MASE coverage count.
- **One observation per contract-quarter.** Calculate each forecaster's miss on the same publications, average the misses within the quarter, then give every quarter equal weight. For consensus, use only the publications with a contemporaneous consensus estimate, including for its matched Kalshi comparator.

## 7. Stage 6: Statistics (`src/lib/mkTests.ts`, `src/components/match/Results.tsx`)

- **Main test:** two-sided paired t-test on d across contract-quarters (H₀: average d = 0), with a 95% confidence interval. The all-quarter sample is primary. Alternative methods, subgroups, and exclusions are exploratory. Inference assumes independent contract-quarters, and p-values are unadjusted for multiple comparisons.
- **Supporting.** The Wilcoxon signed-rank test evaluates paired differences by rank. The direction test evaluates whether M Science and the actual point to the same side of Kalshi (see section 7b).
- **Win counts and median** ("Does one contract change the answer?" panel): how many contracts M Science was closer on vs Kalshi, median and mean difference.
- **Exclusions:** manually exclude quarters or use the shortcut for quarters with an absolute miss difference above **30 percentage points** (% of reported), **10 steps** (Steps) or **3× the typical yearly change** (MASE) (`FAR_OUT` in `src/lib/errorBase.ts`). The 30-point cutoff was chosen after inspecting the data; the Steps and MASE cutoffs were set without looking at data. Use the full included sample for the primary result and describe exclusions when reporting a sensitivity check.
- **Timing check panel:** lists scored estimates made within 3 days of the market close, or that equal the reported number to 0.05%. Informational.
- Groups: All / T1 / T2 / High-volume only. The last group includes contract-quarters with at least half their paired publications strictly above the batch volume median.

### Accuracy by timing (exploratory)

Dashboard and report timing use the same elapsed-day windows before midnight UTC on the indexed public report day: **(30, 90], (14, 30] and [1, 14]**, labelled 90–31, 30–15 and 14–1. Fractional elapsed days remain in their window. Within each window, the paired misses are averaged per quarter as in the main result. A contract-quarter may contribute once in several windows.

Snapshots without a public report date, made less than 1 day before the report date, or more than 90 days before it are excluded from this breakdown and counted visibly. The all-up contract-quarter result remains the primary result. Timing-window results are exploratory—especially below 30 observations—and are not a standalone marketing claim.

## 7b. Headline numbers (`src/lib/breakouts.ts`, `src/components/match/Headline.tsx`)

- **Right side of Kalshi:** per publication, compare the sign of M − K with A − K. Per quarter, compare the signs after averaging the signed gaps scaled by the error base (one value per quarter, so the base cannot flip a sign). Ties with Kalshi on either side are omitted. The exact two-sided binomial test uses a 50% null hit rate for non-tied observations.
- **By timing:** uses the same three windows and quarter-level comparisons as the detailed timing table.
- **By volume:** divides contract-quarters into thirds ranked by average cumulative ladder volume at their paired publication times. Cut points depend on the file, and equal volumes can be split when grouping by rank.

## 7c. Backtest, Stage 1 (`src/lib/backtest.ts`, `src/lib/publications.ts`, `src/lib/books.ts`)

The agreed default uses every eligible publication, a fresh **$1,000** per publication, exclusive **10–90¢** price limits, a **24-hour** order-book age limit, and a **7%** taker-fee multiplier. M is the published estimate, X is the strike, T is the supplied publication timestamp, and P is the simulated fill price in dollars per contract.

1. The dashboard and report use all linked estimates after manual exclusions. Candle history, K, and eligibility for accuracy scoring do not affect this cohort. Execution requires a publication time and an ABOVE ladder. **A date-only estimate trades at 11:59 p.m. New York time on its date** (the latest possible time, so it never trades before the estimate existed; the Backtest tab and report say how many updates use this). A row with an unverified clock time cannot execute. A known public report day rules out estimates at or after 00:00 UTC on that day. Publications from before book history are counted and skipped.
2. Local public books come from Predexon (`scripts/fetch_kalshi_books.py`). History starts **2026-01-08**. The store keeps the last snapshot before each HH:59 UTC and the top 15 levels per side. The simulator uses the newest stored snapshot at or before T, at most 24 hours old. NO asks are 100¢ minus YES bids.
3. Buy YES when M > X, buy NO when M < X, and skip a tied strike. Pool available whole contracts across the aligned strikes within the exclusive price band. Simulate buys from the cheapest ask upward until the remaining budget cannot cover any more fills including fees.
4. The fee per fill is 0.07 × contracts × P × (1 − P), rounded up to the cent. Hold through resolution for a $1 payout per winning contract. Use Kalshi's market outcome where available, then use the reported number > X as a fallback. A publication with a fill of unknown outcome counts toward simulated fills. Profit, fees and return summaries use publications with all fills resolved. Return is net profit divided by the sum of purchase costs and fees. The profit curve uses known settlement dates.
5. Sensitivity settings include a 20–80¢ band and the first or latest eligible publication per contract-quarter. Publication selection precedes checks for fresh books and available fills. When offers have the same price, the simulator fills the strike further from the estimate first. Each publication gets a fresh budget, and simulated purchases do not deplete later snapshots.
6. **Value at decision time** (`valueAtDecision`). Price is the midpoint of the snapshot's best bid and ask for the indicated side. Payout is 100¢ for a winning side and 0¢ otherwise. Value is payout minus price before costs. Each strike with an indicated side, fresh book, an available whole contract strictly inside the chosen band, and a known outcome counts once, regardless of budget use. Decisions missing a bid or ask are counted separately. Net profit per resolved contract uses simulated fill prices and fees.

Not implemented: the deck's 2σ hard stop (σ undefined), Stage 2 (trust weight w, ¼ Kelly), rebalancing.

- **Profit by timing and by volume (exploratory).** Settled trades are split into the accuracy timing windows (days from the trade time to 00:00 UTC on the report day) and into volume thirds (quarters that traded, ranked by average cumulative ladder volume at their estimate times). Each group shows trades, how many made money, net profit, money spent and return. There is no error-base split: the trading rule never uses the error base.

## 8. Exports and distribution

- **PDF.** Uses the selected Kalshi method and all tiers after manual exclusions. The default simulation leads the report. Alternative price bands and publication rules are retrospective sensitivity analyses. The matching funnel covers the full input from 2024 onward. Report generation waits for the settlement checks, and changes to the analysis invalidate the preview and download. The PDF records the run ID, index version and build time, and analysis revision.
- **Findings JSON.** Uses the selected method, detailed Results group, and manual exclusions. Version 2 includes method and group metadata and aggregate accuracy figures. The slide generator reads current and legacy formats.
- **Minimum cohort size.** Both exports withhold performance for groups with fewer than five contributing contract-quarters. The PDF uses the settled trading quarters for each return scenario and the quarters contributing to each accuracy or value statistic. A timing or volume breakdown displays counts and withholds the entire breakdown’s performance when any nonempty group falls below five. Exports carry aggregate counts and omit individual quarter errors. Five quarters is a reporting rule.
- **Local and packaged data.** The private working index and browser session can contain confidential material. The production build ships only allowlisted market files and match fields, including permitted metric labels and statuses. Reviewer identities, timestamps, notes, raw market exports, and unrelated local files are omitted, and the packaged baseline is reduced to two counts. R2 sync uses a separate market-file allowlist.

## 9. Public Kalshi data

| Script | Does |
|---|---|
| `fetch_kalshi_contracts.py`, `discover_kalshi_contracts.py` | Public series/event/market metadata and minute prices. Only tickers and Kalshi codes are sent, never client values. `--all-kpi` pulls every quarterly KPI series whose owner can be named from its series code. |
| `kalshi_index.py` | Parses each event's rules text into fiscal year, quarter and metric phrase, builds `match_index.json`, applies approvals. `update` never overwrites approved/rejected rows. |
| `sync_store.py` | Shares the contract store through the team's R2 bucket. |
| `fetch_kalshi_books.py` | Historical Kalshi order books from Predexon (key in `.env`, free plan works, 1 req/s; Dev plan 20 req/s). Sends only public market tickers and time ranges. |
| `match_report.ts` (`npm run match:report -- <export>`) | Names-only coverage report: runs the matcher on ticker / metric / unit / quarter (no values, so size checks are skipped) and lists suggestions and rule stops. Prints to the terminal only. |
| `make_findings_deck.py` | Builds the Early Findings + Next Steps slides from the page's anonymous `findings_summary.json` (numbers only). |

Kalshi rule-text parser handles the current wording ("reports above X … in Q2 2026", including negative strikes) and the older wording ("has more than X … in 2024 Q1", "adds X … or more in 2024 Q1"). Older "adds" / "has added" ladders count a net change in the quarter, so the parser keeps the verb (phrase "subscribers added", read as `add`) instead of reading them as a subscriber level. Annual figures are kept but cannot match a quarterly key.

## 10. Known limits and open questions

- **Coverage is the ceiling.** Kalshi KPI contracts exist only from about 2024 (mostly 2026–27). Older M Science history cannot match.
- **Publication time** (section 2): raw exports date each estimate by `START_DATE` only; how soon after that date M Science really published decides how fair the comparison time and the close guard are.
- **Thin ladders.** Two distinct priced strikes determine a fitted line when a fit exists. Sparse fresh prices can make either market estimate unreliable or leave it unavailable.
- **Percent error near zero** blows up for growth/margin metrics. Addressed by the MASE default and the Steps check (section 6); % of reported is kept for comparison.
- **MASE needs history.** A quarterly metric needs about two years of earlier quarters in the file; a full-year row needs five earlier full years. If the export only covers recent periods, MASE scores few quarters; read the coverage line under "Does the error base change the answer?".
- **MASE is the pre-chosen primary base; Steps and % of reported are sensitivity checks.** A very stable metric gets a tiny MASE scale and can still dominate the mean and the t-test; the Wilcoxon test and the common-quarter comparison help judge that.
- **Scales are not strictly as-of the estimate.** MASE can use the previous quarter's change even when an early estimate was published before that quarter was reported, and Steps uses the event's final strike list. Both forecasters share the scale, so neither is favoured.
- **Steps depends on Kalshi's ladder design.** Kalshi picks round spacings (5M vs 10M), so the ruler is coarse (roughly a factor of two), and Kalshi chose it. It is the same for both forecasters, so it cannot favour either within a quarter.
- **Owner of newly discovered series** is inferred from the Kalshi series code (SEC's company list needs a contact email, so it is not used). A wrong owner cannot create a false match for a different real ticker, but check odd ones (e.g. a legacy code carrying another company's metric).
- **Sub-segments vs totals** (e.g. a brand's payers vs the parent's total, consumer vs total volume) look similar by wording but are different numbers: do not approve them.
- The number of usable periods depends on the input and the local contract snapshot. Treat small cohorts as exploratory.

## 11. Questions to ask M Science

Tick these off and write the answer next to them. Until the first one is answered, every result is **preliminary**.

- [ ] **What does `LAST_MODIFIED` mean: the first time the estimate was published, or the last time the row was edited?** A last-edit timestamp can misstate when a forecast was available. That affects the market comparison time and the close guard. Ask for a "first published" date if one exists.
- [ ] **Can we verify publication times for estimates flagged by the timing check?** The check marks near-exact matches to the reported value and observations close to market close for review.
- [ ] **Do they have the company's actual report date/time for each estimate row?** That would replace the 48-hour near-close rule with an exact "before the release" test.
- [ ] **Which M Science metric names are segments of a total** (e.g. a brand's payers, consumer vs institutional volume, standalone vs total orders)? We do not match those to Kalshi's totals; a definition list would let us be sure.

## 12. Changelog of rules and decisions

| Date | Change | Why |
|---|---|---|
| 2026-11-08 | Rule-text parser: negative strikes and the older wording | 64 events had no fiscal period; 45 more became readable |
| 2026-11-08 | Wording-similarity matching (≥0.8 auto, ≥0.5 review, margin 0.25, meaning-changing words never auto) | Strict exact-phrase matching left most contracts for manual review |
| 2026-11-08 | Ticker aliases applied to the Kalshi side | Kalshi `GOOG` never matched M Science `GOOGL` |
| 2026-11-08 | `--all-kpi` discovery: 61 more quarterly series | Store held 101 of ~263 Kalshi KPI series |
| 2026-11-08 | Ten events approved by Claude on the user's delegation, comparing Kalshi's rules text with the metric name. Approvals carry a note in the index. Events: KXABNB-26APRNEB, KXABNB-26NOVNEB, CBVOLUME-Q2-24, CBVOLUME-Q3-24, KXCBVOLUME-Q1-25, KXCBVOLUME-Q2-25, KXBBY-26AUGDOMCOMP, KXDKNG-26NOVMARGIN, KXKR-26SEPIDSALES, KXMTN-26JUNSKIER | User asked for automated review. Segment-vs-total candidates were deliberately left unapproved |
| 2026-11-08 | `after_close` guard, then widened to `near_close` (48 h) | Estimates after the market closed were being scored; DoorDash showed the market stays open ~1 day after the release |
| 2026-11-08 | "Without the extreme contract" view, 30-point cutoff | One contract (Best Buy domestic comps, M Science exactly right on a big surprise) flipped the average. Cutoff chosen after seeing it |
| 2026-11-08 | Results page simplified: one chart with a "leave out far-out contract" checkbox, win counts in one line, timing check collapsed unless something is flagged | Page was getting long and busy |
| 2026-11-08 | Timing check panel | Spot estimates equal to the reported number or close to the market close |
| 2026-11-12 | Report-relative timing windows | Test whether M Science is more accurate earlier without allowing repeated revisions to overweight a contract-quarter |
| 2026-11-27 | Headline "right side of Kalshi" test, three timing periods, volume thirds; Stage 1 backtest on Predexon order books (10–90¢ band, 7% fee, hold to settlement); matching funnel (ticker → quarter → metric) with hand approval only | Nov 20 / Nov 24 meetings. Predexon verified on six KPI ladders; its history starts 2026-01-08, not Oct 2025 |
| 2026-11-27 | Smarter matching: KPI shorthand + plural rule, ladder-size evidence (`auto_fit_key`, ≥0.6 wording, unique fit), neighbouring-quarter candidates (review only), reasons shown per suggestion, spot-check list with Reject | Nov 24: matcher missed true matches that share ticker and quarter; fiscal vs calendar labels; keep people approving, no AI |
| 2026-11-27 | Link check against Kalshi's settled strikes and value (units / different / same), Results warning, leave-out and reject per row; one-quarter period-shift approvals | Real run showed a few huge misses (avg M miss 49% vs 5.6% on high-volume) typical of wrong links, not forecasts |
| 2026-11-27 | Series memory (`auto_series_key`); Kalshi strike scale from "million/billion" in rules text; funnel counts 2024 onward only | Unlinked later quarters of approved series; 2024–25 Spotify/Netflix/Coinbase ladders stored in millions were blocked by the unit check |
| 2026-11-27 | Index edits by Claude on Sebastian's delegation (metric names only, never values): approved 23 Kalshi events (KXAFRM-26NOVGMV, KXAFRM-27FEBGMV, KXCAKE-26OCTCOMP, KXCAKE-27APRCOMP, KXDKNG-26NOVMUP, KXDKNG-27MAYMUP, KXDUOL-26NOVDAU, KXDUOL-27MAYDAU, KXRBLX-26OCTDAU, KXRBLX-27JULDAU, KXTGT-26NOVCOMP, KXTTAN-26SEPGTV, KXTTAN-26DECGTV, KXULTA-26DECCOMP, KXWMT-26AUGUSCOMP, KXWMT-26NOVUSCOMP, KXKR-26SEPIDSALES, KXKR-26DECIDSALES, KXMELI-26AUGITEMS, KXMELI-26NOVITEMS, KXMELI-27MAYITEMS, KXMELI-26OCTGMV, KXMELI-27MAYGMV); KXKR-26SEPIDSALES re-pointed from a dollar-level metric to the growth-% metric; 16 fake-data DEMO approvals reset to unlabelled. M Science metric names are in the local index only, not here. Backup kept outside the repo | Manual 1:1 pass requested; one approval was a level-vs-growth mismatch |
| 2026-11-27 | Concept synonyms (comps/SSS/identical, Y/Y/change/increase, ex-fuel, GMV volume…), % vs level conflict and `unit_kind` block, best-sibling rule, more ticker aliases | A names-only dry run showed common comp-sales abbreviations scoring 0.4 against Kalshi's "comparable restaurant sales"; a level metric approved on a growth ladder; a brand figure competing with the company total |
| 2026-11-27 | Series memory keyed by prefix + metric code; `match:report` command | Names-only dry run showed prefix-only memory linking Coinbase volume → monthly transacting users, Robinhood funded accounts → Gold subs, Roblox DAU → hours, Sea GMV → Garena payers |
| 2026-11-27 | Full-year (Q0) matching end to end; `COUNT (#)` and `Cents` units; scale borrowed from series siblings; discovery gap found: 57 Kalshi series with events for M Science companies were never stored (mostly yearly KPI series, plus a new-members series and three revenue series) and were pulled | Deep dive: thousands of full-year rows were rejected at ingest; an approved customer-count link never scored because "COUNT (#)" was not a known unit; discovery only searched the Financials category |
| 2026-11-28 | `book.json` (Kalshi order books) added to the R2 sync allow-list, validated as a Predexon order-book file | Oscar's OK: one ~400 MB upload instead of a day-long pull per teammate. Predexon's terms are silent on team sharing; asking them |
| 2026-11-28 | Downloaded the 57 missing series; contract list 476 → 559 events (95 yearly). Conflict words added: new / adds (flow vs level), revenue / sales / bookings (money vs count) | Kalshi "new members" (a flow) was suggested for a total-members metric, and a passenger-revenue metric for Kalshi "passengers" |
| 2026-11-30 | Backtest tab: value at decision time (mid price vs where the contract resolved, per decision) | Oscar: show how much value there usually is at M Science estimate time, not the average price paid |
| 2026-11-30 | Settlement review includes linked periods with a reported value, including zero, independently of forecast eligibility. A recorded zero settlement is compared directly. Missing evidence is counted separately. | Distinguish settlement consistency from forecast accuracy. |
| 2026-11-30 | Align dashboard and PDF accuracy on the selected Kalshi method, common paired quarter aggregation, continuous timing windows, and paired consensus coverage. Handle zero actuals as undefined percentage errors and retain zero Kalshi estimates in accuracy. | Keep results and contract detail consistent across the same sample and show exploratory comparisons clearly. |
| 2026-11-30 | Start the backtest from all linked publications and require a reliable clock, a supported ladder, and pre-report timing when the report day is known. Select first and latest from eligible publications. | Make the dashboard and PDF use the same sample and avoid simulating execution at an inferred time or after public results may be known. |
| 2026-11-30 | Exclude missing and stale strike prices before ladder smoothing and either Kalshi forecast method. | Use observed prices no more than 24 hours old for the accuracy comparison. |
| 2026-11-30 | **Error base selector.** Misses are divided by B: **MASE** (default; mean \|same-period-last-year change\| over the latest 8 earlier periods, ≥4 required), **Steps** (median gap between neighbouring Kalshi strikes), or **% of reported** (\|A\|, the old rule). Far-out shortcut per base (30 pp / 10 steps / 3×). Zero actuals scorable under MASE and Steps. Side-by-side comparison and MASE coverage on Results; dismissible notice at the top of the page. | Oscar: % of reported lets near-zero metrics (comps) dominate. Measured: one ladder step is 0.07%–200% of the value across 431 KPI ladders. MASE is the textbook scaled error (Hyndman & Koehler 2006, already cited); Steps is the market's own ruler, kept as a check. |
| 2026-11-30 | Parser keeps "added" for older "adds X" / "has added X" Kalshi ladders; `added` reads as `add` in wording similarity | Net-add ladders (2024–25 subscriber series) were read as subscriber levels and never paired with a net-adds metric: 11 of 75 PM-reviewed contract-quarters were missed with no suggestion |
| 2026-11-30 | **Team approvals file** `public/match_approvals.json`: approve/reject also write a shared record (ticker, period, metric fingerprint, no names or notes); the pipeline applies it per file; builds ship it without reviewer names | Approvals lived only in each person's local index, so every teammate started with zero links (this machine: 0 of 437 events approved). Fifteen PM-reviewed events approved by Claude on Oscar's delegation (one per Kalshi series); with series memory they link all 75 PM-reviewed contract-quarters in a names-only check |
| 2026-11-30 | Wording similarity: vocabulary rules above (level markers, whole-company words, threshold wording, bracket hints and acronyms, net adds, comps on transactions, customer-segment conflicts). Formula and thresholds unchanged | Three approaches (vocabulary, asymmetric coverage, head-noun parse) were tried by subagents against a names-only replay of the full M Science KPI catalog with every sibling metric; vocabulary won: known-correct pairs linked automatically 67 → 99 of 122, misses 14 → 2, wrong automatic links 0 → 0. With the team approvals: 117 of 122 and all 75 PM-reviewed contract-quarters. Synthetic cases in `similar.check.ts` |
| 2026-12-01 | Raw exports: forecast time = `START_DATE` (date only) instead of `LAST_MODIFIED`; consensus/reported attach only in the estimate's unit group (rescaled across K/M/B); half-year rows skipped; Backtest tab explains that date-only files need a study-format clock time | In the latest pull 88% of rows share one `LAST_MODIFIED` (median 839 days after `START_DATE`), so 42,306 of 71,463 estimate revisions were dropped as duplicates of one fake time and 76 were blocked as near-close. A mock with the real layout now drops 179. 41 keys had paired values in mixed units (a 1,000× error on 11) |
| 2026-12-01 | Review list: a neighbouring-quarter event is not suggested when the file has the same metric for that event's quarter; a suggestion whose events are all already linked to another key moves to `no_contract` (audited `linked_elsewhere`). Synthetic cases in `select.check.ts` | Oscar: the review list was noisy. On the demo raw export (real layout, mock values) review rows 376 → 65 (144 → 27 contract-quarters, "likely to check" 41 → 4); 179 rows had only neighbouring-quarter suggestions the file already covered, 132 pointed only at linked events. Every Kalshi event they named is still linked (53) or suggested on its own row (11). Links and blocks unchanged (274 / 54) |
| 2026-12-04 | Backtest: date-only estimates trade at 11:59 p.m. New York time on their date instead of being skipped; the Backtest tab, report page and PDF count how many updates use the assumed time. The report-day cutoff (00:00 UTC) still applies, so an estimate dated the day before the report is skipped | Raw M Science exports carry only `START_DATE`, so every update (341 on the current file) was skipped and the simulation was empty. The latest time on the date is the conservative choice: it can only use prices from after publication |
| 2026-12-04 | Timing windows: five windows (90–61, 60–31, 30–15, 14–8, 7–3) become three, 90–31, 30–15 and 14–1 days before the report; the near edge moves from 3 days to 1 day | Team request for the slides: fewer, larger groups (the 90–61 window had 2 quarters). The observation is still taken before 00:00 UTC on the report day, so it never sees the report; estimates 1–3 days out may sit next to the near-close timing check and are exploratory |
| 2026-12-04 | `kalshi_index.py`: 77 more companies (GOOG included as an alias row) in the fiscal year-end list (`FISCAL_YE_MONTH`), from company filings. KMX, STZ and ATZ end in Feb; CCL in Nov; ZS in Jul; DOL, FIVE, GTLB, IOT, PATH, VSXY and ZM in Jan; the rest in Dec. NP, SPCX and CTCQ were left out (not confirmed) | 80 tickers had no entry, so their events were flagged "fiscal vs calendar not certain" and never auto-labelled. After the change only 16 events stay unclear. Every new entry agrees with the settlement-window check on settled events (no `settle_date_outside_window`) |

| 2026-12-05 | Backtest tab: profit split by timing window and by contract-volume third | PM asked whether the trading result depends on timing and liquidity, as accuracy does. Exploratory; groups are small |
