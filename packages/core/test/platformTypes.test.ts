/**
 * The angled, thorny and solid platforms (amendment 4.4, v1.4, Phase 3D
 * milestone 2).
 *
 * Everything here runs the **real `step`** against a column whose rows are
 * stated rather than generated, the same shape `combat.test.ts` and
 * `powerups.test.ts` use: a real `Column` with its `rows` array replaced, so
 * the destroyed map, the collected map and the whole stage order are the
 * production ones and only generation is stubbed. Generation has its own
 * tests at the bottom of the file, against real columns over many seeds.
 */
import { describe, expect, it } from "vitest";
import { Column, PlatformType, type Row, type RowEnemy, isHalfStep, isRung } from "../src/column.js";
import {
  ANGLED_VX_FX,
  GRAVITY_FX,
  JUMP_VY_FX,
  MAX_RISE_FX,
  MAX_VX_FX,
  PLATFORM_H,
  PLATFORM_W,
  PLAYER_HALF_H_FX,
  PLAYER_HALF_W,
  STEER_ACCEL_FX,
  TURN_ASSIST,
  WORLD_H,
  WORLD_W,
  bandIndexForY,
} from "../src/constants.js";
import { SCALE, toFx } from "../src/fixed.js";
import {
  BUBBLE_FRAMES,
  BUBBLE_GRACE_FRAMES,
  PowerUp,
  ROCKET_FRAMES,
  SPRING_NONE,
  SPRING_SHOE_BOUNCES,
  SPRING_SHOE_GRAVITY_FX,
} from "../src/powerups.js";
import { type SimState, createState, step } from "../src/sim.js";
import { Weapon } from "../src/weapons.js";
import { seedOf } from "./helpers.js";
import { TEST_BANDS, testSource } from "./source.js";

interface Planted {
  readonly index: number;
  readonly x: number;
  readonly y: number;
  readonly type?: PlatformType;
  readonly angled?: -1 | 0 | 1;
  readonly enemy?: RowEnemy | null;
  readonly pickup?: PowerUp;
  readonly spring?: boolean;
}

const plant = (rows: readonly Planted[]): Column => {
  const column = new Column(testSource(seedOf("platforms-3d")));
  const built: Row[] = rows.map((row) => ({
    index: row.index,
    x: row.x,
    y: row.y,
    width: PLATFORM_W,
    type: row.type ?? PlatformType.STATIC,
    spring: row.spring ?? false,
    movePeriod: 0,
    moveRange: 0,
    enemy: row.enemy ?? null,
    pickup: row.pickup ?? PowerUp.NONE,
    angled: row.angled ?? 0,
  }));
  // The rows array is private, which is the point: nothing in the game may
  // write it. A test may, and says so out loud.
  (column as unknown as { rows: Row[] }).rows = built;
  (column as unknown as { summitReached: boolean }).summitReached = true;
  return column;
};

/** A climber at a stated position, ready to be stepped. */
const climber = (x: number, y: number): SimState => ({
  frame: 0,
  weapon: Weapon.NONE,
  cooldown: 0,
  action: -1,
  facing: 1,
  shots: 0,
  damageDealt: 0,
  projectiles: [],
  x: toFx(x),
  origin: 0,
  y: toFx(y),
  vx: 0,
  vy: 0,
  cameraY: toFx(y - WORLD_H / 2),
  minY: toFx(y),
  outcome: "climbing",
  nextRow: 0,
  springLeft: SPRING_NONE,
  bubble: 0,
  bubbleLeft: 0,
  rocketLeft: 0,
  weaponPickup: PowerUp.NONE,
  weaponLeft: 0,
  halo: 0,
  bubbleGrace: 0,
  pickups: 0,
  sprung: 0,
  lastBounceX: toFx(x),
  lastBounceTop: toFx(y + 18),
  slotCooldown: 0,
  slotAction: -1,
  reviveLeft: 0,
  deflections: 0,
  solidStrikes: 0,
  mode: 0,
  flameY: 0,
});

/** A vertical offset as an absolute world position, across any rebase. */
const absolute = (state: SimState, offsetFx: number): number => state.origin * SCALE + offsetFx;

const run = (state: SimState, column: Column, frames: number, steer = 0): void => {
  for (let i = 0; i < frames && state.outcome === "climbing"; i += 1) {
    step(state, steer, 0, column);
  }
};

// --- Angled (4.4.1) ----------------------------------------------------------

