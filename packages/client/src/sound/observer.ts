/**
 * When each sound happens (amendment 4 §4.10.3, v1.8; Phase 3G, decision D).
 *
 * **It watches, and nothing else.** Every sound is decided by comparing the
 * simulation state this frame against the state last frame, exactly as the
 * render layer's `AbilityWatch` decides when to draw a pop - so nothing here
 * can change a run, and a replay of a tape sounds like the run it recorded
 * because it goes through the same states. Ground rule 6: sound never reads or
 * writes simulation state except to observe it.
 *
 * Three rules hold it together:
 *
 * - **Once per frame, after the frame.** `observe` is called once per
 *   *successful* `step`, which is also why a buffering pause is silent: a
 *   refused frame advances nothing and is never observed.
 * - **Once per event.** Every transition is identified by a change, so a
 *   frame observed twice would notice nothing the second time, and a run
 *   re-armed rewinds the frame counter and forgets everything.
 * - **No new state in the simulation.** Nothing was added to `SimState` for
 *   sound, and the trace hash is untouched: every event below is derived from
 *   fields that were already there.
 */
import {
  type Column,
  EnemyType,
  PLAYER_HALF_H_FX,
  PlatformType,
  type Row,
  SCALE,
  SQUID_OUT,
  type SimState,
  WORLD_H,
  Weapon,
  canFire,
  rocketing,
  slotWeapon,
  squidPhase,
} from "@cosmic-jump/core";
import type { SoundOutput } from "./engine.js";
import type { SoundId } from "./ids.js";

/** Which sound a weapon makes when it fires a projectile. */
const PROJECTILE_SOUND: Readonly<Partial<Record<Weapon, SoundId>>> = {
  [Weapon.NINJA_STARS]: "ninja_stars_throw",
  [Weapon.FLINTLOCK]: "flintlock_fire",
  [Weapon.AGENT_PISTOL]: "agent_pistol_fire",
  [Weapon.BALLOON]: "balloon_release",
  [Weapon.RAY_GUN]: "ray_gun_fire",
  [Weapon.CROSSBOW]: "crossbow_fire",
  [Weapon.TINY_WITCH]: "tiny_witch_cast",
  // The Baguette (amendment 4 v1.9, decision G). Its hit uses the shared
  // `hit`, like every other weapon's, so it needed one id and not two.
  [Weapon.BAGUETTE]: "baguette_throw",
  /**
   * The Snowball (amendment 6, decision B): **the Ninja Stars' throw**.
   *
   * The weapon is their exact twin and the throw is the same throw, so it is
   * the same id rather than a forty-eighth voice that would have to be told
   * apart from the forty-seventh. A snowball leaving a hand and a shuriken
   * leaving a hand are the same short whip of air; what is different about
   * the snowball is what it looks like. If play-testing says otherwise, a
   * voice of its own is one row here and one in `ids.ts`.
   */
  [Weapon.SNOWBALL]: "ninja_stars_throw",
};

/**
 * Which sound a weapon makes when its **action** begins.
 *
 * Only the three that have an action rather than a shot: a swing, a barrier
 * going up, and a balloon being crafted. Every other weapon's sound comes
 * from the projectile it fired, which is the thing that was heard.
 */
const ACTION_SOUND: Readonly<Partial<Record<Weapon, SoundId>>> = {
  [Weapon.SWORD]: "sword_swing",
  [Weapon.BARRIER]: "barrier_activate",
  [Weapon.BALLOON]: "balloon_craft",
};

/** One defeat sound per enemy, by type. */
const DEFEAT_SOUND: Readonly<Record<EnemyType, SoundId>> = {
  [EnemyType.PUG]: "pug_defeat",
  [EnemyType.SQUID]: "squid_defeat",
  [EnemyType.ROBOT]: "robot_defeat",
  [EnemyType.PUG_HELMET]: "pug_helmet_defeat",
};

/** Which pickup sound each slot makes when it fills or is refreshed. */
const COLLECT_SOUND: Readonly<Record<string, SoundId>> = {
  spring: "spring_shoes_collect",
  bubble: "bubble_collect",
  rocket: "rocket_collect",
  halo: "halo_collect",
  [String(Weapon.RAY_GUN)]: "ray_gun_collect",
  [String(Weapon.CROSSBOW)]: "crossbow_collect",
  [String(Weapon.TINY_WITCH)]: "tiny_witch_collect",
};

/** How far above the view a row still counts as on screen, in whole px. */
const VIEW_MARGIN = 48;

export class SoundWatch {
  private frame = -1;
  private started = false;

