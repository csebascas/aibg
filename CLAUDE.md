# CLAUDE.md

Context for Claude Code sessions working in this repo.

## What this is

A student project team is studying whether **prediction-market prices (Polymarket, Kalshi) help a client company predict earnings and other company/macro events** better than the client's own data. This repo is a **local-only website** for comparing every data source we could use, browsing the actual contracts, and sizing the usable sample. Later it will hold the analysis (Brier score, calibration, "does the market add information beyond the client's signal").

The team is not finance-heavy. Explain finance terms in plain words in UI copy and in replies.

## Hard rules

1. **Client data never leaves the machine.** Never commit it, never upload it, never send it to a hosted service (Dune, vendor APIs, LLM APIs, analytics). `data/`, `public/data/*`, `*.parquet`, `*.duckdb`, `.env*` are git-ignored. Keep it that way.
2. **The dev server binds to 127.0.0.1 only** (see `package.json`). Don't change it to `0.0.0.0`.
3. **Be honest about what's verified.** Every source in `src/data/sources.ts` has `verification`:
   - `verified`: someone pulled real data from it. Add the proof link to `src/data/findings.ts`.
   - `team-research`: from vendor docs/pricing pages, not tested.
   - `to-verify`: claimed, unconfirmed.
   Do not upgrade a status without actually pulling data. Do not invent vendor URLs, prices or history dates; leave `url` empty if unknown.
4. Market-data APIs are public; scripts must not need secrets. If a vendor key is ever needed, read it from `.env` (git-ignored).

## Commands

```bash
npm install
npm run dev          # http://127.0.0.1:5173
npm run build        # type-check + production build
npm run typecheck

pip install -r scripts/requirements.txt
python scripts/fetch_markets.py    # all Polymarket earnings markets -> public/data/markets.json + data/markets.parquet
python scripts/pull_samples.py     # 1-min prices + trades for a few markets -> data/samples/*.parquet
```

Run Python scripts from the repo root.

## Layout

```
src/
  data/sources.ts        every data source (single source of truth for the table, timeline, planner)
  data/contracts.ts      contract types x venue coverage (yes / not-found / unchecked)
  data/findings.ts       things we verified, with proof links
  data/sectors.ts        DRAFT ticker -> client coverage group map (confirm with client)
  data/sampleMarkets.ts  ~25 hand-checked markets shown before fetch_markets.py is run
  lib/score.ts           P1/P2 scores, history months, earnings seasons
  lib/sort.ts            multi-column sort (shift-click adds tie-breakers)
  lib/markets.ts         EarningsMarket type + slug parser (mirror of parse_slug in fetch_markets.py)
  components/            one file per tab + CompareView + ui.tsx (shared bits)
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

- Add a source: append to `SOURCES` in `src/data/sources.ts`; everything else derives from it.
- Charts follow the repo's palette: Polymarket = `--pm` (blue), Kalshi = `--kalshi` (orange). Never color alone: pair with a label or icon. One y-axis per chart. Hover tooltips on charts.
- Keep `parseSlug` (TS) and `parse_slug` (Python) in sync.
- After UI changes, run `npm run build` and look at the page.

## Backlog (good next tasks)

- [ ] Per-market page: 1-min price chart from local Parquet/JSON with the report time marked.
- [ ] Calibration chart: bucket markets by price N hours before report vs actual beat rate.
- [ ] Load the client's data locally (CSV/Parquet drop zone, never uploaded) and join on ticker + report date.
- [ ] Kalshi pull script for KPI ladders and CPI series.
- [ ] Fill in the `unchecked` cells in `src/data/contracts.ts`.
- [ ] Vendor free-tier checks (Marketlens, Predexon, Convex Lake): flip to `verified` with proof links.
- [ ] Record live Polymarket order books going forward (free historical spreads from now on).