describe("an angled rung", () => {
  for (const direction of [-1, 1] as const) {
    it(`sets vx to ${direction > 0 ? "plus" : "minus"} ANGLED_VX on the bounce`, () => {
      const column = plant([{ index: 0, x: 150, y: 0, angled: direction }]);
      const state = climber(150 + PLATFORM_W / 2, -40);
      state.vy = toFx(6);
      // Drifting the other way before the bounce, so "set, not added to" is
      // what is actually under test (4.4.1).
      state.vx = -direction * toFx(2);

      // On the bounce frame itself: neutral drag erodes vx from the next
      // one, which is the deflection being an impulse rather than a lock.
      for (let i = 0; i < 20 && state.deflections === 0; i += 1) step(state, 0, 0, column);
      expect(state.deflections, "one deflection").toBe(1);
      expect(state.vx, "vx is set outright").toBe(direction * ANGLED_VX_FX);
      expect(state.vy, "and it still bounces").toBe(JUMP_VY_FX);
    });
  }

  it("is an impulse the player can fight, from the very next frame", () => {
    const column = plant([{ index: 0, x: 150, y: 0, angled: 1 }]);
    const state = climber(150 + PLATFORM_W / 2, -40);
    state.vy = toFx(6);
    for (let i = 0; i < 20 && state.deflections === 0; i += 1) step(state, 0, 0, column);
    const pushed = state.vx;
    expect(pushed).toBe(ANGLED_VX_FX);
    // One frame of steering against it moves vx by the turn-assisted accel,
    // because the deflection left vx positive and the steer opposes it.
    step(state, -1, 0, column);
    expect(state.vx).toBeLessThan(pushed);
  });

  it("does not clamp against MAX_VX, because 3.0 is inside it", () => {
    expect(ANGLED_VX_FX).toBeLessThan(MAX_VX_FX);
  });

  it("leaves vx alone on a rung that is not angled", () => {
    const column = plant([{ index: 0, x: 150, y: 0 }]);
    const state = climber(150 + PLATFORM_W / 2, -40);
    state.vy = toFx(6);
    state.vx = toFx(2);
    const before = state.vx;
    for (let i = 0; i < 20 && state.vy > 0; i += 1) step(state, 0, 0, column);
    expect(state.deflections).toBe(0);
    // Drag has taken one frame off it, and nothing else has.
    expect(state.vx).toBeLessThan(before);
    expect(state.vx).toBeGreaterThan(0);
  });
});

// --- Thorny (4.4.2) ----------------------------------------------------------

/** A thorny half-step with the climber falling onto it. */
const ontoThorns = (): { column: Column; state: SimState } => {
  const column = plant([
    { index: 0, x: 150, y: 0, type: PlatformType.THORNY },
  ]);
  const state = climber(150 + PLATFORM_W / 2, -40);
  state.vy = toFx(6);
  return { column, state };
};

/**
 * Steps until the thorns have been met: the run ended, the player was rescued,
 * or a Bubble turned the landing into a bounce. The climber starts in the air,
 * so the landing is a few frames away and "the frame it happened" is what
 * every assertion about the bounce is against.
 */
const untilThorns = (state: SimState, column: Column): void => {
  for (let i = 0; i < 30; i += 1) {
    const bubble = state.bubble;
    const halo = state.halo;
    step(state, 0, 0, column);
    if (state.outcome !== "climbing") return;
    if (state.bubble !== bubble || state.halo !== halo) return;
  }
};