  private vy = 0;
  private outcome = "climbing";
  private deflections = 0;
  private solidStrikes = 0;
  private damageDealt = 0;
  private springLeft = -1;
  private bubble: 0 | 1 = 0;
  private bubbleLeft = 0;
  private grace = 0;
  private rocketLeft = 0;
  private burning = false;
  private halo: 0 | 1 = 0;
  private reviveLeft = 0;
  private weaponPickup = 0;
  private weaponLeft = 0;
  private slotCooldown = 0;
  private couldFire: boolean | null = null;
  private highestBand = 0;
  private readonly brokenSeen = new Set<number>();
  private readonly defeatedSeen = new Set<number>();
  private readonly armedSeen = new Map<number, number>();

  constructor(private readonly out: SoundOutput) {}

  /**
   * Forgets the run. Called when a run is armed, and whenever the frame
   * counter goes backwards, which is the same thing seen from here.
   */
  forget(): void {
    this.frame = -1;
    this.started = false;
    this.vy = 0;
    this.outcome = "climbing";
    this.deflections = 0;
    this.solidStrikes = 0;
    this.damageDealt = 0;
    this.springLeft = -1;
    this.bubble = 0;
    this.bubbleLeft = 0;
    this.grace = 0;
    this.rocketLeft = 0;
    this.halo = 0;
    this.reviveLeft = 0;
    this.weaponPickup = 0;
    this.weaponLeft = 0;
    this.slotCooldown = 0;
    this.couldFire = null;
    this.highestBand = 0;
    this.brokenSeen.clear();
    this.defeatedSeen.clear();
    this.armedSeen.clear();
    // The one sound that is not retriggered has to be taken with it: a Rocket
    // that was burning when the run was abandoned would otherwise burn on.
    if (this.burning) this.out.loop("rocket_burn", false);
    this.burning = false;
  }

  /** The player tapped something in the interface. */
  tapped(): void {
    this.out.play("ui_tap");
  }

  /** Frame 0 is about to run. */
  runStarted(): void {
    this.out.play("run_start");
  }

  /**
   * One simulation frame, after it has run.
   *
   * `band` is the band the climber is in, which the client already works out
   * for the band announcement; it is passed in rather than computed here
   * because how many bands there are is secret and the client is not told
   * (amendment 4.2.2).
   */
  observe(state: SimState, column: Column, band = 0): void {
    if (state.frame < this.frame) this.forget();
    const first = !this.started;
    this.started = true;
    this.frame = state.frame;

    if (!first) {
      this.landing(state, column);
      this.platforms(column);
      this.slots(state);
      this.weapons(state);
      this.enemies(state, column);
      if (state.solidStrikes > this.solidStrikes) this.out.play("solid_bonk");
      if (state.deflections > this.deflections) this.out.play("angled_deflect");
      if (state.damageDealt > this.damageDealt) this.out.play("hit");
      if (band > this.highestBand) this.out.play("band_enter");
      this.ending(state);
    }

    this.rocket(state);
    this.remember(state, band);
  }

  // --- Landings ------------------------------------------------------------

  /**
   * What the climber landed on, and therefore what it sounded like.
   *
   * A landing is identified by the two things that are always true of one: the
   * climber was **falling** on the frame before, and its feet now sit exactly
   * on a row's top edge - which is where the swept test places them, to the
   * pixel. That is enough to tell the five landings apart without a flag in
   * the simulation, and it excludes everything that is not one:
   *
   * - a **breakable** row is not landed on at all (the climber falls through),
   *   so it is heard through the destroyed set instead;
   * - a **solid underside** is struck while rising, so the climber was not
   *   falling;
   * - a **Halo rescue** places the climber on a remembered position rather
   *   than on a row, which the revive hold rules out;
   * - the **Rocket's closing bounce** happens with `vy` already negative.
   */
  private landing(state: SimState, column: Column): void {
    if (state.reviveLeft > 0 || this.reviveLeft > 0) return;
    if (this.vy <= 0 || state.vy > 0) return;
    const feet = state.y + PLAYER_HALF_H_FX;
    const row = this.rowUnderFeet(state, column, feet);
    if (!row) return;

    if (row.type === PlatformType.SUMMIT) return; // The ending says it.
    if (row.type === PlatformType.VANISHING) return; // The destroyed set says it.
    if (row.type === PlatformType.THORNY) {
      // Whatever follows - a pop, a rescue, the end of the run - the thorns
      // were landed on, and that is the sound for it.
      this.out.play("thorny_hit");
      return;
    }
    if (row.spring) {
      this.out.play("spring");
      return;
    }
    // A Spring Shoe bounce is spent at a landing, so a count that fell is the
    // landing that spent it - and the eighth is spent on the frame the count
    // already reads zero, which the sentinel is what makes legible.
    if (state.springLeft < this.springLeft && this.springLeft >= 0) {
      this.out.play("spring_shoes_bounce");
      return;
    }
    this.out.play("jump");
  }

