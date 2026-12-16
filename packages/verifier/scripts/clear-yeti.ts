/**
 * The Yeti blank slate: back up, then clear (amendment 8.11, Y1 ground rule 5).
 *
 *   node --import tsx packages/verifier/scripts/clear-yeti.ts            # a dry run
 *   node --import tsx packages/verifier/scripts/clear-yeti.ts --clear    # for real
 *
 * It runs **on the server**, inside the container, the way `snapshot.ts` does:
 *
 *   fly ssh console --app <app> -C "node --import tsx packages/verifier/scripts/clear-yeti.ts --clear"
 *
 * Why the Yeti rows go at all: from Y1 a Yeti run belongs to a wallet, and the
 * boards hold one entry per wallet. The rows already stored belong to no
 * wallet, so a board mixing the two would have rows nobody can open a profile
 * for. The owner's decision is a blank slate holding only verified,
 * wallet-connected runs.
 *
 * **Nothing is removed before a backup exists.** Two backups, in fact, because
 * they answer different questions:
 *
 * - a **whole-database copy** beside the database on the volume, taken with
 *   SQLite's own online backup, because the database runs in WAL mode and a
 *   file copy would be missing the newest climbs. This is the one to restore
 *   from;
 * - a **JSON file of every Yeti row**, including the rejected ones and the
 *   ones with no wallet, because a restore is a blunt instrument and the
 *   likelier question a year from now is "what did that run score".
 *
 * Both go beside the database, which on the host is the mounted volume, and
 * both paths are printed so the owner can write them down. **If either cannot
 * be written, nothing is cleared**: the backup is not a courtesy, it is the
 * ground rule.
 *
 * It touches `runs` and only climb 10. Cosmic Jump's runs, the wallet
 * sessions, the feedback and the crash reports are not read and not written,
 * so a player signed in on their phone is still signed in afterwards.
 *
 * The work is a function so that a test can run it against a copy of a
 * database and check the backups before and the rows after - which is Y1
 * milestone 2's acceptance criterion, and not something to find out for the
 * first time on the live server.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Mode } from "@cosmic-jump/core";
import { setting } from "../src/config.js";
import { type SubmittedRun, Store } from "../src/db.js";
import { YetiState } from "../src/yetiState.js";

export interface ClearResult {
  /** How many Yeti rows there were, and how many of those were accepted. */
  rows: number;
  accepted: number;
  /** Distinct wallets on them. */
  wallets: number;
  /** Where the whole-database copy went, or null on a dry run. */
  copyPath: string | null;
  /** Where the JSON of every Yeti row went, or null on a dry run. */
  rowsPath: string | null;
  /** How many rows were removed. Zero on a dry run. */
  removed: number;
}

/**
 * Backs up and then clears one climb's rows. Called with `clear: false` it
 * reports what it would do and writes nothing at all.
 *
 * `now` is injected so a test's file names are predictable.
 */
export const clearClimb = async (
  databasePath: string,
  options: {
    clear: boolean;
    climb?: number;
    now?: () => Date;
    /**
     * Y3 (§8.9.9): only rows created before this moment, unix ms. The
     * Mainnet reset passes the moment the server first ran on Mainnet.
     */
    before?: number;
    /** Where the backups go, and what they are called. Beside the database by default. */
    backupDir?: string;
    prefix?: string;
  } = { clear: false },
): Promise<ClearResult> => {
  const climb = options.climb ?? Mode.YETI;
  const before = options.before ?? Number.MAX_SAFE_INTEGER;
  const home = options.backupDir ?? dirname(databasePath);
  const prefix = options.prefix ?? "yeti";
  const stamp = (options.now ?? (() => new Date()))().toISOString().replace(/[:.]/g, "-");

  const store = new Store(databasePath);
  try {
    const rows = store.runsForBackup(climb).filter((run) => run.createdAt < before);
    const wallets = new Set(
      rows.map((run) => run.walletAddress).filter((address) => address !== ""),
    );
    const accepted = rows.filter((run) => run.rejection === null).length;
    const summary = { rows: rows.length, accepted, wallets: wallets.size };

    if (!options.clear) {
      return { ...summary, copyPath: null, rowsPath: null, removed: 0 };
    }

    // The backups first, both of them. A failure here throws, which is the
    // point: the rows must not go before the copy exists.
    const copyPath = join(home, `${prefix}-backup-${stamp}.db`);
    const rowsPath = join(home, `${prefix}-rows-${stamp}.json`);
    mkdirSync(home, { recursive: true });
    await store.backupTo(copyPath);
    writeFileSync(
      rowsPath,
      `${JSON.stringify(
        {
          takenAt: new Date().toISOString(),
          database: databasePath,
          climb,
          ...(options.before === undefined ? {} : { before: options.before }),
          ...summary,
          /**
           * Every column of every row, the tapes included. A tape is what
           * makes a run replayable, so a backup without them would be a list
           * of scores rather than a copy of the runs.
           */
          runs: rows,
        },
        null,
        2,
      )}\n`,
    );

    /**
     * **The backup is read back before anything goes** (Y3 ground rule 6): the
     * copy opens, and holds every row about to be removed. A copy that cannot
     * be read is not a backup, and nothing is removed.
     */
    const copy = new Store(copyPath);
    try {
      const held = new Set(copy.runsForBackup(climb).map((run) => run.id));
      const missing = rows.filter((run) => !held.has(run.id));
      if (missing.length > 0) {
        throw new Error(`the backup is missing ${missing.length} of the rows; nothing was removed`);
      }
    } finally {
      copy.close();
    }
    const written = JSON.parse(readFileSync(rowsPath, "utf8")) as { runs: unknown[] };
    if (written.runs.length !== rows.length) {
      throw new Error("the JSON backup does not hold every row; nothing was removed");
    }

    const removed = store.deleteRunsOfClimb(climb, before);
    return { ...summary, copyPath, rowsPath, removed };
  } finally {
    store.close();
  }
};

