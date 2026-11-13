"""
Local contract store. Every contract (one Polymarket market or one Kalshi market) gets one folder.
The shared copy lives in a Cloudflare R2 bucket; a sync script pushes and pulls this folder.

public/data/contracts/                        (git-ignored; the browser and pandas / DuckDB read this)
  index.json                                  one summary row per contract, rebuilt from the meta files
  <venue>/<id>/meta.json                      normalized fields (see REQUIRED below) + which UTC days are stored
  <venue>/<id>/raw.json                       the untouched API objects (event, market, series, ...)
  <venue>/<id>/prices.parquet                 every stored minute, one file (Snappy, about 1 byte per minute)

No trade tapes: minute prices plus the venue's volume field are all the study needs, and tapes cost storage.

venue is "polymarket" or "kalshi"; id is the Polymarket market slug or the Kalshi market ticker.

Fetching still goes by UTC day: a finished day never changes, so it is fetched once and kept; an open
market only re-fetches the days that were still in progress (meta.days records which are complete).

Price columns: t (unix seconds, ascending, unique) and p (Yes price 0-1, or null) always.
Kalshi adds bid / ask (0-1 or null), vol (contracts traded that minute) and oi (open interest).

Only public market data goes in here. Never client data.
"""
import json
import os
from datetime import datetime, timezone
from pathlib import Path

import pyarrow as pa
import pyarrow.parquet as pq

ROOT = Path(__file__).resolve().parent.parent
PUBLIC = ROOT / "public" / "data" / "contracts"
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
    """
    Write meta.json (keeping the store-managed day list) and raw.json. A contract already stored as resolved,
    with every day complete, is final and left untouched: otherwise each re-fetch rewrites fetchedAt and the
    venue's drifting fields, and sync_store.py re-uploads every contract.
    """
    missing = [k for k in REQUIRED if k not in meta]
    if missing:
        raise ValueError(f"meta for {meta.get('id')} is missing {missing}")
    d = contract_dir(meta["venue"], meta["id"])
    old = load_meta(meta["venue"], meta["id"]) or {}
    # ponytail: a settled contract is frozen once stored; delete its folder to force a refresh.
    if (old.get("status") == "resolved" and old.get("days") and all(x["complete"] for x in old["days"])
            and (d / "prices.parquet").exists()):
        return old
    merged = {**meta, "days": old.get("days", [])}
    _refresh_totals(merged)
    write_json(d / "meta.json", merged)
    write_json(d / "raw.json", raw)
    return merged


def days_to_fetch(venue: str, cid: str, start_ts: int, end_ts: int) -> list[str]:
    """Days in [start_ts, end_ts) that are not stored yet, or were stored before they were over."""
    if not (contract_dir(venue, cid) / "prices.parquet").exists():
        return days_between(start_ts, end_ts)  # nothing stored yet (or an old JSON-layout store): fetch all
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
    path = d / "prices.parquet"
    old = pq.read_table(path).to_pydict() if path.exists() else {}
    keys = ["t"] + [k for k in [*cols, *old] if k != "t"]
    keys = list(dict.fromkeys(keys))  # union of old and new columns, t first
    merged: dict[int, tuple] = {}
    for i, t in enumerate(old.get("t", [])):
        merged[int(t)] = tuple(old[k][i] if k in old else None for k in keys)
    asked = set(fetched_days)
    for i, t in enumerate(cols["t"]):
        if day_key(int(t)) in asked:  # fresh rows win
            merged[int(t)] = (int(t), *(cols[k][i] if k in cols else None for k in keys[1:]))
    ts = sorted(merged)
    if ts or not path.exists():
        # A queried but completely illiquid contract has valid evidence: zero
        # returned candles. Persist an empty, typed parquet file so readers and
        # the coverage audit can distinguish it from a fetch that never ran.
        table = pa.table({k: pa.array([merged[t][i] for t in ts], pa.int32() if k == "t" else pa.float64())
                          for i, k in enumerate(keys)})
        tmp = path.with_suffix(f".tmp{os.getpid()}")
        pq.write_table(table, tmp, compression="snappy", use_dictionary=[k for k in keys if k != "t"],
                       column_encoding={"t": "DELTA_BINARY_PACKED"})
        os.replace(tmp, path)
    days = {x["date"]: x for x in meta.get("days", [])}
    for day in fetched_days:
        on_day = [t for t in ts if day_key(t) == day]
        complete = day_start(day) + DAY <= fetched_at - SETTLE
        days[day] = {"date": day, "n": len(on_day), "first": on_day[0] if on_day else None,
                     "last": on_day[-1] if on_day else None, "complete": complete}
    meta["days"] = sorted(days.values(), key=lambda x: x["date"])
    _refresh_totals(meta)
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



if __name__ == "__main__":
    # Self-check in a temp store: an empty Kalshi window ({"t": []}) must not drop the other price columns.
    import tempfile
    PUBLIC = Path(tempfile.mkdtemp())
    base = {k: None for k in REQUIRED} | {"venue": "kalshi", "id": "TEST"}
    save_contract(base, {})
    write_minutes("kalshi", "TEST", {"t": [86400 * 2], "p": [0.5], "bid": [0.4]}, ["1970-01-03"])
    write_minutes("kalshi", "TEST", {"t": []}, ["1970-01-04"])
    got = pq.read_table(contract_dir("kalshi", "TEST") / "prices.parquet").to_pydict()
    assert got == {"t": [172800], "p": [0.5], "bid": [0.4]}, got
    assert pq.read_schema(contract_dir("kalshi", "TEST") / "prices.parquet").field("t").type == pa.int32()
    # Once stored as resolved with every day complete, a contract is not rewritten by later fetches.
    save_contract(base | {"status": "resolved"}, {})
    save_contract(base | {"status": "resolved", "title": "changed"}, {"changed": True})
    assert load_meta("kalshi", "TEST")["title"] is None
    assert read_json(contract_dir("kalshi", "TEST") / "raw.json") == {}
    print("contract_store self-check ok")
