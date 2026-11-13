"""Read a redacted M Science export locally and report match-coverage categories; values are never read."""
import argparse
import collections
import csv
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
INDEX = ROOT / "public/data/contracts/match_index.json"
ALIASES = {"FB": "META", "GOOG": "GOOGL", "SQ": "XYZ"}
FILLER = {"the", "of", "and", "in", "a", "an", "for", "to", "by", "total", "consolidated", "company", "overall", "reported", "number"}
MEANING = {"domestic", "us", "international", "global", "worldwide", "americas", "america", "north", "europe", "asia", "canada", "china", "emea", "apac", "growth", "change", "yoy", "rate", "margin", "percent", "pct", "excl", "excluding", "ex", "adjusted", "organic", "net", "gross", "constant", "digital"}


def ticker(value):
    value = value.strip().upper()
    return ALIASES.get(value, value)


def tokens(value):
    words = re.sub(r"[^a-z0-9]+", " ", value.lower().replace("&", " and ").replace("u.s.", "us")).split()
    return {(w[:-1] if len(w) > 3 and w.endswith("s") and not w.endswith("ss") else w) for w in words if w not in FILLER}


def similarity(left, right):
    left, right = tokens(left), tokens(right)
    score = len(left & right) / len(left | right) if left | right else 0
    return score, bool(((left - right) | (right - left)) & MEANING)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("csv", type=Path)
    parser.add_argument("--samples", type=int, default=12)
    args = parser.parse_args()
    index = json.loads(INDEX.read_text())["rows"]
    approved = {(ticker(row["ticker"]), (row.get("metric") or "").strip().lower(), row["fiscalYear"], row["fiscalQuarter"]) for row in index if row["labelStatus"] == "APPROVED" and row.get("matchKey")}
    keys = set()
    estimate_rows = approved_estimate_rows = 0
    approved_snapshots = set()
    with args.csv.open(newline="") as source:
        for row in csv.DictReader(source):
            if "estimate" not in (row.get("METRIC_TYPE") or "").lower():
                continue
            estimate_rows += 1
            symbol, year, quarter = ticker(row.get("TICKER_SYMBOL") or ""), row.get("AF_YEAR_NUM") or "", (row.get("AF_QUARTER_NUM") or "").replace("Q", "")
            if re.fullmatch(r"[A-Z][A-Z0-9.-]*", symbol) and re.fullmatch(r"\d{4}", year) and quarter in "1234":
                key = (symbol, (row.get("METRIC_NAME") or "").strip(), int(year), int(quarter))
                keys.add(key)
                if (symbol, key[1].lower(), key[2], key[3]) in approved:
                    approved_estimate_rows += 1
                    # The app treats several export rows with the same contract
                    # and publication time as one forecast snapshot.
                    approved_snapshots.add((symbol, key[1].lower(), key[2], key[3], (row.get("LAST_MODIFIED") or "").strip()))
    counts, samples = collections.Counter(), collections.defaultdict(list)
    for symbol, metric, year, quarter in sorted(keys):
        pool = [row for row in index if ticker(row["ticker"]) == symbol and row["fiscalYear"] == year and row["fiscalQuarter"] == quarter and row.get("kalshiMetricPhrase")]
        ranked = sorted(((similarity(metric, row["kalshiMetricPhrase"]), row) for row in pool), key=lambda item: item[0][0], reverse=True)
        if (symbol, metric.lower(), year, quarter) in approved:
            category = "approved_exact"
        elif not pool:
            category = "no_event_same_ticker_period"
        elif ranked[0][0][0] >= .8 and not ranked[0][0][1] and (len(ranked) == 1 or ranked[0][0][0] - ranked[1][0][0] >= .25):
            category = "auto_eligible"
        elif ranked[0][0][0] >= .5:
            category = "review_eligible"
        else:
            category = "weak_wording"
        counts[category] += 1
        if category != "approved_exact" and len(samples[category]) < args.samples:
            best = ranked[0] if ranked else None
            samples[category].append({"ticker": symbol, "metric": metric, "period": f"{year}Q{quarter}", "event": best[1]["eventTicker"] if best else None, "phrase": best[1]["kalshiMetricPhrase"] if best else None, "score": round(best[0][0], 2) if best else None, "meaningConflict": best[0][1] if best else None})
    print(json.dumps({"estimateRows": estimate_rows, "approvedExactEstimateRows": approved_estimate_rows,
                      "approvedExactPublicationSnapshots": len(approved_snapshots),
                      "uniqueEstimateKeys": len(keys), "categories": counts, "samples": samples}, indent=2))


if __name__ == "__main__":
    main()
