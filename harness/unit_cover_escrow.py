#!/usr/bin/env python3
"""r-sure Tier-0 escrow cover: strict binding against a real escrow and refusals."""

from __future__ import annotations

import actors
from assertions import expect, expect_ok, expect_refusal, one
from commission_fixture import accept, fund, propose
from helpers import call_uri
from preflight import require_devnet
from publication_fixture import create_publication, quoted

import sibling_fixture

import deploy as node


def escrow_stub(status: str, insured: str, asset_id: str, target: int = 1000,
                funded: int = 1000, expiry: int = 9999) -> str:
    reply = one(f"""
new E, rs(`rho:registry:insertArbitrary`), ch, deployId(`rho:rchain:deployId`) in {{
  contract E(@"info", ret) = {{
    ret!((true, {{"status": {quoted(status)}, "insured": {quoted(insured)},
                   "assetId": {quoted(asset_id)}, "target": {target},
                   "funded": {funded}, "expiryHeight": {expiry}}}))
  }} |
  rs!(bundle+{{*E}}, *ch) |
  for (@u <- ch) {{ deployId!(u) }}
}}
""")
    if not isinstance(reply, str):
        raise AssertionError(f"escrow stub: {reply!r}")
    return reply


def cover_publication(label: str, treasury: str | None = None) -> dict:
    return create_publication(
        label,
        publisher="deployer",
        members=[("deployer", "publisher"), ("reporter1", "editor"),
                 ("reporter3", "writer")],
        admins=["deployer"], threshold=1, treasury=treasury)


def attach_escrow(proposal: dict, uri: str, op: str = "escrow-1"):
    return one(call_uri(proposal["uri"], "attachEscrowCover",
                        f'*dId, "{op}", "{uri}"'), key="reporter1")


def attach_policy(proposal: dict, uri: str, op: str = "policy-1"):
    return one(call_uri(proposal["uri"], "attachCover",
                        f'*dId, "{op}", "{uri}"'), key="reporter1")


def main() -> int:
    print("unit-cover-escrow")
    if not require_devnet("unit-cover-escrow"):
        return 2
    fixture = sibling_fixture.load()
    rsure = (fixture or {}).get("rsure") or {}
    if not rsure.get("escrowUri"):
        print("unit-cover-escrow: not_run (no sibling escrow; run make sibling-fixture)")
        return 2
    if rsure.get("escrowStatus") != "funded":
        raise AssertionError(f"fixture escrow is not funded: {rsure!r}")

    pub = cover_publication("cover-escrow", treasury=rsure["escrowInsured"])
    proposal = propose(pub, proposal_id=f"cover-escrow:{node.height()}")
    accept(proposal)

    expect_ok("real escrow cover", attach_escrow(proposal, rsure["escrowUri"]))
    info = one(call_uri(proposal["uri"], "coverInfo"))[1]
    expect("cover uri", info.get("coverUri"), rsure["escrowUri"])
    expect("cover tier", info.get("coverTier"), "escrow")
    expect("cover status", info.get("coverStatus"), "funded")
    expect("cover insured", info.get("coverInsured"), rsure["escrowInsured"])
    expect("cover asset", info.get("coverAssetId"), rsure["escrowAssetId"])
    expect("cover target", info.get("coverTarget"), rsure["escrowTarget"])
    expect("cover funded", info.get("coverFunded"), rsure["escrowFunded"])
    expect("cover expiry", info.get("coverExpiryHeight"), rsure["escrowExpiryHeight"])
    expect("proposal status", one(call_uri(proposal["uri"], "status"))[1], "accepted")
    expect("cover read", one(call_uri(proposal["uri"], "cover")),
           (True, rsure["escrowUri"], "funded"))

    expect_ok("cover replay", attach_escrow(proposal, rsure["escrowUri"], "escrow-2"))
    expect_refusal("cross-tier overwrite", attach_policy(proposal, rsure["policyUri"]),
                   "cover")

    unfunded = propose(pub, proposal_id=f"cover-escrow-open:{node.height()}")
    accept(unfunded)
    expect_refusal("unfunded escrow",
                   attach_escrow(unfunded, rsure["unfundedEscrowUri"]), "escrow status")

    wrong_insured_pub = cover_publication(
        "cover-escrow-wrong-insured", treasury=actors.address("recipient"))
    wrong_insured = propose(wrong_insured_pub,
                            proposal_id=f"cover-escrow-insured:{node.height()}")
    accept(wrong_insured)
    expect_refusal("wrong insured",
                   attach_escrow(wrong_insured, rsure["escrowUri"]), "insured")

    wrong_asset = propose(pub, proposal_id=f"cover-escrow-asset:{node.height()}")
    accept(wrong_asset)
    expect_refusal(
        "wrong asset",
        attach_escrow(wrong_asset,
                      escrow_stub("funded", rsure["escrowInsured"], "USD")),
        "asset")

    fake = propose(pub, proposal_id=f"cover-escrow-fake:{node.height()}")
    accept(fake)
    expect_refusal(
        "fake escrow membership",
        attach_escrow(fake,
                      escrow_stub("funded", rsure["escrowInsured"],
                                  rsure["escrowAssetId"])),
        "escrow membership")

    escrow = fund(proposal)
    escrow_info = one(call_uri(escrow["escrow_uri"], "info"))[1]
    expect("escrow cover uri", escrow_info.get("coverUri"), rsure["escrowUri"])
    expect("escrow cover tier", escrow_info.get("coverTier"), "escrow")
    expect("escrow cover target", escrow_info.get("coverTarget"), rsure["escrowTarget"])
    expect("escrow cover funded", escrow_info.get("coverFunded"), rsure["escrowFunded"])
    expect("escrow cover expiry", escrow_info.get("coverExpiryHeight"),
           rsure["escrowExpiryHeight"])
    expect("escrow total", escrow_info.get("total"), proposal["total"])
    expect("escrow status", escrow_info.get("status"), "active")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
