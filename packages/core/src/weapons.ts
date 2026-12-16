/**
 * Weapons (amendment 4.7, Phase 3B).
 *
 * Numbers, tables and the pure functions over them. Nothing here reads or
 * writes `SimState`: `combat.ts` does that, and `sim.ts` decides when.
 *
 * Integer and fixed-point only, like the rest of core. There is no
 * `Math.sqrt` anywhere: aiming uses an exact integer square root (`isqrt`
 * below) and every comparison that can be made on squared distances is.
 */
import { MAX_VX_FX, PLATFORM_W, PLAYER_HALF_W, WORLD_W_FX } from "./constants.js";
import { SCALE } from "./fixed.js";
import type { PowerUp } from "./powerups.js";

/**
 * One weapon per faction (amendment 4.7.4). The ids lined up with the faction
 * ids for the first six and that was **never** relied on anywhere: the
 * mapping is the table below. The seventh is the proof - **Milly is faction 7
 * and the Baguette is weapon 10**, because the three weapon pickups took 7, 8
 * and 9 before a seventh faction existed. A weapon derived from a faction id
 * by arithmetic would have been right for six and wrong for this one.
 *
 * Core has no dependencies, so it cannot import `@cosmic-jump/shared`'s faction
 * list to check the two against each other; `tools/assets/test/characters.test.ts`
 * is where that cross-check lives, because it may import both.
 */
export const Weapon = {
  NONE: 0,
  NINJA_STARS: 1,
  FLINTLOCK: 2,
  BARRIER: 3,
  SWORD: 4,
  AGENT_PISTOL: 5,
  BALLOON: 6,
  /**
   * The Ray Gun (4.5.5). **Not a faction weapon**: no faction maps to it, and
   * `weaponOf` can never return it. It is here because what it *is*, is a
   * weapon - a pickup is how you get it, not what it does - and putting it in
   * the enum is what lets `fight` treat "which weapon is firing" as one
   * question with one answer.
   */
  RAY_GUN: 7,
  /**
   * The Crossbow (4.5.6, v1.5). A weapon pickup, like the Ray Gun, and like
   * the Ray Gun it **replaces the faction weapon** while it is held.
   */
  CROSSBOW: 8,
  /**
   * The Tiny Witch (4.5.7, v1.5). A weapon pickup that **does not** replace
   * the faction weapon: she fights beside it, and she is the only weapon in
   * the table with `auto` set.
   */
  TINY_WITCH: 9,
  /**
   * The Baguette (4.7.4, v1.9, decision B). The **Milly faction's** weapon,
   * and the seventh faction weapon, so it is reached through
   * `WEAPON_FOR_FACTION` rather than through the weapon slot.
   *
   * It is 10 rather than 7 because the enum is append-only: the three pickups
   * took 7, 8 and 9 before a seventh faction existed, and renumbering so that
   * the faction weapons stayed contiguous would move the ids the Ray Gun, the
   * Crossbow and the Tiny Witch already have. Nothing derives a weapon from a
   * faction id by arithmetic (see `WEAPON_FOR_FACTION`), so there is nothing
   * for the gap to break.
   */
  BAGUETTE: 10,
  /**
   * The Snowball (amendment 6, decision B). The **Lofi faction's** weapon, and
   * the eighth faction weapon, reached through `WEAPON_FOR_FACTION`.
   *
   * **An exact twin of the Ninja Stars**: the same damage, the same cooldown,
   * the same speed, no pierce, a projectile, not `auto` - row 11 of
   * `WEAPON_STATS` is row 1 copied, and `weapons.test.ts` asserts the two rows
   * are equal rather than restating the numbers, so they cannot drift apart.
   * Only the art differs, and the art is not in here.
   *
   * It is its own id rather than a second faction pointed at `NINJA_STARS`
   * because the id is what the client reads to choose art (`WEAPON_ART_ID`)
   * and what a sound is keyed by: sharing the id would mean a Ninja Frog
   * throwing snowballs or Lofi throwing shuriken, which is the one thing a
   * twin must not do. Nothing derives a weapon from a faction by arithmetic,
   * so an eleventh row costs nothing anywhere else.
   */
  SNOWBALL: 11,
} as const;
export type Weapon = (typeof Weapon)[keyof typeof Weapon];

