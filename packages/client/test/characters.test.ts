/**
 * The character list is read from a file the pipeline writes, so the client
 * validates it rather than trusting it. The collision box it declares is the
 * one thing that must be right: every character is positioned by it, and a
 * wrong box would put every character's feet in the wrong place.
 */
import { Mode } from "@cosmic-jump/core";
import { describe, expect, it } from "vitest";
import { choosable, parseCharacterManifest, rememberedCharacter } from "../src/scene/characters.js";

const valid = {
  canvas: { width: 80, height: 104 },
  scale: 2,
  box: { x: 12, y: 32, width: 56, height: 72 },
  characters: [
    { id: "ninja_frog", name: "Ninja Frog", poses: { neutral: "ninja_frog/neutral.webp" } },
    { id: "tv_head", name: "TV Head", poses: { neutral: "tv_head/neutral.webp", rising: "tv_head/rising.webp" } },
  ],
};

describe("the character manifest", () => {
  it("reads a well-formed list", () => {
    const manifest = parseCharacterManifest(valid);
    expect(manifest.characters.map((c) => c.id)).toEqual(["ninja_frog", "tv_head"]);
    expect(manifest.box).toEqual({ x: 12, y: 32, width: 56, height: 72 });
    expect(manifest.characters[1]?.poses.rising).toBe("tv_head/rising.webp");
  });

  it("falls back to the id when a character has no name", () => {
    const manifest = parseCharacterManifest({
      ...valid,
      characters: [{ id: "ninja_frog", poses: { neutral: "ninja_frog/neutral.webp" } }],
    });
    expect(manifest.characters[0]?.name).toBe("ninja_frog");
  });

  it("refuses a character with no neutral pose, which could not be drawn", () => {
    expect(() =>
      parseCharacterManifest({
        ...valid,
        characters: [{ id: "faceless", poses: { rising: "faceless/rising.webp" } }],
      }),
    ).toThrow(/neutral/);
  });

  it("refuses a manifest with no box, rather than guessing one", () => {
    const { box, ...withoutBox } = valid;
    expect(box).toBeDefined();
    expect(() => parseCharacterManifest(withoutBox)).toThrow(/box/);
  });

  it("refuses an empty list and a malformed one", () => {
    expect(() => parseCharacterManifest({ ...valid, characters: [] })).toThrow(/no characters/);
    expect(() => parseCharacterManifest({ ...valid, characters: "no" })).toThrow(/array/);
    expect(() => parseCharacterManifest("nonsense")).toThrow(/expected an object/);
    expect(() => parseCharacterManifest({ ...valid, scale: 0 })).toThrow(/scale/);
  });
});

describe("hand grips (amendment 4 v1.9's build, decision J)", () => {
  const withGrips = {
    ...valid,
    characters: [
      {
        id: "ninja_frog",
        name: "Ninja Frog",
        poses: { neutral: "ninja_frog/neutral.webp" },
        grips: {
          neutral: { x: 62, y: 70, angle: 0 },
          rising: { x: 57, y: 14, angle: 28 },
          broken: { x: 1, y: "no", angle: 0 },
          alsoBroken: { x: Number.NaN, y: 2, angle: 0 },
        },
      },
      { id: "tv_head", name: "TV Head", poses: { neutral: "tv_head/neutral.webp" } },
    ],
  };

  it("reads a grip per pose, and drops one that is malformed", () => {
    const manifest = parseCharacterManifest(withGrips);
    const frog = manifest.characters[0];
    expect(frog?.grips.neutral).toEqual({ x: 62, y: 70, angle: 0 });
    expect(frog?.grips.rising).toEqual({ x: 57, y: 14, angle: 28 });
    // A malformed grip is dropped rather than failing the manifest: the
    // consequence is one pose with no held weapon, and refusing the whole
    // list would take the character picker down with it.
    expect(frog?.grips.broken).toBeUndefined();
    expect(frog?.grips.alsoBroken).toBeUndefined();
  });

  it("gives a character with no grips an empty set, not a missing one", () => {
    // Millhouse is this case in the shipped manifest: both hands full in
    // every pose but the fall, so he draws no held weapon at all.
    const manifest = parseCharacterManifest(withGrips);
    expect(manifest.characters[1]?.grips).toEqual({});
  });

  it("still reads a manifest written before grips existed", () => {
    const manifest = parseCharacterManifest(valid);
    for (const character of manifest.characters) expect(character.grips).toEqual({});
  });
});

