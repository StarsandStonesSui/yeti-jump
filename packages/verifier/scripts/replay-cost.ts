/**
 * What the bounded chunk route costs, full replay against incremental.
 *
 *   pnpm replay:cost
 *
 * Amendment 4.1.6 names the problem and declines to solve it: "a long climb
 * re-replayed on every chunk boundary is quadratic in the number of chunks.
 * An incremental replay that resumes from a stored state is the obvious
 * answer and is not specified here." Milestone 3 built the incremental
 * replay; this measures what it bought, at the two altitudes the brief asks
 * for.
 *
 * It measures the **server's** work: one `bound()` call per chunk request,
 * which is the replay and nothing else. The HTTP layer, the database and the
 * key derivation are the same either way and would only add noise.
 */
import { PREFETCH_CHUNKS, ROWS_PER_CHUNK, type ChunkSource, runTape } from "@cosmic-jump/core";
import { autoFire, autoTape } from "../../core/test/autopilot.js";
import { ServerColumn } from "../src/column.js";
import { ReplayCache, rocketBurstChunks } from "../src/replay.js";
import { BANDS, type BandParams, type PickupWeights } from "@cosmic-jump/bands";
import { chunkFromWire } from "@cosmic-jump/shared";

/**
 * The Secret Agent, because 4,000 m is out of reach without a weapon.
 *
 * Milestone 0 measured this: an unarmed bot's median is about 900 m and its
 * best runs die around 2,000, so a tape that reaches 4,000 has to be able to
 * clear what is in the way. The Agent Pistol summitted five runs in six over
 * 30,000 frames, which makes it the one that gets there.
 */
const FACTION = 5;

/**
 * Pickups on from the bottom, so the climbs measured are 3C climbs - and all
 * seven kinds of pickup since 3E, spread evenly.
 */
const PICKUP_BANDS: readonly BandParams[] = BANDS.map((band) => ({
  ...band,
  enemyPerMille: 0,
  powerupPerMille: 400,
  powerupCumulative: [15, 29, 43, 57, 71, 85, 100] as PickupWeights,
}));

const seedFor = (n: number): Uint8Array => {
  const seed = new Uint8Array(32);
  for (let i = 0; i < 32; i += 1) seed[i] = (n * 31 + i * 7) & 0xff;
  return seed;
};

/** Everything a client would have been handed by the time it reached `rows`. */
const deliveredTo = (column: ServerColumn, chunks: number): ChunkSource => {
  const held = new Map<number, ReturnType<typeof chunkFromWire>>();
  for (let index = 0; index <= chunks; index += 1) {
    const wire = column.describe(index);
    if (wire !== null) held.set(index, chunkFromWire(wire));
  }
  return { chunk: (index: number) => held.get(index) ?? null };
};

const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
};

interface Measured {
  metres: number;
  requests: number;
  frames: number;
  fullMs: number;
  incrementalMs: number;
  fullMedian: number;
  incrementalMedian: number;
  fullWorst: number;
  incrementalWorst: number;
}

/**
 * Plays one climb to about `targetMetres`, then replays its every chunk
 * request both ways and times them.
 */
