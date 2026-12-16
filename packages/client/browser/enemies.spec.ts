import { type Page, expect, test } from "@playwright/test";
import { installServer } from "./server.js";

/**
 * Enemies, in a real browser, with the renderer attached (Phase 3A).
 *
 * The one that matters is the trace hash: a climb that ends on an enemy, with
 * the whole render layer drawing enemies, gloves and tentacles over it, has
 * to produce exactly the hash a headless replay of the same tape produces.
 * If it ever does not, the render layer has reached into the simulation.
 */

const rootPath = new URL("../../..", import.meta.url).pathname;
const autopilotModule = `/@fs${rootPath}packages/core/test/autopilot.ts`;

/** One type at a time, so a failure names the enemy that caused it. */
const TYPES = [
  { name: "Pug", weights: [100, 100, 100, 100] as [number, number, number, number] },
  { name: "Squid", weights: [0, 100, 100, 100] as [number, number, number, number] },
  { name: "Robot", weights: [0, 0, 100, 100] as [number, number, number, number] },
  { name: "Pug with Helmet", weights: [0, 0, 0, 100] as [number, number, number, number] },
];

interface Handle {
  startRun: () => Promise<void>;
  session: {
    pump: (chunk: number, frame: number) => void;
  };
  game: {
    arm: (source: unknown, horizon: unknown) => void;
    simulate: (ms: number) => void;
    state: { outcome: string; frame: number };
    column: { topIndex: number; currentChunk: number; ensureRow: (index: number) => boolean };
  };
  input: { stack: { clear: () => void; press: (d: -1 | 1) => void } };
  renderer: { lastPose: string };
}

const open = async (
  page: Page,
  weights: [number, number, number, number],
): Promise<void> => {
  await installServer(page, { enemyPerMille: 300, enemyCumulative: weights });
  await page.goto("/play");
  await page.waitForFunction(() => Boolean((window as never as { __cosmicJump?: unknown }).__cosmicJump));
  await page.evaluate(async () => {
    await (window as never as { __cosmicJump: Handle }).__cosmicJump.startRun();
  });
  await page.waitForFunction(
    () =>
      (window as never as { __cosmicJump: Handle }).__cosmicJump.game.state.frame === 0 &&
      Boolean((window as never as { __cosmicJump: Handle }).__cosmicJump.session),
  );
};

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

/**
 * Plays an autopilot climb through the real loop with the renderer attached,
 * folding the trace hash frame by frame, then replays the same tape headless
 * and reports both.
 */
const climb = (page: Page, specifier: string) =>
  page.evaluate(
    async ({ core: corePath, autopilot: autopilotPath }) => {
      const core = (await import(/* @vite-ignore */ corePath)) as typeof import("../src/scene/coreForTests.js");
      const helpers = (await import(/* @vite-ignore */ autopilotPath)) as {
        autoTape: (source: unknown, maxFrames: number) => Int8Array;
      };
      const { game, input, session, renderer } = (
        window as never as { __cosmicJump: Handle & { session: unknown } }
      ).__cosmicJump;

      const steer = helpers.autoTape(session, 3000);
      game.arm(session, session);
      document.body.dataset.screen = "climbing";

      let hash = core.FNV_OFFSET_BASIS;
      let frame = 0;
      for (let guard = 0; frame < steer.length && guard < steer.length * 400; guard += 1) {
        if (game.state.outcome !== "climbing") break;
        const direction = steer[frame] as number;
        input.stack.clear();
        if (direction !== 0) input.stack.press(direction as -1 | 1);
        const before = game.state.frame;
        game.simulate(1000 / 60);
        if (game.state.frame === before) {
          await new Promise((resolve) => {
            setTimeout(resolve, 2);
          });
          continue;
        }
        hash = core.foldFrame(hash, game.state as never);
        frame += 1;
        // Let the renderer actually draw the enemies, mid-climb.
        if (frame % 30 === 0) await new Promise((r) => requestAnimationFrame(r));
      }

      // Draw once more so the final pose is the one on screen.
      await new Promise((r) => requestAnimationFrame(r));
      await new Promise((r) => requestAnimationFrame(r));

      const headless = core.runTape(session as never, steer.subarray(0, frame));
      return {
        attached: hash >>> 0,
        frames: frame,
        outcome: game.state.outcome,
        pose: renderer.lastPose,
        headless: { hash: headless.traceHash, frames: headless.frames, outcome: headless.outcome },
      };
    },
    { core: "/src/scene/coreForTests.ts", autopilot: specifier },
  );

test.describe("a climb through enemies", () => {
  for (const type of TYPES) {
    test(`ends on a ${type.name} with the headless trace hash, and shows the hit pose`, async ({
      page,
    }) => {
      test.setTimeout(60_000);
      await open(page, type.weights);
      await growColumn(page, 120);

      const result = await climb(page, autopilotModule);

      expect(result.frames, "the climb should have run").toBeGreaterThan(30);
      expect(result.outcome, `a column of ${type.name}s should stop the climb`).toBe("struck");
      // The whole point: drawing an enemy cannot change the run.
      expect(result.attached).toBe(result.headless.hash);
      expect(result.headless.frames).toBe(result.frames);
      expect(result.headless.outcome).toBe("struck");
      // And the climber is shown taking the hit.
      expect(result.pose).toBe("hit");
    });
  }

  test("draws nothing of an enemy into the simulation on a clear column", async ({ page }) => {
    // The same climb with no enemies at all, as the control: if the enemy
    // draw pass touched anything, this would be the test that still passed.
    await open(page, [0, 0, 0, 0]);
    await growColumn(page, 120);
    const result = await climb(page, autopilotModule);
    expect(result.outcome).not.toBe("struck");
    expect(result.attached).toBe(result.headless.hash);
  });
});
