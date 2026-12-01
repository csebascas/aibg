# CLAUDE.md

Context for Claude Code sessions working in this repo.

## What this is

A student project team is studying whether **prediction-market prices (Polymarket, Kalshi) help a client company predict earnings and other company/macro events** better than the client's own data. This repo is a **local-only website** for comparing every data source we could use, browsing the actual contracts, and sizing the usable sample. The current dashboard opens directly to Match & Test. It imports a local M Science file, compares paired forecast accuracy by fiscal period, simulates a historical order-book strategy, and generates aggregate exports. See [the README](README.md) and [the methodology](docs/METHODOLOGY.md).

The team is not finance-heavy. Explain finance terms in plain words in UI copy and in replies.

## Hard rules

1. **Client data never leaves the machine.** Never commit it, never upload it, never send it to a hosted service (Dune, vendor APIs, LLM APIs, analytics). `data/`, `public/data/*`, `*.parquet`, `*.duckdb`, `.env*` are git-ignored. Keep it that way.
2. **The dev server binds to 127.0.0.1 only** (see `package.json`). Don't change it to `0.0.0.0`.
3. **Be honest about what's verified.** Every source in `src/data/sources.ts` has `verification`:
   - `verified`: someone pulled real data from it. Add the proof link to `src/data/findings.ts`.
   - `team-research`: from vendor docs/pricing pages, not tested.
   - `to-verify`: claimed, unconfirmed.
   Do not upgrade a status without actually pulling data. Do not invent vendor URLs, prices or history dates; leave `url` empty if unknown.
4. **Claude must never read client data.** Anything Claude reads is sent to Anthropic's API. Client files live outside the repo (e.g. `~/client-data/`), are loaded through the appropriate local dashboard view, and are blocked from Claude's tools by `.claude/settings.json`. Never paste real client rows into chat; use synthetic inputs for browser automation. A CSP in `vite.config.ts` (`connect-src 'self'`) stops the page from sending anything off-machine, and `scripts/hooks/pre-commit` (enabled with `git config core.hooksPath scripts/hooks`) blocks data files and client column names from being committed. No Vercel/hosted deploys.
5. Market-data APIs are public; scripts must not need secrets. If a vendor key is ever needed, read it from `.env` (git-ignored).
6. The contract store (`public/data/contracts/`, public market data only) is shared through the team's Cloudflare R2 bucket with `scripts/sync_store.py` (R2 keys in `.env`). It only ever uploads `meta.json`, `raw.json`, `prices.parquet` and, for Kalshi, `book.json` (Predexon order-book history; added 2026-11-28 with Oscar's OK to avoid ~day-long pulls per person; Predexon's terms are silent on team sharing, so the question is out to them). Never widen that to other files.

## Commands

```bash
npm install
npm run dev          # http://127.0.0.1:5173
npm run build        # type-check + production build
npm run typecheck

pip install -r scripts/requirements.txt
python scripts/fetch_markets.py    # all Polymarket earnings markets -> public/data/markets.json + data/markets.parquet
python scripts/pull_samples.py     # 1-min prices + trades for a few markets -> data/samples/*.parquet
python scripts/fetch_priors.py     # Yes price 168/72/24/6h before each RESOLVED report -> public/data/priors.json
python scripts/fetch_contracts.py --ticker HOOD   # every earnings contract of a company -> public/data/contracts/ (one prices.parquet each)
python scripts/sync_store.py pull|push   # share the contract store via the team's R2 bucket
python scripts/fetch_kalshi_books.py --event KXTSLA-26JULDELIV   # historical Kalshi order books from Predexon (PREDEXON_API_KEY in .env; --all-kpi, --rps 20 on the Dev plan)
python scripts/make_demo_client_file.py   # FAKE client-style file -> ~/client-data/demo_client.csv (to try the tab)
git config core.hooksPath scripts/hooks   # one-time: enables the pre-commit data guard
npm run check:estimates   # self-check for lib/estimates.ts (synthetic numbers only)
npm run match:report -- ~/client_data/<export>.csv   # names-only matching coverage report (no values read; terminal only)
```

Run Python scripts from the repo root.

## Original Client Correlation workflow

This is a reference for the legacy components. The current dashboard opens directly to Match & Test.

Answers: *would Polymarket's price have predicted the outcome better than the client's own signal?*

One-time setup (after `git clone`):
1. `npm install`, `python3 -m venv .venv && .venv/bin/pip install -r scripts/requirements.txt`
2. `git config core.hooksPath scripts/hooks` (blocks committing data files)
3. Put client files in `~/client-data/` (outside the repo). Never in the repo, never in chat.

