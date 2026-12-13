import { defineConfig } from "@playwright/test";

// End-to-end tests (T22): a real browser against the real app, with the test-only login instead of
// LINE. `npm run e2e` starts its own server (scripts/e2e-server.ts) on port 5199 with a throw-away
// database. Locally the Google Chrome that is already installed is used (nothing to download); CI
// installs Playwright's Chromium (.github/workflows/ci.yml).
const onCi = Boolean(process.env.CI);

export default defineConfig({
  testDir: "./e2e",
  // Each test logs in as its own user, so tests do not depend on each other.
  fullyParallel: true,
  forbidOnly: onCi,
  retries: onCi ? 1 : 0,
  reporter: onCi ? [["github"], ["list"]] : "list",
  use: {
    baseURL: "http://localhost:5199",
    // Mobile first: the app is made for a phone screen.
    viewport: { width: 390, height: 844 },
    locale: "ja-JP",
    timezoneId: "Asia/Tokyo",
    trace: "retain-on-failure",
    ...(onCi ? {} : { channel: "chrome" }),
  },
  webServer: {
    command: "node scripts/e2e-server.ts",
    url: "http://localhost:5199/api/health",
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
