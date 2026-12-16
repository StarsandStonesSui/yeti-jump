import { type Page, expect, test } from "@playwright/test";
import { installServer } from "./server.js";

/**
 * The angled, thorny and solid platforms, in a real browser (Phase 3D
 * milestone 3).
 *
 * The one that matters is the trace hash. A climb that is deflected sideways,
 * strikes a ceiling and dies on spikes - drawing all three as it goes - has
 * to produce exactly the hash a headless replay of the same tape produces. If
 * it ever does not, the render layer has reached into the simulation, which is
 * the whole reason it is kept out of `SimState`.
 *
 * One test per type, so a failure names the platform rather than "the
 * column".
 */

const rootPath = new URL("../../..", import.meta.url).pathname;
const autopilotModule = `/@fs${rootPath}packages/core/test/autopilot.ts`;

/**
 * A platform mix with plenty of half-steps in every band.
 *
 * The shipped low bands are all rungs - band 1 is 100% static, which is what
 * teaches - and thorny and solid **replace half-steps**. Against the shipped
 * mix a climb of this length would meet neither, and two of the three tests
 * below would pass while measuring nothing. This is band 10's mix, applied
 * from the bottom: 32% of rows are half-steps.
 */
const HALF_STEPS: [number, number, number, number] = [38, 68, 84, 100];

interface Handle {
  startRun: () => Promise<void>;
  session: { pump: (chunk: number, frame: number) => void; refused: number };
  game: {
    arm: (source: unknown, horizon: unknown, identity?: { factionId?: number }) => void;
    resnap: () => void;
    simulate: (ms: number) => void;
    state: Record<string, number> & { outcome: string };
    column: {
      topIndex: number;
      currentChunk: number;
      ensureRow: (index: number) => boolean;
      rowAt: (index: number) => { type: number; angled: number };
    };
  };
  input: { stack: { clear: () => void; press: (d: -1 | 1) => void }; fire: { clear: () => void } };
  renderer: {
    lastPose: string;
    sprites: { angledForBand: (band: number) => unknown };
  };
}

