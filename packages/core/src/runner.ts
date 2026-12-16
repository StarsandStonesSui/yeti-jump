/**
 * The runner (spec 3.7). Both the browser and the verifier call this and must
 * agree on every field of the result, byte for byte.
 */
import type { ChunkSource } from "./chunks.js";
import { Column } from "./column.js";
import { SCALE } from "./fixed.js";
import { FNV_OFFSET_BASIS, fnv1aInt32 } from "./hash.js";
import { Mode, hasFlame } from "./modes.js";
import {
  type Outcome,
  type SimState,
  absoluteY,
  createState,
  metresFrom,
  rocketing,
  step,
  witchX,
  witchY,
} from "./sim.js";

export interface RunResult {
  metres: number;
  frames: number;
  /** Running FNV-1a 32-bit over every frame's state. The determinism artefact. */
  traceHash: number;
  /** How the run ended, or "climbing" if the tape ran out first. */
  outcome: Outcome;
  summited: boolean;
  /** Ended by an enemy rather than by a fall (amendment 4.6, Phase 3A). */
  struck: boolean;
  /** True when the replay stopped because a chunk was missing, not because the run ended. */
  starved: boolean;
  /**
   * The frame each chunk was first generated into, indexed by chunk index. It
   * is what the pace check compares against the wall-clock time the chunk's key
   * was fetched (amendment 4.1.10): a key cannot honestly have been asked for
   * long before the column needed it.
   */
  chunkFrames: readonly number[];
  /** Shots fired (Phase 3B). Stored per run so play data exists to tune on. */
  shots: number;
  /** Hit points dealt, which is also folded into the trace hash. */
  damageDealt: number;
  /** Enemies defeated by a weapon, indexed by enemy type. */
  defeats: readonly number[];
  /**
   * Enemies destroyed by a Halo rescue (amendment 4 v1.4, decision H), kept
   * apart from `defeats`: a kill the player earned and one their insurance
   * paid for are different numbers.
   */
  haloDefeats: number;
  /** Pickups taken, which is also folded into the trace hash (Phase 3C). */
  pickups: number;
  /** Which pickups were taken, counted by PowerUp id. For the measurements. */
  taken: readonly number[];
  /** Halos spent, and Bubbles popped. Stored per run, like shots and defeats. */
  haloRescues: number;
  bubblePops: number;
  /**
   * The frame each Rocket burst began on (amendment 4.5.4).
   *
   * The verifier needs it twice: to raise the chunk bound while a burst is
   * running, and to exclude the burst from `PACE_MISMATCH`, which is exactly
   * the shape that signal is built to catch and is legitimate here. It comes
   * from the replay rather than from the client, so a Rocket nobody picked up
   * cannot be claimed.
   */
  rocketFrames: readonly number[];
  /**
   * The highest row index the player has reached - the last row whose top is
   * at or below their highest point. The chunk bound in 4.1.6 is measured from
   * it, because it is the only statement about altitude the server can trust:
   * it comes from replaying the tape, not from a number the client chose.
   */
  highestRow: number;
}

/**
 * Folds one frame of state into the trace hash. `origin` is included alongside
 * `y` because together they ARE the vertical position (spec 3.1); hashing the
 * offset alone would not pin the rebase down.
 *
 * Phase 3B adds combat, so that it cannot diverge silently: the weapon's two
 * timers, the shot count, the facing, a running total of damage dealt, and
 * every live projectile's position. The count goes in before the positions,
 * so a frame with two projectiles cannot hash the same as one with three
 * whose first two happen to sit where the other's did.
 *
 * Damage is the field that catches the subtle divergences. Two replays can
 * agree on every position and still disagree about whether a swing connected,
 * and the running total is what makes that a different hash rather than a
 * different leaderboard entry three weeks later.
 */
