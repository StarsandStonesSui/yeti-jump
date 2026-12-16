/**
 * The weapon stage (amendment 4.7, Phase 3B).
 *
 * One function, `fight`, runs once per frame from `sim.ts`. Everything it
 * does is integer or fixed-point, and every decision comes from `SimState`,
 * the `Column` and the frame - so a replay that feeds the same tape through
 * the same column arms the same weapon on the same frame.
 *
 * **Where the stage runs, and why.** After the landing test, before enemy
 * contact. A shot therefore resolves on the frame it was fired, so an enemy
 * defeated this frame cannot also kill the player this frame: the shot that
 * was fast enough saves the climber, which is the reading a player expects
 * from what they saw. Running it after contact would let a dead enemy's body
 * still collect the kill; running it before the landing test would aim from
 * last frame's position.
 *
 * **Order inside the stage**, which matters as much as where the stage sits:
 *
 *   1. cooldown counts down
 *   2. facing follows `vx`
 *   3. the current action advances, and a Balloon releases when its craft ends
 *   4. a held fire button begins a new action, projectile weapons firing at once
 *   5. every live projectile moves and resolves its hits, the new one included
 *   6. a swing resolves this frame's arc segment
 *   7. an active barrier damages anything it overlaps that it has not yet hit
 *
 * Step 4 before step 5 is what makes a shot land on its own frame. Step 3
 * before step 4 is what stops an action being begun and advanced in the same
 * frame, which would leave every timer a frame short.
 */
import type { Column } from "./column.js";
import { PlatformType, type Row } from "./column.js";
import { type Hazard, enemyBody } from "./contact.js";
import { PLAYER_HALF_H_FX, WORLD_H_FX, WORLD_W, WORLD_W_FX } from "./constants.js";
import { bodyOf, enemyLeft, enemyTop } from "./enemies.js";
import { SCALE } from "./fixed.js";
import { type BoxFx, circleHitsBox, segmentHitsBox } from "./geometry.js";
import { RAY_GUN_SPLASH, rayRingHalf } from "./powerups.js";
import type { SimState } from "./sim.js";
import {
  BALLOON_CRAFT,
  BALLOON_DOG_SPEED_FX,
  BARRIER_ACTIVE,
  BARRIER_RADIUS,
  BalloonModel,
  MAX_PROJECTILES,
  PROJECTILE_HALF,
  PROJECTILE_LIFETIME,
  SWORD_ARC,
  SWORD_BLADE,
  SWORD_SWING,
  WITCH_OFFSET_X,
  WITCH_OFFSET_Y,
  Weapon,
  actionFrames,
  aimAt,
  aimUp,
  balloonModel,
  replacesFactionWeapon,
  speedFxOf,
  statsOf,
  weaponOfPickup,
  witchXFx,
  witchYFx,
} from "./weapons.js";

const wrapped = (left: number): number => {
  let x = left % WORLD_W;
  if (x < 0) x += WORLD_W;
  return x;
};

/** The three places a box can sit around the cylinder, in whole pixels. */
const SEAM_OFFSETS: readonly number[] = [-WORLD_W, 0, WORLD_W];

/**
 * An enemy's body as an fx box, wrapped and shifted to one seam copy.
 *
 * Exported because the renderer needs the same box: the barrier's contact
 * flash is drawn where an enemy touches the circle, and "touches" has to mean
 * the same thing on screen as it does in `barrierPulse`. A second copy of
 * these four lines in the render layer is how a drawn hitbox and a real one
 * drift apart.
 */
export const enemyBoxFx = (body: Hazard, state: SimState, offset: number): BoxFx => {
  const left = (wrapped(body.left) + offset) * SCALE;
  const top = (body.top - state.origin) * SCALE;
  return {
    left,
    top,
    right: left + body.width * SCALE,
    bottom: top + body.height * SCALE,
  };
};

/** A box grown outwards by `pixels` on every side (a Minkowski sum). */
const grownBy = (box: BoxFx, pixels: number): BoxFx => ({
  left: box.left - pixels * SCALE,
  top: box.top - pixels * SCALE,
  right: box.right + pixels * SCALE,
  bottom: box.bottom + pixels * SCALE,
});

