import { createHash } from "node:crypto";
import { BANDS, type BandParams, type PickupWeights } from "@cosmic-jump/bands";
import {
  type ChunkData,
  type ChunkSource,
  Column,
  SCALE,
  absoluteY,
  createState,
  runTape,
  step,
} from "@cosmic-jump/core";
import type { FastifyInstance } from "fastify";
import { autoFire, autoTape } from "../../core/test/helpers.js";
import {
  type ChunkKeys,
  DEFAULT_FACTION,
  type OpenRunResponse,
  TAPE_VERSION,
  type Tape,
  chunkFromWire,
  encodeTape,
} from "@cosmic-jump/shared";
import { ServerColumn } from "../src/column.js";
import { Store } from "../src/db.js";
import { RecordSigner } from "../src/record.js";
import { SqliteRunStore } from "../src/runs.js";
import { MIN_OPEN_GAP_MS, Service } from "../src/service.js";

/** 2026-09-16T02:00:00Z is midday in Brisbane, comfortably inside one day. */
export const FIXED_NOW = Date.parse("2026-09-16T02:00:00.000Z");
export const DAY = "2026-09-16";
export const MONTH = "2026-09";

/** A fixed signing seed, so a signature in a test is reproducible. */
export const SIGNING_SEED = new Uint8Array(32).fill(7);

export const TEST_SUMMIT_METRES = 5000;

export class Clock {
  constructor(public value: number = FIXED_NOW) {}
  readonly now = (): number => this.value;
  advance(ms: number): void {
    this.value += ms;
  }
  /** Never let a test wind the clock backwards. */
  atLeast(value: number): void {
    if (value > this.value) this.value = value;
  }
}

export interface Harness {
  store: Store;
  runs: SqliteRunStore;
  service: Service;
  signer: RecordSigner;
  clock: Clock;
}

/**
 * Master seeds a test can depend on. Production draws them from a CSPRNG;
 * a test that did would be a test whose column changed every time it ran, and
 * a failure nobody could reproduce.
 */
export const seedSequence = (): (() => Uint8Array) => {
  let n = 0;
  return () => {
    n += 1;
    // The label is an identifier fixed at launch, like the three in `keys.ts`
    // and `record.ts`. **Do not change these bytes.** It is not copy and no
    // player sees it: it is what makes a test master seed, so a new label
    // means new seeds, new columns, and different runs under every test that
    // asserts on what a column contained. The rename to Cosmic Jump left it
    // alone for exactly that reason.
    return new Uint8Array(createHash("sha256").update(`sui-jump-test-run-${n}`).digest());
  };
};

/** No pickup at all, seven entries wide (amendment 4 v1.5). */
const NO_PICKUPS: PickupWeights = [0, 0, 0, 0, 0, 0, 0];
/** All seven, evenly, so a short climb meets every one of them. */
const EVERY_PICKUP: PickupWeights = [15, 29, 43, 57, 71, 85, 100];
/** Nothing but Rockets. */
const ROCKETS_ONLY: PickupWeights = [0, 0, 0, 0, 100, 100, 100];

/**
 * The real bands, with enemies on from the bottom and at a rate nothing can
 * miss. The shipped table puts no enemy below a thousand metres, which no
 * test climb reaches, so a test that wanted to see one had nothing to see.
 */
export const DENSE_BANDS: readonly BandParams[] = BANDS.map((band) => ({
  ...band,
  enemyPerMille: 300,
  enemyCumulative: [25, 50, 75, 100] as [number, number, number, number],
  powerupPerMille: 0,
  powerupCumulative: NO_PICKUPS,
}));

/**
 * Enemies dense enough to react to, and soft enough to survive.
 *
 * `DENSE_BANDS` above uses all four types, and a Pug at five hit points
 * outlasts a Ninja's cooldown - so a climber holding fire still dies at the
 * first one and a firing test has nothing to measure. Squids have two hit
 * points, which Ninja Stars clear, so a climber who holds fire lives to meet
 * a couple of dozen of them.
 */
