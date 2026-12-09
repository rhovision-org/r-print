import { expect, test } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { clickSubmit, form, goHash } from "../support/ui";
import { LIVE_ENABLED, nodeBuild, nodeUrl, repoRoot } from "../support/live-env";
import {
  createKeystore,
  faucet,
  goLive,
  loseDeployResponse,
  pendingDeployIds,
  readReceipt,
  recoverThroughUi,
} from "../support/recovery";

test("a lost deploy response is recovered from its saved receipt", async ({
  page,
  request,
}) => {
  test.skip(
    !LIVE_ENABLED,
    "set RPRINT_E2E_LIVE=1 with a healthy devnet; use make web-e2e-live",
  );

  const runId = `${Date.now().toString(36)}${Math.floor(Math.random() * 1000)}`;
  const publicationId = `pub:e2e-recovery-${runId}`;

  await goLive(page);
  const { publicKey } = await createKeystore(page, `e2e-recovery-${runId}`);
  await faucet(page, request);

  const lost = loseDeployResponse(page);
  await lost.install();
  await goHash(page, "#/");
  const publication = form(page, "createPublication");
  await publication.getByLabel("Publication id", { exact: true }).fill(publicationId);
  await publication
    .getByLabel("Name hash", { exact: true })
    .fill(`name:e2e-recovery-${runId}`);
  await publication
    .getByLabel("Masthead hash", { exact: true })
    .fill(`masthead:e2e-recovery-${runId}`);
  await publication
    .getByLabel("Tagline hash", { exact: true })
    .fill(`tagline:e2e-recovery-${runId}`);
  await publication
    .getByLabel("Admin public keys", { exact: true })
    .fill(publicKey);
  await publication.getByLabel("Admin threshold", { exact: true }).fill("1");
  await publication
    .getByLabel("Attestation hash", { exact: true })
    .fill(`att:e2e-recovery-${runId}`);

  await clickSubmit(publication, "Create publication");
  await expect.poll(() => lost.posts(), { timeout: 60_000 }).toBe(1);
  await expect
    .poll(async () => (await pendingDeployIds(page)).length, { timeout: 60_000 })
    .toBe(1);
  const [deployId] = await pendingDeployIds(page);
  if (!deployId) throw new Error("the signed receipt was not kept before the POST");
  expect(await readReceipt(page, deployId)).toMatchObject({ state: "pending" });

  // The browser gets no settlement reply. Reload as a person would, then resume
  // the saved signature by its deploy id.
  await page.reload();
  await expect(page.getByRole("status")).toContainText("Live mode", {
    timeout: 120_000,
  });
  await lost.stopStatus();
  const receipt = await recoverThroughUi(page, deployId);

  expect(receipt.state).toBe("finalized");
  expect(receipt.inclusion?.variant).toBe("success");
  expect(lost.posts(), "recovery never submits again").toBe(1);

  const blockHash = receipt.inclusion?.blockHash;
  if (!blockHash) throw new Error("the finalized receipt has no inclusion block");
  const status = (await (
    await request.get(`${nodeUrl}/api/v1/deploy-status/${deployId}`)
  ).json()) as Record<string, unknown>;
  const success =
    (status.ProcessedWithSuccess ?? status.processedWithSuccess) as
      | { block?: { blockHash?: string } }
      | undefined;
  expect(success?.block?.blockHash, "the result is read from the same block").toBe(
    blockHash,
  );
  const finalized = await (
    await request.get(`${nodeUrl}/api/is-finalized/${blockHash}`)
  ).text();
  expect(JSON.parse(finalized), "the inclusion block is final").toBe(true);

  const uri = Array.isArray(receipt.reply) ? receipt.reply[0] : undefined;
  expect(typeof uri, "the recovered reply carries the publication URI").toBe("string");
  await goHash(page, `#/publication/${encodeURIComponent(String(uri))}`);
  await expect(page.getByTestId("publication-status")).toBeVisible({
    timeout: 60_000,
  });

  const directory = resolve(repoRoot(), "deployments");
  mkdirSync(directory, { recursive: true });
  const evidence = {
    pass: true,
    recordedAt: new Date().toISOString(),
    nodeUrl,
    nodeBuild: await nodeBuild(request),
    deployId,
    blockHash,
    postCount: lost.posts(),
    publicationUri: uri,
    receipt,
  };
  writeFileSync(
    resolve(directory, "browser-e2e-recovery.json"),
    JSON.stringify(evidence, null, 2) + "\n",
  );
});
