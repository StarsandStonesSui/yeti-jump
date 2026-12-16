/**
 * Power-ups (amendment 4.5, Phase 3C, extended by 3E).
 *
 * The constants, the pickup's geometry and the small pure functions the
 * simulation needs. Everything that *happens* lives in `sim.ts` (the slots'
 * effects on movement and on dying) and `combat.ts` (the three weapon
 * pickups), because a power-up is not a system of its own: it is a modifier on
 * systems that are already there, and putting its effects beside the rules it
 * modifies is what keeps the stage order readable.
 *
 * **Nothing here draws from a PRNG stream.** Placement does, once per row,
 * from the power-up stream's two draws that `column.ts` has been taking and
 * throwing away since Phase 2 - which is why adding power-ups cannot move a
 * platform or an enemy. Everything a *player* does is free: taking a pickup, a
 * bounce under Spring Shoes, a Halo rescue, every Ray Gun shot and every one
 * of the Tiny Witch's automatic shots are decided by arithmetic on the frame
 * and the state (ground rule 4).
 *
 * **One slot per power-up** (amendment 4 v1.5, decision C). v1.2 had one
 * ability slot plus the Halo, so a Rocket destroyed the shoes a player had
 * just taken. Now Spring Shoes, a Bubble, a Rocket and a Halo each have a slot
 * of their own and may all be held at once, and the three weapon pickups - the
 * Ray Gun, the Crossbow and the Tiny Witch - share one weapon slot between
 * them, where the newest replaces the one held.
 */
import { GRAVITY_FX, JUMP_VY_FX, PLATFORM_W, type PickupWeights } from "./constants.js";
import { SCALE, toFx } from "./fixed.js";

/**
 * The seven pickups, in the order the band table weights them.
 *
 * `NONE` is 0 so a row with no pickup and an empty weapon slot are the same
 * falsy value, and so the `Row` field costs nothing to add.
 *
 * The Crossbow and the Tiny Witch are **appended** rather than slotted in
 * beside the Ray Gun, deliberately: these ids are written into
 * `fixtures/powerups.json` and read back by `powerupPlacement.test.ts`, so
 * renumbering an existing pickup would move every recorded column without
 * moving a single row. Appending leaves bands 1 and 2 byte-identical, which
 * is Phase 3E's ground rule 3.
 */
export const PowerUp = {
  NONE: 0,
  SPRING_SHOES: 1,
  BUBBLE: 2,
  HALO: 3,
  RAY_GUN: 4,
  ROCKET: 5,
  /** A weapon pickup (4.5.6, v1.5, decision E). */
  CROSSBOW: 6,
  /** A weapon pickup, and a companion (4.5.7, v1.5, decision F). */
  TINY_WITCH: 7,
} as const;
export type PowerUp = (typeof PowerUp)[keyof typeof PowerUp];

/** Every pickup that can be placed, in band-table order. For tests and tools. */
export const POWERUPS: readonly PowerUp[] = [
  PowerUp.SPRING_SHOES,
  PowerUp.BUBBLE,
  PowerUp.HALO,
  PowerUp.RAY_GUN,
  PowerUp.ROCKET,
  PowerUp.CROSSBOW,
  PowerUp.TINY_WITCH,
];

/**
 * Which pickup a roll in [0, 100) lands on, from a band's cumulative weights.
 *
 * The same shape as `pickEnemy`: null when the band's weights do not reach the
 * roll, which is how a band that places no Ray Gun places none rather than
 * placing something else. Weights that sum to less than 100 leave the rest of
 * the range empty on purpose.
 *
 * **Bands 1 and 2 are unchanged by the two new pickups** (v1.5, decision G):
 * their weights reach 100 at the Rocket, so the two entries appended after it
 * repeat 100 and can never be selected. That is what keeps those bands
 * byte-identical in the fixture rather than merely close to it.
 */
export const pickPowerUp = (roll: number, cumulative: PickupWeights): PowerUp | null => {
  for (let i = 0; i < cumulative.length; i += 1) {
    if (roll < (cumulative[i] as number)) return POWERUPS[i] as PowerUp;
  }
  return null;
};

// --- The pickup on its rung (decision C, grown by v1.5's decision D) --------

/**
 * How much bigger an uncollected pickup is than it used to be, as a numerator
 * over two (v1.5, decision D). Half again.
 */
