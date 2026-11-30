"""
Share the contract store (public/data/contracts/) through one Cloudflare R2 bucket, so everyone has the same data.

    python scripts/sync_store.py pull     # download contracts that are new or newer in the bucket
    python scripts/sync_store.py push     # upload contracts you fetched that are new or newer than the bucket's
    python scripts/sync_store.py push --dry-run
    python scripts/sync_store.py pull --venue kalshi --ticker COST HOOD   # filters only; same allow-list

Typical loop: pull, run a fetch script, push. A file is copied only when the other side lacks it or has an
older copy, so a push never overwrites a teammate's fresher fetch and nothing is ever deleted (turn on object
versioning in the bucket if you want history). index.json is not synced: it is rebuilt locally after a pull.

Only meta.json, raw.json, prices.parquet and (Kalshi only) book.json under public/data/contracts/ are ever
uploaded: public market data. book.json is the historical order book from scripts/fetch_kalshi_books.py (Predexon),
shared since 2026-11-28 so each teammate does not re-pull ~400 MB at the free plan's 1 request/second.
Client data must never go to the bucket; this script refuses any other file, and a book.json that is not a
Predexon order-book file.

Bucket layout: one folder per company, so each ticker's contracts sit together:
    contracts/<venue>/<TICKER>/<contract id>/{prices.parquet, raw.json, meta.json[, book.json]}
    e.g. contracts/polymarket/META/meta-quarterly-earnings-gaap-eps-04-29-2026-6pt62/prices.parquet
The local store has no ticker folder (public/data/contracts/<venue>/<id>/); the ticker comes from meta.json.

Credentials go in .env at the repo root (git-ignored), from Cloudflare dashboard > R2 > Manage API tokens:
    R2_ACCOUNT_ID=...
    R2_ACCESS_KEY_ID=...
    R2_SECRET_ACCESS_KEY=...
    R2_BUCKET=...
"""
import argparse
import hashlib
import json
import os
import re
import sys
from datetime import datetime, timezone
from pathlib import Path

import boto3

sys.path.insert(0, str(Path(__file__).resolve().parent))
import contract_store as cs  # noqa: E402

PREFIX = "contracts/"
SYNCED = {"meta.json", "raw.json", "prices.parquet"}  # every shared contract has all three
OPTIONAL = {"book.json"}  # Kalshi order-book history, shared when present
ALLOWED = SYNCED | OPTIONAL
VENUES = ("polymarket", "kalshi")
TICKER = re.compile(r"^[A-Z0-9][A-Z0-9.-]{0,15}$")
# Within a contract, meta.json goes last: it lists which days prices.parquet holds, so a sync cut off midway
# leaves an older meta that under-claims (those days are fetched again) instead of one claiming missing days.
ORDER = {"prices.parquet": 0, "book.json": 1, "raw.json": 2, "meta.json": 3}


def is_book(p: Path) -> bool:
    """A real order-book file from fetch_kalshi_books.py: JSON with the Predexon source and a snapshot list."""
    try:
        d = json.loads(p.read_text())
    except (OSError, ValueError):
        return False
    return isinstance(d, dict) and str(d.get("source", "")).startswith("predexon") and isinstance(d.get("snaps"), list)


def sync_order(key: str) -> tuple:
    folder, _, name = key.rpartition("/")
    return folder, ORDER.get(name, len(ORDER))


def env() -> dict:
    vals = dict(os.environ)
    f = cs.ROOT / ".env"
    if f.exists():
        for line in f.read_text().splitlines():
            k, sep, v = line.partition("=")
            if sep and not line.lstrip().startswith("#"):
                vals.setdefault(k.strip(), v.strip().strip("\"'"))
    need = ["R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_BUCKET"]
    missing = [k for k in need if not vals.get(k)]
    if missing:
        sys.exit(f"missing {', '.join(missing)} in .env (see the top of scripts/sync_store.py)")
    return vals


def local_files() -> dict:
    """Complete public contract triplets eligible for the shared bucket.

    A metadata-only discovery record is useful locally, but publishing it would
    make a bucket reader believe the contract is available even though it has
    no price evidence.  Require all three allow-listed files atomically.
    """
    out = {}
    for meta in cs.PUBLIC.glob("*/*/meta.json"):
        venue, cid = meta.parts[-3], meta.parts[-2]
        if venue not in VENUES or not meta.is_file() or meta.resolve() != meta:
            continue
        ticker = (json.loads(meta.read_text()).get("ticker") or "").upper()
        if not TICKER.match(ticker):
            print(f"skip {venue}/{cid} (meta.json has no usable ticker: {ticker!r})")
            continue
        book = meta.parent / "book.json"
        has_book = venue == "kalshi" and book.is_file() and book.resolve() == book and is_book(book)
        if venue == "kalshi" and book.exists() and not has_book:
            print(f"skip {venue}/{cid}/book.json (not a Predexon order-book file)")
        # Price evidence is either the minute prices or the order book. A Kalshi market with a book but no
        # stored minutes (meta says nPoints 0) is still shared, so teammates get its book.
        paths = {name: meta.parent / name for name in SYNCED if name != "prices.parquet" or (meta.parent / name).exists() or not has_book}
        if not all(path.is_file() and path.resolve() == path for path in paths.values()):
            continue
        for name, path in paths.items():
            out[f"{PREFIX}{venue}/{ticker}/{cid}/{name}"] = path
        if has_book:
            out[f"{PREFIX}{venue}/{ticker}/{cid}/book.json"] = book
    return out