/** The row's enemy if it is there and still alive, else null. */
const livingEnemy = (column: Column, index: number): Row | null => {
  if (column.isDestroyed(index)) return null;
  const row = column.rowAt(index);
  if (row.enemy === null || row.type === PlatformType.SUMMIT) return null;
  if (column.isEnemyDefeated(index)) return null;
  return row;
};

/** Top and bottom of the visible view, as offsets from origin, in fx. */
const viewBounds = (state: SimState): { top: number; bottom: number } => ({
  top: state.cameraY,
  bottom: state.cameraY + WORLD_H_FX,
});

/**
 * Horizontal separation between two x **across the screen**, in fx (amendment
 * 4 v1.6, decision B).
 *
 * It used to be the shorter of the two ways round the cylinder, which 4.7.1
 * asked for and which v1.6 withdraws for aiming. The camera never follows the
 * player's x, so the world is exactly as wide as the screen and the player's
 * x *is* where they are on screen: an enemy sixty pixels away the wrapped way
 * round is two thirds of the screen away to look at, and a shot aimed at it
 * left one edge and arrived at the other. The plain difference is what the
 * player sees.
 *
 * Both arguments are already wrapped into [0, WORLD_W_FX), so this is the
 * on-screen separation with no further work.
 *
 * The wrap-aware comparison stays where it was right - `lerpWrapped`, the
 * landing overlap test, enemy contact - because the climber really does wrap.
 */
const screenDelta = (fromFx: number, toFx: number): number => toFx - fromFx;

export interface Target {
  readonly index: number;
  /** Whole pixels from the player's centre to the body's centre, wrap-aware. */
  readonly dx: number;
  readonly dy: number;
}

/**
 * The closest living enemy whose body is inside the visible view, by squared
 * distance from the player's centre to the body's centre (amendment 4.7.1),
 * measured **across the screen** rather than around the cylinder (v1.6,
 * decision B) - so the target is the closest enemy as the player sees it.
 *
 * **Ties go to the lowest row index**, which the ascending loop gives for
 * free: a later row must be strictly closer to displace an earlier one. Ties
 * are not rare - two enemies placed symmetrically about the player are
 * exactly equidistant in integer arithmetic - and without the rule the winner
 * would depend on iteration order, which is the kind of thing that differs
 * between engines.
 *
 * Squared distance is compared in **whole pixels**, so the comparison is
 * between numbers in the hundreds of thousands rather than the hundreds of
 * billions, and no square root is taken for a comparison that never needed
 * one.
 */
export const findTarget = (state: SimState, column: Column): Target | null => {
  const view = viewBounds(state);
  let best: Target | null = null;
  let bestSquared = 0;

  for (let index = state.nextRow; index <= column.topIndex; index += 1) {
    const row = livingEnemy(column, index);
    if (row === null || row.enemy === null) continue;

    const body = bodyOf(row.enemy.type);
    const topFx = (enemyTop(row.y, row.enemy.type) - state.origin) * SCALE;
    const bottomFx = topFx + body.height * SCALE;
    // "Inside the visible view": the body has to be on screen somewhere. The
    // world is exactly as wide as the view, so only the vertical can fail.
    if (bottomFx <= view.top || topFx >= view.bottom) continue;

    // The body's centre **wrapped into the screen** (v1.6, decision B).
    // Only the left edge used to be wrapped, so a body straddling the seam
    // reported a centre past WORLD_W and measured as if the screen went on
    // past its own edge. Decision A means a generated enemy never straddles
    // the seam, so this is reachable only from a planted column - but "as
    // the player sees it" has to have one answer, and the wrapped centre is
    // the one every other x in the simulation already uses.
    const centreFx =
      wrapped(enemyLeft(row.x, row.enemy.type, row.enemy.side) + (body.width >> 1)) * SCALE;
    const dx = Math.trunc(screenDelta(state.x, centreFx) / SCALE);
    const dy = Math.trunc((topFx + ((body.height * SCALE) >> 1) - state.y) / SCALE);
    const squared = dx * dx + dy * dy;
    if (best === null || squared < bestSquared) {
      best = { index, dx, dy };
      bestSquared = squared;
    }
  }
  return best;
};