const PICKUP_GROWTH_NUM = 3;
const PICKUP_GROWTH_DEN = 2;

/**
 * A pickup's box: **wider than its rung**, 30 px tall, centred on it.
 *
 * It was 62 x 20 - exactly the rung, flush with it - and that was a measured
 * decision rather than a generous one: a 20 px box centred on a 62 px platform
 * is collected from only 55% of the positions a 28 px climber can land in, so
 * nearly half of all landings on a pickup's own rung would take nothing, which
 * is "I touched it and nothing happened", the one sentence amendment 4.5 v1.2
 * exists to delete.
 *
 * **v1.5's decision D grows the art by half and the box with it**, because
 * pickups were not visible enough and a pickup drawn bigger than it can be
 * collected would be a worse lie than one drawn too small. So the box is now
 * 94 x 30 and **overhangs the rung by 16 px either side**: a climber who
 * misses the rung may still take the pickup, which is the whole of "collected
 * from further away".
 *
 * **94 rather than 93.** Half again of 62 is 93, which cannot be centred on 62
 * in whole pixels - it would need a half-pixel of overhang on each side, and a
 * half-pixel in a collision box is a half-pixel of divergence waiting for a
 * host that rounds the other way. The height needs no such rounding: 20 x 3/2
 * is exactly 30.
 *
 * **The renderer owes this a drawing.** What is hittable must be visible, so a
 * rung carrying a pickup is lit across the whole box rather than only under the
 * icon (Phase 3C milestone 4, widened in 3E).
 */
const PICKUP_H_BEFORE = 20;

/**
 * How far the box overhangs its rung on each side, in whole pixels.
 *
 * Half again of 62 is 93, which is 31 px of overhang to share between two
 * sides; this rounds that **up** to 16, which is what makes the width 94 and
 * the box symmetric. Rounding up rather than down because the decision is
 * about being collected from further away, and a pixel in that direction is
 * the direction asked for.
 *
 * Exported because the renderer places the lit bar from the same number, and a
 * second copy of this arithmetic in the render layer is how a drawn box and a
 * real one drift apart.
 */
export const PICKUP_OVERHANG =
  ((PLATFORM_W * PICKUP_GROWTH_NUM) / PICKUP_GROWTH_DEN - PLATFORM_W + 1) >> 1;

export const PICKUP_W = PLATFORM_W + PICKUP_OVERHANG * 2;
export const PICKUP_H = (PICKUP_H_BEFORE * PICKUP_GROWTH_NUM) / PICKUP_GROWTH_DEN;

/**
 * Left edge of a pickup on a rung at `platformX`, whole pixels, unwrapped.
 *
 * Negative on a rung near the seam, which every caller already handles: the
 * collection test wraps it and the renderer draws all three seam copies.
 */
export const pickupLeft = (platformX: number): number => platformX - PICKUP_OVERHANG;

/** Top edge of a pickup standing on a rung at `rowY`, whole pixels. */
export const pickupTop = (rowY: number): number => rowY - PICKUP_H;

// --- Spring Shoes (4.5.1) ---------------------------------------------------

/**
 * Two thirds of `GRAVITY`, which is what makes the rise exactly 1.5x (4.5.1).
 *
 * Written as the fraction rather than as the amendment table's 0.28, for two
 * reasons. The relationship **is** the definition - a rise is
 * `JUMP_VY * JUMP_VY / 2g`, so two thirds of the gravity is three halves of
 * the rise, and a literal would let one drift from the other if GRAVITY were
 * ever retuned. And core keeps every non-integer literal in `constants.ts`
 * (`purity.test.ts`), which a 0.28 here would break.
 *
 * The two agree exactly at the shipped value: GRAVITY_FX is 27,525, two
 * thirds of it is 18,350, and `toFx(0.28)` is 18,350.
 */
export const SPRING_SHOE_GRAVITY_FX = Math.trunc((GRAVITY_FX * 2) / 3);
/** Bounces, not frames, so buffering cannot spend them (4.5.1). */
export const SPRING_SHOE_BOUNCES = 8;

