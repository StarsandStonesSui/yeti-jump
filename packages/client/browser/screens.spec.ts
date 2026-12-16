import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Page, type TestInfo, expect, test } from "@playwright/test";
import { installServer } from "./server.js";

/**
 * The game's own screens in the new look (Phase 3J, decision H).
 *
 * The rest of the suite already proves that every control, label and
 * behaviour on these screens still works - that is what "every existing
 * browser test must still find what it looks for" means, and not one of them
 * was weakened for this. What is held here is the part no other test looks
 * at: that the look actually arrived, that it is the brand's look and not an
 * approximation of it, and that the climb behind it was left alone.
 *
 * It also takes the milestone's screenshots, on a phone.
 */

const SHOTS = join(dirname(fileURLToPath(import.meta.url)), "../../../artifacts/3j-screens");

const PHONE = { width: 390, height: 844 };

const shoot = async (page: Page, info: TestInfo, name: string): Promise<void> => {
  const body = await page.screenshot();
  await info.attach(name, { body, contentType: "image/png" });
  mkdirSync(SHOTS, { recursive: true });
  writeFileSync(join(SHOTS, `${name}.png`), body);
};

/** A leaderboard with somebody on it, for the screens that show one. */
const BOARD = [
  { rank: 1, nickname: "Pip", metres: 4120, frames: 7310, summited: false, runId: "run-1", at: 0 },
  { rank: 2, nickname: "Rook", metres: 3870, frames: 6980, summited: false, runId: "run-2", at: 0 },
  { rank: 3, nickname: "Robbo", metres: 2550, frames: 5120, summited: false, runId: "run-3", at: 0 },
  { rank: 4, nickname: "Jules", metres: 1980, frames: 4400, summited: false, runId: "run-4", at: 0 },
  { rank: 5, nickname: "Sam", metres: 1240, frames: 3010, summited: false, runId: "run-5", at: 0 },
];

const ready = async (page: Page, board: readonly unknown[] = []): Promise<void> => {
  await page.setViewportSize(PHONE);
  await installServer(page, { daily: board });
  await page.goto("/play");
  await page.waitForFunction(() => Boolean((window as never as { __cosmicJump?: unknown }).__cosmicJump));
};

const show = (page: Page, screen: string): Promise<void> =>
  page.evaluate((next) => {
    document.body.dataset["screen"] = next;
    window.dispatchEvent(new Event("resize"));
  }, screen);

/** The brand, as the stylesheet publishes it. */
const BRAND = {
  navy: "rgb(13, 18, 48)",
  gold: "rgb(255, 194, 75)",
  cream: "rgb(255, 243, 218)",
  ink: "rgb(20, 16, 38)",
};