describe("the cast of a climb (amendment 6, decision C)", () => {
  const roster = {
    ...valid,
    characters: [
      {
        id: "ninja_frog",
        name: "Ninja Frog",
        faction: 1,
        poses: { neutral: "ninja_frog/neutral.webp" },
      },
      {
        id: "lofi_the_yeti",
        name: "Lofi the Yeti",
        faction: 8,
        climbs: [Mode.YETI],
        poses: { neutral: "lofi_the_yeti/neutral.webp" },
      },
      // No faction: never offered anywhere, which is the older rule and is
      // unchanged by this one.
      { id: "tv_head", name: "TV Head", poses: { neutral: "tv_head/neutral.webp" } },
    ],
  };

  it("reads the climbs a character belongs to, and nothing for the rest", () => {
    const manifest = parseCharacterManifest(roster);
    expect(manifest.characters[0]?.climbs).toBeNull();
    expect(manifest.characters[1]?.climbs).toEqual([Mode.YETI]);
  });

  it("keeps the guest cast out of the game's own climbs", () => {
    // The requirement in one assertion: Lofi is not on Cosmic Jump's start
    // screen, in either of its climbs.
    const manifest = parseCharacterManifest(roster);
    expect(choosable(manifest, Mode.CLASSIC).map((c) => c.id)).toEqual(["ninja_frog"]);
    expect(choosable(manifest, Mode.CINDER).map((c) => c.id)).toEqual(["ninja_frog"]);
    // And the default is the first climb, for every caller that has no climb
    // to give - which is what the picker did before there were climbs.
    expect(choosable(manifest).map((c) => c.id)).toEqual(["ninja_frog"]);
  });

  it("keeps the game's own cast out of a guest climb", () => {
    // The other half, and the one that is easy to forget: Yeti Jump is Lofi
    // alone, so the first draft cast is not offered there either.
    const manifest = parseCharacterManifest(roster);
    expect(choosable(manifest, Mode.YETI).map((c) => c.id)).toEqual(["lofi_the_yeti"]);
  });

  it("offers a character with no faction in no climb at all", () => {
    const manifest = parseCharacterManifest(roster);
    for (const climb of [Mode.CLASSIC, Mode.CINDER, Mode.YETI]) {
      expect(choosable(manifest, climb).map((c) => c.id)).not.toContain("tv_head");
    }
  });

  it("treats a malformed climbs list as 'the game's own', not as 'none'", () => {
    // Dropping a character out of every climb there is would be the worst
    // possible reading of a typo.
    const manifest = parseCharacterManifest({
      ...valid,
      characters: [
        {
          id: "ninja_frog",
          faction: 1,
          climbs: "yeti",
          poses: { neutral: "ninja_frog/neutral.webp" },
        },
      ],
    });
    expect(manifest.characters[0]?.climbs).toBeNull();
    expect(choosable(manifest, Mode.CLASSIC).map((c) => c.id)).toEqual(["ninja_frog"]);
  });

  it("still reads a manifest written before climbs existed", () => {
    const manifest = parseCharacterManifest(valid);
    for (const character of manifest.characters) expect(character.climbs).toBeNull();
  });
});

describe("a climb with nobody to offer (amendment 6)", () => {
  /**
   * The manifest as it was before Yeti Jump existed: no Lofi, no climbs.
   *
   * This is not a hypothetical. A browser that had opened the game in the
   * hour before the deploy answered from a cached copy of exactly this, and
   * on /yeti/play it drew the Secret Agent with his pistol - faction 5, in a
   * climb whose only faction is 8.
   */
  const stale = {
    ...valid,
    characters: [
      { id: "agent_human", name: "Agent Human", faction: 5, poses: { neutral: "agent_human/neutral.webp" } },
      { id: "ninja_frog", name: "Ninja Frog", faction: 1, poses: { neutral: "ninja_frog/neutral.webp" } },
    ],
  };

  it("offers nobody for a guest climb whose cast the manifest does not carry", () => {
    const manifest = parseCharacterManifest(stale);
    expect(choosable(manifest, Mode.YETI)).toEqual([]);
  });

  it("never borrows another climb's character to fill the hole", () => {
    // The bug, as one assertion. Null means "draw the primitive", which is
    // what this renderer already does when a manifest does not arrive at
    // all; the Secret Agent would mean a run carrying faction 5 to Yeti
    // Jump's leaderboard.
    const manifest = parseCharacterManifest(stale);
    expect(rememberedCharacter(manifest, Mode.YETI)).toBeNull();
  });

  it("still falls back for the game's own climbs, which is what it is for", () => {
    // The fallback is older than the climbs: a manifest where nothing has a
    // faction should still draw somebody. Filtering it by climb must not
    // have taken that away.
    const noFactions = {
      ...valid,
      characters: [{ id: "tv_head", name: "TV Head", poses: { neutral: "tv_head/neutral.webp" } }],
    };
    const manifest = parseCharacterManifest(noFactions);
    expect(choosable(manifest, Mode.CLASSIC)).toEqual([]);
    expect(rememberedCharacter(manifest, Mode.CLASSIC)?.id).toBe("tv_head");
    // And a guest climb still gets nobody from it, because tv_head is not
    // part of one.
    expect(rememberedCharacter(manifest, Mode.YETI)).toBeNull();
  });

  it("offers the climb's own cast when the manifest does carry it", () => {
    // The ordinary case, so the three above cannot pass by returning null to
    // everything.
    const manifest = parseCharacterManifest({
      ...stale,
      characters: [
        ...stale.characters,
        {
          id: "lofi_the_yeti",
          name: "Lofi the Yeti",
          faction: 8,
          climbs: [Mode.YETI],
          poses: { neutral: "lofi_the_yeti/neutral.webp" },
        },
      ],
    });
    expect(rememberedCharacter(manifest, Mode.YETI)?.id).toBe("lofi_the_yeti");
    expect(rememberedCharacter(manifest, Mode.CLASSIC)?.id).toBe("agent_human");
  });
});
