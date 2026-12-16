/**
 * The whole game, on this PC, the way the server runs it (Phase 3H,
 * milestone 1).
 *
 *   pnpm play
 *
 * That one command builds the client and starts this, which serves the built
 * client and the API from a single address - exactly as the real server will.
 * It is here so the owner can try a change before publishing it to their
 * friends.
 *
 * Two things are deliberately **not** like the real server, and both are
 * printed when it starts:
 *
 * - it runs in development mode, with the development signing key, because a
 *   real key would have to be either invented here or kept in the repository,
 *   and ground rule 3 rules out the second;
 * - it keeps its own database, `data/playtest-local.db`, so nothing you do
 *   while trying things out can reach the leaderboard your friends play on.
 */
import { fileURLToPath } from "node:url";
import { existsSync } from "node:fs";

const client = fileURLToPath(new URL("../../client", import.meta.url));
const dist = `${client}/dist`;
const data = fileURLToPath(new URL("../../../data", import.meta.url));

if (!existsSync(`${dist}/index.html`)) {
  console.error("");
  console.error("The game has not been built yet, so there is nothing to serve.");
  console.error("");
  console.error("Run this instead, which builds it first and then starts it:");
  console.error("");
  console.error("    pnpm play");
  console.error("");
  process.exit(1);
}

const port = process.env.COSMIC_JUMP_PORT ?? "8080";

process.env.COSMIC_JUMP_ENV = "development";
process.env.COSMIC_JUMP_CLIENT_DIR = dist;
/**
 * The admin replay viewer (amendment 8.6.5), if it has been built.
 *
 * Pointed at rather than required: it is a separate build (`pnpm build:admin`)
 * and a local run that only wants to try the game should not fail for want of
 * it. Without it the viewer's page says what to run.
 */
if (existsSync(`${client}/dist-admin/replay.js`)) {
  process.env.COSMIC_JUMP_ADMIN_BUNDLE =
    process.env.COSMIC_JUMP_ADMIN_BUNDLE ?? `${client}/dist-admin/replay.js`;
}
process.env.COSMIC_JUMP_DB = process.env.COSMIC_JUMP_DB ?? `${data}/playtest-local.db`;
process.env.COSMIC_JUMP_HOST = process.env.COSMIC_JUMP_HOST ?? "127.0.0.1";
process.env.COSMIC_JUMP_PORT = port;
process.env.COSMIC_JUMP_LOG_LEVEL = process.env.COSMIC_JUMP_LOG_LEVEL ?? "warn";

await import("../src/index.js");

console.log("");
console.log("  Cosmic Jump is running on this PC.");
console.log("");
console.log(`  Open this in your browser:   http://localhost:${port}`);
// Phase 3J, decision F: the address is the website now, and the game is one
// click away behind Play - or straight at this address, for a quick look.
console.log(`  Straight to the game:        http://localhost:${port}/play`);
console.log("");
console.log("  This is the real thing: the built game, served by the real server, from");
console.log("  one address - the same arrangement your friends will play on. It is not");
console.log("  on the internet, so nobody else can reach it.");
console.log("");
console.log("  Its scores are kept in their own file (data/playtest-local.db), separate");
console.log("  from the published game, and it signs with a development key, so nothing");
console.log("  you do here can reach the leaderboard your friends play on.");
console.log("");
console.log("  To stop it, click this window and press Ctrl+C.");
console.log("");