/**
 * What `springLeft` holds when no Spring Shoes are worn.
 *
 * **-1 rather than 0**, and the reason is the off-by-one that makes eight
 * bounces mean eight boosted rises: the count is checked **before** it is
 * spent, so the eighth boosted rise happens while the count is already zero.
 * A zero sentinel could not tell that rise from no shoes at all, and the
 * player would be given seven.
 *
 * It is the same convention `SimState.action` uses for "no action in progress",
 * so the shape is already in the file rather than new to it.
 */
export const SPRING_NONE = -1;

// --- Halo (4.5.2) ------------------------------------------------------------

/** What a rescue gives back: a normal bounce from the recorded point. */
export const HALO_VY_FX = JUMP_VY_FX;

/**
 * Frames the player is held at the rescue point before that bounce
 * (amendment 4 v1.4, decision K). Two seconds at 60 Hz.
 *
 * A rescue used to be instantaneous: the climber was put back on a platform
 * hundreds of pixels below, with the camera rebased around them, already
 * rising. The owner's complaint is that there is no moment to work out where
 * you are. So the world carries on - enemies, moving platforms, cooldowns and
 * every slot's timer all keep counting, the Tiny Witch keeps firing (4.5.7) -
 * and the player alone is still, safe, and not listened to.
 *
 * **Frames, and spent at the end of the frame**, so a pause cannot buy any of
 * them back: a paused frame never runs, which is the same property the weapon
 * slot's duration and the Bubble's grace window have.
 */
export const HALO_REVIVE_FRAMES = 120;

// --- Bubble (4.5.3) ----------------------------------------------------------

/**
 * Frames a Bubble lasts from collection (amendment 4 v1.7, decision C).
 *
 * **Thirty seconds.** The Bubble was the one slot with no clock at all: taken
 * on the first rung it could be carried to the summit unspent, which made it
 * the only power-up whose value did not depend on when it was found.
 *
 * Collecting another while one is held refreshes it to the full 1,800, which
 * is 4.5's rule for every slot but the Halo and which this is the first
 * version where it does anything - v1.6's decision D settled the behaviour
 * while the refresh was still a no-op.
 *
 * **Frames, spent at the end of the frame**, exactly like the weapon slot's
 * duration: a paused frame never runs, so buffering cannot spend one of them.
 */
export const BUBBLE_FRAMES = 1800;

/**
 * Frames enemy contact is ignored after a Bubble pops (decision H).
 *
 * Without it a pop is worth almost nothing: the player is usually still inside
 * the enemy's box on the next frame, so the shield would absorb one hit and the
 * run would end on the following one.
 */
export const BUBBLE_GRACE_FRAMES = 30;

// --- Rocket (4.5.4) ----------------------------------------------------------

/** Fixed, not an impulse: gravity does not apply for the whole burst. */
export const ROCKET_VY_FX = toFx(-8);
export const ROCKET_FRAMES = 250;
/** 2,000 px, 200 m. Stated because the chunk burst in 4.5.4 is sized from it. */
export const ROCKET_RISE_PX = 8 * ROCKET_FRAMES;

// --- Ray Gun (4.5.5, decision G) --------------------------------------------

/** Frames from pickup. Counted in frames, so buffering cannot spend them. */
export const RAY_GUN_FRAMES = 900;
/** One shot a second. */
export const RAY_GUN_COOLDOWN = 60;
/** To the enemy the ring strikes. */
export const RAY_GUN_DAMAGE = 5;
/** To every other living enemy on screen, on the same frame. */
export const RAY_GUN_SPLASH = 1;

/**
 * How fast the ring flies.
 *
 * **Nine pixels a frame**, proposed per decision G "in line with the faction
 * projectiles" and set between them rather than at either end: the Ninja Stars
 * travel at 10, the Agent Pistol at 12 and the Flintlock at 16, while the
 * Balloon Animal crawls at 6. The ring is the one projectile whose *flight* is
 * the mechanic - it grows threefold on the way, and its splash rewards letting
 * it reach a crowd - so it has to be slow enough to watch cross the screen and
 * fast enough not to be outrun by a spring bounce at 19 px a frame.
 */
export const RAY_RING_SPEED = 9;

/** The ring's hit box, across, at age 0 and from `RAY_RING_GROWS` on. */
export const RAY_RING_FROM = 8;
export const RAY_RING_TO = 24;
/** Frames it takes to grow from one to the other. */
export const RAY_RING_GROWS = 30;

