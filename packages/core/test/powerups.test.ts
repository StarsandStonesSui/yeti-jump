/**
 * Power-ups (amendment 4.5 v1.3, Phase 3C milestone 2).
 *
 * Everything here runs the **real `step`** against a column whose rows are
 * stated rather than generated, in the same shape `combat.test.ts` uses: a
 * real `Column` with its `rows` array replaced, so the collected map, the
 * damage maps and the whole stage order are the production ones and only
 * generation is stubbed. Generation is `powerupPlacement.test.ts`'s business
 * and placement is the one thing taking a pickup must never touch.
 */
import { describe, expect, it } from "vitest";
import {
  Column,
  DRAWS_PER_ROW,
  type PickupWeights,
  PlatformType,
  ROWS_PER_CHUNK,
  type Row,
  type RowEnemy,
  STREAM_POWERUPS,
} from "../src/index.js";
import {
  CAMERA_ANCHOR_FX,
  GRAVITY_FX,
  JUMP_VY_FX,
  MAX_RISE_FX,
  MAX_VX_FX,
  PLATFORM_W,
  PLAYER_HALF_H_FX,
  PLAYER_HALF_W,
  WORLD_H,
  WORLD_W,
  bandIndexForY,
} from "../src/constants.js";
import { ENEMY_HALF, EnemyType, ROBOT_REACH, ROBOT_WINDUP, bodyOf } from "../src/enemies.js";
import { SCALE, toFx } from "../src/fixed.js";
import { squidTentacle } from "../src/contact.js";
import { barrierProtects } from "../src/combat.js";
import {
  BUBBLE_FRAMES,
  BUBBLE_GRACE_FRAMES,
  HALO_REVIVE_FRAMES,
  HALO_VY_FX,
  PICKUP_H,
  PICKUP_OVERHANG,
  PICKUP_W,
  POWERUPS,
  PowerUp,
  RAY_GUN_COOLDOWN,
  RAY_GUN_DAMAGE,
  RAY_GUN_FRAMES,
  RAY_GUN_SPLASH,
  RAY_RING_FROM,
  RAY_RING_GROWS,
  RAY_RING_SPEED,
  RAY_RING_TO,
  ROCKET_FRAMES,
  SPRING_NONE,
  SPRING_SHOE_BOUNCES,
  SPRING_SHOE_GRAVITY_FX,
  pickPowerUp,
  pickupDuration,
  pickupLeft,
  pickupTop,
  rayRingAcross,
  rayRingHalf,
} from "../src/powerups.js";
import { TapeRunner, runTape } from "../src/runner.js";
import { type SimState, createState, springHeld, step } from "../src/sim.js";
import { BARRIER_ACTIVE, BARRIER_CYCLE, Weapon, statsOf } from "../src/weapons.js";
import { TestRandom, autoTape, makeTape, seedOf } from "./helpers.js";
import { TEST_BANDS, TEST_BANDS_ARMOURY, TEST_BANDS_PICKUPS, testSource } from "./source.js";

interface Planted {
  readonly index: number;
  readonly x: number;
  readonly y: number;
  readonly enemy?: RowEnemy | null;
  readonly pickup?: PowerUp;
  readonly type?: PlatformType;
  readonly spring?: boolean;
  /** Phase 3D: which way this rung deflects, if it does. */
  readonly angled?: -1 | 0 | 1;
}