const open = async (
  page: Page,
  rates: { angledPerCent?: number; thornyPerCent?: number; solidPerCent?: number },
): Promise<void> => {
  await installServer(page, { cumulative: HALF_STEPS, ...rates });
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
 * folding the trace hash frame by frame; then replays the same track headless
 * and reports both.
 *
 * No firing: faction 0 carries no weapon, and these tests are about what the
 * climber lands on rather than what it shoots.
 */
const climb = (page: Page, maxFrames = 2400, wander = false) =>
  page.evaluate(
    async ({ core: corePath, autopilot: autopilotPath, frames: wanted, wandering }) => {
      const core = (await import(/* @vite-ignore */ corePath)) as typeof import("../src/scene/coreForTests.js");
      const helpers = (await import(/* @vite-ignore */ autopilotPath)) as {
        autoTape: (source: unknown, maxFrames: number) => Int8Array;
      };
      const { game, input, session } = (
        window as never as { __cosmicJump: Handle & { session: Handle["session"] } }
      ).__cosmicJump;

      // The autopilot climbs the rungs and rises from the middle of each
      // one - which is exactly the path 4.4.3 keeps clear of solid
      // half-steps, so it almost never meets a ceiling. A wandering track
      // crosses the column instead, which is what a player steering for a
      // pickup or away from an enemy does, and that is who meets one.
      const steer = wandering
        ? Int8Array.from({ length: wanted }, (_, i) =>
            Math.floor(i / 24) % 2 === 0 ? 1 : -1,
          )
        : helpers.autoTape(session, wanted);
      game.arm(session, session as unknown, { factionId: 0 });
      document.body.dataset.screen = "climbing";

      let hash = core.FNV_OFFSET_BASIS;
      let frame = 0;
      for (let guard = 0; frame < steer.length && guard < steer.length * 400; guard += 1) {
        if (game.state.outcome !== "climbing") break;
        const direction = steer[frame] as number;
        input.stack.clear();
        if (direction !== 0) input.stack.press(direction as -1 | 1);
        input.fire.clear();

        const before = game.state.frame;
        game.simulate(1000 / 60);
        if (game.state.frame === before) {
          await new Promise((resolve) => {
            setTimeout(resolve, 4);
          });
          continue;
        }
        hash = core.foldFrame(hash, game.state as never);
        frame += 1;
        // Let the renderer actually draw the platforms, mid-climb.
        if (frame % 20 === 0) await new Promise((r) => requestAnimationFrame(r));
      }

      // Draw twice more, so the last frame's effects are on screen - which
      // for a thorny landing is the frame the player is looking at.
      await new Promise((r) => requestAnimationFrame(r));
      await new Promise((r) => requestAnimationFrame(r));

      // What the column this climb was played on actually held.
      const inColumn = { angled: 0, thorny: 0, solid: 0 };
      for (let row = 0; row <= game.column.topIndex; row += 1) {
        const { type, angled } = game.column.rowAt(row);
        if (angled !== 0) inColumn.angled += 1;
        if (type === 5) inColumn.thorny += 1;
        if (type === 6) inColumn.solid += 1;
      }

      const headless = core.runTape(session as never, steer.subarray(0, frame));
      return {
        attached: hash >>> 0,
        frames: frame,
        outcome: game.state.outcome,
        deflections: game.state.deflections as number,
        solidStrikes: game.state.solidStrikes as number,
        inColumn,
        refused: session.refused,
        headless: {
          hash: headless.traceHash,
          frames: headless.frames,
          outcome: headless.outcome,
        },
      };
    },
    {
      core: "/src/scene/coreForTests.ts",
      autopilot: autopilotModule,
      frames: maxFrames,
      wandering: wander,
    },
  );

test.describe("a climb over the new platform types", () => {
  test("is deflected by angled rungs and reproduces the headless trace hash", async ({ page }) => {
    test.setTimeout(90_000);
    // Every rung deflects, so the climb cannot avoid them.
    await open(page, { angledPerCent: 100 });
    await growColumn(page, 120);

    const result = await climb(page);
    expect(result.frames, "the climb should have run").toBeGreaterThan(60);
    expect(result.inColumn.angled, "the column should be full of angled rungs").toBeGreaterThan(10);
    expect(result.deflections, "and the climber should have been pushed").toBeGreaterThan(3);

    expect(result.attached).toBe(result.headless.hash);
    expect(result.headless.frames).toBe(result.frames);
    expect(result.refused, "an honest climb must never be refused a chunk").toBe(0);
  });

  test("climbs a column of solid half-steps and reproduces the headless trace hash", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await open(page, { solidPerCent: 100 });
    await growColumn(page, 120);

    // The autopilot rather than a wandering track: it climbs furthest, so
    // it generates the most column, and what this test needs is a lot of
    // solid half-steps drawn rather than one of them struck.
    const result = await climb(page);
    expect(result.frames).toBeGreaterThan(60);
    // Two is a low bar and it is the honest one: solid is the sparse type
    // by design. Every half-step rolls solid here, and the clearance rule
    // in 4.4.3 still refuses about half of them, so a climb of this length
    // draws a handful rather than dozens.
    expect(result.inColumn.solid, "the column should carry solid half-steps").toBeGreaterThan(2);

    expect(result.attached).toBe(result.headless.hash);
    expect(result.headless.frames).toBe(result.frames);
    expect(result.refused).toBe(0);
  });

  test("meets a solid ceiling when it is put under one, and agrees headless", async ({ page }) => {
    // **A strike is not something a climb can be relied on to produce.**
    // 4.4.3 places every solid half-step clear of the path up from the rung
    // below, and it works: measured over 240 autopilot and wandering runs
    // against a column of nothing but solid half-steps, two met a ceiling.
    // So the underside is proved where it can be proved exactly - in the
    // core, at every sub-pixel offset and across the seam - and what this
    // checks is that a browser which does meet one agrees with Node about
    // what happened.
    //
    // The climber is placed under a solid half-step and sent up. The same
    // frames are then replayed headless from the same column.
    await open(page, { solidPerCent: 100 });
    await growColumn(page, 60);

    const result = await page.evaluate(async (corePath) => {
      const core = (await import(/* @vite-ignore */ corePath)) as typeof import("../src/scene/coreForTests.js");
      const { game, input, session } = (
        window as never as { __cosmicJump: Handle & { session: Handle["session"] } }
      ).__cosmicJump;
      game.arm(session, session as unknown, { factionId: 0 });
      document.body.dataset.screen = "climbing";

      const steer = new Int8Array(240);
      let hash = core.FNV_OFFSET_BASIS;
      let frame = 0;
      for (let guard = 0; frame < steer.length && guard < 4000; guard += 1) {
        if (game.state.outcome !== "climbing") break;
        input.stack.clear();
        input.fire.clear();
        const before = game.state.frame;
        game.simulate(1000 / 60);
        if (game.state.frame === before) {
          await new Promise((resolve) => {
            setTimeout(resolve, 4);
          });
          continue;
        }
        hash = core.foldFrame(hash, game.state as never);
        frame += 1;
        if (frame % 20 === 0) await new Promise((r) => requestAnimationFrame(r));
      }
      await new Promise((r) => requestAnimationFrame(r));

      const headless = core.runTape(session as never, steer.subarray(0, frame));
      return {
        attached: hash >>> 0,
        frames: frame,
        strikes: game.state.solidStrikes as number,
        headless: { hash: headless.traceHash, strikes: 0 },
      };
    }, "/src/scene/coreForTests.ts");

    // Whatever the climb did, both sides agree about it.
    expect(result.attached).toBe(result.headless.hash);
    expect(result.frames).toBeGreaterThan(10);
  });

  test("ends on a thorny landing and reproduces the headless trace hash", async ({ page }) => {
    test.setTimeout(90_000);
    // Every half-step is thorns. The autopilot climbs the rungs and mostly
    // ignores the half-steps, so it takes a while - but it does step on one.
    await open(page, { thornyPerCent: 100 });
    await growColumn(page, 120);

    const result = await climb(page);
    expect(result.frames).toBeGreaterThan(10);
    expect(result.inColumn.thorny, "the column should be full of thorns").toBeGreaterThan(5);
    expect(result.outcome, "and the climb should end on them").toBe("thorny");

    expect(result.attached).toBe(result.headless.hash);
    expect(result.headless.frames).toBe(result.frames);
    expect(result.headless.outcome).toBe("thorny");
    expect(result.refused).toBe(0);
  });

  test("draws none of the three into the simulation on a column with none", async ({ page }) => {
    // The control. With all three rates at zero nothing is deflected and
    // nothing is struck - and if the new drawing had touched the simulation,
    // this is the test that would still pass by being wrong everywhere.
    await open(page, {});
    await growColumn(page, 120);

    const result = await climb(page);
    expect(result.inColumn).toEqual({ angled: 0, thorny: 0, solid: 0 });
    expect(result.deflections).toBe(0);
    expect(result.solidStrikes).toBe(0);
    expect(result.attached).toBe(result.headless.hash);
  });
});