/**
 * The velocity a shot leaves with: at the target, or straight up (4.7.1).
 *
 * `findTarget` reports the separation from the **climber's** centre, so a
 * weapon that fires from somewhere else has to correct for the difference.
 * Only the Tiny Witch does: her shots leave from her own position, 20 px to
 * one side and 24 px up, so the target is that much further the other way.
 * Whole pixels throughout, which is what `aimAt` wants anyway.
 *
 * She never fires with no target (4.5.7), so the `aimUp` branch is still only
 * ever reached by a weapon the player fired themselves.
 */
const launchVelocity = (
  state: SimState,
  column: Column,
  speedFx: number,
  from: Weapon = Weapon.NONE,
): { vx: number; vy: number } => {
  const target = findTarget(state, column);
  if (target === null) return aimUp(speedFx);
  if (from !== Weapon.TINY_WITCH) return aimAt(target.dx, target.dy, speedFx);
  return aimAt(
    target.dx + state.facing * WITCH_OFFSET_X,
    target.dy + WITCH_OFFSET_Y,
    speedFx,
  );
};

/** Applies damage, counts it, and reports whether the enemy died. */
const hurt = (state: SimState, column: Column, row: Row, amount: number): boolean => {
  if (row.enemy === null) return false;
  const died = column.damageEnemy(
    row.index,
    amount,
    bodyOf(row.enemy.type).hitPoints,
    state.frame,
    row.enemy.type,
  );
  // The running total goes into the trace hash, so a replay that dealt
  // different damage diverges even if every position happened to line up.
  state.damageDealt += amount;
  return died;
};

/**
 * Offers every living enemy on screen to `reach`, and `onHit` for each one it
 * connects with. `onHit` returning true abandons the rest of the sweep, which
 * is how a projectile stops when its pierce is spent.
 *
 * Wrap-aware: each enemy is offered at all three positions it can occupy
 * around the cylinder, and at most one of them counts. The loop is over row
 * indices in ascending order and never over a Map, so the order is the same
 * on every engine (spec 3.6).
 */
const sweep = (
  state: SimState,
  column: Column,
  reach: (box: BoxFx) => boolean,
  onHit: (row: Row) => boolean,
): void => {
  for (let index = state.nextRow; index <= column.topIndex; index += 1) {
    const row = livingEnemy(column, index);
    if (row === null) continue;
    const body = enemyBody(row);
    if (body === null) continue;
    for (const offset of SEAM_OFFSETS) {
      if (!reach(enemyBoxFx(body, state, offset))) continue;
      if (onHit(row)) return;
      break; // One hit per enemy per reach, however many seam copies overlap.
    }
  }
};

// --- Projectiles (4.7.3) -----------------------------------------------------

/**
 * Where a weapon's shots leave from, in fx.
 *
 * The climber's own centre for everything held, and **the Tiny Witch's own
 * position** for hers (4.5.7): she is a companion with a position of her own,
 * which no weapon before her had, and a beam that left the climber's chest
 * while she waved her hands twenty pixels away would say she was decoration.
 */
const originOf = (state: SimState, kind: Weapon): { x: number; y: number } =>
  kind === Weapon.TINY_WITCH
    ? { x: witchXFx(state.x, state.facing), y: witchYFx(state.y) }
    : { x: state.x, y: state.y };

const spawn = (
  state: SimState,
  kind: Weapon,
  vx: number,
  vy: number,
  damage: number,
  pierce: number,
  model: number,
): void => {
  const from = originOf(state, kind);
  state.projectiles.push({
    x: from.x,
    y: from.y,
    vx,
    vy,
    kind,
    model,
    damage,
    pierce,
    born: state.frame,
    anchorX: from.x,
    anchorY: from.y,
  });
};

/**
 * Moves every projectile, resolves its hits, and drops the finished ones.
 *
 * A projectile is a point swept from where it was to where it is, against
 * each enemy's box grown by `PROJECTILE_HALF` - the same answer as sweeping a
 * small box, with one rectangle instead of two and no second swept shape to
 * reason about. The sweep is exact, so a shot at 16 px a frame cannot pass
 * through a 22 px enemy at any sub-pixel offset.
 *
 * Tested against **bodies only**: not gloves, not tentacles, so a punching
 * Robot cannot block a shot with its fist.
 *
 * Platforms are passed straight through. That is a starting point rather than
 * a decision - it keeps every shot useful, where a shot that stopped on the
 * rung its target stands on would make most angles unusable.
 */