test.describe("the game's screens", () => {
  test("wear the brand's colours and faces", async ({ page }) => {
    await ready(page);

    const look = await page.evaluate(() => {
      const panel = document.querySelector("#attract") as HTMLElement;
      const button = document.querySelector("#attract-go") as HTMLElement;
      const style = getComputedStyle(panel);
      const onButton = getComputedStyle(button);
      const root = getComputedStyle(document.documentElement);
      return {
        panelBackground: style.backgroundColor,
        panelColour: style.color,
        body: getComputedStyle(document.body).fontFamily,
        buttonBackground: onButton.backgroundColor,
        buttonColour: onButton.color,
        buttonRadius: onButton.borderRadius,
        figure: getComputedStyle(document.querySelector(".figure") as HTMLElement).fontFamily,
        navy: root.getPropertyValue("--navy").trim(),
        gold: root.getPropertyValue("--gold").trim(),
      };
    });

    // The panels are the landing page's night, with its cream writing on it.
    expect(look.panelBackground).toContain("13, 18, 48");
    expect(look.panelColour).toBe(BRAND.cream);
    // Set in the two faces the site serves itself, not in Saira from Google.
    expect(look.body).toContain("Nunito");
    expect(look.figure).toContain("Lilita One");
    // A gold pill with ink writing on it, like every button on the site.
    expect(look.buttonBackground).toBe(BRAND.gold);
    expect(look.buttonColour).toBe(BRAND.ink);
    expect(look.buttonRadius).toContain("999px");
    // And the tokens themselves are the owner's five, named once.
    expect(look.navy.toLowerCase()).toBe("#0d1230");
    expect(look.gold.toLowerCase()).toBe("#ffc24b");
  });

  test("load their fonts from this site and nowhere else", async ({ page }) => {
    // Ground rule 5. A font from Google tells Google about every player.
    const outside: string[] = [];
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost") outside.push(request.url());
    });

    await ready(page);
    await page.waitForLoadState("networkidle");
    expect(outside).toEqual([]);

    const fonts = await page.evaluate(() =>
      [...document.fonts].map((face) => `${face.family} ${face.status}`),
    );
    expect(fonts.join(" ")).toContain("Lilita One");
    expect(fonts.join(" ")).toContain("Nunito");
  });

  test("carry logo A at the top, as a picture and not as type", async ({ page }) => {
    await ready(page);
    const marks = page.locator(".wordmark");
    await expect(marks).toHaveCount(2); // the start screen, and the invite gate

    // The start screen's; the invite gate's is hidden until it is asked for.
    const first = page.locator("#attract .wordmark");
    await expect(first).toHaveAttribute("src", "/brand/logo-bounce.svg");
    // Decoration: the page's own h1 is what a screen reader reads.
    await expect(first).toHaveAttribute("alt", "");
    await expect(page.locator("h1.visually-hidden")).toHaveText("Cosmic Jump");

    // It is really drawn, at a size that fits a phone.
    const box = await first.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.width).toBeGreaterThan(120);
    expect(box!.width).toBeLessThanOrEqual(PHONE.width);
  });

  test("leave the climb exactly as it was", async ({ page }) => {
    /**
     * Ground rule 2: the HUD and the climb are not restyled. The steering
     * controls' glass, its fallback and the colour the HUD draws in are the
     * three things that would show if the new look had leaked into the
     * world, and `presentation.spec.ts` separately holds the fallback.
     */
    await ready(page);
    await page.evaluate(() => {
      document.body.dataset["controls"] = "on";
      document.body.dataset["screen"] = "climbing";
      window.dispatchEvent(new Event("resize"));
    });

    const climb = await page.evaluate(() => {
      const root = getComputedStyle(document.documentElement);
      const control = getComputedStyle(document.querySelector("#steer-left") as HTMLElement);
      return {
        void: root.getPropertyValue("--void").trim(),
        cut: root.getPropertyValue("--cut").trim(),
        bit: root.getPropertyValue("--bit").trim(),
        controlColour: control.color,
        controlBackground: control.backgroundImage,
        stage: getComputedStyle(document.body).backgroundColor,
      };
    });

    expect(climb.void).toBe("#0a0908");
    expect(climb.cut).toBe("#ffb000");
    expect(climb.bit).toBe("#f2e9de");
    // The controls are still amber glass over the world.
    expect(climb.controlColour).toBe("rgb(255, 176, 0)");
    expect(climb.controlBackground).toContain("gradient");
    // The world's own background is the climb's black, not the brand's navy.
    expect(climb.stage).toBe("rgb(10, 9, 8)");
  });

  test("keep every control the start screen had", async ({ page }, info) => {
    await ready(page, BOARD);
    await page.waitForFunction(
      () =>
        (
          window as never as {
            __cosmicJump: { renderer: { playerSprite: { characters: readonly unknown[] } } };
          }
        ).__cosmicJump.renderer.playerSprite.characters.length > 0,
    );
    await show(page, "attract");
    for (const selector of [
      "#attract .wordmark",
      "#attract .lede",
      "#attract-tab-daily",
      "#attract-tab-monthly",
      "#attract-board",
      "#nickname",
      "#characters",
      "#character-list",
      "#attract-go",
      "#volume",
      "#attract-hint",
    ]) {
      await expect(page.locator(selector), selector).toBeVisible();
    }
    await expect(page.locator("#attract-go")).toHaveText("Start climbing");
    await expect(page.locator(".character")).toHaveCount(7);

    // The leaderboard, on the screen that carries it: five climbs, the
    // daily and monthly tabs above them, every row a button.
    await expect(page.locator("#attract-board li")).toHaveCount(BOARD.length);
    await shoot(page, info, "game-start-phone");

    // And the leaderboard on its own, scrolled to.
    await page.locator("#attract-board").scrollIntoViewIfNeeded();
    await shoot(page, info, "game-leaderboard-phone");
  });

  test("keep every control the result screen had", async ({ page }, info) => {
    await ready(page, BOARD);
    await show(page, "result");
    await page.evaluate(async () => {
      const panel = document.querySelector("#feedback") as HTMLElement;
      panel.hidden = false;
      // The result screen's own board, filled the way a finished climb fills
      // it, so what is checked - and photographed - is the screen a player
      // actually sees at the end of a run.
      await (
        window as never as { __cosmicJump: { refreshBoard: () => Promise<void> } }
      ).__cosmicJump.refreshBoard();
    });
    await expect(page.locator("#result-board li")).toHaveCount(BOARD.length);
    for (const selector of [
      "#result-metres",
      "#result-time",
      "#result-status",
      "#result-tab-daily",
      "#result-tab-monthly",
      "#result-board",
      "#feedback-text",
      "#feedback-send",
      "#result-again",
      "#result-watch",
      "#result-back",
    ]) {
      await expect(page.locator(selector), selector).toBeVisible();
    }
    await expect(page.locator("#result-again")).toHaveText("Climb again");
    await shoot(page, info, "game-result-phone");
  });
});
