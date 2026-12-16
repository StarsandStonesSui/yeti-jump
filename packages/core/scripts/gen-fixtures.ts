/**
 * Regenerates fixtures/golden.json.
 *
 * Any change to packages/core that alters a golden hash must be a deliberate,
 * reviewed decision, with the fixtures regenerated in the same commit.
 *
 * Tapes are stored as plain [direction, runLength] pairs rather than in the
 * wire codec, so that these fixtures pin down the SIMULATION only. The codec
 * has its own round-trip tests in packages/shared.
 */
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { TEST_BANDS_ARMOURY, TEST_BANDS_DENSE, testSource } from "../test/source.js";
import { Mode } from "../src/modes.js";
import { runTape } from "../src/runner.js";
import { autoFire } from "../test/autopilot.js";
import { TestRandom, autoTape, makeTape, seedOf } from "../test/helpers.js";

interface Case {
  name: string;
  seed: string;
  runs: [number, number][];
  /**
   * The fire track, run-length encoded (Phase 3B). Absent when the whole run
   * never fired, which keeps every Phase 2 case the shape it already was and
   * means a v1-style replay is the default rather than a special case.
   */
  fire?: [number, number][];
  /** The tape's faction, which picks the weapon. Absent means none. */
  faction?: number;
  /**
   * The climb (amendment 5), from tape v3. Absent means the classic climb,
   * which keeps every case recorded before it exactly the shape it was.
   */
  mode?: number;
  metres: number;
  frames: number;
  traceHash: number;
  outcome: string;
  /**
   * Which test table this case was recorded against: "dense" is the
   * enemy-rich one, "armoury" is enemies **and** pickups (Phase 3E), and
   * absent means the real shipped table.
   */
  bands?: string;
  /** Shots fired and enemies defeated, so a fixture pins combat's results too. */
  shots?: number;
  defeats?: readonly number[];
  /** Pickups taken, and which - so a fixture pins the slots too (Phase 3E). */
  pickups?: number;
  taken?: readonly number[];
}

const toRuns = (steer: Int8Array): [number, number][] => {
  const runs: [number, number][] = [];
  let index = 0;
  while (index < steer.length) {
    const direction = steer[index] as number;
    let length = 1;
    while (index + length < steer.length && steer[index + length] === direction) length += 1;
    runs.push([direction, length]);
    index += length;
  }
  return runs;
};

const cases: Case[] = [];

const tableFor = (table: string | undefined) =>
  table === "dense"
    ? TEST_BANDS_DENSE
    : table === "armoury"
      ? TEST_BANDS_ARMOURY
      : undefined;

const add = (
  name: string,
  seed: string,
  steer: Int8Array,
  table: string | undefined = undefined,
  fire?: Int8Array,
  faction = 0,
  mode = 0,
): void => {
  const bands = tableFor(table);
  const source = bands === undefined ? testSource(seed) : testSource(seed, { bands });
  const result = runTape(source, steer, fire, faction, mode);
  const fired = fire !== undefined && fire.some((held) => held !== 0);
  cases.push({
    name,
    seed,
    runs: toRuns(steer.slice(0, result.frames)),
    ...(fired ? { fire: toRuns((fire as Int8Array).slice(0, result.frames)) } : {}),
    ...(faction === 0 ? {} : { faction }),
    ...(mode === 0 ? {} : { mode }),
    metres: result.metres,
    frames: result.frames,
    traceHash: result.traceHash,
    outcome: result.outcome,
    ...(table === undefined ? {} : { bands: table }),
    ...(fired ? { shots: result.shots, defeats: result.defeats } : {}),
    ...(result.pickups > 0 ? { pickups: result.pickups, taken: result.taken } : {}),
  });
};

// Autopilot climbs: long runs that reach the higher bands, where moving,
// breakable and vanishing platforms all appear.
for (let i = 0; i < 12; i += 1) {
  const seed = seedOf(`golden-auto-${i}`);
  add(`autopilot ${i}`, seed, autoTape(testSource(seed), 12000));
}

// Human-shaped random tapes: mostly short climbs, but they exercise the fall.
const random = new TestRandom(20260916);
for (let i = 0; i < 10; i += 1) {
  const seed = seedOf(`golden-random-${i}`);
  add(`random ${i}`, seed, makeTape(random, 2000));
}

// Edge cases worth pinning down explicitly.
const edgeSeed = seedOf("golden-edge");
add("empty tape", edgeSeed, new Int8Array(0));
add("no steering at all", edgeSeed, new Int8Array(1200));
add("hard left throughout", edgeSeed, new Int8Array(1200).fill(-1));
add("hard right throughout", edgeSeed, new Int8Array(1200).fill(1));
add(
  "alternating every frame",
  edgeSeed,
  Int8Array.from({ length: 1200 }, (_unused, index) => (index % 2 === 0 ? -1 : 1)),
);

// Enemies. The shipped table does not put one below a thousand metres and the
// autopilot never climbs that far, so these are recorded against the dense
// test table instead: a run that never meets an enemy pins nothing about one.
for (let i = 0; i < 10; i += 1) {
  const seed = seedOf(`golden-enemy-${i}`);
  add(`enemy ${i}`, seed, autoTape(testSource(seed, { bands: TEST_BANDS_DENSE }), 12000), "dense");
}

// Weapons (Phase 3B). One case per faction - SEVEN since amendment 4 v1.9
// added Milly - firing throughout, against the
// dense table - because the shipped table puts nothing to shoot below a
// thousand metres and no test climb reaches that, so a fixture recorded
// against it would pin the weapon tables and nothing about using them.
for (let faction = 1; faction <= 7; faction += 1) {
  const seed = seedOf(`golden-weapon-${faction}`);
  const steer = autoTape(testSource(seed, { bands: TEST_BANDS_DENSE }), 12000);
  add(
    `faction ${faction} firing`,
    seed,
    steer,
    "dense",
    new Int8Array(steer.length).fill(1),
    faction,
  );
}

