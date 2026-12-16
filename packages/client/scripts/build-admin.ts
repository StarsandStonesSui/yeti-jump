/**
 * Builds the admin replay viewer (amendment 8.6.5).
 *
 *   pnpm build:admin
 *
 * One ES module at `packages/client/dist-admin/replay.js`, which is
 * **deliberately outside `dist`** - the directory the static handler serves -
 * so that nothing about the viewer is fetchable by a player. The admin route
 * reads it from here and serves it behind the admin code, which is the same
 * shape `dist-test/test-modules.js` already has.
 *
 * Built with the same Vite that builds the game, so the viewer runs the same
 * renderer and the same simulation the player did. Not minified: this is a
 * tool, and a stack trace from it should name something.
 */
import { fileURLToPath } from "node:url";
import { build } from "vite";

const client = fileURLToPath(new URL("..", import.meta.url));

export const buildAdminViewer = async (): Promise<string> => {
  await build({
    root: client,
    configFile: false,
    logLevel: "warn",
    // Nothing is published from here: the viewer is served from one file, and
    // the art it draws comes from the game's own public build at the same
    // origin.
    publicDir: false,
    resolve: { preserveSymlinks: false },
    define: {
      // `render.ts` and what it imports may read it; the viewer itself never
      // records a tape, so the value is only ever displayed.
      __CLIENT_BUILD__: JSON.stringify(process.env.COSMIC_JUMP_BUILD ?? "admin"),
    },
    build: {
      target: "es2022",
      outDir: "dist-admin",
      emptyOutDir: true,
      minify: false,
      sourcemap: false,
      lib: {
        entry: `${client}admin/replay.ts`,
        formats: ["es"],
        fileName: () => "replay.js",
      },
    },
  });
  return `${client}dist-admin/replay.js`;
};

const invoked = (process.argv[1] ?? "").replace(/\\/g, "/");
if (invoked.endsWith("build-admin.ts")) {
  const written = await buildAdminViewer();
  console.log(`cosmic-jump: admin replay viewer built at ${written}`);
}
