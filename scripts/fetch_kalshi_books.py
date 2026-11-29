"""
Historical Kalshi order books for the KPI ladders, from Predexon, into the local contract store.

    python scripts/fetch_kalshi_books.py --event KXTSLA-26JULDELIV      # one event (every strike)
    python scripts/fetch_kalshi_books.py --series KXTSLA KXHOOD          # whole series
    python scripts/fetch_kalshi_books.py --all-kpi --min-volume 1000     # every KPI market with some trading
    python scripts/fetch_kalshi_books.py --all-kpi --rps 20              # Dev plan ($49/mo) allows 20 requests/s

Writes public/data/contracts/kalshi/<market>/book.json (git-ignored, public market data only).
Needs PREDEXON_API_KEY in .env (the free plan works: orderbook history does not count against any quota).
Sends only public Kalshi market tickers and time ranges. Never client data.

What we keep and why
- Predexon writes a snapshot every time the book changes and has no "newest first" query, so the book at a
  time T is "the last snapshot at or before T" and we have to page forward through the whole window.
- We keep the last snapshot before every hour mark HH:59:00 UTC. Date-only M Science rows are priced at
  23:59 New York time on the previous day, which is 03:59 or 04:59 UTC, so those land exactly on the grid.
  Timestamped rows read the newest kept snapshot before them (never a later one), so at worst an hour old.
- Top LEVELS price levels a side. Prices in cents (sub-cent kept), sizes in contracts.
- History starts 2026-01-08. Earlier windows come back empty.

book.json:
  { "source", "grid", "levels", "from", "to", "complete", "fetchedAt", "nRaw",
    "snaps": [[t, [bid cents...], [bid sizes...], [ask cents...], [ask sizes...]], ...] }   t = snapshot unix s, ascending
  "Bid" and "ask" are for YES. Buying NO at q cents = selling YES at 100 - q, so NO asks are 100 - YES bids.

Shared through the team R2 bucket: after a pull, run `python scripts/sync_store.py push`; teammates run
`python scripts/sync_store.py pull` instead of re-fetching.
"""
import argparse
import json
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

import requests

ROOT = Path(__file__).resolve().parent.parent
STORE = ROOT / "public" / "data" / "contracts"
API = "https://api.predexon.com/v2/kalshi/orderbooks-subcent"
HISTORY_START = int(datetime(2026, 1, 8, tzinfo=timezone.utc).timestamp())
LEVELS = 15
HOUR = 3600
GRID_OFFSET = 59 * 60  # grid points at HH:59:00 UTC


def load_key() -> str:
    path = ROOT / ".env"
    if path.exists():
        for line in path.read_text().splitlines():
            if "=" in line and not line.strip().startswith("#"):
                k, v = line.split("=", 1)
                if k.strip() == "PREDEXON_API_KEY" and v.strip():
                    return v.strip()
    sys.exit("No PREDEXON_API_KEY in .env. Make a free account at https://dashboard.predexon.com/ and add the key.")


def iso_ts(s):
    return int(datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp()) if s else None


