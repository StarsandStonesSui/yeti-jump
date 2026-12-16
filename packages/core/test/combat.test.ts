/**
 * Combat, driven through actual frames (amendment 4.7, Phase 3B).
 *
 * `weapons.test.ts` covers the tables and the geometry. This drives `fight`
 * through `step`, which is the only way to test what matters: that each weapon
 * fires on exactly the frames its cooldown allows, that damage accumulates to
 * the right threshold, that every reach works across the seam, and that the
 * barrier holds contact off.
 *
 * Two things are stubbed, and both are stated rather than hidden.
 *
 * **The enemies are planted.** The generator puts them where the seed says,
 * which is no use for asking "what happens to an enemy exactly 38 px to the
 * right, across the seam". `plant` builds a column whose rows are stated
 * outright, with the real damage, defeat and per-action bookkeeping behind
 * them - that bookkeeping is the thing under test.
 *
 * **The climber is held still.** A weapon's cooldown runs to 600 frames and a
 * player parked in mid-air falls out of the view in about one second, so a
 * bench test of a weapon has to stop the climb happening. `Rig.tick` re-pins
 * the position before each frame. Gravity still moves the player about four
 * tenths of a pixel inside each frame, which is why the arc test asserts a
 * range of frames rather than one.
 */
import { describe, expect, it } from "vitest";
import { Column, PlatformType, type Row, type RowEnemy } from "../src/column.js";
import { barrierProtects, findTarget } from "../src/combat.js";
import { MAX_FRAMES, PLATFORM_W, PLAYER_HALF_W, WORLD_H, WORLD_W } from "../src/constants.js";
import { EnemyType, ROBOT_REACH, ROBOT_WINDUP, bodyOf, enemyLeft } from "../src/enemies.js";
import { SCALE, toFx } from "../src/fixed.js";
import {
  CROSSBOW_FRAMES,
  HALO_REVIVE_FRAMES,
  PowerUp,
  SPRING_NONE,
  TINY_WITCH_FRAMES,
  pickupDuration,
} from "../src/powerups.js";
import { runTape } from "../src/runner.js";
import {
  type SimState,
  activeWeapon,
  autoWeapon,
  createState,
  step,
  witchHovering,
  witchX,
  witchY,
} from "../src/sim.js";
import {
  BALLOON_CRAFT,
  BARRIER_ACTIVE,
  BARRIER_RADIUS,
  MAX_PROJECTILES,
  type Projectile,
  WITCH_OFFSET_X,
  WITCH_OFFSET_Y,
  Weapon,
  balloonModel,
  statsOf,
} from "../src/weapons.js";
import { autoTape } from "./autopilot.js";
import { TestRandom, makeTape, seedOf } from "./helpers.js";
import { TEST_BANDS_DENSE, testSource } from "./source.js";

/** Which faction carries each weapon, so a test can name the weapon. */
const FACTION_OF: Readonly<Record<number, number>> = {
  [Weapon.NINJA_STARS]: 1,
  [Weapon.FLINTLOCK]: 2,
  [Weapon.BARRIER]: 3,
  [Weapon.SWORD]: 4,
  [Weapon.AGENT_PISTOL]: 5,
  [Weapon.BALLOON]: 6,
};

const ARMED = [
  Weapon.NINJA_STARS,
  Weapon.FLINTLOCK,
  Weapon.BARRIER,
  Weapon.SWORD,
  Weapon.AGENT_PISTOL,
  Weapon.BALLOON,
  // Milly, the seventh faction (v1.9, decision B). It is in this list rather
  // than with the Crossbow and the Tiny Witch because it is a faction weapon:
  // every test that runs over every faction weapon has to run over it.
  Weapon.BAGUETTE,
] as const;

interface Planted {
  readonly index: number;
  readonly x: number;
  readonly y: number;
  readonly enemy: RowEnemy | null;
  /** Phase 3C. Absent means an empty rung, which is what every 3B test wants. */
  readonly pickup?: PowerUp;
}

/**
 * A column whose rows are stated rather than generated.
 *
 * A real `Column` with its rows replaced, so the damage, defeat and hit maps
 * are the production ones. Only generation is stubbed, because generation is
 * `column.test.ts`'s business and is the one thing combat must never touch.
 */
const plant = (rows: readonly Planted[]): Column => {
  const column = new Column(testSource(seedOf("combat"), { bands: TEST_BANDS_DENSE }));
  const built: Row[] = rows.map((row) => ({
    index: row.index,
    x: row.x,
    y: row.y,
    width: PLATFORM_W,
    type: PlatformType.STATIC,
    spring: false,
    movePeriod: 0,
    moveRange: 0,
    enemy: row.enemy,
    pickup: row.pickup ?? PowerUp.NONE,
    angled: 0,
  }));
  // The rows array is private, which is the point: nothing in the game may
  // write it. A test may, and says so out loud.
  (column as unknown as { rows: Row[] }).rows = built;
  (column as unknown as { summitReached: boolean }).summitReached = true;
  return column;
};

/** A climber held in one place, so a weapon can be measured. */
class Rig {
  readonly state: SimState;

  constructor(
    readonly column: Column,
    weapon: Weapon,
    private readonly x: number,
    private readonly y: number,
  ) {
    this.state = {
      frame: 0,
      weapon,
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
      // Auto-aim only sees enemies inside the view, so the camera has to
      // contain them: centred on the climber.
      cameraY: toFx(y - WORLD_H / 2),
      minY: toFx(y),
      outcome: "climbing",
      nextRow: 0,
      // Phase 3C: every slot empty, which is what every weapon test here is
      // about - the faction weapons on their own, with nothing picked up.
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
      lastBounceTop: toFx(y),
      slotCooldown: 0,
      slotAction: -1,
      reviveLeft: 0,
      deflections: 0,
      solidStrikes: 0,
      mode: 0,
      flameY: 0,
    } as SimState;
  }

  tick(steer: number, fire: number): void {
    const s = this.state;
    s.x = toFx(this.x);
    s.y = toFx(this.y);
    s.vy = 0;
    s.cameraY = toFx(this.y - WORLD_H / 2);
    s.minY = toFx(this.y);
    s.nextRow = 0;
    step(s, steer, fire, this.column);
  }

  /** Holds fire for `frames` frames; reports which frames a shot went out on. */
  hold(frames: number): number[] {
    const shotOn: number[] = [];
    for (let i = 0; i < frames; i += 1) {
      const before = this.state.shots;
      this.tick(0, 1);
      if (this.state.shots !== before) shotOn.push(i);
    }
    return shotOn;
  }
}

/**
 * The row x that puts an enemy's body centre `dx` from the player.
 *
 * Inverted from `enemyLeft` rather than written out, because v1.4 changed
 * how a body sits on its half - inner edge on the centre line, overhanging
 * outwards (decision D) - and a second copy of the old centring arithmetic
 * here quietly moved every planted enemy a few pixels. `enemyLeft` is linear
 * in the row's x, so one call at zero gives the whole offset.
 */
const rowXFor = (type: EnemyType, playerX: number, dx: number, side: 0 | 1 = 0): number => {
  const centreAtZero = enemyLeft(0, type, side) + (bodyOf(type).width >> 1);
  return playerX + dx - centreAtZero;
};

/** The row y that puts an enemy's body centre level with the player. */
const rowYFor = (type: EnemyType, playerY: number): number =>
  playerY + (bodyOf(type).height >> 1);

