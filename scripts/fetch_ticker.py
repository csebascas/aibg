"""
Pull everything we can find for one ticker across every source, free and paid,
into public/data/tickers/<TICKER>.json (git-ignored) for the "Ticker lookup"
tab. Paid vendors are skipped if their key isn't in .env.

    python scripts/fetch_ticker.py META
    python scripts/fetch_ticker.py META --no-paid   # free sources only

Run from the repo root.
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
OUT_DIR = ROOT / "public" / "data" / "tickers"

KALSHI = "https://api.elections.kalshi.com/trade-api/v2"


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


def pull_polymarket(ticker):
    """Reuses fetch_markets.py's own pull + slug parser; filters to this ticker."""
    rows, raw_contracts = [], []
    for closed in (True, False):
        for ev in fetch(closed):
            for m in ev.get("markets", []):
                slug = m.get("slug") or ev.get("slug")
                parsed = parse_slug(slug)
                if not parsed or parsed[0] != ticker:
                    continue
                t, eps_type, date, consensus = parsed
                prices = [float(p) for p in as_list(m.get("outcomePrices"))] or [None, None]
                tokens = as_list(m.get("clobTokenIds"))
                resolved = bool(m.get("closed")) and prices[0] in (0.0, 1.0)
                rows.append({
                    "slug": slug, "title": m.get("question") or ev.get("title"),
                    "reportDate": date, "consensusEps": consensus, "epsType": eps_type,
                    "volume": float(m.get("volume") or 0), "resolved": resolved,
                    "beat": (prices[0] == 1.0) if resolved else None,
                    "lastPrice": None if resolved else prices[0],
                    "conditionId": m.get("conditionId"),
                    "yesToken": tokens[0] if tokens else None,
                })
                raw_contracts.append(m)  # one full, unprocessed vendor contract record
    rows.sort(key=lambda r: r["reportDate"] or "")
    return {"ok": True, "markets": rows, "rawContract": raw_contracts[-1] if raw_contracts else None}


def pull_price_history(markets):
    """1-min CLOB price history for the most recent market with a yes-token.
    Queried one day at a time per the findings (interval=max only gives a
    short hourly slice; day-sized startTs/endTs windows give full 1-min)."""
    candidates = [m for m in markets if m.get("yesToken")]
    if not candidates:
        return None
    target = max(candidates, key=lambda m: m["reportDate"] or "")
    now = int(time.time())
    report_ts = None
    if target["reportDate"]:
        report_ts = int(datetime.strptime(target["reportDate"], "%Y-%m-%d").replace(tzinfo=timezone.utc).timestamp())
    end = min(now, report_ts + 86400) if report_ts else now
    start = end - 3 * 86400
    points, day = [], start
    while day < end:
        day_end = min(day + 86400, end)
        data = get("https://clob.polymarket.com/prices-history",
                    market=target["yesToken"], startTs=day, endTs=day_end, fidelity=1)
        points += [{"t": p["t"], "p": p["p"]} for p in data.get("history", [])]
        day = day_end
    points.sort(key=lambda p: p["t"])
    return {"slug": target["slug"], "reportDate": target["reportDate"], "yesToken": target["yesToken"], "points": points}


def pull_kalshi(ticker):
    series = get(f"{KALSHI}/series", tags="Earnings").get("series", [])
    matches = [s for s in series if s["ticker"] == f"KXEARNINGSMENTION{ticker}"]
    events = []
    for s in matches:
        page = get(f"{KALSHI}/events", series_ticker=s["ticker"], with_nested_markets="true", limit=20)
        events += page.get("events", [])
    raw_contract = None
    for ev in events:
        if ev.get("markets"):
            raw_contract = ev["markets"][0]  # one full, unprocessed vendor contract record
            break
    return {"ok": True, "series": matches, "events": events, "rawContract": raw_contract}


