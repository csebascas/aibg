"""
For every RESOLVED Polymarket earnings market, record the Yes price (= the
market's probability of "beats the estimate") at fixed points BEFORE the
report, so the Client correlation tab can ask "would this price have helped
predict the outcome?".

    python scripts/fetch_priors.py                    # every resolved market (slow: ~1 request each)
    python scripts/fetch_priors.py --tickers AMD TSLA # only these tickers
    python scripts/fetch_priors.py --limit 200        # newest 200 only

Writes public/data/priors.json (git-ignored):
    { "<slug>": { "168": 0.61, "72": 0.64, "24": 0.70, "6": null } }
Keys are "hours before 00:00 UTC on the report date". Anchoring to the START of
the report day guarantees the price is from before the numbers came out,
whether the company reports before the open or after the close. null = the
market had no trades yet at that point.

Only public market ids go out; this script never reads any client file.
Resumable: slugs already in priors.json are skipped. Run from the repo root.
"""
import argparse
import json
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from fetch_markets import get, OUT_JSON, ROOT  # noqa: E402

OUT = ROOT / "public" / "data" / "priors.json"
CLOB = "https://clob.polymarket.com/prices-history"
HOURS = [168, 72, 24, 6]


def history(token, start, end):
    """Hourly points in [start, end]. One request; falls back to 1-day windows if empty."""
    pts = get(CLOB, market=token, startTs=start, endTs=end, fidelity=60).get("history", [])
    if pts:
        return pts
    pts, day = [], start
    while day < end:
        nxt = min(day + 86400, end)
        pts += get(CLOB, market=token, startTs=day, endTs=nxt, fidelity=60).get("history", [])
        day = nxt
    return pts


def price_before(points, ts):
    """Last observed price at or before ts, or None."""
    best = None
    for p in points:
        if p["t"] <= ts:
            best = p["p"]
    return best


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--tickers", nargs="*", default=[])
    ap.add_argument("--limit", type=int, default=0)
    args = ap.parse_args()

    if not OUT_JSON.exists():
        sys.exit("public/data/markets.json missing -- run python scripts/fetch_markets.py first")
    markets = [m for m in json.loads(OUT_JSON.read_text()) if m["resolved"] and m.get("yesToken")]
    if args.tickers:
        want = {t.upper() for t in args.tickers}
        markets = [m for m in markets if m["ticker"] in want]
    markets.sort(key=lambda m: m["reportDate"], reverse=True)
    if args.limit:
        markets = markets[: args.limit]

    priors = json.loads(OUT.read_text()) if OUT.exists() else {}
    todo = [m for m in markets if m["slug"] not in priors]
    print(f"{len(markets)} resolved markets, {len(todo)} to fetch")

    for i, m in enumerate(todo, 1):
        report_ts = int(datetime.strptime(m["reportDate"], "%Y-%m-%d").replace(tzinfo=timezone.utc).timestamp())
        try:
            pts = history(m["yesToken"], report_ts - (max(HOURS) + 24) * 3600, report_ts)
        except Exception as e:  # keep going; rerun later to retry
            print(f"  skip {m['slug']}: {e}", file=sys.stderr)
            continue
        priors[m["slug"]] = {str(h): price_before(pts, report_ts - h * 3600) for h in HOURS}
        if i % 25 == 0:
            OUT.write_text(json.dumps(priors))
            print(f"  {i}/{len(todo)}")
        time.sleep(0.15)

    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(priors))
    have = sum(1 for v in priors.values() if v.get("24") is not None)
    print(f"wrote {len(priors)} markets -> {OUT.relative_to(ROOT)} ({have} with a 24h price)")


if __name__ == "__main__":
    main()
