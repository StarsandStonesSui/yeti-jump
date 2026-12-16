/**
 * Enemy contact (amendment 4.6, Phase 3A).
 *
 * **The sweep, exactly.** A frame moves the player by at most 19 px
 * vertically (the spring) and 4.1 px horizontally (`MAX_VX`), while the
 * player's box is 36 px tall and 28 px wide. The box at the start of a frame
 * therefore always overlaps the box at the end, so the two boxes together
 * cover every point the player passed through - there is no gap between them
 * for a small enemy to sit in. Testing both, against this frame's enemy
 * geometry, is a complete swept test with no division and no sub-stepping,
 * and `contact.test.ts` pins the inequality it rests on.
 *
 * The horizontal test is the same wrap-aware one the platforms use, so an
 * enemy beside the seam hits a player on the other side of it.
 */
import { Column, PlatformType, type Row } from "./column.js";
import {
  PLAYER_HALF_H_FX,
  PLAYER_HALF_W_FX,
  WORLD_W,
  WORLD_W_FX,
} from "./constants.js";
import {
  EnemyType,
  ROBOT_ACTIVATION,
  ROBOT_ACTIVATION_Y,
  ROBOT_CYCLE,
  ROBOT_GLOVE_H,
  SQUID_TENTACLE_H,
  bodyOf,
  enemyLeft,
  enemyTop,
  robotLive,
  robotReach,
  squidDirection,
  squidReach,
} from "./enemies.js";
import { SCALE } from "./fixed.js";
import { overlapsHorizontally } from "./geometry.js";
import type { SimState } from "./sim.js";

