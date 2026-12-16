/**
 * Climbs (amendment 5).
 *
 * A climb is a **mode**: a different set of rules hung on the same column.
 * The mode is in the tape (version 3), because it changes the simulation, and
 * it is the only thing that tells a replay which rules to apply - exactly the
 * argument that put the faction id in the tape in amendment 4.7.2.
 *
 * Mode 0 is the original climb, and **everything about it is unchanged**: no
 * rule reads the mode except the Rising Flame, and the trace hash folds the
 * flame only when there is one. So every tape recorded before amendment 5
 * replays to the hash it always had, and a mode-0 run is what a v2 tape
 * decodes as.
 *
 * Adding a climb is adding a row here and a rule in sim.ts. The House Marean
 * and Bastion Clans climbs are expected to be ids 2 and 3; nothing assumes
 * there are two.
 *
 * **Ids 0 to 9 are the game's own climbs, and 10 upwards are guest climbs**
 * (amendment 6, decision A). A guest climb is a collaboration: the same column
 * under some set of rules already here, with a roster and a leaderboard of its
 * own. Keeping them in their own range is what lets the houses keep the ids
 * they were promised - 2 and 3 are still House Marean's and the Bastion Clans'
 * - without anybody having to renumber a climb people have already played.
 */
export const Mode = {
  /** The original climb: the first draft cast, no flame. */
  CLASSIC: 0,
  /** The Cinder Dominion climb: the Ascent of Ignivar, with the Rising Flame. */
  CINDER: 1,
  /**
   * Yeti Jump, the first guest climb (amendment 6): Lofi the Yeti and his
   * snowball, for the CLAY Hackathon.
   *
   * **The classic rules exactly.** `hasFlame` is false for it, no stage of
   * `step` reads it, and nothing is folded into the trace hash for it - a
   * Yeti Jump run and a first-climb run from the same seed and the same inputs
   * produce the same hash, because they are the same climb played by a
   * different cast. What the id buys is the thing that is genuinely separate:
   * its own leaderboard, and its own roster.
   */
  YETI: 10,
} as const;

export type Mode = (typeof Mode)[keyof typeof Mode];

export const MODES: readonly Mode[] = [Mode.CLASSIC, Mode.CINDER, Mode.YETI];

export const isMode = (value: number): value is Mode =>
  (MODES as readonly number[]).includes(value);

/** The first guest id. Below this is the game's own; at or above it is a collab. */
export const FIRST_GUEST_MODE = 10;

/**
 * Whether a climb is a guest climb (amendment 6, decision A).
 *
 * The one thing that reads it is the roster: a character with no climb of its
 * own is offered in every climb of the game's own, and in none of the guests',
 * so a guest cast and the first draft cast never appear on the same screen.
 */
export const isGuestMode = (mode: number): boolean => mode >= FIRST_GUEST_MODE;

/** Whether a mode carries the Rising Flame. Only the Cinder climb does, for now. */
export const hasFlame = (mode: number): boolean => mode === Mode.CINDER;
