/**
 * The autopilot the golden fixtures are generated with.
 *
 * Its own module, with no node built-ins anywhere in it, so the browser suite
 * can import it over the dev server and climb the same way Node does. A single
 * `node:crypto` import next door was enough to stop that.
 */
import type { ChunkSource } from "../src/chunks.js";
import { Column, PlatformType } from "../src/column.js";
import { findTarget } from "../src/combat.js";
import { GRAVITY_FX, PLATFORM_W, PLAYER_HALF_H_FX, WORLD_W_FX } from "../src/constants.js";
import { SCALE, fxDiv, fxMul } from "../src/fixed.js";
import { type SimState, absoluteY, createState, step } from "../src/sim.js";
import { Weapon, statsOf, weaponOf } from "../src/weapons.js";

const HALF_WORLD_FX = WORLD_W_FX / 2;
const HALF_PLATFORM_FX = (PLATFORM_W / 2) * SCALE;
/** Frames of velocity the autopilot steers ahead of itself, so it stops turning in time. */
const LOOKAHEAD = 8;
/**
 * Hysteresis. Without it the autopilot corrects on a half-pixel error and flips
 * direction every other frame, which is both nothing like human input and
 * pathological for a run-length encoded tape: it made the golden fixtures ten
 * times larger than they needed to be.
 */
const ENGAGE = 6 * SCALE;
const RELEASE = 2 * SCALE;

/**
 * How close a melee weapon waits for, in whole pixels (Phase 3B).
 *
 * The Sword reaches 63 px - 42 of reach, an 8 px blade, half a 26 px body -
 * and the Barrier's circle is 56, so 72 covers both with a little margin.
 */
const MELEE_REACH = 72;

/**
 * Whether to hold fire this frame.
 *
 * **Two rules, because the weapons need two**, and each was measured rather
 * than guessed (DECISIONS.md, "Phase 3B", milestone 4):
 *
 * - anything that **travels** fires at a target anywhere in view, because a
 *   projectile auto-aims and crosses the gap itself;
 * - a **melee** weapon waits until it can reach, because a Sword that swings
 *   at an enemy 300 px away has spent its 180-frame cooldown on nothing.
 *
 * The naive rule the brief offers to start with - hold fire whenever an enemy
 * is on screen - is this one's first half, and on its own it leaves the Knight
 * and the Monk hitting almost nothing. Measuring a faction with a policy that
 * cannot use its weapon would report the policy as a property of the weapon.
 */
export const shouldFire = (state: SimState, column: Column, travels: boolean): number => {
  // No weapon, nothing to decide - and `findTarget` walks every row in view,
  // which the solver would otherwise pay for on every frame of every rollout
  // of every unarmed run.
  if (state.weapon === Weapon.NONE) return 0;
  const target = findTarget(state, column);
  if (target === null) return 0;
  if (travels) return 1;
  return target.dx * target.dx + target.dy * target.dy <= MELEE_REACH * MELEE_REACH ? 1 : 0;
};

/** Shortest signed distance from a to b around the cylinder. */
const cylinderDelta = (from: number, to: number): number => {
  let d = to - from;
  if (d > HALF_WORLD_FX) d -= WORLD_W_FX;
  else if (d < -HALF_WORLD_FX) d += WORLD_W_FX;
  return d;
};

/**
 * A modest autopilot. It aims at the highest intact platform BELOW the apex of
 * the current arc, which is the highest one it can actually land on, and steers
 * ahead of its own velocity so it does not sail past. It is not a good player,
 * but it climbs hundreds of metres, which is what golden fixtures need.
 */