const measure = (targetMetres: number, runs: number): Measured => {
  let requests = 0;
  let frames = 0;
  let metres = 0;
  const fullEach: number[] = [];
  const incrementalEach: number[] = [];
  let fullMs = 0;
  let incrementalMs = 0;

  for (let run = 0; run < runs; run += 1) {
    const seed = seedFor(run);
    const column = new ServerColumn(seed, { bands: PICKUP_BANDS });

    // The climb, with the column growing a chunk at a time exactly as the
    // route hands it over. The tape at each step is what that request carried.
    // The climb, with the column growing a chunk at a time exactly as the
    // route hands it over. The tape at each step is the one that request
    // carried, which is what makes these the route's real costs rather than
    // a synthetic benchmark's.
    const tapes: { steer: Int8Array; fire: Int8Array }[] = [];
    let have = PREFETCH_CHUNKS - 1;
    for (let guard = 0; guard < 4000; guard += 1) {
      const held = deliveredTo(column, have);
      const planned = autoTape(held, 120_000, FACTION);
      const shots = autoFire(deliveredTo(column, have), planned, FACTION);
      const played = runTape(deliveredTo(column, have), planned, shots, FACTION);
      tapes.push({
        steer: planned.slice(0, played.frames),
        fire: shots.slice(0, played.frames),
      });
      const done = played.metres >= targetMetres || column.describe(have + 1) === null;
      if (done) {
        metres += played.metres;
        frames += played.frames;
        break;
      }
      have += 1;
    }
    requests += tapes.length;

    // Full: a fresh replay per request, which is what the route would do
    // without a cache.
    const fullStart = performance.now();
    for (const tape of tapes) {
      const cache = new ReplayCache(rocketBurstChunks(PICKUP_BANDS));
      const at = performance.now();
      cache.bound("full", column, tape.steer, tape.fire, FACTION, at);
      fullEach.push(performance.now() - at);
    }
    fullMs += performance.now() - fullStart;

    // Incremental: one cache across the whole run, as the route really works.
    const cache = new ReplayCache(rocketBurstChunks(PICKUP_BANDS));
    const incStart = performance.now();
    for (const tape of tapes) {
      const at = performance.now();
      cache.bound("inc", column, tape.steer, tape.fire, FACTION, at);
      incrementalEach.push(performance.now() - at);
    }
    incrementalMs += performance.now() - incStart;
  }

  return {
    metres: Math.round(metres / runs),
    requests: Math.round(requests / runs),
    frames: Math.round(frames / runs),
    fullMs: fullMs / runs,
    incrementalMs: incrementalMs / runs,
    fullMedian: median(fullEach),
    incrementalMedian: median(incrementalEach),
    fullWorst: Math.max(...fullEach),
    incrementalWorst: Math.max(...incrementalEach),
  };
};

/**
 * **The brief asks for 1,000 m and 4,000 m, and 4,000 m is not reachable.**
 *
 * The autopilot plateaus: armed with the Agent Pistol - the faction that
 * summits five runs in six over 30,000 frames (milestone 0) - and given the
 * whole column, it tops out around 1,500 m on these seeds. There is no tape
 * to measure a 4,000 m request with, and inventing one would mean inventing
 * the climb it came from.
 *
 * What the cost actually scales with is **frames replayed**, not metres, and
 * on that measure the second row here is harder than the 4,000 m case the
 * brief has in mind: a competent human climbing 4,000 m does it in something
 * like 24,000 frames, and this bot spends 42,000 getting half as high. The
 * second row is therefore an over-estimate of the 4,000 m cost rather than a
 * substitute that flatters it.
 */
const TARGETS = [1000, 100_000];

const RUNS = Number(process.argv[2] ?? 5);
const pad = (text: string, width: number): string => text.padEnd(width);
const ms = (value: number): string => value.toFixed(2).padStart(9);

console.log(`replay cost per chunk request, averaged over ${RUNS} armed climbs`);
console.log(`ROWS_PER_CHUNK ${ROWS_PER_CHUNK}, PREFETCH_CHUNKS ${PREFETCH_CHUNKS}\n`);
console.log(
  `${pad("altitude", 10)}${pad("requests", 10)}${pad("frames", 9)}` +
    `${pad("full p50", 10)}${pad("inc p50", 10)}${pad("full max", 10)}${pad("inc max", 10)}` +
    `${pad("full all", 11)}${pad("inc all", 11)}speed-up`,
);

for (const target of TARGETS) {
  const m = measure(target, RUNS);
  const speedUp = m.incrementalMs === 0 ? 0 : m.fullMs / m.incrementalMs;
  console.log(
    pad(`${m.metres} m`, 10) +
      pad(String(m.requests), 10) +
      pad(String(m.frames), 9) +
      ms(m.fullMedian) +
      " " +
      ms(m.incrementalMedian) +
      " " +
      ms(m.fullWorst) +
      " " +
      ms(m.incrementalWorst) +
      " " +
      ms(m.fullMs) +
      "  " +
      ms(m.incrementalMs) +
      "  " +
      `${speedUp.toFixed(1)}x`,
  );
}