describe("a thorny platform", () => {
  it("ends the run on landing, and says so", () => {
    const { column, state } = ontoThorns();
    run(state, column, 30);
    expect(state.outcome).toBe("thorny");
    // Placed on it, so the last frame shows where the run ended.
    expect(state.y).toBe(0 - PLAYER_HALF_H_FX);
  });

  it("is saved by a Bubble, which pops and bounces (v1.7, decision B)", () => {
    // The reversal: v1.0 said "a Bubble does not save it", and the test
    // beside this one asserted exactly that.
    const { column, state } = ontoThorns();
    state.bubble = 1;
    state.bubbleLeft = BUBBLE_FRAMES;
    untilThorns(state, column);
    expect(state.outcome).toBe("climbing");
    // The Bubble is spent, with its grace window open: a pop is a pop.
    expect(state.bubble).toBe(0);
    expect(state.bubbleLeft).toBe(0);
    expect(state.bubbleGrace).toBe(BUBBLE_GRACE_FRAMES);
    // And the player bounces as off an ordinary platform, from the thorns.
    expect(state.y).toBe(0 - PLAYER_HALF_H_FX);
    expect(state.vy).toBe(JUMP_VY_FX);
    expect(state.sprung).toBe(0);
  });

  it("spends a Spring Shoe bounce on the Bubble's bounce, and boosts the rise", () => {
    // "Spring Shoes apply as on any bounce" (decision B): one of the eight is
    // spent, and the rise it begins is the boosted one.
    const { column, state } = ontoThorns();
    state.bubble = 1;
    state.bubbleLeft = BUBBLE_FRAMES;
    state.springLeft = SPRING_SHOE_BOUNCES;
    untilThorns(state, column);
    expect(state.outcome).toBe("climbing");
    expect(state.springLeft).toBe(SPRING_SHOE_BOUNCES - 1);
    // The next frame's gravity is the shoes', not the ordinary one.
    const vyBefore = state.vy;
    step(state, 0, 0, column);
    expect(state.vy - vyBefore).toBe(SPRING_SHOE_GRAVITY_FX);
  });

  it("asks the Bubble before the Halo, and keeps the Halo", () => {
    // Decision B's order: the Bubble is the cheaper defence and the one that
    // keeps the climb moving, so a player holding both spends the Bubble.
    const { column, state } = ontoThorns();
    state.bubble = 1;
    state.bubbleLeft = BUBBLE_FRAMES;
    state.halo = 1;
    state.lastBounceX = toFx(40);
    state.lastBounceTop = toFx(120);
    untilThorns(state, column);
    expect(state.outcome).toBe("climbing");
    expect(state.bubble).toBe(0);
    expect(state.halo, "the Halo is untouched").toBe(1);
    // Not rescued: the player is on the thorns they bounced from, not back at
    // the recorded bounce point.
    expect(state.reviveLeft).toBe(0);
    expect(state.y).toBe(0 - PLAYER_HALF_H_FX);
  });

  it("is not a bounce point even when a Bubble turns it into a bounce", () => {
    // Decision J stands under decision B: a rescue recorded on the thorns is
    // a rescue back onto the thorns, which is the failure decision J exists
    // to prevent.
    const { column, state } = ontoThorns();
    state.bubble = 1;
    state.bubbleLeft = BUBBLE_FRAMES;
    state.lastBounceX = toFx(40);
    state.lastBounceTop = toFx(120);
    untilThorns(state, column);
    expect(state.lastBounceX).toBe(toFx(40));
    expect(state.lastBounceTop).toBe(toFx(120));
  });

  it("is not saved by the grace window after a pop, nor by a Barrier", () => {
    // Neither is in decision B's order: the grace window is thirty frames of
    // ignored **enemy** contact (4.5.3), and the Barrier protects against
    // enemies only (4.7.5). A player who lands on thorns with a popped
    // Bubble and nothing else has landed on thorns.
    const { column, state } = ontoThorns();
    state.bubbleGrace = BUBBLE_GRACE_FRAMES;
    state.weapon = Weapon.BARRIER;
    state.action = 0;
    run(state, column, 30);
    expect(state.outcome).toBe("thorny");
  });

  it("is saved by a Halo, because a Halo rescues from anything fatal", () => {
    const { column, state } = ontoThorns();
    state.halo = 1;
    state.lastBounceX = toFx(40);
    state.lastBounceTop = toFx(120);
    run(state, column, 30);
    expect(state.outcome).toBe("climbing");
    expect(state.halo).toBe(0);
    expect(state.x).toBe(toFx(40));
  });

  it("is passed through by a Rocket, which makes no landings", () => {
    // Straight up through the thorns, with the burst running.
    const column = plant([{ index: 0, x: 150, y: -200, type: PlatformType.THORNY }]);
    const state = climber(150 + PLATFORM_W / 2, 0);
    state.rocketLeft = ROCKET_FRAMES;
    run(state, column, 60);
    expect(state.outcome).toBe("climbing");
    // Past it, not stopped on it.
    expect(state.y / SCALE).toBeLessThan(-200);
  });

  it("is never recorded as a bounce point (decision J)", () => {
    // Two rungs: a plain one below, thorns above. The player bounces off the
    // plain rung, is carried up onto the thorns, and a Halo takes them back
    // to the plain rung rather than to the thorns.
    const column = plant([
      { index: 0, x: 40, y: 0 },
      { index: 1, x: 150, y: -60, type: PlatformType.THORNY },
    ]);
    const state = climber(40 + PLATFORM_W / 2, -40);
    state.vy = toFx(6);
    state.halo = 1;

    run(state, column, 4); // land on the plain rung
    const bounceTop = absolute(state, state.lastBounceTop);
    expect(bounceTop).toBe(0);

    // Steer onto the thorns and come down on them, stopping on the frame
    // the rescue happens so that nothing after it can be mistaken for it.
    let rescued = false;
    for (let i = 0; i < 400 && !rescued; i += 1) {
      step(state, 1, 0, column);
      rescued = (state.halo as number) === 0;
    }
    expect(rescued, "the Halo was spent").toBe(true);
    expect(state.outcome).toBe("climbing");
    expect(absolute(state, state.lastBounceTop), "back to the rung below").toBe(bounceTop);
    // And standing on it, rather than on the thorns 60 px higher.
    expect(absolute(state, state.y)).toBe(bounceTop - PLAYER_HALF_H_FX);
  });

  it("rescues to a rung that has since broken, at its position", () => {
    // 4.5.2 says a rescue is to a position, not to a row, and decision J
    // leaves that untouched: the rung may be gone and the rescue still lands
    // where it was.
    const { column, state } = ontoThorns();
    state.halo = 1;
    state.lastBounceX = toFx(90);
    state.lastBounceTop = toFx(140);
    column.destroy(7); // a row that is not even in this column
    run(state, column, 30);
    expect(state.outcome).toBe("climbing");
    expect(state.y).toBe(toFx(140) - PLAYER_HALF_H_FX);
  });
});

// --- Solid (4.4.3) -----------------------------------------------------------

