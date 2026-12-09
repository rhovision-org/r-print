# Test your fork

> **Status:** Implemented. The suite registry and the static gates are the test contract.

## The layers

| Layer | Command | What it proves |
|---|---|---|
| Build | `make build-check` | Inlined terms are up to date |
| Budgets | `make measure-check` | Each term is under the 56 KiB hard budget |
| Architecture | `make check-arch` | Components, state cells and dependencies are valid |
| Captures/select | `make check-captures`, `make check-select` | No forbidden capability capture, no `select` |
| Money | `make check-money` | Integer money only |
| Suites | `make check-suites` | Every harness suite is mapped |
| Graph | `make check-graph` | Every vertex and edge is named and sourced |
| Rigor ledger | `make check-rigor` | Every invariant, assumption, divergence and claim is statused |
| Guard bridge | `make check-guard-bridge` | Every mutating cornerstone arm has a guard row and theorem |
| Race matrix | `make check-race-matrix` | Every core arm pair is classed or `owed` with a note |
| Conformance | `make check-conformance` | Theorem + emitted row + suite assertion for every promoted arm |
| Audit | `make check-audit check-closeout check-hazop check-redteam-results` | Findings, close-out, HAZOP and red-team evidence |
| Formal model | `make formal-check` | Lean build, axiom audit, vector corpora and strict flow traceability |
| Parser | `make parse-check` | The target node parses every rendered term |
| Behaviour | `make unit-all` | The devnet campaign |
| Browser fixture | `make web-e2e-fixture` | Every route and write form in Chromium with no node or WASM |
| Browser live | `make web-e2e-live` | The real browser → WASM → node journey and lost-response recovery on a devnet |
| Client write safety | `npm --prefix web test -- --run` | Receipt-before-POST, admission classification, finality settlement, recovery UI |
| Pinned release acceptance | `make web-e2e-release-acceptance PIN=…` | Artifact digests, chain identity, one-POST recovery against a pinned candidate |

## Add a suite

1. Write `harness/unit_<name>.py`. It must print a header and return `0` on pass, `1` on
   fail, `2` on not-run. Use `preflight.require_devnet` and return 2 when the devnet is
   unhealthy.
2. Register it in `harness/run_suites.py` `SUITES`.
3. Add a Makefile `unit-<name>` target only if the README or docs refer to it; the runner is
   authoritative.
4. Add refusal and idempotency cases. A success-only suite is not enough.
5. If the suite moves value, add it to the conservation set.
6. Update the acceptance map in `spec/acceptance.yaml` and the verification chapter.

## Run the sibling surfaces

The r-sure and r-gen roots are optional and disabled by default. The defaults resolve the
`RSure` and `RGen` checkouts next to r-print; `SIBLINGS_DIR` overrides the parent directory.
The sibling harnesses share the r-print `.devnet/keys.json` through `RSHARE_KEYS` and
`RGEN_KEYS`, which is what lets the r-gen claimant and provenance writer be the article author.

```sh
make devnet-up rcash-keys rcash-bootstrap keys
make siblings-venv
make siblings-install                  # r-sure 3d002a9, then r-gen bcc840c --fresh
make install-with-siblings             # r-print with both roots enabled
make sibling-fixture                   # real policy, escrow and Claim/KAsset/Provenance artifacts
make sibling-suites-strict             # unit_cover, unit_cover_escrow and unit_knowledge
make client-live RPRINT_SIBLINGS=1     # full client journey
make cli-live RPRINT_SIBLINGS=1        # cover and knowledge journey
```

`unit-all` stays at 19 suites; `unit_cover` and `unit_knowledge` are in the `SIBLING` group
and report `not_run` until `deployments/sibling-fixture.json` exists. Do not report the
sibling campaign as passing without `deployments/sibling-suite-results.json` (or the CI
artifact) from a healthy devnet.

## Add a formal obligation

1. Add the theorem to the relevant `spec/lean/RPrint/Model/*.lean` module. The model is
   shallow; keep it a pure state machine over `Nat`, `List` and `Bool`.
2. Name the theorem in `RPrint/Audit.lean` with `#print axioms`; `make lean-check` fails on an
   unaudited theorem or a proof escape.
3. Point the arm or invariant at the theorem in `spec/flows/core.yaml` with `lean_status:
   proved-model`; a core arm must be `proved-model`.
4. If the change adds or alters a transition, add a vector in `RPrint/Emit.lean` and run
   `make lean-vectors-write`; commit the regenerated `spec/vectors/lean.json`.
5. Run `make formal-check` and `make check-flows-strict`; a `def` or constructor is not a
   `proved-model` target.

## Add a write-safety case

A change to a signed write updates `docs/reference/client-write-safety.md` and adds the
matching case in the same commit.

1. Cover both admission branches: a definite refusal (settles `rejected`) and an ambiguous
   reply (keeps the receipt pending).
2. Cover the settlement branches: included-but-unfinalized, same-block success, a different
   block on re-read, a finalized error, and a genesis mismatch.
3. Test the fail-closed path: if the receipt cannot be stored, assert `submit` was never
   called (`transport.submitted.length === 0`).
4. For the browser layer, seed a receipt and assert the Deploy page's pending row and its
   disabled Check button in fixture mode; add a live lost-response case with exactly one
   POST when the change touches the real transport.
5. Never add recovery methods to `API_METHODS`; `make check-client-ops` enforces the exact
   read/write partition.

## Golden transcripts

`harness/unit_behavior.py` runs the small-newsroom path and compares a transcript to
`harness/scenarios/golden/newsroom.json`. Update the golden only when the behaviour
intentionally changes, and say so in the commit.

## Devnet caveat

The recorded campaign used rholo node `0.1.0` build `8fe0136` on the local 50403 devnet.
The r-cash components were installed from the pinned commit. If your node or r-cash differs,
a suite may fail for an environmental reason; record the actual node and do not turn a
not-run into a pass.

## Fork checklist

- Keep the canonical publication binding (`PublicationFactory("issued")`).
- Keep the cell doctrine and the no-`select` rule.
- Keep the refusal vocabulary or update every suite and the reference page.
- Keep the optional surfaces optional. Do not make a K-Asset or an r-sure policy mandatory
  by default.
