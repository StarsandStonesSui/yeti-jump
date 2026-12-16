/**
 * What a character is made of: a species and a faction (amendment 4.7.2, v1.2).
 *
 * **Species is the costume, faction is the weapon, and they are independent.**
 * Six of each, paired one-to-one during development and all 36 combinations at
 * launch. The faction is what the tape carries, because the faction picks the
 * weapon and the weapon changes the run; the species changes nothing but what
 * is seen, so it never enters the tape.
 *
 * Both live here, in the asset pipeline, because which costume belongs to
 * which faction is a fact about art rather than about the simulation. They go
 * into the character manifest as **two separate fields**, which is what makes
 * reaching 36 combinations a data change: add rows here, add folders of art,
 * and nothing in the core, the client or the verifier has to know.
 *
 * **Nothing may infer one from the other, or either from the id.** The id
 * `knight_robot` happens to be a robot of the Knight faction, and the Robot is
 * also an enemy (amendment 4.6.1) - exactly the coincidence a rule that split
 * the folder name on an underscore would get wrong. The table is the only
 * source.
 *
 * A character with no entry here has no faction, carries id 0, and is kept out
 * of the picker. `tv_head` is in that position: it has only its old neutral
 * pose, and it stays in the manifest rather than being deleted so the art it
 * does have is not lost.
 */
import { Mode } from "@cosmic-jump/core";
import { FACTION_NONE } from "@cosmic-jump/shared";

/**
 * The six species that exist. Cosmetic, and never in the tape.
 *
 * **Still six, against seven factions** (amendment 4 v1.9, decision A).
 * Millhouse is a **human**, as the Secret Agent is, so the seventh character
 * added a faction and no species - which makes `human` the first species two
 * characters wear, and the first real test of the rule that nothing may read
 * one field from the other.
 */
export const SPECIES = ["frog", "kangaroo", "yeti", "robot", "human", "tree"] as const;
export type Species = (typeof SPECIES)[number];

export interface CharacterMakeup {
  readonly species: Species;
  /** Faction id, as `@cosmic-jump/shared` numbers them. */
  readonly faction: number;
}

/**
 * The seven development pairings, as data. At launch this becomes every
 * combination of `SPECIES` and the factions `@cosmic-jump/shared` lists - **six
 * species x seven factions = 42** since amendment 4 v1.9, where it was 36.
 *
 * **36 is withdrawn, and the reason the fields are separate is not.** Six
 * times six happened to be the arithmetic when v1.2 split them; the point was
 * always that reaching every combination is a data change. Seven factions is
 * that promise being kept: `millhouse` is one more row here and one more row
 * in `FACTIONS`, and nothing in the core, the client or the verifier learned
 * anything new.
 *
 * Note that `human` now appears twice. That is deliberate and it is the case
 * the independence rule exists for: a lookup keyed by species would hand a
 * Milly climber the Secret Agent's pistol.
 */
export const CHARACTERS: Readonly<Record<string, CharacterMakeup>> = {
  ninja_frog: { species: "frog", faction: 1 }, // Ninja
  pirate_kangaroo: { species: "kangaroo", faction: 2 }, // Pirate
  monk_yeti: { species: "yeti", faction: 3 }, // Monk
  knight_robot: { species: "robot", faction: 4 }, // Knight
  agent_human: { species: "human", faction: 5 }, // Secret Agent
  clown_tree: { species: "tree", faction: 6 }, // Clown
  // The seventh (v1.9, decision A). His id carries neither field, which is
  // the clearest case yet against inferring either from the folder name.
  millhouse: { species: "human", faction: 7 }, // Milly
  /**
   * The eighth (amendment 6, decision A): Lofi the Yeti, for the CLAY
   * Hackathon, carrying the Lofi faction's Snowball.
   *
   * **A yeti, and the second one.** `monk_yeti` wears the same species, which
   * makes `yeti` the second costume worn twice after `human` - and no more
   * remarkable than the first, because the two fields were separated for
   * exactly this. A lookup keyed by species would hand Lofi the Monk's
   * Meditation Barrier.
   *
   * Which climbs he is offered in is **not** here: it is `CHARACTER_CLIMBS`
   * below, because where a character appears is a different question from
   * what he is made of.
   */
  lofi_the_yeti: { species: "yeti", faction: 8 }, // Lofi
};

/**
 * The climbs a character is offered in, when it is not the whole game
 * (amendment 6, decision C).
 *
 * **Absent is the normal case and means "the game's own climbs"** - the first
 * climb, the Cinder Dominion, and every house climb after them. An entry here
 * names the climbs that character belongs to *instead*, which is how a guest
 * cast stays inside its own collaboration: Lofi is in Yeti Jump and nowhere
 * else, so he is not on the Cosmic Jump start screen and not on its landing page.
 *
 * It is a list rather than a single id so that a character can be lent to a
 * second climb later without the shape of the data changing.
 *
 * The client reads this from the character manifest, never from a hard-coded
 * list of its own: `rosterFor` in `scene/characters.ts` is the one place the
 * rule is applied, and the rule is the two sentences above.
 */
export const CHARACTER_CLIMBS: Readonly<Record<string, readonly number[]>> = {
  lofi_the_yeti: [Mode.YETI],
};

/** The climbs a character is exclusive to, or null for the game's own. */
export const climbsOf = (character: string): readonly number[] | null =>
  CHARACTER_CLIMBS[character] ?? null;

/**
 * Character to faction, which is the pairing as it stood in Phase 3A. Kept as
 * a derived lookup rather than a second table, so the two can never disagree.
 */
export const CHARACTER_FACTIONS: Readonly<Record<string, number>> = Object.fromEntries(
  Object.entries(CHARACTERS).map(([id, makeup]) => [id, makeup.faction]),
);

export const factionOf = (character: string): number =>
  CHARACTERS[character]?.faction ?? FACTION_NONE;

/** Empty for a character with no entry, which is how the manifest reports one. */
export const speciesOf = (character: string): string => CHARACTERS[character]?.species ?? "";
