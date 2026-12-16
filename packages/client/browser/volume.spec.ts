import { type Page, expect, test } from "@playwright/test";
import { installServer } from "./server.js";

/**
 * Volume while playing (prompt M1, milestone 3).
 *
 * Every claim here is about the interface, so every one of them is a browser
 * test: how the panel opens and closes, what each control moves, what is
 * remembered across a reload, and - the one that matters most during a climb
 * - that a slider a player has just used does not keep the arrow keys.
 *
 * `a11y.spec.ts` has the axe run with the panel open. This has the rest.
 */

interface Handle {
  startRun: () => Promise<void>;
  game: { begin: () => void; currentPhase: string };
  sound: {
    audio: {
      isMuted: boolean;
      volume: number;
      musicVolume: number;
      setMuted: (muted: boolean) => void;
      setVolume: (level: number) => void;
      setMusicVolume: (level: number) => void;
    };
    volume: { showing: boolean; show: () => void };
  };
}

type Planted = { __cosmicJump: Handle };

const open = async (page: Page, path = "/play"): Promise<void> => {
  await installServer(page);
  await page.goto(path);
  await page.waitForFunction(() => Boolean((window as never as { __cosmicJump?: unknown }).__cosmicJump));
};

/** Starts a climb and leaves it running, which is where the rules bite. */
const climbing = async (page: Page): Promise<void> => {
  await page.evaluate(async () => {
    await (window as never as Planted).__cosmicJump.startRun();
  });
  await page.waitForFunction(
    () => (window as never as Planted).__cosmicJump.game.currentPhase === "ready",
  );
  await page.evaluate(() => {
    (window as never as Planted).__cosmicJump.game.begin();
  });
  await page.waitForFunction(() => document.body.dataset.screen === "climbing");
};

const levels = (page: Page): Promise<{ music: number; effects: number; muted: boolean }> =>
  page.evaluate(() => {
    const { audio } = (window as never as Planted).__cosmicJump.sound;
    return { music: audio.musicVolume, effects: audio.volume, muted: audio.isMuted };
  });

const panel = (page: Page) => page.locator("#volume-panel");
const speaker = (page: Page) => page.locator("#sound");