export const foldFrame = (hash: number, state: SimState): number => {
  let h = hash;
  h = fnv1aInt32(h, state.frame);
  h = fnv1aInt32(h, state.x);
  h = fnv1aInt32(h, state.y);
  h = fnv1aInt32(h, state.origin);
  h = fnv1aInt32(h, state.vx);
  h = fnv1aInt32(h, state.vy);
  h = fnv1aInt32(h, state.minY);
  h = fnv1aInt32(h, state.cooldown);
  h = fnv1aInt32(h, state.action);
  h = fnv1aInt32(h, state.facing);
  h = fnv1aInt32(h, state.shots);
  h = fnv1aInt32(h, state.damageDealt);
  h = fnv1aInt32(h, state.projectiles.length);
  for (const shot of state.projectiles) {
    h = fnv1aInt32(h, shot.x);
    h = fnv1aInt32(h, shot.y);
  }
  // The power-up slots (Phase 3C, one per power-up since 3E). The brief asks
  // for **every slot**, the weapon slot, and the Tiny Witch's position and
  // cooldown - and the argument for folding all of them is the same one
  // `damageDealt` was added under: a field that decides behaviour and is not
  // folded is a divergence that passes.
  //
  // In `PowerUp` order, so the fold reads like the HUD and like the table:
  // Spring Shoes, Bubble, Rocket, Halo, then the weapon slot.
  h = fnv1aInt32(h, state.springLeft);
  h = fnv1aInt32(h, state.bubble);
  // The Bubble's remaining frames, which v1.7's decision C gave it and which
  // the 3G brief asks for by name. The charge above says whether a shield is
  // there; this says for how long, and two engines that disagreed about the
  // frame it ran out would otherwise agree about the hash right up to the hit
  // one of them absorbed and the other did not.
  h = fnv1aInt32(h, state.bubbleLeft);
  h = fnv1aInt32(h, state.rocketLeft);
  h = fnv1aInt32(h, state.halo);
  h = fnv1aInt32(h, state.bubbleGrace);
  h = fnv1aInt32(h, state.pickups);
  // The weapon slot: which weapon is in it, how long it has left, and the
  // pair of timers it owns. `slotCooldown` is also **the Tiny Witch's
  // cooldown**, since only one weapon can hold the slot - so folding it once
  // covers both the Ray Gun's clock and hers.
  h = fnv1aInt32(h, state.weaponPickup);
  h = fnv1aInt32(h, state.weaponLeft);
  h = fnv1aInt32(h, state.slotCooldown);
  h = fnv1aInt32(h, state.slotAction);
  // **Her position**, which is derived from `x`, `y` and `facing` rather than
  // stored - all three already folded. Folding it anyway is the point: it is
  // what makes two engines that disagree about the formula disagree about the
  // hash, rather than about where a beam came from. Zero when no witch is
  // held, so a run without one folds nothing about a companion it never had.
  h = fnv1aInt32(h, witchX(state));
  h = fnv1aInt32(h, witchY(state));
  // And two more that decide behaviour:
  //
  // - `sprung` decides the gravity on the next forty frames of a rise;
  // - `lastBounceTop` decides where a Halo puts the player, and a rescue to
  //   the wrong rung is exactly the kind of thing that would otherwise show up
  //   as one unreproducible tape in a thousand.
  //
  // `lastBounceX` is left out: it is `state.x` at the moment of a bounce, and
  // x is already folded on every frame including that one.
  h = fnv1aInt32(h, state.sprung);
  h = fnv1aInt32(h, state.lastBounceTop);
  // Phase 3D. `reviveLeft` decides a hundred and twenty frames of behaviour,
  // and the other two are the events the brief asks for by name.
  //
  // A deflection already shows in `vx` and a solid strike in `vy` and `y`,
  // all of them folded - but only as **values**, which some other sequence of
  // frames could have produced too. Counting the events is what makes two
  // replays that disagree about whether a bounce was deflected, or whether a
  // ceiling was struck, disagree about the hash rather than about a
  // leaderboard entry three weeks later. Same argument as `damageDealt`.
  h = fnv1aInt32(h, state.reviveLeft);
  h = fnv1aInt32(h, state.deflections);
  h = fnv1aInt32(h, state.solidStrikes);
  // Amendment 5. The flame front decides when a run ends, and a Phoenix
  // Feather moves it, so it is folded - **but only in a climb that has one**.
  // That condition is the whole of why the classic climb's hashes are
  // unchanged: a mode-0 frame folds exactly the fields it always did, and the
  // golden fixtures recorded before amendment 5 still pass untouched.
  //
  // The mode goes in first, so that two climbs whose fronts happened to sit
  // in the same place are still two different hashes.
  if (hasFlame(state.mode)) {
    h = fnv1aInt32(h, state.mode);
    h = fnv1aInt32(h, state.flameY);
  }
  return h;
};

/**
 * A replay that can be stopped and continued.
 *
 * **One engine, two callers.** The verifier replays a run twice over: once per
 * chunk request, to find out how high the player really is (amendment 4.1.6),
 * and once on submission, to score it. A second implementation for the first
 * of those would be a second simulation to keep in step with this one, and the
 * whole project rests on there being exactly one.
 *
 * So the loop lives here and `runTape` is a thin wrapper over it. Resuming is
 * then the same code as starting: `advance` feeds frames in, `result` reads
 * the same fields out, and a run replayed in twenty pieces produces the trace
 * hash of the same run replayed in one. A test asserts exactly that.
 */
export class TapeRunner {
  readonly column: Column;
  readonly state: SimState;
  /** Frames consumed so far, which is the length of the prefix replayed. */
  frames = 0;
  highestRow = 0;
  starved = false;