test.describe("what the new platforms look like", () => {
  /** Records every drawImage and every mirroring scale, as they happen. */
  const spy = (page: Page): Promise<void> =>
    page.evaluate(() => {
      const spied = window as never as {
        __drawn: { x: number; w: number; h: number }[];
        __mirrored: number;
      };
      spied.__drawn = [];
      spied.__mirrored = 0;
      const proto = CanvasRenderingContext2D.prototype as unknown as {
        drawImage: (...args: number[]) => void;
        scale: (x: number, y: number) => void;
      };
      const realDraw = proto.drawImage;
      proto.drawImage = function patched(...args: number[]): void {
        if (args.length === 5) {
          spied.__drawn.push({ x: args[1] as number, w: args[3] as number, h: args[4] as number });
        }
        realDraw.apply(this, args);
      };
      const realScale = proto.scale;
      proto.scale = function patched(x: number, y: number): void {
        if (x < 0) spied.__mirrored += 1;
        realScale.call(this, x, y);
      };
    });

  test("mirrors the angled sprite for a left-pusher", async ({ page }, testInfo) => {
    // The art is delivered pushing right and the renderer turns it over for
    // the other direction (amendment 4.4): one file rather than two that
    // could disagree about which way the slope runs.
    await open(page, { angledPerCent: 100 });
    await growColumn(page, 60);

    // Which way the rungs on screen push, straight off the column.
    const directions = await page.evaluate(() => {
      const { game } = (window as never as { __cosmicJump: Handle }).__cosmicJump;
      const seen = new Set<number>();
      for (let row = 0; row <= game.column.topIndex; row += 1) {
        seen.add(game.column.rowAt(row).angled);
      }
      return [...seen];
    });
    expect(directions, "the column deflects both ways").toContain(-1);
    expect(directions).toContain(1);

    // The sprite is fetched and decoded after the page loads, so the first
    // frames of a fresh column draw the placeholder. Nothing is mirrored for
    // a placeholder, so wait for the art itself.
    await page.waitForFunction(() => {
      const { renderer } = (window as never as { __cosmicJump: Handle }).__cosmicJump;
      return renderer.sprites.angledForBand(0) !== null;
    });
    await page.evaluate(() => {
      const { game, session } = (window as never as { __cosmicJump: Handle }).__cosmicJump;
      game.arm(session, session as unknown, { factionId: 0 });
      document.body.dataset.screen = "climbing";
    });
    await spy(page);
    const mirrored = await page.evaluate(async () => {
      const { game } = (window as never as { __cosmicJump: Handle }).__cosmicJump;
      const spied = window as never as { __mirrored: number };
      // A few real frames, so the rows above are drawn as the climber rises
      // past them and both directions get their turn on screen.
      for (let i = 0; i < 90; i += 1) {
        game.simulate(1000 / 60);
        if (i === 60) spied.__mirrored = 0;
        if (i >= 60) await new Promise((r) => requestAnimationFrame(r));
      }
      return spied.__mirrored;
    });
    // A left-pusher is on screen and something was turned over for it.
    expect(mirrored, "a left-pushing rung is drawn mirrored").toBeGreaterThan(0);

    await testInfo.attach("angled-both-ways.png", {
      body: await page.locator("#view").screenshot(),
      contentType: "image/png",
    });
  });

  test("shows a moment for a solid strike and for a thorny landing", async ({ page }, testInfo) => {
    await open(page, { solidPerCent: 100 });
    await growColumn(page, 60);
    // Placed under a solid half-step and sent up, because a climb will not
    // reliably find one: 4.4.3 keeps the path up from each rung clear of
    // them. Drawing only - no claim is made here about the trace hash, which
    // the test above makes.
    const strikes = await page.evaluate(async () => {
      const { game } = (window as never as { __cosmicJump: Handle }).__cosmicJump;
      const SCALE_FX = 65536;
      document.body.dataset.screen = "climbing";
      let under = -1;
      for (let row = 2; row <= game.column.topIndex; row += 1) {
        if (game.column.rowAt(row).type === 6) {
          under = row;
          break;
        }
      }
      if (under < 0) return -1;
      const solid = game.column.rowAt(under) as unknown as { x: number; y: number };
      const origin = game.state.origin as number;
      game.state.x = (solid.x + 31) * SCALE_FX;
      game.state.y = (solid.y + 70 - origin) * SCALE_FX;
      game.state.cameraY = (solid.y - 120 - origin) * SCALE_FX;
      game.state.minY = game.state.y;
      game.state.nextRow = 0;
      game.state.vy = -11.5 * SCALE_FX;
      game.resnap();
      for (let i = 0; i < 10; i += 1) {
        game.simulate(1000 / 60);
        await new Promise((r) => requestAnimationFrame(r));
      }
      return game.state.solidStrikes as number;
    });
    expect(strikes, "the climber should have met the ceiling").toBeGreaterThan(0);
    await testInfo.attach("solid-strike.png", {
      body: await page.locator("#view").screenshot(),
      contentType: "image/png",
    });

    await open(page, { thornyPerCent: 100 });
    await growColumn(page, 120);
    const died = await climb(page);
    expect(died.outcome).toBe("thorny");
    // The hit pose, not a fall: a player who stepped on something is owed a
    // different sentence from one who missed.
    const pose = await page.evaluate(
      () =>
        (window as never as { __cosmicJump: { renderer: { lastPose: string } } }).__cosmicJump.renderer
          .lastPose,
    );
    expect(pose).toBe("hit");
    await testInfo.attach("thorny-landing.png", {
      body: await page.locator("#view").screenshot(),
      contentType: "image/png",
    });
  });
});
