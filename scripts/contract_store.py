"""
Local contract store. Every contract (one Polymarket market or one Kalshi market) gets one folder,
and its minute data is chunked by UTC day.

public/data/contracts/                        (git-ignored; the browser reads this)
  index.json                                  one summary row per contract, rebuilt from the meta files
  <venue>/<id>/meta.json                      normalized fields (see REQUIRED below) + the list of day chunks
  <venue>/<id>/raw.json                       the untouched API objects (event, market, series, ...)
  <venue>/<id>/1m/<YYYY-MM-DD>.json           one UTC day of minute data, columnar: {"t": [...], "p": [...], ...}
  <venue>/<id>/trades.json                    trade tape, columnar
data/contracts/<venue>/<id>/prices_1m.parquet  analysis copies rebuilt from the JSON (pandas / DuckDB)
data/contracts/<venue>/<id>/trades.parquet

venue is "polymarket" or "kalshi"; id is the Polymarket market slug or the Kalshi market ticker.

Why day chunks: a finished day never changes, so it is fetched once and kept; an open market only
re-fetches the days that were still in progress; the page loads only the days it is showing.

Minute chunk columns: t (unix seconds, ascending, unique) and p (Yes price 0-1, or null) always.
Kalshi chunks add bid / ask (0-1 or null), vol (contracts traded that minute) and oi (open interest).
Trade columns: t, price (0-1), size, side, outcome, tx (hash or trade id; may be null).

Only public market data goes in here. Never client data.
"""
import json
import os
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PUBLIC = ROOT / "public" / "data" / "contracts"
ANALYSIS = ROOT / "data" / "contracts"
DAY = 86400
SETTLE = 3600  # a day counts as complete once it ended more than an hour before we fetched it

# Normalized fields every fetcher must put in meta (null where the venue has no such thing).
REQUIRED = [
    "venue", "id", "url",
    "series", "seriesTitle", "ticker", "kind",          # kind: eps-beat | kpi | mention | other
    "eventId", "eventTitle", "title",                   # title = the market's own question / strike text
    "reportDate", "strike", "strikeLabel",              # reportDate YYYY-MM-DD (UTC) of the earnings release
    "status", "outcome",                                # status: open | closed | resolved; outcome: yes | no | null
    "createdAt", "openTime", "closeTime",               # ISO strings
    "volume", "volumeUnit", "liquidity", "lastPrice",   # volumeUnit: usd | contracts; lastPrice 0-1
    "rules", "resolutionSource", "fetchedAt",
]
# Kept out of index.json because they are long.
SUMMARY_SKIP = {"rules", "days"}


def now_ts() -> int:
    return int(datetime.now(timezone.utc).timestamp())


def day_key(t: int) -> str:
    return datetime.fromtimestamp(t, timezone.utc).strftime("%Y-%m-%d")


def day_start(day: str) -> int:
    return int(datetime.strptime(day, "%Y-%m-%d").replace(tzinfo=timezone.utc).timestamp())


def days_between(start_ts: int, end_ts: int) -> list[str]:
    """UTC day keys touching [start_ts, end_ts)."""
    out, d = [], day_start(day_key(start_ts))
    while d < end_ts:
        out.append(day_key(d))
        d += DAY
    return out


def contract_dir(venue: str, cid: str) -> Path:
    if venue not in ("polymarket", "kalshi") or "/" in cid or cid.startswith("."):
        raise ValueError(f"bad contract key {venue}/{cid}")
    return PUBLIC / venue / cid


