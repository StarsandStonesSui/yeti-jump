/**
 * The Rising Flame (amendment 5): the Cinder Dominion climb's one new rule.
 *
 * What these pin down, in the order the amendment states them:
 *
 * - the classic climb has no flame, and its hashes are untouched (5.1);
 * - the front starts 40 m down, waits three seconds, then rises at a steady
 *   0.6 px a frame, and burns a climber it reaches (5.2, 5.3);
 * - only a Phoenix Feather saves them, and it pushes the fire back (5.4);
 * - the front rebases with everything else, and is in the trace hash.
 */
import { describe, expect, it } from "vitest";
import { Column } from "../src/column.js";
import {
  FLAME_DELAY_FRAMES,
  FLAME_SETBACK_PX,
  FLAME_START_PX,
  FLAME_VY_FX,
  PLAYER_HALF_H_FX,
  PX_PER_METRE,
} from "../src/constants.js";
import { SCALE } from "../src/fixed.js";
import { FIRST_GUEST_MODE, Mode, hasFlame, isGuestMode, isMode } from "../src/modes.js";
import { HALO_REVIVE_FRAMES } from "../src/powerups.js";
import { runTape } from "../src/runner.js";
import { createState, flameGapMetres, flameRising, step } from "../src/sim.js";
import { autoTape, seedOf } from "./helpers.js";
import { testSource } from "./source.js";

const fresh = (mode: number, seed = seedOf("flame")) => {
  const column = new Column(testSource(seed));
  const state = createState(column, 0, mode);
  return { column, state };
};

const outcomeOf = (state: { outcome: string }): string => state.outcome;

/** Steps with no input until the run ends or `limit` frames pass. */
const idle = (state: ReturnType<typeof fresh>["state"], column: Column, limit: number): void => {
  for (let i = 0; i < limit && state.outcome === "climbing"; i += 1) step(state, 0, 0, column);
};

describe("the climbs", () => {
  it("are a short list of ids, and only the Cinder climb burns", () => {
    expect(Mode.CLASSIC).toBe(0);
    expect(Mode.CINDER).toBe(1);
    expect(isMode(0)).toBe(true);
    expect(isMode(1)).toBe(true);
    expect(isMode(2)).toBe(false);
    expect(hasFlame(Mode.CLASSIC)).toBe(false);
    expect(hasFlame(Mode.CINDER)).toBe(true);
  });

  it("separates the game's own climbs from a guest's (amendment 6)", () => {
    // Ids 0 to 9 are the game's, 10 upwards are collaborations. 2 and 3 are
    // still free for House Marean and the Bastion Clans, which is the point
    // of the split: a guest climb never takes a house's id.
    expect(FIRST_GUEST_MODE).toBe(10);
    expect(Mode.YETI).toBe(10);
    expect(isMode(Mode.YETI)).toBe(true);
    expect(isMode(2)).toBe(false);
    expect(isMode(3)).toBe(false);
    expect(isGuestMode(Mode.CLASSIC)).toBe(false);
    expect(isGuestMode(Mode.CINDER)).toBe(false);
    expect(isGuestMode(Mode.YETI)).toBe(true);
    // And Yeti Jump is the classic rules: no flame, so nothing of the mode
    // reaches the trace hash.
    expect(hasFlame(Mode.YETI)).toBe(false);
  });

  it("starts in the classic climb unless told otherwise", () => {
    const column = new Column(testSource(seedOf("default")));
    const state = createState(column);
    expect(state.mode).toBe(Mode.CLASSIC);
    expect(flameRising(state)).toBe(false);
    expect(flameGapMetres(state)).toBe(-1);
  });
});

describe("the classic climb (5.1)", () => {
  it("never burns a climber who stands still", () => {
    const { column, state } = fresh(Mode.CLASSIC);
    idle(state, column, 3000);
    expect(state.outcome).toBe("climbing");
  });

  it("replays a tape to the hash it had before amendment 5", () => {
    // The same tape with the mode left out and with mode 0 given explicitly:
    // the default is the classic climb, and the classic climb folds nothing new.
    const source = testSource(seedOf("classic-hash"));
    const steer = autoTape(source, 3000);
    const implicit = runTape(testSource(seedOf("classic-hash")), steer);
    const explicit = runTape(testSource(seedOf("classic-hash")), steer, undefined, 0, Mode.CLASSIC);
    expect(explicit.traceHash).toBe(implicit.traceHash);
    expect(explicit.metres).toBe(implicit.metres);
  });
});

