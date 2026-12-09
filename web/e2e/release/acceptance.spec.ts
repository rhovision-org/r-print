import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { expect, test } from "@playwright/test";
import { clickSubmit, form, goHash } from "../support/ui";
import { nodeBuild } from "../support/live-env";
import {
  createKeystore,
  faucet,
  goLive,
  loseDeployResponse,
  pendingDeployIds,
  readReceipt,
  recoverThroughUi,
} from "../support/recovery";

interface Candidate {
  schema: string;
  candidate: string;
  frontend: {
    sourceSha: string;
    build: string;
    indexHtmlSha256: string;
    wasmSha256?: string;
  };
  node: {
    sourceSha: string;
    servedVersion: string;
    binaryPath: string;
    binarySha256: string;
    networkId: string;
    shardId: string;
    genesisBlockHash: string;
    devMode: true;
  };
  endpoint: { baseUrl: string; nodeUrl: string; loopback: true };
}

const pinPath = process.env.RPRINT_RELEASE_CANDIDATE;
const appBase = process.env.RPRINT_RELEASE_APP;
const nodeBase = process.env.RPRINT_RELEASE_NODE;
const evidencePath = process.env.RPRINT_RELEASE_EVIDENCE;
const headSha = process.env.RPRINT_RELEASE_HEAD ?? "";
const pinSha256 = process.env.RPRINT_RELEASE_PIN_SHA256 ?? "";

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

test("the pinned browser artifact recovers a write through finality", async ({
  page,
  request,
}) => {
  if (!pinPath || !appBase || !nodeBase || !evidencePath) {
    throw new Error(
      "run this through tools/release_acceptance.py; the pin and endpoint inputs are required",
    );
  }
  const startedAt = new Date().toISOString();
  const pin = JSON.parse(readFileSync(pinPath, "utf8")) as Candidate;

  // The served bytes, the build metadata, the node and its chain identity are
  // checked before any deploy. The Python runner checks the files and binary;
  // this test re-checks what the browser can actually fetch.
  const served = await request.get(`${appBase}/index.html`);
  expect(served.ok(), "the served frontend").toBe(true);
  expect(sha256(await served.body()), "served index.html digest").toBe(
    pin.frontend.indexHtmlSha256,
  );
  const servedVersion = await (
    await request.get(`${appBase}/version.json`)
  ).json();
  expect(servedVersion.sourceSha).toBe(pin.frontend.sourceSha);
  expect(servedVersion.build).toBe(pin.frontend.build);

  const status = await (await request.get(`${nodeBase}/api/v1/status`)).json();
  expect(status.networkId).toBe(pin.node.networkId);
  expect(status.shardId).toBe(pin.node.shardId);
  expect(status.devMode).toBe(true);
  expect(String(status.version?.node ?? "")).toContain(pin.node.servedVersion);
  const blocks = await (await request.get(`${nodeBase}/api/blocks/0/0`)).json();
  const rows = Array.isArray(blocks) ? blocks : [blocks];
  const blockZero = (rows as Array<{ blockNumber?: number; blockHash?: string }>).find(
    (block) => block.blockNumber === 0,
  );
  expect(blockZero?.blockHash).toBe(pin.node.genesisBlockHash);

  const runId = `${Date.now().toString(36)}${Math.floor(Math.random() * 1000)}`;
  const publicationId = `pub:e2e-release-${runId}`;
  await goLive(page);
  const { publicKey } = await createKeystore(page, `e2e-release-${runId}`);
  await faucet(page, request);

  const lost = loseDeployResponse(page);
  await lost.install();
  await goHash(page, "#/");
  const publication = form(page, "createPublication");
  await publication.getByLabel("Publication id", { exact: true }).fill(publicationId);
  await publication
    .getByLabel("Name hash", { exact: true })
    .fill(`name:e2e-release-${runId}`);
  await publication
    .getByLabel("Masthead hash", { exact: true })
    .fill(`masthead:e2e-release-${runId}`);
  await publication
    .getByLabel("Tagline hash", { exact: true })
    .fill(`tagline:e2e-release-${runId}`);
  await publication.getByLabel("Admin public keys", { exact: true }).fill(publicKey);
  await publication.getByLabel("Admin threshold", { exact: true }).fill("1");
  await publication
    .getByLabel("Attestation hash", { exact: true })
    .fill(`att:e2e-release-${runId}`);

  await clickSubmit(publication, "Create publication");
  await expect.poll(() => lost.posts(), { timeout: 60_000 }).toBe(1);
  await expect
    .poll(async () => (await pendingDeployIds(page)).length, { timeout: 60_000 })
    .toBe(1);
  const [deployId] = await pendingDeployIds(page);
  if (!deployId) throw new Error("no signed receipt was kept before the POST");
  expect(await readReceipt(page, deployId)).toMatchObject({ state: "pending" });

  await page.reload();
  await expect(page.getByRole("status")).toContainText("Live mode", {
    timeout: 120_000,
  });
  await lost.stopStatus();
  const receipt = await recoverThroughUi(page, deployId);
  const postCount = lost.posts();

  const blockHash = receipt.inclusion?.blockHash ?? "";
  const executed = await (
    await request.get(`${nodeBase}/api/v1/deploy-status/${deployId}`)
  ).json();
  const success = executed.ProcessedWithSuccess ?? executed.processedWithSuccess;
  const blockHashMatch = success?.block?.blockHash === blockHash;
  const finalized = await (
    await request.get(`${nodeBase}/api/is-finalized/${blockHash}`)
  ).text();
  const inclusionFinalized = JSON.parse(finalized) === true;
  const recoveredUri = Array.isArray(receipt.reply)
    ? String(receipt.reply[0] ?? "")
    : "";
  const finalizedSuccess = receipt.state === "finalized";
  const pass =
    finalizedSuccess &&
    postCount === 1 &&
    blockHashMatch &&
    inclusionFinalized &&
    Boolean(recoveredUri);

  mkdirSync(dirname(evidencePath), { recursive: true });
  writeFileSync(
    evidencePath,
    JSON.stringify(
      {
        pass,
        startedAt,
        headSha,
        pinSha256,
        candidate: pin.candidate,
        deployId,
        blockHash,
        postCount,
        finalizedSuccess,
        blockHashMatch,
        inclusionFinalized,
        recoveredUri,
        nodeBuild: await nodeBuild(request),
        frontend: pin.frontend,
        node: pin.node,
        receipt,
      },
      null,
      2,
    ) + "\n",
  );

  expect(finalizedSuccess, "the recovered receipt is finalized").toBe(true);
  expect(postCount, "exactly one admission POST").toBe(1);
  expect(blockHashMatch, "the result is read from the same inclusion block").toBe(true);
  expect(inclusionFinalized, "the inclusion block is final").toBe(true);
  expect(recoveredUri, "the recovered reply carries a URI").toMatch(/^rho:id:/);
  await goHash(page, `#/publication/${encodeURIComponent(recoveredUri)}`);
  await expect(page.getByTestId("publication-status")).toBeVisible({
    timeout: 60_000,
  });
});
