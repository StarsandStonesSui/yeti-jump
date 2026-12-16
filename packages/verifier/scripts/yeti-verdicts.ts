/**
 * What shadow mode has decided about the Yeti runs so far (amendment 8.6.3).
 *
 *   node --import tsx packages/verifier/scripts/yeti-verdicts.ts [how many]
 *
 * On the server, the way the clearing script runs:
 *
 *   fly ssh console --app <app> -C "node --import tsx packages/verifier/scripts/yeti-verdicts.ts"
 *
 * **It reads and prints. It changes nothing**, enforces nothing and is not
 * reachable over the web: shadow mode is a verdict stored beside each run and
 * shown on the admin page, and this is the same thing on one line per run, for
 * reading in a terminal.
 *
 * It exists because §8.6.8 asks a one-sided question before Y2 turns
 * enforcement on - *did this mark a real person?* - and the only way to answer
 * it is to look at the verdicts real people's climbs were given. A run marked
 * `review` or `bot` here is a run to watch back in the replay viewer before
 * anybody is blocked by a threshold.
 *
 * The database path comes straight from the environment rather than through
 * `loadConfig`, as `clear-yeti.ts` does, so it needs none of the server's
 * secrets to read a column.
 */
import { Mode } from "@cosmic-jump/core";
import { shortAddress } from "@cosmic-jump/shared";
import { fileURLToPath } from "node:url";
import { setting } from "../src/config.js";
import { Store } from "../src/db.js";

const databasePath =
  setting(process.env, "DB") ??
  fileURLToPath(new URL("../../../data/sui-jump.db", import.meta.url));

const limit = Number(process.argv[2] ?? "50");
const store = new Store(databasePath);

try {
  const runs = store.runsOfClimb(Mode.YETI, Number.isFinite(limit) ? limit : 50);

  console.log("");
  console.log(`  ${databasePath}`);
  console.log(`  ${runs.length} Yeti run(s), newest first`);
  console.log("");

  if (runs.length === 0) {
    console.log("  Nothing yet. A verdict is computed when a run is submitted.");
    console.log("");
  } else {
    const tally = new Map<string, number>();
    console.log("  when                 wallet          height  verdict  score  flags");
    for (const run of runs) {
      const verdict = run.verdict === "" ? "-" : run.verdict;
      tally.set(verdict, (tally.get(verdict) ?? 0) + 1);
      const when = new Date(run.createdAt).toISOString().slice(0, 16).replace("T", " ");
      const who = run.walletAddress === "" ? "(no wallet)" : shortAddress(run.walletAddress);
      const flags = run.flags.length === 0 ? "" : run.flags.join(" ");
      const refused = run.rejection === null ? "" : `  REJECTED ${run.rejection}`;
      console.log(
        `  ${when}  ${who.padEnd(14)}  ${String(run.metres).padStart(5)}m  ` +
          `${verdict.padEnd(7)}  ${String(run.verdictScore).padStart(5)}  ${flags}${refused}`,
      );
    }
    console.log("");
    console.log(
      `  ${[...tally.entries()].map(([verdict, count]) => `${count} ${verdict}`).join(", ")}`,
    );
    console.log("");
    console.log("  In Y1 the verdict changes nothing: no board, no badge and no");
    console.log("  player is affected by it. Y2 enforces it, once these numbers");
    console.log("  have been read against real people (amendment 8.6.8).");
    console.log("");
  }
} finally {
  store.close();
}