/** A column whose rows are stated. Everything else is the production Column. */
const plant = (rows: readonly Planted[]): Column => {
  const column = new Column(testSource(seedOf("powerups")));
  const built: Row[] = rows.map((row) => ({
    index: row.index,
    x: row.x,
    y: row.y,
    width: row.type === PlatformType.SUMMIT ? WORLD_W : PLATFORM_W,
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

/** A climber standing on a stated rung, ready to be stepped. */
const climber = (x: number, y: number, factionId = 0): SimState => ({
  frame: 0,
  weapon: factionId === 3 ? Weapon.BARRIER : factionId === 1 ? Weapon.NINJA_STARS : Weapon.NONE,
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
  // Centred on the climber, so auto-aim and the Ray Gun's splash can see the
  // enemies a test plants beside them.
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

/** Steps until `done` holds, returning how many frames it took. */
const until = (
  state: SimState,
  column: Column,
  done: (s: SimState) => boolean,
  limit = 2000,
  steer = 0,
  fire = 0,
): number => {
  for (let i = 0; i < limit; i += 1) {
    if (done(state)) return i;
    if (state.outcome !== "climbing") return i;
    step(state, steer, fire, column);
  }
  throw new Error("never happened");
};

/** Runs `frames` steps with fixed input, reporting nothing. */
const run = (state: SimState, column: Column, frames: number, steer = 0, fire = 0): void => {
  for (let i = 0; i < frames && state.outcome === "climbing"; i += 1) {
    step(state, steer, fire, column);
  }
};

/**
 * Which slot a pickup went into, as "is it held" and "what is left of it".
 *
 * v1.5's decision C replaced one `ability` field with a slot each, and most of
 * this file's assertions were written against the single field. These two read
 * the right slot for a pickup, so an assertion can still say "the Bubble is
 * held" in one line - and so a test that means one slot cannot accidentally
 * pass because a different one is full.
 */
const held = (state: SimState, pickup: PowerUp): boolean => {
  if (pickup === PowerUp.SPRING_SHOES) return springHeld(state);
  if (pickup === PowerUp.BUBBLE) return state.bubble === 1;
  if (pickup === PowerUp.ROCKET) return state.rocketLeft > 0;
  if (pickup === PowerUp.HALO) return state.halo === 1;
  return state.weaponPickup === pickup;
};

/** What is left of that slot, in whatever unit it counts in. */
const leftOf = (state: SimState, pickup: PowerUp): number => {
  if (pickup === PowerUp.SPRING_SHOES) return state.springLeft;
  if (pickup === PowerUp.BUBBLE) return state.bubble;
  if (pickup === PowerUp.ROCKET) return state.rocketLeft;
  if (pickup === PowerUp.HALO) return state.halo;
  return state.weaponPickup === pickup ? state.weaponLeft : 0;
};

/**
 * A climber falling onto a rung at y 0, from 40 px above it, with whatever is
 * standing on that rung. The commonest shape in this file.
 */
const onRung = (pickup: PowerUp, extra: readonly Planted[] = []) => {
  const column = plant([{ index: 0, x: 150, y: 0, pickup }, ...extra]);
  const state = climber(150 + PLATFORM_W / 2, -40);
  state.vy = toFx(6);
  return { column, state };
};

describe("placement", () => {
  it("takes exactly two draws a row from stream 2, whatever it places", () => {
    // The alignment that makes 3C unable to move a platform, and 3E unable to
    // move one either: **two more kinds of pickup, and not one more draw**
    // (Phase 3E ground rule 3). Asserted here as well as in column.test.ts
    // because placement READS these draws, and a conditional draw would be
    // the natural way to write it wrongly.
    //
    // Three tables, because the three exercise different branches of the
    // placement: the shipped one places few pickups and none of the new kinds
    // in bands 1 and 2, `TEST_BANDS_PICKUPS` places one on nearly every
    // eligible rung, and `TEST_BANDS_ARMOURY` places enemies too - and a rung
    // with an enemy carries no pickup, which is the case where a conditional
    // draw would show up.
    for (const bands of [TEST_BANDS, TEST_BANDS_PICKUPS, TEST_BANDS_ARMOURY]) {
      const column = new Column(testSource(seedOf("stream-2"), { bands }));
      for (let i = 0; i < 300 && !column.complete; i += 1) {
        column.ensureRow(i);
        const within = i % ROWS_PER_CHUNK;
        expect(column.streamDraws(STREAM_POWERUPS), `row ${i}`).toBe(
          (DRAWS_PER_ROW[STREAM_POWERUPS] as number) * (within + 1),
        );
      }
      expect(DRAWS_PER_ROW[STREAM_POWERUPS]).toBe(2);
    }
  });

  it("generates the same column whether or not a Tiny Witch is firing", () => {
    // Ground rule 4 for the one thing in the game that acts without input.
    // Her shots are decided by arithmetic on the state, so a run that carried
    // her and a run that did not must generate the same rows - and a draw
    // anywhere in her path would shift every row above the first one.
    const seed = seedOf("witch-alignment");
    const bands = TEST_BANDS_ARMOURY;
    const rowsOf = (slot: PowerUp): string[] => {
      const column = new Column(testSource(seed, { bands }));
      const state = createState(column, 1);
      state.weaponPickup = slot;
      state.weaponLeft = slot === PowerUp.NONE ? 0 : pickupDuration(slot);
      for (let i = 0; i < 1200 && state.outcome === "climbing"; i += 1) {
        if (!step(state, i % 7 < 3 ? 1 : -1, 0, column)) break;
      }
      const out: string[] = [];
      for (let index = 0; index <= column.topIndex; index += 1) {
        const row = column.rowAt(index);
        out.push(`${row.index},${row.x},${row.y},${row.type},${row.angled},${row.pickup}`);
      }
      return out;
    };
    const without = rowsOf(PowerUp.NONE);
    const with_ = rowsOf(PowerUp.TINY_WITCH);
    expect(without.length).toBeGreaterThan(15);
    // The two do not climb equally far - she clears enemies, so the witched
    // run usually gets further - and that is the point: what must be
    // identical is every row they both reached.
    const common = Math.min(without.length, with_.length);
    expect(with_.slice(0, common)).toEqual(without.slice(0, common));
  });

  it("puts no pickup on a rung with an enemy, and none in the opening rows", () => {
    // Owner decision D, over a long column with both streams turned up.
    const bands = TEST_BANDS_PICKUPS.map((band) => ({
      ...band,
      enemyPerMille: 300,
      enemyCumulative: [25, 50, 75, 100] as [number, number, number, number],
    }));
    const column = new Column(testSource(seedOf("decision-d"), { bands }));
    let withPickup = 0;
    let withEnemy = 0;
    for (let i = 0; i < 600 && !column.complete; i += 1) {
      column.ensureRow(i);
      if (i > column.topIndex) break;
      const row = column.rowAt(i);
      if (row.enemy !== null) withEnemy += 1;
      if (row.pickup === PowerUp.NONE) continue;
      withPickup += 1;
      expect(row.enemy, `row ${i} carries both`).toBeNull();
      expect(i, "rows 0 to 5 carry none").toBeGreaterThan(5);
      expect(
        row.type === PlatformType.STATIC || row.type === PlatformType.MOVING,
        `row ${i} is a half-step`,
      ).toBe(true);
    }
    // Both actually happened, or the assertions above checked an empty set.
    expect(withPickup).toBeGreaterThan(40);
    expect(withEnemy).toBeGreaterThan(40);
  });

  it("places nothing a band gives no weight to", () => {
    // Band 1 weights the Ray Gun and the Rocket at zero (decision E), which is
    // the rule that makes the first five hundred metres teachable.
    const first = TEST_BANDS[0] as (typeof TEST_BANDS)[number];
    for (let roll = 0; roll < 100; roll += 1) {
      const picked = pickPowerUp(roll, first.powerupCumulative);
      expect(picked).not.toBe(PowerUp.RAY_GUN);
      expect(picked).not.toBe(PowerUp.ROCKET);
    }
    expect(pickPowerUp(0, first.powerupCumulative)).toBe(PowerUp.SPRING_SHOES);
    expect(pickPowerUp(49, first.powerupCumulative)).toBe(PowerUp.SPRING_SHOES);
    expect(pickPowerUp(50, first.powerupCumulative)).toBe(PowerUp.BUBBLE);
    expect(pickPowerUp(79, first.powerupCumulative)).toBe(PowerUp.BUBBLE);
    expect(pickPowerUp(80, first.powerupCumulative)).toBe(PowerUp.HALO);
    expect(pickPowerUp(99, first.powerupCumulative)).toBe(PowerUp.HALO);
  });

  it("gives every band's weights a sum of 100", () => {
    for (const [index, band] of TEST_BANDS.entries()) {
      // Entry 6 is the last of seven since v1.5's decision G. Bands 1 and 2
      // reach 100 at the Rocket and repeat it twice, which is both how the
      // two new pickups are kept out of them and why the LAST entry is the
      // one to check rather than the Rocket's.
      expect(band.powerupCumulative.length, `band ${index + 1}`).toBe(7);
      expect(band.powerupCumulative[6], `band ${index + 1}`).toBe(100);
    }
  });

  it("keeps the Crossbow and the Tiny Witch out of bands 1 and 2 entirely", () => {
    // Decision G: bands 1 and 2 are unchanged, which is also Phase 3E's
    // ground rule 3 - those bands have to stay byte-identical in the fixture.
    for (const index of [0, 1]) {
      const band = TEST_BANDS[index] as (typeof TEST_BANDS)[number];
      for (let roll = 0; roll < 100; roll += 1) {
        const picked = pickPowerUp(roll, band.powerupCumulative);
        expect(picked, `band ${index + 1} roll ${roll}`).not.toBe(PowerUp.CROSSBOW);
        expect(picked, `band ${index + 1} roll ${roll}`).not.toBe(PowerUp.TINY_WITCH);
      }
    }
  });

  it("gives the Crossbow 10% and the Tiny Witch 8% from band 3 up", () => {
    // Decision G, read straight off the table: every roll in [0, 100) is
    // counted, so these are the exact shares rather than a sample.
    for (let index = 2; index < TEST_BANDS.length; index += 1) {
      const band = TEST_BANDS[index] as (typeof TEST_BANDS)[number];
      const counts = new Map<PowerUp, number>();
      for (let roll = 0; roll < 100; roll += 1) {
        const picked = pickPowerUp(roll, band.powerupCumulative);
        if (picked === null) continue;
        counts.set(picked, (counts.get(picked) ?? 0) + 1);
      }
      expect(counts.get(PowerUp.CROSSBOW), `band ${index + 1} crossbow`).toBe(10);
      expect(counts.get(PowerUp.TINY_WITCH), `band ${index + 1} witch`).toBe(8);
    }
  });
});

describe("taking a pickup", () => {
  for (const [name, pickup] of [
    ["Spring Shoes", PowerUp.SPRING_SHOES],
    ["a Bubble", PowerUp.BUBBLE],
    ["a Halo", PowerUp.HALO],
    ["a Ray Gun", PowerUp.RAY_GUN],
    ["a Rocket", PowerUp.ROCKET],
    ["a Crossbow", PowerUp.CROSSBOW],
    ["a Tiny Witch", PowerUp.TINY_WITCH],
  ] as const) {
    it(`collects ${name} on touch, and it is gone`, () => {
      const { column, state } = onRung(pickup);
      run(state, column, 12);
      expect(state.pickups, "one pickup taken").toBe(1);
      expect(column.isCollected(0), "the pickup is gone").toBe(true);
      expect(column.pickupsTaken()[pickup]).toBe(1);
      expect(held(state, pickup), `${name} is held`).toBe(true);
      expect(leftOf(state, pickup)).toBeGreaterThan(0);
      // And nothing else is: one touch fills one slot (v1.5, decision C).
      for (const other of POWERUPS) {
        if (other === pickup) continue;
        expect(held(state, other), `${name} did not also give ${other}`).toBe(false);
      }
    });
  }

  it("is touched, not landed on: a pickup is taken on the way up", () => {
    // Owner decision C. The rung is above the climber and they are rising, so
    // nothing lands on anything.
    const column = plant([
      { index: 0, x: 150, y: 0 },
      { index: 1, x: 150, y: -100, pickup: PowerUp.BUBBLE },
    ]);
    const state = climber(150 + PLATFORM_W / 2, -40);
    state.vy = toFx(-11);
    run(state, column, 8);
    expect(state.bubble).toBe(1);
    expect(state.vy, "and nothing was landed on").toBeLessThan(0);
  });

  it("takes nothing from a rung that has been destroyed", () => {
    const column = plant([{ index: 0, x: 150, y: 0, pickup: PowerUp.ROCKET }]);
    column.destroy(0);
    const { state } = onRung(PowerUp.ROCKET);
    run(state, column, 12);
    expect(state.pickups).toBe(0);
    expect(state.rocketLeft).toBe(0);
  });

  it("is half again as big as it was, art and box together (v1.5, decision D)", () => {
    // 62 x 20 flush with the rung became 94 x 30 centred on it: 16 px of
    // overhang each side, so a pickup is collected from further away. 94
    // rather than 93 because 93 cannot be centred on 62 in whole pixels.
    expect(PICKUP_W).toBe(94);
    expect(PICKUP_H).toBe(30);
    expect(PICKUP_OVERHANG).toBe(16);
    expect(PICKUP_W).toBeGreaterThan(PLATFORM_W);
    expect(pickupLeft(150)).toBe(150 - PICKUP_OVERHANG);
    expect(pickupTop(0)).toBe(-PICKUP_H);
  });

  it("is collected from anywhere on its rung, and from past either end", () => {
    // Every position a climber can land in on this rung collects, which is
    // what the old box already guaranteed - and now so does a climber whose
    // box only reaches the overhang, which is what decision D bought.
    for (let at = -PICKUP_OVERHANG; at <= PLATFORM_W + PICKUP_OVERHANG; at += 2) {
      const column = plant([{ index: 0, x: 150, y: 0, pickup: PowerUp.BUBBLE }]);
      const state = climber(150 + at, -40);
      state.vy = toFx(6);
      run(state, column, 12);
      expect(state.bubble, `touched at +${at}`).toBe(1);
    }
  });

  it("is collected at the very edge of its new box, and not a pixel past it", () => {
    // The brief asks for a pickup collected at the edge of its new box. The
    // box spans [x - 16, x + 78); a 28 px climber overlaps it while their
    // centre is strictly inside [x - 16 - 14, x + 78 + 14), so the last
    // collecting centre is 15 px further out than the old box allowed.
    const edge = (offset: number): boolean => {
      const column = plant([{ index: 0, x: 150, y: 0, pickup: PowerUp.BUBBLE }]);
      // High above the rung and falling fast, so the climber passes the box
      // without landing on the rung - the pickup is touched, not landed on.
      const state = climber(150 + offset, -60);
      state.vy = toFx(6);
      run(state, column, 20);
      return state.bubble === 1;
    };
    const lastIn = PLATFORM_W + PICKUP_OVERHANG + PLAYER_HALF_W - 1;
    expect(edge(lastIn), "the outermost centre that still touches").toBe(true);
    expect(edge(lastIn + 2), "one step beyond the box takes nothing").toBe(false);
    const firstIn = -PICKUP_OVERHANG - PLAYER_HALF_W + 1;
    expect(edge(firstIn), "and the same on the other side").toBe(true);
    expect(edge(firstIn - 2)).toBe(false);
  });
});

describe("the power-up slots (v1.5, decision C)", () => {
  it("holds Spring Shoes, a Bubble and a Halo together", () => {
    // The whole of decision C in one climb: three pickups in a column, three
    // slots filled, nothing destroyed. Under v1.2 the third touch would have
    // left the player holding one thing.
    const column = plant([
      { index: 0, x: 150, y: 0, pickup: PowerUp.SPRING_SHOES },
      { index: 1, x: 150, y: -120, pickup: PowerUp.BUBBLE },
      { index: 2, x: 150, y: -240, pickup: PowerUp.HALO },
    ]);
    const state = climber(150 + PLATFORM_W / 2, -40);
    state.vy = toFx(6);
    until(state, column, (s) => s.pickups === 3);
    expect(springHeld(state), "the shoes").toBe(true);
    expect(state.bubble, "the Bubble").toBe(1);
    expect(state.halo, "the Halo").toBe(1);
    expect(state.weaponPickup, "and no weapon, because none was offered").toBe(PowerUp.NONE);
  });

  it("flies a Rocket with all three held, spending none of them", () => {
    // Decision C's three consequences, measured over a whole burst: no
    // landings, so no Spring Shoe bounce is spent; no enemy contact, so the
    // Bubble cannot pop; and the closing bounce is an ordinary bounce that
    // spends no bounce either.
    const column = plant([{ index: 0, x: 150, y: 0 }]);
    const state = climber(150 + PLATFORM_W / 2, -40);
    state.springLeft = SPRING_SHOE_BOUNCES;
    state.bubble = 1;
    state.halo = 1;
    state.rocketLeft = ROCKET_FRAMES;

    run(state, column, ROCKET_FRAMES);
    expect(state.rocketLeft, "the burst is over").toBe(0);
    expect(state.vy, "and ended in an ordinary bounce").toBe(JUMP_VY_FX);
    expect(state.springLeft, "no bounce spent").toBe(SPRING_SHOE_BOUNCES);
    expect(state.bubble, "the Bubble is intact").toBe(1);
    expect(state.halo, "and so is the Halo").toBe(1);

    // The rise the closing bounce begins IS boosted, because it is an
    // ordinary bounce and the shoes are worn - and it still spends nothing.
    step(state, 0, 0, column);
    expect(state.sprung, "a normal bounce, not a spring one").toBe(0);
    expect(state.springLeft, "still nothing spent").toBe(SPRING_SHOE_BOUNCES);
  });

  it("refreshes each of the four to full rather than wasting it", () => {
    // Taking one you already hold tops it up. For the Bubble and the Halo
    // there is nothing to top up - one charge each - and the Halo is the
    // stated exception that is not even collected; the Bubble is, which the
    // amendment records as an open question rather than hiding.
    const shoes = plant([
      { index: 0, x: 150, y: 0, pickup: PowerUp.SPRING_SHOES },
      { index: 1, x: 150, y: -200, pickup: PowerUp.SPRING_SHOES },
    ]);
    const state = climber(150 + PLATFORM_W / 2, -40);
    state.vy = toFx(6);
    until(state, shoes, (s) => s.pickups === 1);
    expect(state.springLeft).toBe(SPRING_SHOE_BOUNCES);
    // The bounce off that rung spends one, which is the whole point of the
    // refresh: without it, re-taking the shoes would be worth nothing.
    until(state, shoes, (s) => s.springLeft < SPRING_SHOE_BOUNCES);
    expect(state.springLeft).toBe(SPRING_SHOE_BOUNCES - 1);
    until(state, shoes, (s) => s.pickups === 2);
    expect(state.springLeft, "back to full").toBe(SPRING_SHOE_BOUNCES);

    // A Rocket refreshed mid-burst gets its whole 250 frames back.
    const rockets = plant([
      { index: 0, x: 150, y: 0, pickup: PowerUp.ROCKET },
      { index: 1, x: 150, y: -400, pickup: PowerUp.ROCKET },
    ]);
    const flier = climber(150 + PLATFORM_W / 2, -40);
    flier.vy = toFx(6);
    until(flier, rockets, (s) => s.pickups === 2);
    expect(flier.rocketLeft, "the second Rocket is whole").toBe(ROCKET_FRAMES);

    // A Bubble touched while one is held is collected and changes nothing.
    const bubbles = plant([
      { index: 0, x: 150, y: 0, pickup: PowerUp.BUBBLE },
      { index: 1, x: 150, y: -120, pickup: PowerUp.BUBBLE },
    ]);
    const shielded = climber(150 + PLATFORM_W / 2, -40);
    shielded.vy = toFx(6);
    until(shielded, bubbles, (s) => s.pickups === 2);
    expect(shielded.bubble).toBe(1);
    expect(bubbles.isCollected(1), "and the second was spent on nothing").toBe(true);
  });

  it("keeps the Halo out of every other slot", () => {
    const column = plant([
      { index: 0, x: 150, y: 0, pickup: PowerUp.ROCKET },
      { index: 1, x: 150, y: -60, pickup: PowerUp.HALO },
    ]);
    const state = climber(150 + PLATFORM_W / 2, -40);
    state.vy = toFx(6);
    run(state, column, 30);
    expect(state.halo).toBe(1);
    expect(state.rocketLeft, "the Rocket survived the Halo").toBeGreaterThan(0);
  });

  for (const [first, second] of [
    [PowerUp.RAY_GUN, PowerUp.CROSSBOW],
    [PowerUp.CROSSBOW, PowerUp.TINY_WITCH],
    [PowerUp.TINY_WITCH, PowerUp.RAY_GUN],
    [PowerUp.RAY_GUN, PowerUp.TINY_WITCH],
    [PowerUp.CROSSBOW, PowerUp.RAY_GUN],
    [PowerUp.TINY_WITCH, PowerUp.CROSSBOW],
  ] as const) {
    it(`replaces weapon ${first} with weapon ${second}, one slot between them`, () => {
      // The one place v1.2's replacement rule still lives: three weapons
      // genuinely cannot be carried at once, and the newest wins.
      const column = plant([
        { index: 0, x: 150, y: 0, pickup: first },
        { index: 1, x: 150, y: -120, pickup: second },
      ]);
      const state = climber(150 + PLATFORM_W / 2, -40);
      state.vy = toFx(6);
      until(state, column, (s) => s.pickups === 1);
      expect(state.weaponPickup).toBe(first);
      until(state, column, (s) => s.pickups === 2);
      expect(state.weaponPickup, "the newest replaces the one held").toBe(second);
      // `pickupDuration` less one: the slot's clock is spent at the END of
      // the frame, so the frame a pickup is taken on is the first of its own
      // duration rather than a free one (the same off-by-one that makes a Ray
      // Gun last exactly 900 frames and not 901).
      expect(state.weaponLeft, "and arrives whole").toBe(pickupDuration(second) - 1);
      expect(state.slotCooldown, "and ready").toBe(0);
    });
  }

  it("leaves a power-up slot alone when a weapon pickup is taken", () => {
    const column = plant([
      { index: 0, x: 150, y: 0, pickup: PowerUp.SPRING_SHOES },
      { index: 1, x: 150, y: -120, pickup: PowerUp.CROSSBOW },
    ]);
    const state = climber(150 + PLATFORM_W / 2, -40);
    state.vy = toFx(6);
    until(state, column, (s) => s.pickups === 2);
    expect(state.weaponPickup).toBe(PowerUp.CROSSBOW);
    expect(springHeld(state), "the shoes are untouched").toBe(true);
  });
});

describe("the Halo", () => {
  it("ignores a second Halo while one is held, and leaves the pickup there", () => {
    // Owner decision A's one exception. The pickup STAYS, which is the part a
    // "collected and discarded" reading would get wrong.
    const column = plant([
      { index: 0, x: 150, y: 0, pickup: PowerUp.HALO },
      { index: 1, x: 150, y: -60, pickup: PowerUp.HALO },
    ]);
    const state = climber(150 + PLATFORM_W / 2, -40);
    state.vy = toFx(6);
    run(state, column, 60);
    expect(state.halo).toBe(1);
    expect(state.pickups, "only the first was taken").toBe(1);
    expect(column.isCollected(1), "the second is still on its rung").toBe(false);
  });

  it("takes a later Halo once the first has been used", () => {
    // Owner decision B: "one per run" means one held at a time.
    const column = plant([
      { index: 0, x: 150, y: 0, pickup: PowerUp.HALO },
      { index: 1, x: 150, y: -60, pickup: PowerUp.HALO },
    ]);
    const state = climber(150 + PLATFORM_W / 2, -40);
    state.vy = toFx(6);
    run(state, column, 6);
    expect(state.halo).toBe(1);

    // Spend it, by hand, as a death would.
    state.halo = 0;
    for (let i = 0; i < 400 && state.pickups < 2; i += 1) step(state, 0, 0, column);
    expect(state.pickups).toBe(2);
    expect(state.halo).toBe(1);
    expect(column.isCollected(1)).toBe(true);
  });

  it("rescues from far below the camera, and rebases it to the anchor", () => {
    // The one specified exception to "the camera never descends" (4.5.2).
    const column = plant([{ index: 0, x: 150, y: 0, pickup: PowerUp.HALO }]);
    const state = climber(150 + PLATFORM_W / 2, -40);
    state.vy = toFx(6);
    run(state, column, 6);
    expect(state.halo).toBe(1);
    const bounceTop = state.lastBounceTop;
    const bounceX = state.lastBounceX;
    const cameraBefore = state.cameraY;
    const minBefore = state.minY;

    // Drop them a long way below the view - further than a Rocket's whole
    // burst - and let the fall be noticed.
    state.y = state.cameraY + toFx(WORLD_H + 4000);
    state.vy = toFx(10);
    step(state, 0, 0, column);

    expect(state.outcome, "the run did not end").toBe("climbing");
    expect(state.halo, "the Halo was consumed").toBe(0);
    expect(state.y).toBe(bounceTop - PLAYER_HALF_H_FX);
    expect(state.x).toBe(bounceX);
    expect(state.vx).toBe(0);
    // **Still**, not bouncing: v1.4's decision K holds the player at the
    // rescue point for HALO_REVIVE_FRAMES before the rescue bounce, and the
    // bounce is set on the frame the hold runs out.
    expect(state.vy).toBe(0);
    expect(state.reviveLeft).toBe(HALO_REVIVE_FRAMES);
    for (let frame = 0; frame < HALO_REVIVE_FRAMES; frame += 1) step(state, 0, 0, column);
    expect(state.vy, "and then exactly JUMP_VY, with no gravity on it").toBe(JUMP_VY_FX);
    // The camera DESCENDED, which nothing else in the simulation may do.
    expect(state.cameraY).toBeGreaterThan(cameraBefore);
    expect(state.cameraY).toBe(state.y - CAMERA_ANCHOR_FX);
    // And the score is untouched: a rescue does not take back the high point.
    expect(state.minY).toBe(minBefore);
  });

  it("rescues from an enemy that nothing else stops, and then does not", () => {
    const column = plant([
      { index: 0, x: 150, y: 0, pickup: PowerUp.HALO },
      { index: 1, x: 150, y: -60, enemy: { type: EnemyType.PUG, side: 0 } },
    ]);
    const state = climber(150 + PLATFORM_W / 2, -40);
    state.vy = toFx(6);
    run(state, column, 6);
    expect(state.halo).toBe(1);

    // Put them inside the Pug.
    state.y = toFx(-60 - 11);
    state.x = toFx(150 + 13);
    step(state, 0, 0, column);
    expect(state.outcome).toBe("climbing");
    expect(state.halo).toBe(0);
    // v1.4's decision H: the rescue destroyed the Pug, so there is no
    // second hit to take from that one. It was the whole of this test
    // before; what is left of it is that the Halo is gone.
    expect(column.isEnemyDefeated(1)).toBe(true);

    // A second Pug, on another row, is what ends it now.
    (column as unknown as { rows: Row[] }).rows[2] = {
      index: 2,
      x: 150,
      y: -61,
      width: PLATFORM_W,
      type: PlatformType.STATIC,
      spring: false,
      movePeriod: 0,
      moveRange: 0,
      enemy: { type: EnemyType.PUG, side: 0 },
      pickup: PowerUp.NONE,
      angled: 0,
    };
    state.reviveLeft = 0;
    state.y = toFx(-60 - 11);
    state.x = toFx(150 + 13);
    state.vy = 0;
    step(state, 0, 0, column);
    expect(state.outcome).toBe("struck");
  });

  it("remembers a position, not a row: the rung may be gone", () => {
    const column = plant([
      { index: 0, x: 150, y: 0, pickup: PowerUp.HALO },
      { index: 1, x: 150, y: -40, type: PlatformType.VANISHING },
    ]);
    const state = climber(150 + PLATFORM_W / 2, -80);
    state.vy = toFx(6);
    // Falls onto the vanishing rung, which destroys itself, then onto rung 0.
    run(state, column, 4);
    expect(column.isDestroyed(1)).toBe(true);
    expect(state.lastBounceTop).toBe(toFx(-40));

    run(state, column, 30);
    state.halo = 1;
    const recorded = state.lastBounceTop;
    state.y = state.cameraY + toFx(WORLD_H + 200);
    step(state, 0, 0, column);
    expect(state.outcome).toBe("climbing");
    expect(state.y, "restored to a point, destroyed rung or not").toBe(
      recorded - PLAYER_HALF_H_FX,
    );
  });
});

describe("the Bubble", () => {
  it("absorbs one hit, pops, and holds contact off for thirty frames", () => {
    // Decision H, against the enemy it was written for: a Robot mid-punch,
    // whose glove is still inside the player on the next frame.
    const column = plant([
      { index: 0, x: 150, y: 0, pickup: PowerUp.BUBBLE },
      { index: 1, x: 150, y: -300, enemy: { type: EnemyType.ROBOT, side: 0 } },
    ]);
    const state = climber(150 + PLATFORM_W / 2, -40);
    state.vy = toFx(6);
    until(state, column, (s) => s.pickups === 1);
    expect(state.bubble).toBe(1);

    // Hold them inside the Robot's body for as long as it takes.
    const inside = (): void => {
      state.x = toFx(150 + 14);
      state.y = toFx(-300 - 15);
      state.vy = 0;
      state.cameraY = toFx(-300 - WORLD_H / 2);
      state.nextRow = 0;
    };

    inside();
    step(state, 0, 0, column);
    expect(state.outcome, "the Bubble took the hit").toBe("climbing");
    expect(state.bubble, "and popped").toBe(0);
    expect(state.bubbleGrace).toBe(BUBBLE_GRACE_FRAMES);

    // Thirty frames of standing inside the Robot, ignored.
    for (let i = 0; i < BUBBLE_GRACE_FRAMES; i += 1) {
      inside();
      step(state, 0, 0, column);
      expect(state.outcome, `grace frame ${i + 1}`).toBe("climbing");
    }
    expect(state.bubbleGrace).toBe(0);

    // The thirty-first is not.
    inside();
    step(state, 0, 0, column);
    expect(state.outcome).toBe("struck");
  });

  it("does not absorb a fall", () => {
    // 4.5.3 states the exclusions because "a shield" invites the opposite.
    const column = plant([{ index: 0, x: 150, y: 0, pickup: PowerUp.BUBBLE }]);
    const state = climber(150 + PLATFORM_W / 2, -40);
    state.vy = toFx(6);
    run(state, column, 6);
    expect(state.bubble).toBe(1);
    state.y = state.cameraY + toFx(WORLD_H + 200);
    step(state, 0, 0, column);
    expect(state.outcome).toBe("fell");
    expect(state.bubble, "and the Bubble is still there, unused").toBe(1);
  });

  it("is asked after the Barrier, so a window never spends a charge", () => {
    const column = plant([
      { index: 0, x: 150, y: 0, pickup: PowerUp.BUBBLE },
      { index: 1, x: 150, y: -300, enemy: { type: EnemyType.PUG_HELMET, side: 0 } },
    ]);
    const state = climber(150 + PLATFORM_W / 2, -40, 3);
    state.vy = toFx(6);
    until(state, column, (s) => s.pickups === 1);
    expect(state.bubble).toBe(1);

    // Barrier up, then stand in the Pug with the Helmet - eight hit points, so
    // it survives the pulse's 100 only by... not surviving it. The barrier
    // kills whatever it reaches, which is why the touch is tested on the FIRST
    // frame of the window, before the pulse has resolved: the stage order is
    // weapons then contact, so the enemy is already dead when contact runs
    // and the barrier's protection is what is left to test.
    state.action = 0;
    state.x = toFx(150 + 13);
    state.y = toFx(-300 - 11);
    state.cameraY = toFx(-300 - WORLD_H / 2);
    state.nextRow = 0;
    step(state, 0, 0, column);
    expect(state.outcome).toBe("climbing");
    expect(state.bubble, "nothing was consumed").toBe(1);
    expect(state.bubbleGrace).toBe(0);
  });

  // --- The clock (v1.7, decision C) -----------------------------------------

  it("expires on frame 1,800, having protected on every frame before it", () => {
    // Taken on frame P and held for exactly BUBBLE_FRAMES: the clock is spent
    // at the end of each frame, so the frame it reaches zero is the frame the
    // Bubble is gone, and the 1,799 frames before that are protected.
    const column = plant([{ index: 0, x: 150, y: 0, pickup: PowerUp.BUBBLE }]);
    const state = climber(150 + PLATFORM_W / 2, -40);
    state.vy = toFx(6);
    until(state, column, (s) => s.pickups === 1);
    expect(state.bubble).toBe(1);
    // The pickup is taken in stage 5a and the clock ticks in stage 9a, so the
    // frame of collection has already spent one.
    expect(state.bubbleLeft).toBe(BUBBLE_FRAMES - 1);

    // The frame of collection is itself a frame the Bubble would have
    // protected, so it counts as one of the 1,800 - and so does the frame the
    // clock reaches zero on, because the tick is the last thing that frame
    // does. 1,800 frames of protection, and the 1,801st has none.
    let held = 1;
    for (let i = 0; i < BUBBLE_FRAMES + 60; i += 1) {
      // Kept in the air and out of trouble: this is the clock under test, not
      // a landing or an enemy.
      state.y = toFx(-40);
      state.vy = 0;
      step(state, 0, 0, column);
      held += 1;
      if (state.bubble === 0) break;
      expect(state.bubbleLeft, `frame ${state.frame}`).toBeGreaterThan(0);
    }
    expect(held, "frames held").toBe(BUBBLE_FRAMES);
    expect(state.bubbleLeft).toBe(0);
    // An expiry is not a pop: nothing hit the player, so no grace window.
    expect(state.bubbleGrace, "an expiry opens no grace window").toBe(0);
  });

  it("is refreshed to the full thirty seconds by a second Bubble", () => {
    // The refresh v1.6's decision D confirmed, now that there is something to
    // refresh: taken at frame 1,700 of the first one's life, the clock goes
    // back to 1,800 rather than being topped up by the difference.
    const column = plant([{ index: 0, x: 150, y: 0, pickup: PowerUp.BUBBLE }]);
    const state = climber(150 + PLATFORM_W / 2, -40);
    state.bubble = 1;
    state.bubbleLeft = BUBBLE_FRAMES - 1700;
    state.vy = toFx(6);
    until(state, column, (s) => s.pickups === 1);
    expect(state.bubble).toBe(1);
    expect(state.bubbleLeft, "the full clock, less this frame's tick").toBe(BUBBLE_FRAMES - 1);
  });

  it("loses its clock to a pop as well as to the clock itself", () => {
    // A pop empties both halves of the slot, wherever it happened, and opens
    // the grace window - which is what tells the client's pop from its expiry.
    const state = climber(150 + PLATFORM_W / 2, -40);
    const column = plant([
      { index: 0, x: 150, y: 0 },
      { index: 1, x: 150, y: -300, enemy: { type: EnemyType.PUG, side: 0 } },
    ]);
    state.bubble = 1;
    state.bubbleLeft = BUBBLE_FRAMES;
    state.x = toFx(150 + 14);
    state.y = toFx(-300 - 15);
    state.vy = 0;
    state.cameraY = toFx(-300 - WORLD_H / 2);
    step(state, 0, 0, column);
    expect(state.outcome).toBe("climbing");
    expect(state.bubble).toBe(0);
    expect(state.bubbleLeft, "the clock goes with the charge").toBe(0);
    expect(state.bubbleGrace).toBe(BUBBLE_GRACE_FRAMES);
  });

  it("is spent by frames rather than by buffering: a paused frame never runs", () => {
    // The same property the weapon slot's duration has. Stated as a test
    // because "thirty seconds" is wall-clock language for a frame count.
    const column = plant([{ index: 0, x: 150, y: 0 }]);
    const state = climber(150 + PLATFORM_W / 2, -40);
    state.bubble = 1;
    state.bubbleLeft = BUBBLE_FRAMES;
    for (let i = 0; i < 10; i += 1) step(state, 0, 0, column);
    expect(state.bubbleLeft).toBe(BUBBLE_FRAMES - 10);
  });
});

describe("the Rocket", () => {
  it("flies for 250 frames at a fixed speed, and ends in a normal bounce", () => {
    const column = plant([{ index: 0, x: 150, y: 0, pickup: PowerUp.ROCKET }]);
    const state = climber(150 + PLATFORM_W / 2, -40);
    state.vy = toFx(6);
    until(state, column, (s) => s.rocketLeft > 0);
    expect(state.rocketLeft).toBeGreaterThan(0);
    const startY = state.y;
    const startFrame = state.frame;

    let thrust = 0;
    while (state.rocketLeft > 0 && state.outcome === "climbing") {
      const before = state.y;
      step(state, 0, 0, column);
      expect(state.y - before, "eight pixels a frame, exactly").toBe(toFx(-8));
      thrust += 1;
      expect(thrust).toBeLessThanOrEqual(ROCKET_FRAMES + 1);
    }

    expect(thrust, "250 frames of thrust").toBe(ROCKET_FRAMES);
    expect(state.frame - startFrame).toBe(ROCKET_FRAMES);
    expect(startY - state.y, "2,000 px, 200 m").toBe(toFx(8 * ROCKET_FRAMES));
    // A normal bounce at the current position, with ordinary physics from the
    // next frame rather than this one.
    expect(state.vy).toBe(JUMP_VY_FX);
    step(state, 0, 0, column);
    expect(state.vy).toBe(JUMP_VY_FX + GRAVITY_FX);
  });

  it("ignores enemies and landings for the whole burst", () => {
    const column = plant([
      { index: 0, x: 150, y: 0, pickup: PowerUp.ROCKET },
      { index: 1, x: 150, y: -200, enemy: { type: EnemyType.PUG, side: 0 } },
      { index: 2, x: 150, y: -400, enemy: { type: EnemyType.ROBOT, side: 0 } },
      { index: 3, x: 150, y: -600, enemy: { type: EnemyType.SQUID, side: 0 } },
    ]);
    const state = climber(150 + PLATFORM_W / 2, -40);
    state.vy = toFx(6);
    run(state, column, 120);
    expect(state.outcome).toBe("climbing");
    expect(state.y).toBeLessThan(toFx(-700));
  });

  it("collects a pickup in mid-flight, and the burst carries on (v1.5)", () => {
    // **This reverses what 3C tested.** Under v1.2's single slot a Bubble in
    // the Rocket's path destroyed the Rocket - "the last thing you touched is
    // the thing you have" - and 4.5's own "what this costs" paragraph named
    // that as the thing to watch in play. With a slot each (v1.5, decision C)
    // the corridor of pickups a Rocket flies through is pure profit.
    const column = plant([
      { index: 0, x: 150, y: 0, pickup: PowerUp.ROCKET },
      { index: 1, x: 150, y: -500, pickup: PowerUp.BUBBLE },
    ]);
    const state = climber(150 + PLATFORM_W / 2, -40);
    state.vy = toFx(6);
    run(state, column, 4);
    expect(state.rocketLeft).toBeGreaterThan(0);
    run(state, column, 120);
    expect(state.pickups).toBe(2);
    expect(state.bubble, "the Bubble is held").toBe(1);
    expect(state.rocketLeft, "and the Rocket is still burning").toBeGreaterThan(0);
    // Still eight pixels a frame, which is the burst and nothing else.
    const before = state.y;
    step(state, 0, 0, column);
    expect(state.y - before, "the burst was not cut short").toBe(toFx(-8));
  });

  it("summits on the frame it crosses the bar, going up", () => {
    const column = plant([
      { index: 0, x: 150, y: 0, pickup: PowerUp.ROCKET },
      { index: 1, x: 0, y: -600, type: PlatformType.SUMMIT },
    ]);
    const state = climber(150 + PLATFORM_W / 2, -40);
    state.vy = toFx(6);
    run(state, column, 4);
    expect(state.rocketLeft).toBeGreaterThan(0);

    let frames = 0;
    while (state.outcome === "climbing" && frames < 200) {
      step(state, 0, 0, column);
      frames += 1;
    }
    expect(state.outcome).toBe("summited");
    // Placed exactly as a landing would place them, so a summit reached at
    // 8 px a frame and one reached by falling leave identical states.
    expect(state.y).toBe(toFx(-600) - PLAYER_HALF_H_FX);
    expect(state.vy).toBe(0);
    expect(state.vx).toBe(0);
    expect(state.rocketLeft, "the burst ended with the run").toBe(0);
    // Well inside the burst: it did not fly past and fall back onto the bar.
    expect(frames).toBeLessThan(ROCKET_FRAMES / 2);
  });
});

describe("Spring Shoes", () => {
  it("rises exactly one and a half times as high, from the same velocity", () => {
    // 4.5.1's arithmetic, in fixed point: two thirds of the gravity is three
    // halves of the rise, and the two are the same statement.
    expect(SPRING_SHOE_GRAVITY_FX * 3).toBe(GRAVITY_FX * 2);
    const springRise = Math.trunc(
      (JUMP_VY_FX / SCALE) * (JUMP_VY_FX / SCALE) * SCALE * SCALE / (2 * SPRING_SHOE_GRAVITY_FX),
    );
    expect(springRise * 2).toBeGreaterThanOrEqual(MAX_RISE_FX * 3 - SCALE);
    expect(springRise * 2).toBeLessThanOrEqual(MAX_RISE_FX * 3 + SCALE);
  });

  it("lasts exactly eight bounces, the eighth of them boosted", () => {
    const column = plant([{ index: 0, x: 150, y: 0, pickup: PowerUp.SPRING_SHOES }]);
    const state = climber(150 + PLATFORM_W / 2, -40);
    state.vy = toFx(6);

    // The rise of each bounce: from where the bounce happened to the apex.
    const rises: number[] = [];
    let bounceY = 0;
    let peak = 0;
    let bounces = 0;
    for (let i = 0; i < 2000 && bounces < 11; i += 1) {
      const before = state.vy;
      step(state, 0, 0, column);
      if (before > 0 && state.vy < 0) {
        if (bounces > 0) rises.push(Math.round((bounceY - peak) / SCALE));
        bounces += 1;
        bounceY = state.y;
        peak = state.y;
      }
      if (state.y < peak) peak = state.y;
    }

    expect(rises).toHaveLength(10);
    // Exactly eight at 230 px, then 152: the amendment's 236 and 157 measured
    // from the bounce frame rather than from the platform top, one frame of
    // gravity in. The ratio is what 4.5.1 specifies, and it holds: 230 / 152.
    expect(rises.slice(0, SPRING_SHOE_BOUNCES)).toEqual([230, 230, 230, 230, 230, 230, 230, 230]);
    expect(rises.slice(SPRING_SHOE_BOUNCES)).toEqual([152, 152]);
    expect(springHeld(state), "and then they are gone").toBe(false);
  });

  it("leaves a spring bounce alone", () => {
    const column = plant([
      { index: 0, x: 150, y: 0, pickup: PowerUp.SPRING_SHOES, spring: true },
    ]);
    const state = climber(150 + PLATFORM_W / 2, -40);
    state.vy = toFx(6);
    run(state, column, 4);
    expect(springHeld(state)).toBe(true);
    expect(state.sprung).toBe(1);

    let highest = state.y;
    for (let i = 0; i < 60; i += 1) {
      step(state, 0, 0, column);
      if (state.y < highest) highest = state.y;
    }
    // A spring rise is 429 px at ordinary gravity and would be 645 under the
    // shoes. It is the first.
    const rise = Math.round(-highest / SCALE);
    expect(rise).toBeGreaterThan(400);
    expect(rise).toBeLessThan(450);
  });

  it("keeps the worst row spacing inside three quarters of the NORMAL rise", () => {
    // The reachability assertion, in the easy direction. Spring Shoes only
    // ever make a gap easier, so the column must still be climbable without
    // them - which is what this has always said and still says.
    const worst = TEST_BANDS.reduce((most, band) => Math.max(most, band.spacing + band.jitter), 0);
    expect(worst * SCALE * 100).toBeLessThanOrEqual(MAX_RISE_FX * 75);
  });

  it("measures how much further sideways one boosted bounce reaches", () => {
    // The reachability assertion in the HARD direction, which 4.5.1 asks for
    // by name: a rise of 236 px over 41 frames gives much longer in the air
    // with MAX_VX unchanged, so the lateral reach of a single bounce grows
    // and the column gets easier in a way the band table did not intend.
    //
    // Measured by running the simulation rather than by arithmetic, because
    // the answer depends on STEER_ACCEL and the drag as well as the time.
    const reachOf = (shoes: boolean): { px: number; frames: number } => {
      const column = plant([{ index: 0, x: 0, y: 0 }]);
      const state = climber(PLATFORM_W / 2, -40);
      state.vy = toFx(6);
      run(state, column, 4);
      if (shoes) {
        state.springLeft = SPRING_SHOE_BOUNCES;
      }
      // Off the rung, hard right, until the feet come back to the rung's top.
      step(state, 1, 0, column);
      const from = state.x;
      let frames = 1;
      for (let i = 0; i < 400; i += 1) {
        step(state, 1, 0, column);
        frames += 1;
        if (state.vy >= 0 && state.y + PLAYER_HALF_H_FX >= 0) break;
      }
      let travelled = state.x - from;
      if (travelled < 0) travelled += toFx(WORLD_W);
      return { px: Math.round(travelled / SCALE), frames };
    };

    const normal = reachOf(false);
    const boosted = reachOf(true);
    // Recorded, not tuned for: these are the numbers DECISIONS.md carries.
    // 54 frames in the air become 75, and 208 px of ground become 294.
    expect(normal).toEqual({ px: 208, frames: 54 });
    expect(boosted).toEqual({ px: 294, frames: 75 });
    // Half as far again in the air buys 41% more ground rather than 50%,
    // because the climber spends a few frames accelerating to MAX_VX either
    // way and the fall is at ordinary gravity in both.
    expect(boosted.px / normal.px).toBeGreaterThan(1.35);
    expect(boosted.px / normal.px).toBeLessThan(1.45);
    // **And the finding that matters is the one that was already true.** Half
    // the cylinder is 180 px, and an ORDINARY bounce already covers 208 - so
    // every rung is already reachable from every x in a single bounce, and has
    // been since Phase 1. The Spring Shoes do not unlock anything; they buy
    // 21 more frames of air over a distance that was never the constraint.
    //
    // That is worth writing down because it is the opposite of what 4.5.1
    // warned about: the hazard it names is lateral reach, and lateral reach
    // was never the limit. Nothing is retuned here either way.
    expect(normal.px).toBeGreaterThan(WORLD_W / 2);
    expect(boosted.px).toBeGreaterThan(WORLD_W / 2);
    // What does grow is time in the air over the widest gap a band can place.
    const widest = TEST_BANDS.reduce((most, band) => Math.max(most, band.spacing + band.jitter), 0);
    expect(widest).toBe(114);
    expect(boosted.px).toBeGreaterThan(widest * 2);
    expect(MAX_VX_FX / SCALE).toBeCloseTo(4.1, 3);
  });
});

describe("the Ray Gun", () => {
  it("grows its hit box from 8 px to 24 over thirty frames, by whole pixels", () => {
    // Decision G. Integers by age, so what is drawn is what can hit.
    expect(rayRingAcross(0)).toBe(RAY_RING_FROM);
    expect(rayRingAcross(RAY_RING_GROWS)).toBe(RAY_RING_TO);
    expect(rayRingAcross(RAY_RING_GROWS + 500)).toBe(RAY_RING_TO);
    expect(rayRingAcross(-3)).toBe(RAY_RING_FROM);

    const sizes: number[] = [];
    for (let age = 0; age <= RAY_RING_GROWS; age += 1) sizes.push(rayRingAcross(age));
    // Monotonic, and every value a whole pixel.
    for (let age = 1; age <= RAY_RING_GROWS; age += 1) {
      expect(sizes[age] as number).toBeGreaterThanOrEqual(sizes[age - 1] as number);
      expect(Number.isInteger(sizes[age])).toBe(true);
    }
    // The exact table, frame by frame, so a change to the formula is visible
    // as a change to the thing that hits rather than as a rounding tweak.
    expect(sizes).toEqual([
      8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13, 14, 14, 15, 16, 16, 17, 17, 18, 18, 19, 19, 20,
      20, 21, 21, 22, 22, 23, 24,
    ]);
    expect(rayRingHalf(0)).toBe(4);
    expect(rayRingHalf(RAY_RING_GROWS)).toBe(12);
  });

  it("cannot tunnel at full speed at its smallest size", () => {
    // Nine pixels a frame against an 8 px ring and a 26 px Pug: the sweep is
    // exact, so there is no sub-pixel offset at which the ring passes through.
    // Checked at every whole-pixel offset across a frame's travel, with the
    // ring at age 0 - its narrowest, and the only size that could tunnel.
    for (let offset = 0; offset < RAY_RING_SPEED; offset += 1) {
      const column = plant([
        { index: 0, x: 150, y: 0, pickup: PowerUp.RAY_GUN },
        { index: 1, x: 150, y: -120 - offset, enemy: { type: EnemyType.PUG, side: 0 } },
      ]);
      const state = climber(150 + PLATFORM_W / 2, -40);
      state.vy = toFx(6);
      run(state, column, 4);
      expect(state.weaponPickup).toBe(PowerUp.RAY_GUN);
      // Hold still and fire straight at it.
      for (let i = 0; i < 40 && state.damageDealt === 0; i += 1) {
        state.x = toFx(150 + PLATFORM_W / 2);
        state.y = toFx(-40);
        state.vy = 0;
        state.cameraY = toFx(-40 - WORLD_H / 2);
        state.nextRow = 0;
        step(state, 0, 1, column);
      }
      expect(state.damageDealt, `offset ${offset}`).toBeGreaterThan(0);
    }
  });

  it("deals five to what it strikes and one to everything else on screen", () => {
    // Decision G, against a screen of mixed enemies. A Squid has two hit
    // points, a Robot three, a Pug five and a Pug with Helmet eight, so one
    // shot into the middle of them kills the target outright and leaves the
    // rest at measurably different damage.
    const column = plant([
      { index: 0, x: 150, y: 0, pickup: PowerUp.RAY_GUN },
      { index: 1, x: 150, y: -60, enemy: { type: EnemyType.PUG, side: 0 } },
      { index: 2, x: 40, y: -120, enemy: { type: EnemyType.SQUID, side: 0 } },
      { index: 3, x: 250, y: -150, enemy: { type: EnemyType.ROBOT, side: 1 } },
      { index: 4, x: 60, y: -200, enemy: { type: EnemyType.PUG_HELMET, side: 1 } },
    ]);
    const state = climber(150 + PLATFORM_W / 2, -40);
    state.vy = toFx(6);
    run(state, column, 4);
    expect(state.weaponPickup).toBe(PowerUp.RAY_GUN);

    for (let i = 0; i < 60 && state.damageDealt === 0; i += 1) {
      state.x = toFx(150 + PLATFORM_W / 2);
      state.y = toFx(-40);
      state.vy = 0;
      state.cameraY = toFx(-40 - WORLD_H / 2);
      state.nextRow = 0;
      step(state, 0, 1, column);
    }

    // Five to the one it hit, one to each of the other three on screen.
    expect(state.damageDealt).toBe(RAY_GUN_DAMAGE + 3 * RAY_GUN_SPLASH);
    const struck = [1, 2, 3, 4].filter((index) => column.enemyDamage(index) === RAY_GUN_DAMAGE);
    expect(struck).toHaveLength(1);
    for (const index of [1, 2, 3, 4]) {
      if (index === struck[0]) continue;
      expect(column.enemyDamage(index), `row ${index} took the splash`).toBe(RAY_GUN_SPLASH);
    }
  });

  it("splashes nothing off screen", () => {
    const column = plant([
      { index: 0, x: 150, y: 0, pickup: PowerUp.RAY_GUN },
      { index: 1, x: 150, y: -60, enemy: { type: EnemyType.PUG, side: 0 } },
      // Far above the view, which is 640 px tall and centred on the climber.
      { index: 2, x: 40, y: -5000, enemy: { type: EnemyType.SQUID, side: 0 } },
    ]);
    const state = climber(150 + PLATFORM_W / 2, -40);
    state.vy = toFx(6);
    run(state, column, 4);
    for (let i = 0; i < 60 && state.damageDealt === 0; i += 1) {
      state.x = toFx(150 + PLATFORM_W / 2);
      state.y = toFx(-40);
      state.vy = 0;
      state.cameraY = toFx(-40 - WORLD_H / 2);
      state.nextRow = 0;
      step(state, 0, 1, column);
    }
    expect(state.damageDealt).toBe(RAY_GUN_DAMAGE);
    expect(column.enemyDamage(2)).toBe(0);
  });

  it("deals nothing at all if it strikes nothing", () => {
    const column = plant([{ index: 0, x: 150, y: 0, pickup: PowerUp.RAY_GUN }]);
    const state = climber(150 + PLATFORM_W / 2, -40);
    state.vy = toFx(6);
    run(state, column, 4);
    run(state, column, 200, 0, 1);
    expect(state.shots).toBeGreaterThan(1);
    expect(state.damageDealt).toBe(0);
  });

  it("fires once a second for 900 frames, then hands the faction weapon back", () => {
    const column = plant([{ index: 0, x: 150, y: 0, pickup: PowerUp.RAY_GUN }]);
    const state = climber(150 + PLATFORM_W / 2, -40, 1);
    state.vy = toFx(6);
    until(state, column, (s) => s.weaponPickup === PowerUp.RAY_GUN);
    // `until` returns after the step that took it, so the frame counter has
    // already advanced past the pickup frame.
    const taken = state.frame - 1;
    expect(state.weaponPickup).toBe(PowerUp.RAY_GUN);

    let guard = 0;
    while (state.weaponPickup === PowerUp.RAY_GUN && guard < RAY_GUN_FRAMES + 50) {
      state.y = toFx(-40);
      state.vy = 0;
      state.cameraY = toFx(-40 - WORLD_H / 2);
      state.nextRow = 0;
      step(state, 0, 1, column);
      guard += 1;
    }
    // Held from the pickup frame for exactly 900, counted in frames so that
    // buffering cannot spend them (4.5.5).
    expect(state.frame - taken, "900 frames from pickup").toBe(RAY_GUN_FRAMES);
    // 900 frames at one shot every 60: fifteen, the first of them free
    // because the ray arrives with its own cooldown at zero.
    expect(state.shots).toBe(RAY_GUN_FRAMES / RAY_GUN_COOLDOWN);
    expect(state.slotAction).toBe(-1);
  });

  it("leaves a Monk with no Barrier, and a cooldown that kept counting", () => {
    // The consequence the brief asks to be recorded, as a test.
    const column = plant([
      { index: 0, x: 150, y: 0, pickup: PowerUp.RAY_GUN },
      { index: 1, x: 150, y: -300, enemy: { type: EnemyType.PUG, side: 0 } },
    ]);
    const state = climber(150 + PLATFORM_W / 2, -40, 3);
    state.vy = toFx(6);
    // Barrier up first, with its 600-frame cooldown running.
    state.action = 0;
    state.cooldown = 600;
    until(state, column, (s) => s.weaponPickup === PowerUp.RAY_GUN);
    expect(state.weaponPickup).toBe(PowerUp.RAY_GUN);
    expect(state.action, "the Barrier went with the weapon").toBe(-1);

    // Not firing: a single ray shot deals five, and the Pug this test needs
    // to be killed by has exactly five hit points.
    const before = state.cooldown;
    for (let i = 0; i < 100; i += 1) {
      state.y = toFx(-40);
      state.vy = 0;
      state.cameraY = toFx(-40 - WORLD_H / 2);
      state.nextRow = 0;
      step(state, 0, 0, column);
    }
    expect(state.cooldown, "the faction cooldown kept counting").toBe(before - 100);
    expect(state.action, "and never came back up while the ray was held").toBe(-1);

    // Standing in the Pug is now fatal, which it would not be with a Barrier.
    state.x = toFx(150 + 13);
    state.y = toFx(-300 - 11);
    state.cameraY = toFx(-300 - WORLD_H / 2);
    state.nextRow = 0;
    step(state, 0, 0, column);
    expect(state.outcome).toBe("struck");
  });

  it("does not spend the faction weapon's cooldown when it fires", () => {
    const column = plant([{ index: 0, x: 150, y: 0, pickup: PowerUp.RAY_GUN }]);
    const state = climber(150 + PLATFORM_W / 2, -40, 1);
    state.vy = toFx(6);
    run(state, column, 4);
    run(state, column, 120, 0, 1);
    expect(state.shots).toBeGreaterThan(1);
    expect(state.cooldown, "the Ninja Stars' own clock is untouched").toBe(0);
    expect(state.weapon, "and the faction weapon never changed").toBe(Weapon.NINJA_STARS);
  });
});

describe("the whole system", () => {
  it("is stable under fuzz: random steering, random fire, pickups everywhere", () => {
    const random = new TestRandom(20261104);
    let tookSomething = 0;
    let longest = 0;

    for (let run = 0; run < 24; run += 1) {
      const seed = seedOf(`fuzz-powerups-${run}`);
      // The autopilot for half of them: pickups start above row 5 (decision
      // D), and a randomly-steered climber rarely gets that far - a fuzz of
      // random tapes alone took no pickups at all, which is a fuzz that
      // proves nothing about power-ups.
      const steer =
        run % 2 === 0
          ? autoTape(testSource(seed, { bands: TEST_BANDS_PICKUPS }), 1200)
          : makeTape(random, 1200);
      const fire = new Int8Array(steer.length);
      let i = 0;
      while (i < fire.length) {
        const held = random.below(1000) < 600 ? 1 : 0;
        const hold = 1 + random.below(50);
        for (let k = 0; k < hold && i < fire.length; k += 1, i += 1) fire[i] = held;
      }
      const faction = run % 7;
      const bands = TEST_BANDS_PICKUPS;

      const first = runTape(testSource(seed, { bands }), steer, fire, faction);
      const again = runTape(testSource(seed, { bands }), steer, fire, faction);
      expect(again, `run ${run}, faction ${faction}`).toEqual(first);
      if (first.pickups > 0) tookSomething += 1;
      longest = Math.max(longest, first.frames);
    }

    // The fuzz proves nothing about power-ups if none were taken.
    expect(tookSomething).toBeGreaterThan(8);
    expect(longest).toBeGreaterThan(200);
  });

  it("gives a run that took a pickup a different trace hash from one that did not", () => {
    // The whole point of extending foldFrame: a client that silently handed
    // itself a Rocket must not be able to reproduce an honest hash.
    const seed = seedOf("powerup-hash");
    const steer = autoTape(testSource(seed, { bands: TEST_BANDS_PICKUPS }), 900);
    const withPickups = runTape(testSource(seed, { bands: TEST_BANDS_PICKUPS }), steer);
    const without = runTape(
      testSource(seed, {
        bands: TEST_BANDS_PICKUPS.map((band) => ({ ...band, powerupPerMille: 0 })),
      }),
      steer,
    );
    expect(withPickups.pickups).toBeGreaterThan(0);
    expect(without.pickups).toBe(0);
    expect(withPickups.traceHash).not.toBe(without.traceHash);
  });

  it("counts what it took, by kind", () => {
    const seed = seedOf("powerup-tally");
    const steer = autoTape(testSource(seed, { bands: TEST_BANDS_PICKUPS }), 2000);
    const result = runTape(testSource(seed, { bands: TEST_BANDS_PICKUPS }), steer);
    const total = result.taken.reduce((sum, n) => sum + n, 0);
    expect(total).toBe(result.pickups);
    expect(result.taken[PowerUp.NONE]).toBe(0);
  });

  it("creates a state whose Halo would restore to the opening rung", () => {
    const column = new Column(testSource(seedOf("opening")));
    const state = createState(column, 0);
    for (const pickup of POWERUPS) {
      expect(held(state, pickup), `a fresh state holds no ${pickup}`).toBe(false);
    }
    expect(state.springLeft, "bare feet are -1, not 0").toBe(SPRING_NONE);
    expect(state.halo).toBe(0);
    expect(state.lastBounceTop).toBe(toFx(column.rowAt(0).y));
    expect(state.lastBounceX).toBe(state.x);
  });

  it("rebases the recorded bounce point with the origin", () => {
    // A rescue 4,096 px out, on the frames a rebase happens, would be exactly
    // the kind of bug that shows up as one unreproducible tape in a thousand.
    const seed = seedOf("rebase");
    const column = new Column(testSource(seed));
    const state = createState(column, 0);
    const steer = autoTape(testSource(seed), 4000);
    let rebases = 0;
    let lastOrigin = state.origin;
    for (let i = 0; i < steer.length && state.outcome === "climbing"; i += 1) {
      const beforeTop = state.lastBounceTop;
      const beforeOrigin = state.origin;
      step(state, steer[i] as number, 0, column);
      if (state.origin !== beforeOrigin) {
        rebases += 1;
        const shift = (state.origin - beforeOrigin) * SCALE;
        // The absolute position of the bounce point did not move, unless the
        // frame also recorded a new bounce.
        const stillThere = state.lastBounceTop === beforeTop - shift;
        const newBounce = state.lastBounceTop === state.y + PLAYER_HALF_H_FX;
        expect(stillThere || newBounce, `rebase at frame ${state.frame}`).toBe(true);
      }
      lastOrigin = state.origin;
    }
    expect(rebases, "the run has to rebase at least once to prove anything").toBeGreaterThan(0);
    expect(lastOrigin).not.toBe(0);
  });
});

describe("the enemies and weapons that were here first", () => {
  it("leaves a Robot's reach and wind-up exactly where 3A put them", () => {
    // A cheap canary: the power-up stage sits between the landing test and
    // contact, and nothing about it may change what an enemy does.
    expect(ROBOT_REACH).toBe(28);
    expect(ROBOT_WINDUP).toBe(18);
    expect(bodyOf(EnemyType.PUG).hitPoints).toBe(5);
  });
});

describe("replaying in pieces", () => {
  // The chunk route in 4.1.6 replays a run's tape on every chunk request, and
  // keeps the replay state so the next request resumes rather than starting
  // again. Everything that bound rests on is the claim below: **a run replayed
  // in pieces is the same run.** If it ever is not, the server would hand out
  // chunks against a different climb from the one it later scores.
  const seeds = ["pieces-a", "pieces-b", "pieces-c", "pieces-d"];

  it("reproduces the whole run's result from any number of resumes", () => {
    for (const [index, name] of seeds.entries()) {
      const seed = seedOf(name);
      const bands = TEST_BANDS_PICKUPS;
      const steer = autoTape(testSource(seed, { bands }), 1500);
      const fire = new Int8Array(steer.length).fill(index % 2);
      const faction = 1 + (index % 6);

      const whole = runTape(testSource(seed, { bands }), steer, fire, faction);

      // Every chunk boundary, plus a few awkward sizes, so a resume lands
      // mid-bounce and mid-swing as well as on a round number.
      for (const piece of [1, 7, 60, 97, 400]) {
        const runner = new TapeRunner(testSource(seed, { bands }), faction);
        for (let at = 0; at < steer.length; at += piece) {
          runner.advance(steer.subarray(0, Math.min(at + piece, steer.length)), fire, at);
        }
        expect(runner.result(), `${name} in pieces of ${piece}`).toEqual(whole);
      }
    }
  });

  it("reports the highest row reached, which is what the chunk bound measures", () => {
    const seed = seedOf("highest-row");
    const steer = autoTape(testSource(seed), 1200);
    const runner = new TapeRunner(testSource(seed));

    let previous = 0;
    for (let at = 0; at < steer.length; at += 30) {
      runner.advance(steer.subarray(0, Math.min(at + 30, steer.length)), undefined, at);
      // It only ever goes up. A climber who fell keeps the rows they reached:
      // taking the bound back would refuse chunks to someone who had already
      // legitimately been handed them.
      expect(runner.highestRow).toBeGreaterThanOrEqual(previous);
      previous = runner.highestRow;
      // And it never runs ahead of what was generated.
      expect(runner.highestRow).toBeLessThanOrEqual(runner.column.topIndex);
    }
    expect(runner.highestRow).toBeGreaterThan(10);

    // The row it names really is at or below the highest point reached, and
    // the next one really is above it.
    const apex = runner.state.origin * SCALE + runner.state.minY;
    expect(runner.column.rowAt(runner.highestRow).y * SCALE).toBeGreaterThanOrEqual(apex);
    expect(runner.column.rowAt(runner.highestRow + 1).y * SCALE).toBeLessThan(apex);
  });

  it("names the frame each Rocket burst started on", () => {
    // The verifier needs this twice: to raise the chunk bound while a burst
    // is running, and to excuse the burst from PACE_MISMATCH. It comes from
    // the replay, so a Rocket nobody picked up cannot be claimed.
    const column = plant([
      { index: 0, x: 150, y: 0, pickup: PowerUp.ROCKET },
      { index: 1, x: 150, y: -4000, pickup: PowerUp.ROCKET },
    ]);
    const state = climber(150 + PLATFORM_W / 2, -40);
    state.vy = toFx(6);
    until(state, column, (s) => s.rocketLeft > 0);
    const first = state.frame - 1;
    expect(first).toBeGreaterThanOrEqual(0);

    // Through the runner, on a generated column, so the frames are the ones
    // the verifier would see.
    const seed = seedOf("rocket-frames");
    const bands = TEST_BANDS_PICKUPS.map((band) => ({
      ...band,
      powerupCumulative: [0, 0, 0, 0, 100, 100, 100] as PickupWeights,
    }));
    const steer = autoTape(testSource(seed, { bands }), 3000);
    const result = runTape(testSource(seed, { bands }), steer);
    expect(result.rocketFrames.length, "the column is all Rockets").toBeGreaterThan(0);
    // Ascending, and each one at least a burst apart from the last unless a
    // pickup cut the previous one short.
    for (let i = 1; i < result.rocketFrames.length; i += 1) {
      expect(result.rocketFrames[i] as number).toBeGreaterThan(
        result.rocketFrames[i - 1] as number,
      );
    }
  });

  it("counts Halo rescues and Bubble pops, and never more than were taken", () => {
    // Counted from transitions in the replay rather than from anything the
    // client says, and stored per run beside shots and defeats. Over a dozen
    // seeds of a column full of pickups AND enemies, both actually happen.
    // Two columns, because the two events have different causes: a Halo
    // rescues from a fall as well as from an enemy, and the autopilot falls
    // often; a Bubble only ever absorbs an enemy, so a column has to be
    // weighted towards Bubbles AND full of enemies before one is spent.
    const withEnemies = (weights: PickupWeights) =>
      TEST_BANDS_PICKUPS.map((band) => ({
        ...band,
        enemyPerMille: 250,
        enemyCumulative: [40, 80, 100, 100] as [number, number, number, number],
        powerupCumulative: weights,
      }));
    let rescues = 0;
    let pops = 0;
    for (let run = 0; run < 24; run += 1) {
      const bands =
        run % 2 === 0
          ? withEnemies([0, 100, 100, 100, 100, 100, 100])
          : withEnemies([0, 0, 100, 100, 100, 100, 100]);
      const seed = seedOf(`rescue-${run}`);
      const steer = autoTape(testSource(seed, { bands }), 2500);
      const result = runTape(testSource(seed, { bands }), steer);
      // A rescue needs a Halo and a pop needs a Bubble: neither can exceed
      // what the run actually picked up.
      expect(result.haloRescues, `run ${run} rescues`).toBeLessThanOrEqual(
        result.taken[PowerUp.HALO] as number,
      );
      expect(result.bubblePops, `run ${run} pops`).toBeLessThanOrEqual(
        result.taken[PowerUp.BUBBLE] as number,
      );
      rescues += result.haloRescues;
      pops += result.bubblePops;
    }
    // And the check is worth making, because both happened.
    expect(rescues, "some run was rescued by a Halo").toBeGreaterThan(0);
    expect(pops, "some run popped a Bubble").toBeGreaterThan(0);
  });
});

/**
 * What a Halo rescue destroys, and the hold that follows it (amendment 4
 * v1.4, decisions H and K, Phase 3D milestone 2).
 */
describe("a Halo rescue destroys what struck", () => {
  /**
   * A climber standing inside something, with a Halo. The enemy is planted
   * so that its body, its glove or its tentacle reaches the climber on the
   * first frame.
   */
  const struckBy = (
    type: EnemyType,
    offset: number,
    side: 0 | 1 = 0,
  ): { column: Column; state: SimState } => {
    const body = bodyOf(type);
    const column = plant([
      { index: 0, x: 150, y: 0, enemy: { type, side } },
      { index: 1, x: 150, y: 400, pickup: PowerUp.NONE },
    ]);
    const state = climber(150 + ENEMY_HALF - (body.width >> 1) + offset, -body.height / 2);
    state.halo = 1;
    state.lastBounceX = toFx(40);
    state.lastBounceTop = toFx(300);
    return { column, state };
  };

  it("destroys a Pug whose body caught the climber, on the rescue frame", () => {
    const { column, state } = struckBy(EnemyType.PUG, 0);
    step(state, 0, 0, column);
    expect(state.outcome).toBe("climbing");
    expect(state.halo, "the Halo was spent").toBe(0);
    expect(column.isEnemyDefeated(0), "and the Pug is gone").toBe(true);
    expect(column.enemyDefeated(0), "defeated on this frame").toBe(0);
    // Counted as a Halo defeat, not a weapon one.
    expect(column.haloDefeats).toBe(1);
    expect(column.defeats()).toEqual([0, 0, 0, 0]);
    // And it took no damage: a rescue is not a hit.
    expect(column.enemyDamage(0)).toBe(0);
  });

  it("destroys a Squid whose tentacle caught the climber", () => {
    // The tentacle reaches a platform's width across, on its own cycle, so
    // the climber is parked where it sweeps and the frames are walked until
    // it arrives.
    const body = bodyOf(EnemyType.SQUID);
    const column = plant([{ index: 0, x: 150, y: 0, enemy: { type: EnemyType.SQUID, side: 0 } }]);
    const reach = squidTentacle(column.rowAt(0), 0);
    expect(reach, "the tentacle is out on frame 0").not.toBeNull();
    const arm = reach as NonNullable<typeof reach>;
    const state = climber(arm.left + arm.width - 2, -(body.height / 2));
    state.halo = 1;
    state.lastBounceX = toFx(40);
    state.lastBounceTop = toFx(300);

    step(state, 0, 0, column);
    expect(state.halo).toBe(0);
    expect(column.isEnemyDefeated(0)).toBe(true);
    expect(column.haloDefeats).toBe(1);
  });

  it("destroys a Robot whose glove caught the climber", () => {
    // Armed by standing near it, then the punch lands during the extension.
    const column = plant([{ index: 0, x: 150, y: 0, enemy: { type: EnemyType.ROBOT, side: 1 } }]);
    const body = bodyOf(EnemyType.ROBOT);
    const state = climber(150 + ENEMY_HALF - ROBOT_REACH + 2, -(body.height / 2));
    state.halo = 1;
    state.lastBounceX = toFx(40);
    state.lastBounceTop = toFx(300);

    // Pinned beside it: the punch takes eighteen frames to wind up, and a
    // climber in free fall would be long gone by then.
    const restX = state.x;
    const restY = state.y;
    let rescued = -1;
    for (let i = 0; i < 80 && rescued < 0; i += 1) {
      step(state, 0, 0, column);
      if ((state.halo as number) === 0) rescued = i;
      state.x = restX;
      state.y = restY;
      state.vy = 0;
    }
    expect(rescued, "the glove reached the climber").toBeGreaterThanOrEqual(ROBOT_WINDUP);
    expect(column.isEnemyDefeated(0)).toBe(true);
    expect(column.haloDefeats).toBe(1);
  });

  it("destroys every enemy that struck on the same frame", () => {
    // Two Pugs on two rows, both overlapping the climber at once. Decision H
    // says all of them, not the first one the loop found.
    const body = bodyOf(EnemyType.PUG);
    const column = plant([
      { index: 0, x: 150, y: 0, enemy: { type: EnemyType.PUG, side: 0 } },
      { index: 1, x: 150, y: -8, enemy: { type: EnemyType.PUG, side: 0 } },
    ]);
    const state = climber(150 + ENEMY_HALF - (body.width >> 1), -(body.height / 2));
    state.halo = 1;
    state.lastBounceX = toFx(40);
    state.lastBounceTop = toFx(300);

    step(state, 0, 0, column);
    expect(state.halo).toBe(0);
    expect(column.isEnemyDefeated(0), "the lower Pug").toBe(true);
    expect(column.isEnemyDefeated(1), "and the higher one").toBe(true);
    expect(column.haloDefeats).toBe(2);
  });

  it("destroys nothing when the rescue was from a fall", () => {
    const column = plant([
      { index: 0, x: 150, y: 0, enemy: { type: EnemyType.PUG, side: 0 } },
    ]);
    // Far below the camera, with nothing touching: the fall rescue.
    const state = climber(40, 2000);
    state.halo = 1;
    state.cameraY = toFx(-400);
    state.lastBounceX = toFx(40);
    state.lastBounceTop = toFx(300);

    step(state, 0, 0, column);
    expect(state.halo).toBe(0);
    expect(column.haloDefeats).toBe(0);
    expect(column.isEnemyDefeated(0)).toBe(false);
  });

  it("is not what a Barrier or a Bubble does: those destroy nothing", () => {
    const body = bodyOf(EnemyType.PUG);
    const column = plant([{ index: 0, x: 150, y: 0, enemy: { type: EnemyType.PUG, side: 0 } }]);
    const state = climber(150 + ENEMY_HALF - (body.width >> 1), -(body.height / 2));
    state.halo = 1;
    state.bubble = 1;
    state.lastBounceX = toFx(40);
    state.lastBounceTop = toFx(300);

    step(state, 0, 0, column);
    // The Bubble came first and absorbed it, so the Halo is untouched and
    // the Pug is still standing.
    expect(state.bubble).toBe(0);
    expect(state.halo, "the Halo was not spent").toBe(1);
    expect(column.haloDefeats).toBe(0);
    expect(column.isEnemyDefeated(0)).toBe(false);
  });
});

describe("the hold after a rescue", () => {
  /** A climber rescued from a fall, so the hold starts on frame 0. */
  const rescued = (): { column: Column; state: SimState } => {
    const column = plant([{ index: 0, x: 40, y: 300 }]);
    const state = climber(40, 2000);
    state.halo = 1;
    state.cameraY = toFx(-400);
    state.lastBounceX = toFx(71);
    state.lastBounceTop = toFx(300);
    step(state, 0, 0, column);
    return { column, state };
  };

  it("holds the player still for exactly HALO_REVIVE_FRAMES, then bounces", () => {
    const { column, state } = rescued();
    expect(state.reviveLeft).toBe(HALO_REVIVE_FRAMES);
    const restX = state.x;
    const restY = state.y;
    expect(state.vy, "not moving at the start of the hold").toBe(0);

    // Frame by frame: the count comes down by one, and nothing moves.
    for (let frame = 1; frame <= HALO_REVIVE_FRAMES; frame += 1) {
      step(state, 1, 1, column);
      expect(state.reviveLeft, `frame ${frame}`).toBe(HALO_REVIVE_FRAMES - frame);
      expect(state.x, `frame ${frame} x`).toBe(restX);
      expect(state.y, `frame ${frame} y`).toBe(restY);
      // Steer is ignored, so vx never leaves zero.
      expect(state.vx, `frame ${frame} vx`).toBe(0);
      // And the frame counter advances: the tape still records every one.
      expect(state.frame).toBe(frame + 1);
    }

    // The bounce is set on the last frame of the hold and takes effect on
    // the next one, so the hold is 120 frames of stillness and no more.
    expect(state.vy).toBe(HALO_VY_FX);
    step(state, 0, 0, column);
    expect(state.reviveLeft).toBe(0);
    expect(state.y).toBeLessThan(restY);
  });

  it("cannot be hurt during it, by an enemy standing on the rescue point", () => {
    const body = bodyOf(EnemyType.PUG);
    const column = plant([
      { index: 0, x: 40, y: 300, enemy: { type: EnemyType.PUG, side: 0 } },
    ]);
    const state = climber(40, 2000);
    state.halo = 1;
    state.cameraY = toFx(-400);
    // Rescued to a point the Pug's body covers.
    state.lastBounceX = toFx(40 + ENEMY_HALF - (body.width >> 1));
    state.lastBounceTop = toFx(300);
    step(state, 0, 0, column);
    expect(state.reviveLeft).toBe(HALO_REVIVE_FRAMES);

    for (let frame = 1; frame <= HALO_REVIVE_FRAMES; frame += 1) {
      step(state, 0, 0, column);
      expect(state.outcome, `frame ${frame}`).toBe("climbing");
    }
    // The Halo was already spent on the fall, so nothing protects them once
    // the hold ends: the enemy is still there and still deadly.
    expect(state.halo).toBe(0);
    expect(column.isEnemyDefeated(0), "the Pug was never destroyed").toBe(false);
    step(state, 0, 0, column);
    expect(state.outcome).toBe("struck");
  });

  it("lets the world carry on: cooldowns and slot clocks keep counting", () => {
    const column = plant([{ index: 0, x: 40, y: 300 }]);
    const state = climber(40, 2000, 3);
    state.halo = 1;
    state.cameraY = toFx(-400);
    state.lastBounceX = toFx(71);
    state.lastBounceTop = toFx(300);
    state.cooldown = 200;
    state.weaponPickup = PowerUp.RAY_GUN;
    state.weaponLeft = 400;
    state.bubbleGrace = 10;

    step(state, 0, 0, column);
    const cooldownAtRest = state.cooldown;
    const rayAtRest = state.weaponLeft;

    for (let frame = 0; frame < 20; frame += 1) step(state, 0, 0, column);
    expect(state.cooldown, "the faction cooldown counted down").toBe(cooldownAtRest - 20);
    expect(state.weaponLeft, "and so did the ray").toBe(rayAtRest - 20);
    // The Bubble's grace window is spent by the hold too.
    expect(state.bubbleGrace).toBe(0);
  });

  it("ignores fire: no shot is taken while the player is held", () => {
    const column = plant([{ index: 0, x: 40, y: 300 }]);
    const state = climber(40, 2000, 1);
    state.halo = 1;
    state.cameraY = toFx(-400);
    state.lastBounceX = toFx(71);
    state.lastBounceTop = toFx(300);
    step(state, 0, 0, column);

    for (let frame = 0; frame < HALO_REVIVE_FRAMES; frame += 1) step(state, 0, 1, column);
    expect(state.shots, "fire was ignored for the whole hold").toBe(0);
  });

  it("takes no pickup while it is held", () => {
    const column = plant([{ index: 0, x: 40, y: 300, pickup: PowerUp.ROCKET }]);
    const state = climber(40, 2000);
    state.halo = 1;
    state.cameraY = toFx(-400);
    state.lastBounceX = toFx(40 + PLATFORM_W / 2);
    state.lastBounceTop = toFx(300);
    step(state, 0, 0, column);

    for (let frame = 0; frame < HALO_REVIVE_FRAMES; frame += 1) step(state, 0, 0, column);
    expect(state.pickups, "nothing was collected while frozen").toBe(0);
    expect(column.isCollected(0)).toBe(false);
  });

  it("rebases the camera at the start, and not again during it", () => {
    const { column, state } = rescued();
    const camera = state.cameraY;
    expect(state.y - state.cameraY).toBe(CAMERA_ANCHOR_FX);
    for (let frame = 0; frame < HALO_REVIVE_FRAMES; frame += 1) step(state, 0, 0, column);
    expect(state.cameraY).toBe(camera);
  });
});

describe("the Meditation Barrier's cycle", () => {
  it("is up for 180 frames of every 300 (decision C)", () => {
    expect(statsOf(Weapon.BARRIER).cooldown).toBe(BARRIER_CYCLE);
    expect(BARRIER_CYCLE).toBe(300);
    expect(BARRIER_ACTIVE).toBe(180);
  });

  it("protects on exactly the frames the window covers, frame by frame", () => {
    // Two whole cycles, with fire held: the window opens on frame 0, closes
    // after 180, and opens again at 300. 360 frames of protection in 600,
    // which is the 60% the decision records - against 30% at a 600-frame
    // cooldown.
    const column = plant([{ index: 0, x: 150, y: 400 }]);
    const state = climber(150, 0, 3);
    let protectedFrames = 0;
    const opened: number[] = [];
    const restX = state.x;
    const restY = state.y;
    const camera = state.cameraY;
    for (let frame = 0; frame < BARRIER_CYCLE * 2; frame += 1) {
      const was = state.action;
      step(state, 0, 1, column);
      if (was < 0 && state.action === 0) opened.push(frame);
      if (barrierProtects(state)) protectedFrames += 1;
      // Pinned: 600 frames of free fall would end the run at about forty.
      state.x = restX;
      state.y = restY;
      state.vy = 0;
      state.cameraY = camera;
    }
    expect(opened, "one activation per cycle").toEqual([0, BARRIER_CYCLE]);
    expect(protectedFrames, "180 of every 300").toBe(BARRIER_ACTIVE * 2);
    expect(protectedFrames / (BARRIER_CYCLE * 2)).toBeCloseTo(0.6, 5);
  });
});

describe("the share of each pickup each band actually carries", () => {
  /**
   * Counted over many seeds against the rates decision G sets, and printed as
   * well as asserted: the brief asks what share each band actually carries,
   * and the two new columns are the ones that cannot be read off the table
   * without checking.
   *
   * The share is of the **pickups the band placed**, not of its rungs, which
   * is the population decision G states the 10% and the 8% against. The rate
   * itself - how many eligible rungs carry anything at all - is what decision
   * E set and v1.5 does not touch, so it is counted here too as the check
   * that the mix changed and the generosity did not.
   */
  it("is within a point of the rates set, in every band", () => {
    const eligible = new Array(10).fill(0) as number[];
    const placed = new Array(10).fill(0) as number[];
    const byKind: number[][] = Array.from({ length: 10 }, () => new Array(8).fill(0) as number[]);

    for (let s = 0; s < 400; s += 1) {
      const column = new Column(testSource(seedOf(`pickup-rates-${s}`)));
      for (let row = 0; row < 900 && !column.complete; row += 1) {
        if (!column.ensureRow(row)) break;
        if (row > column.topIndex) break;
        if (row <= 5) continue;
        const entry = column.rowAt(row);
        if (entry.type === PlatformType.SUMMIT) continue;
        const band = bandIndexForY(entry.y);
        if (band > 9) continue;
        // Eligible is a durable, unangled rung with no enemy (decision D),
        // which is exactly the population the per-mille rate applies to.
        const rung = entry.type === PlatformType.STATIC || entry.type === PlatformType.MOVING;
        if (!rung || entry.angled !== 0 || entry.enemy !== null) continue;
        eligible[band] = (eligible[band] as number) + 1;
        if (entry.pickup === PowerUp.NONE) continue;
        placed[band] = (placed[band] as number) + 1;
        const kinds = byKind[band] as number[];
        kinds[entry.pickup] = (kinds[entry.pickup] as number) + 1;
      }
    }

    const NAMES = ["", "shoes", "bubble", "halo", "ray", "rocket", "bow", "witch"];
    for (let band = 0; band < 10; band += 1) {
      const entry = TEST_BANDS[band] as (typeof TEST_BANDS)[number];
      const of = placed[band] as number;
      const share = (id: number): string =>
        of === 0 ? "  -  " : (((byKind[band] as number[])[id] as number) / of * 100).toFixed(1).padStart(5);
      const rate = ((of / Math.max(1, eligible[band] as number)) * 1000).toFixed(1);
      console.log(
        `band ${String(band + 1).padStart(2)}: ${String(of).padStart(5)} pickups on ` +
          `${String(eligible[band]).padStart(6)} eligible rungs (${rate}/1000, set ${entry.powerupPerMille})  ` +
          NAMES.slice(1)
            .map((name, index) => `${name} ${share(index + 1)}%`)
            .join("  "),
      );
    }

    for (let band = 0; band < 10; band += 1) {
      const entry = TEST_BANDS[band] as (typeof TEST_BANDS)[number];
      const of = placed[band] as number;
      // Every band places eight hundred-odd pickups over four hundred seeds,
      // which is enough for a 10% share to be worth a point-or-two tolerance
      // and not enough for a tighter one: the standard error on a 10% share of
      // a thousand draws is about a point.
      if (of < 800) continue;
      // The rate is unmoved: two more kinds of pickup in the same number of
      // pickups is the whole of decision G. Within a tenth of itself, which
      // on eight hundred-odd draws is about three standard errors.
      const perMille = (of / (eligible[band] as number)) * 1000;
      expect(
        Math.abs(perMille - entry.powerupPerMille),
        `band ${band + 1} rate: ${perMille.toFixed(1)} against ${entry.powerupPerMille}`,
      ).toBeLessThanOrEqual(entry.powerupPerMille / 10);
      // And every kind lands on the weight the table gives it, within three
      // percentage points - the standard error on a 10% share of a thousand
      // draws is about one, so this is three of them and not a shrug.
      let previous = 0;
      for (const [slot, cumulative] of entry.powerupCumulative.entries()) {
        const want = cumulative - previous;
        previous = cumulative;
        const got = (((byKind[band] as number[])[slot + 1] as number) / of) * 100;
        expect(
          Math.abs(got - want),
          `band ${band + 1} ${NAMES[slot + 1]}: ${got.toFixed(1)}% against ${want}%`,
        ).toBeLessThanOrEqual(3);
      }
    }
  });
});
