"""Discover public Kalshi Financials contracts for one ticker, without price history.

Only Kalshi's public series, event, market and rule metadata is requested.  The input
is a ticker symbol; no client CSV fields or metric names ever leave this machine.
"""
import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import contract_store as cs  # noqa: E402
from fetch_kalshi_contracts import Api, build_meta, plan  # noqa: E402


def matching_series(series: list[dict], ticker: str) -> list[str]:
    """Exact primary KPI series name owned by one company (not fuzzy title matches).

    Deliberately excludes the optional ``A`` and earnings-mention variants.  A
    three-letter ticker's annual ``A`` can be another company's four-letter
    primary series (for example, ``KXTSLA``), so accepting suffixes would
    silently attach the wrong company.  The primary series contains the
    quarterly KPI contracts this matcher uses.
    """
    t = ticker.upper()
    allowed = {f"KX{t}"}
    return [str(s.get("ticker")) for s in series if s.get("ticker") in allowed]


def discover(api: Api, ticker: str, series_directory: list[dict]) -> tuple[int, int]:
    """Save metadata/rules for a ticker.  Returns (series found, markets saved)."""
    company = ticker.upper()
    series = matching_series(series_directory, company)
    if not series:
        return 0, 0
    plans = plan(api, company, series)
    for p in plans:
        meta, raw = build_meta(p, company)
        cs.save_contract(meta, raw)
    return len(series), len(plans)


def discover_many(api: Api, tickers: list[str]) -> tuple[int, int]:
    """Discover multiple companies while reading Kalshi's public series directory once."""
    directory = list(api.pages("/series", "series", category="Financials"))
    total_series = total_markets = 0
    for ticker in tickers:
        found, saved = discover(api, ticker, directory)
        total_series += found
        total_markets += saved
        print(f"{ticker}: {found} exact Kalshi series, {saved} public contract metadata records", flush=True)
    return total_series, total_markets


def main() -> None:
    ap = argparse.ArgumentParser(description="Save public Kalshi metadata for an exact company ticker; never downloads price history.")
    ap.add_argument("--ticker", nargs="+", required=True, help="one or more company tickers, e.g. TSLA AMZN")
    ap.add_argument("--sleep", type=float, default=0.4, help="minimum seconds between public API requests")
    args = ap.parse_args()
    tickers = list(dict.fromkeys(t.upper() for t in args.ticker))
    api = Api(args.sleep)
    total_series, total_markets = discover_many(api, tickers)
    rows = cs.rebuild_index()
    print(f"discovery: {total_series} series, {total_markets} contracts, {api.n} public requests; local store has {len(rows)} contracts")


if __name__ == "__main__":
    main()
