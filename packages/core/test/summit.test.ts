import { describe, expect, it } from "vitest";
import {
  TEST_SUMMIT_METRES as SUMMIT_METRES,
  TEST_SUMMIT_Y as SUMMIT_Y,
  testSource,
} from "./source.js";
import { ROWS_PER_CHUNK } from "../src/chunks.js";
import { Column, PlatformType } from "../src/column.js";
import {
  GRAVITY_FX,
  PLAYER_HALF_H_FX,
  WORLD_H_FX,
  WORLD_W,
} from "../src/constants.js";
import { SCALE, toFx } from "../src/fixed.js";
import { absoluteY, createState, metresFrom, step } from "../src/sim.js";
import { seedOf } from "./helpers.js";

const fullColumn = (seed: string): Column => {
  const column = new Column(testSource(seed));
  let guard = 0;
  while (!column.complete && guard < 5000) {
    column.ensureRow(column.topIndex + 1);
    guard += 1;
  }
  return column;
};

/** Drops the player onto the summit bar from just below it. */
const restOnSummit = (seed: string, x = 200) => {
  const column = fullColumn(seed);
  const summit = column.rowAt(column.topIndex);
  const state = createState(column);
  state.nextRow = column.topIndex;
  state.frame = 0;
  // Rebase to the top of the world, as a real climb would have done long ago.
  state.origin = SUMMIT_Y;
  state.x = toFx(x);
  state.vy = toFx(4) - GRAVITY_FX;
  state.y = -PLAYER_HALF_H_FX - toFx(4);
  state.cameraY = state.y - WORLD_H_FX;
  state.minY = state.y;
  step(state, 0, 0, column);
  return { column, state, summit };
};

describe("the summit", () => {
  it("sits at exactly SUMMIT_Y, spans the world, and ends the column", () => {
    for (let s = 0; s < 200; s += 1) {
      const column = fullColumn(seedOf(`summit-${s}`));
      expect(column.complete).toBe(true);

      const summit = column.rowAt(column.topIndex);
      expect(summit.y).toBe(SUMMIT_Y);
      expect(summit.type).toBe(PlatformType.SUMMIT);
      expect(summit.x).toBe(0);
      expect(summit.width).toBe(WORLD_W);
      expect(summit.spring).toBe(false);

      // The summit replaced a row that would have been at or above it, so the
      // gap below it can never exceed one band-10 spacing.
      const gap = column.rowAt(column.topIndex - 1).y - SUMMIT_Y;
      expect(gap).toBeGreaterThan(0);
      expect(gap).toBeLessThanOrEqual(114);
    }
  });

  it("never generates a row above the summit", () => {
    const column = fullColumn(seedOf("terminal"));
    const rows = column.topIndex;
    column.ensureRow(rows + 50);
    expect(column.topIndex).toBe(rows);
    for (let i = 0; i <= column.topIndex; i += 1) {
      expect(column.rowAt(i).y).toBeGreaterThanOrEqual(SUMMIT_Y);
    }
  });

  it("consumes its four PRNG outputs like any other row", () => {
    const column = fullColumn(seedOf("stream"));
    const within = (column.topIndex % ROWS_PER_CHUNK) + 1;
    expect(column.streamDraws(0)).toBe(4 * within);
    // And asking for more rows draws nothing further.
    column.ensureRow(column.topIndex + 10);
    expect(column.streamDraws(0)).toBe(4 * within);
  });

  it("comes to rest rather than bouncing", () => {
    const { state } = restOnSummit(seedOf("rest"));
    expect(state.outcome).toBe("summited");
    expect(absoluteY(state, state.y)).toBe(SUMMIT_Y * SCALE - PLAYER_HALF_H_FX);
    expect(state.vy).toBe(0);
    expect(state.vx).toBe(0);
  });

  it("scores exactly 5000 and cannot score more", () => {
    const { state } = restOnSummit(seedOf("score"));
    expect(metresFrom(state, SUMMIT_METRES)).toBe(SUMMIT_METRES);

    // Resting on the bar puts minY a player-half-height above the summit line,
    // which is 5001 m before the cap.
    expect(Math.floor(-(state.origin * SCALE + state.minY) / (10 * SCALE))).toBeGreaterThan(
      SUMMIT_METRES,
    );
  });

  it("halts the simulation on the following step", () => {
    const { state, column } = restOnSummit(seedOf("halt"));
    const snapshot = { ...state };
    step(state, 1, 0, column);
    expect(state).toEqual(snapshot);
    expect(metresFrom(state, SUMMIT_METRES)).toBe(SUMMIT_METRES);
  });

  it("is reached from any x, because it spans the world", () => {
    for (const x of [0, 1, 179, 359]) {
      const { state } = restOnSummit(seedOf("wide"), x);
      expect(state.outcome).toBe("summited");
    }
  });
});
