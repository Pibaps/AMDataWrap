import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  testMatch: /v5-exhaustive\.spec\.ts/,
  timeout: 300_000,
  retries: 0,
  use: {
    baseURL: "http://127.0.0.1:5179",
    channel: "msedge",
    headless: false,
    viewport: { width: 1440, height: 900 },
    actionTimeout: 8_000,
    navigationTimeout: 15_000,
    screenshot: "only-on-failure",
  },
});
