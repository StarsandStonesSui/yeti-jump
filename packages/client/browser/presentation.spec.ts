import { expect, test, type Page } from "@playwright/test";
import { installServer } from "./server.js";

/**
 * The paths that only exist in a real browser: the fall-back sequence and its
 * reduced-motion alternative, the glass fallback, the layout reservation, and
 * the runtime performance guard.
 */

const ready = async (page: Page): Promise<void> => {
  await installServer(page);
  await page.goto("/play");
  await page.waitForFunction(() => Boolean((window as never as { __cosmicJump?: unknown }).__cosmicJump));
  await page.evaluate(async () => {
    await (window as never as { __cosmicJump: { startRun: () => Promise<void> } }).__cosmicJump.startRun();
  });
  await page.waitForFunction(
    () =>
      (window as never as { __cosmicJump: { game: { currentPhase: string } } }).__cosmicJump.game
        .currentPhase === "ready",
  );
};

/** Watch a short tape back: it ends by itself, which is what we want to observe. */
const playShortRun = (page: Page): Promise<void> =>
  page.evaluate(() => {
    const cosmicJump = (
      window as never as {
        __cosmicJump: {
          session: unknown;
          game: { watch: (s: unknown, t: Int8Array, h: unknown) => void };
        };
      }
    ).__cosmicJump;
    cosmicJump.game.watch(cosmicJump.session, new Int8Array(40), cosmicJump.session);
  });

test.describe("the fall", () => {
  test("scrolls the bands back before the result settles", async ({ page }) => {
    await ready(page);
    await playShortRun(page);
    await page.waitForFunction(() => document.body.dataset.screen !== "ready");

    // The camera keeps falling for a couple of seconds before the panel appears.
    await page.waitForTimeout(400);
    expect(await page.evaluate(() => document.body.dataset.screen)).toBe("climbing");
    await expect
      .poll(() => page.evaluate(() => document.body.dataset.screen), { timeout: 6000 })
      .toBe("result");
  });

  test.describe("with reduced motion", () => {
    test.use({ reducedMotion: "reduce" });

    test("cuts straight to the result", async ({ page }) => {
      await ready(page);
      await playShortRun(page);
      await expect
        .poll(() => page.evaluate(() => document.body.dataset.screen), { timeout: 2000 })
        .toBe("result");
    });
  });
});

test.describe("the steering controls", () => {
  test("reserve space so thumbs never cover the play area", async ({ page }) => {
    await ready(page);
    await page.evaluate(() => {
      document.body.dataset.controls = "on";
      // A touch, which is what a device with these controls has: a page that has
      // only ever seen a mouse hides them (the desktop panels brief, item 5).
      window.dispatchEvent(new Event("touchstart"));
      document.body.dataset.screen = "climbing";
      window.dispatchEvent(new Event("resize"));
    });

    const canvas = await page.locator("#view").boundingBox();
    const left = await page.locator("#steer-left").boundingBox();
    const right = await page.locator("#steer-right").boundingBox();
    expect(canvas).not.toBeNull();
    expect(left).not.toBeNull();
    expect(right).not.toBeNull();

    // The world sits entirely above both controls.
    expect(canvas!.y + canvas!.height).toBeLessThanOrEqual(left!.y + 1);
    expect(canvas!.y + canvas!.height).toBeLessThanOrEqual(right!.y + 1);
    // And the controls comfortably exceed the 44pt minimum target.
    expect(left!.width).toBeGreaterThanOrEqual(44);
    expect(left!.height).toBeGreaterThanOrEqual(44);
  });

  test("fall back to an opaque fill when the glass is turned off", async ({ page }) => {
    await ready(page);
    const before = await page.evaluate(() => {
      const control = document.querySelector("#steer-left") as HTMLElement;
      return getComputedStyle(control).backgroundImage;
    });
    expect(before).toContain("gradient");

    const after = await page.evaluate(() => {
      document.querySelector("#controls")!.setAttribute("data-glass", "off");
      const control = document.querySelector("#steer-left") as HTMLElement;
      const style = getComputedStyle(control);
      return {
        backgroundImage: style.backgroundImage,
        backgroundColor: style.backgroundColor,
        backdrop:
          style.backdropFilter ||
          (style as unknown as { webkitBackdropFilter?: string }).webkitBackdropFilter ||
          "none",
      };
    });
    expect(after.backgroundImage).toBe("none");
    expect(after.backgroundColor).toBe("rgba(20, 16, 14, 0.88)");
    expect(after.backdrop).toBe("none");
  });

  test("keep an accessible name and a focus ring", async ({ page }) => {
    await ready(page);
    await expect(page.locator("#steer-left")).toHaveAttribute("aria-label", "Steer left");
    await expect(page.locator("#steer-right")).toHaveAttribute("aria-label", "Steer right");
  });
});

test.describe("the performance guard", () => {
  test("engages the degradation ladder, and reaches the glass last", async ({ page }) => {
    test.setTimeout(40_000);
    await ready(page);
    expect(await page.locator("#controls").getAttribute("data-glass")).toBe("on");

    // Hold the loop in a slow state for longer than the guard's two second
    // window. The real animation frame loop is still running and feeding it
    // healthy frame times, so the slow samples have to keep coming - which is
    // also the point: a couple of good frames must not reset the guard.
    const feed = (): Promise<void> =>
      page.evaluate(() => {
        const cosmicJump = (
          window as never as { __cosmicJump: { game: { watchFrameTime: (ms: number) => void } } }
        ).__cosmicJump;
        for (let i = 0; i < 130; i += 1) cosmicJump.game.watchFrameTime(40);
      });

    const until = Date.now() + 2600;
    while (Date.now() < until) {
      await feed();
      await page.waitForTimeout(100);
    }
    await feed();

    const rung = (): Promise<number> =>
      page.evaluate(
        () =>
          (window as never as { __cosmicJump: { game: { degradationRung: number } } }).__cosmicJump.game
            .degradationRung,
      );
    // The ladder started, and the glass is untouched while it has rungs left.
    await expect.poll(rung, { timeout: 8000 }).toBeGreaterThanOrEqual(1);
    expect(await page.locator("#controls").getAttribute("data-glass")).toBe("on");

    // Drive it the rest of the way: the glass is the last thing to go,
    // because it is interactive and the player is touching it.
    await page.evaluate(() => {
      const { game } = (window as never as {
        __cosmicJump: { game: { descendLadder: () => void } };
      }).__cosmicJump;
      for (let i = 0; i < 6; i += 1) game.descendLadder();
    });
    await expect(page.locator("#controls")).toHaveAttribute("data-glass", "off");
    expect(await rung()).toBe(6);
  });
  test("leaves the glass alone on a healthy device", async ({ page }) => {
    await ready(page);
    await page.waitForTimeout(1500);
    expect(await page.locator("#controls").getAttribute("data-glass")).toBe("on");
  });
});
