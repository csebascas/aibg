"""
Share the contract store (public/data/contracts/) through one Cloudflare R2 bucket, so everyone has the same data.

    python scripts/sync_store.py pull     # download contracts that are new or newer in the bucket
    python scripts/sync_store.py push     # upload contracts you fetched that are new or newer than the bucket's
    python scripts/sync_store.py push --dry-run

Typical loop: pull, run a fetch script, push. A file is copied only when the other side lacks it or has an
older copy, so a push never overwrites a teammate's fresher fetch and nothing is ever deleted (turn on object
versioning in the bucket if you want history). index.json is not synced: it is rebuilt locally after a pull.

Only meta.json, raw.json and prices.parquet under public/data/contracts/ are ever uploaded: public market data.
Client data must never go to the bucket; this script refuses any other file.

Credentials go in .env at the repo root (git-ignored), from Cloudflare dashboard > R2 > Manage API tokens:
    R2_ACCOUNT_ID=...
    R2_ACCESS_KEY_ID=...
    R2_SECRET_ACCESS_KEY=...
    R2_BUCKET=...
"""
import argparse
import hashlib
import os
import sys
from datetime import datetime, timezone
from pathlib import Path

import boto3

sys.path.insert(0, str(Path(__file__).resolve().parent))
import contract_store as cs  # noqa: E402

PREFIX = "contracts/"
SYNCED = {"meta.json", "raw.json", "prices.parquet"}
# Within a contract, meta.json goes last: it lists which days prices.parquet holds, so a sync cut off midway
# leaves an older meta that under-claims (those days are fetched again) instead of one claiming missing days.
ORDER = {"prices.parquet": 0, "raw.json": 1, "meta.json": 2}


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
    """published key -> path, for every <venue>/<id>/<synced file> in the store."""
    out = {}
    for p in cs.PUBLIC.glob("*/*/*"):
        if p.name in SYNCED and p.parts[-3] in ("polymarket", "kalshi"):
            out[PREFIX + p.relative_to(cs.PUBLIC).as_posix()] = p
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
    args = ap.parse_args()
    e = env()
    s3 = boto3.client("s3", endpoint_url=f"https://{e['R2_ACCOUNT_ID']}.r2.cloudflarestorage.com",
                      aws_access_key_id=e["R2_ACCESS_KEY_ID"], aws_secret_access_key=e["R2_SECRET_ACCESS_KEY"],
                      region_name="auto")
    bucket = e["R2_BUCKET"]
    local, remote = local_files(), remote_files(s3, bucket)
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
            rel = key[len(PREFIX):]
            parts = rel.split("/")
            if len(parts) != 3 or parts[0] not in ("polymarket", "kalshi") or parts[2] not in SYNCED or parts[1].startswith("."):
                print(f"skip {key} (not a contract store file)")
                continue
            p = cs.PUBLIC / rel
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
