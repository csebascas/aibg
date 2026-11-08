"""Discover public Kalshi Financials contracts for one ticker, without price history.

Only Kalshi's public series, event, market and rule metadata is requested.  The input
is a ticker symbol; no client CSV fields or metric names ever leave this machine.
"""
import argparse
import json
import re
import sys
import unicodedata
from pathlib import Path

import requests

sys.path.insert(0, str(Path(__file__).resolve().parent))
import contract_store as cs  # noqa: E402
from fetch_kalshi_contracts import Api, build_meta, plan  # noqa: E402

SEC_TICKERS_URL = "https://www.sec.gov/files/company_tickers.json"
NAME_NOISE = {"inc", "incorporated", "corp", "corporation", "co", "company", "ltd", "plc", "holdings", "holding", "group", "global", "technologies", "technology"}
SERIES_NOISE = {"annual", "quarter", "quarterly", "kpi", "kpis", "volume", "deliveries", "delivery", "by"}


def name_key(text: str, extra_noise: set[str] = set()) -> str:
    """Conservative company-name key; metrics are never used as fuzzy match terms."""
    ascii_text = unicodedata.normalize("NFKD", text or "").encode("ascii", "ignore").decode("ascii")
    words = re.findall(r"[a-z0-9]+", ascii_text.lower())
    return "".join(w for w in words if w not in NAME_NOISE and w not in extra_noise)


def company_aliases(companies: list[dict]) -> dict[str, str]:
    """Public company-name aliases -> ticker, dropping ambiguous aliases entirely."""
    possible: dict[str, set[str]] = {}
    for company in companies:
        ticker, title = str(company.get("ticker") or "").upper(), str(company.get("title") or "")
        key = name_key(title)
        if ticker and key and len(key) >= 4:
            possible.setdefault(key, set()).add(ticker)
    return {key: next(iter(tickers)) for key, tickers in possible.items() if len(tickers) == 1}


def fetch_company_aliases() -> dict[str, str]:
    """Load SEC's public name/ticker reference once; failures only reduce discovery coverage."""
    try:
        response = requests.get(SEC_TICKERS_URL, headers={"User-Agent": "prediction-market-data-explorer/0.1"}, timeout=30)
        response.raise_for_status()
        payload = response.json()
        if not isinstance(payload, dict):
            raise ValueError("expected an object")
        aliases = company_aliases([x for x in payload.values() if isinstance(x, dict)])
        if not aliases:
            raise ValueError("no aliases parsed")
        print(f"SEC public company reference: {len(aliases)} unambiguous names", flush=True)
        return aliases
    except (requests.RequestException, ValueError, TypeError):
        print("SEC public company reference unavailable; using exact Kalshi series tickers only", flush=True)
        return {}


def matching_series(series: list[dict], ticker: str, aliases: dict[str, str] | None = None) -> list[str]:
    """Kalshi KPI series owned by one public equity ticker (not metric-name fuzzy matches).

    Deliberately excludes the optional ``A`` and earnings-mention variants.  A
    three-letter ticker's annual ``A`` can be another company's four-letter
    primary series (for example, ``KXTSLA``), so accepting suffixes would
    silently attach the wrong company.  The primary series contains the
    quarterly KPI contracts this matcher uses.
    """
    t = ticker.upper()
    aliases = aliases or {}
    out = []
    for s in series:
        if s.get("ticker") == f"KX{t}":
            out.append(str(s["ticker"]))
            continue
        names = [str(s.get("title") or ""), *(str(x) for x in (s.get("tags") or []))]
        if any(aliases.get(name_key(name, SERIES_NOISE)) == t for name in names):
            out.append(str(s.get("ticker")))
    return list(dict.fromkeys(out))


def discover(api: Api, ticker: str, series_directory: list[dict], aliases: dict[str, str], explicit: list[str] = []) -> tuple[int, int]:
    """Save metadata/rules for a ticker.  Returns (series found, markets saved)."""
    company = ticker.upper()
    known = {str(s.get("ticker")) for s in series_directory}
    series = list(dict.fromkeys([*matching_series(series_directory, company, aliases), *(s for s in explicit if s in known)]))
    if not series:
        return 0, 0
    plans = plan(api, company, series)
    for p in plans:
        meta, raw = build_meta(p, company)
        cs.save_contract(meta, raw)
    return len(series), len(plans)


def discover_many(api: Api, tickers: list[str], aliases: dict[str, str] | None = None, explicit: dict[str, list[str]] | None = None) -> tuple[int, int]:
    """Discover multiple companies while reading Kalshi's public series directory once."""
    directory = list(api.pages("/series", "series", category="Financials"))
    # The browser normally supplies public series selected with its private
    # company-name comparison. Do not make that path depend on a third-party
    # name reference; the exact-series fallback still works without aliases.
    aliases = (fetch_company_aliases() if aliases is None and not explicit else {}) if aliases is None else aliases
    total_series = total_markets = 0
    for ticker in tickers:
        found, saved = discover(api, ticker, directory, aliases, (explicit or {}).get(ticker, []))
        total_series += found
        total_markets += saved
        print(f"{ticker}: {found} exact Kalshi series, {saved} public contract metadata records", flush=True)
    return total_series, total_markets


