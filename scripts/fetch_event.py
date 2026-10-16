"""
Deep-dive pull for ONE finalized earnings event (not an open/upcoming one):
Polymarket price history + trade tape, the matching Kalshi "earnings call
mention" market's 1-min candles + trade tape, and (if in range) Marketlens'
historical order book. Writes public/data/events/<TICKER>-<DATE>.json
(git-ignored) for the "Earnings deep dive" tab.

    python scripts/fetch_event.py META             # most recent RESOLVED report
    python scripts/fetch_event.py META 2026-04-29   # a specific resolved report

Run from the repo root. Requires scripts/fetch_ticker.py's free-source pulls
(duplicated here, not read from cache, so this always reflects live data).
"""
import json
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

import requests

sys.path.insert(0, str(Path(__file__).resolve().parent))
from fetch_markets import get, fetch, parse_slug, as_list  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / "public" / "data" / "events"
KALSHI = "https://api.elections.kalshi.com/trade-api/v2"
DAY = 86400


def load_env():
    env = {}
    path = ROOT / ".env"
    if path.exists():
        for line in path.read_text().splitlines():
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                k, v = line.split("=", 1)
                env[k.strip()] = v.strip()
    return env


def find_market(ticker, wanted_date=None):
    """Most recent RESOLVED Polymarket earnings market for this ticker, or
    the one matching wanted_date. Raises if none resolved yet."""
    candidates = []
    for closed in (True, False):
        for ev in fetch(closed):
            for m in ev.get("markets", []):
                slug = m.get("slug") or ev.get("slug")
                parsed = parse_slug(slug)
                if not parsed or parsed[0] != ticker:
                    continue
                prices = [float(p) for p in as_list(m.get("outcomePrices"))] or [None, None]
                resolved = bool(m.get("closed")) and prices[0] in (0.0, 1.0)
                if not resolved:
                    continue
                t, eps_type, date, consensus = parsed
                if wanted_date and date != wanted_date:
                    continue
                tokens = as_list(m.get("clobTokenIds"))
                candidates.append({
                    "slug": slug, "title": m.get("question") or ev.get("title"),
                    "reportDate": date, "consensusEps": consensus, "epsType": eps_type,
                    "volume": float(m.get("volume") or 0), "beat": prices[0] == 1.0,
                    "conditionId": m.get("conditionId"), "yesToken": tokens[0] if tokens else None,
                    "endDate": m.get("endDate"), "raw": m,
                })
    if not candidates:
        raise SystemExit(f"no RESOLVED earnings market found for {ticker}" + (f" on {wanted_date}" if wanted_date else ""))
    candidates.sort(key=lambda c: c["reportDate"])
    return candidates[-1]


def pull_polymarket(market):
    report_ts = int(datetime.strptime(market["reportDate"], "%Y-%m-%d").replace(tzinfo=timezone.utc).timestamp())
    end = report_ts + DAY
    start = end - 4 * DAY
    points, day = [], start
    while day < end:
        day_end = min(day + DAY, end)
        data = get("https://clob.polymarket.com/prices-history",
                    market=market["yesToken"], startTs=day, endTs=day_end, fidelity=1)
        points += [{"t": p["t"], "p": p["p"]} for p in data.get("history", [])]
        day = day_end
    points.sort(key=lambda p: p["t"])

    trades = get("https://data-api.polymarket.com/trades", market=market["conditionId"], limit=100, takerOnly="true")
    if isinstance(trades, dict):
        trades = trades.get("data", [])
    DROP = {"name", "bio", "profileImage", "profileImageOptimized", "pseudonym"}  # per CLAUDE.md: drop profile fields
    trades = [{k: v for k, v in t.items() if k not in DROP} for t in trades]

    return {"ok": True, "priceHistory": points, "trades": trades, "rawContract": market["raw"]}


def find_kalshi_event(ticker, report_date):
    series = get(f"{KALSHI}/series", tags="Earnings").get("series", [])
    matches = [s for s in series if s["ticker"] == f"KXEARNINGSMENTION{ticker}"]
    date_tag = datetime.strptime(report_date, "%Y-%m-%d").strftime("%y%b%d").upper()
    for s in matches:
        event_ticker = f"{s['ticker']}-{date_tag}"
        page = get(f"{KALSHI}/historical/markets", event_ticker=event_ticker, limit=50)
        markets = page.get("markets", [])
        if markets:
            return event_ticker, markets
    return None, []


