# Prediction Market Data Explorer

Local website for comparing **Polymarket and Kalshi data sources**, browsing the contracts the client cares about, and sizing how much usable data we have for the earnings-prediction study.

Runs only on your machine (`127.0.0.1`). Client data stays local. Pulled public market data (the contract store) is git-ignored and shared through the team's Cloudflare R2 bucket: `python scripts/sync_store.py pull` / `push` (keys in `.env`, see the script).

## Quick start

```bash
npm install
npm run dev
# open http://127.0.0.1:5173
```

To load all ~1,400 Polymarket earnings markets into the "Earnings markets" tab:

```bash
pip install -r scripts/requirements.txt
python scripts/fetch_markets.py
# refresh the page
```

## Kalshi contract coverage and shared R2 store

Before claiming the shared bucket has every currently discoverable quarterly Kalshi KPI contract, run the reproducible public-data loop:

```bash
python scripts/sync_store.py pull --venue kalshi
python scripts/audit_kalshi_contract_coverage.py --check
# fetch only the series/events named in coverage_audit.json, then rebuild the index
python scripts/kalshi_index.py update
python scripts/audit_kalshi_contract_coverage.py --check
python scripts/sync_store.py push --venue kalshi --dry-run
python scripts/sync_store.py push --venue kalshi
```

The audit checks public Kalshi IDs and the allowed `meta.json`, `raw.json`, and `prices.parquet` files only. It never reads or uploads M Science data. A clean final `--check` is the evidence that R2 is complete for the current discoverable universe.

## Tabs

| Tab | What it's for |
|---|---|
| **Settings ⚙ › Data sources** | All 14 sources in one table. Sort (shift-click for tie-breakers), filter by venue, price, format and must-have features, expand rows for pros/cons, compare up to 4 side by side. |
| **Settings ⚙ › History coverage** | How far back each source goes, against earnings seasons. |
| **Contracts** | Which contract types (EPS, call mentions, KPIs, M&A, launches, CPI, PCE, jobs, Fed) exist on each venue. |
| **Earnings markets** | Every Polymarket "will X beat EPS?" market. Filter by coverage group, outcome, GAAP/non-GAAP, volume, dates. Shows the beat-rate baseline and how many markets are liquid enough to use. |
| **Settings ⚙ › Verified findings** | What we tested ourselves, each with a link to the raw API response. |
| **Settings ⚙ › Budget planner** | Pick paid sources by the month and see what each data priority gains. |

## Scoring

- **P1 price** (price at a given time): 3 = 1-min or finer, 2 = hourly, 1 = derive from trades.
- **P2 flow** (order flow / spreads): +1 trade tape, +1 historical bid/ask at minute level, +1 historical full depth (½ each if hourly).

## Editing the data

Everything is in `src/data/`. Mark sources honestly: `verified` only after pulling real data, with a proof link in `findings.ts`.

## Working on it with Claude Code

`CLAUDE.md` has the project context, rules, API notes and a backlog. Open the repo in Claude Code and ask for the next feature.
