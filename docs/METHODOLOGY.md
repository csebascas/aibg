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
| Match key | `TICKER|Metric|FiscalYear|Qn`, where **Q0 = the full fiscal year** (M Science `AF_QUARTER_NUM` 0; Kalshi yearly markets "in fiscal 2026"), built the same way on both sides. Ticker aliases applied (`FB→META`, `GOOG→GOOGL`, `SQ→XYZ`); metric compared by trimming, collapsing spaces and ignoring case. **No synonyms.** | n/a |
| Units | The unit column is parsed (`USD`, `%`, `COUNT (M)`, `COUNT (#)`, `Unit (000's)`, `Cents` = USD ÷ 100…). Different scales of one unit are converted to a base unit; **different currencies are never converted**. | Values rescaled |
| Estimate time | `LAST_MODIFIED` (read as New York time). A date with no time of day = the **previous day 23:59 ET** (earliest possible, so it never leaks later prices). | n/a |
| Duplicate snapshot | Same key **and** same estimate time: the later line is kept. Several estimates at *different* times for one contract are intentional: each is compared separately. | Older copy dropped (`duplicate_snapshot`) |
| Optional earnings/report date column | An estimate dated on or after it is excluded. | Dropped (`after_earnings`) |

> **Open question (important):** `LAST_MODIFIED` may mean "last edited", not "first published". A number made before the report but re-saved after it would look like a post-report estimate. Ask MScience what the column means.

## 3. Stage 2: Select, matching an estimate to one Kalshi event (`src/lib/select.ts`, `src/lib/similar.ts`)

The Kalshi side is the local index `public/data/contracts/match_index.json` (git-ignored), built by `scripts/kalshi_index.py` from public Kalshi metadata. A row is matched in this order:

1. **Approved event with the same key** → use it (`exact_key`). More than one approved event for a key → blocked (`one_to_one`), a person must pick.
2. **Only a proposed event** with the key → waits for a person (`pending_review`).
3a. **Series memory** (`auto_series_key`): if a person approved another quarter of the same Kalshi series (event-code prefix **plus the metric code after the date**, e.g. `KXLOW|COMP`; 36 prefixes such as `KXLOW` carry several metrics) or the same Kalshi phrase, for the same ticker and the same M Science metric, the unlabelled event for this quarter links automatically. A series approved for two different metrics of one company carries nothing. Still behind the fiscal-window and unit checks.
3. **Unlabelled Kalshi event, same ticker + fiscal year + quarter, and the same metric phrase** (compared after lowercasing and removing punctuation) → if exactly one, auto-match (`auto_exact_key`); several → review (`auto_metric_review`).
4. **Similar wording and size** (`src/lib/similar.ts`), among this ticker's unlabelled events:
   - **Same concept, one spelling** (`PHRASES` / `SAME` in `similar.ts`): SSS / comps / comparable / same-store / same-restaurant / identical sales → "comp" (always a % change; "store / restaurant / brand / sales" then only say which comp); Y/Y / YoY / change / increase → growth; "excl. / ex- / without fuel" → one token; constant currency → one token; US & Canada / UCAN → one token; unit sales / units sold → volume; traffic / trans → transaction; membership → member; additions / adds → add; GMV = gross merchandise **volume**; GTV, GPV, TPV, MUP, ASM, RPM, DAU, MAU spelled out.
   - Common KPI shorthand is spelled out first (subs → subscribers, GMV → gross merchandise value, GMS → gross merchandise sales, comps → comparable sales, MAU/DAU, ARPU…), and plurals are made singular (deliveries → delivery). Shorthand only maps spellings of the same measure, never two different measures.
   - Score = shared words ÷ all words, after dropping filler (`the, of, and, in, a, an, for, to, by, total, consolidated, company, overall, reported, number`).
   - **Meaning-changing words** (US/domestic/global/…, growth/margin/rate/share/mix/per, adjusted/organic/net/gross/ex-fuel/constant currency, digital/online/store/wholesale/retail/franchise/standalone/segment, new/net adds vs a level, revenue/sales/bookings vs a count…) on only one side set a *conflict*, which can never auto-match.
   - **% vs level** (`unitClash`): an M Science % metric against a count/amount ladder, or the reverse, is a conflict in matching and **blocks even an approved link** (`unit_kind`). Kalshi counts as % when its rules say "%"/percent, its phrase is a rate word (growth, comps, margin, rate, share), or a strike is negative. Checked against all 115 approved links: no false blocks.
   - **Best sibling wins**: an automatic link (wording or size rule) must be the best of all this company's M Science metrics for that quarter. If another metric fits the Kalshi event as well or better (a company total vs one brand's figure, on a total ladder), it goes to a person, with the reason shown.
   - **Size evidence:** the ladder "fits" when consensus (else the M Science estimate) is inside the strike range widened by 15% of the largest strike.
   - Same fiscal quarter, score ≥ **0.8**, no conflict, ahead of the runner-up by ≥ **0.25** → auto-match (`auto_similar_key`).
   - Same fiscal quarter, the **only** ladder in that quarter that fits, score ≥ **0.6**, no conflict → auto-match (`auto_fit_key`). GMV vs GMS scores 0.5, so it always goes to a person.
   - **Neighbouring quarter** (one quarter either side, Kalshi closes after the estimate and within 150 days): catches fiscal vs calendar labels. **Review only, never automatic.**
   - Review list (`similar_metric_review`): score ≥ **0.5**, or any word overlap plus a size fit with no conflict. Each suggestion carries its reasons (same/neighbouring quarter, wording %, size fits, meaning differs).
   - Every automatic link is listed on the Matching tab ("Linked automatically by a rule") with a Reject button.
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

