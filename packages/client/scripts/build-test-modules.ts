/**
 * Builds the browser suite's test-helper module (Phase 3H, milestone 1).
 *
 *   pnpm build:test-modules
 *
 * One ES module at `packages/client/dist-test/test-modules.js`, which the
 * production server serves for any `.ts` request while
 * `COSMIC_JUMP_TEST_MODULES` points at it. See `scripts/test-modules.ts` for why
 * it exists and `src/static.ts` for how it is served.
 *
 * It is built with the same Vite that builds the client, so the browser runs
 * the same TypeScript, transformed the same way, that the dev run transforms
 * on demand. Not minified: a stack trace from a failing spec should name
 * something.
 */
import { fileURLToPath } from "node:url";
import { build } from "vite";

const here = fileURLToPath(new URL(".", import.meta.url));
const client = fileURLToPath(new URL("..", import.meta.url));

export const buildTestModules = async (): Promise<string> => {
  await build({
    root: client,
    configFile: false,
    logLevel: "warn",
    // Nothing is published from here, so the copied art would be a second
    // copy of `public/` on disk for no reason.
    publicDir: false,
    // The workspace packages are TypeScript source, linked rather than built.
    resolve: { preserveSymlinks: false },
    build: {
      target: "es2022",
      outDir: "dist-test",
      emptyOutDir: true,
      minify: false,
      sourcemap: false,
      lib: {
        entry: `${here}test-modules.ts`,
        formats: ["es"],
        fileName: () => "test-modules.js",
      },
    },
  });
  return `${client}dist-test/test-modules.js`;
};

const invoked = (process.argv[1] ?? "").replace(/\\/g, "/");
if (invoked.endsWith("build-test-modules.ts")) {
  const written = await buildTestModules();
  console.log(`cosmic-jump: test helper module built at ${written}`);
}
