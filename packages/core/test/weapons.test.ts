/**
 * Weapon tables, aiming and the geometry they rest on (amendment 4.7).
 *
 * These are the parts with no state: the numbers from the amendment, the arc
 * table, the integer square root, the balloon formula, and the two swept
 * tests. `combat.test.ts` drives the weapons through actual frames.
 */
import { describe, expect, it } from "vitest";
import { MAX_VX_FX, PLAYER_HALF_W, WORLD_H } from "../src/constants.js";
import { ENEMY_BODIES, EnemyType, bodyOf } from "../src/enemies.js";
import { SCALE } from "../src/fixed.js";
import { type BoxFx, circleHitsBox, segmentHitsBox } from "../src/geometry.js";
import {
  BALLOON_COOLDOWN,
  BARRIER_CYCLE,
  BALLOON_CRAFT,
  BALLOON_DOG_SPEED_FX,
  BARRIER_ACTIVE,
  BARRIER_RADIUS,
  BalloonModel,
  MAX_PROJECTILES,
  MUZZLE_FRAMES,
  SWORD_ARC,
  SWORD_REACH,
  SWORD_SWING,
  WEAPON_FOR_FACTION,
  WEAPON_FOR_PICKUP,
  Weapon,
  actionFrames,
  aimAt,
  aimUp,
  balloonModel,
  isqrt,
  speedFxOf,
  statsOf,
  weaponOf,
} from "../src/weapons.js";