### Link check against Kalshi's settlement (`src/lib/linkCheck.ts`, Matching tab "Check the links")

For every scored contract-quarter, M Science's own reported number A is compared with how Kalshi settled the linked event:
- Each strike with a result: A above the strike should mean YES. Strikes within 0.5% of A are not counted (rounding).
- Kalshi's settled value, brought onto the strike scale (Kalshi sometimes stores it ×1e9 or ÷1e9).
- **Units differ:** A would agree if divided by a power of ten (×1000, ×1e6…). **Different number:** strikes settled against A, or the settled value is more than 10% from A. **Same number:** neither.
- A flagged link is not removed automatically. A person leaves it out of the results (reversible) or rejects the link (written to the index with a note).
- Approving a Kalshi event whose quarter label is one quarter off M Science's (fiscal vs calendar) needs `--period-shift`; both labels go into the approval note and the event's original label is kept in `kalshiFiscalLabel`.

### Full-year markets

Kalshi's yearly KPI markets ("Above 3.4% … in fiscal 2027") are read as quarter 0 and match M Science's full-year rows (quarter 0) of the same fiscal year. A full year never pairs with a neighbouring quarter. Approving one needs a `Q0` key; `kalshi_index.py approve` refuses a quarter key on a yearly market and the reverse.

### Kalshi ladders written in millions (`strikeScaleOf` in `src/lib/matchIndex.ts`)

Older Kalshi series state strikes as "more than 236 million subscribers" but store 236. When a strike value appears in the rules text followed by thousand / million / billion / trillion (and no strike is already ≥ 100,000), all strikes of that event are multiplied by it on load, and each market's own strike with it. No unit word → the ladder borrows the scale of another event in the same Kalshi series when that one states it and the raw strikes are the same size (within 3×); this fixes Coinbase Q4 2025 ("above 200 trading volume", siblings say "360 billion"). Otherwise no change.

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

- error of a forecast X = `(X − A) / A`; **miss** = its absolute value (a percent of the reported number).
- **d (page: "MScience error − Kalshi error")** = `|M−A|/|A| − |K−A|/|A|`. **Negative = MScience closer; positive = Kalshi closer.**
- Excluded, and listed in the audit log: not reported yet, reported number 0, no K, K = 0, no M.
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

## 7b. Headline numbers (`src/lib/breakouts.ts`, `src/components/match/Headline.tsx`)

- **Right side of Kalshi** (asked for on Nov 24): right if sign(M − K) = sign(A − K); ties left out. Counted per contract-quarter (M and K averaged over its estimates), exact two-sided binomial p against 50%. Also shown per estimate.
- **By timing**: 90–31, 30–15, 14–3 days before the report date (the three groups shown on Nov 20). Counts estimates.
- **By volume**: thirds of the file's contract-quarters by contracts traded on the whole ladder up to the estimate time. The cut points come from the file itself.

