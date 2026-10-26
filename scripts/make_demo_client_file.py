"""
Make a FAKE client-style file so you can try the Client correlation tab without
real client data. Every number is invented (random noise loosely tied to the
real outcome); only the tickers/dates come from the public markets.json.

    python scripts/make_demo_client_file.py            # -> ~/client-data/demo_client.csv
    python scripts/make_demo_client_file.py --n 80 --tsv

Writes OUTSIDE the repo on purpose. Run from the repo root.
"""
import argparse
import csv
import json
import random
import sys
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MARKETS = ROOT / "public" / "data" / "markets.json"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--n", type=int, default=60)
    ap.add_argument("--tsv", action="store_true")
    ap.add_argument("--out", default=str(Path.home() / "client-data" / ("demo_client.tsv" if "--tsv" in sys.argv else "demo_client.csv")))
    args = ap.parse_args()

    if not MARKETS.exists():
        sys.exit("run python scripts/fetch_markets.py first")
    rows = [m for m in json.loads(MARKETS.read_text()) if m["resolved"] and m["beat"] is not None]
    priors_path = ROOT / "public" / "data" / "priors.json"
    if priors_path.exists():  # only use markets that have a pre-report price, so the tab has something to test
        priors = json.loads(priors_path.read_text())
        rows = [m for m in rows if (priors.get(m["slug"]) or {}).get("24") is not None] or rows
    random.seed(1)
    random.shuffle(rows)
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    delim = "\t" if args.tsv else ","
    with out.open("w", newline="") as f:
        w = csv.writer(f, delimiter=delim)
        w.writerow(["METRIC_VALUE", "END_DATE", "TICKER_SYMBOL", "METRIC_NAME", "METRIC_TYPE", "PERIOD", "ENTITY_NAME"])
        for m in rows[: args.n]:
            d = datetime.strptime(m["reportDate"], "%Y-%m-%d")
            # fake "client forecast": weakly tied to the real outcome, plus noise
            value = round(random.gauss(0.2 if m["beat"] else -0.2, 1.0), 3)
            w.writerow([value, f"{d.month}/{d.day}/{d:%y}", m["ticker"], "Demo Metric", "Estimate", "fiscal_quarter", "DEMO"])
    print(f"wrote {min(args.n, len(rows))} FAKE rows -> {out}")


if __name__ == "__main__":
    main()