test.describe("the volume panel", () => {
  test("opens from the speaker button and closes four ways", async ({ page }) => {
    await open(page);
    await expect(panel(page)).toBeHidden();
    await expect(speaker(page)).toHaveAttribute("aria-expanded", "false");
    await expect(speaker(page)).toHaveAttribute("aria-controls", "volume-panel");
    // It opens a panel now; it is not a toggle and must not claim to be one.
    await expect(speaker(page)).not.toHaveAttribute("aria-pressed", /.*/);

    // 1. The button.
    await speaker(page).click();
    await expect(panel(page)).toBeVisible();
    await expect(speaker(page)).toHaveAttribute("aria-expanded", "true");
    // A keyboard player lands on the first control rather than nowhere.
    await expect(page.locator("#volume-mute")).toBeFocused();

    // 2. The button again, and focus goes back to it.
    await speaker(page).click();
    await expect(panel(page)).toBeHidden();
    await expect(speaker(page)).toBeFocused();

    // 3. Escape, pressed where a player's focus really is - on the body,
    //    which is where WebKit leaves it after a click (decision S).
    await speaker(page).click();
    await expect(panel(page)).toBeVisible();
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press("Escape");
    await expect(panel(page)).toBeHidden();

    // 4. A press anywhere outside it.
    await speaker(page).click();
    await expect(panel(page)).toBeVisible();
    await page.mouse.click(12, 400);
    await expect(panel(page)).toBeHidden();
  });

  test("gives each slider its own gain, and mute takes both", async ({ page }) => {
    await open(page);
    await speaker(page).click();

    await page.locator("#volume-music").fill("20");
    await page.locator("#volume-music").dispatchEvent("input");
    expect((await levels(page)).music).toBeCloseTo(0.2, 5);
    // The effects level did not move with it.
    expect((await levels(page)).effects).toBeCloseTo(0.7, 5);

    await page.locator("#volume-effects").fill("40");
    await page.locator("#volume-effects").dispatchEvent("input");
    const after = await levels(page);
    expect(after.effects).toBeCloseTo(0.4, 5);
    expect(after.music).toBeCloseTo(0.2, 5);

    // Mute is one switch over both, and it leaves the two levels alone, so
    // unmuting gives the player back exactly what they had.
    await page.locator("#volume-mute").click();
    const muted = await levels(page);
    expect(muted.muted).toBe(true);
    expect(muted.music).toBeCloseTo(0.2, 5);
    expect(muted.effects).toBeCloseTo(0.4, 5);
    await expect(speaker(page)).toHaveAttribute("data-muted", "yes");
    await expect(page.locator("#volume-mute")).toHaveAttribute("aria-pressed", "true");

    await page.locator("#volume-mute").click();
    expect((await levels(page)).muted).toBe(false);
    await expect(speaker(page)).not.toHaveAttribute("data-muted", /.*/);
  });

  test("keeps the start screen's sliders and the panel's in step", async ({ page }) => {
    await open(page);
    // Set on the start screen...
    await page.locator("#volume-music-start").fill("15");
    await page.locator("#volume-music-start").dispatchEvent("input");
    await speaker(page).click();
    // ...and the panel is already showing it.
    await expect(page.locator("#volume-music")).toHaveValue("15");

    // And the other way about.
    await page.locator("#volume-effects").fill("95");
    await page.locator("#volume-effects").dispatchEvent("input");
    await expect(page.locator("#volume")).toHaveValue("95");
    // Neither of them moved the other value.
    await expect(page.locator("#volume-music-start")).toHaveValue("15");
  });

  test("remembers both levels across a reload, and carries the old key over", async ({ page }) => {
    await open(page);
    await speaker(page).click();
    await page.locator("#volume-music").fill("25");
    await page.locator("#volume-music").dispatchEvent("input");
    await page.locator("#volume-effects").fill("55");
    await page.locator("#volume-effects").dispatchEvent("input");

    await page.reload();
    await page.waitForFunction(() => Boolean((window as never as { __cosmicJump?: unknown }).__cosmicJump));
    const kept = await levels(page);
    expect(kept.music).toBeCloseTo(0.25, 5);
    expect(kept.effects).toBeCloseTo(0.55, 5);
    // And the controls show it without being touched.
    await expect(page.locator("#volume-music-start")).toHaveValue("25");
    await expect(page.locator("#volume")).toHaveValue("55");

    /**
     * A returning player from before the music existed: one stored volume
     * and no music key. What they set was set for effects, so that is what
     * they keep, and music arrives at its own default.
     */
    await page.evaluate(() => {
      localStorage.removeItem("cosmic-jump:music-volume");
      localStorage.setItem("cosmic-jump:volume", "0.9");
    });
    await page.reload();
    await page.waitForFunction(() => Boolean((window as never as { __cosmicJump?: unknown }).__cosmicJump));
    const returning = await levels(page);
    expect(returning.effects).toBeCloseTo(0.9, 5);
    expect(returning.music).toBeCloseTo(0.5, 5);
  });

  test("hands the keys back to the game after a slider is used mid-climb", async ({ page }) => {
    await open(page);
    await climbing(page);
    await speaker(page).click();
    await expect(panel(page)).toBeVisible();

    // A player sets the music with the keyboard: Tab to it, then an arrow.
    await page.locator("#volume-music").focus();
    const before = (await levels(page)).music;
    await page.keyboard.press("ArrowLeft");
    expect((await levels(page)).music).toBeLessThan(before);

    /**
     * And now the arrows are the game's again. The slider has lost focus -
     * which is the whole mechanism, because a focused range eats arrow keys
     * - so a second press moves nothing.
     */
    await expect(page.locator("#volume-music")).not.toBeFocused();
    const settled = (await levels(page)).music;
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("Space");
    expect((await levels(page)).music).toBeCloseTo(settled, 5);
    // The run is still running: nothing here paused it.
    expect(
      await page.evaluate(() => (window as never as Planted).__cosmicJump.game.currentPhase),
    ).toBe("climbing");
  });

  test("closes itself mid-climb, and stays put on the start screen", async ({ page }) => {
    test.setTimeout(45_000);
    await open(page);

    // On the start screen there is nothing underneath worth uncovering.
    await speaker(page).click();
    await page.waitForTimeout(4_000);
    await expect(panel(page)).toBeVisible();
    await speaker(page).click();

    // Mid-climb it goes away three seconds after the last change.
    await climbing(page);
    await speaker(page).click();
    await expect(panel(page)).toBeVisible();
    await expect(panel(page)).toBeHidden({ timeout: 8_000 });
  });

  test("never covers the steering arrows or the fire button", async ({ page }) => {
    // A phone, with the on-screen controls up: the one case where the panel
    // and a control could be on screen together.
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page);
    await climbing(page);
    await page.evaluate(() => {
      window.dispatchEvent(new Event("touchstart"));
    });
    await speaker(page).click();
    await expect(panel(page)).toBeVisible();

    const box = await panel(page).boundingBox();
    expect(box).not.toBeNull();
    for (const id of ["#steer-left", "#steer-right", "#fire"]) {
      const control = await page.locator(id).boundingBox();
      expect(control, id).not.toBeNull();
      if (box === null || control === null) continue;
      // No overlap at all, in either direction. The panel is in the top
      // corner and the controls are anchored to the bottom.
      const apart =
        box.y + box.height <= control.y ||
        control.y + control.height <= box.y ||
        box.x + box.width <= control.x ||
        control.x + control.width <= box.x;
      expect(apart, `${id} is under the volume panel`).toBe(true);
    }
    // And it fits on the screen it is drawn on.
    if (box !== null) {
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(390);
    }
  });

  test("never covers either panel's plaque on a desktop", async ({ page }) => {
    /**
     * Decision N of prompt G1 set the rule this checks: a panel may open over
     * the board's card, and that reads as one thing in front of another, but
     * it may not reach the plaque above it, because half a covered word reads
     * as a mistake. The volume panel hangs from a button in the same corner,
     * so it is held to the same rule at the desktop size the brief asks for a
     * picture at.
     */
    await page.setViewportSize({ width: 1440, height: 900 });
    await open(page);
    await climbing(page);
    await speaker(page).click();
    await expect(panel(page)).toBeVisible();

    const box = await panel(page).boundingBox();
    expect(box).not.toBeNull();
    if (box === null) return;
    for (const id of ["#side-right-title", "#side-left-title"]) {
      const plaque = await page.locator(id).boundingBox();
      expect(plaque, id).not.toBeNull();
      if (plaque === null) continue;
      const apart =
        box.y + box.height <= plaque.y ||
        plaque.y + plaque.height <= box.y ||
        box.x + box.width <= plaque.x ||
        plaque.x + plaque.width <= box.x;
      expect(apart, `${id} is under the volume panel`).toBe(true);
    }
  });

  test("is there in Yeti Jump too, in its own colours", async ({ page }) => {
    await open(page, "/yeti/play");
    await speaker(page).click();
    await expect(panel(page)).toBeVisible();
    // Nothing in `volume.ts` checks the edition; the colours are tokens, and
    // `body[data-edition]` is what redefines them. So the test is that the
    // panel is drawn in a different colour here, not which colour it is.
    const fill = await panel(page).evaluate((node) => getComputedStyle(node).backgroundColor);
    await open(page);
    await speaker(page).click();
    const cosmic = await panel(page).evaluate((node) => getComputedStyle(node).backgroundColor);
    expect(fill).not.toBe(cosmic);
  });
});