## 7c. Backtest, Stage 1 all-in rules (`src/lib/backtest.ts`, `src/lib/books.ts`, `src/components/match/Backtest.tsx`)

Order books: Predexon `/v2/kalshi/orderbooks-subcent`, pulled by `scripts/fetch_kalshi_books.py` into `public/data/contracts/kalshi/<market>/book.json`, shared through the team's R2 bucket (`sync_store.py pull`) since 2026-11-28. History starts **2026-01-08**. We keep the last snapshot before each HH:59 UTC (date-only estimates are priced at 23:59 ET = 03:59/04:59 UTC, exactly on the grid) and the top 15 levels a side.

1. For each strike: M > strike → buy YES; M < strike → buy NO; equal → skip.
2. Book = newest stored snapshot at or before the estimate time (code assertion), at most **24 h** old. NO asks = 100 − YES bids.
3. Pool the asks of every aligned strike; buy cheapest first (best payout multiple) until the per-estimate budget (default **$1,000**) runs out.
4. Price band: skip levels at or below **10¢** or at or above **90¢** (Nov 24; 20–80¢ selectable).
5. Fee per fill = ceil-to-cent(0.07 × contracts × P × (1 − P)). Hold to settlement; $1 per winning contract. Kalshi's own market result, else reported number > strike.
6. Every estimate trades with fresh money by default (first / latest per quarter selectable). Our own buys do not deplete later books.

7. **Value at decision time** (`valueAtDecision`): for every strike where the rules would buy (side chosen, book at most 24 h old, an ask inside the band, result known), price = midpoint of best bid and best ask in that snapshot, in cents of the side chosen (NO = 100 − YES mid); payout = 100¢ if that side won, else 0¢; value = payout − price. Each decision counts once (no weighting by quantity or dollars, and independent of whether the budget reached it). Decisions whose snapshot lacks a bid or an ask are skipped and counted. Shown: count, mean, median, share above 0, mean price, YES/NO split, and for contrast profit ÷ contracts actually bought.

Not implemented: the deck's 2σ hard stop (σ undefined), Stage 2 (trust weight w, ¼ Kelly), rebalancing.

## 8. Public Kalshi data (`scripts/`)

| Script | Does |
|---|---|
| `fetch_kalshi_contracts.py`, `discover_kalshi_contracts.py` | Public series/event/market metadata and minute prices. Only tickers and Kalshi codes are sent, never client values. `--all-kpi` pulls every quarterly KPI series whose owner can be named from its series code. |
| `kalshi_index.py` | Parses each event's rules text into fiscal year, quarter and metric phrase, builds `match_index.json`, applies approvals. `update` never overwrites approved/rejected rows. |
| `sync_store.py` | Shares the contract store through the team's R2 bucket. |
| `fetch_kalshi_books.py` | Historical Kalshi order books from Predexon (key in `.env`, free plan works, 1 req/s; Dev plan 20 req/s). Sends only public market tickers and time ranges. |
| `match_report.ts` (`npm run match:report -- <export>`) | Names-only coverage report: runs the matcher on ticker / metric / unit / quarter (no values, so size checks are skipped) and lists suggestions and rule stops. Prints to the terminal only. |
| `make_findings_deck.py` | Builds the Early Findings + Next Steps slides from the page's anonymous `findings_summary.json` (numbers only). |

Kalshi rule-text parser handles the current wording ("reports above X … in Q2 2026", including negative strikes) and the older wording ("has more than X … in 2024 Q1", "adds X … or more in 2024 Q1"). Annual figures are kept but cannot match a quarterly key.

## 9. Known limits and open questions

- **Coverage is the ceiling.** Kalshi KPI contracts exist only from about 2024 (mostly 2026–27). Older MScience history cannot match.
- **`LAST_MODIFIED` meaning** (section 2) decides whether estimates the guard drops were really post-report.
- **Thin ladders.** With 3 priced strikes a normal fit has R² = 1 by construction; K can be a weak read (seen on Best Buy).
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