def write_json(path: Path, obj) -> None:
    """Atomic write (tmp file + rename) so a reader or a parallel fetcher never sees half a file."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + f".tmp{os.getpid()}")
    tmp.write_text(json.dumps(obj, separators=(",", ":")))
    os.replace(tmp, path)


def read_json(path: Path, default=None):
    return json.loads(path.read_text()) if path.exists() else default


def load_meta(venue: str, cid: str) -> dict | None:
    return read_json(contract_dir(venue, cid) / "meta.json")


def save_contract(meta: dict, raw: dict) -> dict:
    """Write meta.json (keeping the store-managed day list and trade count) and raw.json."""
    missing = [k for k in REQUIRED if k not in meta]
    if missing:
        raise ValueError(f"meta for {meta.get('id')} is missing {missing}")
    d = contract_dir(meta["venue"], meta["id"])
    old = load_meta(meta["venue"], meta["id"]) or {}
    merged = {**meta, "days": old.get("days", []), "trades": old.get("trades")}
    _refresh_totals(merged)
    write_json(d / "meta.json", merged)
    write_json(d / "raw.json", raw)
    return merged


def days_to_fetch(venue: str, cid: str, start_ts: int, end_ts: int) -> list[str]:
    """Days in [start_ts, end_ts) that are not stored yet, or were stored before they were over."""
    have = {x["date"] for x in (load_meta(venue, cid) or {}).get("days", []) if x["complete"]}
    return [d for d in days_between(start_ts, end_ts) if d not in have]


def write_minutes(venue: str, cid: str, cols: dict, fetched_days: list[str], fetched_at: int | None = None) -> None:
    """
    Store minute rows for the days that were just requested. cols holds parallel lists and must include "t".
    Every day in fetched_days is recorded, even with no rows, so an empty day is not re-requested forever.
    Rows on a day not in fetched_days are ignored (the fetcher did not ask for that day).
    """
    fetched_at = fetched_at or now_ts()
    d = contract_dir(venue, cid)
    meta = load_meta(venue, cid)
    if meta is None:
        raise ValueError(f"save_contract() first for {venue}/{cid}")
    keys = list(cols)
    by_day: dict[str, dict[int, tuple]] = {day: {} for day in fetched_days}
    for row in zip(*(cols[k] for k in keys)):
        r = dict(zip(keys, row))
        day = day_key(int(r["t"]))
        if day in by_day:
            by_day[day][int(r["t"])] = tuple(r[k] for k in keys)
    days = {x["date"]: x for x in meta.get("days", [])}
    for day, rows in by_day.items():
        path = d / "1m" / f"{day}.json"
        old = read_json(path, {})
        merged: dict[int, tuple] = {}
        if old.get("t"):
            okeys = list(old)
            for row in zip(*(old[k] for k in okeys)):
                o = dict(zip(okeys, row))
                merged[int(o["t"])] = tuple(o.get(k) for k in keys)
        merged.update(rows)  # fresh rows win
        ts = sorted(merged)
        if ts:
            chunk = {k: [merged[t][i] for t in ts] for i, k in enumerate(keys)}
            chunk["t"] = ts
            write_json(path, chunk)
        complete = day_start(day) + DAY <= fetched_at - SETTLE
        days[day] = {"date": day, "n": len(ts), "first": ts[0] if ts else None, "last": ts[-1] if ts else None, "complete": complete}
    meta["days"] = sorted(days.values(), key=lambda x: x["date"])
    _refresh_totals(meta)
    write_json(d / "meta.json", meta)


def write_trades(venue: str, cid: str, cols: dict) -> None:
    """Replace the trade tape. cols: parallel lists t, price, size, side, outcome, tx (sorted by t)."""
    d = contract_dir(venue, cid)
    meta = load_meta(venue, cid)
    if meta is None:
        raise ValueError(f"save_contract() first for {venue}/{cid}")
    write_json(d / "trades.json", cols)
    meta["trades"] = {"n": len(cols.get("t", []))}
    write_json(d / "meta.json", meta)


def _refresh_totals(meta: dict) -> None:
    days = [x for x in meta.get("days", []) if x["n"]]
    meta["nPoints"] = sum(x["n"] for x in days)
    meta["firstT"] = days[0]["first"] if days else None
    meta["lastT"] = days[-1]["last"] if days else None


def rebuild_index() -> list[dict]:
    """index.json = every meta.json minus the long fields. Safe to call from parallel fetchers."""
    rows = []
    for p in sorted(PUBLIC.glob("*/*/meta.json")):
        m = json.loads(p.read_text())
        rows.append({k: v for k, v in m.items() if k not in SUMMARY_SKIP})
    rows.sort(key=lambda m: (m["ticker"] or "", m["reportDate"] or "", m["venue"], m["id"]))
    write_json(PUBLIC / "index.json", rows)
    return rows


def compact_parquet(venue: str, cid: str) -> None:
    """Rebuild the analysis Parquet copies for one contract from its JSON chunks."""
    import pandas as pd

    d = contract_dir(venue, cid)
    out = ANALYSIS / venue / cid
    out.mkdir(parents=True, exist_ok=True)
    frames = [pd.DataFrame(read_json(p)) for p in sorted((d / "1m").glob("*.json"))]
    if frames:
        df = pd.concat(frames, ignore_index=True)
        df.insert(0, "id", cid)
        df["ts"] = pd.to_datetime(df["t"], unit="s", utc=True)
        df.to_parquet(out / "prices_1m.parquet", index=False)
    tr = read_json(d / "trades.json")
    if tr and tr.get("t"):
        df = pd.DataFrame(tr)
        df.insert(0, "id", cid)
        df["ts"] = pd.to_datetime(df["t"], unit="s", utc=True)
        df.to_parquet(out / "trades.parquet", index=False)