/** A box in the world, whole pixels, left edge unwrapped. */
export interface Hazard {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

const wrapped = (left: number): number => {
  let x = left % WORLD_W;
  if (x < 0) x += WORLD_W;
  return x;
};

/** The body an enemy always has, wherever it is in its cycle. */
export const enemyBody = (row: Row): Hazard | null => {
  if (row.enemy === null) return null;
  const body = bodyOf(row.enemy.type);
  return {
    left: enemyLeft(row.x, row.enemy.type, row.enemy.side),
    top: enemyTop(row.y, row.enemy.type),
    width: body.width,
    height: body.height,
  };
};

/**
 * The Squid's tentacle, or null while it is drawn in. It reaches across its
 * platform, away from the edge it sits on, so the landable half is swept
 * periodically rather than permanently - the squid is avoided by timing.
 */
export const squidTentacle = (row: Row, frame: number): Hazard | null => {
  if (row.enemy === null || row.enemy.type !== EnemyType.SQUID) return null;
  const reach = squidReach(row.index, frame);
  if (reach <= 0) return null;

  const body = enemyBody(row) as Hazard;
  const direction = squidDirection(row.enemy.side);
  const left = direction === 1 ? body.left + body.width : body.left - reach;
  return {
    left,
    // Half way up the body, so it reads as an arm rather than a floor.
    top: body.top + ((body.height - SQUID_TENTACLE_H) >> 1),
    width: reach,
    height: SQUID_TENTACLE_H,
  };
};

/**
 * The Robot's glove, or null when it is not out. `age` is frames since the
 * robot armed; the punch only connects while extending or held (4.6.1), so a
 * retracting glove is drawn by the renderer and ignored here.
 */
export const robotGlove = (row: Row, age: number, direction: -1 | 1): Hazard | null => {
  if (row.enemy === null || row.enemy.type !== EnemyType.ROBOT) return null;
  if (!robotLive(age)) return null;
  const reach = robotReach(age);
  if (reach <= 0) return null;

  const body = enemyBody(row) as Hazard;
  const left = direction === 1 ? body.left + body.width : body.left - reach;
  return {
    left,
    top: body.top + ((body.height - ROBOT_GLOVE_H) >> 1),
    width: reach,
    height: ROBOT_GLOVE_H,
  };
};

/** The glove the renderer draws, out or drawing back. Never used for contact. */
export const robotGloveShown = (row: Row, age: number, direction: -1 | 1): Hazard | null => {
  if (row.enemy === null || row.enemy.type !== EnemyType.ROBOT) return null;
  const reach = robotReach(age);
  if (reach <= 0) return null;
  const body = enemyBody(row) as Hazard;
  const left = direction === 1 ? body.left + body.width : body.left - reach;
  return {
    left,
    top: body.top + ((body.height - ROBOT_GLOVE_H) >> 1),
    width: reach,
    height: ROBOT_GLOVE_H,
  };
};

/**
 * Whether a player box touches a hazard. `topFx` and `bottomFx` are the box's
 * edges as offsets from the state's origin; `xFx` is its centre, wrapped.
 */
export const touches = (
  state: SimState,
  xFx: number,
  topFx: number,
  bottomFx: number,
  hazard: Hazard,
): boolean => {
  const hazardTop = (hazard.top - state.origin) * SCALE;
  const hazardBottom = hazardTop + hazard.height * SCALE;
  if (topFx >= hazardBottom || bottomFx <= hazardTop) return false;
  return overlapsHorizontally(xFx, wrapped(hazard.left) * SCALE, hazard.width * SCALE);
};

/** Shortest signed horizontal gap between two spans, around the cylinder. */
const gapTo = (fromCentre: number, toCentre: number): number => {
  let delta = toCentre - fromCentre;
  if (delta > WORLD_W_FX / 2) delta -= WORLD_W_FX;
  else if (delta < -WORLD_W_FX / 2) delta += WORLD_W_FX;
  return delta;
};

/**
 * Arms every robot the player has come near.
 *
 * **Its own pass, ahead of contact** (Phase 3D). It used to be interleaved
 * with the contact test, which returned on the first touch - so a robot above
 * whatever touched the player first was not armed on that frame, and whether
 * it wound up depended on which enemy the loop reached first. That was
 * invisible while a touch ended the run; with a Barrier, a Bubble or a Halo
 * the climb goes on and the difference is real. Arming is also the reason
 * contact cannot simply stop early any more: this pass has to run over every
 * row whatever contact finds.
 *
 * Arming cannot hit on the same frame: the punch starts with eighteen frames
 * of wind-up, which is the warning.
 */
export const armRobots = (state: SimState, column: Column): void => {
  for (let index = state.nextRow; index <= column.topIndex; index += 1) {
    if (column.isDestroyed(index)) continue;
    if (column.isEnemyDefeated(index)) continue;
    const row = column.rowAt(index);
    if (row.enemy === null || row.enemy.type !== EnemyType.ROBOT) continue;
    if (row.type === PlatformType.SUMMIT) continue;
    armRobotIfNear(state, column, row, enemyBody(row) as Hazard);
  }
};

/**
 * Every enemy that touched the player this frame, by row index, in ascending
 * row order.
 *
 * **All of them, not the first** (amendment 4 v1.4, decision H). A Halo
 * rescue destroys the enemy that struck, and "if several enemies strike on
 * that frame, all of them are destroyed" - so the caller needs the list
 * rather than a yes. An empty array is the common case and costs one
 * allocation a frame.
 *
 * Arming is no longer done here: `armRobots` runs first, over every row.
 */
export const enemyContact = (
  state: SimState,
  column: Column,
  previousXFx: number,
  previousYFx: number,
): number[] => {
  const topNow = state.y - PLAYER_HALF_H_FX;
  const bottomNow = state.y + PLAYER_HALF_H_FX;
  const topBefore = previousYFx - PLAYER_HALF_H_FX;
  const bottomBefore = previousYFx + PLAYER_HALF_H_FX;
  const struck: number[] = [];

  for (let index = state.nextRow; index <= column.topIndex; index += 1) {
    if (column.isDestroyed(index)) continue;
    // A defeated enemy stops touching the player (Phase 3B). This covers its
    // body, its tentacle and - the case worth naming - a Robot's glove
    // mid-punch: the whole row is skipped, so a robot shot during its wind-up
    // withdraws the fist rather than landing a blow from beyond the grave.
    if (column.isEnemyDefeated(index)) continue;
    const row = column.rowAt(index);
    if (row.enemy === null || row.type === PlatformType.SUMMIT) continue;

    const body = enemyBody(row) as Hazard;

    if (row.enemy.type === EnemyType.ROBOT) {
      const armed = column.robotArmed(index);
      if (armed !== undefined) {
        const age = state.frame - armed.frame;
        const glove = robotGlove(row, age, armed.direction);
        if (
          glove !== null &&
          (touches(state, state.x, topNow, bottomNow, glove) ||
            touches(state, previousXFx, topBefore, bottomBefore, glove))
        ) {
          struck.push(index);
          continue;
        }
      }
    }

    if (row.enemy.type === EnemyType.SQUID) {
      const tentacle = squidTentacle(row, state.frame);
      if (
        tentacle !== null &&
        (touches(state, state.x, topNow, bottomNow, tentacle) ||
          touches(state, previousXFx, topBefore, bottomBefore, tentacle))
      ) {
        struck.push(index);
        continue;
      }
    }

    if (
      touches(state, state.x, topNow, bottomNow, body) ||
      touches(state, previousXFx, topBefore, bottomBefore, body)
    ) {
      struck.push(index);
    }
  }

  return struck;
};

/**
 * A robot winds up when the player comes within range of its edge, measured
 * horizontally and vertically, and swings towards where the player was at
 * that moment. It stays armed for one whole cycle and then may arm again.
 */
const armRobotIfNear = (state: SimState, column: Column, row: Row, body: Hazard): void => {
  const armed = column.robotArmed(row.index);
  if (armed !== undefined && state.frame - armed.frame < ROBOT_CYCLE) return;

  const bodyTop = (body.top - state.origin) * SCALE;
  const bodyBottom = bodyTop + body.height * SCALE;
  const playerTop = state.y - PLAYER_HALF_H_FX;
  const playerBottom = state.y + PLAYER_HALF_H_FX;
  const verticalGap =
    playerTop >= bodyBottom
      ? playerTop - bodyBottom
      : playerBottom <= bodyTop
        ? bodyTop - playerBottom
        : 0;
  if (verticalGap > ROBOT_ACTIVATION_Y * SCALE) return;

  const bodyCentre = (wrapped(body.left) + (body.width >> 1)) * SCALE;
  const delta = gapTo(bodyCentre, state.x);
  const edgeGap = Math.abs(delta) - (body.width * SCALE) / 2 - PLAYER_HALF_W_FX;
  if (edgeGap > ROBOT_ACTIVATION * SCALE) return;

  // Towards the player. A player exactly level with the robot's centre is
  // swung at to the right, so the choice is total.
  column.armRobot(row.index, state.frame, delta < 0 ? -1 : 1);
};
