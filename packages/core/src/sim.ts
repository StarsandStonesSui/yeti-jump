/**
 * Simulation state and step function (spec 3.5).
 *
 * The ten numbered stages below are executed in exactly this order on every
 * frame. There is no sub-frame horizontal sweep, no landing tolerance and no
 * coyote time: anything of that kind would have to be reproduced exactly by the
 * verifier.
 */
import { Column, PlatformType, type Row } from "./column.js";
import { barrierProtects, fight } from "./combat.js";
import { type Hazard, armRobots, enemyContact, touches } from "./contact.js";
import {
  ANGLED_VX_FX,
  CAMERA_ANCHOR_FX,
  CULL_MARGIN_FX,
  FLAME_DELAY_FRAMES,
  FLAME_SETBACK_PX,
  FLAME_START_PX,
  FLAME_VY_FX,
  GRAVITY_FX,
  JUMP_VY_FX,
  MAX_FRAMES,
  MAX_VX_FX,
  MAX_VY_DOWN_FX,
  NEUTRAL_DRAG_FX,
  PLATFORM_H,
  PLATFORM_W,
  PLAYER_HALF_H_FX,
  PX_PER_METRE,
  SPRING_VY_FX,
  STEER_ACCEL_FX,
  TURN_ASSIST,
  WORLD_H_FX,
  WORLD_W_FX,
} from "./constants.js";
import { SCALE, devChecksEnabled, rebaseDelta, toFx } from "./fixed.js";
import { overlapsHorizontally } from "./geometry.js";
import { Mode, hasFlame } from "./modes.js";
import {
  BUBBLE_GRACE_FRAMES,
  HALO_REVIVE_FRAMES,
  HALO_VY_FX,
  PICKUP_H,
  PICKUP_W,
  PowerUp,
  ROCKET_VY_FX,
  SPRING_NONE,
  SPRING_SHOE_GRAVITY_FX,
  isWeaponPickup,
  pickupDuration,
  pickupLeft,
  pickupTop,
} from "./powerups.js";
import {
  type Projectile,
  Weapon,
  replacesFactionWeapon,
  statsOf,
  weaponOf,
  weaponOfPickup,
  witchXFx,
  witchYFx,
} from "./weapons.js";

export { overlapsHorizontally };

/**
 * Amendment 2.2, extended by Phase 3A and again by 3D. A run is climbing
 * until it is not, and how it ended matters: "struck" is an enemy, "thorny" a
 * landing on a thorny platform (4.4.2), and both are told apart from a fall
 * because they are different mistakes and the result screen says so.
 *
 * **"thorny" is a new outcome rather than a second kind of fall**, by the
 * same argument 3A made for "struck": a player who stepped on something is
 * owed a different sentence from one who missed. Everything that filters on
 * an outcome treats it as an ending, and nothing treats it as a fall.
 *
 * **"burned" is the Rising Flame** (amendment 5): the Cinder climb's fire
 * reached the player. A sixth ending for the same reason as the last two - it
 * is a different mistake, and the only one a player makes by standing still.
 */
export type Outcome = "climbing" | "fell" | "summited" | "struck" | "thorny" | "burned";

export interface SimState {
  /** Integer frame counter. */
  frame: number;
  /**
   * Which weapon the run is carrying, from the tape's faction (Phase 3B).
   * Fixed for the whole run: the faction is in the tape header, not the
   * stream, so it cannot change mid-climb.
   */
  weapon: Weapon;
  /** Frames until the weapon may act again. Zero is ready. */
  cooldown: number;
  /**
   * Frames elapsed in the current weapon action, or -1 when there is none.
   * One field covers all four shapes of action - a muzzle flash, a 12-frame
   * swing, a 180-frame barrier and a 60-frame balloon craft - because each
   * weapon knows its own length (`actionFrames`) and nothing else needs to.
   */
  action: number;
  /** -1 or 1. The sign of vx, unchanged while vx is 0, starting right (4.7.6). */
  facing: -1 | 1;
  /** Shots fired this run. Mixed into the balloon model, so it is simulation. */
  shots: number;
  /** Hit points dealt this run. In the trace hash so combat cannot drift. */
  damageDealt: number;
  /** Live projectiles, at most MAX_PROJECTILES of them. */
  projectiles: Projectile[];
  /** fx, wrapped into [0, WORLD_W). */
  x: number;
  /** Whole-pixel origin for every vertical field below (spec 3.1 rebasing). */
  origin: number;
  /** fx offset from origin. */
  y: number;
  vx: number;
  vy: number;
  /** fx offset from origin; monotonically decreasing. */
  cameraY: number;
  /** fx offset from origin; highest point ever reached. */
  minY: number;
  outcome: Outcome;
  /** Lowest row index not yet culled. */
  nextRow: number;

  // --- The power-up slots (amendment 4.5, Phase 3C; v1.5, decision C) ------

