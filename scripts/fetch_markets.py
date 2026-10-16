"""
Pull every Polymarket earnings market (open + resolved) into
public/data/markets.json for the site's "Earnings markets" tab, plus a Parquet
copy in data/markets.parquet for analysis. Both paths are git-ignored.

    pip install -r scripts/requirements.txt
    python scripts/fetch_markets.py

Free public API, no account. Takes ~1 minute (metadata only; for 1-min prices
and trades per market, see scripts/pull_samples.py).
"""
import json
import re
import sys
import time
from pathlib import Path

import requests

ROOT = Path(__file__).resolve().parent.parent
OUT_JSON = ROOT / "public" / "data" / "markets.json"
OUT_PARQUET = ROOT / "data" / "markets.parquet"

GAMMA = "https://gamma-api.polymarket.com"
EARNINGS_TAG = 1013
PAGE = 100

S = requests.Session()


def get(url, **params):
    for attempt in range(6):
        r = S.get(url, params=params, timeout=30)
        if r.status_code == 429 or r.status_code >= 500:
            time.sleep(2 ** attempt)
            continue
        r.raise_for_status()
        return r.json()
    raise RuntimeError(f"gave up after retries: {url} {params}")


NEW = re.compile(r"^([a-z0-9.]+)-quarterly-earnings-(gaap|nongaap)-eps-(\d{2})-(\d{2})-(\d{4})-(neg)?([\dpt]+)$")
NEW_ISO = re.compile(r"^([a-z0-9.]+)-quarterly-earnings-(gaap|nongaap)-eps-(\d{4})-(\d{2})-(\d{2})-(neg)?([\dpt]+)$")
OLD = re.compile(r"^will-([a-z0-9.]+)-beat-earnings-estimate-(\d{4}-\d{2}-\d{2})-(neg)?([\dpt]+)$")


def eps(neg, s):
    v = float(s.replace("pt", "."))
    return -v if neg else v


def parse_slug(slug):
    """Mirror of parseSlug() in src/lib/markets.ts. Keep the two in sync."""
    if m := NEW.match(slug):
        return m[1].upper(), "GAAP" if m[2] == "gaap" else "non-GAAP", f"{m[5]}-{m[3]}-{m[4]}", eps(m[6], m[7])
    if m := NEW_ISO.match(slug):
        return m[1].upper(), "GAAP" if m[2] == "gaap" else "non-GAAP", f"{m[3]}-{m[4]}-{m[5]}", eps(m[6], m[7])
    if m := OLD.match(slug):
        return m[1].upper(), "unknown", m[2], eps(m[3], m[4])
    return None


def as_list(v):
    return json.loads(v) if isinstance(v, str) else (v or [])


def fetch(closed):
    events, offset = [], 0
    while True:
        page = get(f"{GAMMA}/events", tag_id=EARNINGS_TAG, closed=str(closed).lower(),
                   limit=PAGE, offset=offset, order="endDate", ascending="true")
        if not page:
            break
        events += page
        offset += PAGE
        print(f"  {'closed' if closed else 'open'}: {len(events)} events", end="\r", file=sys.stderr)
    print(file=sys.stderr)
    return events


def main():
    rows, skipped = [], []
    for closed in (True, False):
        for ev in fetch(closed):
            for m in ev.get("markets", []):
                slug = m.get("slug") or ev.get("slug")
                parsed = parse_slug(slug)
                if not parsed:
                    skipped.append(slug)  # non-EPS items that share the tag
                    continue
                ticker, eps_type, date, consensus = parsed
                prices = [float(p) for p in as_list(m.get("outcomePrices"))] or [None, None]
                tokens = as_list(m.get("clobTokenIds"))
                is_closed = bool(m.get("closed"))
                resolved = is_closed and prices[0] in (0.0, 1.0)
                rows.append({
                    "slug": slug,
                    "ticker": ticker,
                    "title": m.get("question") or ev.get("title"),
                    "reportDate": date,
                    "consensusEps": consensus,
                    "epsType": eps_type,
                    "volume": float(m.get("volume") or 0),
                    "resolved": resolved,
                    "beat": (prices[0] == 1.0) if resolved else None,
                    "lastPrice": None if resolved else prices[0],
                    "createdAt": m.get("createdAt"),
                    "conditionId": m.get("conditionId"),
                    "yesToken": tokens[0] if tokens else None,
                })

    # de-dupe (an event can show up in both passes while it is closing)
    rows = list({r["slug"]: r for r in rows}.values())
    rows.sort(key=lambda r: r["reportDate"])

    OUT_JSON.parent.mkdir(parents=True, exist_ok=True)
    OUT_JSON.write_text(json.dumps(rows))
    print(f"wrote {len(rows)} markets -> {OUT_JSON.relative_to(ROOT)}")
    print(f"skipped {len(skipped)} non-EPS items under the Earnings tag")

    try:
        import pandas as pd
        OUT_PARQUET.parent.mkdir(parents=True, exist_ok=True)
        pd.DataFrame(rows).to_parquet(OUT_PARQUET)
        print(f"wrote {OUT_PARQUET.relative_to(ROOT)}")
    except ImportError:
        print("pandas/pyarrow not installed; skipped Parquet copy")


if __name__ == "__main__":
    main()
