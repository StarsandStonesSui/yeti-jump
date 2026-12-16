import { fileURLToPath } from "node:url";
import { defineConfig, devices } from "@playwright/test";

const workspaceRoot = fileURLToPath(new URL("../..", import.meta.url));

/**
 * The cross-engine suite (spec 8.3). This is the test that catches a stray
 * float: the same core, in Chromium, Firefox and WebKit, must produce the trace
 * hashes Node produced.
 */
export default defineConfig({
  testDir: "./browser",
  fullyParallel: true,
  reporter: process.env.CI ? "github" : "list",
  timeout: 60_000,
  use: {
    baseURL: "http://127.0.0.1:5173",
  },
  webServer: {
    command: "node packages/client/node_modules/vite/bin/vite.js --config packages/client/vite.config.ts",
    cwd: workspaceRoot,
    url: "http://127.0.0.1:5173",
    reuseExistingServer: true,
    timeout: 120_000,
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "firefox", use: { ...devices["Desktop Firefox"] } },
    { name: "webkit", use: { ...devices["Desktop Safari"] } },
  ],
});
