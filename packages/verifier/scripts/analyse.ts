/**
 * Prints the distribution of the plausibility signals (spec 6.2).
 *
 *   pnpm analyse [day]
 *
 * None of these gate anything in Phase 1. The point is to see what real play
 * looks like before any threshold is set against it.
 */
import { loadConfig } from "../src/config.js";
import { Store } from "../src/db.js";

const store = new Store(loadConfig().databasePath);
const day = process.argv[2];
const runs = store.allRuns(day);

if (runs.length === 0) {
  console.log(day ? `no runs stored for ${day}` : "no runs stored yet");
  process.exit(0);
}

const quantile = (sorted: number[], fraction: number): number => {
  if (sorted.length === 0) return 0;
  const position = Math.min(sorted.length - 1, Math.floor(fraction * (sorted.length - 1)));
  return sorted[position] as number;
};

const pad = (text: string, width: number): string => text.padEnd(width);
const num = (value: number): string =>
  Number.isInteger(value) ? String(value) : value.toFixed(3);

console.log(`${runs.length} run(s)${day ? ` on ${day}` : ""}`);
console.log(`accepted ${runs.filter((run) => run.rejection === null).length}`);
const mismatches = runs.filter((run) => run.rejection === "SCORE_MISMATCH").length;
console.log(`SCORE_MISMATCH ${mismatches}${mismatches > 0 ? "   <-- investigate" : ""}`);

console.log("\nsignal                     min     p25     p50     p90     max");
const keys = [...new Set(runs.flatMap((run) => Object.keys(run.signals)))].sort();
for (const key of keys) {
  const values = runs
    .map((run) => run.signals[key])
    .filter((value): value is number => typeof value === "number")
    .sort((a, b) => a - b);
  if (values.length === 0) continue;
  console.log(
    pad(key, 22) +
      [quantile(values, 0), quantile(values, 0.25), quantile(values, 0.5), quantile(values, 0.9), quantile(values, 1)]
        .map((value) => num(value).padStart(8))
        .join(""),
  );
}

/**
 * Weapons (Phase 3B). The signal table above already carries `firePresses`,
 * `fireReactions` and `enemiesSeen`, because they are per-run numbers like the
 * rest. Shots and kills are not signals - nothing is suspicious about them -
 * so they get their own lines, and the first thing anyone will want to know is
 * whether a weapon is being used at all.
 */
const armed = runs.filter((run) => run.shotsFired > 0);
console.log(`\n${armed.length} of ${runs.length} run(s) fired a shot`);
if (armed.length > 0) {
  const shots = armed.map((run) => run.shotsFired).sort((a, b) => a - b);
  console.log(
    `shots fired            ` +
      [quantile(shots, 0), quantile(shots, 0.25), quantile(shots, 0.5), quantile(shots, 0.9), quantile(shots, 1)]
        .map((value) => num(value).padStart(8))
        .join(""),
  );

  // Display labels, in enemy-type order. The ids stay `pug` and `pug_helmet`
  // - they are hashed into records that exist now - but what a person reads
  // is what the art shows, and the art is a Walrus.
  const ENEMY_NAMES = ["Walrus", "Squid", "Robot", "Walrus with Helmet"];
  const totals = ENEMY_NAMES.map((_unused, type) =>
    runs.reduce((sum, run) => sum + (run.defeated[type] ?? 0), 0),
  );
  console.log("\nenemies defeated        total   per run");
  for (const [type, name] of ENEMY_NAMES.entries()) {
    const total = totals[type] as number;
    console.log(
      pad(name, 22) + String(total).padStart(6) + (total / runs.length).toFixed(2).padStart(10),
    );
  }
  console.log(
    pad("all types", 22) +
      String(totals.reduce((a, b) => a + b, 0)).padStart(6) +
      (totals.reduce((a, b) => a + b, 0) / runs.length).toFixed(2).padStart(10),
  );
}

/**
 * Power-ups (Phase 3C). Not signals either - nothing is suspicious about
 * taking a pickup - so they get their own lines beside the weapons.
 *
 * The first question about power-ups is not how often they are taken but
 * **which ones**, because the whole point of the system is a choice between
 * them: a table where one pickup is taken ten times as often as another is a
 * table that needs retuning, and a table where one is never taken at all is a
 * pickup that may as well not exist.
 */
const POWERUP_NAMES = ["", "Spring Shoes", "Bubble", "Halo", "Ray Gun", "Rocket"];
const tookSomething = runs.filter((run) => run.pickedUp.some((count) => count > 0));
console.log(`\n${tookSomething.length} of ${runs.length} run(s) took a power-up`);
if (tookSomething.length > 0) {
  const totals = POWERUP_NAMES.map((_unused, id) =>
    runs.reduce((sum, run) => sum + (run.pickedUp[id] ?? 0), 0),
  );
  const all = totals.reduce((a, b) => a + b, 0);
  console.log("\npower-up taken          total   per run     share");
  for (const [id, name] of POWERUP_NAMES.entries()) {
    if (id === 0) continue;
    const total = totals[id] as number;
    console.log(
      pad(name, 22) +
        String(total).padStart(6) +
        (total / runs.length).toFixed(2).padStart(10) +
        `${all === 0 ? 0 : Math.round((total * 100) / all)}%`.padStart(10),
    );
  }
  console.log(
    pad("all kinds", 22) + String(all).padStart(6) + (all / runs.length).toFixed(2).padStart(10),
  );

  // What they were actually worth, which is the second question: a Halo that
  // is never spent and a Bubble that never pops are rates to lower.
  const rescues = runs.reduce((sum, run) => sum + run.haloRescues, 0);
  const pops = runs.reduce((sum, run) => sum + run.bubblePops, 0);
  const halos = totals[3] as number;
  const bubbles = totals[2] as number;
  console.log("\nwhat they were worth    total   of those taken");
  console.log(
    pad("Halo rescues", 22) +
      String(rescues).padStart(6) +
      `${halos === 0 ? 0 : Math.round((rescues * 100) / halos)}%`.padStart(17),
  );
  console.log(
    pad("Bubbles popped", 22) +
      String(pops).padStart(6) +
      `${bubbles === 0 ? 0 : Math.round((pops * 100) / bubbles)}%`.padStart(17),
  );
}

console.log("\nflag                    runs   share");
const flagCounts = new Map<string, number>();
for (const run of runs) for (const flag of run.flags) flagCounts.set(flag, (flagCounts.get(flag) ?? 0) + 1);
if (flagCounts.size === 0) {
  console.log("none raised");
} else {
  for (const [flag, count] of [...flagCounts].sort((a, b) => b[1] - a[1])) {
    console.log(pad(flag, 22) + String(count).padStart(6) + `${((count / runs.length) * 100).toFixed(1)}%`.padStart(8));
  }
}

store.close();
