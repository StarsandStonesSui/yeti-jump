/**
 * Replay any submitted run from its recorded inputs and confirm the altitude is
 * genuine (spec 1.3).
 *
 *   pnpm replay <runId>
 *   pnpm replay --tape <base64url> --run <openRunId>
 *   pnpm replay --tape <base64url>              (version 1 tapes only)
 *
 * Exits non-zero if the replay disagrees with what is stored, so this can be
 * dropped into a check without reading the output.
 *
 * A tape no longer carries its own column. Under amendment 4 the column comes
 * from chunk keys derived from a master seed the server holds, so replaying a
 * tape means finding the run it was played on. A version 1 tape, from the
 * retired daily rounds, carries a round seed instead - and that seed maps to
 * nothing under the current rules. The script says so rather than producing
 * numbers from a column the tape was never played on.
 */
import { runTape } from "@cosmic-jump/core";
import { decodeTape } from "@cosmic-jump/shared";
import { loadConfig } from "../src/config.js";
import { ServerColumn } from "../src/column.js";
import { Store } from "../src/db.js";
import { SqliteRunStore } from "../src/runs.js";

const args = process.argv.slice(2);
const usage = (): never => {
  console.error("usage: pnpm replay <runId> | pnpm replay --tape <base64url> [--run <openRunId>]");
  process.exit(2);
};
if (args.length === 0) usage();

const flag = (name: string): string | undefined => {
  const index = args.indexOf(name);
  return index === -1 ? undefined : args[index + 1];
};

const config = loadConfig();
const store = new Store(config.databasePath);
const runs = new SqliteRunStore(store.handle, { summitMetres: config.summitMetres });

interface Stored {
  metres: number;
  frames: number;
}

const replay = async (
  label: string,
  tapeText: string,
  openRunId: string | null,
  stored?: Stored,
): Promise<void> => {
  const tape = decodeTape(tapeText);

  console.log(label);
  console.log(`  tape version ${tape.v}`);
  console.log(`  client build ${tape.clientBuild}`);
  console.log(`  claimed      ${tape.claimedMetres} m over ${tape.claimedFrames} frames`);
  if (stored) console.log(`  stored       ${stored.metres} m over ${stored.frames} frames`);

  if (tape.v === 1) {
    console.log(`  round seed   ${tape.seed}`);
    console.log("  verdict      NOT REPLAYABLE");
    console.log(
      "               This is a version 1 tape from the retired daily rounds. Its column\n" +
        "               came from a round seed; columns now come from per-run chunk keys,\n" +
        "               and the generator itself changed with rules version 5. There is no\n" +
        "               column to run it against, so nothing above is a verification.",
    );
    return;
  }

  if (openRunId === null) {
    console.error("  MISSING      a version 2 tape needs its run: pass --run <openRunId>");
    process.exitCode = 1;
    return;
  }

  const opened = await runs.forReplay(openRunId);
  if (opened === null) {
    console.error(`  MISSING      no opened run with id ${openRunId}`);
    process.exitCode = 1;
    return;
  }

  const column = new ServerColumn(opened.masterSeed, { summitMetres: config.summitMetres });
  // The climb comes off the tape (amendment 5): a v2 tape reads as the
  // classic climb, which is the only one it could have been.
  const result = runTape(column.source, tape.steer, tape.fire, tape.factionId, tape.modeId ?? 0);
  console.log(`  climb        ${tape.modeId === 1 ? "Cinder Dominion" : "classic"}`);
  console.log(`  replayed     ${result.metres} m over ${result.frames} frames`);
  console.log(`  trace hash   ${result.traceHash}`);

  const disagreements: string[] = [];
  if (result.starved) disagreements.push("the replay ran out of column, which is a bug here");
  if (result.metres !== tape.claimedMetres || result.frames !== tape.claimedFrames) {
    disagreements.push("the tape claims a different score than the replay produces");
  }
  if (stored && (stored.metres !== result.metres || stored.frames !== result.frames)) {
    disagreements.push("the stored score does not match the replay");
  }

  if (disagreements.length === 0) {
    console.log("  verdict      genuine");
    return;
  }
  for (const line of disagreements) console.error(`  MISMATCH     ${line}`);
  process.exitCode = 1;
};

const tapeText = flag("--tape");
if (tapeText !== undefined) {
  await replay("tape from the command line", tapeText, flag("--run") ?? null);
} else {
  const runId = args[0] as string;
  if (runId.startsWith("--")) usage();
  const record = store.runById(runId);
  if (!record) {
    console.error(`no run with id ${runId}`);
    process.exit(1);
  }
  await replay(`run ${record.id} (${record.day}, ${record.nickname})`, record.tape, record.openRunId || null, record);
  if (record.flags.length > 0) console.log(`  flags        ${record.flags.join(", ")}`);
}

store.close();