describe("the weapon table", () => {
  it("is amendment 4.7.4's numbers", () => {
    // Damage and cooldown are GIVEN by the amendment; speeds are proposals.
    // Listing them here means a change to one is a change to a test, which is
    // the point: these are the balance of the game.
    expect(statsOf(Weapon.NINJA_STARS)).toMatchObject({ damage: 1, cooldown: 20, speed: 10, pierce: 0 });
    expect(statsOf(Weapon.FLINTLOCK)).toMatchObject({ damage: 5, cooldown: 180, speed: 16, pierce: 0 });
    // The Barrier's 600 became 300 in amendment 4 v1.4 (decision C), which
    // is the one number in this table the owner has retuned: the window is
    // unchanged at 180, so the Monk is now immune 60% of the time rather
    // than 30%.
    expect(statsOf(Weapon.BARRIER)).toMatchObject({ damage: 100, cooldown: 300 });
    expect(statsOf(Weapon.BARRIER).cooldown).toBe(BARRIER_CYCLE);
    expect(statsOf(Weapon.SWORD)).toMatchObject({ damage: 10, cooldown: 180 });
    expect(statsOf(Weapon.AGENT_PISTOL)).toMatchObject({ damage: 3, cooldown: 60, speed: 12, pierce: 0 });
    expect(statsOf(Weapon.BALLOON)).toMatchObject({ damage: 8, speed: 6, pierce: 1 });
    // The Balloon's cooldown is the whole cycle: 60 crafting, then 240.
    expect(statsOf(Weapon.BALLOON).cooldown).toBe(BALLOON_CRAFT + BALLOON_COOLDOWN);
    expect(BALLOON_CRAFT).toBe(60);
    expect(BALLOON_COOLDOWN).toBe(240);
    // The Baguette (v1.9, decision B). Every number is GIVEN, which is a
    // first for a faction weapon - the six before it carry proposed speeds.
    expect(statsOf(Weapon.BAGUETTE)).toEqual({
      damage: 4,
      cooldown: 45,
      speed: 11,
      pierce: 0,
      projectile: true,
      auto: false,
    });
  });

  it("gives every faction exactly one weapon, and faction 0 none", () => {
    expect(WEAPON_FOR_FACTION[0]).toBe(Weapon.NONE);
    const armed = WEAPON_FOR_FACTION.slice(1);
    expect(armed).toEqual([
      Weapon.NINJA_STARS,
      Weapon.FLINTLOCK,
      Weapon.BARRIER,
      Weapon.SWORD,
      Weapon.AGENT_PISTOL,
      Weapon.BALLOON,
      // Milly, the seventh (v1.9, decision A).
      Weapon.BAGUETTE,
      // Lofi, the eighth (amendment 6, decision A). A guest faction, and
      // still a row here like any other: nothing in core knows or cares
      // which collaboration a faction came from.
      Weapon.SNOWBALL,
    ]);
    // Eight factions, eight different weapons, none of them NONE. The
    // Snowball is the Ninja Stars' twin in every number and is **not** the
    // same weapon, which is what keeps this count honest.
    expect(new Set(armed).size).toBe(8);
    expect(armed).not.toContain(Weapon.NONE);
  });

  it("makes the Snowball the Ninja Stars' exact twin (amendment 6, decision B)", () => {
    // The whole of "same throw, same numbers, same behaviour": one assertion
    // over the two rows rather than a second copy of the four numbers, so a
    // change to either row that is not made to both fails here.
    expect(statsOf(Weapon.SNOWBALL)).toEqual(statsOf(Weapon.NINJA_STARS));
    // And they are still two weapons, because the art, the sound and the
    // hand they are held in are not the same.
    expect(Weapon.SNOWBALL).not.toBe(Weapon.NINJA_STARS);
    // Reached through the faction, the way the Ninja Frog reaches his.
    expect(weaponOf(8)).toBe(Weapon.SNOWBALL);
    expect(weaponOf(1)).toBe(Weapon.NINJA_STARS);
    // Never a pickup: there is no snowball on a rung.
    expect(WEAPON_FOR_PICKUP).not.toContain(Weapon.SNOWBALL);
  });

  it("keeps the weapon id and the faction id from being the same thing", () => {
    // The ids line up with the faction ids for the first six and the
    // Baguette's does NOT: it is weapon 10, because the three pickups took
    // 7, 8 and 9 before a seventh faction existed. A weapon derived from a
    // faction id by arithmetic would be right for six factions and wrong for
    // the seventh, which is why the table is the mapping.
    expect(weaponOf(7)).toBe(Weapon.BAGUETTE);
    expect(Weapon.BAGUETTE).toBe(10);
    expect(Weapon.BAGUETTE).not.toBe(7);
    // Beyond the table there is nothing, rather than a wrap or a throw.
    expect(weaponOf(WEAPON_FOR_FACTION.length)).toBe(Weapon.NONE);
    expect(weaponOf(0)).toBe(Weapon.NONE);
    // The three weapon pickups keep the ids they already had, so no tape and
    // no fixture recorded before v1.9 means anything different.
    expect(Weapon.RAY_GUN).toBe(7);
    expect(Weapon.CROSSBOW).toBe(8);
    expect(Weapon.TINY_WITCH).toBe(9);
  });

  it("kills each enemy in the number of baguettes the amendment states", () => {
    // 4 damage against 4.6's hit points: the Robot (3) and the Squid (2) go
    // down to one throw, the Pug (5) and the Pug with Helmet (8) to two.
    const damage = statsOf(Weapon.BAGUETTE).damage;
    const throws = (type: EnemyType): number => Math.ceil(bodyOf(type).hitPoints / damage);
    expect(throws(EnemyType.ROBOT)).toBe(1);
    expect(throws(EnemyType.SQUID)).toBe(1);
    expect(throws(EnemyType.PUG)).toBe(2);
    expect(throws(EnemyType.PUG_HELMET)).toBe(2);
  });

  it("has an action length for every weapon", () => {
    expect(actionFrames(Weapon.BARRIER)).toBe(BARRIER_ACTIVE);
    expect(actionFrames(Weapon.SWORD)).toBe(SWORD_SWING);
    expect(actionFrames(Weapon.BALLOON)).toBe(BALLOON_CRAFT);
    expect(actionFrames(Weapon.NINJA_STARS)).toBe(MUZZLE_FRAMES);
    expect(actionFrames(Weapon.NONE)).toBe(0);
  });

  it("uses the amendment's reaches, which v1.2 confirmed", () => {
    expect(SWORD_REACH).toBe(42);
    expect(SWORD_REACH).toBe(PLAYER_HALF_W * 2 * 3 / 2); // 1.5 x player width
    expect(SWORD_SWING).toBe(12);
    expect(BARRIER_RADIUS).toBe(56);
    expect(BARRIER_RADIUS).toBe(PLAYER_HALF_W * 2 * 2); // 2 x player width
    expect(BARRIER_ACTIVE).toBe(180);
    expect(BALLOON_DOG_SPEED_FX).toBe(MAX_VX_FX * 2);
  });
});