describe("a solid platform", () => {
  /**
   * The player rising into a solid half-step from below, starting `offset`
   * sixty-fourths of a pixel off a whole one.
   */
  const strikeFrom = (offset: number): SimState => {
    const column = plant([{ index: 0, x: 150, y: -100, type: PlatformType.SOLID }]);
    const state = climber(150 + PLATFORM_W / 2, 0);
    state.y = toFx(0) + offset;
    state.vy = JUMP_VY_FX;
    for (let i = 0; i < 40 && state.solidStrikes === 0; i += 1) step(state, 0, 0, column);
    return state;
  };

  it("stops a rise at its underside, at every sub-pixel offset", () => {
    // SCALE is 65,536 fx to the pixel; stepping by 1,024 walks sixty-four
    // offsets across one whole pixel, which is what "every sub-pixel offset"
    // can mean without taking an hour.
    const bottom = -100 + PLATFORM_H;
    for (let offset = 0; offset < SCALE; offset += SCALE / 64) {
      const state = strikeFrom(offset);
      expect(state.solidStrikes, `offset ${offset}`).toBe(1);
      expect(state.vy, `offset ${offset}: stopped dead`).toBe(0);
      // The player's top is placed exactly at the platform's bottom edge.
      expect(state.y - PLAYER_HALF_H_FX, `offset ${offset}: placed at pBottom`).toBe(
        toFx(bottom),
      );
    }
  });

  it("then falls normally, off the way it came", () => {
    const column = plant([
      { index: 0, x: 150, y: 0 },
      { index: 1, x: 150, y: -100, type: PlatformType.SOLID },
    ]);
    const state = climber(150 + PLATFORM_W / 2, -40);
    state.vy = toFx(6);
    run(state, column, 4); // bounce off the rung below
    for (let i = 0; i < 40 && state.solidStrikes === 0; i += 1) step(state, 0, 0, column);
    expect(state.solidStrikes).toBe(1);
    expect(state.vy).toBe(0);
    // Gravity resumes at once: by the next frame it is falling again.
    step(state, 0, 0, column);
    expect(state.vy).toBeGreaterThan(0);
    // And it lands back on the rung it came from, rather than sticking.
    run(state, column, 60);
    expect(state.outcome).toBe("climbing");
    expect(absolute(state, state.lastBounceTop)).toBe(0);
  });

  it("is a surface as well as a ceiling: a fall onto one bounces", () => {
    const column = plant([{ index: 0, x: 150, y: 0, type: PlatformType.SOLID }]);
    const state = climber(150 + PLATFORM_W / 2, -40);
    state.vy = toFx(6);
    for (let i = 0; i < 20 && state.vy > 0; i += 1) step(state, 0, 0, column);
    expect(state.vy).toBe(JUMP_VY_FX);
    expect(state.y).toBe(0 - PLAYER_HALF_H_FX);
    // And it is still there: a solid platform is not destroyed by a landing.
    expect(column.isDestroyed(0)).toBe(false);
  });

  it("is struck across the seam", () => {
    // The platform straddles x 0: its span is [340, 402), which wraps.
    const column = plant([{ index: 0, x: 340, y: -100, type: PlatformType.SOLID }]);
    const state = climber(10, 0);
    state.vy = JUMP_VY_FX;
    for (let i = 0; i < 20 && state.solidStrikes === 0; i += 1) step(state, 0, 0, column);
    expect(state.solidStrikes).toBe(1);
    expect(state.vy).toBe(0);
  });

  it("lets a rise past when the player is not under it", () => {
    const column = plant([{ index: 0, x: 0, y: -100, type: PlatformType.SOLID }]);
    const state = climber(200, 0);
    state.vy = JUMP_VY_FX;
    run(state, column, 12);
    expect(state.solidStrikes).toBe(0);
    expect(state.y / SCALE).toBeLessThan(-100);
  });

  it("is passed through from below by a Rocket, which collides with nothing", () => {
    const column = plant([{ index: 0, x: 150, y: -200, type: PlatformType.SOLID }]);
    const state = climber(150 + PLATFORM_W / 2, 0);
    state.rocketLeft = ROCKET_FRAMES;
    run(state, column, 60);
    expect(state.solidStrikes).toBe(0);
    expect(state.y / SCALE).toBeLessThan(-200);
  });

  it("is not passed through from below by anything else, Spring Shoes included", () => {
    // Decision's "Spring Shoes change nothing about it", as a test: the shoes
    // change the gravity on a rise, not what the rise can pass.
    const column = plant([{ index: 0, x: 150, y: -100, type: PlatformType.SOLID }]);
    const state = climber(150 + PLATFORM_W / 2, 0);
    state.springLeft = SPRING_SHOE_BOUNCES;
    state.vy = JUMP_VY_FX;
    run(state, column, 12);
    expect(state.solidStrikes).toBe(1);
  });
});

// --- Generation (4.4, decisions A and B) -------------------------------------

/** A real column, grown as far as it will go. */
const grown = (seed: string, rows = 600): Column => {
  const column = new Column(testSource(seed));
  for (let row = 0; row < rows && !column.complete; row += 1) {
    if (!column.ensureRow(row)) break;
  }
  return column;
};

describe("where the new types are generated", () => {
  it("places none of the three in bands 1 and 2", () => {
    for (let s = 0; s < 40; s += 1) {
      const column = grown(seedOf(`low-${s}`), 200);
      for (let i = 0; i <= column.topIndex; i += 1) {
        const row = column.rowAt(i);
        if (bandIndexForY(row.y) > 1) continue;
        expect(row.angled, `row ${i}`).toBe(0);
        expect(row.type, `row ${i}`).not.toBe(PlatformType.THORNY);
        expect(row.type, `row ${i}`).not.toBe(PlatformType.SOLID);
      }
    }
  });

  it("starts angled in band 3, thorny in band 4 and solid in band 5", () => {
    const first = new Map<string, number>();
    for (let s = 0; s < 60; s += 1) {
      const column = grown(seedOf(`first-${s}`));
      for (let i = 0; i <= column.topIndex; i += 1) {
        const row = column.rowAt(i);
        const band = bandIndexForY(row.y);
        const note = (key: string): void => {
          const seen = first.get(key);
          if (seen === undefined || band < seen) first.set(key, band);
        };
        if (row.angled !== 0) note("angled");
        if (row.type === PlatformType.THORNY) note("thorny");
        if (row.type === PlatformType.SOLID) note("solid");
      }
    }
    // Zero-based band indices: band 3 is index 2.
    expect(first.get("angled")).toBe(2);
    expect(first.get("thorny")).toBe(3);
    expect(first.get("solid")).toBe(4);
  });

  it("keeps angled on rungs and thorny and solid on half-steps", () => {
    for (let s = 0; s < 40; s += 1) {
      const column = grown(seedOf(`slots-${s}`));
      for (let i = 0; i <= column.topIndex; i += 1) {
        const row = column.rowAt(i);
        if (row.angled !== 0) expect(isRung(row.type), `row ${i} angled`).toBe(true);
        if (row.type === PlatformType.THORNY || row.type === PlatformType.SOLID) {
          expect(isHalfStep(row.type), `row ${i}`).toBe(true);
        }
      }
    }
  });

  it("gives a rung the same deflection every time it is generated", () => {
    // Ground rule 4: the direction is fixed when the row is made, never at
    // bounce time, so two generations of one seed agree row for row.
    const a = grown(seedOf("fixed"), 300);
    const b = grown(seedOf("fixed"), 300);
    for (let i = 0; i <= Math.min(a.topIndex, b.topIndex); i += 1) {
      expect(b.rowAt(i).angled).toBe(a.rowAt(i).angled);
    }
  });

  it("deflects both ways, roughly evenly", () => {
    let left = 0;
    let right = 0;
    for (let s = 0; s < 60; s += 1) {
      const column = grown(seedOf(`sides-${s}`));
      for (let i = 0; i <= column.topIndex; i += 1) {
        const angled = column.rowAt(i).angled;
        if (angled === -1) left += 1;
        else if (angled === 1) right += 1;
      }
    }
    expect(left + right, "some angled rungs were generated").toBeGreaterThan(400);
    const share = left / (left + right);
    expect(share, "neither direction dominates").toBeGreaterThan(0.4);
    expect(share).toBeLessThan(0.6);
  });

  it("carries no enemy and no pickup on an angled rung, and no pickup on the new half-steps", () => {
    for (let s = 0; s < 60; s += 1) {
      const column = grown(seedOf(`clear-${s}`));
      for (let i = 0; i <= column.topIndex; i += 1) {
        const row = column.rowAt(i);
        if (row.angled !== 0) {
          expect(row.enemy, `row ${i}`).toBeNull();
          expect(row.pickup, `row ${i}`).toBe(PowerUp.NONE);
        }
        if (row.type === PlatformType.THORNY || row.type === PlatformType.SOLID) {
          expect(row.pickup, `row ${i}`).toBe(PowerUp.NONE);
        }
      }
    }
  });
});

