#!/usr/bin/env python3
"""Payments adapter suite: r-cash health, protocol owner and REV issuer."""

from __future__ import annotations

import actors
from assertions import (call, component_uri, expect, expect_ok,
                        expect_refusal, one)
from preflight import require_devnet


def main() -> int:
    print("unit-payments")
    if not require_devnet("unit-payments"):
        return 2
    payments = component_uri("40_payments.rho")

    health = one(call(payments, "health"))
    expect_ok("payments health", health)
    versions = health[1]
    for key in ("accountFactory", "assetResolver", "clock"):
        if versions.get(key) != 1:
            raise AssertionError(f"{key} version: {health!r}")

    owner = one(call(payments, "protocolOwner"))
    expect_ok("protocol owner", owner)
    if not isinstance(owner[1], str) or not owner[1].startswith("1111"):
        raise AssertionError(f"protocol owner is not a REV address: {owner!r}")

    issuer = one(call(payments, "issuer", '"REV"'))
    expect_ok("REV issuer", issuer)
    if len(issuer) < 3:
        raise AssertionError(f"issuer reply shape: {issuer!r}")

    # A deposit reports the new balance. Test two distinct increments on the
    # same account and read both results back through the normal account API.
    before = actors.balance()
    for delta in (37, 13):
        credited = actors.fund("deployer", delta)
        expect("branded REV deposit delta", credited - before, delta)
        expect("account readback", actors.balance(), credited)
        before = credited

    unknown = one(call(payments, "issuer", '"NOPE"'))
    expect_refusal("unknown asset", unknown, "asset")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
