# Client write safety and release acceptance

> **Status:** Implemented in the client. The vitest and browser fixture layers are recorded
> locally; the live lost-response journey and the pinned release acceptance are **owed**
> until a devnet run records `deployments/browser-e2e-recovery.json` and
> `deployments/release-acceptance-results.json`.

This chapter is the canonical contract for a signed browser write. It is derived from the
write-recovery lessons in rhogov PRs #144 and #145: a signature is persisted before the POST,
an inclusion is provisional until its block finalizes, a terminal result is read from that
exact block on its original chain, and a release is accepted only against explicitly pinned
artifacts.

## The receipt

`web/src/lib/deploy-receipt.ts` defines `rprint.deploy-receipt/v1`. Every signed write has one
receipt in its own localStorage key, `rprint.deploy-receipts.v1.<deployId>`:

| Field | Meaning |
|---|---|
| `deployId`, `signature` | The signed deploy id; the two must be equal |
| `recordId` | The local history row, when the write was started in this browser |
| `method`, `target`, `dedupeKey` | What the write is and the stable identity of "the same action" |
| `opId` | The caller's replay key |
| `signedAt` | When the receipt was written |
| `chain` | `nodeUrl`, `networkId`, `shardId`, `genesisBlockHash`, `identitySource` |
| `state` | `pending`, `finalized`, `refused`, `failed`, `rejected` |
| `inclusion` | The block hash, number and variant once the deploy is seen |
| `reply`, `reason`, `error` | The settled result |

Rules:

- **Persist before POST.** The receipt is written and read back before `submit`. If the
  browser cannot keep it, `ReceiptRefused` is thrown and nothing is sent.
- **Fail closed.** A malformed, unreadable or wrong-version receipt is a typed refusal. The
  client never guesses a deploy id or chain.
- **One key per deploy.** The history array never carries the signed body; the receipt drops
  `signedBody` when it settles. At most 16 pending receipts may exist; a further write is
  refused rather than evicting one silently.
- **Chain identity.** Genesis is read from `/api/blocks/0/0` (fallback `0/1`). A node without
  that route records `identitySource: "status"` and a null genesis; recovery then compares
  only network and shard. The pinned release runner refuses a status-only pin.

## The write states

| Phase | What the client does |
|---|---|
| Prepared | Reads one status for the tip and chain identity; builds and signs the term |
| Persisted | Saves the receipt; a storage failure ends the write before the POST |
| Submitted | Posts the exact signed body; a definite refusal settles `rejected` |
| Ambiguous | Watches the same deploy id for 120 seconds; then keeps the receipt pending |
| Included | Records the inclusion block but does not present success |
| Finalizing | Waits for that block's finality; a timeout keeps the receipt pending |
| Settled | Re-reads the same block and chain, then decodes success, refusal or error |

`LiveApi.checkPending(deployId)` repeats the read-only half: it verifies the current chain
against the receipt, polls the same deploy id, waits for finality, re-reads the exact
inclusion block, and settles. It never signs or resubmits.

While a pending receipt exists for the same `dedupeKey`, a new write is refused before it is
signed. Recovery is the only path that advances that action.

## Edge-case matrix

| # | Scenario | Required behavior | Evidence |
|---|---|---|---|
| 1 | Receipt cannot be stored | No POST; `ReceiptRefused` | `deploy-receipt.test.ts`, `live-api.test.ts` (storage failure) |
| 2 | Timeout, 503, network error, opaque 400 on admission | Keep the receipt; watch the same id; stay pending on timeout | `node-client.test.ts`, `live-api.test.ts` (ambiguous admission) |
| 3 | Definite 400: invalid signature, wrong shard, phlo price, `validAfter` | Settle `rejected`; a new attempt is safe | `node-client.test.ts` (classification), `live-api.test.ts` |
| 4 | Duplicate admission | Treat as accepted; poll the same id | `node-client.test.ts` |
| 5 | Every status read unavailable | Never report success; keep pending until the deadline | `node-client.test.ts` (`waitProcessed`), `live-api.test.ts` (503-only) |
| 6 | Included but unfinalized | Pending with an inclusion block, never success | `live-api.test.ts` (unfinalized) |
| 7 | Finality timeout | Keep the receipt pending | `live-api.test.ts` (unfinalized) |
| 8 | Finalized success, same block on re-read | Decode that block's result; settle `finalized` | `live-api.test.ts` (same-block result) |
| 9 | Re-read reports a different block | `StillUnknown`; keep pending; do not decode | `live-api.test.ts` (different block) |
| 10 | Finalized `ProcessedWithError` | Terminal `failed`; say the fee was charged | `live-api.test.ts` (finalized error) |
| 11 | Terminal result on another genesis | `StillUnknown`; keep the original receipt | `live-api.test.ts` (genesis mismatch) |
| 12 | Malformed or unreadable receipt | `ReceiptRefused`; no check, no resubmit | `deploy-receipt.test.ts`, `e2e/fixture/recovery.spec.ts` |
| 13 | Reload with a pending write | List it; check the same id; no new POST | `e2e/fixture/recovery.spec.ts` (UI), `e2e/live/recovery.spec.ts` (owed) |
| 14 | Lost HTTP response after admission | Exactly one POST; recover to finality; read the URI back | `e2e/live/recovery.spec.ts` (owed) |
| 15 | Node without a genesis route | Record the weaker status identity; recovery still checks network/shard | `node-client.test.ts` (genesis route) |

Rows 1–12 and 15 are covered by the recorded vitest and fixture layers. Rows 13–14 are
implemented and exercised by the live recovery spec, but that spec needs a devnet and is
`not_run` until the devnet job records its artifact. The pinned release runner refuses the
degraded status-only identity of row 15 rather than accepting it as a release pin.

## Pinned release acceptance

`tools/release_acceptance.py` and `web/e2e/release/acceptance.spec.ts` implement the #145
gate. A candidate pin (`spec/release-candidate.schema.json`) records:

- frontend source commit, `version.json` build value and `index.html` SHA-256 (and optionally
  the WASM digest);
- node source commit, served version, binary path and SHA-256;
- `networkId`, `shardId`, block-zero hash and `devMode: true`;
- loopback frontend and node endpoints.

The runner refuses a missing or inconsistent pin with exit code 2 **before** it starts a
server or sends a deploy. It checks, in order: the clean tree and `HEAD`, the built and served
bytes, the node version and chain identity, and the node binary digest. It then runs exactly
one Playwright test with zero retries, requires exactly one deploy POST, a finalized success,
a same-block result, a final inclusion block and a recovered `rho:id:` URI, and writes
`deployments/release-acceptance-results.json`. An evidence file older than the run is
rejected: a previous run's result is never attributed to a new head.

The pin is generated at run time, not committed: a file cannot contain the SHA of the commit
that contains it. See `spec/release/candidates/README.md`.

## Limits

- No public testnet or multi-validator finality campaign.
- A node is not promised to retain deploy status forever. If it no longer reports the deploy,
  the client stays pending rather than inventing success.
- The status-only identity is weaker than a genesis pin. It is accepted for interactive
  recovery and refused by the release gate.
- `deployments/release-acceptance-results.json` from a disposable loopback chain is local
  fixture evidence, not public release authorization.

See [verification](verification.md) for the recorded counts and
[browser end-to-end](../guides/browser-e2e.md) for the commands.
