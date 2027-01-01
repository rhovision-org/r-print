"""Fixture protocol controls. The devnet suites exercise the native terms."""
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "harness"))
import actors  # noqa: E402


class FundingTests(unittest.TestCase):
    def setUp(self):
        for name, value in (("public", "00"), ("address", "owner"),
                            ("rcash_root_uri", "rho:id:fixture")):
            mock = patch.object(actors, name, return_value=value)
            mock.start()
            self.addCleanup(mock.stop)

    def test_existing_balance_is_not_the_deposit_delta(self):
        with patch.object(actors, "one", return_value=["owner", 1037]) as one:
            self.assertEqual(actors.fund("fixture", 37), 1037)
        term = one.call_args.args[0]
        self.assertIn("fundBrand == revBrand", term)
        self.assertIn("depositBrand == revBrand", term)
        self.assertIn("balance >= 37", term)

    def test_incomplete_or_unvalidated_reply_does_not_count(self):
        for reply in (["other", 37], ["owner", 36], ["owner", True],
                      ["owner", ("brand", 37)], (False, "deposit"), None):
            with self.subTest(reply=reply), patch.object(actors, "one", return_value=reply):
                with self.assertRaises(AssertionError):
                    actors.fund("fixture", 37)

    def test_exact_nat_account_read(self):
        for value in (0, 37):
            with patch.object(actors, "one", return_value=(True, value)):
                self.assertEqual(actors.balance("fixture"), value)
        for reply in ((True,), (True, False), (True, -1), (False, 1), (True, 1, 2)):
            with self.subTest(reply=reply), patch.object(actors, "one", return_value=reply):
                with self.assertRaises(AssertionError):
                    actors.balance("fixture")

    def test_invalid_funding_input_stops_before_deploy(self):
        with patch.object(actors, "one") as one:
            for amount in (True, 0, -1, 1.5, 100001):
                with self.assertRaises(ValueError):
                    actors.fund("fixture", amount)
            one.assert_not_called()