const stepProjectiles = (state: SimState, column: Column): void => {
  const view = viewBounds(state);
  let live = 0;

  for (let i = 0; i < state.projectiles.length; i += 1) {
    const shot = state.projectiles[i];
    if (shot === undefined) continue;

    const fromX = shot.x;
    const fromY = shot.y;
    const toX = shot.x + shot.vx;
    const toY = shot.y + shot.vy;

    // **No wrap** (amendment 4 v1.6, decision B). A projectile flies at its
    // target within the screen and is removed on the frame it reaches a side
    // edge; it used to continue from the other edge, which with aiming
    // measured across the screen has nothing left to be aimed at and read as
    // a second shot appearing from nowhere. The segment is still swept to
    // where it got to, so a shot that reaches an enemy and the edge on the
    // same frame deals its damage first.
    const leftTheScreen = toX <= 0 || toX >= WORLD_W_FX;

    let remaining = shot.pierce;
    let spent = false;
    // The Ray Gun's ring has a hit box that **grows with the drawing**, from
    // 8 px across to 24 over its first thirty frames (decision G), so what is
    // on screen is what can hit. Every other projectile is a point swept
    // against a box grown by PROJECTILE_HALF.
    const half =
      shot.kind === Weapon.RAY_GUN ? rayRingHalf(state.frame - shot.born) : PROJECTILE_HALF;
    sweep(
      state,
      column,
      (box) => segmentHitsBox(fromX, fromY, toX, toY, grownBy(box, half)),
      (row) => {
        hurt(state, column, row, shot.damage);
        // The splash, on the same frame and in ascending row order: 1 damage
        // to every OTHER living enemy whose body is on screen, by the same
        // visibility test auto-aim uses (decision G). It is what makes the
        // ring worth the ability slot - a crowd dies to it and a lone enemy
        // barely notices.
        if (shot.kind === Weapon.RAY_GUN) raySplash(state, column, row.index);
        if (remaining <= 0) {
          spent = true;
          return true;
        }
        remaining -= 1;
        return false;
      },
    );

    shot.x = toX;
    shot.y = toY;
    shot.pierce = remaining;

    const gone =
      spent ||
      leftTheScreen ||
      state.frame - shot.born >= PROJECTILE_LIFETIME ||
      toY < view.top - PLAYER_HALF_H_FX ||
      toY > view.bottom + PLAYER_HALF_H_FX;
    if (gone) continue;

    state.projectiles[live] = shot;
    live += 1;
  }

  state.projectiles.length = live;
};

/**
 * One damage to every living enemy on screen except the one the ring struck
 * (4.5.5, decision G).
 *
 * Ascending row order, stated because it is observable: a Pug at 5 hit points
 * and a Squid at 2 both reach zero on different shots, and `column.defeats()`
 * records the order they died in. The visibility test is `findTarget`'s - the
 * body has to be inside the view - so "on screen" means the same thing to the
 * splash as it does to aiming, and a player can predict it from what they see.
 *
 * A ring that strikes nothing splashes nothing: this is only ever called from
 * the sweep's own hit.
 */
const raySplash = (state: SimState, column: Column, struck: number): void => {
  const view = viewBounds(state);
  for (let index = state.nextRow; index <= column.topIndex; index += 1) {
    if (index === struck) continue;
    const row = livingEnemy(column, index);
    if (row === null || row.enemy === null) continue;
    const body = bodyOf(row.enemy.type);
    const topFx = (enemyTop(row.y, row.enemy.type) - state.origin) * SCALE;
    const bottomFx = topFx + body.height * SCALE;
    if (bottomFx <= view.top || topFx >= view.bottom) continue;
    hurt(state, column, row, RAY_GUN_SPLASH);
  }
};

// --- The sword (4.7.6) -------------------------------------------------------