describe("withdrawing angled from bands 9 and 10 (v1.7, decision A)", () => {
  /**
   * The same ten bands with the **old** angled rates in 9 and 10, so that
   * what decision A did can be compared against what the generator used to
   * produce rather than argued about.
   *
   * Everything else is identical, which is the point: the angled rate is
   * compared against two digits of the type roll (4.4), so the only thing it
   * can change is whether a rung deflects.
   */
  const BEFORE: readonly (typeof TEST_BANDS)[number][] = TEST_BANDS.map((entry, index) => {
    if (index === 8) return { ...entry, angledPerCent: 14 };
    if (index === 9) return { ...entry, angledPerCent: 15 };
    return entry;
  });

  it("moves no row, and takes the deflection off rungs in bands 9 and 10 only", () => {
    const lostPerBand = new Array(10).fill(0) as number[];
    const keptPerBand = new Array(10).fill(0) as number[];
    let rows = 0;

    for (let s = 0; s < 200; s += 1) {
      const seed = seedOf(`angled-off-${s}`);
      const now = grown(seed, 900);
      const before = new Column(testSource(seed, { bands: BEFORE }));
      for (let row = 0; row < 900 && !before.complete; row += 1) {
        if (!before.ensureRow(row)) break;
      }
      expect(now.topIndex, `column ${s} length`).toBe(before.topIndex);

      for (let i = 0; i <= now.topIndex; i += 1) {
        const a = now.rowAt(i);
        const b = before.rowAt(i);
        rows += 1;
        // Every field the platform stream decides, except the one under test.
        expect(
          { x: a.x, y: a.y, type: a.type, width: a.width, spring: a.spring },
          `column ${s} row ${i}`,
        ).toEqual({ x: b.x, y: b.y, type: b.type, width: b.width, spring: b.spring });

        const band = bandIndexForY(a.y);
        if (band > 9) continue;
        if (b.angled !== 0 && a.angled === 0) {
          expect(band, "only bands 9 and 10 lose a deflection").toBeGreaterThanOrEqual(8);
          lostPerBand[band] = (lostPerBand[band] as number) + 1;
        } else {
          // Anywhere else the two tables agree exactly, direction included.
          expect(a.angled, `column ${s} row ${i} angled`).toBe(b.angled);
          if (a.angled !== 0) keptPerBand[band] = (keptPerBand[band] as number) + 1;
        }
      }
    }

    // Printed because the brief asks what changed per band.
    console.log(`decision A over 200 columns, ${rows} rows:`);
    for (let band = 0; band < 10; band += 1) {
      console.log(
        `  band ${String(band + 1).padStart(2)}: ${String(lostPerBand[band]).padStart(5)} rungs lost their deflection, ` +
          `${String(keptPerBand[band]).padStart(5)} still deflect`,
      );
    }

    // Both halves have to be non-empty, or this would pass by generating
    // nothing: the top two bands lose some, bands 3 to 8 keep all of theirs.
    expect(lostPerBand[8] as number, "band 9").toBeGreaterThan(0);
    expect(lostPerBand[9] as number, "band 10").toBeGreaterThan(0);
    for (let band = 0; band < 8; band += 1) {
      expect(lostPerBand[band] as number, `band ${band + 1} loses none`).toBe(0);
    }
    for (let band = 2; band < 8; band += 1) {
      expect(keptPerBand[band] as number, `band ${band + 1} keeps its own`).toBeGreaterThan(0);
    }
    expect(keptPerBand[8] as number, "band 9 keeps none").toBe(0);
    expect(keptPerBand[9] as number, "band 10 keeps none").toBe(0);
  });

  it("is invisible to fixtures/platforms.json, which never recorded the field", () => {
    // Worth an assertion rather than a footnote: ground rule 3 expects the
    // fixture to move where a rung stops deflecting, and it does not, because
    // the snapshot records index, x, y, type and spring - the things that may
    // never move - and `angled` is not one of them. So the fixture is
    // byte-identical and the measurement above is what pins decision A.
    const column = grown(seedOf("angled-off-fixture"), 900);
    let deflecting = 0;
    for (let i = 0; i <= column.topIndex; i += 1) {
      if (column.rowAt(i).angled !== 0) deflecting += 1;
    }
    expect(deflecting, "the column still has angled rungs to have omitted").toBeGreaterThan(0);
    const packed = (col: Column, index: number): string => {
      const { index: at, x, y, type, spring } = col.rowAt(index);
      return `${at},${x},${y},${type},${spring ? 1 : 0}`;
    };
    const before = new Column(testSource(seedOf("angled-off-fixture"), { bands: BEFORE }));
    for (let row = 0; row < 900 && !before.complete; row += 1) {
      if (!before.ensureRow(row)) break;
    }
    for (let i = 0; i <= column.topIndex; i += 1) {
      expect(packed(column, i), `row ${i}`).toBe(packed(before, i));
    }
  });
});

