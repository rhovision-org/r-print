# Release candidate pins

A pinned release acceptance compares the artifacts that are actually served with an
explicit candidate record **before** any deploy leaves the browser. The pin is not
committed with a live commit hash: it is generated at run time (a file cannot contain the
SHA of the commit that contains it). Commit only this schema, the example template and the
generation recipe.

The schema is [`spec/release-candidate.schema.json`](../../release-candidate.schema.json).
Required fields:

| Field | Meaning |
|---|---|
| `candidate` | A human-readable name for the reviewed build |
| `frontend.sourceSha` | Full 40-hex commit used to build the served app |
| `frontend.build` | The short build value in `dist/version.json` |
| `frontend.indexHtmlSha256` | SHA-256 of the served `index.html` |
| `frontend.wasmSha256` | Optional SHA-256 of the served WASM module |
| `node.sourceSha` | Full 40-hex source commit of the node binary |
| `node.servedVersion` | The version string the node reports |
| `node.binaryPath` | Path inside the binary/container used for the digest |
| `node.binarySha256` | SHA-256 of the node binary |
| `node.networkId`, `node.shardId`, `node.genesisBlockHash` | Chain identity, including block zero |
| `node.devMode` | Must be `true` |
| `endpoint.baseUrl` | The loopback address serving the built frontend |
| `endpoint.nodeUrl` | The loopback node address |
| `endpoint.loopback` | Must be `true` |

## Generate a pin

1. Build the candidate with the exact source commit:
   `RPRINT_BUILD_SHA=$(git rev-parse HEAD) npm --prefix web run build`
2. Serve `web/dist` on `127.0.0.1`.
3. Start a fresh, disposable node with a funded fixture wallet and read:
   - `GET /api/v1/status` for `networkId`, `shardId`, `devMode`, and `version.node`;
   - `GET /api/blocks/0/0` (fall back to `0/1`) for the genesis `blockHash`;
   - `/version` or the status `version.node` for `servedVersion`.
4. Hash `web/dist/index.html`, `web/dist/version.json`, the node binary at
   `node.binaryPath`, and write the JSON record.

Run it with:

```sh
RPRINT_NODE_BINARY=/path/to/rnode \
  make web-e2e-release-acceptance PIN=/path/to/release-candidate.json
```

`make` refuses to run without `PIN`. The runner refuses missing or inconsistent pins with
exit code 2 before it starts a server or sends a deploy. A successful run writes
`deployments/release-acceptance-results.json`; that local fixture evidence is not a public
testnet or Pages authorization.
