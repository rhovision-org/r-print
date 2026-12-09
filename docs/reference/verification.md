# Verification

> **Status:** The measured v0.1 campaign. This is a local devnet result, not an audit.

## The recorded campaign

On the local 50403 devnet, the full **19/19** behavioural suites passed in one run:

```
admin, admin_keys, article, article_refusals, behavior, commission,
commission_dispute, commission_refusals, conservation, coordination, corrections,
edition, interfaces, membership_auth, pause_scope, payments, publication, root, schema
```

The node reported `rholo node 0.1.0` build `8fe0136`. The r-cash components were installed
from the pinned commit `49b441dea4f5561992387ed670ab263fcd5dd164`. The suite results are
written to `deployments/suite-results.json` and are gitignored. A fresh local 40403 devnet
on node build `5b9685e` independently passed 18/18 after the suite key fix.

## Recorded live client smoke

On 2026-11-23 the live client smoke ran against the local 50403 devnet with rholo node build
`5b9685eca38250a9f0d81fb3da2f410328721aec`. It used the real WASM wallet and term builders,
the real HTTP transport and the real finality wait:

| Step | Result |
|---|---|
| create wallet and faucet | pass |
| create a publication with a 2-of-2 admin set | finalized |
| add a writer | finalized |
| propose a commission | finalized |
| create, submit, approve, publish an article | finalized |
| create an edition, append the article, sign and seal | finalized |
| read publication, article and edition back | pass |
| fetch the Codec payload, sign with two keystores, pause via admin multisig | finalized |

Eleven deploys, all `finalized`; the machine-readable record is
`deployments/live-client-results.json`. `make cli-live` separately records a CLI
create-and-read against the same devnet. These are local results, not a public testnet run.

The extended journey on 2026-11-25 ran the same real stack on the local 40403 devnet and
recorded **24 finalized deploys** and **34 credited methods**: the 33 map rows credited to
`web/tests/live-client.ts`, plus `publicationAdmin`, which the map credits to the browser.
It covers the publication charter and arbitration reads, `setRole`, `attestSelf`,
`removeMember`, direct `pausePublication`, proposal cancel, article attest/correct/retract
and coordination create/record, and it reads the publication back unchanged around the
coordination record. A 2026-12-03 sibling campaign on the same devnet then recorded **25
finalized deploys**, **23 steps** and **35 credited methods**, adding the Tier-0
`attachEscrowCover` write. The artifact carries the `methods` list that
`make check-client-ops` enforces; the client-op map is **46 recorded, 0 fixture-only, 0 no
live**.

## Browser end-to-end campaign

The Playwright layer runs the reference app in a real Chromium browser:

| Suite | Result |
|---|---|
| Fixture, `fixture-chromium` + `fixture-mobile` | **30 tests**, all 12 routes, all 35 write methods (36 form instances), settings, catalogue, keystore, deploy history, pending-receipt display and a mobile smoke |
| Live, `live-chromium` | **18 steps**, **14 finalized** writes and **1 refused** deploy |
| Live recovery, `live-chromium` | `not_run` on this tree: needs a devnet; writes `deployments/browser-e2e-recovery.json` |

The fixture suite runs with no node and no generated WASM: it aborts `**/api/**` and
`**/wasm/**` and fails if either is requested. The live suite switches the app from fixture
to live in the browser, creates two keystores, funds the publisher from the devnet faucet,
founds a 2-of-2 publication, adds a writer, runs an article through create → submit →
approve → publish, creates and seals an edition, unlocks the writer and faucets them,
proposes a commission as the writer, unlocks the publisher and deposits native REV into the
publisher's r-cash account through the Network action, accepts and funds the proposal, reads
the escrow back, then pauses through the admin multisig, submits an article against the
paused publication and asserts the `paused` refusal. It reloads and reads the publication,
article, edition, escrow, deploy history and keystores back. The browser artifact lists
`publicationAdmin` and `escrowInfo`, so `make check-client-ops` enforces both.