  /** The row whose top the climber's feet are sitting exactly on, if any. */
  private rowUnderFeet(state: SimState, column: Column, feetFx: number): Row | null {
    for (let index = state.nextRow; index <= column.topIndex; index += 1) {
      const row = column.rowAt(index);
      if ((row.y - state.origin) * SCALE === feetFx) return row;
    }
    return null;
  }

  /**
   * Platforms that left the column: a breakable one shatters, a vanishing one
   * disappears under the bounce it just gave.
   *
   * Watched through the column's render-only view of destroyed rows, which is
   * how the debris in `render.ts` already notices a break - so the two agree
   * about what happened by construction.
   *
   * **A vanishing row's bounce has no jump sound of its own.** It is one
   * event to the player - the platform gave way - and two sounds on one frame
   * would read as two things happening.
   */
  private platforms(column: Column): void {
    for (const index of column.destroyedIndices()) {
      if (this.brokenSeen.has(index)) continue;
      this.brokenSeen.add(index);
      const row = column.rowAt(index);
      if (row.type === PlatformType.BREAKABLE) this.out.play("platform_break");
      else if (row.type === PlatformType.VANISHING) this.out.play("platform_vanish");
    }
  }

  // --- Power-up slots ------------------------------------------------------

  /**
   * A collect sound per slot that filled or was refreshed, and then what each
   * slot does on its own: a Bubble popping or expiring, a Halo rescuing, the
   * revive hold ending.
   *
   * Collection is read from the slots rather than from `state.pickups`,
   * because the count says only that something was taken. A refresh is a
   * collection too - the player touched a pickup and it did something - so
   * "the clock went up" is the test rather than "the slot was empty".
   */
  /**
   * Whether a weapon pickup arrived in the slot this frame - a new one, or the
   * same one refreshed.
   *
   * Asked twice: once for its collect sound, and once by `weapons` to **not**
   * chime. A weapon that arrives arrives ready (4.5, v1.5), so the icon goes
   * to full opacity on the frame it is taken; the collect sound is what says
   * that, and the chime beside it would be two voices for one instant.
   */
  private weaponArrived(state: SimState): boolean {
    if (state.weaponPickup === 0) return false;
    return state.weaponPickup !== this.weaponPickup || state.weaponLeft > this.weaponLeft;
  }

  private slots(state: SimState): void {
    if (state.springLeft > this.springLeft) this.out.play(COLLECT_SOUND.spring as SoundId);
    if (state.bubbleLeft > this.bubbleLeft) this.out.play(COLLECT_SOUND.bubble as SoundId);
    if (state.rocketLeft > this.rocketLeft) this.out.play(COLLECT_SOUND.rocket as SoundId);
    if (state.halo === 1 && this.halo === 0) this.out.play(COLLECT_SOUND.halo as SoundId);
    if (this.weaponArrived(state)) {
      const sound = COLLECT_SOUND[String(slotWeapon(state))];
      if (sound) this.out.play(sound);
    }

    // A pop and an expiry are the same loss of the same charge, told apart by
    // the grace window: a pop opens it and an expiry does not (v1.7, decision
    // C, and DECISIONS.md under "Phase 3G").
    if (this.bubble === 1 && state.bubble === 0) {
      if (state.bubbleGrace > this.grace) this.out.play("bubble_pop");
      else this.out.play("bubble_expire");
    }

    if (this.halo === 1 && state.halo === 0) this.out.play("halo_rescue");
    // The two-second hold ending, which is the rescue bounce being set.
    if (this.reviveLeft > 0 && state.reviveLeft === 0) this.out.play("halo_revive");
  }

  // --- The Rocket ----------------------------------------------------------

  /**
   * The burn loops for as long as the burst does, and stops the moment it
   * ends - whether that is the burst running out, a Halo rescue taking it, or
   * the run ending with it still lit.
   */
  private rocket(state: SimState): void {
    const burning = rocketing(state) && state.outcome === "climbing";
    if (burning && !this.burning) this.out.loop("rocket_burn", true);
    if (!burning && this.burning) {
      this.out.loop("rocket_burn", false);
      this.out.play("rocket_end");
    }
    this.burning = burning;
  }

  // --- Weapons -------------------------------------------------------------

