/**
 * Enemies (amendment 4.6).
 *
 * Everything here is integer pixels. An enemy's geometry is a pure function of
 * the row it sits on and the frame, with one exception the owner decided on
 * deliberately: the Robot's punch is triggered by the player coming near, and
 * a wind-up that begins on an event cannot be recovered from the current state
 * alone. The Column keeps the frame each robot armed on, exactly as it already
 * keeps which rows have been destroyed. See DECISIONS.md, "Phase 3A".
 *
 * Nothing in this file reads SimState. It is handed positions and returns
 * boxes; deciding what touches what is `sim.ts`'s job.
 */
import { CLEAR_RIGHT, FORE_CLEAR, PLATFORM_W, PLAYER_HALF_W } from "./constants.js";

export const EnemyType = {
  PUG: 0,
  SQUID: 1,
  ROBOT: 2,
  PUG_HELMET: 3,
} as const;
export type EnemyType = (typeof EnemyType)[keyof typeof EnemyType];

export const ENEMY_TYPE_COUNT = 4;

export interface EnemyBody {
  readonly width: number;
  readonly height: number;
  /** Amendment 4.6.1 to 4.6.3. Stored; nothing can damage an enemy yet. */
  readonly hitPoints: number;
}

/**
 * Body sizes, **half again as big as Phase 3A's** (amendment 4 v1.4,
 * decision D). The amendment specifies hit points and reaches but no
 * figures, so these were a starting point proposed in 3A: 26x22, 28x26,
 * 28x30 and 26x26. Play found enemies too easy to miss and too easy to walk
 * past, and the owner's answer is that they should be real obstacles - shot
 * before the player lands on their platform, or avoided.
 *
 * **The art is 50% bigger with them**, which is the point: what is drawn is
 * what can hit. Hit points and weapon damage are unchanged, so this makes
 * enemies harder to dodge, not harder to kill.
 */
export const ENEMY_BODIES: readonly EnemyBody[] = [
  { width: 39, height: 33, hitPoints: 5 }, // Pug
  { width: 42, height: 39, hitPoints: 2 }, // Squid
  { width: 42, height: 45, hitPoints: 3 }, // Robot
  { width: 39, height: 39, hitPoints: 8 }, // Pug with Helmet
];

/** Half a platform, which is also the platform's centre line. */
export const ENEMY_HALF = PLATFORM_W >> 1;

export const bodyOf = (type: EnemyType): EnemyBody => ENEMY_BODIES[type] as EnemyBody;

/**
 * Left edge of an enemy's body, in whole pixels, before wrapping.
 *
 * **Anchored by its inner edge on the platform's centre line, overhanging
 * the outer end** (decision D). Until v1.4 every body fitted inside its half
 * and was centred in it; at half again as big none of them fits, so centring
 * would spill into the other half and take the landing room with it.
 *
 * Anchoring instead means the free half is **always exactly 31 px**,
 * whichever enemy is standing there and however much bigger a future one
 * gets: the body grows outwards, off the end of the platform, and never
 * inwards. That is what keeps 4.6's guarantee - an enemy rung can still be
 * climbed - true by construction rather than by checking each figure against
 * the player's 28 px width.
 *
 * Enemies only ever sit on static platforms, so this does not take a frame:
 * there is nothing to move.
 */
export const enemyLeft = (rowX: number, type: EnemyType, side: number): number => {
  const body = bodyOf(type);
  // Side 0 is the left half, so its inner edge is its right one.
  return side === 0 ? rowX + ENEMY_HALF - body.width : rowX + ENEMY_HALF;
};

/** Top edge of an enemy standing on a row, in whole pixels, negative upward. */
export const enemyTop = (rowY: number, type: EnemyType): number => rowY - bodyOf(type).height;

// --- Robot (4.6.1) -----------------------------------------------------------

