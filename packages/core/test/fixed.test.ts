import { describe, expect, it } from "vitest";
import { testSource } from "./source.js";
import { Column } from "../src/column.js";
import { CAMERA_ANCHOR_FX, PX_PER_METRE } from "../src/constants.js";
import { FX_MUL_LIMIT, SCALE, fxDiv, fxMul, rebaseDelta, toFx } from "../src/fixed.js";
import { absoluteY, createState, step } from "../src/sim.js";
import { autoTape, seedOf } from "./helpers.js";

describe("fixed-point primitives", () => {
  it("round-trips whole and fractional pixels", () => {
    expect(toFx(1)).toBe(SCALE);
    expect(toFx(-11.5)).toBe(-11.5 * SCALE);
    expect(fxMul(toFx(2.5), toFx(4))).toBe(toFx(10));
    expect(fxDiv(toFx(10), toFx(4))).toBe(toFx(2.5));
  });

  it("truncates toward zero rather than rounding", () => {
    expect(fxMul(1, 1)).toBe(0);
    expect(fxMul(-1, 1)).toBe(0);
    expect(fxMul(toFx(-1.5), toFx(1.5))).toBe(toFx(-2.25));
  });

  it("throws above 2^26 in development mode", () => {
    expect(() => fxMul(FX_MUL_LIMIT, 1)).toThrow(/out of range/);
    expect(() => fxMul(1, -FX_MUL_LIMIT)).toThrow(/out of range/);
    expect(() => fxMul(FX_MUL_LIMIT - 1, 1)).not.toThrow();
  });
});

describe("vertical rebasing", () => {
  it("only fires once the offset leaves the window", () => {
    expect(rebaseDelta(0)).toBe(0);
    expect(rebaseDelta(4095 * SCALE)).toBe(0);
    expect(rebaseDelta(-4095 * SCALE)).toBe(0);
    expect(rebaseDelta(4096 * SCALE)).toBe(4096);
    expect(rebaseDelta(-(4096 * SCALE) - 7)).toBe(-4096);
  });

  it("is exact across a 50,000 m climb", () => {
    // Drive the player upward by hand, rebasing through the same path the
    // simulation uses, and compare against an exact BigInt ledger.
    const column = new Column(testSource(seedOf("rebase")));
    const state = createState(column);

    let ledger = BigInt(state.y);
    const rise = -toFx(12.25); // a non-whole-pixel step, so fractions accumulate
    const target = BigInt(-50000 * PX_PER_METRE * SCALE);

    while (ledger > target) {
      state.y += rise;
      ledger += BigInt(rise);
      const delta = rebaseDelta(state.y);
      if (delta !== 0) {
        state.origin += delta;
        state.y -= delta * SCALE;
      }
      expect(BigInt(absoluteY(state, state.y))).toBe(ledger);
    }

    expect(Number.isSafeInteger(absoluteY(state, state.y))).toBe(true);
  });

  it("keeps a real climb's vertical fields consistent through rebases", () => {
    // The seed is chosen, not arbitrary: the test needs a climb that actually
    // crosses the 4096 px rebase window, and how far the autopilot gets is a
    // property of the column, which amendment 4 changed. This one reaches past
    // 1500 m and rebases three times; the assertion below is what checks that,
    // so a seed that stopped climbing would fail rather than pass vacuously.
    const seed = seedOf(1);
    const steer = autoTape(testSource(seed), 60000);
    const column = new Column(testSource(seed));
    const state = createState(column);
    let rebases = 0;
    let rescues = 0;
    let previousOrigin = state.origin;

    for (let frame = 0; frame < steer.length && state.outcome === "climbing"; frame += 1) {
      const beforeCamera = absoluteY(state, state.cameraY);
      const haloBefore = state.halo;
      step(state, steer[frame] as number, 0, column);
      if (state.origin !== previousOrigin) {
        rebases += 1;
        previousOrigin = state.origin;
      }
      // The camera may only ever move up, whatever the origin is doing -
      // **except on a Halo rescue** (amendment 4.5.2), which is the one
      // specified exception to spec 3.5 step 6 and rebases the camera to the
      // anchor so the restored player is not off screen. The exception is
      // narrow, and this is how narrow: the Halo must have been spent on this
      // very frame, and the camera must land exactly on the anchor.
      const rescued = haloBefore === 1 && state.halo === 0;
      if (rescued) {
        rescues += 1;
        expect(state.cameraY).toBe(state.y - CAMERA_ANCHOR_FX);
      } else {
        expect(absoluteY(state, state.cameraY)).toBeLessThanOrEqual(beforeCamera);
      }
      expect(Number.isInteger(state.y)).toBe(true);
      expect(Number.isInteger(state.origin)).toBe(true);
    }
    expect(rebases).toBeGreaterThan(0);
    // This climb picks up and spends Halos, which is why the exception above
    // is exercised rather than merely allowed for.
    expect(rescues).toBeGreaterThan(0);
  });
});