def first_grid_at_or_after(t: int) -> int:
    g = (t // HOUR) * HOUR + GRID_OFFSET
    return g if g >= t else g + HOUR


class Client:
    def __init__(self, key: str, rps: float):
        self.s = requests.Session()
        self.s.headers["x-api-key"] = key
        self.gap = 1.0 / max(rps, 0.1)
        self.last = 0.0
        self.calls = 0

    def get(self, params: dict) -> dict:
        for attempt in range(6):
            wait = self.last + self.gap - time.monotonic()
            if wait > 0:
                time.sleep(wait)
            self.last = time.monotonic()
            self.calls += 1
            try:
                r = self.s.get(API, params=params, timeout=60)
            except requests.RequestException as e:
                print(f"    network error ({e.__class__.__name__}), retrying", file=sys.stderr)
                time.sleep(2 ** attempt)
                continue
            if r.status_code == 429 or r.status_code >= 500:
                time.sleep(2 ** attempt)
                continue
            if not r.ok:
                raise RuntimeError(f"HTTP {r.status_code}: {r.text[:200]}")
            return r.json()
        raise RuntimeError("gave up after repeated 429/5xx")


def compact(snap: dict) -> list:
    bids = snap.get("yes_bids") or []
    asks = snap.get("yes_asks") or []
    # sub-cent endpoint: bids descending, asks ascending; prices and sizes are strings
    bids = sorted(bids, key=lambda l: -float(l["price"]))[:LEVELS]
    asks = sorted(asks, key=lambda l: float(l["price"]))[:LEVELS]
    return [
        snap["timestamp"] // 1000,
        [round(float(l["price"]), 2) for l in bids], [round(float(l["size"]), 2) for l in bids],
        [round(float(l["price"]), 2) for l in asks], [round(float(l["size"]), 2) for l in asks],
    ]


def pull_market(c: Client, ticker: str, start: int, end: int) -> tuple[list, int]:
    """Last snapshot before each HH:59 grid point in [start, end], plus the final snapshot of the window."""
    kept: list = []
    grid = first_grid_at_or_after(start)
    prev = None  # newest raw snapshot seen so far
    n_raw = 0
    key = None
    while True:
        params = {"ticker": ticker, "start_time": start * 1000, "end_time": end * 1000, "limit": 2000}
        if key:
            params["pagination_key"] = key
        j = c.get(params)
        snaps = j.get("snapshots", [])
        for s in snaps:
            n_raw += 1
            t = s["timestamp"] // 1000
            while t > grid and grid <= end:  # s is past this grid point: the previous snapshot is the book there
                if prev is not None and (not kept or kept[-1][0] != prev[0]):
                    kept.append(prev)
                grid += HOUR
            prev = compact(s)
        page = j.get("pagination") or {}
        key = page.get("pagination_key")
        if not page.get("has_more") or not key or not snaps:
            break
    if prev is not None and (not kept or kept[-1][0] != prev[0]):
        kept.append(prev)  # book at the end of the window (closing book)
    return kept, n_raw


def select_markets(args) -> list[dict]:
    idx_path = STORE / "index.json"
    if not idx_path.exists():
        sys.exit("No public/data/contracts/index.json yet. Run scripts/fetch_kalshi_contracts.py first.")
    rows = [r for r in json.loads(idx_path.read_text()) if r.get("venue") == "kalshi" and r.get("kind") == "kpi"]
    if args.event:
        rows = [r for r in rows if r.get("eventId") in set(args.event)]
    elif args.series:
        rows = [r for r in rows if r.get("series") in set(args.series)]
    elif args.ticker:
        rows = [r for r in rows if (r.get("ticker") or "").upper() in {t.upper() for t in args.ticker}]
    elif not args.all_kpi:
        sys.exit("Pick markets: --event, --series, --ticker or --all-kpi.")
    rows = [r for r in rows if (r.get("volume") or 0) >= args.min_volume]
    rows = [r for r in rows if r.get("openTime") and (iso_ts(r.get("closeTime")) or 2**40) >= HISTORY_START]
    if args.settled_only:
        rows = [r for r in rows if r.get("status") != "open"]
    rows.sort(key=lambda r: -(r.get("volume") or 0))
    return rows[: args.limit] if args.limit else rows


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--event", nargs="+", help="Kalshi event tickers, e.g. KXTSLA-26JULDELIV")
    ap.add_argument("--series", nargs="+", help="Kalshi series tickers, e.g. KXTSLA")
    ap.add_argument("--ticker", nargs="+", help="company tickers as in index.json, e.g. TSLA HOOD")
    ap.add_argument("--all-kpi", action="store_true", help="every KPI market in the store that traded after 2026-01-08")
    ap.add_argument("--min-volume", type=float, default=0, help="skip markets with less total volume (contracts)")
    ap.add_argument("--settled-only", action="store_true", help="skip markets that are still open")
    ap.add_argument("--limit", type=int, help="at most N markets (highest volume first)")
    ap.add_argument("--rps", type=float, default=1.0, help="requests per second: free plan 1, Dev 20, Pro 100")
    ap.add_argument("--force", action="store_true", help="re-pull markets that already have a complete book.json")
    ap.add_argument("--dry-run", action="store_true", help="list what would be pulled")
    args = ap.parse_args()

    markets = select_markets(args)
    now = int(time.time())
    todo = []
    for m in markets:
        out = STORE / "kalshi" / m["id"] / "book.json"
        if out.exists() and not args.force:
            try:
                if json.loads(out.read_text()).get("complete"):
                    continue
            except json.JSONDecodeError:
                pass
        todo.append(m)
    print(f"{len(markets)} markets selected, {len(markets) - len(todo)} already complete, {len(todo)} to pull.")
    if args.dry_run:
        for m in todo[:50]:
            print(f"  {m['id']}  vol {int(m.get('volume') or 0)}  {m.get('openTime', '')[:10]} -> {(m.get('closeTime') or '')[:10]}")
        return

    c = Client(load_key(), args.rps)
    for i, m in enumerate(todo, 1):
        start = max(iso_ts(m["openTime"]), HISTORY_START)
        close = iso_ts(m.get("closeTime")) or now
        end = min(close, now)
        if end <= start:
            continue
        calls0 = c.calls
        try:
            snaps, n_raw = pull_market(c, m["id"], start, end)
        except RuntimeError as e:
            print(f"[{i}/{len(todo)}] {m['id']}: FAILED {e}", file=sys.stderr)
            continue
        complete = m.get("status") != "open" and close <= now
        doc = {
            "source": "predexon /v2/kalshi/orderbooks-subcent",
            "grid": "last snapshot before each HH:59:00 UTC, plus the last one in the window",
            "levels": LEVELS, "from": start, "to": end, "complete": complete,
            "fetchedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"), "nRaw": n_raw, "snaps": snaps,
        }
        out = STORE / "kalshi" / m["id"] / "book.json"
        out.parent.mkdir(parents=True, exist_ok=True)
        tmp = out.with_suffix(".tmp")
        tmp.write_text(json.dumps(doc, separators=(",", ":")))
        tmp.replace(out)
        print(f"[{i}/{len(todo)}] {m['id']}: {n_raw} raw snapshots -> {len(snaps)} kept ({c.calls - calls0} calls)")
    print(f"done, {c.calls} API calls")


if __name__ == "__main__":
    main()
