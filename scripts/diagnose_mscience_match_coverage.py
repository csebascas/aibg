"""Trace local M Science match coverage without reading or printing metric values.

Reads only ticker, metric name, fiscal period, unit, source timestamps, and
metric type from a redacted export.  It reports where an exact human-approved
Kalshi mapping stops being usable: source duplicate, before listing, after
the event's report date, or missing public event metadata.
"""
import argparse
import collections
import csv
import json
import re
from datetime import datetime, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

from audit_mscience_baseline import BASELINE

ROOT = Path(__file__).resolve().parent.parent
STORE = ROOT / "public/data/contracts"
ET = ZoneInfo("America/New_York")
ALIASES = {"FB": "META", "GOOG": "GOOGL", "SQ": "XYZ"}


def ticker(value: str) -> str:
    value = value.strip().upper()
    return ALIASES.get(value, value)


def source_ts(row: dict[str, str]) -> int | None:
    """Same date/time convention as the browser ingestion path, but no value field."""
    raw, start = (row.get("LAST_MODIFIED") or "").strip(), (row.get("START_DATE") or "").strip()
    date = None
    for fmt in ("%m/%d/%y", "%m/%d/%Y", "%Y-%m-%d"):
        try:
            date = datetime.strptime(start, fmt).date()
            break
        except ValueError:
            pass
    if not date:
        return None
    # The source frequently writes mm:ss.s and relies on START_DATE for the date.
    m = re.fullmatch(r"(\d{1,2}):(\d{2})(?:\.\d+)?", raw)
    if m:
        hour, minute, second = 0, int(m[1]), int(m[2])
    else:
        m = re.fullmatch(r"(\d{1,2}):(\d{2}):(\d{2})(?:\.\d+)?", raw)
        if not m:
            return None
        hour, minute, second = map(int, m.groups())
    try:
        return int(datetime(date.year, date.month, date.day, hour, minute, second, tzinfo=ET).timestamp())
    except ValueError:
        return None


def event_open_ts(event: dict) -> int | None:
    values = []
    for market in event.get("marketTickers", []):
        path = STORE / "kalshi" / market / "meta.json"
        try:
            iso = json.loads(path.read_text()).get("openTime")
            if iso:
                values.append(int(datetime.fromisoformat(iso.replace("Z", "+00:00")).timestamp()))
        except (OSError, ValueError, json.JSONDecodeError):
            continue
    return min(values) if values else None


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n", 1)[0])
    ap.add_argument("csv", type=Path)
    ap.add_argument("--samples", type=int, default=8)
    ap.add_argument("--output", type=Path, help="optional JSON report path; contains no metric values")
    args = ap.parse_args()
    index = json.loads((STORE / "match_index.json").read_text())["rows"]
    approved = {(ticker(str(e["ticker"])), str(e.get("metric") or "").strip().lower(), e["fiscalYear"], e["fiscalQuarter"]): e
                for e in index if e.get("labelStatus") == "APPROVED" and e.get("matchKey")}
    snapshots: dict[tuple, tuple[int | None, dict, tuple]] = {}
    reported_keys = set()
    raw_exact = 0
    with args.csv.open(newline="") as handle:
        for row in csv.DictReader(handle):
            kind = (row.get("METRIC_TYPE") or "").lower()
            symbol, year, quarter = ticker(row.get("TICKER_SYMBOL") or ""), row.get("AF_YEAR_NUM") or "", (row.get("AF_QUARTER_NUM") or "").replace("Q", "")
            if not (re.fullmatch(r"[A-Z][A-Z0-9.-]*", symbol) and re.fullmatch(r"\d{4}", year) and quarter in "1234"):
                continue
            key = (symbol, (row.get("METRIC_NAME") or "").strip().lower(), int(year), int(quarter))
            if kind in {"reported", "actual"}:
                reported_keys.add(key)
            if "estimate" not in kind:
                continue
            event = approved.get(key)
            if not event:
                continue
            raw_exact += 1
            ts = source_ts(row)
            # The browser retains one source row per contract and publication time.
            snapshots[(key, ts)] = (ts, event, key)

    counts = collections.Counter()
    events_by_bucket: dict[str, set[str]] = collections.defaultdict(set)
    samples: dict[str, list[dict]] = collections.defaultdict(list)
    for (_, _), (ts, event, key) in snapshots.items():
        opened, report = event_open_ts(event), event.get("reportTs")
        if ts is None:
            bucket = "bad_source_timestamp"
        elif opened is None:
            bucket = "missing_listing_timestamp"
        elif ts < opened:
            bucket = "before_kalshi_listing"
        elif report is None:
            bucket = "missing_report_timestamp"
        elif ts >= int(report):
            bucket = "on_or_after_report"
        else:
            bucket = "candidate_before_price_check"
        if bucket == "candidate_before_price_check":
            bucket = "candidate_with_reported_value" if key in reported_keys else "candidate_without_reported_value"
        counts[bucket] += 1
        events_by_bucket[bucket].add(event["eventTicker"])
        if len(samples[bucket]) < args.samples:
            samples[bucket].append({"event": event["eventTicker"], "key": event["matchKey"], "estimateTs": ts,
                                    "openTs": opened, "reportTs": report})
    approved_by_event = {e["eventTicker"]: e for e in approved.values()}
    baseline_rows = []
    for aliases in BASELINE:
        event = next((approved_by_event[a] for a in aliases if a in approved_by_event), None)
        if not event:
            baseline_rows.append({"expected": aliases, "event": None, "buckets": ["missing_mapping"]})
            continue
        buckets = sorted(bucket for bucket, events in events_by_bucket.items() if event["eventTicker"] in events)
        baseline_rows.append({"expected": aliases, "event": event["eventTicker"], "buckets": buckets or ["no_exact_source_row"]})
    baseline_summary = collections.Counter(bucket for row in baseline_rows for bucket in row["buckets"])
    report = {"rawExactEstimateRows": raw_exact, "distinctApprovedPublicationSnapshots": len(snapshots),
                      "classification": counts, "distinctEventsByClassification": {k: len(v) for k, v in events_by_bucket.items()},
                      "pmBaseline": {"contractQuarters": len(baseline_rows), "byStatus": baseline_summary,
                                     "notYetCandidate": [r for r in baseline_rows if "candidate_with_reported_value" not in r["buckets"]]},
                      "samples": samples}
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(json.dumps(report, indent=2) + "\n")
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
