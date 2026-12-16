/**
 * The two-frame attack (amendment 4 v1.9's build, decision D).
 *
 * `attack_1` is the wind-up and `attack_2` the throw, and which of them is on
 * screen is a function of how far into the attack window the climber is.
 * **It is drawing only**: the projectile leaves on the frame `combat.ts` says
 * it does, whichever drawing is showing, and nothing here is in a trace hash.
 */
import { PowerUp, Weapon } from "@cosmic-jump/core";
import type { SimState } from "@cosmic-jump/core";
import { describe, expect, it } from "vitest";
import { ATTACK_WINDUP_FRAMES, attackPose } from "../src/render.js";

/** Only the four fields `attackPose` reads; the rest of a state is irrelevant. */
const at = (action: number, extra: Partial<SimState> = {}): SimState =>
  ({
    weapon: Weapon.BAGUETTE,
    action,
    slotAction: -1,
    weaponPickup: PowerUp.NONE,
    weaponLeft: 0,
    ...extra,
  }) as unknown as SimState;

const both = (pose: string): boolean => pose === "attack_1" || pose === "attack_2";
const onlyOne = (pose: string): boolean => pose === "attack";
const none = (): boolean => false;

describe("which attack drawing is on screen", () => {
  it("shows the wind-up for the first four frames and the throw for the rest", () => {
    for (let frame = 0; frame < ATTACK_WINDUP_FRAMES; frame += 1) {
      expect(attackPose(at(frame), both), `frame ${frame}`).toBe("attack_1");
    }
    for (let frame = ATTACK_WINDUP_FRAMES; frame < 8; frame += 1) {
      expect(attackPose(at(frame), both), `frame ${frame}`).toBe("attack_2");
    }
  });

  it("is four frames of eight, so the throw is on screen as long as the wind-up", () => {
    // MUZZLE_FRAMES is 8 for every projectile weapon, so the split is even.
    expect(ATTACK_WINDUP_FRAMES).toBe(4);
  });

  it("keeps the single attack pose for every character that has only one", () => {
    // Six of the seven characters deliver one `attack`, and nothing about
    // them changes: the split is opt-in by delivering the two frames.
    for (const frame of [0, 3, 4, 20, -1]) {
      expect(attackPose(at(frame), onlyOne)).toBe("attack");
    }
  });

  it("falls back to `attack` when a character delivered none of the three", () => {
    // `PlayerSprite.frame` then falls back to neutral, which is what a
    // character with no attack art has always drawn.
    expect(attackPose(at(2), none)).toBe("attack");
  });

  it("copes with only one of the two frames having been delivered", () => {
    const firstOnly = (pose: string): boolean => pose === "attack_1";
    const secondOnly = (pose: string): boolean => pose === "attack_2";
    expect(attackPose(at(1), firstOnly)).toBe("attack_1");
    expect(attackPose(at(6), firstOnly)).toBe("attack_1");
    expect(attackPose(at(1), secondOnly)).toBe("attack_2");
    expect(attackPose(at(6), secondOnly)).toBe("attack_2");
  });

  it("reads the slot weapon's own action when a pickup displaced the faction's", () => {
    // The same reason `attacking` reads it from there: a Crossbow fires on
    // `slotAction` while the faction weapon's cooldown keeps counting
    // underneath it, so `action` is describing a weapon that is not firing.
    const held = {
      weaponPickup: PowerUp.CROSSBOW,
      weaponLeft: 600,
      slotAction: 1,
      action: 7,
    };
    expect(attackPose(at(7, held), both)).toBe("attack_1");
    expect(attackPose(at(7, { ...held, slotAction: 5 }), both)).toBe("attack_2");
  });

  it("shows the throw between attacks, which is never on screen", () => {
    // `action` is -1 between windows and `attacking` is false then, so the
    // pose is never asked for. It still has to answer something rather than
    // throw, and the release is the right still frame of the two.
    expect(attackPose(at(-1), both)).toBe("attack_2");
  });
});
