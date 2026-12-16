/**
 * Wrap-aware overlap, used by landing and by enemy contact.
 *
 * Its own module so that `contact.ts` can have it without importing
 * `sim.ts` for a value: the two already refer to each other, and a cycle that
 * carries only types is erased at build time while one that carries a
 * function is not.
 */
import { PLATFORM_W_FX, PLAYER_HALF_W_FX, WORLD_W_FX } from "./constants.js";

/** Horizontal overlap of the player's AABB with a span, accounting for wrap. */
export const overlapsHorizontally = (
  playerX: number,
  leftFx: number,
  widthFx: number = PLATFORM_W_FX,
): boolean => {
  const playerLeft = playerX - PLAYER_HALF_W_FX;
  const playerRight = playerX + PLAYER_HALF_W_FX;

  let left = leftFx;
  if (playerLeft < left + widthFx && playerRight > left) return true;
  left = leftFx - WORLD_W_FX;
  if (playerLeft < left + widthFx && playerRight > left) return true;
  left = leftFx + WORLD_W_FX;
  if (playerLeft < left + widthFx && playerRight > left) return true;
  return false;
};

/** An axis-aligned box in fx, left edge unwrapped. */
export interface BoxFx {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

/**
 * Whether the segment from (x0,y0) to (x1,y1) touches a box. Exact, integer
 * arithmetic, no division (Phase 3B).
 *
 * This is the swept test amendment 4.7.3 asks for, and it is used by both
 * projectiles and the sword's arc so there is one answer to "did that reach
 * hit that enemy" rather than two that can disagree.
 *
 * **Why no division.** The usual slab method divides by the segment's delta
 * to get entry and exit parameters. Instead both are kept as fractions over a
 * positive denominator and compared by cross-multiplication, so nothing is
 * rounded and no case needs an epsilon.
 *
 * **The magnitudes, because they matter for a port.** Coordinates are fx, so
 * at most about 46 million over a run's rebase window, and a segment's delta
 * is at most a projectile's 16 px/frame, about 1 million. The products below
 * are therefore under 5 x 10^13, comfortably inside the 2^53 where a double
 * holds an integer exactly - but a port to a 32-bit integer language needs
 * 64-bit intermediates here.
 */
export const segmentHitsBox = (
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  box: BoxFx,
): boolean => {
  // Entry and exit as fractions enterNum/enterDen and exitNum/exitDen, with
  // positive denominators, starting at 0/1 and 1/1.
  let enterNum = 0;
  let enterDen = 1;
  let exitNum = 1;
  let exitDen = 1;

  for (let axis = 0; axis < 2; axis += 1) {
    const from = axis === 0 ? x0 : y0;
    const delta = (axis === 0 ? x1 : y1) - from;
    const low = axis === 0 ? box.left : box.top;
    const high = axis === 0 ? box.right : box.bottom;

    if (delta === 0) {
      // Parallel to this axis: either always inside the slab or never.
      if (from < low || from > high) return false;
      continue;
    }

    const den = delta > 0 ? delta : -delta;
    const eNum = delta > 0 ? low - from : from - high;
    const xNum = delta > 0 ? high - from : from - low;

    // enter = max(enter, eNum/den); exit = min(exit, xNum/den).
    if (eNum * enterDen > enterNum * den) {
      enterNum = eNum;
      enterDen = den;
    }
    if (xNum * exitDen < exitNum * den) {
      exitNum = xNum;
      exitDen = den;
    }
    if (enterNum * exitDen > exitNum * enterDen) return false;
  }

  // The overlap has to fall inside the segment itself, not behind or beyond it.
  if (exitNum < 0) return false;
  if (enterNum > enterDen) return false;
  return true;
};

/**
 * Whether a circle of radius `radiusFx` centred at (cx, cy) overlaps a box,
 * by squared distance to the nearest point of the box. No square root
 * (amendment 4.7.5).
 *
 * The separation on each axis is clamped to just over the radius before being
 * squared, so the products stay small: at a 56 px radius that is under
 * 1.4 x 10^13 rather than the 10^14 the raw separation across the world would
 * give. Clamping cannot change the answer, because anything further away than
 * the radius on one axis is outside the circle whatever the other axis says.
 */
export const circleHitsBox = (
  cx: number,
  cy: number,
  radiusFx: number,
  box: BoxFx,
): boolean => {
  const nearestX = cx < box.left ? box.left : cx > box.right ? box.right : cx;
  const nearestY = cy < box.top ? box.top : cy > box.bottom ? box.bottom : cy;
  let dx = cx - nearestX;
  let dy = cy - nearestY;
  if (dx < 0) dx = -dx;
  if (dy < 0) dy = -dy;
  if (dx > radiusFx || dy > radiusFx) return false;
  return dx * dx + dy * dy <= radiusFx * radiusFx;
};
