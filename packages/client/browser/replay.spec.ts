import { expect, test, type Page } from "@playwright/test";
import { installServer } from "./server.js";

/**
 * Watching a climb back, and being able to stop watching at any point.
 *
 * The column comes from the fake verifier in `server.ts`: there is no offline
 * play any more (amendment 4.1.1), so a client with no server has nothing to
 * replay against. Nothing here depends on a real verifier being up, and
 * nothing is left behind in one.
 */

interface Handle {
  startRun: () => Promise<void>;
  session: unknown;
  game: {
    watch: (source: unknown, steer: Int8Array, horizon: unknown) => void;
    begin: () => void;
    simulate: (ms: number) => void;
    watching: boolean;
    currentPhase: string;
    state: { frame: number; nextRow: number };
    column: { ensureRow: (index: number) => boolean };
  };
}

/** Opens a run against the fake verifier and waits for the first frame. */
const ready = async (page: Page): Promise<void> => {
  await installServer(page);
  await page.goto("/play");
  await page.waitForFunction(() => Boolean((window as never as { __cosmicJump?: unknown }).__cosmicJump));
  await page.evaluate(async () => {
    await (window as never as { __cosmicJump: Handle }).__cosmicJump.startRun();
  });
  await page.waitForFunction(
    () => (window as never as { __cosmicJump: Handle }).__cosmicJump.game.currentPhase === "ready",
  );
};

/** Start watching a long tape, so the replay is still running when we act on it. */
const startWatching = async (page: Page): Promise<void> => {
  await page.evaluate(() => {
    const cosmicJump = (window as never as { __cosmicJump: Handle }).__cosmicJump;
    cosmicJump.game.watch(cosmicJump.session, new Int8Array(6000), cosmicJump.session);
  });
  await expect(page.locator("#replay-banner")).toBeVisible();
};

/** Play a real climb to its end, so the result screen has something on it. */
const finishAClimb = async (page: Page): Promise<void> => {
  await page.evaluate(() => {
    const { game } = (window as never as { __cosmicJump: Handle }).__cosmicJump;
    // Move the row cursor past every row there will ever be: nothing to land
    // on, so the climb is a short fall. The real loop drives it rather than a
    // tight loop here, because the column arrives over the network now and a
    // synchronous loop never gives a chunk the chance to turn up.
    game.state.nextRow = 100_000;
    game.begin();
  });
  await expect(page.locator("#result")).toBeVisible({ timeout: 20_000 });
};

test.describe("leaving a replay", () => {
  test("the exit control returns to the leaderboard", async ({ page }) => {
    await ready(page);
    await startWatching(page);

    const exit = page.locator("#replay-exit");
    await expect(exit).toBeVisible();
    await exit.click();

    await expect(page.locator("#replay-banner")).toBeHidden();
    await expect(page.locator("#attract")).toBeVisible();
    expect(await page.evaluate(() => document.body.dataset.screen)).toBe("attract");
    expect(
      await page.evaluate(
        () => (window as never as { __cosmicJump: Handle }).__cosmicJump.game.watching,
      ),
    ).toBe(false);
  });

  test("the abandoned tape stops advancing", async ({ page }) => {
    await ready(page);
    await startWatching(page);
    await page.locator("#replay-exit").click();

    const frame = (): Promise<number> =>
      page.evaluate(
        () => (window as never as { __cosmicJump: Handle }).__cosmicJump.game.state.frame,
      );
    const stopped = await frame();
    await page.waitForTimeout(500);
    expect(await frame()).toBe(stopped);
  });

  test("Escape leaves a replay too", async ({ page }) => {
    await ready(page);
    await startWatching(page);
    await page.keyboard.press("Escape");

    await expect(page.locator("#replay-banner")).toBeHidden();
    await expect(page.locator("#attract")).toBeVisible();
  });

  test("the steering controls are hidden while watching", async ({ page }) => {
    await ready(page);
    await page.evaluate(() => {
      document.body.dataset.controls = "on";
    });
    await startWatching(page);

    await expect(page.locator("#steer-left")).toBeHidden();
    await expect(page.locator("#steer-right")).toBeHidden();

    await page.locator("#replay-exit").click();
    await expect(page.locator("#replay-banner")).toBeHidden();
  });

  test("a replay watched from the result screen returns there, climb intact", async ({ page }) => {
    await ready(page);
    await finishAClimb(page);

    const metres = await page.locator("#result-metres").textContent();
    const status = await page.locator("#result-status").textContent();
    expect(metres).not.toBe("0");

    await page.locator("#result-watch").click();
    await expect(page.locator("#replay-banner")).toBeVisible();

    await page.locator("#replay-exit").click();
    await expect(page.locator("#result")).toBeVisible();
    await expect(page.locator("#result-metres")).toHaveText(metres ?? "");
    await expect(page.locator("#result-status")).toHaveText(status ?? "");
  });
});