describe("hold to fire", () => {
  for (const weapon of ARMED) {
    it(`fires on exactly the frames its cooldown allows: weapon ${weapon}`, () => {
      const stats = statsOf(weapon);
      const rig = new Rig(plant([{ index: 0, x: 0, y: 0, enemy: null }]), weapon, 180, -400);
      const shotOn = rig.hold(stats.cooldown * 3 + 1);

      // The first shot is on frame 0 - the weapon starts ready - and every one
      // after it exactly `cooldown` frames later. Not "about": a weapon that
      // drifted by a frame would drift a replay out of step with a client, and
      // nothing else in the run would look wrong.
      expect(shotOn).toEqual([0, stats.cooldown, stats.cooldown * 2, stats.cooldown * 3]);
    });
  }

  it("does not fire again while an action is still running", () => {
    // The sword swings for 12 frames and cools down for 180: the action and
    // the cooldown are different lengths and both have to be respected.
    const rig = new Rig(plant([{ index: 0, x: 0, y: 0, enemy: null }]), Weapon.SWORD, 180, -400);
    expect(rig.hold(200)).toEqual([0, 180]);
  });

  it("fires nothing at all with no faction", () => {
    const rig = new Rig(plant([{ index: 0, x: 0, y: 0, enemy: null }]), Weapon.NONE, 180, -400);
    expect(rig.hold(300)).toEqual([]);
    expect(rig.state.projectiles).toHaveLength(0);
    expect(rig.state.damageDealt).toBe(0);
  });

  it("a released fire button stops it, and holding again starts it", () => {
    const rig = new Rig(
      plant([{ index: 0, x: 0, y: 0, enemy: null }]),
      Weapon.NINJA_STARS,
      180,
      -400,
    );
    rig.tick(0, 1);
    expect(rig.state.shots).toBe(1);
    for (let i = 0; i < 40; i += 1) rig.tick(0, 0); // let go
    expect(rig.state.shots).toBe(1);
    rig.tick(0, 1); // the cooldown expired while it was released
    expect(rig.state.shots).toBe(2);
  });
});

describe("damage and kill thresholds", () => {
  const HIT_POINTS: Readonly<Record<number, number>> = {
    [EnemyType.PUG]: 5,
    [EnemyType.SQUID]: 2,
    [EnemyType.ROBOT]: 3,
    [EnemyType.PUG_HELMET]: 8,
  };

  it("is the amendment's hit points, for every type", () => {
    for (const [type, points] of Object.entries(HIT_POINTS)) {
      expect(bodyOf(Number(type) as EnemyType).hitPoints).toBe(points);
    }
  });

  for (const type of [EnemyType.PUG, EnemyType.SQUID, EnemyType.ROBOT, EnemyType.PUG_HELMET]) {
    for (const weapon of ARMED) {
      it(`takes ceil(hp/damage) hits of weapon ${weapon} to defeat enemy ${type}`, () => {
        const stats = statsOf(weapon);
        const points = HIT_POINTS[type] as number;
        const expectedHits = Math.ceil(points / stats.damage);

        // Where the enemy stands has to suit the weapon, and two distances
        // are needed rather than one.
        //
        // It must clear half the player plus half the body - 35 px at v1.4's
        // largest, the Robot - or the enemy is touching the climber and the
        // run ends on frame 0. A melee weapon then has to be inside its own
        // reach, which is 42 plus a 4 px blade either side, so 40. It was 36
        // when the bodies were two thirds the size.
        //
        // A projectile weapon stands off at 80 instead, because a Robot winds
        // up at anything within 42 px of its edge and punches on frame 21:
        // Ninja Stars need five shots over eighty frames, so at 36 the robot
        // would win and the test would be measuring the robot. At 80 it never
        // arms, and the shot still crosses the gap in five frames.
        const dx = stats.projectile ? 80 : 40;
        const column = plant([
          {
            index: 0,
            x: rowXFor(type, 180, dx),
            y: rowYFor(type, -400),
            enemy: { type, side: 0 },
          },
        ]);
        const rig = new Rig(column, weapon, 180, -400);

        let hits = 0;
        const limit = stats.cooldown * (expectedHits + 1) + BALLOON_CRAFT + 32;
        for (let i = 0; i < limit; i += 1) {
          const before = column.enemyDamage(0);
          rig.tick(0, 1);
          if (column.enemyDamage(0) !== before) hits += 1;
          if (column.isEnemyDefeated(0)) break;
        }

        expect(column.isEnemyDefeated(0), `weapon ${weapon} should defeat enemy ${type}`).toBe(
          true,
        );
        expect(hits, `hits to defeat enemy ${type}`).toBe(expectedHits);
        // The defeat is counted once, under its own type.
        expect(column.defeats()[type]).toBe(1);
      });
    }
  }

  it("a defeated enemy takes no more damage, however many shots arrive", () => {
    const column = plant([
      {
        index: 0,
        x: rowXFor(EnemyType.SQUID, 180, 36),
        y: rowYFor(EnemyType.SQUID, -400),
        enemy: { type: EnemyType.SQUID, side: 0 },
      },
    ]);
    const rig = new Rig(column, Weapon.FLINTLOCK, 180, -400);
    rig.hold(400);
    // A Squid has 2 hit points and the Flintlock deals 5: one shot, and the
    // damage stops there rather than accumulating over the two later shots.
    expect(column.isEnemyDefeated(0)).toBe(true);
    expect(column.enemyDamage(0)).toBe(5);
    expect(column.defeats()[EnemyType.SQUID]).toBe(1);
  });
});

describe("auto-aim", () => {
  it("takes the closest enemy by squared distance", () => {
    const column = plant([
      { index: 0, x: 250, y: -300, enemy: { type: EnemyType.PUG, side: 0 } },
      { index: 1, x: 190, y: -360, enemy: { type: EnemyType.PUG, side: 0 } },
      { index: 2, x: 120, y: -200, enemy: { type: EnemyType.PUG, side: 0 } },
    ]);
    const rig = new Rig(column, Weapon.NINJA_STARS, 180, -400);
    expect(findTarget(rig.state, column)?.index).toBe(1);
  });

  it("breaks a tie on the lowest row index", () => {
    // Two enemies placed symmetrically about the player are exactly
    // equidistant in integer arithmetic. Without the rule the winner would
    // depend on iteration order, which is what differs between engines.
    const y = rowYFor(EnemyType.PUG, -400);
    const column = plant([
      { index: 0, x: rowXFor(EnemyType.PUG, 180, 60), y, enemy: { type: EnemyType.PUG, side: 0 } },
      { index: 1, x: rowXFor(EnemyType.PUG, 180, -60), y, enemy: { type: EnemyType.PUG, side: 0 } },
    ]);
    const rig = new Rig(column, Weapon.NINJA_STARS, 180, -400);

    const chosen = findTarget(rig.state, column);
    // Equidistant: the two separations are mirror images.
    const higherOnly = findTarget({ ...rig.state, nextRow: 1 } as SimState, column);
    expect(Math.abs(chosen?.dx ?? 0)).toBe(Math.abs(higherOnly?.dx ?? -1));
    expect(chosen?.dy).toBe(higherOnly?.dy);
    // So the lower row index wins.
    expect(chosen?.index).toBe(0);
  });

  it("ignores an enemy off the top of the view", () => {
    const column = plant([
      { index: 0, x: 190, y: -400 - WORLD_H, enemy: { type: EnemyType.PUG, side: 0 } },
      { index: 1, x: 190, y: -360, enemy: { type: EnemyType.PUG, side: 0 } },
    ]);
    const rig = new Rig(column, Weapon.NINJA_STARS, 180, -400);
    expect(findTarget(rig.state, column)?.index).toBe(1);
  });

  it("ignores a defeated enemy", () => {
    const column = plant([
      { index: 0, x: 190, y: -360, enemy: { type: EnemyType.SQUID, side: 0 } },
      { index: 1, x: 250, y: -300, enemy: { type: EnemyType.PUG, side: 0 } },
    ]);
    const rig = new Rig(column, Weapon.NINJA_STARS, 180, -400);
    expect(findTarget(rig.state, column)?.index).toBe(0);
    column.damageEnemy(0, 99, 2, 0, EnemyType.SQUID);
    expect(findTarget(rig.state, column)?.index).toBe(1);
  });

  it("measures across the screen, not around the cylinder (v1.6, decision B)", () => {
    // **This test reversed in v1.6.** It used to assert the opposite: an
    // enemy 20 px to the right of a climber near the right edge, with the
    // seam between them, was 20 px away rather than 340. Decision B
    // withdraws that - the camera never follows the player's x, so the world
    // is as wide as the screen and the wrapped-round enemy is at the far
    // side of it to look at. A shot aimed the short way left the screen on
    // one side and arrived at the other.
    const column = plant([
      {
        index: 0,
        x: rowXFor(EnemyType.PUG, WORLD_W - 12, 20),
        y: rowYFor(EnemyType.PUG, -400),
        enemy: { type: EnemyType.PUG, side: 0 },
      },
    ]);
    const rig = new Rig(column, Weapon.NINJA_STARS, WORLD_W - 12, -400);
    const target = findTarget(rig.state, column);
    expect(target).not.toBeNull();
    // Across the screen: to the LEFT, and most of the screen away.
    expect(target?.dx).toBeLessThan(-300);
  });

  it("picks the on-screen closest when the wrapped one would have been nearer", () => {
    // The acceptance criterion, as one column. Row 0 is 8 px past the seam
    // from a climber at the right edge - 20 px the wrapped way round, 340
    // across the screen. Row 1 is 90 px to the climber's left, on screen.
    const y = rowYFor(EnemyType.PUG, -400);
    const column = plant([
      {
        index: 0,
        x: rowXFor(EnemyType.PUG, WORLD_W - 12, 20),
        y,
        enemy: { type: EnemyType.PUG, side: 0 },
      },
      {
        index: 1,
        x: rowXFor(EnemyType.PUG, WORLD_W - 12, -90),
        y,
        enemy: { type: EnemyType.PUG, side: 0 },
      },
    ]);
    const rig = new Rig(column, Weapon.NINJA_STARS, WORLD_W - 12, -400);
    // Under v1.5 this was row 0, 20 px away around the cylinder.
    expect(findTarget(rig.state, column)?.index).toBe(1);
  });

  it("fires straight up with nothing on screen", () => {
    const rig = new Rig(
      plant([{ index: 0, x: 0, y: 0, enemy: null }]),
      Weapon.NINJA_STARS,
      180,
      -400,
    );
    rig.tick(0, 1);
    const shot = rig.state.projectiles[0];
    expect(shot).toBeTruthy();
    expect(shot?.vx).toBe(0);
    expect(shot?.vy).toBeLessThan(0);
  });
});