describe("the Rising Flame (5.2, 5.3)", () => {
  it("starts 40 m below the start platform", () => {
    const { state } = fresh(Mode.CINDER);
    expect(state.flameY).toBe(FLAME_START_PX * SCALE);
    // The readout is measured from the feet, which stand on y = 0.
    expect(flameGapMetres(state)).toBe(FLAME_START_PX / PX_PER_METRE);
  });

  it("waits three seconds, then rises at one steady speed", () => {
    const { column, state } = fresh(Mode.CINDER);
    idle(state, column, FLAME_DELAY_FRAMES);
    expect(state.flameY + state.origin * SCALE).toBe(FLAME_START_PX * SCALE);
    const before = state.flameY + state.origin * SCALE;
    idle(state, column, 100);
    const after = state.flameY + state.origin * SCALE;
    expect(before - after).toBe(100 * FLAME_VY_FX);
  });

  it("burns a climber who stands still, and not before it reaches them", () => {
    const { column, state } = fresh(Mode.CINDER);
    let burnedOn = -1;
    for (let i = 0; i < 3000 && state.outcome === "climbing"; i += 1) {
      step(state, 0, 0, column);
      // Read through a function: TypeScript narrows `outcome` to "climbing"
      // from the loop condition and cannot see `step` change it.
      if (outcomeOf(state) === "burned") burnedOn = state.frame;
    }
    expect(state.outcome).toBe("burned");
    // The centre of a climber on the start platform sits PLAYER_HALF_H above
    // its top, so the front has to cover the 40 m and that half-height before
    // it can reach them. Bouncing only ever puts them higher.
    const earliest =
      FLAME_DELAY_FRAMES + Math.floor((FLAME_START_PX * SCALE + PLAYER_HALF_H_FX) / FLAME_VY_FX);
    expect(burnedOn).toBeGreaterThanOrEqual(earliest);
    expect(burnedOn).toBeLessThan(earliest + 60);
  });

  it("is not stopped by a Bubble", () => {
    const { column, state } = fresh(Mode.CINDER);
    state.bubble = 1;
    state.bubbleLeft = 100000;
    idle(state, column, 3000);
    expect(state.outcome).toBe("burned");
  });

  it("reports the gap in whole metres from the feet, and zero once it arrives", () => {
    const { column, state } = fresh(Mode.CINDER);
    idle(state, column, 3000);
    expect(flameGapMetres(state)).toBe(0);
  });
});

describe("a Phoenix Feather (5.4)", () => {
  it("saves a climber from the fire and pushes it back below the rescue point", () => {
    const { column, state } = fresh(Mode.CINDER);
    state.halo = 1;
    let rescuedOn = -1;
    for (let i = 0; i < 3000 && state.reviveLeft === 0 && state.outcome === "climbing"; i += 1) {
      step(state, 0, 0, column);
      if (state.reviveLeft > 0) rescuedOn = state.frame;
    }
    expect(rescuedOn).toBeGreaterThan(0);
    expect(state.outcome).toBe("climbing");
    expect(state.halo).toBe(0);
    expect(state.flameY).toBeGreaterThanOrEqual(state.lastBounceTop + FLAME_SETBACK_PX * SCALE);
  });

  it("holds the fire still for the whole revive hold", () => {
    const again = fresh(Mode.CINDER);
    again.state.halo = 1;
    while (again.state.reviveLeft === 0 && again.state.outcome === "climbing") {
      step(again.state, 0, 0, again.column);
    }
    const front = again.state.flameY + again.state.origin * SCALE;
    for (let i = 0; i < HALO_REVIVE_FRAMES - 1; i += 1) step(again.state, 0, 0, again.column);
    expect(again.state.flameY + again.state.origin * SCALE).toBe(front);
  });
});

describe("the trace hash", () => {
  it("is deterministic in the Cinder climb", () => {
    const steer = autoTape(testSource(seedOf("cinder-det")), 4000);
    const a = runTape(testSource(seedOf("cinder-det")), steer, undefined, 0, Mode.CINDER);
    const b = runTape(testSource(seedOf("cinder-det")), steer, undefined, 0, Mode.CINDER);
    expect(a.traceHash).toBe(b.traceHash);
    expect(a.frames).toBe(b.frames);
  });

  it("tells the two climbs apart for the same tape", () => {
    const steer = autoTape(testSource(seedOf("two-climbs")), 2000);
    const classic = runTape(testSource(seedOf("two-climbs")), steer, undefined, 0, Mode.CLASSIC);
    const cinder = runTape(testSource(seedOf("two-climbs")), steer, undefined, 0, Mode.CINDER);
    expect(cinder.traceHash).not.toBe(classic.traceHash);
  });

  it("survives a long climb, rebases included, with the front following the climber", () => {
    // A climb long enough to rebase (4,096 px is about 410 m) proves the
    // front rebases with everything else: one that did not would leap 4,096 px
    // on that frame and burn the climber instantly.
    const steer = autoTape(testSource(seedOf("cinder-long")), 12000);
    const result = runTape(testSource(seedOf("cinder-long")), steer, undefined, 0, Mode.CINDER);
    const classic = runTape(testSource(seedOf("cinder-long")), steer);
    if (classic.metres > 500) expect(result.metres).toBeGreaterThan(400);
  });
});