Each time:
1. Public data only (needs internet, sends no client info): `python scripts/fetch_markets.py` then `python scripts/fetch_priors.py` (add `--tickers AMD TSLA` or `--limit 200` to go faster; resumable).
2. Ideally go offline now (turn off Wi-Fi), then `npm run dev` -> http://127.0.0.1:5173 -> **Client correlation** tab.
3. Choose the file. Columns are auto-detected for the client's FactSet layout (`TICKER_SYMBOL`, `END_DATE`, `METRIC_VALUE`, `METRIC_NAME`, `METRIC_TYPE`); comma or tab separated. Otherwise pick columns by hand.
4. Pick ONE unit (the `AF_METRIC_UNIT` column is parsed: `USD`/`RMB`/other 3-letter currencies with `$`/K/M/B/T, `%`, and counts like `COUNT (M)`, `Unit (000's)`, `Units`). Different scales of the same unit are converted to one scale; different currencies are never converted (no exchange rates); unrecognised labels are flagged. Add new unit spellings in `parseUnit` (`src/lib/clientSchema.ts`).
   Pick ONE metric and a *forecast-like* kind (Consensus/Estimate). Don't use "Reported": that is the answer known after the fact (the tab warns).
5. Read "Would the market have informed you better?":
   - **Brier score** = average squared miss between a probability and what happened (lower is better). **Skill** = improvement over always guessing the base rate. **AUC** = how well it ranks beats above misses (0.5 = coin flip).
   - **Market vs your signal (p)**: paired test, under 0.05 means the accuracy gap is unlikely to be luck.
   - **Market adds to your signal (p)**: likelihood-ratio test, under 0.05 means the market carries information your signal lacks. That is the headline number for the study.
   - Your signal is scored out-of-sample (10-fold cross-validation) so it can't memorize the answers. Fewer than 30 matched reports = a hint, not a result.
6. No match? The tab lists tickers with no cached market. `python scripts/fetch_ticker.py TICKER` fetches one (sends only the ticker).

**Row by row view (default).** Step through the file one report at a time: filter by ticker(s), search any column, or filter by market status; click a row or use ↑/↓. For the selected row you get the client's values, the matching Polymarket market (pick one if several fit), a **minute-by-minute price chart** (step line; drag to zoom, double-click to reset; presets for the final 24h / report day; y scale = 0-100%, zoom-to-data or log-odds; markers at 168/72/24/6h before the report day), the price at each horizon with how stale it was, drift, 7-day range, data coverage, jumpiness, and for settled markets Brier score, log loss and "leaned the right way". Every stat shows a plain sentence and its formula; a glossary is at the bottom. **Client accuracy (the answer key is inside the file):** rows are paired by ticker + `METRIC_NAME` + `AF_YEAR_NUM` + `AF_QUARTER_NUM` + unit group (`lib/accuracy.ts`); a `Consensus`/`Estimate` row is scored against the `Reported` row (units rescaled, never currencies mixed). The table shows Actual and Error = (forecast − actual) ÷ |actual| (green ✓ within 5%, amber ~ 5–15%, red ✗ over 15%), the summary card gives median miss and "Estimate closer than consensus" with an exact sign test, and the detail panel lists every row for the same period. Sort by biggest/smallest error. This scores the client's metric; Polymarket's markets are about EPS only.

**Point in time:** the client's information is only as good as its date. The chart marks the date the client's row is stamped (purple ◆ line; dotted = their other rows for the same ticker) and the panel shows what the market showed *at that moment* and how far it moved afterwards, so you compare what each side knew at the same time. Dates carry no time of day, so the start of that UTC day is used (earliest possible, never leaks later prices). A client date after the report day is flagged as after-the-fact. Times are UTC and "report day" is the whole UTC day because we only know the date. **Whole file view** pools every row for the significance tests above.

The minute prices come from a dev-server-only endpoint (`vite-pm-plugin.ts`, `/api/pm/minutes`) so the browser itself never talks to the internet (CSP stays `connect-src 'self'`). It forwards only a public market token id + time range to `clob.polymarket.com`; the uploaded file never goes near it. It is GET-only, validates inputs, rejects non-same-origin requests, and caches past windows in `data/cache/minutes/` (git-ignored). It does not exist in `npm run build` / `preview`. Keep Vite >= 5.4.12 (older dev servers can be read by any website open in your browser).

Try it without client data: `python scripts/make_demo_client_file.py`, then choose `~/client-data/demo_client.csv`. Demo numbers are invented.

