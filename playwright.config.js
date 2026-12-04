// @ts-check
import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/e2e",
  globalTeardown: "./tests/e2e/global-teardown.js",
  // Spec files run in parallel against one local D1, so specs that assert on
  // comments filter to their own (onlyMyComments). Tests within a file stay in order.
  fullyParallel: false,
  workers: 4,
  retries: 0,
  reporter: "list",
  use: {
    baseURL: "http://localhost:8799",
    trace: "retain-on-failure",
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
  ],
  webServer: {
    command: "npm run test:e2e:server",
    url: "http://localhost:8799",
    reuseExistingServer: !process.env.CI,
    timeout: 120 * 1000,
  },
});