/**
 * This frame's arc segment, as a swept segment against every enemy box.
 *
 * Segment `i` of a twelve-frame swing runs from the table's point `i` to
 * point `i + 1`, offset by the player's centre, with x negated when facing
 * left. The frame-per-segment mapping is what makes a swing read as a sweep
 * rather than a hitbox appearing: an enemy at 3 o'clock is hit at frame 6.
 *
 * **If facing flips mid-swing the arc continues on the other side** from the
 * segment it had reached, rather than restarting or cancelling (4.7.6). That
 * falls out of reading `facing` fresh each frame and indexing by `action`,
 * and is a property worth naming because it looks like an accident.
 */
const swingSegment = (state: SimState, column: Column, actionStart: number): void => {
  const i = state.action;
  if (i < 0 || i >= SWORD_SWING) return;
  const from = SWORD_ARC[i] as readonly [number, number];
  const to = SWORD_ARC[i + 1] as readonly [number, number];
  const damage = statsOf(Weapon.SWORD).damage;

  const x0 = state.x + state.facing * from[0] * SCALE;
  const y0 = state.y + from[1] * SCALE;
  const x1 = state.x + state.facing * to[0] * SCALE;
  const y1 = state.y + to[1] * SCALE;

  sweep(
    state,
    column,
    (box) => segmentHitsBox(x0, y0, x1, y1, grownBy(box, SWORD_BLADE)),
    (row) => {
      // Each enemy is hit at most once per swing, whichever segment reaches it.
      if (column.wasHitBy(row.index, actionStart)) return false;
      column.markHitBy(row.index, actionStart);
      hurt(state, column, row, damage);
      return false;
    },
  );
};

// --- The barrier (4.7.5) -----------------------------------------------------

/**
 * Every enemy the circle overlaps takes 100 damage, once per activation.
 *
 * "Once per activation" is the whole mechanic: an enemy that stays inside for
 * all 180 frames takes 100, not 100 a frame. It is checked on every active
 * frame rather than only on the activation, because an enemy that walks in
 * later - or a tentacle that arrives on its own cycle - has to be hit too.
 * That case is also exactly why v1.2 made the barrier protect: before the
 * damage can reach such an enemy, contact with it would have ended the run.
 */
const barrierPulse = (state: SimState, column: Column, actionStart: number): void => {
  const damage = statsOf(Weapon.BARRIER).damage;
  const radius = BARRIER_RADIUS * SCALE;
  sweep(
    state,
    column,
    (box) => circleHitsBox(state.x, state.y, radius, box),
    (row) => {
      if (column.wasHitBy(row.index, actionStart)) return false;
      column.markHitBy(row.index, actionStart);
      hurt(state, column, row, damage);
      return false;
    },
  );
};

/**
 * Whether the barrier is up, and therefore whether enemy contact applies at
 * all this frame (amendment 4.7.5, v1.2).
 *
 * It is not a Bubble: there is no charge to consume and nothing pops. For 180
 * frames, contact with a body, a glove or a tentacle simply does not end the
 * run.
 */
export const barrierProtects = (state: SimState): boolean =>
  state.weapon === Weapon.BARRIER && state.action >= 0 && state.action < BARRIER_ACTIVE;

/** Whether the sword is mid-swing. The renderer draws the attack pose for it. */
export const swordSwinging = (state: SimState): boolean =>
  state.weapon === Weapon.SWORD && state.action >= 0 && state.action < SWORD_SWING;

/** Whether a Balloon Animal is being crafted. Also an attack pose. */
export const balloonCrafting = (state: SimState): boolean =>
  state.weapon === Weapon.BALLOON && state.action >= 0 && state.action < BALLOON_CRAFT;

// --- The stage ---------------------------------------------------------------

/**
 * Releases the crafted animal, aimed at whatever is closest **now** rather
 * than at whatever was closest when the craft began: sixty frames is a second,
 * and a target chosen a second ago is usually gone.
 *
 * The three models are one mechanic with different speeds and different
 * drawing. The dog travels at twice the player's top speed (4.7.7); the bird
 * and the giraffe at the table's 6 px a frame, the giraffe differing in that
 * the renderer draws its neck from the anchor to the tip - and the tip is the
 * projectile, so "hits when its tip reaches the body" is just the sweep.
 *
 * That makes the model a visual distinction plus the dog's speed, and nothing
 * tactical. Making the three differ in play is a tuning question and a
 * deliberate non-goal here: the amendment's own suggestion for the dog is
 * "keep it simple and deterministic", and a true platform-to-platform hop is
 * not worth the complexity yet.
 */