describe("the share each band actually carries", () => {
  /**
   * Counted over many seeds, against the rates decision B sets. The share is
   * of the rows each type may occupy - rungs for angled, half-steps for the
   * other two - which is the population the rate is stated against.
   */
  it("is within a point or two of the rates set, in every band", () => {
    const rungs = new Array(10).fill(0) as number[];
    const angled = new Array(10).fill(0) as number[];
    const halves = new Array(10).fill(0) as number[];
    const thorny = new Array(10).fill(0) as number[];
    const solid = new Array(10).fill(0) as number[];

    // 900 rows rather than the default 600: at band 9 and 10 spacing a
    // 600-row column stops around 4,500 m, so the two bands with the
    // highest rates and the thinnest reachability margin were the two this
    // measured nothing about.
    for (let s = 0; s < 400; s += 1) {
      const column = grown(seedOf(`rates-${s}`), 900);
      for (let i = 6; i <= column.topIndex; i += 1) {
        const row = column.rowAt(i);
        if (row.type === PlatformType.SUMMIT) continue;
        const band = bandIndexForY(row.y);
        if (band > 9) continue;
        if (isRung(row.type)) {
          rungs[band] = (rungs[band] as number) + 1;
          if (row.angled !== 0) angled[band] = (angled[band] as number) + 1;
        } else {
          halves[band] = (halves[band] as number) + 1;
          if (row.type === PlatformType.THORNY) thorny[band] = (thorny[band] as number) + 1;
          if (row.type === PlatformType.SOLID) solid[band] = (solid[band] as number) + 1;
        }
      }
    }

    // Printed as well as asserted: the brief asks what share each band
    // actually carries against the rates set, and the solid column is the
    // one that cannot simply be read off the table.
    const lines: string[] = [];
    for (let band = 0; band < 10; band += 1) {
      const entry = TEST_BANDS[band] as (typeof TEST_BANDS)[number];
      const rung = rungs[band] as number;
      const half = halves[band] as number;
      const pc = (n: number, of: number): string => (of === 0 ? "  -  " : ((n / of) * 100).toFixed(1).padStart(5));
      lines.push(
        `band ${String(band + 1).padStart(2)}: angled ${pc(angled[band] as number, rung)}% of ${String(rung).padStart(5)} rungs (set ${String(entry.angledPerCent).padStart(2)}%)  ` +
          `thorny ${pc(thorny[band] as number, half)}% (set ${String(entry.thornyPerCent).padStart(2)}%)  ` +
          `solid ${pc(solid[band] as number, half)}% of ${String(half).padStart(5)} half-steps (set ${String(entry.solidPerCent).padStart(2)}%)`,
      );
    }
    for (const line of lines) console.log(line);

    for (let band = 0; band < 10; band += 1) {
      const entry = TEST_BANDS[band] as (typeof TEST_BANDS)[number];
      const rung = rungs[band] as number;
      const half = halves[band] as number;
      if (rung > 500) {
        const share = ((angled[band] as number) / rung) * 100;
        expect(share, `band ${band + 1} angled`).toBeCloseTo(entry.angledPerCent, -0.5);
      }
      if (half > 500) {
        expect(((thorny[band] as number) / half) * 100, `band ${band + 1} thorny`).toBeCloseTo(
          entry.thornyPerCent,
          -0.5,
        );
        // Solid is the one that can fall short: a half-step is only made
        // solid when it is clear of the rung below (4.4.3), so the measured
        // share is the rate minus whatever the clearance refuses.
        const measured = ((solid[band] as number) / half) * 100;
        expect(measured, `band ${band + 1} solid is at most its rate`).toBeLessThanOrEqual(
          entry.solidPerCent + 1,
        );
      }
    }
  });
});

// --- Reachability (4.4.1 and 4.4.3) ------------------------------------------

