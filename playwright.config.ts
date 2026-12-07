import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/e2e",
  globalSetup: "./tests/e2e/global-setup.ts",
  outputDir: "test-results/",
  reporter: [["list"], ["html", { outputFolder: "playwright-report/", open: "never" }]],
  workers: 1,
  use: {
    // Must be `localhost`, not 127.0.0.1: Clerk's dev-instance handshake
    // proxies requests to http://localhost:<port>; with the server bound
    // only to 127.0.0.1 that proxy fails (socket hang up -> 500 on every
    // route). Verified empirically against the dev server.
    baseURL: "http://localhost:3100",
  },
  webServer: {
    command: "npm run dev -- --hostname localhost --port 3100",
    url: "http://localhost:3100/login",
    reuseExistingServer: false,
    timeout: 120_000,
  },
  projects: [
    {
      name: "chromium-desktop",
      use: {
        browserName: "chromium",
        viewport: { width: 1280, height: 800 },
        // Fake media devices so voice specs can record without hardware.
        launchOptions: {
          args: [
            "--use-fake-device-for-media-stream",
            "--use-fake-ui-for-media-stream",
          ],
        },
      },
    },
    {
      name: "chromium-mobile",
      use: {
        browserName: "chromium",
        viewport: { width: 390, height: 844 },
        launchOptions: {
          args: [
            "--use-fake-device-for-media-stream",
            "--use-fake-ui-for-media-stream",
          ],
        },
      },
    },
    {
      name: "firefox-desktop",
      use: { browserName: "firefox", viewport: { width: 1280, height: 800 } },
    },
    {
      name: "firefox-mobile",
      use: { browserName: "firefox", viewport: { width: 390, height: 844 } },
    },
    {
      name: "webkit-desktop",
      use: { browserName: "webkit", viewport: { width: 1280, height: 800 } },
    },
    {
      name: "webkit-mobile",
      use: { browserName: "webkit", viewport: { width: 390, height: 844 } },
    },
  ],
});