Limits: the market only predicts an **EPS beat/miss** (Polymarket). The prior price is anchored to 00:00 UTC on the report date so it is always pre-report. Kalshi has no EPS beat/miss markets, so it is not in this test yet.

## Original M Science Estimates workflow

This is a reference for the legacy hand-entry components. Match & Test uses the study input format in the [methodology](docs/METHODOLOGY.md#2-stage-1-ingest-srclibingestts).

Answers: *at the moment MScience published an estimate, how far was it from consensus, the reported number and what the Kalshi ladder was pricing?* Built for entering data by hand when AI can't be used on client data.

- **Timeline:** one row per Kalshi KPI event of the company (trading window from listing to report day). Each estimate is a purple ◆ at its publish time; drag it along its row (or arrow keys) and the charts re-read the market at that minute.
- **Bars:** estimate vs consensus vs reported vs the market's middle guess (the strike where the ladder's chance of "above" crosses 50%, after forcing the ladder to be consistent), the % gap of each, and strike by strike the **cents on the dollar** gap = (price a Yes share is worth if the estimate is right) − (last Kalshi trade at that moment). Drag the estimate bar to try other values. Unreported events show the range the settled ladder implies.
- **Placeholder model:** the estimate's implied price assumes a normal miss of "Typical miss" % (`impliedYes` in `lib/estimates.ts`). Swap it for whatever the team picks; the rest of the page doesn't care.
- **CSV format** (Load / Save / template buttons): `ticker,kalshi_event,metric,as_of_utc,estimate,consensus,reported,unit,note,dummy`. `kalshi_event` = the event id in `index.json` (e.g. `KXTSLA-26OCTDELIV`). `as_of_utc` = when MScience published it: `2026-10-15T14:30Z`, `2026-10-15 14:30` (read as UTC) or a bare date (= 00:00 UTC, earliest possible). `unit` uses `parseUnit` (`COUNT (M)`, `USD (B)`, `%`); empty = same unit as the Kalshi strikes (deliveries in vehicles, cardholders in people, GMS in dollars, growth in % points). Import errors name the line and column, never the value.
- **Client data handling:** rows live only in the tab's memory; nothing is written until Save CSV (to Downloads: move it to `~/client-data/`). No localStorage. Reloading clears it; switching tabs does not (App keeps the tab mounted once opened). Dummy rows are never saved. Claude may drive this tab in a browser **only on a fresh page load showing the dummy estimate**, never after real rows were typed or loaded.

## Match & Test

Accuracy divides every miss by the **error base** in `src/lib/errorBase.ts` (MASE default, Steps = Kalshi ladder strike spacing, % of reported = the original). The pipeline attaches `step` and `maseScale` to each input; every Results, Contracts and Report surface takes the selected base, except the timing check's "within 0.05% of actual" flag and the Matching tab's settlement check, which stay on % of reported. A dismissible notice at the top of Match & Test announces the test.

**Approvals are shared through `public/match_approvals.json`** (committed; ticker, period and a SHA-256 fingerprint of the metric name, never the name or notes). `kalshi_index.py approve|reject` and the Matching tab's buttons write it; commit it after approving so every teammate (and a hosted build) gets the links. The card at the top of Match & Test shows a pie of where every uploaded forecast went (included / needs review / removed / no Kalshi market).

Use synthetic inputs for tests and screenshots. Run `npm run check:research` for the study pipeline and PDF, and `npm run check:distribution` to verify the Vite packaging rules. The local working index can contain reviewer names, review times, and notes. The production build carries allowed match labels and statuses and a two-count baseline. Keep the working index and row-level diagnostics private.

## Layout

```
src/
  data/sources.ts        every data source (single source of truth for the table, timeline, planner)
  data/contracts.ts      contract types x venue coverage (yes / not-found / unchecked)
  data/findings.ts       things we verified, with proof links
  data/sectors.ts        DRAFT sector map: every Polymarket earnings ticker -> sector -> client coverage group (confirm with client); drives the Contract page sector picker
  data/sampleMarkets.ts  ~25 hand-checked markets shown before fetch_markets.py is run
  lib/rowStats.ts        per-report stats from 1-min prices: price at 168/72/24/6h, drift, coverage, Brier/log loss
  components/RowExplorer.tsx + MinuteChart.tsx   row-by-row view and the zoomable minute chart
  vite-pm-plugin.ts      dev-only local endpoint for 1-min Polymarket prices (repo root)
  lib/estimates.ts       MScience estimate rows, CSV in/out, Kalshi ladder reads, implied median, cents-on-the-dollar gap (+ estimates.check.ts)
  components/EstimatesPage.tsx + EstimateTimeline.tsx + EstimateBars.tsx   the MScience estimates tab
  lib/analysis.ts        Brier/skill/AUC, cross-validated logistic models, paired test, likelihood-ratio tests, calibration
  lib/clientSchema.ts    client file column names + date/ticker normalisers (names only, never values)
  lib/score.ts           P1/P2 scores, history months, earnings seasons
  lib/sort.ts            multi-column sort (shift-click adds tie-breakers)
  lib/markets.ts         EarningsMarket type + slug parser (mirror of parse_slug in fetch_markets.py)
  components/            one file per tab + CompareView + ui.tsx (shared bits); Settings.tsx = gear-icon page holding Data sources, History coverage, Budget planner, Verified findings, theme
scripts/                 Python data pulls (requests + pandas + pyarrow)
```