/**
 * Faction id to weapon. Faction ids are simulation data - the faction is in
 * the tape precisely because it picks the weapon - so core owns this table.
 * The faction *names* live in `@cosmic-jump/shared`, because those are only ever
 * displayed.
 */
export const WEAPON_FOR_FACTION: readonly Weapon[] = [
  Weapon.NONE, // 0 none
  Weapon.NINJA_STARS, // 1 Ninja
  Weapon.FLINTLOCK, // 2 Pirate
  Weapon.BARRIER, // 3 Monk
  Weapon.SWORD, // 4 Knight
  Weapon.AGENT_PISTOL, // 5 Secret Agent
  Weapon.BALLOON, // 6 Clown
  Weapon.BAGUETTE, // 7 Milly (v1.9, decision A)
  Weapon.SNOWBALL, // 8 Lofi (amendment 6, decision A)
];

export const weaponOf = (factionId: number): Weapon =>
  (WEAPON_FOR_FACTION[factionId] ?? Weapon.NONE) as Weapon;

export interface WeaponStats {
  /** Hit points removed per hit. */
  readonly damage: number;
  /** Frames between shots while fire is held, counted from the shot. */
  readonly cooldown: number;
  /** Projectile velocity in whole px per frame. Zero for a melee weapon. */
  readonly speed: number;
  /** Enemies a projectile passes through before stopping. */
  readonly pierce: number;
  /** Whether firing produces a projectile at all. */
  readonly projectile: boolean;
  /**
   * Fires without the fire input held (4.7.4's `auto` column, v1.5).
   *
   * The column has been in the amendment's table since v1.1 with nothing
   * using it; the Tiny Witch is the first and, so far, the only weapon that
   * sets it. An `auto` weapon has a cooldown of its own, fires on the first
   * frame that cooldown is zero and a target exists, and the fire stream is
   * never consulted for it - which is what keeps the tape format unchanged.
   */
  readonly auto: boolean;
}

/**
 * Amendment 4.7.4's table. **Damage and cooldown are given**; projectile
 * speeds are proposals, as the amendment says. The Balloon Animal's cooldown
 * is the whole cycle - 60 frames crafting then 240 cooling down - because
 * that is how long it is until the weapon may act again.
 */
export const WEAPON_STATS: readonly WeaponStats[] = [
  { damage: 0, cooldown: 0, speed: 0, pierce: 0, projectile: false, auto: false }, // NONE
  { damage: 1, cooldown: 20, speed: 10, pierce: 0, projectile: true, auto: false }, // Ninja Stars
  { damage: 5, cooldown: 180, speed: 16, pierce: 0, projectile: true, auto: false }, // Flintlock
  // 300 rather than the design doc's 600, from v1.4's decision C. See below.
  { damage: 100, cooldown: 300, speed: 0, pierce: 0, projectile: false, auto: false }, // Barrier
  { damage: 10, cooldown: 180, speed: 0, pierce: 0, projectile: false, auto: false }, // Sword
  { damage: 3, cooldown: 60, speed: 12, pierce: 0, projectile: true, auto: false }, // Agent Pistol
  { damage: 8, cooldown: 300, speed: 6, pierce: 1, projectile: true, auto: false }, // Balloon
  // The ring's damage is its PRIMARY damage; the splash is applied separately
  // by `stepProjectiles`, because it is not a property of the thing that flies.
  { damage: 5, cooldown: 60, speed: 9, pierce: 0, projectile: true, auto: false }, // Ray Gun
  // The Crossbow (4.5.6, v1.5, decision E). Every number given: the heaviest
  // single shot in the game, the slowest to come back, the fastest in flight,
  // and the only pierce outside the Balloon Animal's.
  { damage: 12, cooldown: 150, speed: 18, pierce: 1, projectile: true, auto: false }, // Crossbow
  // The Tiny Witch (4.5.7, v1.5, decision F). The three numbers 4.7.4
  // proposed, now confirmed, plus pierce 0 - and the only `auto` in the table.
  { damage: 1, cooldown: 24, speed: 9, pierce: 0, projectile: true, auto: true }, // Tiny Witch
  // The Baguette (4.7.4, v1.9, decision B). Every number given, which is a
  // first for a faction weapon: the six before it carry proposed speeds.
  // 4 damage every 45 frames is 5.33 a second, the highest sustained rate of
  // any faction weapon against a single enemy, and it buys that with no
  // pierce, no splash and no protection.
  { damage: 4, cooldown: 45, speed: 11, pierce: 0, projectile: true, auto: false }, // Baguette
  // The Snowball (amendment 6, decision B). **The Ninja Stars' row, copied**:
  // 1 damage every 20 frames at 10 px a frame, no pierce. Written out rather
  // than referenced so the table stays a table of literals like every other
  // row; the test that matters compares it to row 1 field by field.
  { damage: 1, cooldown: 20, speed: 10, pierce: 0, projectile: true, auto: false }, // Snowball
];

