/**
 * The guide's numbers are the simulation's numbers (prompt G1, ground rule 9).
 *
 * The Power-ups panel prints a duration beside every pickup, and a duration
 * that disagrees with the game is worse than no duration at all: a player who
 * is told a Bubble lasts thirty seconds and finds it lasts twenty concludes
 * the game is broken, not the caption. So nothing in `guide.ts` is typed in -
 * every figure is `pickupDuration` divided by `TICK_HZ` - and this is the test
 * that says so, against the constants themselves rather than against a second
 * copy of them.
 *
 * It is also where the art table is held to the one the canvas uses. The
 * guide keeps its own copy of the folder names so that opening a panel does
 * not pull the renderer's frame cache into the page; a copy that drifts would
 * be a row with no icon, which is the kind of thing nobody notices until it
 * is live.
 */
import { describe, expect, it } from "vitest";
import {
  BUBBLE_FRAMES,
  CROSSBOW_FRAMES,
  POWERUPS,
  PowerUp,
  RAY_GUN_FRAMES,
  ROCKET_FRAMES,
  SPRING_SHOE_BOUNCES,
  TICK_HZ,
  TINY_WITCH_FRAMES,
  isWeaponPickup,
  pickupDuration,
} from "@cosmic-jump/core";
import { POWERUP_ART_ID } from "../src/scene/powerups.js";
import { PICKUP_ART, iconFor, lasts } from "../src/side/guide.js";

describe("what the guide says a pickup lasts", () => {
  it("counts the Spring Shoes in bounces, because that is what the slot holds", () => {
    expect(lasts(PowerUp.SPRING_SHOES)).toBe(`${SPRING_SHOE_BOUNCES} bounces`);
  });

  it("counts the Halo in saves, for the same reason", () => {
    expect(lasts(PowerUp.HALO)).toBe("1 save");
  });

  /**
   * The four that are clocks. Written as the arithmetic rather than as the
   * answer, so that changing a constant changes this test's expectation with
   * it and the test cannot be the thing that is out of date.
   */
  it("turns every other slot's frames into seconds", () => {
    expect(lasts(PowerUp.BUBBLE)).toBe(`${BUBBLE_FRAMES / TICK_HZ} s`);
    expect(lasts(PowerUp.RAY_GUN)).toBe(`${RAY_GUN_FRAMES / TICK_HZ} s`);
    expect(lasts(PowerUp.CROSSBOW)).toBe(`${CROSSBOW_FRAMES / TICK_HZ} s`);
    expect(lasts(PowerUp.TINY_WITCH)).toBe(`${TINY_WITCH_FRAMES / TICK_HZ} s`);
  });

  /**
   * The Rocket is 250 frames, which is four and a sixth seconds. A panel that
   * said "4 s" would be wrong and one that said "4.17 s" would be absurd, so
   * it says "about", and it says it because the number is not whole rather
   * than because somebody decided the Rocket was the vague one.
   */
  it("says about, and only where the frames do not land on a second", () => {
    expect(ROCKET_FRAMES % TICK_HZ, "the Rocket is not a whole number of seconds").not.toBe(0);
    expect(lasts(PowerUp.ROCKET)).toBe(`about ${Math.round(ROCKET_FRAMES / TICK_HZ)} s`);
    for (const pickup of [PowerUp.BUBBLE, PowerUp.RAY_GUN, PowerUp.CROSSBOW, PowerUp.TINY_WITCH]) {
      expect(lasts(pickup)).not.toContain("about");
    }
  });

  it("prints the core's own figure for every pickup the game can place", () => {
    for (const pickup of POWERUPS) {
      const frames = pickupDuration(pickup);
      const counted =
        pickup === PowerUp.SPRING_SHOES || pickup === PowerUp.HALO
          ? frames
          : frames % TICK_HZ === 0
            ? frames / TICK_HZ
            : Math.round(frames / TICK_HZ);
      expect(lasts(pickup), `pickup ${pickup}`).toContain(String(counted));
    }
  });
});

describe("the icons the guide shows", () => {
  it("names the same art folders the canvas does", () => {
    expect(PICKUP_ART).toEqual(POWERUP_ART_ID);
  });

  /**
   * The four power-ups were delivered under `powerups/` and the three weapon
   * pickups under `weapons/`, because a Crossbow is a weapon however it is
   * picked up. The guide asks the same question the simulation asks - is this
   * a weapon pickup - rather than keeping a list of which folder each is in.
   */
  it("looks for a weapon pickup among the weapons and a power-up among the power-ups", () => {
    expect(iconFor(PowerUp.BUBBLE, "bubble")).toBe("/powerups/bubble/icon.webp");
    expect(iconFor(PowerUp.CROSSBOW, "crossbow")).toBe("/weapons/crossbow/icon.webp");
    for (const pickup of POWERUPS) {
      const art = PICKUP_ART[pickup] ?? "";
      expect(art, `${pickup} has art`).not.toBe("");
      expect(iconFor(pickup, art)).toBe(
        `${isWeaponPickup(pickup) ? "/weapons" : "/powerups"}/${art}/icon.webp`,
      );
    }
  });
});
