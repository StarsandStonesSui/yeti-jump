/**
 * Hand grips (amendment 4 v1.9's build, decision J).
 *
 * The numbers themselves are read off the art by eye and reviewed on the
 * contact sheet `scripts/grip-sheet.ts` draws - a test cannot say whether a
 * point is on a hand. What it can say is that the table is complete where it
 * has to be, empty where it has to be, and inside the canvases it claims to
 * be measured in, which is what stops a typo putting a weapon off screen.
 */
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CHARACTERS } from "../src/characters.js";
import { GRIP_POSES, HELD_FRAMES, POSE_GRIPS, WEAPON_GRIPS } from "../src/grips.js";
import { characterManifestPath, weaponManifestPath } from "../src/manifests.js";
import { PLAYER_CANVAS, weaponCanvas } from "../src/sprites.js";

describe("the pose grips", () => {
  it("covers every character in the table, Millhouse included", () => {
    // Millhouse is in the table with no poses rather than missing from it,
    // which is the difference between "decided: no held weapon" and
    // "forgotten". The manifest builder reads the same distinction.
    expect(Object.keys(POSE_GRIPS).sort()).toEqual(Object.keys(CHARACTERS).sort());
  });

  it("gives every character but Millhouse a hand in all four poses", () => {
    for (const [character, grips] of Object.entries(POSE_GRIPS)) {
      if (character === "millhouse") continue;
      expect(Object.keys(grips).sort(), character).toEqual([...GRIP_POSES].sort());
    }
  });

  it("draws no held weapon on Millhouse, in any pose (decisions E and J)", () => {
    // Both hands are full in neutral, rising and hit - a gas bottle and a
    // baguette - and the falling pose is the frame where all of it is in the
    // air. So his own Baguette is not drawn on him, and neither is a Ray Gun
    // or a Crossbow he picks up.
    expect(POSE_GRIPS.millhouse).toEqual({});
  });

  it("keeps every grip inside the sprite canvas it is measured in", () => {
    for (const [character, grips] of Object.entries(POSE_GRIPS)) {
      for (const [pose, grip] of Object.entries(grips)) {
        const where = `${character}/${pose}`;
        expect(grip.x, where).toBeGreaterThanOrEqual(0);
        expect(grip.x, where).toBeLessThanOrEqual(PLAYER_CANVAS.width);
        expect(grip.y, where).toBeGreaterThanOrEqual(0);
        expect(grip.y, where).toBeLessThanOrEqual(PLAYER_CANVAS.height);
        // Recorded facing right, so the hand is on the right of the figure.
        // A grip on the left half would put the weapon across the body and
        // would be the sign that one was measured from a mirrored copy.
        expect(grip.x, `${where} should be the hand on the right`).toBeGreaterThan(
          PLAYER_CANVAS.width / 2,
        );
        // A quarter turn either way is as far as an arm goes; more than that
        // is a sign the sign convention was taken the wrong way round.
        expect(Math.abs(grip.angle), where).toBeLessThanOrEqual(90);
      }
    }
  });
});

describe("the weapon grips", () => {
  it("gives one to every weapon that is drawn in a hand", () => {
    expect(Object.keys(WEAPON_GRIPS).sort()).toEqual(Object.keys(HELD_FRAMES).sort());
  });

  it("has none for the two weapons that are never held", () => {
    // The Meditation Barrier is not an object and the Balloon Animal has no
    // held frame; the renderer draws nothing for either.
    expect(WEAPON_GRIPS.barrier).toBeUndefined();
    expect(WEAPON_GRIPS.balloon_animals).toBeUndefined();
    expect(HELD_FRAMES.barrier).toBeUndefined();
    expect(HELD_FRAMES.balloon_animals).toBeUndefined();
  });

  it("keeps every grip inside the held frame's own canvas", () => {
    const canvas = weaponCanvas("held");
    for (const [weapon, grip] of Object.entries(WEAPON_GRIPS)) {
      expect(grip.x, weapon).toBeGreaterThanOrEqual(0);
      expect(grip.x, weapon).toBeLessThanOrEqual(canvas.width);
      expect(grip.y, weapon).toBeGreaterThanOrEqual(0);
      expect(grip.y, weapon).toBeLessThanOrEqual(canvas.height);
    }
  });
});

describe("the shipped manifests", () => {
  const characters = characterManifestPath();
  const weapons = weaponManifestPath();

  it.skipIf(!existsSync(characters))("carry each character's grips", () => {
    const manifest = JSON.parse(readFileSync(characters, "utf8")) as {
      characters: { id: string; grips?: Record<string, unknown> }[];
    };
    for (const [id, grips] of Object.entries(POSE_GRIPS)) {
      const entry = manifest.characters.find((c) => c.id === id);
      if (entry === undefined) continue; // not built yet; the build writes it
      expect(entry.grips, id).toEqual(grips);
    }
    // A character the table says nothing about carries no grips at all.
    expect(manifest.characters.find((c) => c.id === "tv_head")?.grips).toBeUndefined();
  });

  it.skipIf(!existsSync(weapons))("carry each weapon's grip and the canvas it is in", () => {
    const manifest = JSON.parse(readFileSync(weapons, "utf8")) as {
      weapons: { id: string; grip?: { x: number; y: number; canvas: number[] } }[];
    };
    const canvas = weaponCanvas("held");
    for (const entry of manifest.weapons) {
      const grip = WEAPON_GRIPS[entry.id];
      if (grip === undefined) {
        expect(entry.grip, entry.id).toBeUndefined();
        continue;
      }
      expect(entry.grip, entry.id).toEqual({
        x: grip.x,
        y: grip.y,
        canvas: [canvas.width, canvas.height],
      });
    }
  });
});