export const statsOf = (weapon: Weapon): WeaponStats => WEAPON_STATS[weapon] as WeaponStats;

/** Frames the attack pose and the muzzle flash are shown after a shot. */
export const MUZZLE_FRAMES = 8;

// --- The weapon slot (4.5, v1.5, decision C) ---------------------------------

/**
 * The weapon a pickup in the weapon slot is, or `NONE` for an empty slot.
 *
 * A table from the pickup id rather than arithmetic, for the reason
 * `WEAPON_FOR_FACTION` gives: the two enums happen not to line up at all, and
 * a mapping derived by addition would be right today and wrong the first time
 * either list grew.
 *
 * Only three pickups appear here, and `isWeaponPickup` in `powerups.ts` is the
 * predicate that decides which; everything else maps to `NONE`.
 */
export const WEAPON_FOR_PICKUP: readonly Weapon[] = [
  Weapon.NONE, // NONE
  Weapon.NONE, // Spring Shoes
  Weapon.NONE, // Bubble
  Weapon.NONE, // Halo
  Weapon.RAY_GUN, // Ray Gun
  Weapon.NONE, // Rocket
  Weapon.CROSSBOW, // Crossbow
  Weapon.TINY_WITCH, // Tiny Witch
  // The Baguette is not here and never will be: it is a faction weapon, not
  // a pickup. There is no Baguette on a rung.
];

/** The weapon a held pickup is, or `NONE`. */
export const weaponOfPickup = (pickup: PowerUp): Weapon =>
  (WEAPON_FOR_PICKUP[pickup] ?? Weapon.NONE) as Weapon;

/**
 * Whether a weapon in the slot **displaces the faction weapon** while it is
 * held (4.5.5, 4.5.6), as against fighting beside it (4.5.7).
 *
 * The Ray Gun and the Crossbow replace; the Tiny Witch does not. That one
 * boolean is the whole difference between the two kinds of weapon pickup, and
 * it is asked in four places - what the fire button fires, which action field
 * a Monk's barrier lives in, what the HUD shows, and what the climber's hand
 * holds - so it is named once.
 */
export const replacesFactionWeapon = (weapon: Weapon): boolean =>
  weapon === Weapon.RAY_GUN || weapon === Weapon.CROSSBOW;

// --- The Tiny Witch's station (4.5.7, v1.5, decision F) ----------------------

/**
 * Where she hovers, as an offset from the climber's centre in whole pixels.
 *
 * **Above the shoulder, on the side away from the facing**, which is the
 * decision's wording and also the only placement that keeps her out of the
 * way: a companion on the facing side sits between the player and the thing
 * they are steering at, and a companion directly overhead covers the rung
 * they are aiming for.
 *
 * 20 px across clears the climber's own 14 px half-width with room to spare,
 * so she never overlaps the character art; 24 px up puts her at the top of a
 * 36 px box - shoulder height is the middle of it, and she hovers above that.
 *
 * Whole pixels, converted once, because her position is folded into the trace
 * hash and two engines must agree on it exactly.
 */
