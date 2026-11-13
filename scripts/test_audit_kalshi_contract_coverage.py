import unittest
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from audit_kalshi_contract_coverage import completeness


class CoverageAuditTests(unittest.TestCase):
    def test_requires_all_allowlisted_files_for_each_public_contract(self):
        expected = {"KXONE", "KXTWO"}
        local = {
            "KXONE": {"meta.json", "raw.json", "prices.parquet"},
            "KXTWO": {"meta.json", "raw.json"},
        }
        remote = {"KXONE": {"meta.json", "raw.json", "prices.parquet"}}
        report = completeness(expected, local, remote)
        self.assertEqual(report["local_complete"], ["KXONE"])
        self.assertEqual(report["local_missing"], {"KXTWO": ["prices.parquet"]})
        self.assertEqual(report["r2_missing"], {"KXTWO": ["meta.json", "prices.parquet", "raw.json"]})

    def test_ignores_non_allowlisted_files(self):
        report = completeness({"KXONE"}, {"KXONE": {"meta.json", "raw.json", "prices.parquet", "client.csv"}}, {"KXONE": {"meta.json", "raw.json", "prices.parquet", "secret.txt"}})
        self.assertEqual(report["local_missing"], {})
        self.assertEqual(report["r2_missing"], {})


if __name__ == "__main__":
    unittest.main()
