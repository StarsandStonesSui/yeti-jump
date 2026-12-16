import { describe, expect, it } from "vitest";
import { testSource } from "./source.js";
import { Column, PlatformType } from "../src/column.js";
import {
  GRAVITY_FX,
  JUMP_VY_FX,
  MAX_FRAMES,
  MAX_VX_FX,
  MAX_VY_DOWN_FX,
  PLATFORM_W,
  PLAYER_HALF_H_FX,
  SPRING_VY_FX,
  WORLD_H_FX,
  WORLD_W,
  WORLD_W_FX,
} from "../src/constants.js";
import { SCALE, toFx } from "../src/fixed.js";
import { createState, overlapsHorizontally, step } from "../src/sim.js";
import { TestRandom, seedOf } from "./helpers.js";

const fresh = (seed: string) => {
  const column = new Column(testSource(seed));
  const state = createState(column);
  return { column, state };
};

describe("landing", () => {
  it("never tunnels, at any sub-pixel offset across one full pixel", () => {
    const { column, state } = fresh(seedOf("tunnel"));
    const row = column.rowAt(3); // rows 0-5 are guaranteed plain and static
    const pTop = row.y * SCALE;
    const landedY = pTop - PLAYER_HALF_H_FX;
    const fallStep = MAX_VY_DOWN_FX;

    for (let offset = 0; offset < SCALE; offset += 1) {
      state.frame = 0;
      state.origin = 0;
      state.outcome = "climbing";
      state.vx = 0;
      state.vy = fallStep - GRAVITY_FX; // gravity brings it to terminal velocity
      state.x = (row.x + PLATFORM_W / 2) * SCALE;
      state.y = pTop - PLAYER_HALF_H_FX - fallStep + offset;
      state.cameraY = state.y - WORLD_H_FX;
      state.minY = state.y;

      step(state, 0, 0, column);

      expect(state.vy).toBe(JUMP_VY_FX);
      expect(state.y).toBe(landedY);
    }
  });

  it("bounces higher off a spring and destroys what it should", () => {
    const seed = seedOf("types");
    const survey = new Column(testSource(seed));
    survey.ensureRow(4000);

    const find = (type: number, spring: boolean): number => {
      for (let i = 6; i <= 4000; i += 1) {
        const row = survey.rowAt(i);
        if (row.type === type && row.spring === spring) return i;
      }
      throw new Error("no such row in this seed");
    };

    const drop = (index: number) => {
      const column = new Column(testSource(seed));
      const state = createState(column);
      column.ensureRow(index);
      const row = column.rowAt(index);
      state.nextRow = 0;
      state.frame = 0;
      state.x = (column.platformX(row, 0) + PLATFORM_W / 2) * SCALE;
      state.vy = toFx(4) - GRAVITY_FX;
      state.y = row.y * SCALE - PLAYER_HALF_H_FX - toFx(4);
      state.cameraY = state.y - WORLD_H_FX;
      state.minY = state.y;
      step(state, 0, 0, column);
      return { state, column, row };
    };

    const spring = drop(find(PlatformType.STATIC, true));
    expect(spring.state.vy).toBe(SPRING_VY_FX);
    expect(spring.column.isDestroyed(spring.row.index)).toBe(false);

    const vanishing = drop(find(PlatformType.VANISHING, false));
    expect(vanishing.state.vy).toBe(JUMP_VY_FX);
    expect(vanishing.column.isDestroyed(vanishing.row.index)).toBe(true);

    const breakable = drop(find(PlatformType.BREAKABLE, false));
    expect(breakable.state.vy).toBeGreaterThan(0); // no bounce, still falling
    expect(breakable.column.isDestroyed(breakable.row.index)).toBe(true);
  });

  it("only tests for landings while falling", () => {
    const { column, state } = fresh(seedOf("rising"));
    const row = column.rowAt(3);
    state.vy = JUMP_VY_FX;
    state.x = (row.x + PLATFORM_W / 2) * SCALE;
    state.y = row.y * SCALE - PLAYER_HALF_H_FX + toFx(6);
    const before = state.y;
    step(state, 0, 0, column);
    expect(state.y).toBeLessThan(before); // passed straight through, rising
  });
});

