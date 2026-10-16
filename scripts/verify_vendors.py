"""
One-off verification pulls for the paid vendors in src/data/sources.ts.
Hits each vendor's real API with the key in .env, saves the raw response to
data/vendor_samples/ (git-ignored) as proof, and prints a short summary.

Does NOT touch sources.ts/findings.ts — review the output, then update those
by hand so `verification` stays honest.

    python scripts/verify_vendors.py            # all vendors
    python scripts/verify_vendors.py marketlens # just one

Reads keys from .env: MARKETLENS_API_KEY, POLYMARKETDATA_API_KEY,
PREDEXON_API_KEY, CONVEXLAKE_API_KEY. No key in .env -> vendor is skipped.
"""
import json
import sys
from pathlib import Path

import requests

ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / "data" / "vendor_samples"


def load_env():
    env = {}
    path = ROOT / ".env"
    if not path.exists():
        return env
    for line in path.read_text().splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        env[k.strip()] = v.strip()
    return env


ENV = load_env()


def save(name, payload):
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    out = OUT_DIR / f"{name}.json"
    out.write_text(json.dumps(payload, indent=2))
    print(f"  saved sample -> {out.relative_to(ROOT)}")


def check_marketlens():
    key = ENV.get("MARKETLENS_API_KEY")
    if not key:
        return print("marketlens: no key in .env, skipped")
    r = requests.get(
        "https://api.marketlens.trade/v1/markets",
        headers={"Authorization": f"Bearer {key}"},
        params={"q": "earnings", "take": 5},
        timeout=20,
    )
    print(f"marketlens: GET /v1/markets -> HTTP {r.status_code}")
    if r.ok:
        save("marketlens", r.json())
    else:
        print(f"  body: {r.text[:500]}")


def check_polymarketdata():
    key = ENV.get("POLYMARKETDATA_API_KEY")
    if not key:
        return print("polymarketdata: no key in .env, skipped")
    r = requests.get(
        "https://api.polymarketdata.co/v1/markets",
        headers={"X-API-Key": key},
        params={"search": "meta", "limit": 3},
        timeout=20,
    )
    print(f"polymarketdata: GET /v1/markets -> HTTP {r.status_code}")
    if r.ok:
        save("polymarketdata", r.json())
    else:
        print(f"  body: {r.text[:500]}")


def check_predexon():
    key = ENV.get("PREDEXON_API_KEY")
    if not key:
        return print("predexon: no key in .env, skipped")
    r = requests.get(
        "https://api.predexon.com/v2/kalshi/markets",
        headers={"x-api-key": key},
        params={"search": "cpi", "status": "open"},
        timeout=20,
    )
    print(f"predexon: GET /v2/kalshi/markets -> HTTP {r.status_code}")
    if r.ok:
        save("predexon-markets", r.json())
    else:
        print(f"  body: {r.text[:500]}")

    r2 = requests.get(
        "https://api.predexon.com/v2/data/ticks/quote",
        headers={"x-api-key": key},
        params={"venue": "kalshi", "limit": 20, "date": "2026-10-15"},
        timeout=20,
    )
    print(f"predexon: GET /v2/data/ticks/quote -> HTTP {r2.status_code}")
    if r2.ok:
        save("predexon-quotes", r2.json())
    else:
        print(f"  body: {r2.text[:500]}")


def check_convexlake():
    key = ENV.get("CONVEXLAKE_API_KEY")
    if not key:
        return print("convexlake: no key in .env, skipped")
    # SDK (convexlake-sdk on GitHub) isn't on PyPI; hit the REST API it wraps
    # directly instead of installing an unpublished package from a git URL.
    r = requests.get(
        "https://api.convexlake.com/info",
        headers={"x-api-key": key},
        params={"exchange": "kalshi"},
        timeout=20,
    )
    print(f"convexlake: GET /info -> HTTP {r.status_code}")
    if r.ok:
        save("convexlake", r.json())
    else:
        print(f"  body: {r.text[:500]}")


CHECKS = {
    "marketlens": check_marketlens,
    "polymarketdata": check_polymarketdata,
    "predexon": check_predexon,
    "convexlake": check_convexlake,
}


def main():
    names = sys.argv[1:] or list(CHECKS)
    for name in names:
        if name not in CHECKS:
            print(f"unknown vendor: {name}")
            continue
        CHECKS[name]()


if __name__ == "__main__":
    main()