describe("the sword's arc table", () => {
  it("is exactly the amendment's formula, every entry", () => {
    // Thirteen hand-copied pairs is thirteen chances at a typo, and a wrong
    // one would be a hitbox in the wrong place rather than a crash. The
    // formula is checked here, in a test, and never in the core.
    expect(SWORD_ARC).toHaveLength(SWORD_SWING + 1);
    for (const [i, point] of SWORD_ARC.entries()) {
      // `+ 0` normalises the negative zero Math.round hands back at i = 6,
      // where cos(pi/2) is 6e-17 rather than 0. The table has a plain 0, and
      // -0 is a thing about floating point rather than about the arc.
      const dx = Math.round(SWORD_REACH * Math.sin((Math.PI * i) / SWORD_SWING)) + 0;
      const dy = -Math.round(SWORD_REACH * Math.cos((Math.PI * i) / SWORD_SWING)) + 0;
      expect(point, `SWORD_ARC[${i}]`).toEqual([dx, dy]);
    }
  });

  it("sweeps 12 o'clock to 6 o'clock down the facing side", () => {
    expect(SWORD_ARC[0]).toEqual([0, -SWORD_REACH]); // straight up
    expect(SWORD_ARC[SWORD_SWING / 2]).toEqual([SWORD_REACH, 0]); // 3 o'clock
    expect(SWORD_ARC[SWORD_SWING]).toEqual([0, SWORD_REACH]); // straight down
    // Never behind the player: the arc is a half circle through the front.
    for (const [dx] of SWORD_ARC) expect(dx).toBeGreaterThanOrEqual(0);
    // Every point is at the reach radius, to the nearest pixel.
    for (const [dx, dy] of SWORD_ARC) {
      const radius = Math.sqrt(dx * dx + dy * dy);
      expect(Math.abs(radius - SWORD_REACH)).toBeLessThan(1);
    }
  });
});

describe("the integer square root", () => {
  it("is exactly floor(sqrt(n)) over the range aiming produces", () => {
    // Aiming squares a separation of at most a few hundred pixels, so the
    // largest input is about 540,000. Checked exhaustively at the bottom,
    // where the bit-by-bit loop is most likely to be wrong, and on every
    // perfect square and its neighbours above that.
    for (let n = 0; n <= 20_000; n += 1) {
      expect(isqrt(n), `isqrt(${n})`).toBe(Math.floor(Math.sqrt(n)));
    }
    for (let root = 1; root <= 1200; root += 1) {
      const square = root * root;
      expect(isqrt(square - 1)).toBe(root - 1);
      expect(isqrt(square)).toBe(root);
      expect(isqrt(square + 1)).toBe(root);
    }
    expect(isqrt(-5)).toBe(0);
    expect(isqrt(0)).toBe(0);
  });
});

describe("aiming", () => {
  it("fires straight up with nothing to aim at, and at a target on the centre", () => {
    expect(aimUp(10 * SCALE)).toEqual({ vx: 0, vy: -10 * SCALE });
    // A target exactly on the player's centre has no direction, so up.
    expect(aimAt(0, 0, 10 * SCALE)).toEqual({ vx: 0, vy: -10 * SCALE });
  });

  it("holds the speed within a pixel a frame, in every direction", () => {
    const speed = 12;
    for (let dx = -200; dx <= 200; dx += 7) {
      for (let dy = -300; dy <= 300; dy += 11) {
        if (dx === 0 && dy === 0) continue;
        const { vx, vy } = aimAt(dx, dy, speed * SCALE);
        const magnitude = Math.sqrt(vx * vx + vy * vy) / SCALE;
        expect(Math.abs(magnitude - speed), `(${dx},${dy})`).toBeLessThan(1);
        // And it points the right way: the sign of each component matches.
        if (dx !== 0) expect(Math.sign(vx)).toBe(Math.sign(dx));
        if (dy !== 0) expect(Math.sign(vy)).toBe(Math.sign(dy));
      }
    }
  });

  it("is the same arithmetic on every engine, because it is all integers", () => {
    // The whole reason for the integer square root rather than a unit table:
    // no floating point anywhere, so no engine can round differently.
    for (let dx = -40; dx <= 40; dx += 1) {
      const { vx, vy } = aimAt(dx, 17, 10 * SCALE);
      expect(Number.isInteger(vx)).toBe(true);
      expect(Number.isInteger(vy)).toBe(true);
    }
    expect(speedFxOf(Weapon.NINJA_STARS)).toBe(10 * SCALE);
  });
});