def pull_kalshi(ticker, report_date):
    event_ticker, markets = find_kalshi_event(ticker, report_date)
    if not markets:
        return {"ok": False, "reason": f"no settled 'earnings call mention' event found for {ticker} on {report_date}"}
    # pick the market with the most volume as the representative example
    target = max(markets, key=lambda m: float(m.get("volume") or 0))
    report_ts = int(datetime.strptime(report_date, "%Y-%m-%d").replace(tzinfo=timezone.utc).timestamp())
    start_ts, end_ts = report_ts - DAY, report_ts + DAY

    candles = get(f"{KALSHI}/historical/markets/{target['ticker']}/candlesticks",
                   start_ts=start_ts, end_ts=end_ts, period_interval=1).get("candlesticks", [])
    trades = get(f"{KALSHI}/historical/trades", ticker=target["ticker"], limit=100).get("trades", [])

    return {"ok": True, "eventTicker": event_ticker, "marketCount": len(markets),
            "candles": candles, "trades": trades, "rawContract": target}


def pull_marketlens(market, key):
    if not key:
        return {"ok": False, "reason": "no MARKETLENS_API_KEY in .env"}
    r = requests.get("https://api.marketlens.trade/v1/markets",
                      headers={"Authorization": f"Bearer {key}"},
                      params={"q": market["conditionId"], "take": 3}, timeout=20)
    if not r.ok or not r.json().get("data"):
        r = requests.get("https://api.marketlens.trade/v1/markets",
                          headers={"Authorization": f"Bearer {key}"},
                          params={"q": "earnings", "take": 50}, timeout=20)
    hits = [m for m in r.json().get("data", []) if m.get("platform_market_id") == market["conditionId"]]
    if not hits:
        return {"ok": False, "reason": "not indexed in Marketlens by this condition ID"}
    mid, data_start, data_end = hits[0]["id"], hits[0].get("data_start"), hits[0].get("data_end")
    ob = requests.get(f"https://api.marketlens.trade/v1/markets/{mid}/orderbook/history",
                       headers={"Authorization": f"Bearer {key}"},
                       params={"after": data_start, "before": data_end, "limit": 200}, timeout=20)
    if not ob.ok:
        return {"ok": False, "reason": f"HTTP {ob.status_code}: {ob.json().get('error', {}).get('message', ob.text[:200])}"}
    return {"ok": True, "market": hits[0], "orderbookHistory": ob.json()}


def main():
    args = sys.argv[1:]
    if not args:
        print("usage: python scripts/fetch_event.py TICKER [YYYY-MM-DD]")
        sys.exit(1)
    ticker = args[0].upper()
    wanted_date = args[1] if len(args) > 1 else None
    env = load_env()

    print("Finding the finalized market...", file=sys.stderr)
    market = find_market(ticker, wanted_date)
    print(f"-> {market['slug']} ({'beat' if market['beat'] else 'miss'})", file=sys.stderr)

    print("Polymarket price history + trades...", file=sys.stderr)
    pm = pull_polymarket(market)
    print("Kalshi earnings-call-mention candles + trades...", file=sys.stderr)
    kalshi = pull_kalshi(ticker, market["reportDate"])
    print("Marketlens order book history...", file=sys.stderr)
    ml = pull_marketlens(market, env.get("MARKETLENS_API_KEY"))

    out = {
        "ticker": ticker,
        "reportDate": market["reportDate"],
        "consensusEps": market["consensusEps"],
        "beat": market["beat"],
        "title": market["title"],
        "slug": market["slug"],
        "fetchedAt": datetime.now(timezone.utc).isoformat(),
        "polymarket": pm,
        "kalshi": kalshi,
        "marketlens": ml,
    }

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    out_path = OUT_DIR / f"{ticker}-{market['reportDate']}.json"
    out_path.write_text(json.dumps(out, indent=2))
    print(f"wrote {out_path.relative_to(ROOT)}")

    index_path = OUT_DIR / "index.json"
    events = sorted({p.stem for p in OUT_DIR.glob("*.json") if p.stem != "index"})
    index_path.write_text(json.dumps(events))
    print(f"wrote {index_path.relative_to(ROOT)} ({len(events)} events)")


if __name__ == "__main__":
    main()