const releaseBalloon = (state: SimState, column: Column, craftStart: number): void => {
  const stats = statsOf(Weapon.BALLOON);
  const model = balloonModel(craftStart, state.shots);
  const speedFx =
    model === BalloonModel.DOG ? BALLOON_DOG_SPEED_FX : speedFxOf(Weapon.BALLOON);
  const aimed = launchVelocity(state, column, speedFx);
  spawn(state, Weapon.BALLOON, aimed.vx, aimed.vy, stats.damage, stats.pierce, model);
};

/**
 * Begins whatever this weapon's fire does, and sets the cooldown.
 *
 * `inSlot` says which pair of timers the weapon owns: the faction weapon uses
 * `cooldown`/`action`, and whatever holds the weapon slot uses
 * `slotCooldown`/`slotAction`. Passing it rather than deriving it from the
 * weapon is deliberate - `fight` has already decided which weapon is which,
 * and deriving it twice is how the two answers come to disagree.
 */
const beginAction = (
  state: SimState,
  weapon: Weapon,
  column: Column,
  inSlot: boolean,
): void => {
  const stats = statsOf(weapon);

  // A full flight deck refuses the shot and leaves the cooldown ready, so the
  // weapon fires on the first frame a slot frees. See MAX_PROJECTILES: this
  // is also the Tiny Witch's "when the cap is full she waits" (4.5.7), which
  // needs no rule of its own - and she is the first weapon that can actually
  // reach the bound.
  if (stats.projectile && state.projectiles.length >= MAX_PROJECTILES) return;

  if (stats.projectile && weapon !== Weapon.BALLOON) {
    const aimed = launchVelocity(state, column, speedFxOf(weapon), weapon);
    spawn(state, weapon, aimed.vx, aimed.vy, stats.damage, stats.pierce, 0);
  }

  state.shots += 1;
  // The weapon slot's clock is its own, so holding a pickup does not reset
  // the faction weapon's cooldown and firing one does not spend it.
  if (inSlot) {
    state.slotCooldown = stats.cooldown;
    state.slotAction = 0;
  } else {
    state.cooldown = stats.cooldown;
    state.action = 0;
  }
};

/**
 * Advances one weapon's action by a frame, releasing a Balloon when its craft
 * ends.
 *
 * Pulled out of `fight` in v1.5, because there are now **two** actions that
 * can be running at once: a Tiny Witch casts beside a faction weapon swinging
 * (4.5.7). Inline, the second one would have been a copy of the first.
 */
const advanceAction = (
  state: SimState,
  weapon: Weapon,
  column: Column,
  inSlot: boolean,
): void => {
  let action = inSlot ? state.slotAction : state.action;
  if (action >= 0) {
    action += 1;
    // After the increment, not before: `action` is frames elapsed, so on the
    // frame after the action began it is 1 and the start is this frame minus
    // one. Computing it first would put the start a frame late, and the
    // balloon's model - mixed from the craft's start frame - would be wrong.
    const start = state.frame - action;
    if (weapon === Weapon.BALLOON && action === BALLOON_CRAFT) {
      releaseBalloon(state, column, start);
    }
    if (action >= actionFrames(weapon)) action = -1;
  }
  if (inSlot) state.slotAction = action;
  else state.action = action;
};

/**
 * The Tiny Witch's shot: the first use of 4.7.4's `auto` column (4.5.7, v1.5,
 * decision F).
 *
 * **No input is read.** Whether she fires is decided by her cooldown, her
 * action, the projectile count and what is on screen - every one of which is
 * already in `SimState` or the `Column`, so a replay of the same tape fires
 * her on the same frames. That is what lets her exist without a byte in the
 * tape or a draw from a stream.
 *
 * **Only while an enemy is in view.** This is her one departure from 4.7.1's
 * "a shot with no target fires straight up", and the amendment states it: a
 * weapon the player chose to fire into empty space costs them a cooldown they
 * chose to spend, but a companion firing at nothing for sixty seconds is
 * noise. So no target means no shot and no cooldown spent, exactly as a full
 * projectile cap does.
 */