describe("horizontal wrap", () => {
  it("is invariant under shifting the whole world", () => {
    const random = new TestRandom(7);
    for (let i = 0; i < 20000; i += 1) {
      const playerX = random.below(WORLD_W_FX);
      const platformX = random.below(WORLD_W - PLATFORM_W) * SCALE;
      const shift = random.below(WORLD_W) * SCALE;

      const shiftedPlayer = (playerX + shift) % WORLD_W_FX;
      const shiftedPlatform = (platformX + shift) % WORLD_W_FX;

      expect(overlapsHorizontally(shiftedPlayer, shiftedPlatform)).toBe(
        overlapsHorizontally(playerX, platformX),
      );
    }
  });

  it("lands a player straddling the seam", () => {
    const { column, state } = fresh(seedOf("seam"));
    const row = column.rowAt(3);
    const pTop = row.y * SCALE;

    state.x = (row.x * SCALE + toFx(4) + WORLD_W_FX) % WORLD_W_FX;
    state.vy = toFx(4) - GRAVITY_FX;
    state.y = pTop - PLAYER_HALF_H_FX - toFx(4);
    state.cameraY = state.y - WORLD_H_FX;
    step(state, 0, 0, column);
    expect(state.y).toBe(pTop - PLAYER_HALF_H_FX);
  });

  it("wraps x with a single addition or subtraction", () => {
    const { column, state } = fresh(seedOf("wrapx"));
    state.x = WORLD_W_FX - 1;
    state.vx = MAX_VX_FX;
    for (let i = 0; i < 600; i += 1) {
      step(state, 1, 0, column);
      expect(state.x).toBeGreaterThanOrEqual(0);
      expect(state.x).toBeLessThan(WORLD_W_FX);
      expect(state.vx).toBeLessThanOrEqual(MAX_VX_FX);
      if (state.outcome !== "climbing") break;
    }
  });
});

describe("steering", () => {
  it("applies turn assist on the sign of vx before the change", () => {
    const { column, state } = fresh(seedOf("steer"));
    state.vx = toFx(1);
    const before = state.vx;
    step(state, -1, 0, column);
    expect(before - state.vx).toBe(toFx(0.56) * 2); // opposed: assisted

    state.vx = toFx(-1);
    const before2 = state.vx;
    step(state, -1, 0, column);
    expect(before2 - state.vx).toBe(toFx(0.56)); // aligned: plain
  });

  it("drags toward zero without overshooting", () => {
    const { column, state } = fresh(seedOf("drag"));
    state.vx = toFx(0.05);
    step(state, 0, 0, column);
    expect(state.vx).toBe(0);
    state.vx = toFx(-0.05);
    step(state, 0, 0, column);
    expect(state.vx).toBe(0);
  });

  it("clamps speed", () => {
    const { column, state } = fresh(seedOf("clamp"));
    for (let i = 0; i < 100; i += 1) step(state, 1, 0, column);
    expect(state.vx).toBe(MAX_VX_FX);
  });

  it("rejects out-of-range steering in development mode", () => {
    const { column, state } = fresh(seedOf("range"));
    expect(() => step(state, 2, 0, column)).toThrow(/steer must be/);
  });
});

describe("camera, death and the run cap", () => {
  it("never lets the camera descend", () => {
    const { column, state } = fresh(seedOf("camera"));
    let previous = state.cameraY;
    while (state.outcome === "climbing" && state.frame < 2000) {
      step(state, 0, 0, column);
      expect(state.cameraY).toBeLessThanOrEqual(previous);
      previous = state.cameraY;
    }
  });

  it("kills a player who leaves the bottom of the view and then freezes", () => {
    const { column, state } = fresh(seedOf("death"));
    column.ensureRow(1000);
    state.nextRow = 1000; // nothing left below to land on
    while (state.outcome === "climbing" && state.frame < 5000) step(state, 0, 0, column);
    expect(state.outcome).toBe("fell");

    const snapshot = { ...state };
    step(state, 1, 0, column);
    expect(state).toEqual(snapshot);
  });

  it("caps a run at MAX_FRAMES", () => {
    const { column, state } = fresh(seedOf("cap"));
    state.frame = MAX_FRAMES - 1;
    step(state, 0, 0, column);
    expect(state.frame).toBe(MAX_FRAMES);
    expect(state.outcome).toBe("fell");
  });
});