describe("projectiles", () => {
  it("crosses the screen to an enemy on the other side of it", () => {
    // **Rewritten in v1.6.** It used to fire at an enemy 36 px away across
    // the seam and assert that the wrap carried the shot to it. There is no
    // such shot any more (decision B): the same enemy is 324 px away across
    // the screen, and the Flintlock at 16 px a frame takes 21 frames to
    // reach it rather than 3.
    const column = plant([
      {
        index: 0,
        x: rowXFor(EnemyType.PUG, WORLD_W - 8, 36),
        y: rowYFor(EnemyType.PUG, -400),
        enemy: { type: EnemyType.PUG, side: 0 },
      },
    ]);
    const rig = new Rig(column, Weapon.FLINTLOCK, WORLD_W - 8, -400);
    rig.hold(30);
    expect(column.enemyDamage(0)).toBeGreaterThan(0);
  });

  it("is removed at a side edge rather than wrapping (v1.6, decision B)", () => {
    // **This test reversed in v1.6.** It used to assert the opposite - that
    // a shot leaving the right edge continued from the left - and decision B
    // withdraws it: a wrapping shot read as a second shot appearing from
    // nowhere, and with aiming measured across the screen there is nothing
    // left for it to be aimed at.
    const rig = new Rig(
      plant([{ index: 0, x: 0, y: 0, enemy: null }]),
      Weapon.NINJA_STARS,
      WORLD_W - 2,
      -400,
    );
    rig.tick(0, 1);
    const shot = rig.state.projectiles[0];
    expect(shot).toBeTruthy();
    if (!shot) return;
    // Aim it sideways by hand: there was nothing to auto-aim at.
    shot.vx = 10 * SCALE;
    shot.vy = 0;
    // Two pixels from the right edge at 10 px a frame: it reaches the edge
    // on the very first frame, and is gone on that frame rather than
    // reappearing at the left.
    rig.tick(0, 0);
    expect(rig.state.projectiles).toHaveLength(0);
  });

  it("is removed on the frame it reaches the edge, after dealing its damage", () => {
    // The removal is at the **end** of the frame's movement (4.7.3, v1.6), so
    // a shot that reaches an enemy and the edge together still hits.
    //
    // The projectile is built by hand, as the cap test's are, because the
    // case needs one thing no weapon's own fire can arrange: a pierce that
    // survives the hit, so that what removes the shot is unambiguously the
    // edge rather than the hit. A bolt 12 px from the left edge at 18 px a
    // frame, with an enemy in the way.
    const column = plant([
      {
        index: 0,
        x: rowXFor(EnemyType.PUG, 10, 0),
        y: rowYFor(EnemyType.PUG, -400),
        enemy: { type: EnemyType.PUG, side: 0 },
      },
    ]);
    const rig = new Rig(column, Weapon.NONE, 30, -400);
    rig.state.projectiles.push({
      x: toFx(12),
      y: toFx(-400),
      vx: -18 * SCALE,
      vy: 0,
      kind: Weapon.CROSSBOW,
      model: 0,
      damage: 12,
      pierce: 1,
      born: rig.state.frame,
      anchorX: toFx(12),
      anchorY: toFx(-400),
    });
    rig.tick(0, 0);
    expect(column.enemyDamage(0), "the enemy was hit").toBeGreaterThan(0);
    expect(rig.state.projectiles, "and the shot is gone with pierce to spare").toHaveLength(0);
  });

  it("never appears at the far edge, whatever it was aimed at", () => {
    // The acceptance criterion: a shot at a target near one edge never shows
    // up at the other. Four projectile weapons, fired at an enemy 25 px
    // further out towards each edge, over a hundred frames each. Under v1.5
    // every one of these shots left its edge and reappeared at the other.
    // The Baguette is the fourth (v1.9): at 11 px a frame it is the second
    // fastest faction weapon, so it reaches an edge soonest after the
    // Flintlock.
    for (const weapon of [
      Weapon.NINJA_STARS,
      Weapon.FLINTLOCK,
      Weapon.AGENT_PISTOL,
      Weapon.BAGUETTE,
    ]) {
      for (const playerX of [50, WORLD_W - 50]) {
        const towardsTheEdge = playerX < WORLD_W / 2 ? -25 : 25;
        const column = plant([
          {
            index: 0,
            x: rowXFor(EnemyType.PUG, playerX, towardsTheEdge),
            y: rowYFor(EnemyType.PUG, -400),
            enemy: { type: EnemyType.PUG, side: 0 },
          },
        ]);
        const rig = new Rig(column, weapon, playerX, -400);
        for (let i = 0; i < 100; i += 1) {
          rig.tick(0, 1);
          for (const live of rig.state.projectiles) {
            const where = `weapon ${weapon} from x ${playerX} on frame ${i}`;
            // On screen at all times.
            expect(live.x, where).toBeGreaterThan(0);
            expect(live.x, where).toBeLessThan(WORLD_W * SCALE);
            // And never past the climber in the other direction: these shots
            // only ever travel towards their own edge, so a wrapped one
            // would show up on the far side of the player.
            if (towardsTheEdge < 0) expect(live.x, where).toBeLessThanOrEqual(toFx(playerX));
            else expect(live.x, where).toBeGreaterThanOrEqual(toFx(playerX));
          }
        }
      }
    }
  });

  it("passes through as many enemies as its pierce allows and no more", () => {
    // The Balloon Animal pierces one. Three enemies stacked above the player:
    // the first two take damage, the third does not.
    const x = rowXFor(EnemyType.PUG, 180, 0);
    const column = plant([
      { index: 0, x, y: -440, enemy: { type: EnemyType.PUG, side: 0 } },
      { index: 1, x, y: -480, enemy: { type: EnemyType.PUG, side: 0 } },
      { index: 2, x, y: -520, enemy: { type: EnemyType.PUG, side: 0 } },
    ]);
    const rig = new Rig(column, Weapon.BALLOON, 180, -400);
    for (let i = 0; i < BALLOON_CRAFT + 60; i += 1) rig.tick(0, 1);
    const hurt = [0, 1, 2].filter((index) => column.enemyDamage(index) > 0);
    expect(hurt).toHaveLength(2);
  });

  it("is removed when it leaves the view", () => {
    const rig = new Rig(
      plant([{ index: 0, x: 0, y: 0, enemy: null }]),
      Weapon.NINJA_STARS,
      180,
      -400,
    );
    rig.tick(0, 1);
    expect(rig.state.projectiles).toHaveLength(1);
    // Straight up at 10 px a frame from the middle of the view: gone well
    // inside a hundred frames, and the array is emptied rather than growing.
    for (let i = 0; i < 100; i += 1) rig.tick(0, 0);
    expect(rig.state.projectiles).toHaveLength(0);
  });

  it("never holds more than the cap, and a refused shot does not spend the cooldown", () => {
    const rig = new Rig(
      plant([{ index: 0, x: 0, y: 0, enemy: null }]),
      Weapon.NINJA_STARS,
      180,
      -400,
    );
    for (let i = 0; i < 600; i += 1) {
      rig.tick(0, 1);
      expect(rig.state.projectiles.length).toBeLessThanOrEqual(MAX_PROJECTILES);
    }
    // And the weapon kept firing throughout: one shot per 20 frames over 600.
    expect(rig.state.shots).toBeGreaterThan(25);
  });
});

