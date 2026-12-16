/**
 * A consistent copy of the live database, taken on the server (Phase 3H,
 * decision C).
 *
 * It runs inside the container - `fly ssh console -C "..."` - and writes the
 * copy next to the database on the volume, where `fly ssh sftp get` can
 * fetch it. `pnpm backup` does both and is the command the owner actually
 * runs; this half exists because the database is in WAL mode, so the newest
 * climbs live in a second file and a plain copy of the first one would
 * quietly be out of date.
 *
 * It opens the database a second time rather than asking the running server
 * for the copy, which is deliberate: a backup that needs the web server to be
 * healthy is a backup you cannot take when you most want one.
 */
import { fileURLToPath } from "node:url";
import { setting } from "../src/config.js";
import { Store } from "../src/db.js";

/**
 * The database path alone, read straight from the environment rather than
 * through `loadConfig`.
 *
 * `loadConfig` is the **server's** configuration and refuses to produce one
 * in production without every secret. Taking a copy of a file needs none of
 * them, and a backup that failed because a code was missing would be a
 * backup that failed exactly when the owner was trying to change one.
 */
const databasePath =
  setting(process.env, "DB") ??
  fileURLToPath(new URL("../../../data/sui-jump.db", import.meta.url));

const destination = process.argv[2] ?? "/data/download.db";

const store = new Store(databasePath);
try {
  await store.backupTo(destination);
  console.log(`cosmic-jump: copied ${databasePath} to ${destination}`);
} finally {
  store.close();
}