  /**
   * Boosted rises the Spring Shoes have left, or `SPRING_NONE` (-1) when none
   * are worn (4.5.1).
   *
   * **A slot of its own** since v1.5: before it, the shoes shared one field
   * with the Rocket and the Ray Gun and could be destroyed by either.
   *
   * The -1 sentinel is the off-by-one that makes eight bounces mean eight
   * boosted rises: the count is checked **before** it is spent, so the eighth
   * rise happens while the count already reads zero, and a zero sentinel
   * could not tell that rise from bare feet.
   */
  springLeft: number;
  /**
   * 1 while a Bubble is held (4.5.3). One charge, so a count would only ever
   * be one, and the grace window after a pop is `bubbleGrace` below.
   */
  bubble: 0 | 1;
  /**
   * Frames that charge has left, zero when none is held (v1.7, decision C).
   *
   * **Two fields for one slot**, as the weapon slot already is: `bubble` is
   * *what* is held and this is *how long*, exactly as `weaponPickup` and
   * `weaponLeft` are. They move together - taking a Bubble sets both, a pop
   * and an expiry clear both - and `bubble === 1` is true exactly while
   * `bubbleLeft > 0`.
   *
   * It is folded into the trace hash, which the brief asks for by name: a
   * Bubble that expired on a different frame in two engines is a shield that
   * absorbed a different hit, and that has to be a hash difference rather
   * than a leaderboard entry three weeks later.
   */
  bubbleLeft: number;
  /**
   * Frames left of a Rocket's burst, zero when none is flying (4.5.4).
   *
   * Unlike the other slots this one is **both the holding and the running**:
   * a Rocket fires the instant it is taken and is spent by its own thrust, so
   * "held" and "burning" are the same state and there is nothing to hold
   * afterwards.
   */
  rocketLeft: number;
  /** 1 while a Halo is held. One at a time (4.5.2, owner decision B). */
  halo: 0 | 1;
  /**
   * The weapon pickup in the weapon slot - a Ray Gun, a Crossbow or a Tiny
   * Witch - or NONE (4.5, v1.5, decision C).
   *
   * **One slot for the three of them**, because three weapons genuinely
   * cannot be carried at once, and the newest replaces the one held. This is
   * the only place v1.2's replacement rule survives.
   */
  weaponPickup: PowerUp;
  /** Frames left of it. All three are held for a fixed time. */
  weaponLeft: number;
  /** Frames enemy contact is ignored after a Bubble popped (decision H). */
  bubbleGrace: number;
  /** Pickups taken this run. In the trace hash, so collection cannot drift. */
  pickups: number;
  /**
   * Whether the current ascent came from a spring platform.
   *
   * Spring Shoes reduce the gravity on a **normal** bounce's rise and leave a
   * spring bounce alone (4.5.1), and by the second frame of a rise there is
   * nothing in `vy` to say which it was. Recorded at the landing, read while
   * rising, and in the trace hash because it decides the next forty frames of
   * movement.
   */
  sprung: 0 | 1;
  /** Where the last bounce happened: x in fx, wrapped. For a Halo (4.5.2). */
  lastBounceX: number;
  /**
   * The platform top the last bounce came off, as an fx offset from origin.
   *
   * A position, not a reference to a row: the rung may have been a vanishing
   * one, or been culled, and the rescue still puts the player back there
   * (4.5.2). Rebased with `origin` like every other vertical field.
   */
  lastBounceTop: number;
  /**
   * The **weapon slot's** own cooldown, which is never the faction weapon's
   * (4.5.5, widened in v1.5).
   *
   * Whichever of the three weapon pickups holds the slot uses this pair, and
   * `cooldown`/`action` always belong to the faction weapon. That is what
   * makes two things true at once: a Ray Gun or a Crossbow fires on its own
   * clock while the faction weapon's keeps counting down underneath, so the
   * Barrier is ready the moment the pickup expires; and a Tiny Witch fires on
   * her own clock *beside* a faction weapon firing on its.
   *
   * Only one weapon can ever hold the slot, so one pair serves all three.
   */
  slotCooldown: number;
  /** The weapon slot's own action, for the attack pose, the muzzle and the cast. */
  slotAction: number;

  // --- New platforms and the revive hold (amendment 4 v1.4, Phase 3D) ------

  /**
   * Frames left of the hold after a Halo rescue (decision K). Zero when the
   * player is playing.
   *
   * While it is positive the player does not move and cannot be hurt, steer
   * and fire are ignored, and the world carries on around them. The rescue
   * bounce is set on the frame it reaches zero, so it happens on the frame
   * after the hold rather than inside it.
   */
  reviveLeft: number;
  /**
   * Bounces taken off an angled rung, and undersides struck on a solid one.
   *
   * **Counters rather than flags, and in the trace hash** (the brief asks for
   * exactly this). A deflection shows up in `vx` and a solid strike in `vy`
   * and `y`, all of which are already folded - but only as a value that some
   * other sequence of frames could also have produced. Counting the *events*
   * is what makes two replays that disagree about whether a bounce was
   * deflected, or whether a ceiling was hit, disagree about the hash as well.
   * It is the same argument `damageDealt` was added under in Phase 3B.
   */
  deflections: number;
  solidStrikes: number;

  // --- The climb, and the Rising Flame (amendment 5) ------------------------

  /**
   * Which climb this is, from the tape (version 3). Fixed for the run, like
   * the weapon. Mode 0, the original climb, has no flame and reads nothing
   * below this line.
   */
  mode: number;
  /**
   * The flame front, as an fx offset from `origin` like every other vertical
   * field, so it rebases with them. A climber whose centre is at or below it
   * is burned (5.3).
   *
   * **Stored and advanced, not derived from the frame.** A Phoenix Feather
   * pushes the fire back (5.4), so where the front is depends on what has
   * happened as well as on when - which is exactly the case the "pure
   * function of the frame" rule does not cover, and it is folded into the
   * trace hash for the same reason `lastBounceTop` is.
   *
   * Parked far below the world in the classic climb, where it is never read.
   */
  flameY: number;
}

export const isClimbing = (state: SimState): boolean => state.outcome === "climbing";
export const hasSummited = (state: SimState): boolean => state.outcome === "summited";
export const wasStruck = (state: SimState): boolean => state.outcome === "struck";

/**
 * The hook 3B left for the Bubble, now connected (amendment 4.5.3).
 *
 * It absorbs one enemy hit and pops, and nothing else: thorny platforms and
 * falling still end the run. Stating the exclusions is the point of 4.5.3,
 * since "a shield" invites the opposite assumption.
 */
export const bubbleAbsorbs = (state: SimState): boolean => state.bubble === 1;

/** Whether a Halo could still save this run (4.5.2). */
export const haloRescues = (state: SimState): boolean => state.halo === 1;

/** Whether Spring Shoes are worn at all, boosts left or not (4.5.1). */
export const springHeld = (state: SimState): boolean => state.springLeft >= 0;

/**
 * Takes a pickup into its own slot (4.5, v1.5, decision C).
 *
 * The single place that decides what a touch does, and with a slot each it is
 * now four plain assignments and one rule:
 *
 * - **Spring Shoes, a Bubble and a Rocket each fill their own slot**, so
 *   nothing a player holds is ever destroyed by what they take next. Taking
 *   one already held **refreshes it to full**, which is what the double-touch
 *   of standing on a pickup's own rung does instead of wasting it. For the
 *   Bubble that refresh is a no-op - one charge has nothing to top up - and
 *   the amendment records it as an open question rather than hiding it.
 * - **A Halo while a Halo is held is ignored**, and the caller leaves the
 *   pickup on its rung (v1.3, decision A). It cannot be stacked, so there is
 *   nothing to refresh, and a Halo that vanished for nothing would let one
 *   rung spend the player's insurance.
 * - **A weapon pickup replaces whatever is in the weapon slot.** This is the
 *   one place v1.2's replacement rule still applies, and the only place it is
 *   still needed.
 *
 * Returns false only for the ignored Halo.
 */