export const FIRE_BANDS: readonly BandParams[] = BANDS.map((band) => ({
  ...band,
  enemyPerMille: 300,
  enemyCumulative: [0, 100, 100, 100] as [number, number, number, number],
  powerupPerMille: 0,
  powerupCumulative: NO_PICKUPS,
}));

/**
 * The real bands with the three new platform types from the bottom, and
 * nothing else in the way (Phase 3D).
 *
 * The shipped table starts angled in band 3, thorny in band 4 and solid in
 * band 5 - a thousand, fifteen hundred and two thousand metres up, which no
 * test climb reaches. So a hundred runs against the shipped table would
 * replay perfectly and prove nothing about any of the three.
 *
 * The rates are band 10's, the most of each the game ever asks for, and so
 * is band 10's **type mix** - which is the part that is easy to miss, since
 * thorny and solid replace half-steps and the shipped low bands are all
 * rungs. Against those there would be nothing for either to replace, and
 * this would quietly measure angled platforms alone.
 *
 * **Band 1 is left exactly as it ships.** With thorns from the first
 * half-step, a few climbs in a hundred died within a handful of frames, and
 * two that died identically produced the same tape - which the server
 * correctly refuses as a DUPLICATE_TAPE, and which would have made this
 * about that instead. Every climb here gets the teaching band first and
 * meets the new types from 500 m, by which point no two tapes are alike.
 *
 * Enemies and pickups are off: this is about whether the **platforms**
 * replay, and both of those have their own hundred runs.
 */
export const PLATFORM_BANDS: readonly BandParams[] = BANDS.map((band, index) =>
  index === 0
    ? band
    : {
        ...band,
        cumulative: [38, 68, 84, 100] as [number, number, number, number],
        enemyPerMille: 0,
        powerupPerMille: 0,
        powerupCumulative: NO_PICKUPS,
        angledPerCent: 15,
        thornyPerCent: 20,
        solidPerCent: 15,
      },
);

/** The same platforms with no enemies at all, for planning a tape. */
export const CLEAR_BANDS: readonly BandParams[] = BANDS.map((band) => ({
  ...band,
  enemyPerMille: 0,
}));

/**
 * Pickups on from the bottom, **all seven**, and no enemies (Phase 3C,
 * widened in 3E).
 *
 * The shipped table places sixty per thousand eligible rungs, gives band 1 no
 * Ray Gun and no Rocket at all, and gives bands 1 and 2 no Crossbow and no
 * Tiny Witch - so a test climb that stays under five hundred metres, which
 * every climb here does, would never meet four of the seven. Enemies are off
 * because a rung carrying one carries no pickup (owner decision D), so
 * leaving them on would hide most of this behind the enemy stream.
 */
export const PICKUP_BANDS: readonly BandParams[] = BANDS.map((band) => ({
  ...band,
  enemyPerMille: 0,
  powerupPerMille: 400,
  powerupCumulative: EVERY_PICKUP,
}));

/**
 * Pickups **and** enemies, both turned up, and the two new weapon pickups
 * weighted so a short climb meets them (Phase 3E).
 *
 * `PICKUP_BANDS` turns enemies off, because a rung with an enemy carries no
 * pickup and leaving them on would hide placement behind the enemy stream;
 * `DENSE_BANDS` places no pickups at all. Neither can say anything about the
 * Crossbow or the Tiny Witch: one has to be picked up before a bolt can be
 * replayed, and she fires only while an enemy is in view (4.5.7).
 *
 * Squids, at two hit points, so a climb survives long enough to collect
 * several pickups rather than dying at the first Pug.
 */
export const ARMOURY_BANDS: readonly BandParams[] = BANDS.map((band) => ({
  ...band,
  enemyPerMille: 200,
  enemyCumulative: [0, 100, 100, 100] as [number, number, number, number],
  powerupPerMille: 300,
  // Weighted towards the three weapon pickups, which are what this table
  // exists to exercise, with the four power-up slots still represented.
  powerupCumulative: [10, 20, 25, 50, 55, 80, 100] as PickupWeights,
}));

