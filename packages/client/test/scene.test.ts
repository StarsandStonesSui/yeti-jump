import { EnemyType, RobotPhase, squidDirection } from "@cosmic-jump/core";
import { facingBox, frameNameFor } from "../src/scene/enemies.js";
import { BARRIER_ACTIVE, CLEAR_RIGHT, FORE_CLEAR, WORLD_H, WORLD_W } from "@cosmic-jump/core";
import { describe, expect, it } from "vitest";
import { AUTHORING_SCALE, FORE_COLUMN_WORLD, LAYER_DEFAULTS } from "../src/scene/manifest.js";
import { CROSSFADE_PX, propScreenY, tileOffset } from "../src/scene/scene.js";
import { barrierFrame } from "../src/scene/weapons.js";

describe("the framing columns and the core's clearance (v1.6, decision A)", () => {
  it("agree on how much of each side of the screen is covered", () => {
    // The core may not import from the client, so it keeps its own number
    // and this is what holds the two together: no enemy is placed behind a
    // column, and "behind a column" means the same thing to the generator as
    // it does to the art. `tools/assets`' own test asserts the third link -
    // that the pipeline crops the art to FORE_COLUMN_WORLD x AUTHORING_SCALE.
    expect(FORE_CLEAR).toBe(FORE_COLUMN_WORLD);
    expect(CLEAR_RIGHT).toBe(WORLD_W - FORE_COLUMN_WORLD);
  });

  it("leaves a clear centre wide enough for the widest enemy and its reach", () => {
    // A Squid is 42 px of body and 62 px of tentacle; a Robot is 42 px of
    // body with 28 px of glove either side. The clear centre has to hold the
    // widest of those with room to stand, or decision A would have removed
    // every enemy in the game rather than some of them.
    expect(CLEAR_RIGHT - FORE_CLEAR).toBe(270);
    expect(CLEAR_RIGHT - FORE_CLEAR).toBeGreaterThan(42 + 62);
    // And the columns are what the fore art is drawn at: 90 px of art each.
    expect(FORE_COLUMN_WORLD * AUTHORING_SCALE).toBe(90);
  });
});

describe("vertical parallax", () => {
  it("moves a layer at its own fraction of the camera", () => {
    // The camera has climbed 1000 px. Everything shifts down, distant things less.
    const worldTop = -1000;
    const far = tileOffset(worldTop, 0.15, 1000);
    const near = tileOffset(worldTop, 0.75, 1000);
    expect(far).toBeCloseTo(150 - 1000, 6);
    expect(near).toBeCloseTo(750 - 1000, 6);
    // A foreground layer outruns the camera.
    expect(tileOffset(worldTop, 1.15, 1000)).toBeCloseTo(150 - 1000, 6);
  });

  it("wraps into the tile, so a layer repeats for ever", () => {
    for (const height of [384, 512, 640]) {
      for (const worldTop of [0, -1, -999, -50000, -123456.5]) {
        const offset = tileOffset(worldTop, 0.4, height);
        expect(offset).toBeGreaterThanOrEqual(-height);
        expect(offset).toBeLessThanOrEqual(0);
      }
    }
  });

  it("returns to the same place after exactly one tile of travel", () => {
    const height = 512;
    const parallax = 0.4;
    // One full tile of layer travel is tileHeight / parallax of camera travel.
    const travel = height / parallax;
    for (const start of [0, -333, -9871.25]) {
      expect(tileOffset(start - travel, parallax, height)).toBeCloseTo(
        tileOffset(start, parallax, height),
        6,
      );
    }
  });

  it("never divides by a zero tile height", () => {
    expect(Number.isFinite(tileOffset(-500, 0, LAYER_DEFAULTS.far.tileHeight))).toBe(true);
  });
});

describe("props", () => {
  it("is level with the middle of the screen when the camera is level with it", () => {
    const metres = 1720;
    const propWorld = -metres * 10;
    // Camera centred on the prop's altitude.
    const worldTop = propWorld - WORLD_H / 2;
    expect(propScreenY(metres, worldTop, 0.4, 0)).toBeCloseTo(WORLD_H / 2, 6);
    // And at any parallax: that is what makes the altitude the anchor.
    expect(propScreenY(metres, worldTop, 1, 0)).toBeCloseTo(WORLD_H / 2, 6);
  });

  it("drifts at its layer's parallax either side of that", () => {
    const metres = 1000;
    const propWorld = -metres * 10;
    const centred = propWorld - WORLD_H / 2;
    const moved = propScreenY(metres, centred - 100, 0.4, 0) - propScreenY(metres, centred, 0.4, 0);
    // The camera rose 100 px; a 0.4 layer drops the prop 40 px down the screen.
    expect(moved).toBeCloseTo(40, 6);
  });

  it("sits its own height above the anchor, so it stands on the altitude", () => {
    const metres = 500;
    const worldTop = -metres * 10 - WORLD_H / 2;
    expect(propScreenY(metres, worldTop, 0.4, 96)).toBeCloseTo(WORLD_H / 2 - 96, 6);
  });
});

describe("band crossfade", () => {
  it("spans 300 world pixels, which is 30 metres of climb", () => {
    expect(CROSSFADE_PX).toBe(300);
    expect(CROSSFADE_PX / 10).toBe(30);
  });
});

