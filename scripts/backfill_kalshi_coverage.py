"""Resumably fetch price history for public Kalshi markets identified by the coverage audit.

The audit is the source of truth: this runner only invokes the existing public
Kalshi fetcher for event ladders that are missing one or more required local
files.  It never reads an M Science file, and it never pushes anything to R2.
Run it repeatedly; the underlying fetcher stores completed UTC days and skips
them on the next run.
"""
import argparse
import json
import subprocess
import sys
from collections import defaultdict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import contract_store as cs


def approved_events() -> set[str]:
    """Reviewed M Science join targets, used to make the app usable first."""
    index = json.loads((cs.PUBLIC / "match_index.json").read_text())
    return {str(row["eventTicker"]) for row in index.get("rows", [])
            if row.get("labelStatus") == "APPROVED" and row.get("matchKey")}


def load_groups(audit: Path, only_approved: bool) -> list[tuple[str, list[str], list[str]]]:
    report = json.loads(audit.read_text())
    missing_ids = set(report["local_missing"])
    groups: dict[str, dict[str, set[str]]] = defaultdict(lambda: {"series": set(), "events": set()})
    unresolved = []
    approved = approved_events() if only_approved else None
    for market_id in sorted(missing_ids):
        meta_path = cs.PUBLIC / "kalshi" / market_id / "meta.json"
        try:
            meta = json.loads(meta_path.read_text())
            required = {"meta.json", "raw.json", "prices.parquet"}
            if required <= {path.name for path in meta_path.parent.iterdir() if path.is_file()}:
                continue  # a previous resumable batch already completed it
            if approved is not None and meta.get("eventId") not in approved:
                continue
            ticker = str(meta["ticker"]).upper()
            groups[ticker]["series"].add(str(meta["series"]))
            groups[ticker]["events"].add(str(meta["eventId"]))
        except (OSError, KeyError, TypeError, json.JSONDecodeError):
            unresolved.append(market_id)
    if unresolved:
        raise SystemExit(f"{len(unresolved)} audit market(s) lack public metadata; re-run discovery first")
    return [(ticker, sorted(v["series"]), sorted(v["events"])) for ticker, v in sorted(groups.items())]


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n", 1)[0])
    ap.add_argument("--audit", type=Path, default=cs.PUBLIC / "coverage_audit.json")
    ap.add_argument("--max-tickers", type=int, help="process only the first N ticker groups (for a resumable batch)")
    ap.add_argument("--approved-only", action="store_true", help="backfill only human-approved M Science/Kalshi event mappings first")
    ap.add_argument("--sleep", type=float, default=0.6, help="minimum seconds between public Kalshi requests")
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()
    groups = load_groups(args.audit, args.approved_only)
    if args.max_tickers:
        groups = groups[: args.max_tickers]
    events = sum(len(event_list) for _, _, event_list in groups)
    print(f"{len(groups)} ticker groups; {events} missing public event ladders")
    for i, (ticker, series, event_list) in enumerate(groups, 1):
        command = [sys.executable, str(Path(__file__).with_name("fetch_kalshi_contracts.py")), "--ticker", ticker,
                   "--series", *series, "--event", *event_list, "--sleep", str(args.sleep)]
        print(f"[{i}/{len(groups)}] {ticker}: {len(event_list)} event ladders", flush=True)
        if args.dry_run:
            continue
        completed = subprocess.run(command, check=False)
        if completed.returncode:
            print(f"{ticker}: fetcher exited {completed.returncode}; continuing (the next run resumes)", flush=True)


if __name__ == "__main__":
    main()
