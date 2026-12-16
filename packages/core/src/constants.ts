/**
 * The constants table (spec 3.4, amendment 1 sections 1 and 2). Real units are
 * written once here and converted with toFx at load; no non-integer literal may
 * appear anywhere else in packages/core.
 *
 * Names ending _FX are fixed-point. Bare names are whole pixels / frames and
 * are used where the value feeds integer arithmetic (PRNG moduli, row layout).
 */
import { SCALE, fxDiv, fxMul, toFx } from "./fixed.js";

/**
 * The version of the simulation rules. Any change that moves a golden trace
 * hash moves this too. Runs are stamped with it and leaderboards filter on it,
 * so a rules change never has to be resolved by purging a database by hand.
 */
export const RULES_VERSION = 13;

export const WORLD_W = 360;
export const WORLD_H = 640;
export const WORLD_W_FX = WORLD_W * SCALE;
export const WORLD_H_FX = WORLD_H * SCALE;

/**
 * How much of each side of the screen the framing art covers, in world px
 * (amendment 4 v1.6, decision A).
 *
 * The `fore` layer paints a column `FORE_COLUMN` wide - 90 px of art, which
 * is 45 world px at the 2x authoring scale - at each edge, over everything
 * else. An enemy placed under one is an enemy the player cannot see, so
 * **no enemy's body, glove or tentacle may enter either column** and the
 * clear centre is the 270 px between them (4.6).
 *
 * **It is core's own number, held equal to the art's by a test.** Core may
 * not import from the client or from the asset pipeline (`tools/assets`),
 * which is where `FORE_COLUMN` lives, so the width is repeated here and
 * `packages/client/test/scene.test.ts` asserts the two agree. A column
 * widened a second time therefore fails a test rather than hiding an enemy.
 */
export const FORE_CLEAR = 45;
/** The clear centre of the screen, in whole px: [FORE_CLEAR, CLEAR_RIGHT]. */
export const CLEAR_RIGHT = WORLD_W - FORE_CLEAR;

export const PLAYER_HALF_W = 14;
export const PLAYER_HALF_H = 18;
export const PLAYER_HALF_W_FX = PLAYER_HALF_W * SCALE;
export const PLAYER_HALF_H_FX = PLAYER_HALF_H * SCALE;

export const GRAVITY_FX = toFx(0.42);
export const JUMP_VY_FX = toFx(-11.5);
export const SPRING_VY_FX = toFx(-19.0);
export const MAX_VY_DOWN_FX = toFx(16.0);

export const STEER_ACCEL_FX = toFx(0.56);
export const TURN_ASSIST = 2;
export const MAX_VX_FX = toFx(4.1);
/**
 * Deceleration with no direction held. Raised 25% from 0.12 after play: the
 * player carried too much drift after letting go.
 */
export const NEUTRAL_DRAG_FX = toFx(0.15);

export const PLATFORM_W = 62;
export const PLATFORM_H = 12; // visual only; collision is the top edge
export const PLATFORM_W_FX = PLATFORM_W * SCALE;

/**
 * The sideways push an angled platform gives on a bounce (amendment 4.4.1).
 *
 * `vx` is **set** to plus or minus this, not added to, and not clamped
 * against `MAX_VX` - which it is comfortably inside, as 4.4.1 says. Steering
 * applies again from the next frame, so it is an impulse the player can
 * fight rather than a lock.
 *
 * **2.5, up from 1.5** (amendment 4 v1.7, decision A): 1.5 was imperceptible
 * in play - fifteen pixels over ten frames, a quarter of a platform - so the
 * push is what the owner wants it to be and the **three-frame reachability
 * margin is kept**. At 2.5 the worst gap takes 39 frames to cross against 42
 * frames of air in bands 1-8, 41 in band 9 and 40 in band 10, so bands 3 to
 * 8 have the three frames the rule asks for and bands 9 and 10 have two and
 * one.
 *
 * **Bands 9 and 10 therefore carry no angled platforms**: their
 * `angledPerCent` is 0 in `@cosmic-jump/bands`, which is a rate that never
 * matches rather than a special case anywhere in the generator. v1.5 lowered
 * the push until every band could absorb it; v1.7 sets the push and lets the
 * two bands that cannot absorb it go without. `platformTypes.test.ts` is
 * where the margins are measured, and DECISIONS.md, "Phase 3G", is where it
 * is argued.
 */
export const ANGLED_VX_FX = toFx(2.5);

/** CAMERA_ANCHOR is 0.45 of WORLD_H, i.e. exactly 288 px. */
export const CAMERA_ANCHOR_PX = 288;
export const CAMERA_ANCHOR_FX = CAMERA_ANCHOR_PX * SCALE;

export const PX_PER_METRE = 10;
export const TICK_HZ = 60;
export const MAX_FRAMES = 108000;
export const STEER_LEVELS = 3;

export const MOVE_PHASE_STRIDE = 37;
/** Used only if a code path needs a move range without a band (amendment 1.1). */
export const MOVE_RANGE_DEFAULT = 54;

