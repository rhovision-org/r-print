#!/usr/bin/env python3
"""Exercise the red-team ledger checker through Make, without a node.

The generated result below is synthetic test input, never deployment evidence.
"""
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

import yaml

ROOT = Path(__file__).resolve().parent.parent


class RedTeamCheckerTest(unittest.TestCase):
    def test_interpreter_and_result_classification(self):
        with tempfile.TemporaryDirectory() as directory:
            fixture = Path(directory)
            for name in ("Makefile", "tools/check_redteam_results.py",
                         "spec/audit/redteam.yaml", "spec/audit/findings.yaml"):
                target = fixture / name
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(ROOT / name, target)

            def check():
                return subprocess.run(
                    ["make", "check-redteam-results", f"PY={sys.executable}"],
                    cwd=fixture, capture_output=True, text=True, check=False,
                )

            missing = check()
            self.assertNotEqual(missing.returncode, 0)
            self.assertIn("missing deployments/redteam-results.json", missing.stderr)
            self.assertNotIn("ModuleNotFoundError", missing.stderr)

            ledger = yaml.safe_load((fixture / "spec/audit/redteam.yaml").read_text())
            results = fixture / "deployments/redteam-results.json"
            results.parent.mkdir()
            payload = {"pass": True, "results": [
                {"id": row["id"], "classification": row["classification"]}
                for row in ledger["results"]
            ]}
            results.write_text(json.dumps(payload))
            valid = check()
            self.assertEqual(valid.returncode, 0, valid.stderr)
            self.assertIn("check-redteam-results:", valid.stdout)

            payload["pass"] = False
            results.write_text(json.dumps(payload))
            invalid = check()
            self.assertNotEqual(invalid.returncode, 0)
            self.assertIn("recorded red-team run did not pass", invalid.stderr)


if __name__ == "__main__":
    unittest.main()
