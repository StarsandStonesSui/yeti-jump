/**
 * Q16.16 fixed-point arithmetic. Spec section 3.1.
 *
 * Every value in this module is an ordinary JS number holding an INTEGER: the
 * real value multiplied by SCALE. Nothing here may produce a fractional number.
 */

export const SCALE = 65536;

/** fxMul relies on a*b being exact in IEEE-754, which holds while |a|,|b| < 2^26. */
export const FX_MUL_LIMIT = 67108864; // 2^26

/**
 * Development assertions. Enabled by default; the client may disable them once
 * a build is known good. Kept as an explicit toggle rather than reading an
 * environment variable, because section 3.1 forbids globalThis access in core.
 */
let devChecks = true;
export const setDevChecks = (on: boolean): void => {
  devChecks = on;
};
export const devChecksEnabled = (): boolean => devChecks;

export const toFx = (n: number): number => Math.round(n * SCALE);
export const fxToFloat = (f: number): number => f / SCALE; // render only

export const fxMul = (a: number, b: number): number => {
  if (devChecks && (a >= FX_MUL_LIMIT || a <= -FX_MUL_LIMIT || b >= FX_MUL_LIMIT || b <= -FX_MUL_LIMIT)) {
    throw new Error(`fxMul operand out of range: ${a} * ${b}`);
  }
  // Negative zero is an IEEE artefact with no fixed-point meaning, and it would
  // not survive the hand port to an integer-only language. Never hand it back.
  const result = Math.trunc((a * b) / SCALE);
  return result === 0 ? 0 : result;
};

export const fxDiv = (a: number, b: number): number => {
  const result = Math.trunc((a * SCALE) / b);
  return result === 0 ? 0 : result;
};

/**
 * Vertical rebasing (spec 3.1). Vertical coordinates are unbounded over a long
 * climb, so they are stored as an integer `origin` in whole pixels plus a
 * fixed-point offset. Rebasing is triggered only by the magnitude of the
 * player's offset and shifts every vertical field by the same whole-pixel
 * delta, so it is exact and cannot change any comparison between them.
 */
export const REBASE_WINDOW = 4096; // px
export const REBASE_WINDOW_FX = REBASE_WINDOW * SCALE;

/** Whole-pixel delta to rebase by, or 0 when the offset is still inside the window. */
export const rebaseDelta = (offsetFx: number): number => {
  if (offsetFx < REBASE_WINDOW_FX && offsetFx > -REBASE_WINDOW_FX) return 0;
  return Math.trunc(offsetFx / SCALE);
};