/**
 * Puts rows from a JSON backup back (Y3, §8.9.9: "the backup can be restored
 * with the reset script's --restore"). A row already there is left alone, so
 * running it twice is harmless. Returns how many went back.
 */
export const restoreRows = (databasePath: string, rowsPath: string): number => {
  const backup = JSON.parse(readFileSync(rowsPath, "utf8")) as { runs: SubmittedRun[] };
  const store = new Store(databasePath);
  try {
    let restored = 0;
    store.handle.transaction(() => {
      for (const run of backup.runs) {
        if (store.hasRun(run.id)) continue;
        store.insertRun(run);
        restored += 1;
      }
    })();
    return restored;
  } finally {
    store.close();
  }
};

/** When this database first ran Yeti Jump on Mainnet, or null if it never has. */
export const mainnetSince = (databasePath: string): number | null => {
  const store = new Store(databasePath);
  try {
    const since = new YetiState(store.handle).get("network_since:mainnet");
    return since === null ? null : Number(since);
  } finally {
    store.close();
  }
};

const invoked = (process.argv[1] ?? "").replace(/\\/g, "/");
if (invoked.endsWith("clear-yeti.ts")) {
  /**
   * The database path straight from the environment, not through
   * `loadConfig`: that is the **server's** configuration and refuses to
   * produce one in production without every secret. Clearing rows needs none
   * of them.
   */
  const databasePath =
    setting(process.env, "DB") ??
    fileURLToPath(new URL("../../../data/sui-jump.db", import.meta.url));
  const argument = (name: string): string | null => {
    const at = process.argv.indexOf(name);
    return at === -1 ? null : (process.argv[at + 1] ?? null);
  };

  const restore = argument("--restore");
  if (restore !== null) {
    const restored = restoreRows(databasePath, restore);
    console.log("");
    console.log(`  Restored ${restored} Yeti ${restored === 1 ? "row" : "rows"} from ${restore}.`);
    console.log("  Rows already in the database were left as they were.");
    console.log("");
    process.exit(0);
  }

  /**
   * `--mainnet-reset` (Y3, §8.9.9): Yeti rows from before the server first
   * ran on Mainnet, backed up into `backups/` beside the database as
   * `yeti-testnet-…`. It refuses if the server has never run on Mainnet,
   * because then there is no line to draw.
   */
  const reset = process.argv.includes("--mainnet-reset");
  let before: number | undefined;
  if (reset) {
    const since = mainnetSince(databasePath);
    if (since === null) {
      console.error("  This server has never run Yeti Jump on Mainnet, so there is nothing to reset to.");
      process.exit(1);
    }
    before = since;
  }
  const clear = process.argv.includes("--clear");
  const result = await clearClimb(databasePath, {
    clear,
    ...(before === undefined
      ? {}
      : { before, backupDir: join(dirname(databasePath), "backups"), prefix: "yeti-testnet" }),
  });

  console.log("");
  console.log(`  Database:        ${databasePath}`);
  console.log(
    `  Yeti rows:       ${result.rows} (${result.accepted} accepted, ${result.rows - result.accepted} rejected)`,
  );
  console.log(`  Wallets on them: ${result.wallets}`);
  if (before !== undefined) {
    console.log(`  Only rows from before: ${new Date(before).toISOString()} (the switch to Mainnet)`);
  }
  console.log("");
  if (!clear) {
    console.log("  This was a DRY RUN. Nothing was backed up and nothing was cleared.");
    console.log("  Add --clear to take the backups and clear the rows.");
    console.log("");
  } else {
    console.log(`  Backed up the whole database to:  ${result.copyPath}`);
    console.log(`  Backed up every Yeti row to:      ${result.rowsPath}`);
    console.log(`  Cleared ${result.removed} Yeti ${result.removed === 1 ? "row" : "rows"}.`);
    console.log("");
    console.log("  Cosmic Jump's runs, the wallet sessions, the feedback and the crash");
    console.log("  reports were not touched.");
    console.log("");
  }
}