describe("the sword", () => {
  it("sweeps its arc a segment at a time, reaching 3 o'clock part way through", () => {
    // Amendment 4.7.6's own example: an enemy level with the player at arm's
    // length is hit part way round rather than on the first frame. The
    // amendment says frame 6 for a line with no thickness; an eight-pixel
    // blade reaches a 26 px body a little sooner, so this asserts a range.
    const column = plant([
      {
        index: 0,
        x: rowXFor(EnemyType.PUG, 180, 38),
        y: rowYFor(EnemyType.PUG, -400),
        enemy: { type: EnemyType.PUG, side: 0 },
      },
    ]);
    const rig = new Rig(column, Weapon.SWORD, 180, -400);

    const hitFrames: number[] = [];
    for (let i = 0; i < 12; i += 1) {
      const before = column.enemyDamage(0);
      rig.tick(0, i === 0 ? 1 : 0);
      if (column.enemyDamage(0) !== before) hitFrames.push(i);
    }
    expect(hitFrames).toHaveLength(1);
    expect(hitFrames[0]).toBeGreaterThanOrEqual(3);
    expect(hitFrames[0]).toBeLessThanOrEqual(8);
  });

  it("does not reach an enemy standing beyond its reach", () => {
    // 42 px plus an 8 px blade plus half a 26 px body is 63; 90 is clear.
    const column = plant([
      {
        index: 0,
        x: rowXFor(EnemyType.PUG, 180, 90),
        y: rowYFor(EnemyType.PUG, -400),
        enemy: { type: EnemyType.PUG, side: 0 },
      },
    ]);
    const rig = new Rig(column, Weapon.SWORD, 180, -400);
    for (let i = 0; i < 12; i += 1) rig.tick(0, i === 0 ? 1 : 0);
    expect(column.enemyDamage(0)).toBe(0);
  });

  it("hits each enemy at most once per swing", () => {
    const column = plant([
      {
        index: 0,
        x: rowXFor(EnemyType.PUG_HELMET, 180, 36),
        y: rowYFor(EnemyType.PUG_HELMET, -400),
        enemy: { type: EnemyType.PUG_HELMET, side: 0 },
      },
    ]);
    const rig = new Rig(column, Weapon.SWORD, 180, -400);
    // One swing. The point is that twelve frames of arc deal 10, not 120.
    for (let i = 0; i < 12; i += 1) rig.tick(0, i === 0 ? 1 : 0);
    expect(rig.state.damageDealt).toBe(10);
  });

  it("swings on the facing side only", () => {
    const row: Planted = {
      index: 0,
      x: rowXFor(EnemyType.PUG, 180, -38),
      y: rowYFor(EnemyType.PUG, -400),
      enemy: { type: EnemyType.PUG, side: 0 },
    };

    // Facing right, an enemy on the left is never touched.
    const right = plant([row]);
    const facingRight = new Rig(right, Weapon.SWORD, 180, -400);
    for (let i = 0; i < 12; i += 1) facingRight.tick(0, i === 0 ? 1 : 0);
    expect(right.enemyDamage(0)).toBe(0);

    // Facing left, it is. Steering is what turns the climber - facing follows
    // the sign of vx - so the test steers rather than writing vx, which
    // neutral drag would cancel inside the same frame.
    const left = plant([row]);
    const facingLeft = new Rig(left, Weapon.SWORD, 180, -400);
    for (let i = 0; i < 12; i += 1) facingLeft.tick(-1, i === 0 ? 1 : 0);
    expect(left.enemyDamage(0)).toBeGreaterThan(0);
  });

  it("continues on the other side when facing flips mid-swing", () => {
    // 4.7.6: the arc carries on from the segment it had reached rather than
    // restarting or cancelling. Two enemies, one each side, level with the
    // player: a swing that flips at the halfway point reaches the second.
    const y = rowYFor(EnemyType.PUG, -400);
    const column = plant([
      { index: 0, x: rowXFor(EnemyType.PUG, 180, 38), y, enemy: { type: EnemyType.PUG, side: 0 } },
      { index: 1, x: rowXFor(EnemyType.PUG, 180, -38), y, enemy: { type: EnemyType.PUG, side: 0 } },
    ]);
    const rig = new Rig(column, Weapon.SWORD, 180, -400);
    for (let i = 0; i < 12; i += 1) {
      // Turn left from frame 2, before the arc reaches 3 o'clock.
      rig.tick(i >= 2 ? -1 : 0, i === 0 ? 1 : 0);
    }
    // The swing never cancelled: it landed on the side it ended up facing.
    expect(column.enemyDamage(1)).toBeGreaterThan(0);
    expect(rig.state.facing).toBe(-1);
  });

  it("reaches across the seam", () => {
    const column = plant([
      {
        index: 0,
        x: rowXFor(EnemyType.PUG, WORLD_W - 2, 36),
        y: rowYFor(EnemyType.PUG, -400),
        enemy: { type: EnemyType.PUG, side: 0 },
      },
    ]);
    const rig = new Rig(column, Weapon.SWORD, WORLD_W - 2, -400);
    for (let i = 0; i < 12; i += 1) rig.tick(0, i === 0 ? 1 : 0);
    expect(column.enemyDamage(0)).toBeGreaterThan(0);
  });
});