const chooseSteer = (state: SimState, column: Column, previous: number): number => {
  const apex = state.vy < 0 ? state.y - fxDiv(fxMul(state.vy, state.vy), 2 * GRAVITY_FX) : state.y;
  const apexFoot = absoluteY(state, apex) + PLAYER_HALF_H_FX;

  let target = -1;
  let bestY = Infinity;
  for (let index = state.nextRow; index <= column.topIndex; index += 1) {
    if (column.isDestroyed(index)) continue;
    const row = column.rowAt(index);
    if (row.type === PlatformType.BREAKABLE) continue;
    const rowY = row.y * SCALE;
    if (rowY < apexFoot) continue; // above the apex: unreachable on this arc
    if (rowY < bestY) {
      bestY = rowY;
      target = index;
    }
  }
  if (target < 0) return 0;

  const row = column.rowAt(target);
  const centre = column.platformX(row, state.frame) * SCALE + HALF_PLATFORM_FX;
  const aim = cylinderDelta(state.x, centre) - state.vx * LOOKAHEAD;
  if (aim >= ENGAGE) return 1;
  if (aim <= -ENGAGE) return -1;
  // Already steering: hold the line until the error is genuinely small.
  if (previous === 1 && aim > RELEASE) return 1;
  if (previous === -1 && aim < -RELEASE) return -1;
  return 0;
};

/**
 * The autopilot's own continuation of a tape: replay `prefix`, then let the
 * autopilot drive for `frames` more.
 *
 * The solver needs this to compare a planned window against a reactive one.
 * Padded with neutral frames so a window is always the length it asked for;
 * nothing is recorded after the run ends, so the padding never matters.
 */
export const autoContinue = (
  source: ChunkSource,
  prefix: Int8Array,
  frames: number,
  factionId = 0,
): Int8Array => {
  const column = new Column(source);
  const state = createState(column, factionId);
  const travels = statsOf(weaponOf(factionId)).projectile;
  for (let i = 0; i < prefix.length && state.outcome === "climbing"; i += 1) {
    if (!step(state, prefix[i] as number, shouldFire(state, column, travels), column)) break;
  }

  const out: number[] = [];
  let previous = 0;
  while (state.outcome === "climbing" && out.length < frames) {
    const steer = chooseSteer(state, column, previous);
    previous = steer;
    if (!step(state, steer, shouldFire(state, column, travels), column)) break;
    out.push(steer);
  }
  while (out.length < frames) out.push(0);
  return Int8Array.from(out);
};

/**
 * The fire track that `shouldFire` produces for a given steer track.
 *
 * Firing changes the run - a dead enemy is not in view and not in reach - so
 * the two cannot be decided separately. This replays the steering and makes
 * each frame's decision against the state that frame actually has, which is
 * the same thing `runTape` will then reproduce from the pair.
 */
export const autoFire = (
  source: ChunkSource,
  steer: Int8Array,
  factionId: number,
): Int8Array => {
  const column = new Column(source);
  const state = createState(column, factionId);
  const travels = statsOf(weaponOf(factionId)).projectile;
  const fire = new Int8Array(steer.length);
  for (let i = 0; i < steer.length && state.outcome === "climbing"; i += 1) {
    const held = shouldFire(state, column, travels);
    fire[i] = held;
    if (!step(state, steer[i] as number, held, column)) break;
  }
  return fire;
};

/**
 * Plays a column with the autopilot and returns the tape it produced. It takes
 * a chunk source rather than a seed so that the verifier's tests can drive it
 * against a real run's delivered chunks, which is the only way to generate a
 * tape by the path a client actually takes.
 */
export const autoTape = (
  source: ChunkSource,
  maxFrames: number,
  factionId = 0,
): Int8Array => {
  const column = new Column(source);
  const state = createState(column, factionId);
  const travels = statsOf(weaponOf(factionId)).projectile;
  const out: number[] = [];

  let previous = 0;
  while (state.outcome === "climbing" && out.length < maxFrames) {
    const steer = chooseSteer(state, column, previous);
    previous = steer;
    // A false return means the source has run out of chunks: the autopilot
    // has climbed past what it was given, and the tape ends there.
    if (!step(state, steer, shouldFire(state, column, travels), column)) break;
    out.push(steer);
  }
  return Int8Array.from(out);
};