def remote_files(s3, bucket) -> dict:
    out = {}
    for page in s3.get_paginator("list_objects_v2").paginate(Bucket=bucket, Prefix=PREFIX):
        for o in page.get("Contents", []):
            out[o["Key"]] = (o["ETag"].strip('"'), o["LastModified"])
    return out


def md5(p: Path) -> str:
    return hashlib.md5(p.read_bytes()).hexdigest()


def mtime(p: Path) -> datetime:
    return datetime.fromtimestamp(p.stat().st_mtime, timezone.utc)


def main():
    ap = argparse.ArgumentParser(description="Push / pull the contract store to the team's R2 bucket.")
    ap.add_argument("direction", choices=["push", "pull"])
    ap.add_argument("--dry-run", action="store_true", help="list what would be copied, copy nothing")
    ap.add_argument("--venue", choices=VENUES, help="only this venue (a filter; never widens what is allowed)")
    ap.add_argument("--ticker", nargs="+", metavar="T", help="only these tickers (a filter; never widens what is allowed)")
    args = ap.parse_args()
    tickers = {t.upper() for t in args.ticker} if args.ticker else None
    if tickers and not all(TICKER.match(t) for t in tickers):
        sys.exit("bad --ticker value")
    e = env()
    s3 = boto3.client("s3", endpoint_url=f"https://{e['R2_ACCOUNT_ID']}.r2.cloudflarestorage.com",
                      aws_access_key_id=e["R2_ACCESS_KEY_ID"], aws_secret_access_key=e["R2_SECRET_ACCESS_KEY"],
                      region_name="auto")
    bucket = e["R2_BUCKET"]
    local, remote = local_files(), remote_files(s3, bucket)
    if args.venue:
        want = f"{PREFIX}{args.venue}/"
        local = {k: v for k, v in local.items() if k.startswith(want)}
        remote = {k: v for k, v in remote.items() if k.startswith(want)}
    if tickers:
        def keep(k):
            parts = k[len(PREFIX):].split("/")
            return len(parts) > 1 and parts[1] in tickers
        local = {k: v for k, v in local.items() if keep(k)}
        remote = {k: v for k, v in remote.items() if keep(k)}
    n = 0
    if args.direction == "push":
        for key, p in sorted(local.items(), key=lambda kv: sync_order(kv[0])):
            r = remote.get(key)
            if r and (r[0] == md5(p) or r[1] >= mtime(p)):
                continue  # same file, or the bucket's copy is newer
            n += 1
            print(f"push {key}")
            if not args.dry_run:
                s3.put_object(Bucket=bucket, Key=key, Body=p.read_bytes())  # single part, so ETag stays the MD5
    else:
        for key, (etag, modified) in sorted(remote.items(), key=lambda kv: sync_order(kv[0])):
            parts = key[len(PREFIX):].split("/")
            if (len(parts) != 4 or parts[0] not in VENUES or not TICKER.match(parts[1]) or not parts[2]
                    or parts[2].startswith(".") or parts[3] not in ALLOWED or (parts[3] == "book.json" and parts[0] != "kalshi")):
                print(f"skip {key} (not contracts/<venue>/<TICKER>/<id>/<file>)")
                continue
            venue, _, cid, name = parts
            p = cs.contract_dir(venue, cid) / name
            if p.exists() and (md5(p) == etag or mtime(p) >= modified):
                continue  # same file, or your copy is newer
            n += 1
            print(f"pull {key}")
            if not args.dry_run:
                p.parent.mkdir(parents=True, exist_ok=True)
                tmp = p.with_suffix(p.suffix + ".part")
                s3.download_file(bucket, key, str(tmp))
                os.replace(tmp, p)
        if n and not args.dry_run:
            print(f"index.json: {len(cs.rebuild_index())} contracts")
    print(f"{n} file(s) {'would be ' if args.dry_run else ''}{args.direction}ed")


if __name__ == "__main__":
    main()