def pull_marketlens(ticker, key):
    if not key:
        return {"ok": False, "reason": "no MARKETLENS_API_KEY in .env"}
    r = requests.get("https://api.marketlens.trade/v1/markets",
                      headers={"Authorization": f"Bearer {key}"},
                      params={"q": ticker, "take": 5}, timeout=20)
    if not r.ok:
        return {"ok": False, "reason": f"HTTP {r.status_code}: {r.text[:300]}"}
    markets = r.json().get("data", [])[:20]  # vendor ignores `take`; cap client-side
    orderbook = None
    if markets:
        ob = requests.get(f"https://api.marketlens.trade/v1/markets/{markets[0]['id']}/orderbook",
                           headers={"Authorization": f"Bearer {key}"}, params={"depth": 5}, timeout=20)
        if ob.ok:
            orderbook = ob.json()
    return {"ok": True, "markets": markets, "sampleOrderbook": orderbook}


def pull_predexon(ticker, key):
    if not key:
        return {"ok": False, "reason": "no PREDEXON_API_KEY in .env"}
    out = {}
    for venue, path in (("kalshi", "kalshi/markets"), ("polymarket", "polymarket/markets")):
        r = requests.get(f"https://api.predexon.com/v2/{path}",
                          headers={"x-api-key": key}, params={"search": ticker}, timeout=20)
        out[venue] = r.json() if r.ok else {"error": f"HTTP {r.status_code}: {r.text[:300]}"}
    return {"ok": True, **out}


def pull_polymarketdata(ticker, key):
    if not key:
        return {"ok": False, "reason": "no POLYMARKETDATA_API_KEY in .env"}
    r = requests.get("https://api.polymarketdata.co/v1/markets",
                      headers={"X-API-Key": key}, params={"search": ticker, "limit": 5}, timeout=20)
    if not r.ok:
        return {"ok": False, "reason": f"HTTP {r.status_code}: {r.text[:300]}"}
    return {"ok": True, "markets": r.json().get("data", [])}


def pull_convexlake(ticker, key):
    if not key:
        return {"ok": False, "reason": "no CONVEXLAKE_API_KEY in .env"}
    r = requests.get("https://api.convexlake.com/info", headers={"x-api-key": key},
                      params={"exchange": "kalshi"}, timeout=20)
    if r.status_code == 403:
        return {"ok": False, "reason": "key is scoped to a 'free' placeholder exchange, no real venue access (see findings.ts)"}
    if not r.ok:
        return {"ok": False, "reason": f"HTTP {r.status_code}: {r.text[:300]}"}
    return {"ok": True, "info": r.json()}


def main():
    args = sys.argv[1:]
    no_paid = "--no-paid" in args
    args = [a for a in args if not a.startswith("--")]
    if not args:
        print("usage: python scripts/fetch_ticker.py TICKER [--no-paid]")
        sys.exit(1)
    ticker = args[0].upper()
    env = load_env()

    print(f"Polymarket (free)...", file=sys.stderr)
    pm = pull_polymarket(ticker)
    out = {
        "ticker": ticker,
        "fetchedAt": datetime.now(timezone.utc).isoformat(),
        "polymarket": pm,
    }
    print(f"Polymarket 1-min price history...", file=sys.stderr)
    out["polymarketPriceHistory"] = pull_price_history(pm["markets"])
    print(f"Kalshi (free)...", file=sys.stderr)
    out["kalshi"] = pull_kalshi(ticker)

    if not no_paid:
        print("Marketlens...", file=sys.stderr)
        out["marketlens"] = pull_marketlens(ticker, env.get("MARKETLENS_API_KEY"))
        print("Predexon...", file=sys.stderr)
        out["predexon"] = pull_predexon(ticker, env.get("PREDEXON_API_KEY"))
        print("PolymarketData...", file=sys.stderr)
        out["polymarketdata"] = pull_polymarketdata(ticker, env.get("POLYMARKETDATA_API_KEY"))
        print("Convex Lake...", file=sys.stderr)
        out["convexlake"] = pull_convexlake(ticker, env.get("CONVEXLAKE_API_KEY"))

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    out_path = OUT_DIR / f"{ticker}.json"
    out_path.write_text(json.dumps(out, indent=2))
    print(f"wrote {out_path.relative_to(ROOT)}")

    index_path = OUT_DIR / "index.json"
    tickers = sorted({p.stem for p in OUT_DIR.glob("*.json") if p.stem != "index"})
    index_path.write_text(json.dumps(tickers))
    print(f"wrote {index_path.relative_to(ROOT)} ({len(tickers)} tickers)")


if __name__ == "__main__":
    main()