const takePickup = (state: SimState, pickup: PowerUp): boolean => {
  if (pickup === PowerUp.HALO) {
    if (state.halo === 1) return false;
    state.halo = 1;
    return true;
  }
  if (pickup === PowerUp.SPRING_SHOES) {
    state.springLeft = pickupDuration(pickup);
    return true;
  }
  if (pickup === PowerUp.BUBBLE) {
    // The charge and its clock together (v1.7, decision C). Taking one while
    // one is held refreshes the clock to the full thirty seconds, which is
    // 4.5's rule for every slot but the Halo and which is the whole of what
    // v1.6's decision D confirmed while there was nothing to refresh.
    state.bubble = 1;
    state.bubbleLeft = pickupDuration(pickup);
    return true;
  }
  if (pickup === PowerUp.ROCKET) {
    state.rocketLeft = pickupDuration(pickup);
    return true;
  }
  if (!isWeaponPickup(pickup)) return false;

  state.weaponPickup = pickup;
  state.weaponLeft = pickupDuration(pickup);
  // The new weapon arrives **ready**, with an empty action: a crossbow handed
  // over mid-reload would be a crossbow the player could not tell from one
  // they had been holding for two seconds. The slot's pair is the incoming
  // weapon's now, so clearing it is clearing the previous occupant's state
  // rather than giving anything away.
  state.slotCooldown = 0;
  state.slotAction = -1;
  if (replacesFactionWeapon(weaponOfPickup(pickup))) {
    // A Ray Gun or a Crossbow replaces the faction weapon while it is held
    // (4.5.5, 4.5.6). Cancelling the faction action here is what makes "a
    // Monk holding one has no Barrier" true even if the Barrier was already
    // up: the weapon is gone, so its window goes with it. The faction
    // cooldown is left alone, and keeps counting down, so the Barrier is
    // ready again the moment the pickup expires.
    state.action = -1;
  }
  return true;
};

/**
 * Pops the Bubble: the charge is spent, its clock is cleared, and the grace
 * window opens (4.5.3, decision H).
 *
 * **One place for every pop**, which v1.7's decision B is what makes worth
 * having: a Bubble now pops at an enemy *and* at a thorny landing, and a pop
 * is a pop in both - the slot empties and the thirty frames of ignored enemy
 * contact run either way. What differs is only what the pop buys, which is
 * the caller's business.
 *
 * An **expiry** is not a pop and does not come here: nothing hit the player,
 * so there is nothing for a grace window to cover. See `tickClocks`.
 */
const popBubble = (state: SimState): void => {
  state.bubble = 0;
  state.bubbleLeft = 0;
  state.bubbleGrace = BUBBLE_GRACE_FRAMES;
};

/**
 * A Halo rescue (4.5.2, and decisions J and K).
 *
 * Consumes the Halo, puts the player back on the last bounce point, rebases
 * the camera to the anchor, and **holds them there for
 * `HALO_REVIVE_FRAMES`** before the rescue bounce (decision K). `vy` is zero
 * rather than the bounce: the bounce is set on the frame the hold runs out.
 *
 * **This is the one specified exception to "the camera never descends"**
 * (spec 3.5 step 6). The last bounce can be hundreds of pixels below the
 * screen after a Rocket or a spring, and without the rebase the rescue would
 * put the player back off-camera and the run would end again immediately.
 * The rebase happens here, at the start of the hold, so the whole two seconds
 * are spent looking at where the player is about to be.
 *
 * **Decision J needs no code.** The rescue goes to the last bounce point, and
 * a thorny landing never records one - `bounced` is not called for it - so a
 * rescue from a thorny platform already returns the player to the platform
 * they touched before it. That the rung may have broken or vanished since
 * changes nothing either: `lastBounceTop` is a position, not a reference.
 *
 * `minY` is deliberately untouched: the score is the highest point reached,
 * and a rescue does not take that away.
 */
const haloRescue = (state: SimState): void => {
  state.halo = 0;
  state.x = state.lastBounceX;
  state.y = state.lastBounceTop - PLAYER_HALF_H_FX;
  state.vx = 0;
  state.vy = 0;
  state.sprung = 0;
  state.reviveLeft = HALO_REVIVE_FRAMES;
  state.cameraY = state.y - CAMERA_ANCHOR_FX;
  // A Rocket does not survive its own rescue: the burst was what killed the
  // player, and handing it back would restart the same fall. Every other slot
  // is untouched, which v1.5 makes meaningful - a rescue now happens with
  // shoes, a shield and a weapon still in hand.
  state.rocketLeft = 0;
  // A Phoenix Feather pushes the fire back (amendment 5.4), whatever the
  // rescue was from. The rescue point is a bounce the player made, so it was
  // above the flame then - but the flame has risen since, and a rescue that
  // put the player back inside it would end the run again on the frame the
  // hold ran out. So the front is moved to `FLAME_SETBACK_PX` below the rung,
  // or left where it is if it was already further down than that.
  if (hasFlame(state.mode)) {
    const setback = state.lastBounceTop + FLAME_SETBACK_PX * SCALE;
    if (state.flameY < setback) state.flameY = setback;
  }
};

/**
 * What stands between the player and an enemy they have touched, in the order
 * the brief sets out: an active Barrier, then the grace window after a pop,
 * then a Bubble, then a Halo, then nothing.
 *
 * Order matters because the cheap defences come first: a Barrier is a window
 * and consumes nothing, so it must be asked before a Bubble, or the one hit a
 * Bubble can take would be spent on a hit that was never going to land.
 */
const survivesContact = (state: SimState): boolean => {
  if (barrierProtects(state)) return true;
  if (state.bubbleGrace > 0) return true;
  if (bubbleAbsorbs(state)) {
    popBubble(state);
    return true;
  }
  if (haloRescues(state)) {
    haloRescue(state);
    return true;
  }
  return false;
};

/** Whether a Rocket is burning: no gravity, no collisions, no contact (4.5.4). */
export const rocketing = (state: SimState): boolean => state.rocketLeft > 0;

/** Whatever weapon holds the weapon slot, or NONE (4.5, v1.5). */
export const slotWeapon = (state: SimState): Weapon => weaponOfPickup(state.weaponPickup);

/**
 * The weapon the **fire button** fires: a Ray Gun or a Crossbow displaces the
 * faction's (4.5.5, 4.5.6), and a Tiny Witch does not (4.5.7).
 *
 * So a Monk with a witch beside him still has his Barrier, and a Monk holding
 * a crossbow has none - which is the whole of the difference between the two
 * kinds of weapon pickup, asked here once.
 */
export const activeWeapon = (state: SimState): Weapon => {
  const slot = slotWeapon(state);
  return replacesFactionWeapon(slot) ? slot : state.weapon;
};

/**
 * Whether pressing fire **now** would fire (amendment 4 v1.6, decision E).
 *
 * The same question `fight`'s step 4 asks, in the same order: the active
 * weapon is the one the button drives, and its timers are the slot's pair
 * when a Ray Gun or a Crossbow has displaced the faction weapon. So this is
 * false through a cooldown, through the Balloon's sixty-frame craft and
 * through the Barrier's active window as well as its cooldown - and false
 * with no weapon at all, because there is nothing to fire.
 *
 * It is here rather than in the client because it is a fact about the
 * simulation that two places now need to agree on: `fight` acts on it, and
 * the weapon-ready icon draws it. A second copy in the render layer would be
 * a readout that could be right about a weapon the button could not fire.
 *
 * **The Tiny Witch is not considered.** She fires on her own clock and the
 * button has nothing to do with her (4.5.7), so she never changes this.
 */