Stack: Vite 5, React 18, TypeScript (strict), plain CSS with tokens in `src/styles.css` (light + dark). No UI library, no router (tabs use the URL hash).

## API facts we learned the hard way

**Polymarket** (free, no key)
- Gamma `https://gamma-api.polymarket.com/events?tag_id=1013` = Earnings tag. ~1,360 resolved EPS markets since Sep 2025.
- Slugs encode the contract: `meta-quarterly-earnings-gaap-eps-04-29-2026-6pt62` = META, GAAP EPS, report 2026-04-29, consensus $6.62. `neg0pt25` = -0.25. Older format: `will-gis-beat-earnings-estimate-2025-09-17-0pt82`. Some non-EPS junk shares the tag; the parser skips it.
- **1-min price history:** CLOB `/prices-history?market=<yesTokenId>&startTs=..&endTs=..&fidelity=1`. Query in ~1-day windows. `interval=max` only returns a short hourly slice (that's the "only last week" myth).
- Trades: `https://data-api.polymarket.com/trades?market=<conditionId>` (side, outcome, size, price, timestamp, tx hash). Drop profile fields (name, bio, images).
- **No historical bid/ask or depth.** Current book only. That's the gap paid vendors fill.

**Kalshi** (free, no key) `https://api.elections.kalshi.com/trade-api/v2`
- Markets settled before `/historical/cutoff` are only on `/historical/markets`, `/historical/trades`, `/historical/markets/{ticker}/candlesticks`. Regular endpoints return empty for them.
- 1-min candlesticks include `yes_bid` / `yes_ask` OHLC, so minute-level historical spreads are free.
- No EPS beat/miss markets. "Earnings" = ~134 call-mention series (`KXEARNINGSMENTION*`). Company KPI ladders (e.g. `KXHOODA`) are the closest thing to reported numbers.

## Conventions

- **Methodology log:** `docs/METHODOLOGY.md` is the single reference for how MScience rows are ingested, matched to Kalshi, screened (fiscal window, near-close, unit bracket, one-to-one), turned into K, and tested. **Any change to a rule, threshold or formula in `src/lib/{ingest,select,similar,prices,distribution,kEstimate,mkTests}.ts`, `src/components/match/Results.tsx` or `scripts/kalshi_index.py` must update that file and add a changelog row in the same commit.** Never put client values or client metric names in it.
- Add a source: append to `SOURCES` in `src/data/sources.ts`; everything else derives from it.
- Charts follow the repo's palette: Polymarket = `--pm` (blue), Kalshi = `--kalshi` (orange). **Orange means Kalshi only.** Outcomes: beat = `--good` green ● / `flag-beat`, missed = `--bad` red ✕ / `flag-miss`, open/unknown = hollow blue ○ / `flag-open` muted. Neutral gray (`--axis`, `--muted`) for report-day band and horizon markers. Purple `--client` = the client's own data dates. Every chart carries a `.legend` key with swatch + words. Never color alone: pair with a label or icon. One y-axis per chart. Hover tooltips on charts.
- Keep `parseSlug` (TS) and `parse_slug` (Python) in sync.
- The contract store (`scripts/contract_store.py`) keeps minute prices and the venue's volume field only. No trade tapes: the study doesn't use them and they cost storage.
- After UI changes, run `npm run build` and look at the page.

## Backlog (good next tasks)

- [ ] Per-market page: 1-min price chart from local Parquet/JSON with the report time marked.
- [ ] Calibration chart (table exists in the Client correlation tab; add a plot).
- [ ] Kalshi pull script for KPI ladders and CPI series.
- [ ] Fill in the `unchecked` cells in `src/data/contracts.ts`.
- [ ] Vendor free-tier checks (Marketlens, Predexon, Convex Lake): flip to `verified` with proof links.
- [ ] Record live Polymarket order books going forward (free historical spreads from now on).