describe("the meditation barrier", () => {
  it("damages everything in the circle once per activation, not once a frame", () => {
    const column = plant([
      {
        index: 0,
        x: rowXFor(EnemyType.PUG, 180, 36),
        y: rowYFor(EnemyType.PUG, -400),
        enemy: { type: EnemyType.PUG, side: 0 },
      },
      {
        index: 1,
        x: rowXFor(EnemyType.PUG_HELMET, 180, -36),
        y: rowYFor(EnemyType.PUG_HELMET, -400),
        enemy: { type: EnemyType.PUG_HELMET, side: 0 },
      },
    ]);
    const rig = new Rig(column, Weapon.BARRIER, 180, -400);
    for (let i = 0; i < BARRIER_ACTIVE; i += 1) rig.tick(0, i === 0 ? 1 : 0);
    // Two enemies, 100 each, once each. Not 100 x 180 frames.
    expect(rig.state.damageDealt).toBe(200);
    expect(column.isEnemyDefeated(0)).toBe(true);
    expect(column.isEnemyDefeated(1)).toBe(true);
  });

  it("hits an enemy that comes inside after the activation frame", () => {
    // Why the pulse is checked every active frame rather than only the first.
    const column = plant([
      {
        index: 0,
        x: rowXFor(EnemyType.PUG, 180, 120),
        y: rowYFor(EnemyType.PUG, -400),
        enemy: { type: EnemyType.PUG, side: 0 },
      },
    ]);
    // Activate at a distance, then move the rig's own position in. Two rigs
    // over one column, because a Rig pins one place.
    const far = new Rig(column, Weapon.BARRIER, 180, -400);
    far.tick(0, 1);
    expect(column.enemyDamage(0)).toBe(0); // 120 px away: outside the circle

    const near = new Rig(column, Weapon.BARRIER, 280, -400);
    // Carry the activation over, as if the same climber had walked across.
    near.state.action = far.state.action;
    near.state.cooldown = far.state.cooldown;
    near.state.frame = far.state.frame;
    near.tick(0, 0);
    expect(column.enemyDamage(0)).toBe(100);
  });

  it("reaches across the seam", () => {
    const column = plant([
      {
        index: 0,
        x: rowXFor(EnemyType.PUG, WORLD_W - 10, 36),
        y: rowYFor(EnemyType.PUG, -400),
        enemy: { type: EnemyType.PUG, side: 0 },
      },
    ]);
    const rig = new Rig(column, Weapon.BARRIER, WORLD_W - 10, -400);
    rig.tick(0, 1);
    expect(column.enemyDamage(0)).toBe(100);
  });

  it("protects against a body the pulse has not killed", () => {
    // An enemy the climber is standing inside. Unprotected this is an instant
    // loss; with the barrier up the pulse kills it, so nothing is left to
    // touch - and the run continues.
    const rows: Planted[] = [
      {
        index: 0,
        x: rowXFor(EnemyType.PUG, 180, 0),
        y: rowYFor(EnemyType.PUG, -400),
        enemy: { type: EnemyType.PUG, side: 0 },
      },
    ];

    const bare = plant(rows);
    const victim = new Rig(bare, Weapon.NONE, 180, -400);
    victim.tick(0, 0);
    expect(victim.state.outcome).toBe("struck");

    const shielded = plant(rows);
    const monk = new Rig(shielded, Weapon.BARRIER, 180, -400);
    monk.tick(0, 1);
    expect(monk.state.outcome).toBe("climbing");
    expect(shielded.isEnemyDefeated(0)).toBe(true);
  });

  it("protects against a tentacle reaching in from outside the circle", () => {
    // **The case v1.1 missed.** 100 damage kills everything specified, so no
    // enemy survives inside the circle - which is why v1.1 argued protection
    // was redundant. But a Squid's tentacle is 62 px and the circle is 56, so
    // a squid standing outside the circle can still reach through it. Without
    // protection that is a death the barrier visibly should have stopped.
    const squid = bodyOf(EnemyType.SQUID);
    const playerX = 180;
    const playerY = -400;
    const rows: Planted[] = [
      {
        index: 0,
        // Body 66 px right of centre: outside the 56 px circle, inside the
        // tentacle's 62 px reach of the player's own box.
        x: playerX + 34,
        y: playerY + (squid.height >> 1) + 13 - (squid.height >> 1),
        enemy: { type: EnemyType.SQUID, side: 1 },
      },
    ];

    const firstStruck = (weapon: Weapon): number => {
      const column = plant(rows);
      const rig = new Rig(column, weapon, playerX, playerY);
      for (let i = 0; i < 300; i += 1) {
        rig.tick(0, i === 0 ? 1 : 0);
        if (rig.state.outcome === "struck") return i;
      }
      // Still climbing, and the squid is still alive: it was the protection.
      expect(column.isEnemyDefeated(0), "the squid should be outside the pulse").toBe(false);
      return -1;
    };

    const bare = firstStruck(Weapon.NONE);
    expect(bare, "an unprotected climber is struck by the tentacle").toBeGreaterThan(0);
    expect(firstStruck(Weapon.BARRIER), "a Monk is not").toBe(-1);
  });

  it("protects against a robot's glove, which the geometry alone cannot produce", () => {
    // **A Robot can never punch a Monk whose barrier is up**, and it is worth
    // writing down why rather than leaving it as a gap in the tests.
    //
    // The glove reaches ROBOT_REACH from the robot's own edge, so the
    // furthest a robot's body can be and still touch the player is
    // ROBOT_REACH + PLAYER_HALF_W = 42 px. The barrier's radius is 56. Any
    // robot that can reach the climber therefore has its body inside the
    // circle, takes 100 damage on the activation frame, and is dead before
    // the fist arrives.
    expect(ROBOT_REACH + PLAYER_HALF_W).toBeLessThan(BARRIER_RADIUS);

    // Which leaves the branch itself untested, so this contrives the one
    // state that reaches it: a robot the activation has already counted as
    // hit, so the pulse skips it and it lives to punch. Nothing in play
    // produces that - the hit would have killed it - and the test says so.
    const robot = bodyOf(EnemyType.ROBOT);
    const rows: Planted[] = [
      {
        index: 0,
        x: rowXFor(EnemyType.ROBOT, 180, 40),
        y: -400 + (robot.height >> 1),
        enemy: { type: EnemyType.ROBOT, side: 0 },
      },
    ];

    const column = plant(rows);
    const monk = new Rig(column, Weapon.BARRIER, 180, -400);
    // The activation about to begin starts on frame 0.
    column.markHitBy(0, 0);
    for (let i = 0; i < BARRIER_ACTIVE; i += 1) monk.tick(0, i === 0 ? 1 : 0);
    expect(column.isEnemyDefeated(0), "the pulse skipped it, as arranged").toBe(false);
    expect(column.robotArmed(0), "and it did wind up and punch").toBeDefined();
    expect(monk.state.outcome, "the glove did not end the run").toBe("climbing");

    // The same arrangement without the barrier: the punch lands.
    const bare = plant(rows);
    const victim = new Rig(bare, Weapon.NONE, 180, -400);
    let struck = false;
    for (let i = 0; i < 120 && !struck; i += 1) {
      victim.tick(0, 0);
      struck = victim.state.outcome === "struck";
    }
    expect(struck).toBe(true);
  });
});

describe("the balloon animal", () => {
  it("crafts for sixty frames, then releases one animal", () => {
    const column = plant([
      {
        index: 0,
        x: rowXFor(EnemyType.PUG, 180, 0),
        y: -460,
        enemy: { type: EnemyType.PUG, side: 0 },
      },
    ]);
    const rig = new Rig(column, Weapon.BALLOON, 180, -400);
    for (let i = 0; i < BALLOON_CRAFT; i += 1) {
      rig.tick(0, i === 0 ? 1 : 0);
      expect(rig.state.projectiles, `frame ${i}: still crafting`).toHaveLength(0);
    }
    rig.tick(0, 0);
    expect(rig.state.projectiles).toHaveLength(1);
  });

  it("picks its model by the formula, from the craft frame and the shot count", () => {
    const rig = new Rig(
      plant([{ index: 0, x: 0, y: 0, enemy: null }]),
      Weapon.BALLOON,
      180,
      -400,
    );
    rig.tick(0, 1); // craft begins on frame 0, and `shots` becomes 1
    for (let i = 0; i < BALLOON_CRAFT; i += 1) rig.tick(0, 0);
    const shot = rig.state.projectiles[0];
    expect(shot).toBeTruthy();
    expect(shot?.model).toBe(balloonModel(0, 1));
  });
});

describe("a robot defeated mid-punch", () => {
  it("loses its glove, and cannot land the blow", () => {
    const robot = bodyOf(EnemyType.ROBOT);
    const playerX = 180;
    const playerY = -400;
    // Close enough to arm the robot, which then winds up for 18 frames, and
    // far enough that a Flintlock ball does not arrive on the frame it was
    // fired. 40 was both until v1.4 made the Robot half again as wide: at
    // 42 px across, its near edge came inside one frame of flight, and the
    // robot was dead before the arming pass had seen it - which made this
    // test about a punch that never started rather than one withdrawn.
    const rows: Planted[] = [
      {
        index: 0,
        x: rowXFor(EnemyType.ROBOT, playerX, 56),
        y: playerY + (robot.height >> 1),
        enemy: { type: EnemyType.ROBOT, side: 0 },
      },
    ];

    // Unarmed, the punch lands - and not before the wind-up is over, which is
    // what makes it a hazard rather than an unavoidable hit.
    const bare = plant(rows);
    const victim = new Rig(bare, Weapon.NONE, playerX, playerY);
    let struckOn = -1;
    for (let i = 0; i < 120 && struckOn < 0; i += 1) {
      victim.tick(0, 0);
      if (victim.state.outcome === "struck") struckOn = i;
    }
    expect(struckOn).toBeGreaterThanOrEqual(ROBOT_WINDUP);
    expect(bare.robotArmed(0)).toBeDefined();

    // With a Flintlock, 5 damage against 3 hit points kills it on one shot,
    // mid-wind-up, and the blow never arrives.
    const column = plant(rows);
    const pirate = new Rig(column, Weapon.FLINTLOCK, playerX, playerY);
    for (let i = 0; i < 200; i += 1) pirate.tick(0, i === 0 ? 1 : 0);
    expect(column.isEnemyDefeated(0)).toBe(true);
    expect(pirate.state.outcome).toBe("climbing");
    // It had armed before it died, so this is the glove being withdrawn
    // rather than the punch never having started.
    expect(column.robotArmed(0)).toBeDefined();
  });
});