/**
 * Nothing but Rockets, so a climb is certain to be flying.
 *
 * The Rocket is the one power-up the chunk route has to know about - it is
 * the reason the bound is raised and the reason PACE_MISMATCH has an
 * exemption - and a test for either needs a run that definitely took one.
 */
export const ROCKET_BANDS: readonly BandParams[] = BANDS.map((band) => ({
  ...band,
  enemyPerMille: 0,
  powerupPerMille: 400,
  powerupCumulative: ROCKETS_ONLY,
}));

/**
 * Which frames an enemy's row came into view on, replaying `steer` against
 * `source` with fire held.
 *
 * Fire is held because that is the run a firing test is about: a climber who
 * fires nothing dies at the first enemy, so there would be one arrival and
 * nothing to measure. It mirrors `signals.ts`'s own `markEntered` rather than
 * sharing it, because a test that reused the implementation it is checking
 * would agree with it by construction.
 */
export const enemyArrivals = (
  source: ChunkSource,
  steer: Int8Array,
  factionId: number,
): number[] => {
  const column = new Column(source);
  const state = createState(column, factionId);
  const frames: number[] = [];
  let entered = 0;
  const mark = (): void => {
    const cameraPx = absoluteY(state, state.cameraY) / SCALE;
    while (entered <= column.topIndex && column.rowAt(entered).y >= cameraPx) {
      if (column.rowAt(entered).enemy !== null) frames.push(state.frame);
      entered += 1;
    }
  };
  mark();
  for (let frame = 0; frame < steer.length && state.outcome === "climbing"; frame += 1) {
    if (!step(state, steer[frame] as number, 1, column)) break;
    mark();
  }
  return frames;
};

export const harness = (
  summitMetres = TEST_SUMMIT_METRES,
  bands?: readonly BandParams[],
): Harness => {
  const clock = new Clock();
  const store = new Store(":memory:");
  const runs = new SqliteRunStore(store.handle, {
    summitMetres,
    drawSeed: seedSequence(),
    ...(bands === undefined ? {} : { bands }),
  });
  const signer = new RecordSigner(SIGNING_SEED);
  return { store, runs, service: new Service(store, runs, signer, clock.now), signer, clock };
};

/**
 * A client's view of the column: only the chunks it has been handed, converted
 * from the wire exactly as the browser will convert them. Test tapes are
 * generated against this rather than against the server's own source, so a
 * test tape comes off the same path a real one does.
 */
export class FetchedChunks implements ChunkSource {
  private readonly held = new Map<number, ChunkData>();
  readonly asked: number[] = [];

  add(wire: ChunkKeys): void {
    this.held.set(wire.index, chunkFromWire(wire));
  }

  get count(): number {
    return this.held.size;
  }

  chunk(index: number): ChunkData | null {
    this.asked.push(index);
    return this.held.get(index) ?? null;
  }
}

/** Every chunk a column has, delivered as a client would receive it. */
export const deliveredSource = (column: ServerColumn): ChunkSource => ({
  chunk: (index: number) => {
    const wire = column.describe(index);
    return wire === null ? null : chunkFromWire(wire);
  },
});

export const columnFor = (masterSeed: Uint8Array, summitMetres = TEST_SUMMIT_METRES): ServerColumn =>
  new ServerColumn(masterSeed, { summitMetres });

export interface TapeOptions {
  readonly build?: string;
  /** Held frame by frame. Shorter than the steer track reads as released. */
  readonly fire?: Int8Array;
  readonly factionId?: number;
  /** The climb (amendment 5). Absent is the classic climb. */
  readonly mode?: number;
}

/**
 * A tape whose claimed figures are whatever the simulation actually produces.
 *
 * The fire track and the faction have to go through the same replay the
 * claimed figures come from, or the tape claims a score from a run that did
 * not fire while carrying a stream that did - which the verifier would
 * correctly call a SCORE_MISMATCH.
 */