The recorded local run used rholo node build `5b9685e` on the local 40403 devnet. The result
is `deployments/browser-e2e-results.json`. The fixture suite is a push/PR CI gate; the live
suite runs in the dispatch/schedule devnet job.

The dispatch run
[45270193372](https://github.com/rhovision-org/r-print/actions/runs/45270193372) passed
every job. The `web` job recorded the **27** fixture tests. On the pinned node
`RChain Node 0.1.0` build `e2d073dcd02f1e560ccb84749937138a1e184b0b`, the `devnet` job
recorded **18/18** suites, **11/11** live-client steps and a **13-step** browser journey with
**10 finalized** writes and **1 refusal**. The artifacts are `playwright-fixture`,
`browser-e2e` and `suite-results`.

## Client write safety and pinned release acceptance

The contract is [client write safety](client-write-safety.md). The recorded local layers are:

| Layer | Result |
|---|---|
| Vitest | **207 tests**, including receipt persistence, fail-closed storage, admission classification, same-block settlement, genesis mismatch and recovery |
| Browser fixture | **30 tests**, including the pending-receipt row and the unreadable-receipt refusal |
| Browser live recovery | `not_run`: needs a devnet; writes `deployments/browser-e2e-recovery.json` |
| Pinned release acceptance | `not_run`: dispatch-only; needs `deployments/release-acceptance-results.json` and a candidate pin |

A live recovery or release claim requires the matching artifact from the run being cited.
The pinned gate runs one Playwright test with zero retries, requires exactly one deploy POST,
a finalized same-block result and a final inclusion block, and rejects evidence older than
the run. A disposable-loopback pass is still not a public testnet result.

## Formal model

`make formal-check` builds the Lean 4.12 project, runs the axiom audit, compares the emitted
vectors with `spec/vectors/lean.json`, and checks the flow manifest in strict mode. The
measured result is:

| Check | Result |
|---|---|
| Lean build and axiom audit | **240 source theorems**, 240 axiom audits |
| Proof escapes | 0 `sorry`/`admit`/`axiom`/`native_decide`; only `propext`, `Classical.choice`, `Quot.sound` |
| Vectors | **90** deterministic vectors in `spec/vectors/lean.json` |
| Conformance corpus | **20** rows in `spec/vectors/core.tsv`, emitted by `RPrint/EmitCorpus.lean` |
| Flow manifest | **49 rules**, **16 core arms** `proved-conformance`, **20** `proved-conformance` rules, **14** `proved-model` rules, 0 proof-quality warnings |

The model covers publication authority and membership, commission proposal and escrow,
article lifecycle, edition seal, coordination records, and the r-sure cover and r-gen
knowledge ties, plus the shared linear-cell and protocol layer. It is `proved-model`: theorems about the shallow Lean state
machines, not a refinement of the deployed Rholang. ERTP purse atomicity, phlo, cryptography,
node scheduling, deploy atomicity and the cross-contract ties are explicit boundary assumptions
in `spec/lean/RPrint/Model/System.lean`.

## Rigor ledger, guard bridge, race matrix and conformance

The M13 model tranche adds four evidence layers around the state machines:

| Layer | Measured result |
|---|---|
| Rigor ledger (`spec/proofs/rigor.yaml`) | **26** invariant rows, **30** claims, **25** boundary assumptions, **10** model/code divergences, **10** roadmap items |
| Guard bridge (`ArmGuards.lean`, `spec/guards/arms.yaml`) | **34** mutating cornerstone arms: **34** `proved`, **0** `partial`, **0** `owed` |
| Race matrix (`spec/flows/races.yaml`) | **29** arm pairs over six cells; **29** proved, **0** `owed` |
| Conformance bundle (`EmitCorpus.lean`, `spec/vectors/core.tsv`) | **20** `proved-conformance` arms, **20** emitted rows |
| Client-op map (`spec/vectors/client-ops.tsv`) | **46** methods (**35** writes, **11** reads): **46** recorded, **0** fixture-only, **0** no live test |

The guard bridge is a drift check, not a semantics-preserving extraction. The race matrix is
pair-level, not scheduler-level race freedom. `proved-conformance` is a finite bundle of a
theorem, a Lean-emitted vector row and a suite assertion; it is not a refinement of the
deployed Rholang.

## Internal adversarial audit

The audit is an internal maintainer review, not an independent audit. The records are
`spec/audit/findings.yaml` (**10** findings), `spec/audit/closeout.yaml` (**7** terminal
decisions), `spec/audit/improvement-plan.yaml` (**8** items), `spec/audit/redteam.yaml`
(**14** probes: **13** `fixed`, **1** `accepted`), `spec/hazop/worksheet.yaml` (**9** nodes,
**47** rows, **45** negative) and `spec/audit/capabilities.yaml` (**31** rows over **24**
published bundles, **3** capability findings).

The fake-policy and fake-chain probes (RT-007, RT-011) now refuse at the membership check.
The remaining accepted probe (RT-012) attaches a real Claim and KAsset with a self-consistent
fake provenance, because the pinned r-gen rev has no provenance membership query. That is the
RPA-001 residual; it is risk-accepted and expires on 2027-02-28. Independent review
remains outstanding (RPA-009).

## Sibling surfaces — recorded local campaign

On 2026-11-24 a fresh local 40403 devnet (rholo node build `5b9685e`) installed the pinned
r-sure `0da5d04` and r-gen `bcc840c` roots, then recorded:

| Check | Result |
|---|---|
| Safe behavioural suites | **19/19**, 259 assertions |
| `cover` real-sibling suite | **pass**, 17 assertions against a real r-sure Policy |
| `knowledge` real-sibling suite | **pass**, 26 assertions against a real r-gen Claim → KAsset → Provenance chain |
| CLI live | **2/2**, including the cover + knowledge journey |
| Web live smoke | **12 steps**, cover attached; knowledge `not_covered` |

The campaign found three real integration defects that the mock-only suites missed: r-gen
state URIs are Rholang `Uri` values and must be normalized with `.toString()` before
comparison; r-gen's root `resolve` is `(key, ret)` while r-sure's is
`(key, minVersion, ret)`; and the credential lifecycle is read from `Credential("get")`, not
the factory's issue record. All three are fixed and covered by `unit_knowledge`. The local
records are `deployments/sibling-suite-results.json`, `deployments/sibling-fixture.json` and
`deployments/cli-live-results.json`. The CI dispatch for this campaign is pending because the
M12 commits are not pushed.

The `cli-live` sibling test creates a publication with the policy-insured treasury, attaches
the real cover, attaches the real knowledge chain and asserts the overwrite refusal. The web
live smoke attaches the cover only: its fresh WASM wallet cannot sign the r-gen claimant, and
the WASM facade has no raw-secret import. That omission is recorded in
`deployments/live-client-results.json`.

### Tier-0 escrow campaign (2026-12-03)

A fresh local 40403 devnet (rholo node build `5b9685e`) installed r-sure `3d002a9` (with
`component:escrow-book`), r-gen fresh, and r-print with both roots enabled. The campaign
recorded:

| Check | Result |
|---|---|
| Safe behavioural suites | **19/19**, 259 assertions |
| `cover` real-sibling suite | **pass**, 18 assertions against a real r-sure Policy |
| `cover_escrow` real-sibling suite | **pass**, 24 assertions against a real funded r-sure Escrow |
| `knowledge` real-sibling suite | **pass**, 27 assertions against a real r-gen chain |
| Web live client | **pass**, 23 steps, 25 finalized deploys, 35 credited methods |
| CLI live | **3/3**, including the cover + knowledge journey |
| Client-op map | **46 recorded, 0 fixture-only, 0 no live** |

The campaign found one more integration defect: the r-sure escrow book stores registry URIs
as `Uri` values, so `EscrowBook("verify", "rho:id:…")` compares a `Uri` to a `String` and is
always false. `RsureAdapter("escrowMembership")` now looks the escrow up by its id in the
book and compares the stored `Uri` with `.toString()`. The fixture records a funded escrow insured to the
publication treasury and an unfunded escrow for the refusal path. The local records are
`deployments/sibling-suite-results.json`, `deployments/sibling-fixture.json`,
`deployments/suite-results.json` and `deployments/live-client-results.json`.

The roots remain disabled by default; enabling them is the explicit
`make install-with-siblings` opt-in.

## CI devnet campaign

The dispatch run
[45250733118](https://github.com/rhovision-org/r-print/actions/runs/45250733118) passed
every job, including the `devnet` job. On the pinned node `RChain Node 0.1.0` build
`e2d073dcd02f1e560ccb84749937138a1e184b0b`, the campaign recorded:

- **18/18** behavioural suites pass on the GitHub Actions Docker devnet (public 40403).
- The live client smoke passed 11 steps with 11 finalized deploys (wallet, publication,
  member, commission proposal, article lifecycle, edition seal, admin multisig).
- The job uploaded `suite-results.json` and `live-client-results.json` as the
  `suite-results` artifact.

Push and pull-request runs keep static/docs/parse/client/web as gates; the devnet job runs
on dispatch and schedule because it builds the node image and a Docker network. The browser
tranche dispatch run 45270193372 passed the same gates plus the fixture suite in the `web`
job and the live browser journey in the `devnet` job; see the browser section above for its
counts.

## Static and parser gates

| Gate | Result |
|---|---|
| `make spec-check` | build, measure, architecture, captures, `select`, placeholders, money, suites, graph, guard bridge, race matrix, rigor, conformance, client map, capabilities, audit, close-out, HAZOP |
| `make check-rigor` | 26 coverage rows, 30 claims, 25 assumptions, 10 divergences |
| `make check-guard-bridge` | 34 mutating arms: 34 proved, 0 partial, 0 owed |
| `make check-race-matrix` | 29 pairs: 29 proved, 0 owed |
| `make check-conformance` | 20 promoted arms, 20 emitted rows |
| `make check-client-ops` | 46 methods: 46 recorded, 0 fixture-only, 0 no live |
| `make check-capabilities` | 31 capability rows, 24 published bundles, 3 findings |
| `make check-schemas` | 7 state schemas, 7 examples, doc and source field sets agree |
| `make check-arm-inventory` | 127 deployed arms: 34 guard, 49 flow, 78 inventory |
| `make check-audit check-closeout check-hazop` | 10 findings, 7 close-out rows, 47 HAZOP rows |
| `make parse-check` | every built and rendered term parses with the target node parser |
| `make docs-check` | SUMMARY coverage, links, orphans, component coverage, install keys, mdBook build (57 chapters) |
| `make formal-check` | Lean build, axiom audit, vector corpora, strict flow traceability |
| `make client-check` | Rust fmt/clippy/tests, wasm32 check, wasm-pack web build, WASM smoke, web typecheck/test/build |
| `make check-graph` | 25 vertices, 37 edges (20 implemented, 11 surface, 6 design) |

## What the suites actually assert

- **publication / membership_auth / admin_keys**: charter validation, roster writes,
  impersonation refusal, last-publisher rule, member cap, solo and multi arbitration,
  admin-key thresholds.
- **commission / refusals / dispute / conservation**: propose → accept → fund, milestone
  submit/release, out-of-order and double-release refusals, cancel/expire, platform-
  fallback arbitration, timeout refund, a closed balance set.
- **article / article_refusals / corrections**: lifecycle, fact-check attestation, optional
  K-Asset links, `requireKAsset`, author/editor refusals, append-only corrections and
  retraction.
- **edition / behavior**: ordered append, duplicate/draft refusals, editor-signed seal,
  post-seal refusal, and the small-newsroom golden transcript.
- **coordination**: publication-bound create, active-member signer set, ordered
  address-bound signatures, the golden recorded outcome, identical replay, different-outcome
  refusal, bad-signature/wrong-order/non-member refusals, duplicate id, writer-only create and
  paused-publication create; the publication state is byte-identical before and after a record.
- **interfaces / pause_scope**: adapters disabled by default, mock Claim/KAsset/Provenance
  reads including `provenanceInfo`, publication pause blocking new work while existing escrow
  releases continue.
- **cover / knowledge (sibling group)**: real r-sure policy and real r-gen chain, every strict
  refusal branch, replay and overwrite, and the escrowed cover carrying through funding.
- **live client**: the Node script exercises the real WASM term/sign/poll path; the vitest
  suite covers every `RprintApi` write through a fake bridge and transport, including
  refusals, processed-with-error and finality timeouts.
- **browser fixture**: every route and every write form render in Chromium with a fresh
  context, no node and no WASM; the request blocker proves the isolation.
- **browser live**: the real browser, Vite build, WASM wallet, HTTP transport and finality
  wait execute the publication, article, edition, multisig and refusal journey.
- **client write safety**: the vitest layer covers receipt-before-POST, fail-closed storage,
  definite vs ambiguous admission, 503-only polling, included-but-unfinalized, same-block
  settlement, a different block, a finalized error and a genesis mismatch; the fixture layer
  covers the pending row and the unreadable receipt.

## What is not verified

- No public testnet or mainnet run; the CI devnet is a local single-validator Docker
  network, not a public network.
- No audit and no penetration test. The Lean model is `proved-model`; there is no refinement
  theorem tying it to the deployed Rholang. The guard bridge is a drift check; the race
  matrix is pair-level, not scheduler-level race freedom.
- The sibling adapters check policy, claim, KAsset and credential membership, but provenance
  membership has no query in the pinned r-gen rev. A real chain with a self-consistent fake
  provenance is accepted; RPA-001 is risk-accepted for that residual and expires on
  2027-02-28, and RT-012 is the evidence.
- Every client write now has a live test. The 2026-12-03 WASM client journey recorded all 34
  map rows credited to `web/tests/live-client.ts`, including `attachEscrowCover`; the CLI
  journeys cover the remaining writes and the escrow/knowledge arms.
  `spec/vectors/client-ops.tsv` records 46 recorded, 0 fixture-only and 0 no-live methods.
- The strict cover and knowledge chains are recorded locally against real r-sure and r-gen
  roots; the CI dispatch for that campaign is pending because the commits are unpushed. There
  is no independent audit.
- No multi-validator finality campaign.
- The live lost-response recovery and the pinned release acceptance are implemented but
  `not_run` on this tree: they need a devnet and, for the pinned gate, a dispatch run. Do not
  cite `deployments/browser-e2e-recovery.json` or
  `deployments/release-acceptance-results.json` unless the run produced them at this head.
- A node is not promised to retain deploy status forever. A receipt whose deploy the node no
  longer reports stays pending; there is no fallback that invents a result.
- The live browser journey covers a representative path, not all 35 writes; every write has a
  live path through the Node client or the CLI, and the browser renders every form in fixture
  mode. The browser deposits native REV into the r-cash account and funds one commission; it
  does not attach the r-sure cover or the r-gen knowledge chain.
- The r-sure and r-gen roots remain disabled by default; enabling them is an explicit
  `make install-with-siblings` opt-in.

## How to reproduce

```sh
make venv
make spec-check
make parse-check
make docs-check
make formal-check
make client-check
make devnet-up rcash-keys rcash-bootstrap keys install
make unit-all
make client-live
make cli-live
make web-e2e-install
make web-e2e-fixture
make web-e2e-live NODE=http://127.0.0.1:40403
npm --prefix web test -- --run
python3 tools/release_acceptance.py --self-test
make web-e2e-release-acceptance PIN=/path/to/release-candidate.json
# optional sibling surfaces, after installing the pinned roots:
make siblings-venv siblings-install install-with-siblings
make sibling-suites-strict
make client-live RPRINT_SIBLINGS=1
make cli-live RPRINT_SIBLINGS=1
make redteam
make check-redteam-results
```

A suite that cannot reach a healthy devnet reports `not_run`, never a pass. Report the actual
node build if it differs from `8fe0136`; the live smoke recorded `5b9685e`.