  private hash = FNV_OFFSET_BASIS;
  private readonly chunkFrames: number[] = [];
  private readonly rocketFrames: number[] = [];
  private rocketing = false;
  private rescues = 0;
  private pops = 0;
  private halo: 0 | 1 = 0;
  private bubble = false;

  constructor(source: ChunkSource, factionId = 0, mode: number = Mode.CLASSIC) {
    this.column = new Column(source);
    this.state = createState(this.column, factionId, mode);
    this.noteChunks();
    this.noteRows();
  }

  /** Whether more frames can still be consumed. */
  get running(): boolean {
    return this.state.outcome === "climbing" && !this.starved;
  }

  /**
   * Replays `steer` and `fire` from `from` to the end, or until the run ends.
   *
   * `from` is the caller's promise that the first `from` entries are the ones
   * already consumed. The verifier checks that promise against what it fed in
   * last time before it makes it, because a tape whose prefix changed is a
   * different run and resuming into it would score the wrong one.
   */
  advance(steer: Int8Array, fire: Int8Array | undefined, from: number): void {
    for (let index = from; index < steer.length && this.running; index += 1) {
      const held = fire === undefined ? 0 : ((fire[index] ?? 0) as number);
      if (!step(this.state, steer[index] as number, held, this.column)) {
        this.starved = true;
        return;
      }
      this.noteChunks();
      this.noteRows();
      this.noteEvents();
      this.hash = foldFrame(this.hash, this.state);
      this.frames += 1;
    }
  }

  result(): RunResult {
    return {
      metres: metresFrom(this.state, this.column.summitMetres),
      frames: this.state.frame,
      traceHash: this.hash >>> 0,
      outcome: this.state.outcome,
      summited: this.state.outcome === "summited",
      struck: this.state.outcome === "struck",
      starved: this.starved,
      chunkFrames: this.chunkFrames,
      shots: this.state.shots,
      damageDealt: this.state.damageDealt,
      defeats: this.column.defeats(),
      haloDefeats: this.column.haloDefeats,
      pickups: this.state.pickups,
      taken: this.column.pickupsTaken(),
      haloRescues: this.rescues,
      bubblePops: this.pops,
      rocketFrames: this.rocketFrames,
      highestRow: this.highestRow,
    };
  }

  /**
   * Chunks load in ascending order and are never unloaded, so the first frame
   * on which `currentChunk` reaches c is the frame the column needed chunk c.
   */
  private noteChunks(): void {
    while (this.chunkFrames.length <= this.column.currentChunk) {
      this.chunkFrames.push(this.state.frame);
    }
  }

  /**
   * The highest row the player has reached, advanced one row at a time so the
   * whole climb costs one pass rather than one scan a frame.
   *
   * "Reached" is measured against `minY`, the highest point ever held, so a
   * player who climbed and fell keeps the bound they earned - taking it back
   * would refuse chunks to someone who had legitimately already seen them.
   */
  private noteRows(): void {
    const apex = absoluteY(this.state, this.state.minY);
    while (this.highestRow < this.column.topIndex) {
      const next = this.column.rowAt(this.highestRow + 1);
      if (next.y * SCALE < apex) break;
      this.highestRow += 1;
    }
  }

  /** Rocket bursts, Halo rescues and Bubble pops, as transitions. */
  private noteEvents(): void {
    const onRocket = rocketing(this.state);
    if (onRocket && !this.rocketing) this.rocketFrames.push(this.state.frame);
    this.rocketing = onRocket;

    if (this.halo === 1 && this.state.halo === 0) this.rescues += 1;
    this.halo = this.state.halo;

    const onBubble = this.state.bubble === 1;
    if (this.bubble && !onBubble && this.state.bubbleGrace > 0) this.pops += 1;
    this.bubble = onBubble;
  }
}

/**
 * Replays a whole tape against a chunk source. The verifier's source has every
 * chunk in hand, so `step` never pauses; `starved` is the honest report for
 * the case where it does, which is a caller that handed over an incomplete
 * source rather than a property of the run.
 *
 * `fire` and `factionId` are tape v2's (amendment 4.7.2). Both default to the
 * absence of a weapon, so `runTape(source, steer)` still means what it always
 * did and **a v1 tape replays with fire always off** - which is exactly what
 * the decoder hands back for one.
 *
 * `mode` is tape v3's (amendment 5) and defaults to the classic climb, so
 * every caller written before it replays exactly what it always did.
 */
export const runTape = (
  source: ChunkSource,
  steer: Int8Array,
  fire?: Int8Array,
  factionId = 0,
  mode: number = Mode.CLASSIC,
): RunResult => {
  const runner = new TapeRunner(source, factionId, mode);
  runner.advance(steer, fire, 0);
  return runner.result();
};
