"""Self-check for the synthetic raw MScience export generator.

Run: python scripts/make_demo_mscience_file.check.py
"""
import csv
import subprocess
import sys
import tempfile
from pathlib import Path


ROOT = Path(__file__).resolve().parent.parent
REQUIRED = {
    "METRIC_VALUE", "LAST_MODIFIED", "AF_METRIC_UNIT", "AF_YEAR_NUM",
    "AF_QUARTER_NUM", "TICKER_SYMBOL", "METRIC_NAME", "METRIC_TYPE", "PERIOD",
}


def main():
    with tempfile.TemporaryDirectory() as tmp:
        subprocess.run([sys.executable, "scripts/make_demo_mscience_file.py", "--out-dir", tmp], cwd=ROOT, check=True, capture_output=True, text=True)
        with (Path(tmp) / "demo_mscience.csv").open(newline="") as f:
            rows = list(csv.DictReader(f))
        assert rows, "the demo export has no rows"
        assert REQUIRED <= set(rows[0]), "demo export is not in the raw MScience shape"
        assert "match_key" not in rows[0], "raw demo export must not require match_key"
        assert {"Estimate", "Consensus", "Reported"} <= {r["METRIC_TYPE"] for r in rows}, "demo export must exercise all value types"
        assert all(r["TICKER_SYMBOL"] and r["METRIC_NAME"] for r in rows), "key components must be present"
    print("make_demo_mscience_file.check: ok")


if __name__ == "__main__":
    main()