export const canFire = (state: SimState): boolean => {
  const weapon = activeWeapon(state);
  if (weapon === Weapon.NONE) return false;
  const inSlot = weapon === slotWeapon(state);
  const cooldown = inSlot ? state.slotCooldown : state.cooldown;
  const action = inSlot ? state.slotAction : state.action;
  return cooldown === 0 && action < 0;
};

/**
 * The weapon in the slot that fires **without being asked**, or NONE
 * (4.7.4's `auto` column, v1.5).
 *
 * Only the Tiny Witch sets `auto`, and the predicate is read from the table
 * rather than compared against her by name: `auto` is a property of a weapon,
 * and the next one to have it should need no new branch here.
 */
export const autoWeapon = (state: SimState): Weapon => {
  const slot = slotWeapon(state);
  return slot !== Weapon.NONE && statsOf(slot).auto ? slot : Weapon.NONE;
};

/** Whether the Tiny Witch is hovering beside the climber (4.5.7). */
export const witchHovering = (state: SimState): boolean =>
  state.weaponPickup === PowerUp.TINY_WITCH;

/**
 * Where the Tiny Witch is, in fx: **a pure function of the climber's position
 * and facing** (4.5.7, v1.5, decision F).
 *
 * Derived rather than stored, which is the whole reason she is legal: a stored
 * position would be simulation state that could drift between two replays of
 * the same tape, and there would be nothing to compare it against. Computed,
 * two engines agree on it by construction. It is still folded into the trace
 * hash, because what is folded is what is checked.
 *
 * She hovers on the side **away from the facing**, so she is never between
 * the climber and what they are steering towards, and she wraps with the seam
 * exactly as the climber does - one wrap is always enough, because the offset
 * is 20 px against a world 360 wide.
 *
 * With no witch held both return 0, so a run without one folds two zeros
 * rather than a position derived from a companion that is not there.
 */
export const witchX = (state: SimState): number =>
  witchHovering(state) ? witchXFx(state.x, state.facing) : 0;

/** Her vertical position, as an offset from `origin` like the climber's `y`. */
export const witchY = (state: SimState): number =>
  witchHovering(state) ? witchYFx(state.y) : 0;

/** Absolute vertical position in fx, for scoring and rendering. */
export const absoluteY = (state: SimState, offsetFx: number): number =>
  state.origin * SCALE + offsetFx;

/**
 * The score. The summit height is a cap, and an argument rather than a
 * constant: a client is not told it until the chunk containing the summit
 * arrives (amendment 4.2.1), and until then there is nothing to cap against.
 * Pass `column.summitMetres`, which is null while it is still secret.
 */
export const metresFrom = (state: SimState, summitMetres: number | null = null): number => {
  const raw = Math.floor(-absoluteY(state, state.minY) / (PX_PER_METRE * SCALE));
  if (summitMetres === null) return raw;
  return raw > summitMetres ? summitMetres : raw;
};

const rowTopFx = (state: SimState, row: Row): number => (row.y - state.origin) * SCALE;

/** Whether this run has a Rising Flame at all (amendment 5). */
export const flameRising = (state: SimState): boolean => hasFlame(state.mode);

/**
 * Whole metres between the climber's feet and the flame front, never below
 * zero, or -1 in a climb with no flame. What the distance readout shows
 * (amendment 5.5). Drawing only: nothing in the simulation reads it.
 */
export const flameGapMetres = (state: SimState): number => {
  if (!hasFlame(state.mode)) return -1;
  const gap = state.flameY - (state.y + PLAYER_HALF_H_FX);
  if (gap <= 0) return 0;
  return Math.floor(gap / (PX_PER_METRE * SCALE));
};

/**
 * Stage 7a, the Rising Flame (amendment 5.2 and 5.3). Advances the front and
 * reports whether it has reached the player.
 *
 * **The player's centre is what it reaches**, not their feet: flame licks
 * above its front, and a climber standing with their boots in it would look
 * caught while being safe. The centre is the line a player can read.
 */
const flameReaches = (state: SimState): boolean => {
  if (state.frame >= FLAME_DELAY_FRAMES) state.flameY -= FLAME_VY_FX;
  return state.y >= state.flameY;
};

/** Vertical margin generated beyond the view, in fx. One frame of camera rise. */
const GENERATION_MARGIN_FX = 32 * SCALE;

/**
 * Stage 8. Shared with state creation so frame 0 sees the same rows the
 * verifier would. Culling never rewinds the generator index.
 */
/**
 * Generates far enough ahead that the frame about to run cannot need a row that
 * is not there. Returns false when a chunk has not arrived, having changed
 * nothing: the caller pauses and no frame advances (amendment 4.1.9).
 *
 * The margin covers one frame of camera movement, so that the rows this frame
 * could possibly need are all in hand before any of it runs. The camera rises
 * by at most the spring velocity, 19 px; 32 px is comfortably more. Generating
 * here rather than at the end of the frame is what lets a whole frame be
 * abandoned cleanly when a chunk is missing, having changed nothing.
 */
const ensureAhead = (state: SimState, column: Column): boolean => {
  const ceiling = state.cameraY - WORLD_H_FX - GENERATION_MARGIN_FX;
  while (
    !column.complete &&
    (column.topIndex < 0 || rowTopFx(state, column.rowAt(column.topIndex)) >= ceiling)
  ) {
    if (!column.ensureRow(column.topIndex + 1)) return false;
  }
  return true;
};

/** Culling never rewinds the generator index. */
const cull = (state: SimState, column: Column): void => {
  const floor = state.cameraY + WORLD_H_FX + CULL_MARGIN_FX;
  while (state.nextRow <= column.topIndex && rowTopFx(state, column.rowAt(state.nextRow)) > floor) {
    state.nextRow += 1;
  }
};

/**
 * The starting state. `factionId` comes from the tape header and picks the
 * weapon (amendment 4.7.2); 0 means none, which is every Phase 2 tape and
 * every v1 tape, and carries no weapon at all.
 */