export const honestTape = (
  source: ChunkSource,
  steer: Int8Array,
  options: TapeOptions | string = {},
): string => {
  const { build = "testbuild", fire, factionId = DEFAULT_FACTION, mode = 0 } =
    typeof options === "string" ? { build: options } : options;
  const result = runTape(source, steer, fire, factionId, mode);
  const frames = result.frames;
  const held = new Int8Array(frames);
  if (fire !== undefined) held.set(fire.subarray(0, Math.min(frames, fire.length)));
  const tape: Tape = {
    v: TAPE_VERSION,
    seed: "",
    steer: steer.slice(0, frames),
    fire: held,
    factionId,
    modeId: mode,
    claimedMetres: result.metres,
    claimedFrames: frames,
    clientBuild: build,
  };
  return encodeTape(tape);
};

/** Steering that climbs a little and varies, so tapes differ from one another. */
export const wobble = (frames: number, offset = 0): Int8Array => {
  const steer = new Int8Array(frames);
  for (let i = 0; i < frames; i += 1) {
    const phase = Math.floor((i + offset) / 24) % 3;
    steer[i] = phase === 0 ? -1 : phase === 1 ? 1 : 0;
  }
  return steer;
};

/**
 * The same climb, driven entirely through the HTTP surface: open, fetch,
 * submit. This is the path a browser takes, and it is the one the acceptance
 * criteria are measured on.
 */
export interface HttpRun {
  runId: string;
  playerToken: string;
  source: FetchedChunks;
  steer: Int8Array;
  /** Present only when the test asked for a fire track. */
  fire?: Int8Array;
  tape: string;
  /** How many chunks were asked for, including the ones the open handed over. */
  fetched: number;
}

export const playOverHttp = async (
  app: FastifyInstance,
  h: Harness,
  options: {
    ip?: string;
    playerToken?: string;
    maxFrames?: number;
    /**
     * Builds a fire track from the steer track and the chunks the run was
     * actually played on, so a test can line presses up with the column.
     */
    fire?: (steer: Int8Array, source: ChunkSource) => Int8Array;
    factionId?: number;
    /** The climb the run is opened in (amendment 5), and the tape names. */
    mode?: number;
    /**
     * Headers every request carries. The invite code travels in one
     * (Phase 3H, decision D), and against a guarded server a climb without
     * it never gets past `open`.
     */
    headers?: Record<string, string>;
  } = {},
): Promise<HttpRun> => {
  const ip = options.ip ?? "10.0.0.1";
  const headers = options.headers ?? {};
  const openedAt = h.clock.now();
  const response = await app.inject({
    method: "POST",
    url: "/v1/runs/open",
    payload: {
      ...(options.playerToken === undefined ? {} : { playerToken: options.playerToken }),
      ...(options.mode === undefined ? {} : { mode: options.mode }),
    },
    remoteAddress: ip,
    headers,
  });
  if (response.statusCode !== 200) {
    throw new Error(`run would not open: ${response.statusCode} ${response.body}`);
  }
  const opened = response.json() as OpenRunResponse;

  const held = new FetchedChunks();
  for (const chunk of opened.chunks) held.add(chunk);
  let haveThrough = opened.chunks.length - 1;
  let fetched = opened.chunks.length;

  // The autopilot climbs as far as the column it has been given allows; when
  // that runs out, the client asks for the next chunk, exactly as it would -
  // **carrying the climb so far**, which is what the server bounds the
  // request by (amendment 4.1.6 v1.2).
  // **The plan is made as the faction the run is carrying** (Phase 3F), and
  // the tape each chunk request carries is the pair the plan actually played:
  // `autoFire` replays the same judgement over the same steering, so it
  // reproduces the plan's own fire track exactly.
  //
  // It used to plan unarmed whatever faction the tape claimed, so an armed
  // climb was steered by a climber who did not know it could shoot and died
  // at the first squid it could not dodge - about three seconds in. That is
  // the same correction Phase 3E had to make to the golden armoury cases, and
  // amendment 4 v1.6's decision A is what brought it to light here: with a
  // fifth of the enemies gone from behind the fore columns, the scripted bot
  // below no longer met enough of them to measure anything.
  //
  // A run with no faction is unchanged, because both parameters default to
  // nothing. A test that supplies its own fire track still submits that one;
  // what the chunk requests carry is the plan, which is what the server
  // bounds them by.
  let steer: Int8Array = new Int8Array(0);
  let previous = -1;
  for (let guard = 0; guard < 4000; guard += 1) {
    steer = autoTape(held, options.maxFrames ?? 3000, options.factionId ?? 0);
    if (steer.length === previous) break;
    previous = steer.length;
    h.clock.atLeast(openedAt + Math.round((steer.length * 1000) / 60));
    const planned =
      options.factionId === undefined ? undefined : autoFire(held, steer, options.factionId);
    const next = await app.inject({
      method: "POST",
      url: `/v1/runs/${opened.runId}/chunks/${haveThrough + 1}`,
      payload: {
        tape: honestTape(held, steer, {
          ...(planned === undefined ? {} : { fire: planned }),
          ...(options.factionId === undefined ? {} : { factionId: options.factionId }),
          ...(options.mode === undefined ? {} : { mode: options.mode }),
        }),
      },
      remoteAddress: ip,
      headers,
    });
    if (next.statusCode !== 200) break;
    held.add(next.json() as ChunkKeys);
    haveThrough += 1;
    fetched += 1;
  }

  h.clock.atLeast(openedAt + Math.max(MIN_OPEN_GAP_MS, Math.round((steer.length * 1000) / 60)));

  const fire = options.fire?.(steer, held);
  return {
    runId: opened.runId,
    playerToken: opened.playerToken,
    source: held,
    steer,
    ...(fire === undefined ? {} : { fire }),
    tape: honestTape(held, steer, {
      ...(fire === undefined ? {} : { fire }),
      ...(options.factionId === undefined ? {} : { factionId: options.factionId }),
      ...(options.mode === undefined ? {} : { mode: options.mode }),
    }),
    fetched,
  };
};