export const WITCH_OFFSET_X = 20;
export const WITCH_OFFSET_Y = 24;
export const WITCH_OFFSET_X_FX = WITCH_OFFSET_X * SCALE;
export const WITCH_OFFSET_Y_FX = WITCH_OFFSET_Y * SCALE;

/** How big she is drawn, across, in world pixels. Display only. */
export const WITCH_DRAW_PX = 22;

/**
 * Her horizontal position in fx, from the climber's and their facing.
 *
 * The arithmetic lives here rather than in `sim.ts` so that `combat.ts` can
 * fire her shots from where she is without importing a value from `sim.ts` -
 * which would be a runtime import cycle, since `sim.ts` imports `combat.ts`.
 * `sim.ts` wraps both of these in `SimState`-shaped helpers for everyone else.
 *
 * One wrap is always enough: the offset is 20 px against a world 360 wide.
 */
export const witchXFx = (xFx: number, facing: -1 | 1): number => {
  let x = xFx - facing * WITCH_OFFSET_X_FX;
  if (x < 0) x += WORLD_W_FX;
  else if (x >= WORLD_W_FX) x -= WORLD_W_FX;
  return x;
};

/** Her vertical position in fx, as an offset from the same origin as `y`. */
export const witchYFx = (yFx: number): number => yFx - WITCH_OFFSET_Y_FX;

// --- Meditation Barrier (4.7.5) ---------------------------------------------

/** 2 x player width, given. */
export const BARRIER_RADIUS = PLAYER_HALF_W * 2 * 2;
/** Frames the circle is up. Protection and damage both last exactly this long. */
export const BARRIER_ACTIVE = 180;
/**
 * Frames from one activation to the next (amendment 4 v1.4, decision C).
 *
 * **300, down from the design doc's 600.** The active window is unchanged at
 * 180, so the circle is now up for 180 frames of every 300: a Monk is immune
 * to enemies **60% of the time, against 30% before**. That is the consequence
 * the owner asked to have written down, and it is a large one - the Barrier
 * is the only faction weapon that protects, and this doubles the share of the
 * climb it protects for.
 *
 * It is the same number as `WEAPON_STATS[BARRIER].cooldown` and is asserted
 * against it, rather than being read from the table at each call site: the
 * cycle is a fact about the Barrier that the 180 has to be compared against,
 * and two numbers that must agree are worth naming once.
 */
export const BARRIER_CYCLE = 300;

// --- Two-handed Sword (4.7.6) -----------------------------------------------

/** 1.5 x player width. Confirmed in v1.2, so the arc table depends on it. */
export const SWORD_REACH = 42;
/** One arc segment per frame, which is why this and the table are one number. */
export const SWORD_SWING = 12;

/**
 * The arc, 12 o'clock down to 6 o'clock on the player's facing side, as a
 * literal table of (dx, dy) at the reach radius.
 *
 * Written out rather than computed, because `Math.sin` is exactly the kind of
 * host-dependent floating point core exists to avoid (amendment 4.7.6). A
 * left-facing swing negates dx, which is why only one side is here.
 *
 * Generated once as `(round(42 sin(pi i / 12)), -round(42 cos(pi i / 12)))`
 * for i = 0..12; `weapons.test.ts` checks every entry against that formula so
 * a typo in thirteen hand-copied pairs cannot survive.
 */
export const SWORD_ARC: readonly (readonly [number, number])[] = [
  [0, -42],
  [11, -41],
  [21, -36],
  [30, -30],
  [36, -21],
  [41, -11],
  [42, 0],
  [41, 11],
  [36, 21],
  [30, 30],
  [21, 36],
  [11, 41],
  [0, 42],
];

/** How thick the blade is, for the swept test. A starting point. */
export const SWORD_BLADE = 8;

// --- Balloon Animal (4.7.7) -------------------------------------------------

/** Frames spent crafting before the animal is released. */
export const BALLOON_CRAFT = 60;
/** Frames of cooldown after the release. 60 + 240 is the weapon's cooldown. */
export const BALLOON_COOLDOWN = 240;

