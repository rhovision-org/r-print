import { expect, type APIRequestContext, type Page } from "@playwright/test";
import { goHash } from "./ui";
import {
  height,
  manifestJson,
  nodeUrl,
  password as defaultPassword,
  rootUri,
} from "./live-env";

export const RECEIPT_PREFIX = "rprint.deploy-receipts.v1.";

export interface StoredReceipt {
  deployId: string;
  state: "pending" | "finalized" | "refused" | "failed" | "rejected";
  inclusion?: { blockHash: string; blockNumber: number; variant: "success" | "error" };
  reply?: unknown[];
  reason?: string;
  error?: string;
}

/** Start in fixture mode and switch the same page to a live node. */
export async function goLive(page: Page): Promise<void> {
  await page.goto("/#/network");
  await expect(page.getByRole("status")).toContainText("Fixture mode");
  await page.getByLabel("Node URL", { exact: true }).fill(nodeUrl);
  await page.getByTestId("manifest-input").fill(manifestJson());
  await page.getByRole("button", { name: "Use root_uri" }).click();
  await expect(page.getByLabel("Root URI", { exact: true })).toHaveValue(rootUri());
  await page.getByRole("button", { name: "Save settings" }).click();
  await page
    .getByRole("combobox", { name: "Client mode", exact: true })
    .selectOption("live");
  await expect(page.getByRole("status")).toContainText("Live mode", {
    timeout: 120_000,
  });
  await expect(page.getByTestId("boot-error")).toHaveCount(0);
}

export async function createKeystore(
  page: Page,
  label: string,
): Promise<{ address: string; publicKey: string }> {
  await goHash(page, "#/keystore");
  const create = page.getByTestId("form-keystoreCreate");
  await create.getByLabel("Label", { exact: true }).fill(label);
  await create.getByLabel("Password", { exact: true }).fill(defaultPassword);
  await create.getByRole("button", { name: "Create", exact: true }).click();
  await expect(page.getByTestId("keystore-message")).toContainText("Created", {
    timeout: 120_000,
  });
  const address = (await page.getByTestId("session-address").textContent()) ?? "";
  const publicKey = (await page.getByTestId("session-public-key").textContent()) ?? "";
  expect(address).not.toBe("—");
  expect(publicKey).not.toBe("—");
  return { address, publicKey };
}

export async function faucet(page: Page, request: APIRequestContext): Promise<void> {
  await goHash(page, "#/network");
  const start = await height(request);
  await page.getByRole("button", { name: "Request 30 REV" }).click();
  await expect(page.getByTestId("faucet-result")).toBeVisible({ timeout: 60_000 });
  await expect
    .poll(async () => height(request), {
      timeout: 60_000,
      intervals: [1_000, 2_000, 5_000],
    })
    .toBeGreaterThanOrEqual(start + 2);
}

export interface LostResponse {
  install: () => Promise<void>;
  posts: () => number;
  stopStatus: () => Promise<void>;
}

/**
 * Let the real node admit the POST, then drop the HTTP response and fail every
 * status read. The browser must keep the signed receipt and recover by id.
 */
export function loseDeployResponse(page: Page): LostResponse {
  let posts = 0;
  const deployRoute = "**/api/v1/deploy";
  const statusRoute = "**/api/v1/deploy-status/**";
  return {
    install: async () => {
      await page.route(deployRoute, async (route) => {
        posts += 1;
        await route.fetch();
        await route.abort();
      });
      await page.route(statusRoute, (route) => route.abort());
    },
    posts: () => posts,
    stopStatus: () => page.unroute(statusRoute),
  };
}

export async function pendingDeployIds(page: Page): Promise<string[]> {
  return page.evaluate(
    ({ prefix }) =>
      Object.keys(localStorage)
        .filter((key) => key.startsWith(prefix))
        .map((key) => key.slice(prefix.length)),
    { prefix: RECEIPT_PREFIX },
  );
}

export async function readReceipt(
  page: Page,
  deployId: string,
): Promise<StoredReceipt | null> {
  return page.evaluate(
    ({ prefix, id }) => {
      const raw = localStorage.getItem(prefix + id);
      return raw ? (JSON.parse(raw) as StoredReceipt) : null;
    },
    { prefix: RECEIPT_PREFIX, id: deployId },
  );
}

/** Wait until the recovery page has finalized the saved write. */
export async function recoverThroughUi(page: Page, deployId: string): Promise<StoredReceipt> {
  await goHash(page, "#/deploy");
  const row = page.locator(
    `[data-testid="pending-receipt-row"][data-deploy-id="${deployId}"]`,
  );
  await expect(row).toHaveCount(1, { timeout: 60_000 });
  await row.getByTestId("pending-check").click();
  await expect
    .poll(
      async () => {
        const receipt = await readReceipt(page, deployId);
        return receipt?.state ?? "missing";
      },
      { timeout: 180_000, intervals: [1_000, 2_000, 5_000] },
    )
    .not.toBe("pending");
  const receipt = await readReceipt(page, deployId);
  if (!receipt) throw new Error(`the recovered receipt ${deployId} disappeared`);
  return receipt;
}
