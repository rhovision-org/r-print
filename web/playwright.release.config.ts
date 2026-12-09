import { defineConfig, devices } from "@playwright/test";

/**
 * Pinned release acceptance. The Python runner builds and serves the frontend
 * and verifies the artifacts before invoking this config, so there is no
 * `webServer` here: the runner owns the server and its cleanup.
 */
export default defineConfig({
  testDir: "./e2e",
  outputDir: "test-results",
  timeout: 300_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  retries: 0,
  workers: 1,
  reporter: [
    ["list"],
    ["html", { outputFolder: "playwright-report", open: "never" }],
    ["json", { outputFile: "test-results/results.json" }],
  ],
  use: {
    baseURL: process.env.RPRINT_RELEASE_APP ?? "http://127.0.0.1:41404",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    {
      name: "release-chromium",
      testMatch: /release\/.*\.spec\.ts/,
      use: { ...devices["Desktop Chrome"] },
    },
  ],
});
