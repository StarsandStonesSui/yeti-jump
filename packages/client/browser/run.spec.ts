import { type Page, expect, test } from "@playwright/test";
import { PLAYER_TOKEN, installServer } from "./server.js";

/**
 * Opening a run, and what happens when its column is late (amendment 4.1.1,
 * 4.1.6, 4.1.8, 4.1.9).
 *
 * The last test here is Milestone 4's acceptance criterion: a climb that
 * stopped for two seconds in the middle has to produce the same trace hash as
 * one that never stopped. That is the property that makes progressive reveal
 * safe to bolt onto a deterministic core, and the only way to see it is to
 * hold a key back and watch.
 */

const rootPath = new URL("../../..", import.meta.url).pathname;
const autopilotModule = `/@fs${rootPath}packages/core/test/autopilot.ts`;

interface Handle {
  startRun: () => Promise<void>;
  session: {
    pump: (chunk: number, frame: number) => void;
    framesWaited: number;
    holding: number;
    runId: string;
  };
  game: {
    arm: (source: unknown, horizon: unknown) => void;
    begin: () => void;
    simulate: (ms: number) => void;
    buffering: boolean;
    currentPhase: string;
    state: { frame: number; outcome: string };
    column: { topIndex: number; currentChunk: number; ensureRow: (index: number) => boolean };
  };
}

const open = async (
  page: Page,
  options: Parameters<typeof installServer>[1] = {},
): Promise<void> => {
  await installServer(page, options);
  await page.goto("/play");
  await page.waitForFunction(() => Boolean((window as never as { __cosmicJump?: unknown }).__cosmicJump));
  await page.evaluate(async () => {
    await (window as never as { __cosmicJump: Handle }).__cosmicJump.startRun();
  });
  await page.waitForFunction(
    () => (window as never as { __cosmicJump: Handle }).__cosmicJump.game.currentPhase === "ready",
  );
};

test.describe("opening a run", () => {
  test("presses Climb, opens a run, and keeps the player token", async ({ page }) => {
    await installServer(page);
    await page.goto("/play");
    await page.waitForFunction(() =>
      Boolean((window as never as { __cosmicJump?: unknown }).__cosmicJump),
    );

    await page.locator("#attract-go").click();
    await expect(page.locator("#ready")).toBeVisible();

    const token = await page.evaluate(() => localStorage.getItem("cosmic-jump:player"));
    expect(token).toBe(PLAYER_TOKEN);

    // The first chunks came with the run, so there is a column to stand on.
    const holding = await page.evaluate(
      () => (window as never as { __cosmicJump: Handle }).__cosmicJump.session.holding,
    );
    expect(holding).toBeGreaterThanOrEqual(2);
  });

  test("says it needs a connection when the server cannot be reached", async ({ page }) => {
    await installServer(page, { offline: true });
    await page.goto("/play");
    await page.waitForFunction(() =>
      Boolean((window as never as { __cosmicJump?: unknown }).__cosmicJump),
    );

    await page.locator("#attract-go").click();

    await expect(page.locator("#attract-status")).toBeVisible();
    await expect(page.locator("#attract-status")).toContainText("connection");
    // No climb started: there is no offline column to start one on.
    await expect(page.locator("#attract")).toBeVisible();
    await expect(page.locator("#ready")).toBeHidden();
    expect(await page.evaluate(() => document.body.dataset.offline)).toBe("on");
  });

  test("offers a daily and a monthly board", async ({ page }) => {
    await installServer(page, {
      daily: [
        {
          rank: 1,
          nickname: "Someone",
          metres: 820,
          frames: 3000,
          summited: false,
          runId: "abc",
          at: 0,
        },
      ],
    });
    await page.goto("/play");
    await expect(page.locator("#attract-board li").first()).toContainText("Someone");

    await page.locator("#attract-tab-monthly").click();
    await expect(page.locator("#attract-tab-monthly")).toHaveAttribute("aria-selected", "true");
    await expect(page.locator("#attract-board")).toContainText("No climbs this month yet");

    await page.locator("#attract-tab-daily").click();
    await expect(page.locator("#attract-board li").first()).toContainText("Someone");
  });
});

/**
 * Plays a tape through the real loop, folding the trace hash frame by frame,
 * and reports whether the climb ever had to wait.
 */
