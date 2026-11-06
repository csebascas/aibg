"""Self-checks for the public, metadata-only Kalshi contract discovery helper."""
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
import discover_kalshi_contracts as discovery  # noqa: E402
from discover_kalshi_contracts import matching_series  # noqa: E402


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
    check("loads the public series directory once for a multi-ticker refresh", discovery.discover_many(api, ["TSLA", "AMZN"]) == (2, 0) and api.calls == 1)
finally:
    discovery.plan = old_plan