describe("firing does not break replay", () => {
  it("never draws from a PRNG stream: the column is identical with and without firing", () => {
    // Ground rule 4, as a test rather than a claim. The same seed, climbed by
    // the same autopilot, generates the same rows whether or not fire is held
    // - so a run where the player fired cannot have a different column from
    // one where they did not.
    const seed = seedOf("stream-alignment");
    const steer = autoTape(testSource(seed, { bands: TEST_BANDS_DENSE }), 1500);
    expect(steer.length).toBeGreaterThan(150);

    const rowsOf = (fire: 0 | 1): string[] => {
      const column = new Column(testSource(seed, { bands: TEST_BANDS_DENSE }));
      const state = createState(column, FACTION_OF[Weapon.BALLOON] as number);
      for (let i = 0; i < steer.length && state.outcome === "climbing"; i += 1) {
        if (!step(state, steer[i] as number, fire, column)) break;
      }
      const out: string[] = [];
      for (let index = 0; index <= column.topIndex; index += 1) {
        const row = column.rowAt(index);
        out.push(`${row.index},${row.x},${row.y},${row.type},${row.enemy?.type ?? -1}`);
      }
      return out;
    };

    const quiet = rowsOf(0);
    const loud = rowsOf(1);
    // The two runs do NOT climb equally far - firing clears enemies, so the
    // loud run usually gets further - and that is the point: what has to be
    // identical is every row they both reached. Comparing the full lists
    // would be asserting that firing changes nothing about the climb, which
    // would be a much stronger claim and a false one.
    expect(quiet.length).toBeGreaterThan(15);
    const common = Math.min(quiet.length, loud.length);
    expect(loud.slice(0, common)).toEqual(quiet.slice(0, common));
  });

  it("is stable under fuzz: random steering and random fire reproduce exactly", () => {
    const random = new TestRandom(20261103);
    let firedSomething = 0;
    for (let run = 0; run < 24; run += 1) {
      const seed = seedOf(`fuzz-fire-${run}`);
      // The autopilot for half of them, so some runs climb a long way, and
      // random steering for the rest, so some die early.
      const steer =
        run % 2 === 0
          ? autoTape(testSource(seed, { bands: TEST_BANDS_DENSE }), 900)
          : makeTape(random, 900);
      const fire = new Int8Array(steer.length);
      // Human-shaped firing: held for a while, released for a while.
      //
      // The flip reads a HIGH bit. The test LCG has a power-of-two modulus,
      // so its lowest bit has a period of two - `below(2)` alternates rather
      // than flipping a coin, and here it produced tapes that never fired at
      // all while looking random.
      let i = 0;
      while (i < fire.length) {
        const held = random.below(1000) < 600 ? 1 : 0;
        const hold = 1 + random.below(50);
        for (let k = 0; k < hold && i < fire.length; k += 1, i += 1) fire[i] = held;
      }
      const faction = 1 + (run % 6);

      const first = runTape(testSource(seed, { bands: TEST_BANDS_DENSE }), steer, fire, faction);
      const again = runTape(testSource(seed, { bands: TEST_BANDS_DENSE }), steer, fire, faction);
      expect(again, `run ${run}, faction ${faction}`).toEqual(first);
      expect(first.frames).toBeLessThanOrEqual(MAX_FRAMES);
      if (first.shots > 0) firedSomething += 1;
    }
    // The fuzz proves nothing if none of it fired.
    expect(firedSomething).toBeGreaterThan(12);
  });

  it("a tape with no fire track replays as a v1 tape does: nothing fired", () => {
    const seed = seedOf("v1-replay");
    const steer = makeTape(new TestRandom(7), 600);
    const withoutFire = runTape(testSource(seed, { bands: TEST_BANDS_DENSE }), steer);
    const withZeros = runTape(
      testSource(seed, { bands: TEST_BANDS_DENSE }),
      steer,
      new Int8Array(steer.length),
      0,
    );
    expect(withZeros).toEqual(withoutFire);
    expect(withoutFire.shots).toBe(0);
    expect(withoutFire.damageDealt).toBe(0);
  });

  it("every faction reproduces its own run, and no two factions produce the same one", () => {
    const seed = seedOf("faction-divergence");
    const steer = autoTape(testSource(seed, { bands: TEST_BANDS_DENSE }), 1500);
    const fire = new Int8Array(steer.length).fill(1);
    const hashes = new Map<number, number>();
    for (let faction = 0; faction <= 7; faction += 1) {
      const result = runTape(testSource(seed, { bands: TEST_BANDS_DENSE }), steer, fire, faction);
      const again = runTape(testSource(seed, { bands: TEST_BANDS_DENSE }), steer, fire, faction);
      expect(again.traceHash, `faction ${faction} is reproducible`).toBe(result.traceHash);
      hashes.set(faction, result.traceHash);
    }
    // Eight runs - no faction and the seven armed ones - and eight different
    // hashes: the weapon changes the climb, and that is exactly why the
    // faction is in the tape.
    expect(new Set(hashes.values()).size).toBe(8);
  });
});

// --- The Crossbow (4.5.6, v1.5, decision E) ----------------------------------

/** A rig carrying a weapon pickup in the weapon slot. */
const withSlot = (rig: Rig, pickup: PowerUp): Rig => {
  rig.state.weaponPickup = pickup;
  rig.state.weaponLeft = pickupDuration(pickup);
  rig.state.slotCooldown = 0;
  rig.state.slotAction = -1;
  return rig;
};

describe("the Crossbow", () => {
  it("fires on exactly the frames its 150-frame cooldown allows", () => {
    const rig = withSlot(
      new Rig(plant([{ index: 0, x: 0, y: 0, enemy: null }]), Weapon.NONE, 180, -400),
      PowerUp.CROSSBOW,
    );
    const stats = statsOf(Weapon.CROSSBOW);
    expect(stats.cooldown).toBe(150);
    expect(rig.hold(stats.cooldown * 2 + 1)).toEqual([0, 150, 300]);
  });

  it("deals its 12 damage to what it hits", () => {
    const type = EnemyType.PUG_HELMET; // 8 hit points, so one bolt is plenty
    const rig = withSlot(
      new Rig(
        plant([
          {
            index: 0,
            x: rowXFor(type, 180, 60),
            y: rowYFor(type, -400),
            enemy: { type, side: 0 },
          },
        ]),
        Weapon.NONE,
        180,
        -400,
      ),
      PowerUp.CROSSBOW,
    );
    rig.hold(20);
    expect(rig.state.damageDealt).toBe(statsOf(Weapon.CROSSBOW).damage);
    expect(rig.column.isEnemyDefeated(0), "and 12 kills everything specified").toBe(true);
  });

  it("pierces one enemy and stops in the second", () => {
    // Pierce 1 is the only thing in the game besides the Balloon Animal that
    // hits two enemies with one shot, and the only one that does it in a line.
    const type = EnemyType.PUG; // 5 hit points, so each dies to one bolt
    const rig = withSlot(
      new Rig(
        plant([
          {
            index: 0,
            x: rowXFor(type, 180, 60),
            y: rowYFor(type, -400),
            enemy: { type, side: 0 },
          },
          {
            index: 1,
            x: rowXFor(type, 180, 120),
            y: rowYFor(type, -400),
            enemy: { type, side: 0 },
          },
          {
            index: 2,
            x: rowXFor(type, 180, 180),
            y: rowYFor(type, -400),
            enemy: { type, side: 0 },
          },
        ]),
        Weapon.NONE,
        180,
        -400,
      ),
      PowerUp.CROSSBOW,
    );
    rig.hold(40);
    expect(rig.column.isEnemyDefeated(0), "the first").toBe(true);
    expect(rig.column.isEnemyDefeated(1), "and the second").toBe(true);
    expect(rig.column.isEnemyDefeated(2), "but not a third: pierce is 1").toBe(false);
  });

  it("displaces the faction weapon, so a Monk holding one has no Barrier", () => {
    // 4.5.6, which is 4.5.5's rule applied to a second weapon. The Barrier is
    // the faction weapon's action, so taking a Crossbow ends an activation
    // that is already up.
    const type = EnemyType.PUG;
    const column = plant([
      { index: 0, x: rowXFor(type, 180, 30), y: rowYFor(type, -400), enemy: { type, side: 0 } },
    ]);
    const rig = new Rig(column, Weapon.BARRIER, 180, -400);
    rig.tick(0, 1);
    expect(barrierProtects(rig.state), "the Barrier is up").toBe(true);

    withSlot(rig, PowerUp.CROSSBOW);
    rig.state.action = -1; // what `takePickup` does on collection
    expect(barrierProtects(rig.state), "and gone the moment a Crossbow arrives").toBe(false);
    expect(activeWeapon(rig.state)).toBe(Weapon.CROSSBOW);
  });

  it("leaves the faction weapon's cooldown counting underneath it", () => {
    // 4.5.5's rule, which 4.5.6 inherits: the faction weapon is ready again
    // the moment the pickup expires rather than a cooldown later.
    const rig = new Rig(plant([{ index: 0, x: 0, y: 0, enemy: null }]), Weapon.FLINTLOCK, 180, -400);
    rig.tick(0, 1); // the Flintlock fires, 180 frames of cooldown
    expect(rig.state.cooldown).toBeGreaterThan(0);
    withSlot(rig, PowerUp.CROSSBOW);
    for (let i = 0; i < 200; i += 1) rig.tick(0, 0);
    expect(rig.state.cooldown, "it counted all the way down").toBe(0);
  });

  it("leaves after 3,600 frames, and the faction weapon returns", () => {
    const rig = withSlot(
      new Rig(plant([{ index: 0, x: 0, y: 0, enemy: null }]), Weapon.NINJA_STARS, 180, -400),
      PowerUp.CROSSBOW,
    );
    expect(CROSSBOW_FRAMES).toBe(3600);
    for (let i = 0; i < CROSSBOW_FRAMES - 1; i += 1) rig.tick(0, 0);
    expect(rig.state.weaponPickup, "still held on the last frame").toBe(PowerUp.CROSSBOW);
    rig.tick(0, 0);
    expect(rig.state.weaponPickup, "and gone on the next").toBe(PowerUp.NONE);
    expect(activeWeapon(rig.state)).toBe(Weapon.NINJA_STARS);
    expect(rig.state.slotCooldown, "the slot is cleared with it").toBe(0);
    expect(rig.state.slotAction).toBe(-1);
  });
});