// And one per faction where the fire button is used in bursts rather than
// held, so the cooldowns are exercised from a cold start more than once.
for (let faction = 1; faction <= 7; faction += 1) {
  const seed = seedOf(`golden-burst-${faction}`);
  const steer = autoTape(testSource(seed, { bands: TEST_BANDS_DENSE }), 12000);
  const fire = new Int8Array(steer.length);
  for (let i = 0; i < fire.length; i += 1) fire[i] = Math.floor(i / 37) % 3 === 0 ? 1 : 0;
  add(`faction ${faction} in bursts`, seed, steer, "dense", fire, faction);
}

// Power-up slots and the three weapon pickups (Phase 3E). Against the armoury
// table, which carries pickups AND enemies: the Crossbow needs to be picked
// up and the Tiny Witch needs something in view, since she fires only while
// an enemy is on screen (4.5.7). The shipped table offers neither below a
// thousand metres, so a case recorded against it would pin the slots and
// nothing about using them - the same correction the enemy cases needed in 3A
// and the weapon cases in 3B.
//
// The autopilot plans **and fires** as the faction it is carrying, which is
// what makes these climbs long enough to be worth recording: held fire on a
// plan made unarmed died at the first squid in about 140 frames and collected
// nothing at all, so the cases pinned the tables and nothing about using
// them. Planned armed and firing on `autoFire`'s judgement, the six climbs
// reach 110 to 2,859 m and take 102 pickups between them, every one of the
// seven kinds among them.
//
// A Monk is among the factions, so "a Crossbow displaces the Barrier" is in a
// recorded trace rather than only in a unit test.
for (let faction = 1; faction <= 7; faction += 1) {
  const seed = seedOf(`golden-armoury-${faction}`);
  const steer = autoTape(testSource(seed, { bands: TEST_BANDS_ARMOURY }), 12000, faction);
  const fire = autoFire(testSource(seed, { bands: TEST_BANDS_ARMOURY }), steer, faction);
  add(`faction ${faction} with pickups`, seed, steer, "armoury", fire, faction);
}

// The Cinder Dominion climb and its Rising Flame (amendment 5). Appended after
// every earlier case, so not one of them moves: the classic climb folds
// nothing new, and these are the only cases that carry a mode.
//
// Autopilot climbs, where some outpace the fire and some stall on a rung long
// enough for it to arrive; a climber who never moves, which the fire always
// takes; and the armoury table with a weapon and pickups, so a Phoenix
// Feather (the Halo) pushing the fire back is in a recorded trace too.
for (let i = 0; i < 6; i += 1) {
  const seed = seedOf(`golden-cinder-${i}`);
  add(`cinder ${i}`, seed, autoTape(testSource(seed), 12000), undefined, undefined, 0, Mode.CINDER);
}
add("cinder, standing still", edgeSeed, new Int8Array(3000), undefined, undefined, 0, Mode.CINDER);
for (const faction of [3, 7]) {
  const seed = seedOf(`golden-cinder-armoury-${faction}`);
  const steer = autoTape(testSource(seed, { bands: TEST_BANDS_ARMOURY }), 12000, faction);
  const fire = autoFire(testSource(seed, { bands: TEST_BANDS_ARMOURY }), steer, faction);
  add(`cinder, faction ${faction} with pickups`, seed, steer, "armoury", fire, faction, Mode.CINDER);
}

const path = fileURLToPath(new URL("../../../fixtures/golden.json", import.meta.url));
// Each case is one readable block with its runs on a single line. Pretty
// printing every [direction, length] pair across four lines turned a 300 KB
// fixture file into a 3 MB one, and made the diffs useless.
const body = cases
  .map((item) =>
    [
      `    {`,
      `      \"name\": ${JSON.stringify(item.name)},`,
      `      \"seed\": ${JSON.stringify(item.seed)},`,
      `      \"metres\": ${item.metres},`,
      `      \"frames\": ${item.frames},`,
      `      \"traceHash\": ${item.traceHash},`,
      `      \"outcome\": ${JSON.stringify(item.outcome)},`,
      ...(item.bands === undefined ? [] : [`      \"bands\": ${JSON.stringify(item.bands)},`]),
      ...(item.faction === undefined ? [] : [`      \"faction\": ${item.faction},`]),
      ...(item.mode === undefined ? [] : [`      \"mode\": ${item.mode},`]),
      ...(item.shots === undefined ? [] : [`      \"shots\": ${item.shots},`]),
      ...(item.defeats === undefined
        ? []
        : [`      \"defeats\": ${JSON.stringify(item.defeats)},`]),
      ...(item.pickups === undefined ? [] : [`      \"pickups\": ${item.pickups},`]),
      ...(item.taken === undefined
        ? []
        : [`      \"taken\": ${JSON.stringify(item.taken)},`]),
      ...(item.fire === undefined ? [] : [`      \"fire\": ${JSON.stringify(item.fire)},`]),
      `      \"runs\": ${JSON.stringify(item.runs)}`,
      `    }`,
    ].join(`\n`),
  )
  .join(`,\n`);

writeFileSync(
  path,
  `{\n  \"version\": 1,\n  \"cases\": [\n${body}\n  ]\n}\n`,
  "utf8",
);

const longest = cases.reduce((best, item) => Math.max(best, item.frames), 0);
const deepest = cases.reduce((best, item) => Math.max(best, item.metres), 0);
console.log(
  `wrote ${cases.length} cases to ${path}\nlongest run ${longest} frames, highest climb ${deepest} m`,
);
