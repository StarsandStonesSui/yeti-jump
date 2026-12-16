/**
 * Every sound the game makes, by id (amendment 4 §4.10.1, v1.8; Phase 3G,
 * decision D).
 *
 * One id per action, in the groups the owner gave them in, because the groups
 * are how the set is read: movement, weapons, hits, power-ups, the run, and
 * the interface. The id is the whole contract:
 *
 * - `voices.ts` gives each one a sound generated in code, so the full set
 *   works with no files at all;
 * - a file at `assets/raw/sounds/<id>.m4a` replaces that sound, art-optional
 *   exactly as every other asset is;
 * - the pipeline reports a file whose name is not one of these and skips it,
 *   which is why the list is exported rather than written out twice.
 *
 * Nothing here knows how a sound is played or when. `observer.ts` decides
 * when, from what it sees in the simulation; `engine.ts` decides how.
 */

/** Movement: landings, deflections and the fall. */
export const MOVEMENT_IDS = [
  "jump",
  "spring",
  "spring_shoes_bounce",
  "angled_deflect",
  "solid_bonk",
  "platform_break",
  "platform_vanish",
  "fall",
] as const;

/** Weapons, one each and every one different, plus the ready chime. Thirteen since v1.9. */
export const WEAPON_IDS = [
  "ninja_stars_throw",
  "flintlock_fire",
  "barrier_activate",
  "sword_swing",
  "agent_pistol_fire",
  "balloon_craft",
  "balloon_release",
  "ray_gun_fire",
  "crossbow_fire",
  "crossbow_reload",
  "tiny_witch_cast",
  // The Baguette's throw (amendment 4 v1.9's build, decision G): a soft
  // whooshing whirl, generated like the rest. **A hit uses the existing
  // `hit`**, which is what every other weapon's hit already uses, so the
  // seventh weapon adds one id rather than two.
  "baguette_throw",
  "weapon_ready",
] as const;

/** A shot or a swing landing, a defeat per enemy, and the two warnings. */
export const HIT_IDS = [
  "hit",
  "pug_defeat",
  "pug_helmet_defeat",
  "robot_defeat",
  "squid_defeat",
  "robot_punch",
  "squid_reach",
] as const;

/** A collect sound per pickup, and what each one does afterwards. */
export const POWERUP_IDS = [
  "spring_shoes_collect",
  "bubble_collect",
  "rocket_collect",
  "halo_collect",
  "ray_gun_collect",
  "crossbow_collect",
  "tiny_witch_collect",
  "bubble_pop",
  "bubble_expire",
  "rocket_burn",
  "rocket_end",
  "halo_rescue",
  "halo_revive",
] as const;

/**
 * The run itself.
 *
 * `band_enter` is **the same sound every time**, which decision D asks for in
 * those words: a sound that rose with the band would tell the player how many
 * bands there are, and how many there are is secret (amendment 4.2.2).
 */
export const RUN_IDS = ["band_enter", "thorny_hit", "run_over", "summit"] as const;

/** The interface. */
export const UI_IDS = ["ui_tap", "run_start"] as const;

export const SOUND_IDS = [
  ...MOVEMENT_IDS,
  ...WEAPON_IDS,
  ...HIT_IDS,
  ...POWERUP_IDS,
  ...RUN_IDS,
  ...UI_IDS,
] as const;

export type SoundId = (typeof SOUND_IDS)[number];

const LOOKUP: ReadonlySet<string> = new Set<string>(SOUND_IDS);

/** Whether a name is one of the ids. What the pipeline checks a file against. */
export const isSoundId = (name: string): name is SoundId => LOOKUP.has(name);

/**
 * The one id that loops rather than playing once: the Rocket's burn, which
 * runs for as long as the burst does (decision D).
 */
export const LOOPING_ID = "rocket_burn" satisfies SoundId;