const witchFires = (state: SimState, column: Column): void => {
  if (state.slotCooldown > 0 || state.slotAction >= 0) return;
  if (findTarget(state, column) === null) return;
  beginAction(state, Weapon.TINY_WITCH, column, true);
};

/**
 * One frame of the weapon stage. Everything it changes is in `SimState` or
 * the `Column`.
 */
export const fight = (state: SimState, fire: number, column: Column): void => {
  // Facing first, and for every run including one carrying no weapon at all.
  //
  // It is the sign of vx, unchanged when vx is 0, starting right (4.7.6).
  // Kept outside the weapon check deliberately: facing is a fact about the
  // player, and it is in the trace hash. If it only moved when a weapon was
  // held, a faction-0 run and a faction-4 run that pressed the same buttons
  // would hash differently without either of them firing - which is a
  // divergence between the client and the verifier waiting to happen.
  if (state.vx > 0) state.facing = 1;
  else if (state.vx < 0) state.facing = -1;

  // 1. Cooldowns. **Both pairs count down whenever they are set**, and that
  //    is what makes two guarantees hold at once: the faction weapon's keeps
  //    counting while a pickup displaces it (4.5.5, 4.5.6), so the Barrier is
  //    ready again the moment the pickup expires rather than 180 frames
  //    after it; and a Tiny Witch's own clock runs beside a faction weapon's
  //    rather than instead of it (4.5.7).
  //
  //    `cooldown`/`action` always belong to the faction weapon and
  //    `slotCooldown`/`slotAction` always to whatever holds the weapon slot,
  //    so neither has to ask who it is describing.
  if (state.cooldown > 0) state.cooldown -= 1;
  if (state.slotCooldown > 0) state.slotCooldown -= 1;

  // Who is holding what (4.5, v1.5, decision C).
  const slot = weaponOfPickup(state.weaponPickup);
  const displaced = replacesFactionWeapon(slot);
  // The faction weapon, unless a Ray Gun or a Crossbow has displaced it.
  const faction = displaced ? Weapon.NONE : state.weapon;
  // What the fire button fires, and what fires itself (4.7.4's `auto`).
  const held = displaced ? slot : faction;
  const auto = slot !== Weapon.NONE && statsOf(slot).auto ? slot : Weapon.NONE;

  // 3. The current actions advance. There can now be **two** of them - a Tiny
  //    Witch casting beside a Monk's barrier - so each is advanced by the
  //    weapon that owns its field. A Balloon releases on the frame its craft
  //    ends, which is the frame `action` reaches BALLOON_CRAFT.
  if (faction !== Weapon.NONE) advanceAction(state, faction, column, false);
  if (slot !== Weapon.NONE) advanceAction(state, slot, column, true);

  // 4. Hold-to-fire: while fire is held the weapon fires whenever it can. The
  //    button drives the slot when the slot has displaced the faction weapon,
  //    and the faction weapon otherwise; a Tiny Witch is never driven by it.
  if (held !== Weapon.NONE && fire !== 0) {
    const cooldown = displaced ? state.slotCooldown : state.cooldown;
    const action = displaced ? state.slotAction : state.action;
    if (cooldown === 0 && action < 0) beginAction(state, held, column, displaced);
  }

  // 4a. The automatic weapon, which reads no input at all (4.5.7, v1.5).
  if (auto === Weapon.TINY_WITCH) witchFires(state, column);

  // 5. Projectiles, including any fired this frame.
  if (state.projectiles.length > 0) stepProjectiles(state, column);

  // 6 and 7. The melee weapons, which resolve where they are rather than by
  //          travelling. `actionStart` identifies this swing or activation.
  //          A displaced faction weapon has neither, which is the whole of
  //          "a Monk holding a Ray Gun or a Crossbow has no Barrier" - and a
  //          Monk with a Tiny Witch beside him still has one, because she
  //          displaces nothing.
  if (!displaced && state.action >= 0) {
    const actionStart = state.frame - state.action;
    if (state.weapon === Weapon.SWORD) swingSegment(state, column, actionStart);
    else if (state.weapon === Weapon.BARRIER) barrierPulse(state, column, actionStart);
  }
};
