"""Self-checks for the public, metadata-only Kalshi contract discovery helper."""
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
import discover_kalshi_contracts as discovery  # noqa: E402
from discover_kalshi_contracts import company_aliases, matching_series  # noqa: E402


def check(name, value):
    if not value:
        raise AssertionError(name)
    print("ok", name)


series = [
    {"ticker": "KXTSLA", "title": "Tesla KPIs"},
    {"ticker": "KXTSLAA", "title": "Tesla annual KPIs"},
    {"ticker": "KXEARNINGSMENTIONTSLA", "title": "Tesla earnings calls"},
    {"ticker": "KXTSLAX", "title": "Unrelated Tesla derivative"},
    {"ticker": "KXAMZN", "title": "Amazon KPIs"},
]

check("accepts the exact primary Tesla KPI series", matching_series(series, "TSLA") == ["KXTSLA"])
check("does not confuse a ticker prefix with a real series", matching_series(series, "TSL") == [])
check("matches are case-insensitive at the boundary", matching_series(series, "tsla") == ["KXTSLA"])

aliases = company_aliases([
    {"ticker": "WMT", "title": "WALMART INC."},
    {"ticker": "DUOL", "title": "DUOLINGO, INC."},
    {"ticker": "COIN", "title": "Coinbase Global, Inc."},
])
aliased_series = [
    {"ticker": "KXWALMARTA", "title": "Walmart Annual KPI", "tags": ["KPIs", "Walmart"]},
    {"ticker": "KXDUOLA", "title": "Duolingo Annual KPI", "tags": ["KPIs"]},
    {"ticker": "KXCBVOLUME", "title": "Coinbase volume", "tags": ["KPIs"]},
]
check("resolves a Kalshi company name to a different equity ticker", matching_series(aliased_series, "WMT", aliases) == ["KXWALMARTA"])
check("resolves title aliases without sending the requested ticker to the reference source", matching_series(aliased_series, "DUOL", aliases) == ["KXDUOLA"])
check("does not use a broad metric word as a company alias", matching_series(aliased_series, "COIN", aliases) == ["KXCBVOLUME"])


class FakeApi:
    def __init__(self):
        self.calls = 0

    def pages(self, path, key, **params):
        assert (path, key, params) == ("/series", "series", {"category": "Financials"})
        self.calls += 1
        return iter(series)


api = FakeApi()
old_plan = discovery.plan
try:
    discovery.plan = lambda _api, ticker, found: []  # metadata writes are covered by the real fetcher
    check("loads the public series directory once for a multi-ticker refresh", discovery.discover_many(api, ["TSLA", "AMZN"], aliases={}) == (2, 0) and api.calls == 1)
finally:
    discovery.plan = old_plan