describe("the balloon model formula", () => {
  it("is amendment 4.7.7's mix, exactly", () => {
    for (const frame of [0, 1, 59, 60, 600, 12345]) {
      for (const shots of [0, 1, 2, 7, 100]) {
        const expected =
          (((Math.imul(frame, 2654435761) ^ Math.imul(shots, 40503)) >>> 0) % 3) as BalloonModel;
        expect(balloonModel(frame, shots), `frame ${frame}, shots ${shots}`).toBe(expected);
      }
    }
  });

  it("does not give consecutive frames consecutive models", () => {
    // Which is the reason 40503 is xor-ed in at all: without it, the frame
    // alone would walk the three models in order.
    const runs = Array.from({ length: 30 }, (_, i) => balloonModel(i, 0));
    let ascending = 0;
    for (let i = 1; i < runs.length; i += 1) {
      if (runs[i] === ((runs[i - 1] as number) + 1) % 3) ascending += 1;
    }
    expect(ascending).toBeLessThan(runs.length - 2);
  });

  it("produces all three models", () => {
    const seen = new Set<number>();
    for (let frame = 0; frame < 200; frame += 1) seen.add(balloonModel(frame, frame % 5));
    expect(seen).toEqual(new Set([BalloonModel.BIRD, BalloonModel.DOG, BalloonModel.GIRAFFE]));
  });
});

// --- The geometry the reaches rest on ---------------------------------------

const box = (left: number, top: number, width: number, height: number): BoxFx => ({
  left: left * SCALE,
  top: top * SCALE,
  right: (left + width) * SCALE,
  bottom: (top + height) * SCALE,
});

describe("the swept segment test", () => {
  const target = box(100, 100, 26, 22);

  it("finds a segment that starts, ends or passes through the box", () => {
    expect(segmentHitsBox(110 * SCALE, 110 * SCALE, 110 * SCALE, 110 * SCALE, target)).toBe(true);
    expect(segmentHitsBox(0, 110 * SCALE, 110 * SCALE, 110 * SCALE, target)).toBe(true);
    expect(segmentHitsBox(110 * SCALE, 110 * SCALE, 300 * SCALE, 110 * SCALE, target)).toBe(true);
    // Straight through, both ends outside: the case a point sample misses.
    expect(segmentHitsBox(0, 110 * SCALE, 300 * SCALE, 110 * SCALE, target)).toBe(true);
  });

  it("misses a segment that passes beside, before or after the box", () => {
    expect(segmentHitsBox(0, 10 * SCALE, 300 * SCALE, 10 * SCALE, target)).toBe(false);
    expect(segmentHitsBox(0, 110 * SCALE, 50 * SCALE, 110 * SCALE, target)).toBe(false);
    expect(segmentHitsBox(200 * SCALE, 110 * SCALE, 300 * SCALE, 110 * SCALE, target)).toBe(false);
    // Along the box's own line but short of it, which the slab method gets
    // wrong if the segment's own bounds are not checked.
    expect(segmentHitsBox(0, 100 * SCALE, 99 * SCALE, 100 * SCALE, target)).toBe(false);
  });

  it("catches a corner both endpoints miss", () => {
    // The case that makes a swept test necessary rather than two samples: a
    // short diagonal that clips a corner with neither end inside.
    const corner = box(0, 0, 26, 22);
    const from = { x: -5 * SCALE, y: 10 * SCALE };
    const to = { x: 11 * SCALE, y: -6 * SCALE };
    const inside = (x: number, y: number): boolean =>
      x >= corner.left && x <= corner.right && y >= corner.top && y <= corner.bottom;
    expect(inside(from.x, from.y)).toBe(false);
    expect(inside(to.x, to.y)).toBe(false);
    expect(segmentHitsBox(from.x, from.y, to.x, to.y, corner)).toBe(true);
  });

  it("cannot be tunnelled at full projectile speed, at any sub-pixel offset", () => {
    // The acceptance criterion. The fastest projectile is the Flintlock at
    // 16 px a frame; the smallest enemy is a Pug at 26 x 22. A point sampled
    // once a frame would pass clean through it, which is the bug this test
    // exists to make impossible.
    const smallest = ENEMY_BODIES.reduce((least, body) =>
      body.width * body.height < least.width * least.height ? body : least,
    );
    expect(smallest).toEqual(bodyOf(EnemyType.PUG));
    const pug = box(100, 100, smallest.width, smallest.height);
    const speed = 16 * SCALE;
    expect(speed / SCALE).toBeGreaterThan(0);

    // Straight down through the body, starting above it, one sub-pixel step
    // at a time across a whole pixel of horizontal offset.
    for (let offset = 0; offset < SCALE; offset += 1) {
      const x = 110 * SCALE + offset;
      const y0 = 90 * SCALE;
      const y1 = y0 + speed;
      expect(segmentHitsBox(x, y0, x, y1, pug), `vertical, offset ${offset}`).toBe(true);
    }

    // And diagonally, which is where a two-sample test fails: the segment
    // enters and leaves within one frame.
    for (let offset = 0; offset < SCALE; offset += 1) {
      const x0 = 96 * SCALE + offset;
      const y0 = 96 * SCALE + offset;
      // 16 px a frame split over both axes, so it crosses the corner.
      const x1 = x0 + 12 * SCALE;
      const y1 = y0 + 11 * SCALE;
      expect(segmentHitsBox(x0, y0, x1, y1, pug), `diagonal, offset ${offset}`).toBe(true);
    }
  });

  it("is exact whichever way the segment runs", () => {
    // Reversing a segment cannot change whether it touched something, and the
    // cross-multiplication is where a sign error would show.
    for (let dy = -40; dy <= 40; dy += 3) {
      for (let dx = -40; dx <= 40; dx += 3) {
        if (dx === 0 && dy === 0) continue;
        const x0 = 113 * SCALE;
        const y0 = 111 * SCALE;
        const x1 = x0 + dx * SCALE;
        const y1 = y0 + dy * SCALE;
        expect(
          segmentHitsBox(x1, y1, x0, y0, target),
          `(${dx},${dy}) reversed`,
        ).toBe(segmentHitsBox(x0, y0, x1, y1, target));
      }
    }
  });
});