const climb = (page: Page, tape: readonly number[]) =>
  page.evaluate(
    async ({ steerValues, specifier }) => {
      const core = (await import(/* @vite-ignore */ specifier)) as typeof import("../src/scene/coreForTests.js");
      const { game, input, session } = (
        window as never as {
          __cosmicJump: Handle & {
            input: { stack: { clear: () => void; press: (d: -1 | 1) => void } };
          };
        }
      ).__cosmicJump;

      const steer = Int8Array.from(steerValues);
      game.arm(session, session);
      document.body.dataset.screen = "climbing";

      const startedAt = performance.now();
      let hash = core.FNV_OFFSET_BASIS;
      let frame = 0;
      let buffered = false;
      let waits = 0;
      for (let guard = 0; frame < steer.length && guard < steer.length * 2000; guard += 1) {
        if (game.state.outcome !== "climbing") break;
        const direction = steer[frame] as number;
        input.stack.clear();
        if (direction !== 0) input.stack.press(direction as -1 | 1);
        const before = game.state.frame;
        game.simulate(1000 / 60);
        if (game.state.frame === before) {
          // No frame happened and no input was recorded, so there is nothing
          // to fold: the pause cannot reach the trace (amendment 4.1.9).
          buffered = true;
          waits += 1;
          await new Promise((resolve) => {
            setTimeout(resolve, 4);
          });
          continue;
        }
        hash = core.foldFrame(hash, game.state as never);
        frame += 1;
      }

      return {
        hash: hash >>> 0,
        frames: frame,
        buffered,
        waits,
        elapsedMs: Math.round(performance.now() - startedAt),
        framesWaited: session.framesWaited,
      };
    },
    { steerValues: [...tape], specifier: "/src/scene/coreForTests.ts" },
  );

/** Grows the column over the network, the way the game does. */
const growColumn = (page: Page, rows: number): Promise<void> =>
  page.evaluate(async (want) => {
    const { game, session } = (window as never as { __cosmicJump: Handle }).__cosmicJump;
    for (let guard = 0; guard < 4000 && game.column.topIndex < want; guard += 1) {
      game.column.ensureRow(want);
      session.pump(game.column.currentChunk, 0);
      await new Promise((resolve) => {
        setTimeout(resolve, 2);
      });
    }
  }, rows);

/** A real climb, from the autopilot the golden fixtures are generated with. */
const autopilotTape = (page: Page): Promise<number[]> =>
  page.evaluate(async (specifier) => {
    const helpers = (await import(/* @vite-ignore */ specifier)) as {
      autoTape: (source: unknown, maxFrames: number) => Int8Array;
    };
    const { session } = (window as never as { __cosmicJump: Handle }).__cosmicJump;
    return [...helpers.autoTape(session, 1200)];
  }, autopilotModule);

test.describe("a late key", () => {
  test("pauses the climb and says so, without advancing a frame", async ({ page }) => {
    // Chunk 2 is the first one the column asks for after the open response, so
    // holding it back stops the climb almost at once.
    await open(page, { delay: { chunk: 2, ms: 3000 } });

    // The real loop drives it, which is the only way the pause both appears
    // and clears by itself.
    await page.evaluate(() => {
      (window as never as { __cosmicJump: Handle }).__cosmicJump.game.begin();
    });

    await expect(page.locator("#buffering")).toBeVisible();
    expect(await page.evaluate(() => document.body.dataset.buffering)).toBe("on");

    const frame = (): Promise<number> =>
      page.evaluate(
        () => (window as never as { __cosmicJump: Handle }).__cosmicJump.game.state.frame,
      );
    const held = await frame();
    await page.waitForTimeout(500);
    // Nothing advanced while the key was in flight.
    expect(await frame()).toBe(held);

    // And it clears by itself once the key lands.
    await expect(page.locator("#buffering")).toBeHidden({ timeout: 10_000 });
  });

  test("a run that buffers for two seconds has the trace hash of one that never did", async ({
    browser,
  }) => {
    test.setTimeout(90_000);

    // One climb with everything to hand, to produce the tape and the truth.
    const clean = await browser.newContext();
    const cleanPage = await clean.newPage();
    await open(cleanPage);
    await growColumn(cleanPage, 120);
    const tape = await autopilotTape(cleanPage);
    expect(tape.length).toBeGreaterThan(200);
    const expected = await climb(cleanPage, tape);
    expect(expected.buffered).toBe(false);
    expect(expected.frames).toBe(tape.length);
    await clean.close();

    // The same tape, on the same column, with one key held back for two
    // seconds in the middle of the climb.
    const slow = await browser.newContext();
    const slowPage = await slow.newPage();
    await open(slowPage, { delay: { chunk: 4, ms: 2000 } });
    const buffered = await climb(slowPage, tape);
    await slow.close();

    expect(buffered.buffered, "the climb should have had to wait").toBe(true);
    expect(buffered.elapsedMs, "it should have waited about two seconds").toBeGreaterThan(1800);
    expect(buffered.framesWaited).toBeGreaterThan(0);

    // The whole point: the pause is invisible to the simulation.
    expect(buffered.frames).toBe(expected.frames);
    expect(buffered.hash).toBe(expected.hash);
  });
});
