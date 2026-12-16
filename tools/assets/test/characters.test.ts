/**
 * Species and faction (amendment 4.7.2, v1.2 and v1.9), and the manifest that
 * ships.
 *
 * The point of these is the independence: **six species, seven factions**,
 * and at launch every combination of them - 42 since v1.9, where it was 36.
 * Anything that derived one from the other, or either from the folder name,
 * would have passed while the pairings were one-to-one and breaks the moment
 * a species is worn twice. `human` now is.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { FIRST_GUEST_MODE, Mode } from "@cosmic-jump/core";
import { FACTIONS, FACTION_NONE } from "@cosmic-jump/shared";
import { describe, expect, it } from "vitest";
import {
  CHARACTERS,
  CHARACTER_FACTIONS,
  SPECIES,
  climbsOf,
  factionOf,
  speciesOf,
} from "../src/characters.js";
import { characterManifestPath } from "../src/manifests.js";
import { PLAYER_OUT } from "../src/paths.js";

describe("species and faction", () => {
  it("pairs each of the eight characters with a species and a faction", () => {
    expect(Object.keys(CHARACTERS)).toHaveLength(8);
    expect(Object.entries(CHARACTERS).map(([id, m]) => [id, m.species, m.faction])).toEqual([
      ["ninja_frog", "frog", 1],
      ["pirate_kangaroo", "kangaroo", 2],
      ["monk_yeti", "yeti", 3],
      ["knight_robot", "robot", 4],
      ["agent_human", "human", 5],
      ["clown_tree", "tree", 6],
      // The seventh (v1.9, decision A): a second human, and the Milly faction.
      ["millhouse", "human", 7],
      // The eighth (amendment 6, decision A): a second yeti, and the Lofi
      // faction. He is offered in the Yeti Jump climb only, which is
      // `CHARACTER_CLIMBS` below and deliberately not a field here.
      ["lofi_the_yeti", "yeti", 8],
    ]);
  });

  it("uses every species and every faction, and 48 is what they extend to", () => {
    const species = Object.values(CHARACTERS).map((m) => m.species);
    const factions = Object.values(CHARACTERS).map((m) => m.faction);
    // Six species over eight characters, because `human` is worn twice
    // (v1.9) and `yeti` is worn twice (amendment 6). Eight distinct factions.
    expect(new Set(species).size).toBe(6);
    expect(new Set(factions).size).toBe(8);
    expect([...new Set(species)].sort()).toEqual([...SPECIES].sort());
    expect([...factions].sort((a, b) => a - b)).toEqual(
      FACTIONS.map((f) => f.id).sort((a, b) => a - b),
    );
    // 6 x 8 = 48 is the arithmetic, as 42 was in v1.9 and 36 in v1.2. The
    // number has moved three times and the rule behind it has not: every
    // combination is a data change. **It is arithmetic rather than a
    // promise** - whether the Lofi faction is ever offered outside Yeti Jump
    // is the owner's call, and the climbs table is where it would be made.
    expect(SPECIES.length * FACTIONS.length).toBe(48);
  });

  it("has two pairs of characters sharing a species, which independence is for", () => {
    // A lookup keyed by species would have been right for six one-to-one
    // pairings and hands a Milly climber the Secret Agent's pistol here - or,
    // since amendment 6, the Monk's barrier to a yeti who throws snowballs.
    const humans = Object.entries(CHARACTERS).filter(([, m]) => m.species === "human");
    expect(humans.map(([id]) => id).sort()).toEqual(["agent_human", "millhouse"]);
    expect(new Set(humans.map(([, m]) => m.faction)).size).toBe(2);

    const yetis = Object.entries(CHARACTERS).filter(([, m]) => m.species === "yeti");
    expect(yetis.map(([id]) => id).sort()).toEqual(["lofi_the_yeti", "monk_yeti"]);
    expect(new Set(yetis.map(([, m]) => m.faction)).size).toBe(2);
  });

  it("offers a guest character in its own climb and nowhere else", () => {
    // Amendment 6, decision C. Absent is "the game's own climbs", which is
    // every character but Lofi; his entry is what keeps him off Cosmic Jump's
    // start screen and off its landing page.
    expect(climbsOf("lofi_the_yeti")).toEqual([Mode.YETI]);
    expect(Mode.YETI).toBeGreaterThanOrEqual(FIRST_GUEST_MODE);
    for (const id of Object.keys(CHARACTERS)) {
      if (id === "lofi_the_yeti") continue;
      expect(climbsOf(id), id).toBeNull();
    }
    // And a character nobody has heard of is not quietly put in a climb.
    expect(climbsOf("tv_head")).toBeNull();
  });

  it("reads neither field from the character's id", () => {
    // knight_robot is a robot of the Knight faction, and the Robot is also an
    // enemy: splitting the id on an underscore would get this right by luck
    // and something else wrong by the same luck. The table is the only source.
    expect(speciesOf("knight_robot")).toBe("robot");
    expect(factionOf("knight_robot")).toBe(4);
    // A plausible id that is not in the table gets nothing invented for it.
    expect(speciesOf("ninja_robot")).toBe("");
    expect(factionOf("ninja_robot")).toBe(FACTION_NONE);
    expect(speciesOf("frog")).toBe("");
    expect(factionOf("monk")).toBe(FACTION_NONE);
  });

  it("has no faction or species for a character with no pairing", () => {
    expect(factionOf("tv_head")).toBe(FACTION_NONE);
    expect(speciesOf("tv_head")).toBe("");
  });

  it("derives the faction lookup from the one table, so they cannot disagree", () => {
    for (const [id, makeup] of Object.entries(CHARACTERS)) {
      expect(CHARACTER_FACTIONS[id]).toBe(makeup.faction);
    }
    expect(Object.keys(CHARACTER_FACTIONS).sort()).toEqual(Object.keys(CHARACTERS).sort());
  });
});

describe("the shipped character manifest", () => {
  // Already absolute: it is resolved against the repository root.
  const where = characterManifestPath();

  // A fresh checkout has no built assets, and a test that quietly returned
  // would be a test that passed by doing nothing. `skipIf` makes the skip
  // visible in the run instead.
  it.skipIf(!existsSync(where))("carries both fields for every paired character", () => {
    const manifest = JSON.parse(readFileSync(where, "utf8")) as {
      characters: { id: string; species: string; faction: number }[];
    };
    // **Every character whose art has been built**, rather than every row in
    // the table (Phase 3I). The manifest is a build output: a character added
    // to the table is in it the moment `pnpm assets:build` next runs, and
    // until then its absence is a stale artifact rather than a wrong one.
    // Art on disk is the signal with no hole in it - if the build ran and
    // dropped a character, its sprites would be there and this would fail.
    const built = Object.entries(CHARACTERS).filter(([id]) =>
      existsSync(join(PLAYER_OUT, id, "neutral.webp")),
    );
    expect(built.length, "at least one character has been built").toBeGreaterThan(0);
    for (const [id, makeup] of built) {
      const entry = manifest.characters.find((c) => c.id === id);
      expect(entry, `${id} has built art, so it should be in the shipped manifest`).toBeTruthy();
      expect(entry?.species).toBe(makeup.species);
      expect(entry?.faction).toBe(makeup.faction);
    }
    // And nothing in the manifest contradicts the table: a character that is
    // listed carries the species and faction the table gives it, or none.
    for (const entry of manifest.characters) {
      const makeup = CHARACTERS[entry.id];
      expect(entry.species).toBe(makeup?.species ?? "");
      expect(entry.faction).toBe(makeup?.faction ?? 0);
    }
    // As many choosable characters as the build has reached, and tv_head
    // still shipped but unchoosable.
    expect(manifest.characters.filter((c) => c.faction > 0)).toHaveLength(built.length);
    expect(manifest.characters.find((c) => c.id === "tv_head")).toBeTruthy();
  });
});
