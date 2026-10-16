"""
Pull sample earnings-contract data from Polymarket and Kalshi (free, no account).
Writes Parquet files to ./data/samples/ (git-ignored).

    pip install requests pandas pyarrow
    python scripts/pull_samples.py   # from the repo root

Endpoints used (all public):
  Polymarket  gamma-api   -> event/market metadata, resolution
              clob        -> /prices-history  (1-min price; MUST pass startTs/endTs)
              data-api    -> /trades          (trade tape: side, size, price)
  Kalshi      /historical/markets, /historical/markets/{t}/candlesticks, /historical/trades
              (markets settled before /historical/cutoff live here; newer ones use the
               non-historical endpoints with the same shapes)
"""
import json
import time
from pathlib import Path

import pandas as pd
import requests

OUT = Path("data/samples")
OUT.mkdir(parents=True, exist_ok=True)

GAMMA = "https://gamma-api.polymarket.com"
CLOB = "https://clob.polymarket.com"
PM_DATA = "https://data-api.polymarket.com"
KALSHI = "https://api.elections.kalshi.com/trade-api/v2"

EARNINGS_TAG = 1013  # Polymarket "Earnings" tag

S = requests.Session()


def get(url, **params):
    for attempt in range(5):
        r = S.get(url, params=params, timeout=30)
        if r.status_code == 429:
            time.sleep(2 ** attempt)
            continue
        r.raise_for_status()
        return r.json()
    raise RuntimeError(f"rate limited: {url}")


# ---------------------------------------------------------------- Polymarket
def pm_earnings_events(start, end):
    """Resolved earnings events whose endDate falls in [start, end]."""
    rows, offset = [], 0
    while True:
        page = get(f"{GAMMA}/events", tag_id=EARNINGS_TAG, closed="true",
                   end_date_min=start, end_date_max=end, limit=100, offset=offset)
        if not page:
            break
        for ev in page:
            for m in ev.get("markets", []):
                tokens = json.loads(m["clobTokenIds"]) if isinstance(m.get("clobTokenIds"), str) else m.get("clobTokenIds")
                prices = json.loads(m["outcomePrices"]) if isinstance(m.get("outcomePrices"), str) else m.get("outcomePrices")
                rows.append({
                    "event_slug": ev["slug"], "title": ev["title"],
                    "market_id": m["id"], "condition_id": m["conditionId"],
                    "yes_token": tokens[0], "no_token": tokens[1],
                    "created_at": m.get("createdAt"), "end_date": m.get("endDate"),
                    "closed_time": m.get("closedTime"),
                    "resolved_yes": prices[0] == "1",
                    "volume": float(m.get("volume") or 0),
                    "resolution_source": m.get("resolutionSource"),
                    "description": m.get("description"),
                })
        offset += 100
    return pd.DataFrame(rows)


def pm_price_history(token, start_ts, end_ts, fidelity=1, chunk=86400):
    """1-min prices. interval=max only returns a short coarse slice, so walk day windows."""
    out = []
    t = start_ts
    while t < end_ts:
        h = get(f"{CLOB}/prices-history", market=token, startTs=t,
                endTs=min(t + chunk, end_ts), fidelity=fidelity).get("history", [])
        out += h
        t += chunk
    df = pd.DataFrame(out).drop_duplicates("t")
    if not df.empty:
        df["ts"] = pd.to_datetime(df["t"], unit="s", utc=True)
    return df


def pm_trades(condition_id, page=500):
    out, offset = [], 0
    while True:
        batch = get(f"{PM_DATA}/trades", market=condition_id, limit=page,
                    offset=offset, takerOnly="true")
        if not batch:
            break
        out += batch
        offset += page
        if len(batch) < page:
            break
    df = pd.DataFrame(out)
    # drop user-profile fields; keep wallet only as a pseudonymous id
    df = df.drop(columns=[c for c in ["name", "pseudonym", "bio", "profileImage",
                                      "profileImageOptimized", "icon"] if c in df], errors="ignore")
    if not df.empty:
        df["ts"] = pd.to_datetime(df["timestamp"], unit="s", utc=True)
    return df


# ---------------------------------------------------------------- Kalshi
def kalshi_cutoff():
    return get(f"{KALSHI}/historical/cutoff")


def kalshi_markets(event_ticker, historical=True):
    base = f"{KALSHI}/historical/markets" if historical else f"{KALSHI}/markets"
    return pd.DataFrame(get(base, event_ticker=event_ticker, limit=200)["markets"])


def kalshi_candles(ticker, start_ts, end_ts, historical=True):
    base = f"{KALSHI}/historical/markets" if historical else f"{KALSHI}/markets"
    c, t = [], start_ts
    while t < end_ts:  # chunk: per-request candle count is capped
        c += get(f"{base}/{ticker}/candlesticks", start_ts=t,
                 end_ts=min(t + 3 * 86400, end_ts), period_interval=1)["candlesticks"]
        t += 3 * 86400
    df = pd.json_normalize(c)  # price.*, yes_bid.*, yes_ask.* -> flat cols
    if not df.empty:
        df["ts"] = pd.to_datetime(df["end_period_ts"], unit="s", utc=True)
    return df


def kalshi_trades(ticker, historical=True):
    base = f"{KALSHI}/historical/trades" if historical else f"{KALSHI}/markets/trades"
    out, cursor = [], None
    while True:
        p = {"ticker": ticker, "limit": 1000}
        if cursor:
            p["cursor"] = cursor
        r = get(base, **p)
        out += r["trades"]
        cursor = r.get("cursor")
        if not cursor:
            break
    return pd.DataFrame(out)


# ---------------------------------------------------------------- run
if __name__ == "__main__":
    # 1) Polymarket: every resolved earnings market in Q2-2026 earnings season
    ev = pm_earnings_events("2026-04-01T00:00:00Z", "2026-05-31T00:00:00Z")
    ev.to_parquet(OUT / "pm_earnings_markets_2026Q2.parquet")
    print(f"polymarket earnings markets: {len(ev)}")

    # 2) Deep pull on the top-volume markets (META/MSFT/AMZN/TSLA/... )
    for _, m in ev.sort_values("volume", ascending=False).head(5).iterrows():
        start = int(pd.Timestamp(m["created_at"]).timestamp())
        end = int(pd.Timestamp(m["closed_time"] or m["end_date"]).timestamp()) + 3600
        tag = m["event_slug"].split("-")[0]
        pm_price_history(m["yes_token"], start, end).to_parquet(OUT / f"pm_{tag}_prices_1m.parquet")
        pm_trades(m["condition_id"]).to_parquet(OUT / f"pm_{tag}_trades.parquet")
        print(f"  pulled {tag}")

    # 3) Kalshi: META earnings-call mention markets, Apr 29 2026
    print("kalshi cutoff:", kalshi_cutoff())
    km = kalshi_markets("KXEARNINGSMENTIONMETA-26APR29")
    km.to_parquet(OUT / "kalshi_meta_mentions_26apr29_markets.parquet")
    for t in km["ticker"]:
        kalshi_candles(t, 1776384000, 1777593600).to_parquet(OUT / f"kalshi_{t}_candles_1m.parquet")
        kalshi_trades(t).to_parquet(OUT / f"kalshi_{t}_trades.parquet")
    print(f"kalshi META mention markets: {len(km)}")
