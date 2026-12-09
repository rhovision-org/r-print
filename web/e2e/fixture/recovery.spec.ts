import { test, expect } from "../support/fixture-test";

const deployId = "ab".repeat(32);
const receipt = {
  schema: "rprint.deploy-receipt/v1",
  deployId,
  signature: deployId,
  method: "addMember",
  target: "rho:id:e2e-publication",
  signedAt: 1,
  chain: {
    nodeUrl: "http://127.0.0.1:40403",
    networkId: "testnet",
    shardId: "/root",
    genesisBlockHash: "cd".repeat(32),
    identitySource: "genesis",
  },
  state: "pending",
};

test.describe("pending write recovery", () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(
      ({ key, value }) => localStorage.setItem(key, value),
      { key: `rprint.deploy-receipts.v1.${deployId}`, value: JSON.stringify(receipt) },
    );
  });

  test("shows a saved write and disables checking without live mode", async ({ page }) => {
    await page.goto("/#/deploy");
    const row = page.getByTestId("pending-receipt-row");
    await expect(row).toHaveCount(1);
    await expect(row).toHaveAttribute("data-deploy-id", deployId);
    await expect(row.getByTestId("receipt-state")).toHaveText("pending");
    await expect(row.getByTestId("receipt-genesis")).toContainText("cdcdcdcdcd");
    await expect(row.getByText("addMember", { exact: true })).toBeVisible();
    await expect(row.getByTestId("pending-check")).toBeDisabled();
    await expect(page.getByText("Live mode is required to check a node.")).toBeVisible();
  });

  test("shows an unreadable receipt without offering a resubmit", async ({ page }) => {
    await page.addInitScript(() =>
      localStorage.setItem("rprint.deploy-receipts.v1.broken", "{not json"),
    );
    await page.goto("/#/deploy");
    const broken = page.locator(
      '[data-testid="pending-receipt-row"][data-deploy-id="broken"]',
    );
    await expect(broken).toHaveCount(1);
    await expect(broken.getByText(/This receipt cannot be read/)).toBeVisible();
    await expect(broken.getByTestId("pending-check")).toHaveCount(0);
  });
});
