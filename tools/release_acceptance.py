#!/usr/bin/env python3
"""Pinned browser release acceptance.

Verify the served frontend bytes, the node binary and chain identity against an
explicit candidate record, then run the one recovery test. The runner refuses an
incomplete pin with exit code 2 before it starts a server or sends a deploy.

Exit codes: 0 pass, 1 acceptance failure, 2 preflight refusal.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
WEB = ROOT / "web"
DIST = WEB / "dist"
EVIDENCE = "web/test-results/release-candidate-evidence.json"
RESULTS = ROOT / "deployments" / "release-acceptance-results.json"
HEX40 = re.compile(r"^[a-f0-9]{40}$")
HEX64 = re.compile(r"^[a-f0-9]{64}$")
LOOPBACK = {"127.0.0.1", "localhost", "::1"}


class Refused(Exception):
    """The pin or the environment cannot support an acceptance run."""


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def sha256_file(path: Path) -> str:
    return sha256_bytes(path.read_bytes())


def required(record: dict, field: str, kind: type) -> object:
    value = record.get(field)
    if not isinstance(value, kind):
        raise Refused(f"pin field {field} is missing or the wrong type")
    return value


def validate_pin(pin: object) -> dict:
    if not isinstance(pin, dict):
        raise Refused("the pin is not an object")
    if pin.get("schema") != "rprint.release-candidate/v1":
        raise Refused("the pin schema is not rprint.release-candidate/v1")
    required(pin, "candidate", str)

    frontend = required(pin, "frontend", dict)
    if not HEX40.match(str(frontend.get("sourceSha", ""))):
        raise Refused("frontend.sourceSha must be 40 lowercase hex characters")
    required(frontend, "build", str)
    if not HEX64.match(str(frontend.get("indexHtmlSha256", ""))):
        raise Refused("frontend.indexHtmlSha256 must be 64 lowercase hex characters")
    if "wasmSha256" in frontend and not HEX64.match(str(frontend["wasmSha256"])):
        raise Refused("frontend.wasmSha256 must be 64 lowercase hex characters")

    node = required(pin, "node", dict)
    if not HEX40.match(str(node.get("sourceSha", ""))):
        raise Refused("node.sourceSha must be 40 lowercase hex characters")
    required(node, "servedVersion", str)
    required(node, "binaryPath", str)
    if not HEX64.match(str(node.get("binarySha256", ""))):
        raise Refused("node.binarySha256 must be 64 lowercase hex characters")
    required(node, "networkId", str)
    if not str(node.get("shardId", "")).startswith("/"):
        raise Refused("node.shardId must start with /")
    if not HEX64.match(str(node.get("genesisBlockHash", ""))):
        raise Refused("node.genesisBlockHash must be 64 lowercase hex characters")
    if node.get("devMode") is not True:
        raise Refused("node.devMode must be true: a disposable dev chain is required")

    endpoint = required(pin, "endpoint", dict)
    base = required(endpoint, "baseUrl", str)
    node_url = required(endpoint, "nodeUrl", str)
    if endpoint.get("loopback") is not True:
        raise Refused("endpoint.loopback must be true")
    for label, url in (("baseUrl", base), ("nodeUrl", node_url)):
        parsed = urllib.parse.urlsplit(url)
        if parsed.scheme not in {"http", "https"} or parsed.hostname not in LOOPBACK:
            raise Refused(f"endpoint.{label} must be a loopback http address")
    base_parsed = urllib.parse.urlsplit(base)
    if not base_parsed.port:
        raise Refused("endpoint.baseUrl must include an explicit port")
    if base_parsed.path not in {"", "/"}:
        raise Refused("endpoint.baseUrl must be the loopback origin, without a path")
    return pin


def load_pin(path: Path) -> dict:
    try:
        return validate_pin(json.loads(path.read_text()))
    except FileNotFoundError as error:
        raise Refused(f"pin not found: {path}") from error
    except json.JSONDecodeError as error:
        raise Refused(f"pin is not JSON: {error}") from error


def http_get(url: str, timeout: float = 10) -> bytes:
    try:
        with urllib.request.urlopen(url, timeout=timeout) as response:
            return response.read()
    except (urllib.error.URLError, OSError) as error:
        raise Refused(f"cannot fetch {url}: {error}") from error


def http_json(url: str) -> dict:
    try:
        return json.loads(http_get(url))
    except json.JSONDecodeError as error:
        raise Refused(f"{url} did not return JSON") from error


def wait_for(url: str, timeout: float = 30) -> None:
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(url, timeout=2):
                return
        except (urllib.error.URLError, OSError):
            time.sleep(0.25)
    raise Refused(f"the frontend at {url} did not start")


def run(command: list[str], cwd: Path, env: dict[str, str] | None = None) -> subprocess.CompletedProcess:
    return subprocess.run(command, cwd=cwd, env={**os.environ, **(env or {})}, text=True)


def binary_digest(pin: dict) -> str:
    node = pin["node"]
    path = os.environ.get("RPRINT_NODE_BINARY")
    if path:
        binary = Path(path)
        if not binary.is_file():
            raise Refused(f"RPRINT_NODE_BINARY does not exist: {path}")
        return sha256_file(binary)
    container = os.environ.get("RPRINT_NODE_CONTAINER")
    if container:
        result = run(
            ["docker", "exec", container, "sha256sum", node["binaryPath"]],
            ROOT,
        )
        if result.returncode != 0:
            raise Refused(f"cannot hash the node binary: {result.stderr.strip()}")
        return result.stdout.split()[0]
    raise Refused(
        "set RPRINT_NODE_BINARY (host build) or RPRINT_NODE_CONTAINER (devnet) to verify the node artifact",
    )


def genesis_hash(node_url: str) -> str:
    for path in ("/api/blocks/0/0", "/api/blocks/0/1"):
        try:
            body = http_json(node_url + path)
        except Refused:
            continue
        rows = body if isinstance(body, list) else [body]
        for row in rows:
            if isinstance(row, dict) and row.get("blockNumber") == 0 and row.get("blockHash"):
                return str(row["blockHash"])
    raise Refused("the node did not return a block-zero hash")


def preflight(pin: dict) -> tuple[str, str, str, subprocess.Popen]:
    """Verify git, the built artifact, the served bytes, the node and its binary.

    The frontend server stays alive for the Playwright run; the caller terminates it.
    """
    head = subprocess.run(
        ["git", "rev-parse", "HEAD"], cwd=ROOT, capture_output=True, text=True
    ).stdout.strip()
    if head != pin["frontend"]["sourceSha"]:
        raise Refused(
            f"HEAD {head or 'unknown'} does not match frontend.sourceSha {pin['frontend']['sourceSha']}"
        )
    dirty = subprocess.run(
        ["git", "status", "--porcelain"], cwd=ROOT, capture_output=True, text=True
    ).stdout.strip()
    if dirty:
        raise Refused("the working tree is dirty; pin a reviewed commit")

    build = run(
        ["npm", "--prefix", "web", "run", "build"],
        ROOT,
        {"RPRINT_BUILD_SHA": pin["frontend"]["sourceSha"]},
    )
    if build.returncode != 0:
        raise Refused(f"the frontend build failed:\n{build.stdout}\n{build.stderr}")

    index = DIST / "index.html"
    version_path = DIST / "version.json"
    if not index.is_file() or not version_path.is_file():
        raise Refused("the build did not produce dist/index.html and dist/version.json")
    if sha256_file(index) != pin["frontend"]["indexHtmlSha256"]:
        raise Refused("the built index.html does not match the pinned digest")
    version = json.loads(version_path.read_text())
    if version.get("sourceSha") != pin["frontend"]["sourceSha"]:
        raise Refused("version.json sourceSha does not match the pin")
    if version.get("build") != pin["frontend"]["build"]:
        raise Refused("version.json build does not match the pin")
    if version.get("indexHtmlSha256") != pin["frontend"]["indexHtmlSha256"]:
        raise Refused("version.json indexHtmlSha256 does not match the pin")
    if version.get("dirty"):
        raise Refused("version.json marks the build dirty")
    if pin["frontend"].get("wasmSha256"):
        wasm = DIST / "wasm" / "rprint_wasm_bg.wasm"
        if not wasm.is_file() or sha256_file(wasm) != pin["frontend"]["wasmSha256"]:
            raise Refused("the built WASM does not match the pinned digest")

    base = pin["endpoint"]["baseUrl"].rstrip("/")
    port = urllib.parse.urlsplit(base).port
    if not port:
        raise Refused("endpoint.baseUrl has no port")
    server = subprocess.Popen(
        [sys.executable, "-m", "http.server", str(port), "--bind", "127.0.0.1", "--directory", str(DIST)],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    try:
        app = base + "/index.html"
        wait_for(app)
        served = http_get(app)
        if sha256_bytes(served) != pin["frontend"]["indexHtmlSha256"]:
            raise Refused("the served index.html does not match the pinned digest")
        served_version = json.loads(http_get(base + "/version.json"))
        if served_version.get("sourceSha") != pin["frontend"]["sourceSha"]:
            raise Refused("the served version.json sourceSha does not match the pin")
        if served_version.get("build") != pin["frontend"]["build"]:
            raise Refused("the served version.json build does not match the pin")
        if pin["frontend"].get("wasmSha256"):
            served_wasm = http_get(base + "/wasm/rprint_wasm_bg.wasm")
            if sha256_bytes(served_wasm) != pin["frontend"]["wasmSha256"]:
                raise Refused("the served WASM does not match the pinned digest")

        node_url = pin["endpoint"]["nodeUrl"].rstrip("/")
        status = http_json(node_url + "/api/v1/status")
        if status.get("networkId") != pin["node"]["networkId"]:
            raise Refused("the node networkId does not match the pin")
        if status.get("shardId") != pin["node"]["shardId"]:
            raise Refused("the node shardId does not match the pin")
        if status.get("devMode") is not True:
            raise Refused("the node is not in dev mode")
        version_record = status.get("version")
        served_node = (
            version_record.get("node") if isinstance(version_record, dict) else None
        )
        if not isinstance(served_node, str):
            raise Refused("the node status has no version.node")
        if pin["node"]["servedVersion"] not in served_node:
            raise Refused("the served node version does not match the pin")
        if genesis_hash(node_url) != pin["node"]["genesisBlockHash"]:
            raise Refused("the node genesis does not match the pin")
        if binary_digest(pin) != pin["node"]["binarySha256"]:
            raise Refused("the node binary digest does not match the pin")
    except BaseException:
        server.terminate()
        try:
            server.wait(timeout=5)
        except subprocess.TimeoutExpired:
            server.kill()
        raise
    return head, base, node_url, server


def write_results(payload: dict) -> None:
    RESULTS.parent.mkdir(parents=True, exist_ok=True)
    RESULTS.write_text(json.dumps(payload, indent=2) + "\n")


def acceptance(pin_path: Path, pin: dict, pin_sha256: str) -> int:
    head, base, node_url, server = preflight(pin)
    try:
        return _acceptance(pin_path, pin, pin_sha256, head, base, node_url)
    finally:
        server.terminate()
        try:
            server.wait(timeout=5)
        except subprocess.TimeoutExpired:
            server.kill()


def _acceptance(
    pin_path: Path,
    pin: dict,
    pin_sha256: str,
    head: str,
    base: str,
    node_url: str,
) -> int:
    run_started = datetime.now(timezone.utc)
    evidence_path = ROOT / EVIDENCE
    evidence_path.parent.mkdir(parents=True, exist_ok=True)
    evidence_path.unlink(missing_ok=True)
    RESULTS.unlink(missing_ok=True)

    env = {
        "RPRINT_RELEASE_CANDIDATE": str(pin_path.resolve()),
        "RPRINT_RELEASE_APP": base,
        "RPRINT_RELEASE_NODE": node_url,
        "RPRINT_RELEASE_EVIDENCE": str(evidence_path),
        "RPRINT_RELEASE_HEAD": head,
        "RPRINT_RELEASE_PIN_SHA256": pin_sha256,
        "RPRINT_NODE": node_url,
        "RPRINT_E2E_LIVE": "1",
    }
    result = run(
        [
            "npx",
            "playwright",
            "test",
            "--config",
            "playwright.release.config.ts",
            "--workers=1",
            "--retries=0",
        ],
        WEB,
        env,
    )

    def fail(message: str) -> int:
        write_results(
            {
                "schema": "rprint.release-acceptance/v1",
                "pass": False,
                "candidate": pin["candidate"],
                "pinSha256": pin_sha256,
                "headSha": head,
                "runStartedAt": run_started.isoformat(),
                "recordedAt": datetime.now(timezone.utc).isoformat(),
                "error": message,
                "playwrightExit": result.returncode,
            }
        )
        print(f"release acceptance failed: {message}", file=sys.stderr)
        return 1

    if result.returncode != 0:
        return fail(f"the browser acceptance test exited {result.returncode}")
    results_path = WEB / "test-results" / "results.json"
    if not results_path.is_file():
        return fail("Playwright did not write test-results/results.json")
    report = json.loads(results_path.read_text())
    stats = report.get("stats", {})
    if stats.get("expected") != 1:
        return fail(f"expected exactly one passing test, saw {stats.get('expected')}")
    if stats.get("unexpected", 0) or stats.get("flaky", 0) or stats.get("skipped", 0):
        return fail(f"strict acceptance failed: {stats}")
    for suite in report.get("suites", []):
        for spec in suite.get("specs", []):
            for test in spec.get("tests", []):
                for attempt in test.get("results", []):
                    if attempt.get("retry", 0) != 0:
                        return fail("the acceptance test was retried")
    if not evidence_path.is_file():
        return fail("the test did not write its evidence file")
    evidence = json.loads(evidence_path.read_text())
    checks = {
        "pass": evidence.get("pass") is True,
        "postCount": evidence.get("postCount") == 1,
        "finalizedSuccess": evidence.get("finalizedSuccess") is True,
        "blockHashMatch": evidence.get("blockHashMatch") is True,
        "inclusionFinalized": evidence.get("inclusionFinalized") is True,
        "recoveredUri": bool(evidence.get("recoveredUri")),
        "headSha": evidence.get("headSha") == head,
        "pinSha256": evidence.get("pinSha256") == pin_sha256,
    }
    failed = [name for name, ok in checks.items() if not ok]
    if failed:
        return fail(f"the evidence failed: {', '.join(failed)}")
    try:
        started = datetime.fromisoformat(str(evidence.get("startedAt")))
    except ValueError:
        return fail("the evidence has no valid startedAt")
    if started < run_started - timedelta(seconds=5):
        return fail("the evidence predates this run; do not attribute stale results")

    write_results(
        {
            "schema": "rprint.release-acceptance/v1",
            "pass": True,
            "candidate": pin["candidate"],
            "pinSha256": pin_sha256,
            "headSha": head,
            "runStartedAt": run_started.isoformat(),
            "recordedAt": datetime.now(timezone.utc).isoformat(),
            "stats": stats,
            "evidence": evidence,
        }
    )
    print(f"release acceptance passed: {RESULTS}")
    return 0


def self_test() -> int:
    example = json.loads((ROOT / "spec/release/candidates/example.json").read_text())
    validate_pin(example)
    bad = [
        {**example, "schema": "wrong"},
        {**example, "frontend": {**example["frontend"], "sourceSha": "abc"}},
        {**example, "node": {**example["node"], "devMode": False}},
        {**example, "endpoint": {**example["endpoint"], "loopback": False}},
        {
            **example,
            "endpoint": {**example["endpoint"], "nodeUrl": "http://example.com:40403"},
        },
    ]
    for candidate in bad:
        try:
            validate_pin(candidate)
        except Refused:
            continue
        print("release_acceptance --self-test: an invalid pin was accepted", file=sys.stderr)
        return 1
    print("release_acceptance --self-test: ok")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pin", type=Path, help="release candidate JSON pin")
    parser.add_argument("--self-test", action="store_true", help="validate pin handling offline")
    args = parser.parse_args()
    if args.self_test:
        return self_test()
    if not args.pin:
        print("release acceptance requires --pin", file=sys.stderr)
        return 2
    try:
        pin = load_pin(args.pin)
        pin_bytes = args.pin.read_bytes()
        return acceptance(args.pin, pin, sha256_bytes(pin_bytes))
    except Refused as error:
        print(f"release acceptance refused: {error}", file=sys.stderr)
        return 2
    except Exception as error:  # noqa: BLE001 - the runner must not claim a pass
        print(f"release acceptance failed: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