/** Measured from the robot's edge, horizontally, towards the player. */
export const ROBOT_ACTIVATION = 42;
export const ROBOT_REACH = 28;
export const ROBOT_WINDUP = 18;
export const ROBOT_EXTEND = 8;
export const ROBOT_HOLD = 6;
export const ROBOT_RETRACT = 10;
export const ROBOT_COOLDOWN = 36;
export const ROBOT_CYCLE = ROBOT_WINDUP + ROBOT_EXTEND + ROBOT_HOLD + ROBOT_RETRACT + ROBOT_COOLDOWN;

/**
 * Vertical reach of the trigger. The amendment gives the horizontal range and
 * says nothing about the vertical one; a robot twenty rows below must not wind
 * up at a player passing overhead, so the same 42 px is used in both
 * directions, measured edge to edge. A starting point.
 */
export const ROBOT_ACTIVATION_Y = 42;

/** How thick the punch is, for contact. A starting point. */
export const ROBOT_GLOVE_H = 12;

export const RobotPhase = {
  IDLE: 0,
  WINDUP: 1,
  EXTEND: 2,
  HOLD: 3,
  RETRACT: 4,
  COOLDOWN: 5,
} as const;
export type RobotPhase = (typeof RobotPhase)[keyof typeof RobotPhase];

/** Where a robot is in its punch, `age` frames after it armed. */
export const robotPhase = (age: number): RobotPhase => {
  if (age < 0 || age >= ROBOT_CYCLE) return RobotPhase.IDLE;
  if (age < ROBOT_WINDUP) return RobotPhase.WINDUP;
  if (age < ROBOT_WINDUP + ROBOT_EXTEND) return RobotPhase.EXTEND;
  if (age < ROBOT_WINDUP + ROBOT_EXTEND + ROBOT_HOLD) return RobotPhase.HOLD;
  if (age < ROBOT_WINDUP + ROBOT_EXTEND + ROBOT_HOLD + ROBOT_RETRACT) return RobotPhase.RETRACT;
  return RobotPhase.COOLDOWN;
};

/**
 * How far the glove reaches, in whole pixels. Zero except while extending,
 * held or retracting; the punch is live only during extension and hold
 * (amendment 4.6.1), and a retracting glove is drawn but harmless.
 */
export const robotReach = (age: number): number => {
  const phase = robotPhase(age);
  if (phase === RobotPhase.EXTEND) {
    return Math.trunc((ROBOT_REACH * (age - ROBOT_WINDUP + 1)) / ROBOT_EXTEND);
  }
  if (phase === RobotPhase.HOLD) return ROBOT_REACH;
  if (phase === RobotPhase.RETRACT) {
    const left = ROBOT_WINDUP + ROBOT_EXTEND + ROBOT_HOLD + ROBOT_RETRACT - age;
    return Math.trunc((ROBOT_REACH * left) / ROBOT_RETRACT);
  }
  return 0;
};

/** The punch connects only while it is going out or held out. */
export const robotLive = (age: number): boolean => {
  const phase = robotPhase(age);
  return phase === RobotPhase.EXTEND || phase === RobotPhase.HOLD;
};

// --- Squid (4.6.2) -----------------------------------------------------------

/** One PLATFORM_W, given. */
export const SQUID_REACH = PLATFORM_W;
export const SQUID_OUT = 60;
export const SQUID_RETRACTED = 300;
export const SQUID_CYCLE = SQUID_OUT + SQUID_RETRACTED;
/**
 * Coprime with 360 so neighbouring squids do not fall into lockstep, and
 * deliberately not MOVE_PHASE_STRIDE (37), so squid phase and platform phase
 * do not beat together.
 */
export const SQUID_STRIDE = 53;

/** How thick the tentacle is, for contact. A starting point. */
export const SQUID_TENTACLE_H = 10;
/**
 * Frames spent reaching out and drawing back, inside the 60 the tentacle is
 * out for. The amendment gives only "out 60 frames"; a tentacle that appeared
 * at full length in one frame would be unreadable, so it travels. A starting
 * point.
 */
export const SQUID_RAMP = 12;