/**
 * The ring's width in whole pixels at `age` frames old (decision G).
 *
 * Integers by age, so what is drawn is what can hit and both sides compute the
 * same number: 8 px at birth, 24 from frame 30, and `8 + (16 * age) / 30`
 * truncated in between. The truncation is the specification, not a rounding
 * convenience - a renderer that rounded instead would draw a ring one pixel
 * wider than the one that hits, on eight frames in thirty.
 */
export const rayRingAcross = (age: number): number => {
  if (age <= 0) return RAY_RING_FROM;
  if (age >= RAY_RING_GROWS) return RAY_RING_TO;
  return RAY_RING_FROM + Math.trunc(((RAY_RING_TO - RAY_RING_FROM) * age) / RAY_RING_GROWS);
};

/**
 * Half the ring's width, which is what the sweep grows an enemy box by.
 *
 * `>> 1` rather than `/ 2`: `rayRingAcross` is odd on some frames, and a
 * half-pixel in a hit box is a half-pixel of divergence waiting for a host
 * that rounds the other way.
 */
export const rayRingHalf = (age: number): number => rayRingAcross(age) >> 1;

// --- Crossbow (4.5.6, v1.5, decision E) --------------------------------------

/** Frames from pickup. A minute, four times the Ray Gun's fifteen seconds. */
export const CROSSBOW_FRAMES = 3600;

// --- Tiny Witch (4.5.7, v1.5, decision F) ------------------------------------

/** Frames from pickup. The same minute the Crossbow gets. */
export const TINY_WITCH_FRAMES = 3600;

// --- The weapon slot (v1.5, decision C) --------------------------------------

/**
 * The three pickups that share the weapon slot, in `PowerUp` order.
 *
 * A list rather than a range check, because the ids are not contiguous - the
 * Rocket sits between the Ray Gun and the Crossbow - and a `>= RAY_GUN`
 * comparison would quietly put the Rocket in the weapon slot the first time
 * anyone wrote one.
 */
export const WEAPON_PICKUPS: readonly PowerUp[] = [
  PowerUp.RAY_GUN,
  PowerUp.CROSSBOW,
  PowerUp.TINY_WITCH,
];

/**
 * Whether a pickup goes in the weapon slot (4.5, v1.5, decision C).
 *
 * It is a predicate rather than a comparison at each call site because this is
 * the rule that makes "one weapon at a time, and the newest replaces the one
 * held" true, and a missing case somewhere would quietly let a player carry
 * two weapons or let a Bubble displace a Crossbow.
 */
export const isWeaponPickup = (pickup: PowerUp): boolean =>
  pickup === PowerUp.RAY_GUN || pickup === PowerUp.CROSSBOW || pickup === PowerUp.TINY_WITCH;

// --- Durations ---------------------------------------------------------------

/**
 * What a pickup's slot starts at when it is taken.
 *
 * Bounces for the Spring Shoes, frames for the Bubble, the Rocket and all
 * three weapon pickups, and a single charge for the Halo. The units differ
 * per slot and the HUD's draining ring hides that on purpose (decision H):
 * "how much is left" is the only question the player is asking.
 *
 * **The Bubble is frames since v1.7's decision C**, where it was one charge.
 * The charge is still one - `state.bubble` - and what this returns is the
 * clock beside it, which is what fills `state.bubbleLeft` and what the HUD
 * ring divides by.
 */
export const pickupDuration = (pickup: PowerUp): number => {
  if (pickup === PowerUp.SPRING_SHOES) return SPRING_SHOE_BOUNCES;
  if (pickup === PowerUp.BUBBLE) return BUBBLE_FRAMES;
  if (pickup === PowerUp.HALO) return 1;
  if (pickup === PowerUp.ROCKET) return ROCKET_FRAMES;
  if (pickup === PowerUp.RAY_GUN) return RAY_GUN_FRAMES;
  if (pickup === PowerUp.CROSSBOW) return CROSSBOW_FRAMES;
  if (pickup === PowerUp.TINY_WITCH) return TINY_WITCH_FRAMES;
  return 0;
};

/** Half the pickup's box, in fx, for the swept overlap test. */
export const PICKUP_HALF_W_FX = (PICKUP_W >> 1) * SCALE;
export const PICKUP_HALF_H_FX = (PICKUP_H >> 1) * SCALE;