describe("the barrier's circle test", () => {
  it("reaches exactly the radius, and no further", () => {
    const radius = BARRIER_RADIUS * SCALE;
    const centreX = 180 * SCALE;
    const centreY = 300 * SCALE;
    // A box directly to the right, walked outwards one pixel at a time.
    for (let gap = 0; gap < BARRIER_RADIUS + 10; gap += 1) {
      const target = box(180 + gap, 300, 10, 10);
      const expected = gap <= BARRIER_RADIUS;
      expect(circleHitsBox(centreX, centreY, radius, target), `gap ${gap}`).toBe(expected);
    }
  });

  it("measures to the nearest point of the box, not its centre", () => {
    const radius = BARRIER_RADIUS * SCALE;
    // A wide box whose centre is far away but whose near edge is close.
    const wide = box(190, 300, 200, 10);
    expect(circleHitsBox(180 * SCALE, 300 * SCALE, radius, wide)).toBe(true);
  });

  it("is a circle, not a square", () => {
    const radius = BARRIER_RADIUS * SCALE;
    // A point at the corner of the bounding square is outside the circle:
    // 56 right and 56 down is 79 away.
    const corner = box(180 + BARRIER_RADIUS, 300 + BARRIER_RADIUS, 2, 2);
    expect(circleHitsBox(180 * SCALE, 300 * SCALE, radius, corner)).toBe(false);
    // And one at 39 on each axis is inside, since 39^2 + 39^2 < 56^2.
    const diagonal = box(180 + 39, 300 + 39, 1, 1);
    expect(circleHitsBox(180 * SCALE, 300 * SCALE, radius, diagonal)).toBe(true);
  });
});

describe("the projectile cap", () => {
  it("leaves every faction weapon's worst case, and the Tiny Witch's, with room", () => {
    // **Twelve since v1.6's decision C**, up from eight. The worst case is
    // worth computing rather than asserting. A projectile lives at most as
    // long as it takes to cross the view; a weapon adds one every `cooldown`
    // frames; so the most that can be in the air is the ratio, for each
    // weapon in turn.
    let worst = 0;
    for (const weapon of [Weapon.NINJA_STARS, Weapon.FLINTLOCK, Weapon.AGENT_PISTOL, Weapon.BALLOON]) {
      const stats = statsOf(weapon);
      const framesToCross = WORLD_H / stats.speed;
      worst = Math.max(worst, Math.ceil(framesToCross / stats.cooldown));
    }
    expect(worst).toBe(4); // Ninja Stars: 64 frames to cross, one every 20
    expect(MAX_PROJECTILES).toBe(12);

    // Eight was twice that worst case, and it was unreachable until v1.5 put
    // a Tiny Witch beside the faction weapon - at which point the player's
    // own weapon could go silent with nothing on screen to explain it. The
    // same arithmetic for her: 9 px a frame, one every 24.
    const witch = statsOf(Weapon.TINY_WITCH);
    const hers = Math.ceil(WORLD_H / witch.speed / witch.cooldown);
    // Her measured peak is two (`combat.test.ts`); this bound is looser
    // because it lets a shot cross the whole view rather than leaving it at
    // the nearest edge. Even at the loose bound the two of them together sit
    // inside the cap with room to spare, which is the whole of decision C.
    expect(hers).toBe(3);
    expect(worst + hers).toBeLessThan(MAX_PROJECTILES);
  });
});
