"""Audit whether every currently discoverable quarterly Kalshi KPI market is complete locally and in R2.

Read-only: it never fetches prices, writes contracts, or uploads objects. The optional JSON report contains
only public Kalshi identifiers and file-presence information.
"""
import argparse
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import contract_store as cs
import sync_store
from discover_kalshi_contracts import fetch_company_aliases, quarterly_kpi_series
from fetch_kalshi_contracts import Api, plan

FILES = {"meta.json", "raw.json", "prices.parquet"}


def completeness(expected: set[str], local: dict[str, set[str]], remote: dict[str, set[str]]) -> dict:
    """Compare market IDs with allow-listed file presence; unrelated objects cannot make a contract complete."""
    def missing(store):
        return {mid: sorted(FILES - (store.get(mid, set()) & FILES)) for mid in sorted(expected) if not FILES <= (store.get(mid, set()) & FILES)}
    local_missing, r2_missing = missing(local), missing(remote)
    return {"expected": sorted(expected), "local_complete": sorted(expected - set(local_missing)), "local_missing": local_missing, "r2_missing": r2_missing}


def local_files() -> dict[str, set[str]]:
    out: dict[str, set[str]] = {}
    for meta in cs.PUBLIC.glob("kalshi/*/meta.json"):
        names = {p.name for p in meta.parent.iterdir() if p.is_file()}
        out[meta.parent.name] = names
    return out


def r2_files() -> dict[str, set[str]]:
    e = sync_store.env()
    s3 = sync_store.boto3.client("s3", endpoint_url=f"https://{e['R2_ACCOUNT_ID']}.r2.cloudflarestorage.com", aws_access_key_id=e["R2_ACCESS_KEY_ID"], aws_secret_access_key=e["R2_SECRET_ACCESS_KEY"], region_name="auto")
    out: dict[str, set[str]] = {}
    for key in sync_store.remote_files(s3, e["R2_BUCKET"]):
        p = key.split("/")
        if len(p) == 5 and p[:2] == ["contracts", "kalshi"] and p[-1] in FILES:
            out.setdefault(p[-2], set()).add(p[-1])
    return out


def discover(api: Api) -> set[str]:
    directory = list(api.pages("/series", "series", category="Financials"))
    owners = quarterly_kpi_series(directory, fetch_company_aliases())
    expected: set[str] = set()
    for ticker, series in owners.items():
        expected.update(p["market"]["ticker"] for p in plan(api, ticker, series))
    return expected


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n", 1)[0])
    ap.add_argument("--check", action="store_true", help="exit 1 when local or R2 gaps remain")
    ap.add_argument("--no-r2", action="store_true", help="audit local store only; do not read credentials or R2")
    ap.add_argument("--json", type=Path, default=cs.PUBLIC / "coverage_audit.json")
    ap.add_argument("--sleep", type=float, default=0.6)
    a = ap.parse_args()
    expected = discover(Api(a.sleep))
    remote = {} if a.no_r2 else r2_files()
    report = completeness(expected, local_files(), remote)
    report.update(generatedAt=datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), r2Checked=not a.no_r2)
    a.json.parent.mkdir(parents=True, exist_ok=True)
    a.json.write_text(json.dumps(report, indent=2) + "\n")
    gaps = len(report["local_missing"]) + (0 if a.no_r2 else len(report["r2_missing"]))
    print(f"{len(expected)} discovered markets; {len(report['local_complete'])} local complete; {len(report['local_missing'])} local gaps" + ("" if a.no_r2 else f"; {len(report['r2_missing'])} R2 gaps"))
    if a.check and gaps:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
