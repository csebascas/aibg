"""Regression audit for the M Science / Kalshi contract-quarter baseline.

The PM-reviewed sheet defines 75 intended contract-quarters.  This script
contains only public Kalshi event identifiers (never M Science values) and
checks that each has a reviewed mapping in the client index.  It also writes a
small public status file the website can display alongside a scoring run.
"""
from __future__ import annotations

import argparse
import json
from datetime import datetime, timezone
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
INDEX = ROOT / "public/data/contracts/match_index.json"
DEFAULT_OUTPUT = ROOT / "public/data/contracts/mscience_baseline_audit.json"

# One entry per PM-sheet row.  Inner lists are legitimate aliases for the same
# contract-quarter, not extra expected coverage.  Keep this list explicit: a
# fuzzy ticker/metric rule must never silently lower this audit's denominator.
BASELINE = [
    ["KXAAL-26OCTPLF"], ["KXABNB-26AUGNEB"], ["KXABNB-26APRNEB"],
    ["KXCHWY-26SEPACTIVECUST"], ["KXCMG-26JULCOMP"],
    ["KXCOINBASE-26JULVOL"], ["KXCOINBASE-26MAYVOL"],
    ["KXCBVOLUME-26-Q4"], ["KXCBVOLUME-Q3-25"], ["KXCBVOLUME-Q2-25"],
    ["KXCBVOLUME-Q1-25"], ["KXCBVOLUME-Q4-24"], ["CBVOLUME-Q3-24"],
    ["CBVOLUME-Q2-24"], ["CBVOLUME-Q1-24", "CBVOLUME-24-Q1"],
    ["KXCVNA-26JULSALES"], ["KXCVNA-26APRSALES"],
    ["KXDASH-26AUGORDERS"], ["KXDASHORDERS-26JUL"], ["KXDASHORDERS-26Q4"],
    ["KXDG-26AUGSSSG"], ["KXDKS-26AUGCOMP"], ["KXDPZ-26OCTSSSG"],
    ["KXDPZ-26JULSSSG"], ["KXEBAY-26JULGMV"], ["KXHOOD-26JULFUNDED"],
    ["KXKR-26SEPIDSALES"], ["KXLOW-26AUGCOMP"], ["KXLYFT-26AUGRIDES"],
    ["KXLYFT-26MAYRIDES"], ["KXMTCH-26AUGPAYERS"], ["KXMTCH-26MAYPAYERS"],
    ["KXMATCHPAYERS-26Q4"], ["KXMTN-26JUNSKIER"],
    ["NETFLIXSUBS-24-Q4"], ["NETFLIXSUBS-24-Q3"], ["NETFLIXSUBS-24-Q2"],
    ["NETFLIXSUBS-24-Q1"], ["KXNYTSUBS-25-Q3"], ["KXNYTSUBS-25-Q2"],
    ["KXNYTSUBS-25-Q1"], ["KXNYTSUBS-24-Q4"], ["NYTSUBS-24-Q3"],
    ["NYTSUBS-24-Q2"], ["NYTSUBS-24-Q1"], ["KXPLNT-26MAYMEM"],
    ["KXSHOP-26AUGGMV"], ["KXSPOT-26OCTPREMSUBS"],
    ["KXSPOTIFYSUBS-25-Q3"], ["KXSPOTIFYSUBS-25-Q2"],
    ["KXSPOTIFYSUBS-25-Q1"], ["KXSPOTIFYSUBS-24-Q4"],
    ["SPOTIFYSUBS-24-Q3"], ["SPOTIFYSUBS-24-Q2"], ["SPOTIFYSUBS-24-Q1"],
    ["KXTGT-26AUGTXCHG"], ["KXTGT-26MAYTRAN"], ["KXTOST-26AUGLOC"],
    ["KXTSLA-26OCTDELIV"], ["KXTSLA-26JULDELIV"], ["KXTESLA-26-Q1"],
    ["KXTESLA-25-Q4"], ["KXTESLA-25-Q3"], ["KXTESLA-25-Q2"],
    ["KXTESLA-25-Q1"], ["TESLA-24-Q4"], ["TESLA-24-Q3"],
    ["TESLA-24-Q2"], ["TESLA-24-Q1"], ["KXULTA-26AUGTXGRW"],
    ["KXULTA-26JUNTXGRW"], ["KXWEN-26AUGUSCOMP"], ["KXWING-26JULDOMCOMP"],
    ["KXWSM-26AUGCOMP"], ["KXYUM-26AUGTBSSS"],
]


def audit(index_rows: list[dict]) -> dict:
    approved = {r["eventTicker"]: r for r in index_rows if r.get("labelStatus") == "APPROVED"}
    rows, missing = [], []
    for aliases in BASELINE:
        found = next((approved[e] for e in aliases if e in approved), None)
        if not found:
            missing.append(aliases)
            rows.append({"expectedEventTickers": aliases, "status": "MISSING"})
            continue
        settled = found.get("settlementValue") is not None
        rows.append({
            "expectedEventTickers": aliases,
            "eventTicker": found["eventTicker"],
            "ticker": found.get("ticker"),
            "metric": found.get("metric"),
            "fiscalYear": found.get("fiscalYear"),
            "fiscalQuarter": found.get("fiscalQuarter"),
            "hasReportedOutcome": settled,
            "status": "APPROVED",
        })
    return {
        "schemaVersion": 1,
        "generatedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "source": "PM-reviewed 75-row M Science/Kalshi baseline",
        "expectedContractQuarters": len(BASELINE),
        "approvedMappings": len(BASELINE) - len(missing),
        "missingMappings": missing,
        "withReportedOutcome": sum(r.get("hasReportedOutcome", False) for r in rows),
        "withoutReportedOutcome": sum(r.get("status") == "APPROVED" and not r.get("hasReportedOutcome", False) for r in rows),
        "rows": rows,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT)
    parser.add_argument("--check", action="store_true", help="exit nonzero if any PM-reviewed mapping is missing")
    args = parser.parse_args()
    index = json.loads(INDEX.read_text())["rows"]
    report = audit(index)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    public = (ROOT / "public").resolve()
    if args.output.resolve().is_relative_to(public):
        report_for_disk = {k: report[k] for k in ("approvedMappings", "expectedContractQuarters")}
    else:
        report_for_disk = report
    args.output.write_text(json.dumps(report_for_disk, indent=2) + "\n")
    print(f"{report['approvedMappings']}/{report['expectedContractQuarters']} PM-reviewed contract-quarters approved; {report['withReportedOutcome']} have reported outcomes; {report['withoutReportedOutcome']} do not")
    if args.check and report["missingMappings"]:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