  /**
   * Fire, reload and ready.
   *
   * **A shot is heard through the projectile it made**, found by its `born`
   * frame: every projectile records the frame it was fired on, so the ones
   * born this frame are the shots fired this frame - which covers the player's
   * weapon and the Tiny Witch's automatic fire with one rule, and gets a
   * balloon's release right without reading its craft counter.
   *
   * The three weapons that make no projectile - the Sword, the Barrier and the
   * Balloon's craft - are heard through their action beginning, which is the
   * frame `action` reads 0.
   */
  private weapons(state: SimState): void {
    for (const shot of state.projectiles) {
      if (shot.born !== state.frame) continue;
      const sound = PROJECTILE_SOUND[shot.kind as Weapon];
      if (sound) this.out.play(sound);
    }

    if (state.action === 0) {
      const sound = ACTION_SOUND[state.weapon as Weapon];
      if (sound) this.out.play(sound);
    }

    // The reload finishing is the Crossbow's own readiness, and it is louder
    // information than the icon's chime: the art changes with it (4.5.6). So
    // it replaces `weapon_ready` on the frame they would both fire.
    const reloaded =
      slotWeapon(state) === Weapon.CROSSBOW && this.slotCooldown > 0 && state.slotCooldown === 0;
    if (reloaded) this.out.play("crossbow_reload");

    const ready = canFire(state);
    if (ready && this.couldFire === false && !reloaded && !this.weaponArrived(state)) {
      this.out.play("weapon_ready");
    }
  }

  // --- Enemies -------------------------------------------------------------

  /**
   * The defeats, and the two warnings.
   *
   * A defeat is read from the column's defeated rows rather than from the
   * per-type counters, because those count **weapon** defeats only: an enemy
   * destroyed by a Halo rescue (v1.4, decision H) never reaches them, and it
   * is still an enemy the player watched explode.
   *
   * The warnings are the two enemies that reach before they touch. A Robot
   * arming is eighteen frames of wind-up, which is the warning the amendment
   * gives it; a Squid's tentacle starts out on the frame its cycle begins. Only
   * for enemies on screen: a column holds hundreds of rows, and a squid four
   * screens up is not warning anyone.
   */
  private enemies(state: SimState, column: Column): void {
    for (const index of column.defeatedIndices()) {
      if (this.defeatedSeen.has(index)) continue;
      this.defeatedSeen.add(index);
      const enemy = column.rowAt(index).enemy;
      if (enemy) this.out.play(DEFEAT_SOUND[enemy.type]);
    }

    const top = state.cameraY - VIEW_MARGIN * SCALE;
    const bottom = state.cameraY + WORLD_H * SCALE;
    for (let index = state.nextRow; index <= column.topIndex; index += 1) {
      const row = column.rowAt(index);
      if (row.enemy === null) continue;
      if (column.isEnemyDefeated(index)) continue;
      const y = (row.y - state.origin) * SCALE;
      if (y < top || y > bottom) continue;

      if (row.enemy.type === EnemyType.ROBOT) {
        const armed = column.robotArmed(index);
        if (armed && this.armedSeen.get(index) !== armed.frame) {
          this.armedSeen.set(index, armed.frame);
          this.out.play("robot_punch");
        }
        continue;
      }
      if (row.enemy.type === EnemyType.SQUID) {
        // The frame the cycle turns over is the frame the tentacle starts out.
        // Pure arithmetic on the row and the frame (4.6.2), so a replay hears
        // it on the same frames.
        if (squidPhase(index, state.frame) === 0 && squidPhase(index, state.frame - 1) >= SQUID_OUT) {
          this.out.play("squid_reach");
        }
      }
    }
  }

  // --- The end of the run --------------------------------------------------

  /**
   * How the run ended.
   *
   * `run_over` is the sting every ending but the summit gets, and the cause
   * has already been heard where there was one: `thorny_hit` on the landing,
   * the enemy's own sounds for a strike. A fall has no cause to hear, so it
   * has a sound of its own.
   */
  private ending(state: SimState): void {
    if (this.outcome !== "climbing" || state.outcome === "climbing") return;
    if (state.outcome === "summited") {
      this.out.play("summit");
      return;
    }
    if (state.outcome === "fell") this.out.play("fall");
    this.out.play("run_over");
  }

  private remember(state: SimState, band: number): void {
    this.vy = state.vy;
    this.outcome = state.outcome;
    this.deflections = state.deflections;
    this.solidStrikes = state.solidStrikes;
    this.damageDealt = state.damageDealt;
    this.springLeft = state.springLeft;
    this.bubble = state.bubble;
    this.bubbleLeft = state.bubbleLeft;
    this.grace = state.bubbleGrace;
    this.rocketLeft = state.rocketLeft;
    this.halo = state.halo;
    this.reviveLeft = state.reviveLeft;
    this.weaponPickup = state.weaponPickup;
    this.weaponLeft = state.weaponLeft;
    this.slotCooldown = state.slotCooldown;
    this.couldFire = canFire(state);
    if (band > this.highestBand) this.highestBand = band;
  }
}