export interface PlayedRun {
  runId: string;
  playerToken: string;
  source: FetchedChunks;
  /** The tape a client playing this steering would submit. */
  tape: string;
}

/**
 * Opens a run and plays it the way a client does.
 *
 * The client starts with the chunks the open response gave it and asks for the
 * next one when the column runs out, which is what `starved` reports. The clock
 * is wound forward to the frame the climb had reached when each request went
 * out, so the pace signal sees a run that took as long as its own frame count
 * says it did.
 */
export const playRun = async (
  h: Harness,
  steer: Int8Array,
  options: { ip?: string; playerToken?: string; build?: string; mode?: number } = {},
): Promise<PlayedRun> => {
  const ip = options.ip ?? "10.0.0.1";
  const mode = options.mode ?? 0;
  const openedAt = h.clock.now();
  const opened = await h.service.open({
    ip,
    ...(options.playerToken === undefined ? {} : { playerToken: options.playerToken }),
    ...(options.mode === undefined ? {} : { mode: options.mode }),
  });
  if (!opened.ok) throw new Error(`run would not open: ${opened.rejection}`);

  const held = new FetchedChunks();
  for (const chunk of opened.run.chunks) held.add(chunk);
  let haveThrough = opened.run.chunks.length - 1;

  let frames = 0;
  for (;;) {
    const attempt = runTape(held, steer, undefined, 0, mode);
    frames = attempt.frames;
    if (!attempt.starved) break;
    h.clock.atLeast(openedAt + Math.round((attempt.frames * 1000) / 60));
    const wire = await h.service.chunk(
      opened.run.runId,
      haveThrough + 1,
      honestTape(held, steer, { mode }),
    );
    if (wire === null) break; // Past the summit: there is nothing more to hold.
    held.add(wire);
    haveThrough += 1;
  }

  // The climb took as long as its own frame count says, and never less than
  // the gap between two opens: a test that opened twice inside it would be
  // rate-limited for reasons that have nothing to do with what it is testing.
  h.clock.atLeast(openedAt + Math.max(MIN_OPEN_GAP_MS, Math.round((frames * 1000) / 60)));

  return {
    runId: opened.run.runId,
    playerToken: opened.run.playerToken,
    source: held,
    tape: honestTape(held, steer, { build: options.build ?? "testbuild", mode }),
  };
};