export const squidPhase = (rowIndex: number, frame: number): number => {
  const phase = (frame + rowIndex * SQUID_STRIDE) % SQUID_CYCLE;
  return phase < 0 ? phase + SQUID_CYCLE : phase;
};

/** How far the tentacle reaches at this frame, in whole pixels. */
export const squidReach = (rowIndex: number, frame: number): number => {
  const phase = squidPhase(rowIndex, frame);
  if (phase >= SQUID_OUT) return 0;
  if (phase < SQUID_RAMP) return Math.trunc((SQUID_REACH * (phase + 1)) / SQUID_RAMP);
  if (phase >= SQUID_OUT - SQUID_RAMP) {
    return Math.trunc((SQUID_REACH * (SQUID_OUT - phase)) / SQUID_RAMP);
  }
  return SQUID_REACH;
};

// --- Reach direction ---------------------------------------------------------

/**
 * Which way a squid reaches: across its platform, away from the edge it sits
 * on. A squid on the left half sweeps the landable half and beyond, so it is
 * avoided by timing rather than by standing still - which is the point of
 * giving it a cycle at all.
 */
export const squidDirection = (side: number): -1 | 1 => (side === 0 ? 1 : -1);

/**
 * Half a platform is 31 px and the player is 28 px wide, so the half an enemy
 * does not occupy is always wide enough to land on. Exported as the thing the
 * landable-half test asserts rather than a number repeated in it.
 *
 * Still true at v1.4's bigger bodies, and now true by construction rather
 * than by measurement: `enemyLeft` anchors the inner edge on the centre line,
 * so the free half is 31 px whatever the figure is (decision D).
 */
export const LANDABLE_HALF = ENEMY_HALF;
export const PLAYER_WIDTH = PLAYER_HALF_W * 2;

// --- The fore columns (4.6, v1.6, decision A) ---------------------------------

/**
 * The widest an enemy's whole body reaches, left and right of the row's own
 * `x`, in whole pixels - the figure plus everything it can extend.
 *
 * "Whole body" is the decision's phrase and it includes reach:
 *
 * | Enemy | Counted |
 * |---|---|
 * | Pug, Pug with Helmet | the body |
 * | Squid | the body and the tentacle at full extension, on its own side |
 * | Robot | the body and the glove at full reach, **on both sides** |
 *
 * The Robot is measured both ways because its punch is aimed at the player
 * (4.6.1) and which way it will swing is not known when the row is
 * generated. The only way to guarantee a visible glove is to require that it
 * would be visible either way; the alternative is a punch that comes out of a
 * column, which is what this exists to stop.
 *
 * Unwrapped on purpose: the span is compared against the clear centre as it
 * is, so a body that would straddle the seam fails for being outside it
 * rather than being wrapped into two pieces.
 */
export const enemySpan = (
  rowX: number,
  type: EnemyType,
  side: number,
): { left: number; right: number } => {
  const body = bodyOf(type);
  const left = enemyLeft(rowX, type, side);
  let from = left;
  let to = left + body.width;

  if (type === EnemyType.ROBOT) {
    from -= ROBOT_REACH;
    to += ROBOT_REACH;
  } else if (type === EnemyType.SQUID) {
    if (squidDirection(side) === 1) to += SQUID_REACH;
    else from -= SQUID_REACH;
  }

  return { left: from, right: to };
};

/**
 * Whether this half of this platform leaves the enemy's whole body inside the
 * clear centre of the screen, without wrapping (v1.6, decision A).
 *
 * `column.ts` asks it twice per row at most - the drawn side, then the other
 * one - and places no enemy if neither answers yes. It takes no frame and no
 * stream: enemies stand on static platforms, so there is nothing to move.
 */
export const enemyFitsClear = (rowX: number, type: EnemyType, side: number): boolean => {
  const span = enemySpan(rowX, type, side);
  return span.left >= FORE_CLEAR && span.right <= CLEAR_RIGHT;
};