describe("reachability", () => {
  /**
   * 4.4.1's test, in the shape the existing reachability assertion has.
   *
   * An uncorrected deflection is the worst case the amendment asks about: the
   * player is thrown sideways at `ANGLED_VX` and does nothing about it, so
   * they drift the whole rise and must still be able to reach the next rung.
   * The rise itself is unaffected - a deflection sets `vx`, never `vy` - so
   * what is actually under test is whether the horizontal gap can still be
   * closed in the frames the rise lasts, from the worst starting offset.
   *
   * The margin reported is in frames: how many are left over after the player
   * has crossed the worst gap, having first had to cancel the deflection.
   */
  /**
   * Frames of air: from a bounce, how long the climber's feet stay at or
   * above a rung `spacing` px higher. The rise peaks at 157 px and the worst
   * spacing is 114, so the window is the whole arc, up and part of the way
   * back down - which is where "42 frames of air" in DECISIONS.md came from.
   *
   * Simulated with the shipped integers rather than solved, so it is the same
   * arithmetic `step` does.
   */
  const airFrames = (spacingPx: number): number => {
    let y = 0;
    let vy = JUMP_VY_FX;
    const target = -spacingPx * SCALE;
    let last = 0;
    for (let frame = 1; frame <= 400; frame += 1) {
      vy += GRAVITY_FX;
      y += vy;
      if (y <= target) last = frame;
      else if (last > 0) break;
    }
    return last;
  };

  /**
   * Frames to close a horizontal gap of `gapPx`, starting at `startVxFx` and
   * steering towards it every frame. The same two lines `step` uses,
   * including the turn assist while vx opposes the direction travelled.
   */
  const framesToCross = (gapPx: number, startVxFx: number): number => {
    let x = 0;
    let vx = startVxFx;
    for (let frame = 1; frame <= 400; frame += 1) {
      const opposing = vx < 0;
      vx += opposing ? STEER_ACCEL_FX * TURN_ASSIST : STEER_ACCEL_FX;
      if (vx > MAX_VX_FX) vx = MAX_VX_FX;
      x += vx;
      if (x >= gapPx * SCALE) return frame;
    }
    return Number.POSITIVE_INFINITY;
  };

  /**
   * The worst lateral offset, in whole pixels.
   *
   * A row's left edge is uniform over [0, WORLD_W - PLATFORM_W), so two
   * centres are at most half the world apart the short way round: 180. A
   * landing needs the boxes to overlap, which is half a platform plus half a
   * player, so the distance actually to be crossed is 180 less 45.
   *
   * The climber is taken to leave from the **centre** of the rung below.
   * That is the honest worst case to test: a player who intends to climb
   * stands where they can go either way, and one who bounces from the far
   * edge has chosen half the problem themselves.
   */
  const WORST_GAP = WORLD_W / 2 - PLATFORM_W / 2 - PLAYER_HALF_W;

  /** Frames of margin the rule asks for, kept from v1.5 by v1.7's decision A. */
  const ANGLED_MARGIN_FRAMES = 3;

  /** The margin a band has at a given push, in frames. */
  const marginOf = (entry: (typeof TEST_BANDS)[number], pushFx: number): number =>
    airFrames(entry.spacing + entry.jitter) - framesToCross(WORST_GAP, -pushFx);

  it("every band that carries angled rungs has 3 frames of margin at 2.5", () => {
    // v1.7's decision A: 1.5 was imperceptible in play, so the push rises to
    // 2.5 and the three-frame rule is **kept** - which means the bands that
    // cannot meet it carry no angled platforms rather than the push being
    // lowered until they can. This test is therefore two assertions rather
    // than one: three frames wherever angled rungs exist, and an angled rate
    // of zero wherever the three frames do not.
    expect(ANGLED_VX_FX, "the shipped push").toBe(toFx(2.5));
    const lines: string[] = [];
    let withAngled = 0;
    let without = 0;
    for (const [index, entry] of TEST_BANDS.entries()) {
      const air = airFrames(entry.spacing + entry.jitter);
      const deflected = framesToCross(WORST_GAP, -ANGLED_VX_FX);
      const plain = framesToCross(WORST_GAP, 0);
      const margin = air - deflected;
      lines.push(
        `band ${index + 1}: ${air} frames of air, ${deflected} to cross deflected ` +
          `(${plain} undeflected), margin ${margin}, angled ${entry.angledPerCent}%`,
      );
      if (entry.angledPerCent > 0) {
        withAngled += 1;
        // 4.4.1: the deflection must not take the next rung out of reach...
        expect(deflected, `band ${index + 1} deflected`).toBeLessThanOrEqual(air);
        // ...and three frames in hand, not nought.
        expect(margin, `band ${index + 1} margin`).toBeGreaterThanOrEqual(ANGLED_MARGIN_FRAMES);
      } else if (margin < ANGLED_MARGIN_FRAMES) {
        without += 1;
      }
    }
    // Both halves have to have something to say, or a table of zeroes would
    // pass this test by carrying no angled platforms anywhere.
    expect(withAngled, "bands that keep angled rungs").toBeGreaterThanOrEqual(6);
    expect(without, "bands that lost them to the margin").toBe(2);
    // Printed rather than only asserted: the brief asks for the margins, and
    // a margin that is shrinking is the warning this test exists to give.
    for (const line of lines) console.log(line);
  });

  it("it is bands 9 and 10 that 2.5 takes angled rungs from (decision A)", () => {
    // Which bands lose them, named rather than derived, so that a change to
    // `MAX_VX`, `STEER_ACCEL` or a band's spacing that moved the boundary
    // fails HERE rather than quietly handing band 9 a deflection it cannot
    // recover from - or quietly leaving band 8 without one it could.
    const short = TEST_BANDS.map((entry, index) => [index + 1, marginOf(entry, ANGLED_VX_FX)])
      .filter(([, margin]) => (margin as number) < ANGLED_MARGIN_FRAMES)
      .map(([band]) => band);
    expect(short).toEqual([9, 10]);
    expect(marginOf(TEST_BANDS[8] as (typeof TEST_BANDS)[number], ANGLED_VX_FX)).toBe(2);
    expect(marginOf(TEST_BANDS[9] as (typeof TEST_BANDS)[number], ANGLED_VX_FX)).toBe(1);
    // And those are exactly the two bands the table turns angled off in. Band
    // 1 and band 2 are zero for a different reason - they teach (4.4) - so
    // the implication runs one way only.
    for (const band of short) {
      const entry = TEST_BANDS[(band as number) - 1] as (typeof TEST_BANDS)[number];
      expect(entry.angledPerCent, `band ${band} angled rate`).toBe(0);
    }
    for (const [index, entry] of TEST_BANDS.entries()) {
      if (entry.angledPerCent === 0) continue;
      expect(marginOf(entry, ANGLED_VX_FX), `band ${index + 1} keeps angled`).toBeGreaterThanOrEqual(
        ANGLED_MARGIN_FRAMES,
      );
    }
  });

  it("2.5 is the push the owner asked for, and costs two frames (decision A)", () => {
    // v1.5 ran a procedure - lower in tenths until every band holds - and
    // landed on 1.5. v1.7 does not: the push is given, and what the test
    // records is what it costs. Crossing the worst gap takes 37 frames
    // undeflected, 37 at 1.5 and **39** at 2.5, so the deflection has gone
    // from costing nothing to costing two frames of a band's air.
    expect(framesToCross(WORST_GAP, 0)).toBe(37);
    expect(framesToCross(WORST_GAP, -toFx(1.5))).toBe(37);
    expect(framesToCross(WORST_GAP, -ANGLED_VX_FX)).toBe(39);
    // The curve is a staircase under fixed-point truncation (DECISIONS.md,
    // "Phase 3E"), so 2.5 and 2.6 cost the same two frames: this is the
    // owner's number rather than the largest one that fits.
    expect(framesToCross(WORST_GAP, -toFx(2.6))).toBe(39);
  });

  it("no solid half-step covers the path up from the rung below it", () => {
    // 4.4.3, as the generator's own guarantee. Over many seeds, every solid
    // half-step is clear of the whole span of the rung the player bounces
    // from - which is what makes the rung above still reachable: the climber
    // rises past it with it beside them rather than over them.
    let seen = 0;
    for (let s = 0; s < 200; s += 1) {
      const column = grown(seedOf(`solid-clear-${s}`));
      let anchor: Row | null = null;
      for (let i = 0; i <= column.topIndex; i += 1) {
        const row = column.rowAt(i);
        if (isRung(row.type)) {
          anchor = row;
          continue;
        }
        if (row.type !== PlatformType.SOLID) continue;
        expect(anchor, `row ${i} has a rung below it`).not.toBeNull();
        const below = anchor as Row;
        seen += 1;
        const range = below.type === PlatformType.MOVING ? below.moveRange : 0;
        const aLeft = below.x - range;
        const aWidth = PLATFORM_W + range * 2;
        let overlaps = false;
        for (const offset of [-WORLD_W, 0, WORLD_W]) {
          const left = row.x + offset;
          if (left < aLeft + aWidth && left + PLATFORM_W > aLeft) overlaps = true;
        }
        expect(overlaps, `row ${i} over the rung at ${below.index}`).toBe(false);
      }
    }
    expect(seen, "solid half-steps were generated at all").toBeGreaterThan(200);
  });

  it("leaves the rung above a solid half-step reachable, over many seeds", () => {
    // The consequence, played rather than argued: from the rung below, a
    // climber who rises straight up and then steers reaches the rung above
    // without the solid platform ever being in the way. The rise is 157 px
    // and the worst spacing is 114, so the only question is the ceiling.
    for (let s = 0; s < 120; s += 1) {
      const column = grown(seedOf(`solid-path-${s}`));
      for (let i = 1; i < column.topIndex; i += 1) {
        const row = column.rowAt(i);
        if (row.type !== PlatformType.SOLID) continue;
        const below = column.rowAt(i - 1);
        if (!isRung(below.type)) continue;
        // Rising from the centre of the rung below, the player's own box
        // never overlaps the solid platform horizontally, so the underside
        // test cannot fire.
        const from = below.x + PLATFORM_W / 2;
        let clear = true;
        for (const offset of [-WORLD_W, 0, WORLD_W]) {
          const left = row.x + offset;
          if (left < from + PLAYER_HALF_W && left + PLATFORM_W > from - PLAYER_HALF_W) {
            clear = false;
          }
        }
        expect(clear, `row ${i} blocks the rise from row ${i - 1}`).toBe(true);
      }
    }
  });

  it("keeps the worst spacing inside the rise, which the deflection does not change", () => {
    // A deflection sets vx and leaves vy alone, so the vertical reach is the
    // one amendment 1.2 already guarantees. Stated here so that a future
    // change to ANGLED_VX cannot be read as changing it.
    const worst = TEST_BANDS.reduce((most, b) => Math.max(most, b.spacing + b.jitter), 0);
    expect(worst * SCALE * 100).toBeLessThanOrEqual(MAX_RISE_FX * 75);
  });
});

// --- The trace hash ----------------------------------------------------------

describe("the trace hash", () => {
  it("counts a deflection and a solid strike, so neither can diverge silently", () => {
    const column = plant([
      { index: 0, x: 150, y: 0, angled: 1 },
      { index: 1, x: 150, y: -100, type: PlatformType.SOLID },
    ]);
    const state = climber(150 + PLATFORM_W / 2, -40);
    state.vy = toFx(6);
    run(state, column, 40);
    expect(state.deflections).toBeGreaterThan(0);
    expect(state.solidStrikes).toBeGreaterThan(0);
  });

  it("starts both counters at zero on a fresh run", () => {
    const column = new Column(testSource(seedOf("fresh")));
    const state = createState(column);
    expect(state.deflections).toBe(0);
    expect(state.solidStrikes).toBe(0);
    expect(state.reviveLeft).toBe(0);
  });
});