export const createState = (column: Column, factionId = 0, mode: number = Mode.CLASSIC): SimState => {
  column.ensureRow(0);
  const first = column.rowAt(0);

  const y = -PLAYER_HALF_H_FX;
  const state: SimState = {
    frame: 0,
    weapon: weaponOf(factionId),
    cooldown: 0,
    action: -1,
    facing: 1,
    shots: 0,
    damageDealt: 0,
    projectiles: [],
    x: toFx(first.x + PLATFORM_W / 2),
    origin: 0,
    y,
    vx: 0,
    vy: 0,
    cameraY: y - CAMERA_ANCHOR_FX,
    minY: y,
    outcome: "climbing",
    nextRow: 0,
    springLeft: SPRING_NONE,
    bubble: 0,
    bubbleLeft: 0,
    rocketLeft: 0,
    halo: 0,
    weaponPickup: PowerUp.NONE,
    weaponLeft: 0,
    bubbleGrace: 0,
    pickups: 0,
    sprung: 0,
    // Before any bounce the player is standing on row 0, so that is the point
    // a Halo would restore to. Leaving it at zero would rescue a player who
    // died on frame 1 to a position 18 px above the origin, which is nearly
    // the same place - but "nearly" is not a specification.
    lastBounceX: toFx(first.x + PLATFORM_W / 2),
    lastBounceTop: (first.y - 0) * SCALE,
    slotCooldown: 0,
    slotAction: -1,
    reviveLeft: 0,
    deflections: 0,
    solidStrikes: 0,
    mode,
    // The start platform's top is y = 0, so the front starts FLAME_START_PX
    // below it. In the classic climb the value is never read, and it is the
    // same arithmetic so that nothing about the starting state depends on a
    // branch.
    flameY: FLAME_START_PX * SCALE,
  };
  ensureAhead(state, column);
  cull(state, column);
  return state;
};

/**
 * This frame's gravity: two thirds of it while Spring Shoes are rising off a
 * normal bounce, and the ordinary value in every other case (4.5.1).
 *
 * `vy < 0` rather than "until `vy` reaches 0": the same condition read from
 * the other side, and the sign is what the code has.
 */
const gravityFor = (state: SimState): number =>
  springHeld(state) && state.sprung === 0 && state.vy < 0
    ? SPRING_SHOE_GRAVITY_FX
    : GRAVITY_FX;

/**
 * Records a bounce: where it happened, for a Halo, and whether it came off a
 * spring, for the Spring Shoes' gravity.
 *
 * It also spends one of the Spring Shoes' bounces, and the off-by-one is worth
 * writing down because it is the whole of the rule: the count is checked
 * **before** it is spent, and a landing that finds nothing left clears the
 * shoes and takes an ordinary bounce. Eight bounces therefore means eight
 * boosted rises. Spend first and clear at zero, and the eighth rise - the one
 * the player was counting on - would be a normal one.
 */
const bounced = (state: SimState, platformTopFx: number, spring: boolean): void => {
  state.lastBounceX = state.x;
  state.lastBounceTop = platformTopFx;
  state.sprung = spring ? 1 : 0;
  spendSpringBounce(state);
};

/**
 * The Spring Shoes' half of a bounce, on its own.
 *
 * Separated from `bounced` for exactly one caller: the bounce a popped Bubble
 * gives off a thorny platform (v1.7, decision B). That bounce is an ordinary
 * one, so "Spring Shoes apply as on any bounce" - but it is **not a bounce
 * point**, because decision J stands and a rescue recorded on the thorns is a
 * rescue back onto the thorns. So the two halves of `bounced` are now
 * separable, and the thorny landing takes the shoes without the bookkeeping.
 */
const spendSpringBounce = (state: SimState): void => {
  if (!springHeld(state)) return;
  if (state.springLeft === 0) {
    state.springLeft = SPRING_NONE;
    return;
  }
  state.springLeft -= 1;
};

/**
 * The weapon slot's duration and the Bubble's grace window. See stage 9a.
 *
 * `graceBefore` is the grace at the top of the frame, and the comparison is
 * what makes thirty mean thirty. A pop sets the window during **this** frame's
 * contact stage, which is earlier than this; decrementing it here as well
 * would spend one of the thirty frames before any of them had happened, and
 * the player would be protected for twenty-nine. A pop can only happen when
 * the window is already empty, so "larger than it was" identifies the pop
 * frame exactly.
 *
 * All three weapon pickups are spent by the clock, so one branch covers the
 * slot however it is filled. The Rocket is **not** here: it is spent by its
 * own thrust in stage 4, counted where it is spent, and the Spring Shoes
 * count bounces - which is what makes every one of them immune to buffering,
 * since a paused frame never runs.
 */
const tickClocks = (state: SimState, graceBefore: number): void => {
  if (state.bubbleGrace > 0 && state.bubbleGrace <= graceBefore) state.bubbleGrace -= 1;
  // The Bubble's own clock (v1.7, decision C). Spent here, at the end of the
  // frame, so a Bubble taken on frame P is held for exactly 1,800 frames: it
  // protects on P and on the 1,799 frames after it, and the frame the count
  // reaches zero is the frame it is gone.
  //
  // **An expiry opens no grace window.** The window exists because the
  // player is usually still inside the enemy's box on the frame after a pop
  // (4.5.3, decision H), and nothing has touched a Bubble that simply ran
  // out. It is also what tells the client's two sounds apart: a pop raises
  // the window, an expiry does not.
  if (state.bubbleLeft > 0) {
    state.bubbleLeft -= 1;
    if (state.bubbleLeft === 0) state.bubble = 0;
  }
  if (state.weaponPickup === PowerUp.NONE) return;
  state.weaponLeft -= 1;
  if (state.weaponLeft > 0) return;
  // The faction weapon returns, with whatever is left of its own cooldown -
  // which has been counting down all along (4.5.5). The Tiny Witch simply
  // leaves: there was nothing of the faction's for her to give back.
  state.weaponPickup = PowerUp.NONE;
  state.weaponLeft = 0;
  state.slotAction = -1;
  state.slotCooldown = 0;
};

/**
 * The summit, during a Rocket - the brief's "record how".
 *
 * A Rocket collides with nothing, so the ordinary landing test is skipped for
 * it; and the ordinary test is **falling only**, because falling is the only
 * way a climber ever meets a rung. A Rocket meets the summit going the other
 * way.
 *
 * So the crossing is swept on the same edge a landing uses, the player's feet,
 * in the other direction: the frame the feet go from below the bar's top to at
 * or above it is the frame the run summits. The player is then placed exactly
 * as a landing would place them, so a summit reached at 8 px a frame and one
 * reached by falling leave identical states.
 *
 * Without this the Rocket would fly past the bar into a finished column and
 * land on it on the way back down - which summits too, four seconds later,
 * from above, having flown through the ending.
 */
const rocketSummit = (state: SimState, column: Column, prevYFx: number): void => {
  const prevFoot = prevYFx + PLAYER_HALF_H_FX;
  const foot = state.y + PLAYER_HALF_H_FX;
  if (foot >= prevFoot) return;

  for (let index = state.nextRow; index <= column.topIndex; index += 1) {
    if (column.isDestroyed(index)) continue;
    const row = column.rowAt(index);
    if (row.type !== PlatformType.SUMMIT) continue;
    const pTop = rowTopFx(state, row);
    if (prevFoot <= pTop || foot > pTop) continue;
    state.y = pTop - PLAYER_HALF_H_FX;
    state.vy = 0;
    state.vx = 0;
    state.rocketLeft = 0;
    state.outcome = "summited";
    return;
  }
};