/** Rows are culled once they fall this far below the bottom of the view. */
export const CULL_MARGIN = 200;
export const CULL_MARGIN_FX = CULL_MARGIN * SCALE;

/**
 * Height of each band, in metres. Not secret: a player can see where the colour
 * changes. How MANY bands there are, and where the summit is, are secret and
 * live in `@cosmic-jump/bands` (amendment 4 section 4.2.2).
 */
export const BAND_METRES = 500;
export const BAND_PX = BAND_METRES * PX_PER_METRE;

/**
 * A band's cumulative pickup weights: one entry per member of `POWERUPS`, in
 * that order, ending at 100 (amendment 4.5).
 *
 * Named rather than written out at every signature, because it went from five
 * entries to seven in v1.5's decision G and a tuple written in five places is
 * a tuple that only gets changed in four of them. It lives here, beside
 * `Band`, because it is part of the band table's shape - and because
 * `powerups.ts` already imports this file, so nothing new depends on anything.
 */
export type PickupWeights = readonly [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
];

export interface Band {
  /** Cumulative weights over [STATIC, MOVING, BREAKABLE, VANISHING], ending at 100. */
  readonly cumulative: readonly [number, number, number, number];
  readonly springPerMille: number;
  readonly spacing: number;
  readonly jitter: number;
  readonly movePeriod: number;
  readonly moveRange: number;
  /**
   * How many of a band's eligible rows carry an enemy, per thousand. Eligible
   * means a static platform above row 5 (amendment 4.6, Phase 3A).
   */
  readonly enemyPerMille: number;
  /**
   * Cumulative weights over [Pug, Squid, Robot, Pug with Helmet], ending at
   * 100. A type with no weight does not appear in that band.
   */
  readonly enemyCumulative: readonly [number, number, number, number];
  /**
   * How many of a band's eligible rungs carry a pickup, per thousand. Eligible
   * means a durable rung above row 5 carrying no enemy (amendment 4.5, owner
   * decision D, Phase 3C).
   */
  readonly powerupPerMille: number;
  /**
   * Cumulative weights over [Spring Shoes, Bubble, Halo, Ray Gun, Rocket,
   * Crossbow, Tiny Witch], ending at 100. A pickup with no weight does not
   * appear in that band.
   *
   * Seven entries since amendment 4 v1.5's decision G. Bands 1 and 2 reach
   * 100 at the Rocket and repeat it twice, which is how the two new pickups
   * are kept out of them.
   */
  readonly powerupCumulative: PickupWeights;
  /**
   * The share of this band's **rungs** that deflect, as a whole percentage
   * (amendment 4.4.1, Phase 3D, decision B). Zero in bands 1, 2 and 11.
   */
  readonly angledPerCent: number;
  /**
   * The share of this band's **half-steps** that are thorny, and the share
   * that are solid, as whole percentages (4.4.2, 4.4.3, decisions A and B).
   * They partition one roll, thorny first.
   */
  readonly thornyPerCent: number;
  readonly solidPerCent: number;
}

/**
 * Band index for a row's own y, in whole pixels. Never the player's position.
 *
 * Unclamped at the top, because core no longer knows how many bands there are.
 * The caller resolves the index against whatever table it holds, and the chunk
 * source only ever delivers bands that exist.
 */
export const bandIndexForY = (y: number): number => {
  const index = Math.floor(-y / BAND_PX);
  // <= 0 rather than < 0: Math.floor(-0) is -0, which is not less than zero.
  return index <= 0 ? 0 : index;
};

/**
 * Reachability (amendment 1.2). The maximum rise from a normal bounce.
 */
export const MAX_RISE_FX = fxDiv(fxMul(JUMP_VY_FX, JUMP_VY_FX), 2 * GRAVITY_FX);

/**
 * The checks that used to run as module-load assertions over a band table core
 * owned. Core no longer owns one, so they are functions, and whoever holds a
 * table runs them against it at startup. A rule nobody runs is not a rule, so
 * the verifier calls `checkBandTable` before it serves anything.
 *
 * Each returns a list of problems; an empty list means the table is sound.
 */