def quarterly_kpi_series(series: list[dict], aliases: dict[str, str]) -> dict[str, list[str]]:
    """Every quarterly KPI series on Kalshi whose owner is a public ticker we can name from public text.

    Annual series are skipped: a series whose code is another series' code plus "A" (KXGOOGA next to KXGOOG) or whose
    title says "annual". Owner = SEC's unambiguous company name for the series title, else the series code itself
    (KX + ticker) when that ticker is a known one. Series with no confident owner are left out, never guessed.
    """
    codes = {str(s.get("ticker")) for s in series}
    known = set(aliases.values())
    out: dict[str, list[str]] = {}
    for s in series:
        code, title = str(s.get("ticker") or ""), str(s.get("title") or "")
        if "kpi" not in title.lower() or "annual" in title.lower() or (code.endswith("A") and code[:-1] in codes):
            continue
        owner = aliases.get(name_key(title, SERIES_NOISE))
        if owner is None and code.startswith("KX") and (code[2:] in known or (not known and re.fullmatch(r"[A-Z]{1,5}", code[2:]))):
            owner = code[2:]  # without SEC's name list the series code is the only owner signal; the dry run is for eyeballing it
        if owner:
            out.setdefault(owner, []).append(code)
    return {t: list(dict.fromkeys(v)) for t, v in out.items()}


def main() -> None:
    ap = argparse.ArgumentParser(description="Save public Kalshi metadata for an exact company ticker; never downloads price history.")
    ap.add_argument("--ticker", nargs="+", help="one or more company tickers, e.g. TSLA AMZN")
    ap.add_argument("--all-kpi", action="store_true", help="every quarterly KPI series on Kalshi whose company can be named from public text")
    ap.add_argument("--dry-run", action="store_true", help="with --all-kpi: list what would be fetched, write nothing")
    ap.add_argument("--exclude", nargs="*", default=[], help="with --all-kpi: tickers to leave out")
    ap.add_argument("--skip-stored", action="store_true", help="with --all-kpi: skip series already in the local store")
    ap.add_argument("--series-for", action="append", default=[], metavar="TICKER=KXSERIES", help="public Kalshi series selected locally by the browser")
    ap.add_argument("--sleep", type=float, default=0.4, help="minimum seconds between public API requests")
    args = ap.parse_args()
    if args.all_kpi:
        api = Api(args.sleep)
        directory = list(api.pages("/series", "series", category="Financials"))
        found = quarterly_kpi_series(directory, fetch_company_aliases())
        found = {t: v for t, v in found.items() if t not in {x.upper() for x in args.exclude}}
        if args.skip_stored:
            have = {p.parent.parent.name and json.loads(p.read_text()).get("series") for p in cs.PUBLIC.glob("kalshi/*/meta.json")}
            found = {t: [x for x in v if x not in have] for t, v in found.items()}
            found = {t: v for t, v in found.items() if v}
        print(f"{sum(len(v) for v in found.values())} quarterly KPI series across {len(found)} tickers")
        for t, v in sorted(found.items()):
            print(f"  {t}: {' '.join(v)}")
        if args.dry_run:
            return
        total_series = total_markets = 0
        for t, v in sorted(found.items()):
            n, m = discover(api, t, directory, {}, v)
            total_series += n; total_markets += m
            print(f"{t}: {n} series, {m} contracts", flush=True)
        rows = cs.rebuild_index()
        print(f"all-kpi discovery: {total_series} series, {total_markets} contracts, {api.n} public requests; local store has {len(rows)} contracts")
        return
    if not args.ticker:
        ap.error("give --ticker or --all-kpi")
    tickers = list(dict.fromkeys(t.upper() for t in args.ticker))
    explicit: dict[str, list[str]] = {}
    for pair in args.series_for:
        ticker, sep, series = pair.partition("=")
        ticker, series = ticker.upper(), series.upper()
        if not sep or ticker not in tickers or not re.fullmatch(r"KX[A-Z0-9]{1,60}", series):
            ap.error("--series-for must be a requested TICKER=KXSERIES pair")
        explicit.setdefault(ticker, []).append(series)
    api = Api(args.sleep)
    total_series, total_markets = discover_many(api, tickers, explicit=explicit)
    rows = cs.rebuild_index()
    print(f"discovery: {total_series} series, {total_markets} contracts, {api.n} public requests; local store has {len(rows)} contracts")


if __name__ == "__main__":
    main()
