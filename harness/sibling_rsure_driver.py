#!/usr/bin/env python3
"""Create real r-sure policies and Tier-0 escrows for the sibling fixture.

Run from the r-sure checkout with its harness on `sys.path`. Prints one
`SIBLING_RESULT <json>` line. The r-print orchestrator runs this in a subprocess so
the two harnesses never share module names.
"""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path

HERE = Path(__file__).resolve()
SIBLINGS = Path(os.environ.get("RPRINT_SIBLINGS_DIR", HERE.parents[2]))
RSure = SIBLINGS / "RSure"
sys.path.insert(0, str(RSure / "harness"))

import actors  # noqa: E402
import placement_fixture as F  # noqa: E402
from placement_fixture import bound  # noqa: E402


def escrow_fixture() -> dict:
    """Create one funded and one open escrow insured to the publication treasury."""
    actors.ensure_vault("business")
    insured = actors.ensure_account("business")
    actors.ensure_vault("deployer")
    actors.ensure_account("deployer")
    actors.ensure_funds("deployer", 5_000)
    book = actors.resolve("component:escrow-book")
    now = actors.block_height()

    def create(target: int) -> tuple[str, str]:
        req = {"insured": insured, "assetId": "REV", "target": target,
               "expiryHeight": now + 10_000, "premium": 0,
               "evidencePolicy": "optional"}
        reply = actors.invoke(book, "create", f"*dId, {F._rl(req)}", key="deployer")
        if not (isinstance(reply, tuple) and reply and reply[0] is True):
            raise SystemExit(f"sibling_rsure: escrow create failed: {reply!r}")
        return reply[1], reply[2]

    escrow_id, escrow_uri = create(1_000)
    funded_reply = actors.pay(escrow_uri, "fund", ["*dId", "$payment"], 1_000,
                              key="deployer")
    if funded_reply != (True, 1_000):
        raise SystemExit(f"sibling_rsure: escrow fund failed: {funded_reply!r}")
    info = actors.invoke(escrow_uri, "info")[1]
    if info.get("status") != "funded":
        raise SystemExit(f"sibling_rsure: escrow not funded: {info!r}")

    _, open_uri = create(1_000)
    open_info = actors.invoke(open_uri, "info")[1]
    if open_info.get("status") != "open":
        raise SystemExit(f"sibling_rsure: open escrow is {open_info.get('status')!r}")

    return {
        "escrowId": escrow_id,
        "escrowUri": escrow_uri,
        "escrowStatus": info.get("status"),
        "escrowInsured": info.get("insured"),
        "escrowAssetId": info.get("assetId"),
        "escrowTarget": info.get("target"),
        "escrowFunded": info.get("funded"),
        "escrowExpiryHeight": info.get("expiryHeight"),
        "unfundedEscrowUri": open_uri,
        "unfundedEscrowStatus": open_info.get("status"),
    }


def main() -> int:
    active = bound("rprint-cover", insured="business", syndicate_owner="deployer")
    info = active.policy_info()
    expired = bound("rprint-expired", insured="business", syndicate_owner="deployer",
                    period_blocks=10, run_off_blocks=0)
    actors.wait_height(expired.end + 2)
    actors.invoke(expired.policy_uri, "expire")
    expired_info = expired.policy_info()
    if expired_info.get("status") != "expired":
        raise SystemExit(f"sibling_rsure: policy did not expire: {expired_info!r}")
    slip = active.slip_info()
    result = {
        "policyUri": active.policy_uri,
        "insured": info.get("insured"),
        "assetId": info.get("assetId"),
        "status": info.get("status"),
        "perClaimLimit": info.get("perClaimLimit"),
        "aggregateRemaining": info.get("aggregateRemaining"),
        "expiredPolicyUri": expired.policy_uri,
        "expiredStatus": expired_info.get("status"),
        "slipUri": active.slip_uri,
        "slipStatus": slip.get("status"),
        "slipPremium": slip.get("premium"),
    }
    result.update(escrow_fixture())
    print("SIBLING_RESULT " + json.dumps(result, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