describe("the barrier's three circle frames", () => {
  it("activates on its first frames and fades on its last", () => {
    // The window is 180 frames. The beginning and the end each get their own
    // drawing so a player can read "it is starting" and "it is going" from one
    // frame, rather than having to notice the glow changing between two.
    expect(barrierFrame(0)).toBe("activate");
    expect(barrierFrame(5)).toBe("activate");
    expect(barrierFrame(6)).toBe("barrier_ring");
    expect(barrierFrame(BARRIER_ACTIVE - 21)).toBe("barrier_ring");
    expect(barrierFrame(BARRIER_ACTIVE - 20)).toBe("fading");
    expect(barrierFrame(BARRIER_ACTIVE - 1)).toBe("fading");
  });

  it("holds the ring for most of the window", () => {
    const held = [];
    for (let age = 0; age < BARRIER_ACTIVE; age += 1) {
      if (barrierFrame(age) === "barrier_ring") held.push(age);
    }
    // 154 of 180: the two ends are punctuation, not the shape of the thing.
    expect(held.length).toBe(BARRIER_ACTIVE - 26);
  });

  it("never asks for the opaque or glass readings of the circle", () => {
    // Three readings of the same circle were delivered because amendment
    // 4.7.5 went back and forth; v1.2 settled on the ring. The other two stay
    // built and accepted so the choice is one line here, not a redelivery -
    // but nothing may draw them by accident.
    const asked = new Set<string>();
    for (let age = 0; age < BARRIER_ACTIVE; age += 1) asked.add(barrierFrame(age));
    expect([...asked].sort()).toEqual(["activate", "barrier_ring", "fading"]);
  });
});

/**
 * The two reaches, drawn.
 *
 * The Squid's tentacle and the Robot's glove are the only parts of an enemy
 * that leave its body box, and they are drawn the same way for the same
 * reason: along the hazard box, stretched to the current reach, so what is on
 * screen is what can hit you. These pin the two rules that arrangement rests
 * on - a body frame never draws outside the body, and a reach drawn going one
 * way is mirrored to go the other.
 */
describe("enemy reaches", () => {
  it("never shows a body frame that draws its own arm extended", () => {
    // `punch` draws the robot's arm already thrown, inside the body box,
    // which with a glove reaching 28 px further is two arms: the drawn one,
    // where nothing can hit, beside the hazard, which is invisible. The body
    // holds its cocked `windup` pose and the glove does the reaching.
    for (const phase of [RobotPhase.WINDUP, RobotPhase.EXTEND, RobotPhase.HOLD, RobotPhase.RETRACT]) {
      expect(frameNameFor(EnemyType.ROBOT, phase, false)).toBe("windup");
    }
    expect(frameNameFor(EnemyType.ROBOT, RobotPhase.IDLE, false)).toBe("idle");
    expect(frameNameFor(EnemyType.ROBOT, RobotPhase.COOLDOWN, false)).toBe("idle");
  });

  it("still gives the squid its three states, which do stay inside the body", () => {
    expect(frameNameFor(EnemyType.SQUID, RobotPhase.IDLE, true, { reaching: true })).toBe("reach");
    expect(frameNameFor(EnemyType.SQUID, RobotPhase.IDLE, true)).toBe("extended");
    expect(frameNameFor(EnemyType.SQUID, RobotPhase.IDLE, false)).toBe("idle");
  });

  it("mirrors a leftward reach about its own box, without moving the box", () => {
    // The hazard already puts a leftward reach on the left of the body, so
    // mirroring the position as well would put it back on the right. What is
    // mirrored is the picture: the box's left edge is drawn at its right.
    const { ctx, at } = transformTracker();
    const seen: number[] = [];
    facingBox(ctx, 100, 28, -1, () => {
      seen.push(at(100), at(114), at(128));
    });
    expect(seen).toEqual([128, 114, 100]);
    // And the transform is put back, so the next enemy is not drawn mirrored.
    expect(at(100)).toBe(100);
  });

  it("leaves a rightward reach alone, which is how the art is drawn", () => {
    const { ctx, at } = transformTracker();
    const seen: number[] = [];
    facingBox(ctx, 100, 28, 1, () => {
      seen.push(at(100), at(128));
    });
    expect(seen).toEqual([100, 128]);
  });

  it("mirrors a squid by the side it sits on and a robot by its punch", () => {
    // A squid sweeps the same way for its whole life; a robot swings towards
    // the player, so the same robot faces both ways within one climb. That
    // is why the mirror cannot be baked into the art.
    expect(squidDirection(0)).toBe(1);
    expect(squidDirection(1)).toBe(-1);
  });
});

/**
 * A canvas that records nothing but the horizontal transform, so a test can
 * ask where a world x lands on screen. Enough for `facingBox`, which touches
 * `save`, `translate`, `scale` and `restore` and nothing else.
 */
const transformTracker = (): {
  ctx: CanvasRenderingContext2D;
  at: (x: number) => number;
} => {
  let scale = 1;
  let offset = 0;
  const stack: { scale: number; offset: number }[] = [];
  const ctx = {
    save: () => {
      stack.push({ scale, offset });
    },
    restore: () => {
      const back = stack.pop() as { scale: number; offset: number };
      scale = back.scale;
      offset = back.offset;
    },
    translate: (x: number) => {
      offset += scale * x;
    },
    scale: (x: number) => {
      scale *= x;
    },
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, at: (x) => scale * x + offset };
};