/**
 * The upward swept test against a solid platform's underside (4.4.3).
 *
 * It mirrors the landing test exactly, in the other direction: ascending row
 * order, `prevHead` and `head` as the player's top edge before and after the
 * step, and a row's **bottom** edge `pBottom` struck when
 * `prevHead >= pBottom >= head` and the player overlaps it horizontally. On
 * contact `vy` is zeroed and the player's top is placed at `pBottom`; they
 * then fall normally.
 *
 * `pBottom` is the row's y plus `PLATFORM_H`. The top edge is the only thing
 * a landing has ever needed, so the platform's thickness has been a drawing
 * until now; a surface that can be hit from below is the first thing that
 * needs the other side of it, and twelve pixels is what the drawing has
 * always been.
 *
 * A Rocket never reaches this: it collides with nothing at all (4.5.4), so
 * the stage is skipped for the whole burst.
 */
const solidUnderside = (state: SimState, column: Column, prevYFx: number): void => {
  const prevHead = prevYFx - PLAYER_HALF_H_FX;
  const head = state.y - PLAYER_HALF_H_FX;

  for (let index = state.nextRow; index <= column.topIndex; index += 1) {
    if (column.isDestroyed(index)) continue;
    const row = column.rowAt(index);
    if (row.type !== PlatformType.SOLID) continue;
    const pBottom = rowTopFx(state, row) + PLATFORM_H * SCALE;
    if (pBottom > prevHead || pBottom < head) continue;
    if (
      !overlapsHorizontally(state.x, column.platformX(row, state.frame) * SCALE, row.width * SCALE)
    ) {
      continue;
    }
    state.y = pBottom + PLAYER_HALF_H_FX;
    state.vy = 0;
    state.solidStrikes += 1;
    return;
  }
};

/**
 * Pickups the player's box touched this frame (owner decision C).
 *
 * **Touched, not landed on**: any frame the boxes overlap, rising or falling,
 * and during a Rocket - v1.2's replacement rule depends on a Rocket meeting
 * pickups, since that is the case it was written to fix.
 *
 * The sweep is the same two-box one `contact.ts` uses and rests on the same
 * inequality: a frame moves the player at most 19 px vertically against a
 * 36 px box, so the box at the start of the frame and the box at the end
 * always overlap and together cover everywhere it passed through. A Rocket
 * moves 8 px a frame, well inside that.
 *
 * Ascending row order, and every pickup touched on one frame is taken in that
 * order - so two pickups in one frame leave the player holding the higher
 * row's, deterministically, rather than whichever the loop happened to reach.
 */
const collectPickups = (
  state: SimState,
  column: Column,
  previousXFx: number,
  previousYFx: number,
): void => {
  const topNow = state.y - PLAYER_HALF_H_FX;
  const bottomNow = state.y + PLAYER_HALF_H_FX;
  const topBefore = previousYFx - PLAYER_HALF_H_FX;
  const bottomBefore = previousYFx + PLAYER_HALF_H_FX;

  for (let index = state.nextRow; index <= column.topIndex; index += 1) {
    const row = column.rowAt(index);
    if (row.pickup === PowerUp.NONE) continue;
    if (column.isCollected(index)) continue;
    // A destroyed rung takes its pickup with it. A pickup hanging where a
    // breakable platform used to be is a thing the player cannot explain.
    if (column.isDestroyed(index)) continue;

    const box: Hazard = {
      left: pickupLeft(column.platformX(row, state.frame)),
      top: pickupTop(row.y),
      width: PICKUP_W,
      height: PICKUP_H,
    };
    if (
      !touches(state, state.x, topNow, bottomNow, box) &&
      !touches(state, previousXFx, topBefore, bottomBefore, box)
    ) {
      continue;
    }

    // A Halo touched while a Halo is held is ignored **and the pickup stays**
    // (owner decision A): it is the one pickup not consumed by being touched,
    // because there is nothing for it to refresh.
    if (!takePickup(state, row.pickup)) continue;
    column.collect(index, row.pickup);
    state.pickups += 1;
  }
};

/**
 * Spec 3.1's rebase, pulled out of `step` so that the revive hold - which is
 * a frame of its own - ends with the same canonical state every other frame
 * does. Every vertical field that is an offset from `origin` moves with it.
 */
const rebase = (state: SimState): void => {
  const delta = rebaseDelta(state.y);
  if (delta === 0) return;
  const shift = delta * SCALE;
  state.origin += delta;
  state.y -= shift;
  state.cameraY -= shift;
  state.minY -= shift;
  // The Halo's recorded bounce point is an offset from the same origin, so
  // it rebases with it. Forgetting it would put a rescue 4,096 px out, and
  // only on the frames a rebase happens.
  state.lastBounceTop -= shift;
  // The flame front is an offset from the same origin (amendment 5). A front
  // that did not rebase would jump 4,096 px on the frame a rebase happened -
  // two hundred-odd metres of fire arriving at once.
  state.flameY -= shift;
  // Projectiles are stored as offsets from the same origin, so they rebase
  // with it. Forgetting them would teleport every shot in the air by 4,096
  // pixels, and only on the frames a rebase happens - which is exactly the
  // kind of bug that shows up as one unreproducible tape in a thousand.
  for (const shot of state.projectiles) {
    shot.y -= shift;
    shot.anchorY -= shift;
  }
};

/**
 * One frame. Returns false and changes nothing when the column cannot supply
 * the rows this frame could need, which means a chunk has not arrived: the
 * caller pauses, shows a buffering state and tries again (amendment 4.1.9).
 * Because no frame advances and no input is recorded, a pause is invisible to
 * the simulation and cannot change the trace hash.
 */
