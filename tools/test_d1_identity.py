"""Offline controls: refuse identity drift before creating or sending a deploy."""
import unittest
from unittest.mock import patch

from harness import deploy


class IdentityGateTest(unittest.TestCase):
    def test_wrong_or_missing_identity_never_builds_a_deploy(self):
        good = "11" * 32
        for status, shards, expected in (
            ({"networkId": "other", "shardId": "/root"}, [], good),
            ({"networkId": "fixture", "shardId": "/wrong"}, [], good),
            ({"networkId": "fixture", "shardId": "/root"}, [{"shardId": "/root", "genesisHash": "22" * 32}], good),
            ({"networkId": "fixture", "shardId": "/root"}, [], good),
            ({"networkId": "fixture", "shardId": "/root"}, [], ""),
        ):
            with self.subTest(status=status, shards=shards, expected=expected), \
                 patch.object(deploy, "NETWORK", "fixture"), \
                 patch.object(deploy, "SHARD", "/root"), \
                 patch.object(deploy, "GENESIS_HASH", expected), \
                 patch.object(deploy, "http_json", side_effect=[status, {"shards": shards}]), \
                 patch.object(deploy, "write_term") as write, \
                 patch.object(deploy, "docker_exec") as send:
                with self.assertRaises(deploy.DevnetError):
                    deploy.deploy("Nil", "synthetic")
                write.assert_not_called()
                send.assert_not_called()

    def test_explicit_genesis_is_passed_to_native_cli(self):
        good = "11" * 32
        with patch.object(deploy, "NETWORK", "fixture"), \
             patch.object(deploy, "SHARD", "/root"), \
             patch.object(deploy, "GENESIS_HASH", good), \
             patch.object(deploy, "http_json", side_effect=[
                 {"networkId": "fixture", "shardId": "/root"},
                 {"shards": [{"shardId": "/root", "genesisHash": good}]},
             ]), \
             patch.object(deploy, "write_term", return_value="/tmp/synthetic.rho"), \
             patch.object(deploy, "docker_exec") as send:
            send.return_value.stdout = "DeployId is: abcd"
            send.return_value.stderr = ""
            self.assertEqual(deploy.deploy("Nil", "synthetic", valid_after=3), "abcd")
            cmd = send.call_args.args[0]
            self.assertEqual(cmd[cmd.index("--genesis-hash") + 1], good)


if __name__ == "__main__":
    unittest.main()