export const BalloonModel = {
  BIRD: 0,
  DOG: 1,
  GIRAFFE: 2,
} as const;
export type BalloonModel = (typeof BalloonModel)[keyof typeof BalloonModel];

/**
 * Which animal, mixed from the frame the craft began and the number of shots
 * already fired (amendment 4.7.7).
 *
 * **It deliberately does not draw from a PRNG stream.** Firing depends on
 * player input, so a draw here would make every stream's position depend on
 * how often the player fired, and every row generated afterwards would shift.
 * Both multiplications go through `Math.imul` and the result through `>>> 0`
 * before the modulo, exactly as the PRNG does, so the arithmetic is identical
 * on every engine.
 */
export const balloonModel = (craftStartFrame: number, shotCount: number): BalloonModel =>
  ((((Math.imul(craftStartFrame, 2654435761) ^ Math.imul(shotCount, 40503)) >>> 0) %
    3) as BalloonModel);

/** The dog travels at twice the player's top speed (4.7.7). */
export const BALLOON_DOG_SPEED_FX = MAX_VX_FX * 2;

// --- Projectiles (4.7.3) ----------------------------------------------------

/**
 * How many projectiles may be in the air at once.
 *
 * **Twelve, up from eight** (amendment 4 v1.6, decision C). Eight was chosen
 * in 3B as twice the worst case of the weapons then specified - the
 * fastest-firing was Ninja Stars at one shot per 20 frames, a star at
 * 10 px/frame crosses the 640 px view in 64 frames, so at most four could be
 * alive - and the bound was unreachable. v1.5 made it reachable: the Tiny
 * Witch fires every 24 frames **beside** a faction weapon firing on its own
 * clock (4.5.7), and a player whose own weapon went silent because a
 * companion had filled the air had no way to know why.
 *
 * Twelve is measured rather than doubled for its own sake. **The Tiny Witch
 * alone never has more than two shots in the air**, which `combat.test.ts`
 * measures over seven planted configurations including the furthest corner of
 * the view: her shots travel at 9 px a frame and are removed at an enemy, a
 * side edge (v1.6, decision B) or the edge of the view, none of which is more
 * than about 350 px from the climber - under 40 frames, against the 24 she
 * fires on. So ten of the twelve are left for the player's own weapon, and
 * the fastest faction weapon can keep at most four alive.
 *
 * **When it is full the shot does not happen and the cooldown is not spent**,
 * so the weapon stays ready and fires on the first frame a slot frees. The
 * alternative - dropping the oldest - makes a projectile vanish in mid-air,
 * which reads as a bug to the player and would be one to debug. That rule is
 * also, word for word, 4.5.7's "when the cap is full she waits", which is why
 * she needed no rule of her own.
 */
export const MAX_PROJECTILES = 12;

/**
 * Half the projectile's collision box, in whole pixels.
 *
 * The swept test treats the projectile as a point and grows the enemy's box
 * by this instead (a Minkowski sum), which is the same answer with one
 * rectangle rather than two and no second swept shape to reason about.
 */
export const PROJECTILE_HALF = 3;

/** Frames a projectile lives before it is removed whatever else happens. */
export const PROJECTILE_LIFETIME = 180;

/**
 * One projectile in flight. Positions are fx; `y` is an offset from
 * `SimState.origin` and is rebased with everything else.
 */
export interface Projectile {
  /** fx, wrapped into [0, WORLD_W). */
  x: number;
  /** fx, offset from origin. */
  y: number;
  vx: number;
  vy: number;
  /** Which weapon fired it, for drawing. */
  kind: Weapon;
  /** Balloon model, or 0. Drawing only. */
  model: number;
  damage: number;
  /** Enemies it may still pass through. Counts down; below zero it is gone. */
  pierce: number;
  /** The frame it was fired, for the lifetime check. */
  born: number;
  /**
   * Where it was fired from, in fx and offset from origin like `y`. The
   * giraffe's neck is drawn from here to the tip; nothing in the simulation
   * reads it, which is why it is not in the trace hash.
   */
  anchorX: number;
  anchorY: number;
}

// --- Aiming (4.7.1) ---------------------------------------------------------