export const step = (
  state: SimState,
  steer: number,
  fire: number,
  column: Column,
): boolean => {
  if (!ensureAhead(state, column)) return false;

  // 1. Dead players do not move, and do not fire.
  if (state.outcome !== "climbing") return true;

  // 1a. The hold after a Halo rescue (amendment 4 v1.4, decision K).
  //
  //     The player is still for two seconds and the world is not. So this is
  //     a whole frame of its own rather than a flag threaded through the
  //     stages below: steering, the sweep, pickups and contact are simply not
  //     run, while the clocks, the robots and the projectiles are.
  //
  //     What still happens, and why each one:
  //
  //     - robots arm, because an enemy that stopped noticing the player for
  //       two seconds would be a two-second window to be rescued into;
  //     - `fight` runs with fire held off, so cooldowns count down, a swing
  //       or a barrier already up plays out, and shots already in the air
  //       keep flying and keep hitting - "the world carries on";
  //     - the camera, the altitude, culling and `tickClocks` all run, so a
  //       Ray Gun's duration and a Bubble's grace window are spent by the
  //       hold exactly as they would be by playing.
  //
  //     What does not: the player cannot be hurt, cannot fall, cannot take a
  //     pickup and cannot be moved. The rescue bounce is set on the frame the
  //     count reaches zero, so it takes effect on the frame after the hold
  //     rather than inside it.
  if (state.reviveLeft > 0) {
    const graceAtRest = state.bubbleGrace;
    state.reviveLeft -= 1;
    if (state.reviveLeft === 0) {
      state.vy = HALO_VY_FX;
      state.sprung = 0;
    }
    armRobots(state, column);
    fight(state, 0, column);
    if (state.y < state.minY) state.minY = state.y;
    cull(state, column);
    tickClocks(state, graceAtRest);
    state.frame += 1;
    if (state.frame >= MAX_FRAMES) state.outcome = "fell";
    rebase(state);
    return true;
  }

  if (devChecksEnabled() && steer !== -1 && steer !== 0 && steer !== 1) {
    throw new Error(`steer must be -1, 0 or 1, got ${steer}`);
  }
  if (devChecksEnabled() && fire !== 0 && fire !== 1) {
    throw new Error(`fire must be 0 or 1, got ${fire}`);
  }

  const prevX = state.x;

  // 2. Horizontal. TURN_ASSIST is decided on the sign of vx BEFORE this
  //    frame's change, never after.
  if (steer !== 0) {
    const opposing = (steer < 0 && state.vx > 0) || (steer > 0 && state.vx < 0);
    const accel = opposing ? STEER_ACCEL_FX * TURN_ASSIST : STEER_ACCEL_FX;
    state.vx += steer * accel;
    if (state.vx > MAX_VX_FX) state.vx = MAX_VX_FX;
    else if (state.vx < -MAX_VX_FX) state.vx = -MAX_VX_FX;
  } else if (state.vx > 0) {
    state.vx -= NEUTRAL_DRAG_FX;
    if (state.vx < 0) state.vx = 0;
  } else if (state.vx < 0) {
    state.vx += NEUTRAL_DRAG_FX;
    if (state.vx > 0) state.vx = 0;
  }

  // 3. Wrap by addition and subtraction, never modulo. |vx| < WORLD_W, so a
  //    single wrap is always sufficient.
  state.x += state.vx;
  if (state.x < 0) state.x += WORLD_W_FX;
  else if (state.x >= WORLD_W_FX) state.x -= WORLD_W_FX;
  if (devChecksEnabled() && (state.x < 0 || state.x >= WORLD_W_FX)) {
    throw new Error(`single wrap insufficient: x=${state.x}`);
  }

  // Whether this frame is a Rocket frame, decided before stage 4 can end the
  // burst: stages 5 and 5c both have to agree with the movement that happened.
  const rocketThisFrame = rocketing(state);
  // And the Bubble's grace window as it stood before anything could pop. See
  // `tickClocks`: this is what stops a pop spending one of its own frames.
  const graceBefore = state.bubbleGrace;

  // 4. Vertical.
  //
  //    A Rocket **fixes** `vy` rather than adding to it, and gravity does not
  //    apply for the whole burst (4.5.4). Spring Shoes do not change the
  //    take-off velocity either: they reduce the gravity acting on the rise of
  //    a **normal** bounce, which is what makes the rise exactly 1.5x from the
  //    same impulse (4.5.1). Normal gravity returns the moment the player is
  //    falling, and a spring bounce is unaffected.
  const prevY = state.y;
  if (rocketing(state)) {
    state.vy = ROCKET_VY_FX;
    state.y += state.vy;
    // Counted where it is spent, so 250 means 250 frames of thrust and the
    // arithmetic is in front of the reader. The bounce that ends it is set
    // after this frame's movement, so the last thrust frame still thrusts and
    // ordinary physics resume on the next frame (4.5.4).
    state.rocketLeft -= 1;
    if (state.rocketLeft <= 0) {
      state.rocketLeft = 0;
      // **An ordinary bounce** (v1.5, decision C): `sprung` is cleared, so
      // Spring Shoes reduce the gravity on the rise it begins exactly as they
      // do for any non-spring bounce - and `bounced` is deliberately not
      // called, so it **spends no Spring Shoe bounce**. A burst is not a
      // landing, and the eight bounces are landings.
      state.vy = JUMP_VY_FX;
      state.sprung = 0;
    }
  } else {
    state.vy += gravityFor(state);
    if (state.vy > MAX_VY_DOWN_FX) state.vy = MAX_VY_DOWN_FX;
    state.y += state.vy;
  }

  // 5. Swept landing test. Falling only; ascending order; first match wins.
  //
  //    A Rocket collides with nothing - no landings, no undersides (4.5.4) -
  //    so the whole stage is skipped for it, except the summit, which it
  //    crosses going up. `rocketing` is read **before** stage 4 may have
  //    cleared it, so the frame a burst ends takes its bounce from the tick
  //    rather than from a rung it happens to be passing.
  if (rocketThisFrame) {
    rocketSummit(state, column, prevY);
  } else if (state.vy < 0) {
    // Rising: the only thing in the way is a solid platform's underside
    // (4.4.3). Everything else in the column is one-way and is passed
    // through, exactly as it always was.
    solidUnderside(state, column, prevY);
  } else if (state.vy > 0) {
    const prevFoot = prevY + PLAYER_HALF_H_FX;
    const foot = state.y + PLAYER_HALF_H_FX;

    for (let index = state.nextRow; index <= column.topIndex; index += 1) {
      if (column.isDestroyed(index)) continue;
      const row = column.rowAt(index);
      const pTop = rowTopFx(state, row);
      if (pTop < prevFoot || pTop > foot) continue;

      if (row.type === PlatformType.SUMMIT) {
        // Spans every x, so the wrap-aware overlap test does not apply.
        state.y = pTop - PLAYER_HALF_H_FX;
        state.vy = 0;
        state.vx = 0;
        state.outcome = "summited";
        break;
      }

      if (
        !overlapsHorizontally(
          state.x,
          column.platformX(row, state.frame) * SCALE,
          row.width * SCALE,
        )
      ) {
        continue;
      }

      if (row.type === PlatformType.BREAKABLE) {
        column.destroy(index);
      } else if (row.type === PlatformType.THORNY) {
        // Landing on one ends the run, unless something the player carries
        // stops it (4.4.2). The player is placed on it first either way, so
        // the last frame of the tape shows where they died - or where they
        // bounced from - rather than somewhere above it.
        //
        // **The order is a Rocket, a Bubble, a Halo, then the run ends**
        // (v1.7, decision B). A Rocket never gets here at all: it makes no
        // landings and the whole stage is skipped for it. A Bubble pops and
        // the landing becomes an ordinary bounce, with Spring Shoes applying
        // as they do to any bounce. A Halo rescues, to the platform touched
        // before this one. The Barrier is not in this order: it protects
        // against enemies only, and so does the grace window after a pop.
        //
        // `bounced` is deliberately not called on any path, which is the
        // whole of decision J: a thorny platform is never a bounce point, so
        // a rescue from one goes back to the platform touched before it - and
        // that holds for the Bubble's bounce too, or a later rescue would put
        // the player back on the thorns with no Bubble left.
        state.y = pTop - PLAYER_HALF_H_FX;
        state.vy = 0;
        if (bubbleAbsorbs(state)) {
          popBubble(state);
          // An **ordinary** bounce: this project's term for a non-spring one
          // (4.5.1), so `sprung` is cleared and the rise it begins is
          // boosted while the shoes are worn. `vx` is left alone, because an
          // ordinary bounce leaves it alone.
          state.vy = JUMP_VY_FX;
          state.sprung = 0;
          spendSpringBounce(state);
        } else if (haloRescues(state)) {
          state.vx = 0;
          haloRescue(state);
        } else {
          state.vx = 0;
          state.outcome = "thorny";
        }
      } else if (row.type === PlatformType.VANISHING) {
        state.vy = JUMP_VY_FX;
        state.y = pTop - PLAYER_HALF_H_FX;
        column.destroy(index);
        bounced(state, pTop, false);
      } else {
        state.vy = row.spring ? SPRING_VY_FX : JUMP_VY_FX;
        state.y = pTop - PLAYER_HALF_H_FX;
        bounced(state, pTop, row.spring);
        // An angled rung **sets** vx, neither adding to it nor clamping it
        // against MAX_VX, which 3.0 is comfortably inside (4.4.1). Steering
        // applies again from the next frame, so it is an impulse to fight
        // rather than a lock - and the direction was fixed when the row was
        // generated, so nothing a player does draws from a stream.
        if (row.angled !== 0) {
          state.vx = row.angled * ANGLED_VX_FX;
          state.deflections += 1;
        }
      }
      break;
    }
  }

  // 5a. Pickups (amendment 4.5, owner decision C). After the landing, so a
  //     bounce off a pickup's own rung both bounces and collects; before the
  //     weapons and before contact, so a Bubble taken on the frame an enemy
  //     also touches the player saves them. "I touched it and nothing
  //     happened" is the sentence v1.2 exists to delete.
  //     Not during the revive hold: a rescue onto a rung that happens to
  //     carry a pickup would hand the player a reward for dying, and the
  //     climber is not reaching for anything while they are frozen.
  if (state.outcome === "climbing" && state.reviveLeft === 0) {
    collectPickups(state, column, prevX, prevY);
  }

  // 5b. Weapons (amendment 4.7, Phase 3B). Before contact, so a shot that
  //     defeats an enemy on the frame it would have struck the player saves
  //     the player. See combat.ts for the order inside the stage.
  if (state.outcome === "climbing") fight(state, fire, column);

  // 5c. Enemies (amendment 4.6). Robots wind up at a player who comes near,
  //     and anything that touches one ends the run. Tested against where the
  //     player was at the start of the frame as well as where it is now: the
  //     two boxes overlap, so together they cover the whole step.
  //
  //     A Rocket collides with nothing at all (4.5.4), so no robot is armed
  //     and nothing is touched for the whole burst. Nor during the revive
  //     hold, where the player cannot be hurt (decision K) - but the robots
  //     are still armed, so the world does not stop noticing them.
  if (state.outcome === "climbing" && !rocketThisFrame) {
    if (state.reviveLeft === 0) {
      armRobots(state, column);
      const struck = enemyContact(state, column, prevX, prevY);
      if (struck.length > 0) {
        // In order: an active Barrier (a window, nothing consumed), the grace
        // frames after a Bubble popped, a Bubble, a Halo, then the run ends.
        const rescued = state.halo === 1;
        if (!survivesContact(state)) {
          state.vx = 0;
          state.outcome = "struck";
        } else if (rescued && state.halo === 0) {
          // **The Halo destroyed what struck** (decision H), all of it, on
          // the frame the player was saved. `rescued && now spent` is what
          // identifies a Halo rescue rather than a Barrier or a Bubble: those
          // two leave the Halo where it was, and only a Halo rescue destroys
          // anything. A rescue from a fall or a thorny landing reaches this
          // line with no `struck` list at all, which is why they destroy
          // nothing without needing to be excluded.
          for (const index of struck) column.defeatByHalo(index, state.frame);
        }
      }
    } else {
      armRobots(state, column);
    }
  }

  // 6. Camera never descends.
  const anchored = state.y - CAMERA_ANCHOR_FX;
  if (anchored < state.cameraY) state.cameraY = anchored;

  // 7. Altitude.
  if (state.y < state.minY) state.minY = state.y;

  // 8. Generation and culling.
  cull(state, column);

  // 8a. The Rising Flame (amendment 5). Before the fall, so that a climber who
  //     drops into fire they can see is burned rather than "fell" - the flame
  //     is what got them. When the front is below the screen a fall still
  //     happens first, because the player leaves the view before reaching it.
  //
  //     **Only a Phoenix Feather saves a climber from it** (5.4). A Bubble
  //     would pop and leave them standing in the same fire; a Barrier guards
  //     against enemies; a Rocket is never caught, because it outruns the
  //     front. Not during the hold, which never reaches this stage.
  if (state.outcome === "climbing" && hasFlame(state.mode) && flameReaches(state)) {
    if (haloRescues(state)) haloRescue(state);
    else {
      state.vx = 0;
      state.outcome = "burned";
    }
  }

  // 9. Death: the player's top edge has left the bottom of the view.
  //
  //    A Halo rescues from this as well as from an enemy (4.5.2 and the
  //    brief), and a rescue rebases the camera - so it runs before the fall is
  //    recorded, and the restored position is not re-tested this frame.
  //
  //    Not while the hold is running: the player is parked at the camera
  //    anchor and cannot be hurt, and a rescue that could trigger a second
  //    rescue would be a loop with nothing to stop it.
  if (
    state.outcome === "climbing" &&
    state.reviveLeft === 0 &&
    state.y - PLAYER_HALF_H_FX > state.cameraY + WORLD_H_FX
  ) {
    if (haloRescues(state)) haloRescue(state);
    else state.outcome = "fell";
  }

  // 9a. The clocks that are spent by time rather than by the player: the Ray
  //     Gun's duration and the Bubble's grace window. At the END of the frame,
  //     so that a window set to 30 on frame F covers frames F+1 to F+30 - and
  //     so that a Ray Gun taken on frame P fires on frame P and is held for
  //     exactly 900 frames rather than 901. The Spring Shoes count bounces and
  //     the Bubble counts hits, so neither is here, which is also what makes
  //     all of them immune to buffering: a paused frame never runs.
  tickClocks(state, graceBefore);

  // 10. Frame advance and hard run cap.
  state.frame += 1;
  if (state.outcome === "climbing" && state.frame >= MAX_FRAMES) state.outcome = "fell";

  // Rebase last, so the state handed to the trace hash is always canonical.
  rebase(state);

  return true;
};
