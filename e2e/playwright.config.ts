import { defineConfig, devices } from "@playwright/test";

// What runs on a site meets every visitor's browser, so it is always tried in three. The console is
// tried in one, and in all three with ALL_BROWSERS=1, before a release or after changing how its
// pages load, print or download.
const all = !!process.env["ALL_BROWSERS"];
const others = all ? {} : { testIgnore: "console.spec.ts" };

export default defineConfig({
  testDir: "tests",
  fullyParallel: true,
  // More than this and they wait on each other, and time out on a busy machine.
  workers: 3,
  reporter: "list",
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "firefox", use: { ...devices["Desktop Firefox"] }, ...others },
    { name: "webkit", use: { ...devices["Desktop Safari"] }, ...others },
  ],
});