/**
 * Exact integer square root, bit by bit.
 *
 * **This is the chosen aiming method**, over a fixed table of unit vectors.
 * A table needs an angle to index it by, and getting an angle from a vector
 * needs `atan2` or a search through the table's own ratios; the square root
 * needs neither, is exact, and has no table to generate or keep in step with
 * a reach that might change. The arithmetic is shifts, comparisons and
 * subtraction, so it ports to any integer language unchanged and cannot
 * differ between engines.
 *
 * Returns `floor(sqrt(n))` for n >= 0. The loop starts at the highest power
 * of four not above n, so it runs at most 16 times for the values aiming
 * produces.
 */
export const isqrt = (n: number): number => {
  if (n <= 0) return 0;
  let bit = 1;
  while (bit * 4 <= n) bit *= 4;
  let root = 0;
  let rest = n;
  while (bit !== 0) {
    if (rest >= root + bit) {
      rest -= root + bit;
      root = (root >> 1) + bit;
    } else {
      root >>= 1;
    }
    bit >>= 2;
  }
  return root;
};

/**
 * Sub-pixel steps the direction is measured in before the square root.
 *
 * `isqrt` floors, and at short range that floor is a large share of a small
 * number: aiming at a target eight pixels away, `isqrt(80)` is 8 against a
 * true 8.944, and the shot leaves 12% too fast. Measuring the separation in
 * 64ths of a pixel first makes the floor's share 64 times smaller, so the
 * speed holds to a fortieth of a pixel a frame at any range.
 *
 * It costs nothing: a separation is at most a few hundred pixels, so the
 * squares stay under 3 x 10^8 and the numerator under 2 x 10^10 - well inside
 * the integers a double holds exactly, though a port needs 64-bit here.
 */
export const AIM_PRECISION = 64;

/**
 * A velocity of `speedFx` fx per frame pointing from (0,0) towards (dx, dy).
 *
 * `dx` and `dy` are **whole pixels**, deliberately: the target has to be on
 * screen, so the separation is at most a few hundred. Taking the direction in
 * full fx would square numbers in the tens of millions for no gain, since the
 * direction is only ever as precise as the pixel positions it came from -
 * `AIM_PRECISION` buys the accuracy that actually matters for far less.
 *
 * The speed is in **fx** rather than whole pixels because not every weapon's
 * is a whole number: the Balloon Animal's dog travels at 2 x `MAX_VX`, which
 * is 8.2 px a frame.
 *
 * With no direction at all - the target exactly on the player's centre - it
 * fires straight up, which is also what no target at all does (4.7.1).
 */
export const aimAt = (dx: number, dy: number, speedFx: number): { vx: number; vy: number } => {
  const fx = dx * AIM_PRECISION;
  const fy = dy * AIM_PRECISION;
  const distance = isqrt(fx * fx + fy * fy);
  if (distance === 0) return { vx: 0, vy: -speedFx };
  return {
    vx: Math.trunc((fx * speedFx) / distance),
    vy: Math.trunc((fy * speedFx) / distance),
  };
};

/** Straight up, for a shot with nothing to aim at (4.7.1). */
export const aimUp = (speedFx: number): { vx: number; vy: number } => ({
  vx: 0,
  vy: -speedFx,
});

/** A weapon's projectile speed in fx. The dog's is the one exception (4.7.7). */
export const speedFxOf = (weapon: Weapon): number => statsOf(weapon).speed * SCALE;

/**
 * How long an action lasts, in frames. `SimState.action` counts from 0 to
 * this and then goes back to -1.
 */
export const actionFrames = (weapon: Weapon): number => {
  if (weapon === Weapon.BARRIER) return BARRIER_ACTIVE;
  if (weapon === Weapon.SWORD) return SWORD_SWING;
  if (weapon === Weapon.BALLOON) return BALLOON_CRAFT;
  if (weapon === Weapon.NONE) return 0;
  return MUZZLE_FRAMES;
};

/** Half a platform, which is the widest an enemy can be. Used by the tests. */
export const ENEMY_MAX_WIDTH = PLATFORM_W >> 1;
