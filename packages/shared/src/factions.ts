/**
 * Factions (amendment 4.7.4).
 *
 * The tape carries a faction id because the faction picks the weapon, and a
 * weapon changes the run (tape v2, `factionId`). The character does not: it is
 * artwork hung on a fixed collision box, and two climbers of the same faction
 * in different costumes play identically.
 *
 * Id 0 means none, which is what every Phase 2 tape carries and what a
 * character with no faction yet still produces.
 */
export const FACTION_NONE = 0;

export interface Faction {
  readonly id: number;
  readonly name: string;
}

export const FACTIONS: readonly Faction[] = [
  { id: 1, name: "Ninja" },
  { id: 2, name: "Pirate" },
  { id: 3, name: "Monk" },
  { id: 4, name: "Knight" },
  { id: 5, name: "Secret Agent" },
  { id: 6, name: "Clown" },
  /**
   * Milly, the seventh (amendment 4 v1.9, decision A). Its weapon is the
   * Baguette, and Millhouse is the character that carries it during
   * development.
   *
   * **Adding a faction is adding a row.** The id is a byte in the tape, the
   * weapon is a row in core's own table, and nothing between here and the
   * leaderboard counts the factions or assumes there are six - which is the
   * property v1.2 separated species from faction to get, and the first time
   * it has been used.
   */
  { id: 7, name: "Milly" },
  /**
   * Lofi, the eighth (amendment 6, decision A). Its weapon is the Snowball,
   * and Lofi the Yeti is the character that carries it.
   *
   * **A guest faction**, which is new and is only a fact about where it is
   * offered: it belongs to the Yeti Jump climb (`Mode.YETI`) and its character
   * is not in the first draft cast. The faction itself is a row like any
   * other - an id in the tape, a weapon in core's table - and nothing here
   * treats it differently, because a leaderboard, a replay and a verifier have
   * no business knowing which collaboration a climber came from.
   */
  { id: 8, name: "Lofi" },
];

export const factionName = (id: number): string =>
  FACTIONS.find((faction) => faction.id === id)?.name ?? "";

export const isFaction = (id: number): boolean =>
  id === FACTION_NONE || FACTIONS.some((faction) => faction.id === id);