export const checkBandTable = (bands: readonly Band[]): string[] => {
  const problems: string[] = [];

  for (const [index, entry] of bands.entries()) {
    const n = index + 1;

    // Amendment 4.2: every band's four weights sum to exactly 100.
    if (entry.cumulative[3] !== 100) {
      problems.push(`Band ${n} weights sum to ${entry.cumulative[3]}, not 100`);
    }

    // The ladder rule: a destructible row is offered at half a step above the
    // anchor, and must stay below the next rung or rows would leave height
    // order and the swept landing test would pick the wrong platform.
    const highestHalfStep = (entry.spacing + entry.jitter) >> 1;
    const lowestRung = entry.spacing - entry.jitter;
    if (highestHalfStep >= lowestRung) {
      problems.push(
        `Band ${n}: a half-step of ${highestHalfStep}px can reach or pass the next rung at ${lowestRung}px`,
      );
    }

    // Two destructible rows never follow one another, so the second roll is
    // remapped into the indestructible part of the table. That part cannot be
    // empty or there would be nothing to remap it to.
    if (entry.cumulative[1] === 0) {
      problems.push(`Band ${n} has no static or moving weight to fall back on`);
    }

    // A moving platform's travel is a triangle wave over whole frames, which
    // can only turn around exactly on the beat if the period is even.
    if (entry.movePeriod % 2 !== 0) {
      problems.push(`Band ${n} has an odd move period of ${entry.movePeriod} frames`);
    }

    // Amendment 4.4: thorny and solid partition one roll over the half-steps,
    // so together they cannot ask for more half-steps than the band has. A
    // table that overflowed would silently stop placing solid platforms.
    if (entry.thornyPerCent + entry.solidPerCent > 100) {
      problems.push(
        `Band ${n} asks for ${entry.thornyPerCent}% thorny and ${entry.solidPerCent}% solid half-steps, which is more than all of them`,
      );
    }
    if (entry.angledPerCent > 100) {
      problems.push(`Band ${n} asks for ${entry.angledPerCent}% angled rungs`);
    }

    // Amendment 4.5: the pickup weights are cumulative, so they must rise and
    // must not pass 100. Added in v1.5 with the two new pickups, because the
    // tuple went from five entries to seven: a table whose last entry stopped
    // at 100 before the Crossbow would silently place no Crossbow, and a
    // table that went past it would place a pickup the roll can never reach.
    let previous = 0;
    for (const [slot, weight] of entry.powerupCumulative.entries()) {
      if (weight < previous) {
        problems.push(`Band ${n}'s pickup weights fall at entry ${slot}: ${weight} after ${previous}`);
      }
      previous = weight;
    }
    if (previous > 100) {
      problems.push(`Band ${n}'s pickup weights reach ${previous}, more than 100`);
    }
    // 4.4.2: a thorny platform ends the run on landing, so a band that had
    // nothing but thorny half-steps would be a band of traps. They are
    // optional rows, but the ladder rule's whole point is that the climb has
    // a choice, and this keeps the half-steps mostly useful.
    if (entry.thornyPerCent > 50) {
      problems.push(`Band ${n} makes ${entry.thornyPerCent}% of its half-steps lethal`);
    }
  }

  // The worst spacing in any band must sit inside three quarters of the maximum
  // rise. If this fails after a constant change, raise it rather than adjusting
  // the tolerance.
  const worst = bands.reduce((most, entry) => Math.max(most, entry.spacing + entry.jitter), 0);
  if (worst * SCALE * 100 > MAX_RISE_FX * 75) {
    problems.push(
      `Unreachable column: worst row spacing ${worst}px exceeds 75% of the ` +
        `${MAX_RISE_FX / SCALE}px maximum bounce rise`,
    );
  }

  return problems;
};

/** Throws on the first problem. What a service calls at startup. */
export const assertBandTable = (bands: readonly Band[]): void => {
  const problems = checkBandTable(bands);
  if (problems.length > 0) throw new Error(problems.join("; "));
};

/** The worst row spacing in a table, for reachability tests. */
export const worstSpacing = (bands: readonly Band[]): number =>
  bands.reduce((most, entry) => Math.max(most, entry.spacing + entry.jitter), 0);

// --- The Rising Flame (amendment 5, the Cinder Dominion climb) -------------
//
// The only rule the Cinder climb adds. A wall of Pyraxis fire rises up the
// column at one steady speed, from a fixed distance below the start, and a
// climber it reaches is burned. None of these values is read by the classic
// climb, which is why every classic trace hash is unchanged by them.
//
// **Every value below is a starting point** (amendment 5, section 5.6), to be
// played and retuned exactly as the amendment 4 starting points were.

/**
 * How fast the flame rises, px per frame. 0.8 px a frame is 48 px a second,
 * which is **4.8 m/s**.
 *
 * Measured against the golden autopilot (DECISIONS.md, "Amendment 5"): it
 * climbs at 15 to 18 m/s while it is moving and averages 4.9 to 5.8 m/s over
 * a whole run once its stalls are counted. 4.8 m/s sits just under that
 * average, so steady climbing outruns the fire comfortably and a long stall -
 * circling an enemy, waiting on a moving rung - is what lets it catch up.
 * That is the pressure the Battlefield REDSEC ring applies: not a chaser, but
 * a deadline that never stops.
 */
export const FLAME_VY_FX = toFx(0.8);
/** Where the flame front starts, in whole px below the start platform. 40 m. */
export const FLAME_START_PX = 400;
/** Frames before the flame begins to rise. Three seconds to get going. */
export const FLAME_DELAY_FRAMES = 180;
/**
 * How far below a Phoenix Feather's rescue point the flame is pushed back,
 * in whole px: 30 m. A rescue that left the fire where it was would rescue the
 * player into it.
 */
export const FLAME_SETBACK_PX = 300;