// --- The Tiny Witch (4.5.7, v1.5, decision F) --------------------------------

describe("the Tiny Witch", () => {
  /** An enemy level with the climber, `dx` away. */
  const beside = (dx: number, type: EnemyType = EnemyType.PUG): Column =>
    plant([
      { index: 0, x: rowXFor(type, 180, dx), y: rowYFor(type, -400), enemy: { type, side: 0 } },
    ]);

  /** Runs with **fire off** for `frames`, reporting the frames she fired on. */
  const coast = (rig: Rig, frames: number): number[] => {
    const shotOn: number[] = [];
    for (let i = 0; i < frames; i += 1) {
      const before = rig.state.shots;
      rig.tick(0, 0);
      if (rig.state.shots !== before) shotOn.push(i);
    }
    return shotOn;
  };

  it("fires with no input at all, every 24 frames", () => {
    // The first use of 4.7.4's `auto` column, which has been in the table
    // since v1.1 and implemented nowhere. Fire is **off** for every frame.
    const rig = withSlot(new Rig(beside(60), Weapon.NONE, 180, -400), PowerUp.TINY_WITCH);
    expect(statsOf(Weapon.TINY_WITCH).auto, "she is the only `auto` weapon").toBe(true);
    expect(statsOf(Weapon.TINY_WITCH).cooldown).toBe(24);
    // A Pug at 5 hit points takes 5 of her 1-damage shots, so it is alive for
    // the first four intervals and the fifth shot kills it.
    expect(coast(rig, 73)).toEqual([0, 24, 48, 72]);
  });

  it("is the only weapon in the table with `auto` set", () => {
    for (const weapon of [...ARMED, Weapon.RAY_GUN, Weapon.CROSSBOW]) {
      expect(statsOf(weapon).auto, `weapon ${weapon}`).toBe(false);
    }
  });

  it("fires nothing with no enemy in view, rather than straight up", () => {
    // Her one departure from 4.7.1 (4.5.7): a weapon the player chose to fire
    // into empty space costs a cooldown they chose to spend, but a companion
    // firing at nothing for sixty seconds is noise.
    const rig = withSlot(
      new Rig(plant([{ index: 0, x: 0, y: 0, enemy: null }]), Weapon.NONE, 180, -400),
      PowerUp.TINY_WITCH,
    );
    expect(coast(rig, 120), "not one shot").toEqual([]);
    expect(rig.state.projectiles).toHaveLength(0);
    // And the cooldown is not spent waiting, so she fires on the first frame
    // an enemy appears rather than up to 24 frames later.
    expect(rig.state.slotCooldown).toBe(0);
  });

  it("fires on the first frame an enemy comes into view", () => {
    // The consequence of not spending a cooldown on an empty sky.
    const type = EnemyType.PUG;
    const column = plant([
      { index: 0, x: rowXFor(type, 180, 60), y: rowYFor(type, -400), enemy: { type, side: 0 } },
    ]);
    const rig = withSlot(new Rig(column, Weapon.NONE, 180, -400), PowerUp.TINY_WITCH);
    // Out of view: the camera is centred on the climber, so a defeated enemy
    // is the simplest way to have nothing to aim at.
    column.damageEnemy(0, 99, bodyOf(type).hitPoints, 0, type);
    expect(coast(rig, 30), "nothing to aim at").toEqual([]);
    // A fresh column with the same enemy alive fires at once.
    const alive = withSlot(new Rig(beside(60), Weapon.NONE, 180, -400), PowerUp.TINY_WITCH);
    expect(coast(alive, 1)).toEqual([0]);
  });

  it("waits when the projectile cap is full, spending no cooldown", () => {
    // 4.5.7: her shots share `MAX_PROJECTILES`, and she is the first weapon
    // that can actually reach it. "She waits" is `beginAction`'s existing
    // rule - the shot does not happen and the cooldown is not spent - so she
    // fires on the first frame a slot frees rather than 24 frames later.
    const rig = withSlot(new Rig(beside(60), Weapon.NONE, 180, -400), PowerUp.TINY_WITCH);
    const stats = statsOf(Weapon.TINY_WITCH);
    for (let i = 0; i < MAX_PROJECTILES; i += 1) {
      rig.state.projectiles.push({
        x: toFx(180),
        y: toFx(-400),
        vx: 0,
        vy: 0,
        kind: Weapon.TINY_WITCH,
        model: 0,
        damage: stats.damage,
        pierce: 0,
        born: rig.state.frame,
        anchorX: toFx(180),
        anchorY: toFx(-400),
      });
    }
    const before = rig.state.shots;
    rig.tick(0, 0);
    expect(rig.state.shots, "the shot did not happen").toBe(before);
    expect(rig.state.slotCooldown, "and the cooldown was not spent").toBe(0);

    // Clear the deck and she fires on the very next frame.
    rig.state.projectiles.length = 0;
    rig.tick(0, 0);
    expect(rig.state.shots, "she fires the moment a slot frees").toBe(before + 1);
  });

  it("alone never has more than two shots in the air (v1.6, decision C)", () => {
    // **The measurement decision C asks for**, in a unit test rather than a
    // solver run. The cap went from 8 to 12 so that her shots cannot crowd
    // out the player's own weapon, and the number worth knowing is how much
    // of the deck she can hold at once.
    //
    // The answer is two, and the arithmetic says why: a shot of hers travels
    // at 9 px a frame and is removed when it reaches an enemy, a side edge
    // of the screen or the top or bottom of the view - and the furthest any
    // of those can be from the climber is about 350 px, which is under 40
    // frames. She fires every 24. So a third shot is never in the air before
    // the first has gone, whatever is on screen.
    //
    // Each configuration plants a deep stack of enemies so that she always
    // has a target: a witch who ran out of enemies would stop firing and
    // measure nothing. The mixed ones put two groups in different places, so
    // that as the near group dies her aim switches and shots already in
    // flight lose their target and fly on to an edge.
    const stack = (offsets: readonly [number, number][], count: number): Column =>
      plant(
        Array.from({ length: count }, (_unused, i) => {
          const [dx, dy] = offsets[i % offsets.length] as [number, number];
          return {
            index: i,
            x: rowXFor(EnemyType.PUG, 180, dx),
            y: rowYFor(EnemyType.PUG, -400 + dy),
            enemy: { type: EnemyType.PUG, side: 0 as 0 | 1 },
          };
        }),
      );

    const configurations: readonly (readonly [number, number][])[] = [
      [[90, 0]], // level with the climber, clear of their box
      [[-170, -300]], // the furthest corner of the view she can be aimed at
      [[170, 300]],
      [[-170, 0]],
      [[0, -300]],
      [[-60, 0], [170, 300]], // mixed: her aim switches as the near group dies
      [[60, 0], [-170, -300]],
    ];

    let peak = 0;
    for (const offsets of configurations) {
      const rig = withSlot(
        new Rig(stack(offsets, 60), Weapon.NONE, 180, -400),
        PowerUp.TINY_WITCH,
      );
      for (let frame = 0; frame < 600; frame += 1) {
        // Fire **off** throughout, and no faction weapon: this is her alone.
        rig.tick(0, 0);
        peak = Math.max(peak, rig.state.projectiles.length);
      }
      expect(rig.state.shots, "she fired throughout").toBeGreaterThan(20);
    }

    expect(peak, "the most shots the Tiny Witch alone ever has in the air").toBe(2);
    // Which is the whole point of the new cap: ten of the twelve are left
    // for the player's own weapon, and no faction weapon can use ten.
    expect(MAX_PROJECTILES).toBe(12);
    expect(MAX_PROJECTILES - peak).toBeGreaterThanOrEqual(10);
  });

  it("does not displace the faction weapon: a Monk keeps his Barrier", () => {
    // The whole difference between her and the other two weapon pickups
    // (4.5.7): she fights alongside rather than instead.
    const rig = withSlot(new Rig(beside(30), Weapon.BARRIER, 180, -400), PowerUp.TINY_WITCH);
    expect(activeWeapon(rig.state), "the fire button still fires the Barrier").toBe(
      Weapon.BARRIER,
    );
    expect(autoWeapon(rig.state)).toBe(Weapon.TINY_WITCH);
    rig.tick(0, 1);
    expect(barrierProtects(rig.state), "and it activates normally").toBe(true);
  });

  it("fires beside the climber, on the side away from the facing", () => {
    // She is a companion with a position of her own, and her shots leave from
    // it. Facing right, she hovers to the left; the shot's anchor is where
    // she is rather than where the climber is.
    const rig = withSlot(new Rig(beside(60), Weapon.NONE, 180, -400), PowerUp.TINY_WITCH);
    rig.state.facing = 1;
    rig.tick(0, 0);
    const shot = rig.state.projectiles[0];
    expect(shot, "she fired").toBeDefined();
    // Against her own position rather than a literal: the rig plants the
    // climber at a stated y and `step` applies this frame's gravity before
    // the weapon stage, so the climber is a fraction of a pixel below where
    // the rig put them. What matters is that the shot leaves from HER.
    expect((shot as Projectile).anchorX, "20 px to the left").toBe(witchX(rig.state));
    expect((shot as Projectile).anchorY, "and 24 px up").toBe(witchY(rig.state));
    expect(witchX(rig.state)).toBe(rig.state.x - toFx(WITCH_OFFSET_X));
    expect(witchY(rig.state)).toBe(rig.state.y - toFx(WITCH_OFFSET_Y));
    expect(witchX(rig.state), "and that is not the climber's own x").not.toBe(rig.state.x);

    // Facing left, she swaps sides.
    rig.state.projectiles.length = 0;
    rig.state.facing = -1;
    rig.state.slotCooldown = 0;
    rig.state.slotAction = -1;
    rig.tick(0, 0);
    expect((rig.state.projectiles[0] as Projectile).anchorX).toBe(
      rig.state.x + toFx(WITCH_OFFSET_X),
    );
  });

  it("wraps with the seam", () => {
    const rig = withSlot(new Rig(beside(60), Weapon.NONE, 180, -400), PowerUp.TINY_WITCH);
    rig.state.facing = -1;
    rig.state.x = toFx(WORLD_W - 5);
    // 20 px to the right of x 355 is 375, which wraps to 15.
    expect(witchX(rig.state)).toBe(toFx(WITCH_OFFSET_X - 5));
    rig.state.facing = 1;
    rig.state.x = toFx(5);
    expect(witchX(rig.state)).toBe(toFx(WORLD_W + 5 - WITCH_OFFSET_X));
  });

  it("holds no position at all when she is not held", () => {
    // Zero rather than a position derived from a companion who is not there,
    // so a run without one folds nothing about her into the trace hash.
    const rig = new Rig(plant([{ index: 0, x: 0, y: 0, enemy: null }]), Weapon.NONE, 180, -400);
    expect(witchHovering(rig.state)).toBe(false);
    expect(witchX(rig.state)).toBe(0);
    expect(witchY(rig.state)).toBe(0);
  });

  it("cannot be hit: an enemy standing where she hovers touches nothing", () => {
    // She has no collision box, which is the point of a companion - giving
    // her one would make her a second thing to protect. An enemy placed at
    // her exact position is simply an enemy near the player, and the player's
    // own box is what decides whether they were struck.
    const type = EnemyType.PUG;
    // Her station is 20 px left and 24 px up from the climber's centre. A
    // body centred there is clear of the climber's own 28 x 36 box only
    // vertically, so the enemy is put a long way above and the test is that
    // the run carries on.
    const column = plant([
      {
        index: 0,
        x: rowXFor(type, 180 - WITCH_OFFSET_X, 0),
        y: rowYFor(type, -400 - 200),
        enemy: { type, side: 0 },
      },
    ]);
    const rig = withSlot(new Rig(column, Weapon.NONE, 180, -400), PowerUp.TINY_WITCH);
    coast(rig, 60);
    expect(rig.state.outcome, "the run carries on").toBe("climbing");
    // And she did shoot at it, so it really was in view.
    expect(rig.state.damageDealt).toBeGreaterThan(0);
  });

  it("keeps firing through a Halo revive hold", () => {
    // Decision K freezes the player and not the world, and she is part of the
    // world rather than part of the player's input (4.5.7). A companion that
    // went still for two seconds while the player was defenceless would be a
    // companion that stopped working exactly when it was needed.
    const rig = withSlot(new Rig(beside(60, EnemyType.ROBOT), Weapon.NONE, 180, -400), PowerUp.TINY_WITCH);
    rig.state.reviveLeft = HALO_REVIVE_FRAMES;
    const before = rig.state.shots;
    // The Robot has 20 hit points, so it survives the whole hold and she has
    // something to aim at for all of it.
    for (let i = 0; i < 50; i += 1) rig.tick(0, 0);
    expect(rig.state.reviveLeft, "the hold is still running").toBeGreaterThan(0);
    expect(rig.state.shots, "and she fired through it").toBeGreaterThan(before);
    expect(rig.state.damageDealt).toBeGreaterThan(0);
  });

  it("leaves after 3,600 frames, on the frame her clock runs out", () => {
    const rig = withSlot(
      new Rig(plant([{ index: 0, x: 0, y: 0, enemy: null }]), Weapon.NINJA_STARS, 180, -400),
      PowerUp.TINY_WITCH,
    );
    expect(TINY_WITCH_FRAMES).toBe(3600);
    for (let i = 0; i < TINY_WITCH_FRAMES - 1; i += 1) rig.tick(0, 0);
    expect(witchHovering(rig.state), "still there on the last frame").toBe(true);
    rig.tick(0, 0);
    expect(witchHovering(rig.state), "and gone on the next").toBe(false);
    expect(witchX(rig.state)).toBe(0);
    // The faction weapon was never displaced, so nothing returns to it.
    expect(activeWeapon(rig.state)).toBe(Weapon.NINJA_STARS);
  });

  it("reads no input: the same frames with fire held and fire off", () => {
    // Ground rule 4 as a test. Her firing is a pure function of the state,
    // so a run that held the button and one that did not must put her shots
    // on the same frames - which is also why the fire stream did not change.
    const witchShots = (fire: 0 | 1): { on: number[]; outcome: string } => {
      const rig = withSlot(new Rig(beside(60), Weapon.NONE, 180, -400), PowerUp.TINY_WITCH);
      const on: number[] = [];
      for (let i = 0; i < 100; i += 1) {
        const before = rig.state.shots;
        rig.tick(0, fire);
        if (rig.state.shots !== before) on.push(i);
      }
      return { on, outcome: rig.state.outcome };
    };
    // Weapon.NONE, so the fire button has nothing of its own to fire and
    // every shot counted is hers.
    const held = witchShots(1);
    const quiet = witchShots(0);
    expect(held.on).toEqual(quiet.on);
    expect(quiet.outcome, "the climb was not cut short").toBe("climbing");
    expect(quiet.on).toEqual([0, 24, 48, 72, 96]);
  });
});
