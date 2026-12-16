/**
 * The production server, for the browser suite to run against (Phase 3H,
 * milestone 1).
 *
 *   pnpm serve:suite
 *
 * It starts the **real** entry point - `src/index.ts`, the same file the
 * container runs - with three settings a test run needs and production never
 * has:
 *
 * - the built client, served from this origin, which is the thing under test;
 * - the test-helper module, so the specs' `.ts` imports resolve (see
 *   `src/static.ts`); the config refuses this setting in production;
 * - an in-memory database, because the suite's fake verifier answers every
 *   `/v1` route itself, so nothing here should ever be written to disk.
 *
 * `playwright.prod.config.ts` runs it. Nothing else should.
 */
import { fileURLToPath } from "node:url";

const client = fileURLToPath(new URL("../../client", import.meta.url));

process.env.COSMIC_JUMP_ENV = "development";
process.env.COSMIC_JUMP_CLIENT_DIR = `${client}/dist`;
process.env.COSMIC_JUMP_TEST_MODULES = `${client}/dist-test/test-modules.js`;
process.env.COSMIC_JUMP_DB = ":memory:";
process.env.COSMIC_JUMP_HOST = "127.0.0.1";
process.env.COSMIC_JUMP_PORT = process.env.COSMIC_JUMP_PORT ?? "5174";
process.env.COSMIC_JUMP_LOG_LEVEL = process.env.COSMIC_JUMP_LOG_LEVEL ?? "warn";
// No secret: nothing signed here outlives the run, so the development key is
// the honest choice, and `loadConfig` says so out loud.

await import("../src/index.js");
