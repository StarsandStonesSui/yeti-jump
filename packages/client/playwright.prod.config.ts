import { fileURLToPath } from "node:url";
import { defineConfig, devices } from "@playwright/test";

const workspaceRoot = fileURLToPath(new URL("../..", import.meta.url));

/**
 * The same browser suite, against the **production build served by the
 * verifier** (Phase 3H, milestone 1's acceptance criterion).
 *
 *   pnpm test:browser:prod
 *
 * `playwright.config.ts` runs the specs against the dev server, which is what
 * to use while working: it is faster, it hot-reloads, and a failure points at
 * a line of source. This config runs the same specs against the artefact that
 * will actually be published - a minified bundle with hashed names, served by
 * the real server over the real static path - which is a different thing and
 * can fail in ways the dev run cannot: a stripped `import.meta.env.DEV`
 * branch, a missing `public/` file, a wrong content type.
 *
 * Two pieces make it possible, both documented where they live:
 * `src/main.ts`'s debug handle is in the production bundle, and the server
 * serves `scripts/test-modules.ts`'s bundle for the specs' `.ts` imports.
 *
 * Firefox cannot launch here, as in the dev config; Chromium and WebKit must
 * both pass.
 */
export default defineConfig({
  testDir: "./browser",
  fullyParallel: true,
  reporter: process.env.CI ? "github" : "list",
  timeout: 60_000,
  use: {
    baseURL: "http://127.0.0.1:5174",
  },
  webServer: {
    // Builds the client, checks the bundle for disclosures (the client's own
    // build script does that), builds the suite's helper module, and serves
    // the lot from the verifier.
    command:
      "pnpm build:client && pnpm build:test-modules && node --import tsx packages/verifier/scripts/serve-suite.ts",
    cwd: workspaceRoot,
    url: "http://127.0.0.1:5174/healthz",
    reuseExistingServer: true,
    timeout: 300_000,
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "firefox", use: { ...devices["Desktop Firefox"] } },
    { name: "webkit", use: { ...devices["Desktop Safari"] } },
  ],
});
