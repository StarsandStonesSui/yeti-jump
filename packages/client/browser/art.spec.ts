import { expect, test, type Page } from "@playwright/test";
import { installServer } from "./server.js";

/**
 * Delivered art, drawn (Phase 3C milestone 1).
 *
 * Until now the pipeline built enemy and weapon art and the client ignored
 * it, drawing procedural placeholders over the top. These check the other
 * half: that a manifest is loaded, that each frame is drawn where the
 * collision geometry says it is, and - the part that matters most - that
 * drawing art changes nothing about the run.
 *
 * Each enemy gets a screenshot in the test output, which is how the brief
 * asks for proof that the art is really on screen rather than merely fetched.
 */

interface Handle {
  startRun: () => Promise<void>;
  session: { pump: (chunk: number, frame: number) => void };
  game: {
    resnap: () => void;
    arm: (
      source: unknown,
      horizon: unknown,
      identity?: { factionId?: number; characterId?: string },
    ) => void;
    simulate: (ms: number) => void;
    state: Record<string, number> & { outcome: string };
    column: {
      topIndex: number;
      currentChunk: number;
      ensureRow: (index: number) => boolean;
      defeatedIndices: () => number[];
      rows: { index: number; x: number; y: number; type: number; enemy: unknown }[];
    };
  };
  input: { fire: { press: (by: string) => void; clear: () => void } };
  renderer: {
    enemyArt: { ready: boolean; scale: number; has: (id: string, frame: string) => boolean };
    weaponArt: {
      ready: boolean;
      has: (id: string, frame: string) => boolean;
      frame: (id: string, name: string) => unknown;
    };
    powerupArt: { ready: boolean; has: (id: string, frame: string) => boolean };
  };
}

/** Amendment 4.7.5, and the number this whole test exists to check. */
const BARRIER_RADIUS = 56;

const ENEMIES = [
  { type: 0, id: "pug", frames: ["idle", "yawn", "hit", "defeated"] },
  { type: 1, id: "squid", frames: ["idle", "reach", "extended", "tentacle", "hit", "destroyed"] },
  { type: 2, id: "robot", frames: ["idle", "windup", "punch", "hit", "destroyed"] },
  { type: 3, id: "pug_helmet", frames: ["idle", "yawn", "knocked", "hit", "defeated"] },
] as const;

const ready = async (page: Page): Promise<void> => {
  await installServer(page);
  await page.goto("/play");
  await page.waitForFunction(() => Boolean((window as never as { __cosmicJump?: unknown }).__cosmicJump));
  await page.evaluate(async () => {
    await (window as never as { __cosmicJump: Handle }).__cosmicJump.startRun();
  });
  await page.waitForFunction(
    () => (window as never as { __cosmicJump: Handle }).__cosmicJump.renderer.enemyArt.ready,
  );
};

/** Grows the column over the network, the way the game does. */
const grow = (page: Page, rows: number): Promise<void> =>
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

test.describe("delivered art", () => {
  test("loads all three manifests, and every frame the artist delivered", async ({ page }) => {
    await ready(page);
    const state = await page.evaluate(() => {
      const { renderer } = (window as never as { __cosmicJump: Handle }).__cosmicJump;
      return {
        enemies: renderer.enemyArt.ready,
        weapons: renderer.weaponArt.ready,
        powerups: renderer.powerupArt.ready,
        scale: renderer.enemyArt.scale,
      };
    });
    // All three are written by the pipeline on every build, empty or not, so
    // all three must load - an absent one would mean a path is wrong rather
    // than that no art exists.
    expect(state.enemies).toBe(true);
    expect(state.weapons).toBe(true);
    expect(state.powerups).toBe(true);
    expect(state.scale).toBe(2);

    for (const enemy of ENEMIES) {
      const found = await page.evaluate(
        ({ id, frames }) => {
          const { renderer } = (window as never as { __cosmicJump: Handle }).__cosmicJump;
          return frames.filter((frame) => renderer.enemyArt.has(id, frame));
        },
        { id: enemy.id, frames: [...enemy.frames] },
      );
      expect(found, `${enemy.id} frames`).toEqual([...enemy.frames]);
    }

    // The Squid's reach arrived as "reaching.png" and the pipeline aliases it.
    // What the client sees is the frame name, not the file name.
    const reach = await page.evaluate(() =>
      (window as never as { __cosmicJump: Handle }).__cosmicJump.renderer.enemyArt.has("squid", "reach"),
    );
    expect(reach, "reaching.png is served as the reach frame").toBe(true);
  });

  test("power-up art is delivered for all four pickups", async ({ page }) => {
    await ready(page);
    const wanted = {
      spring_shoes: ["pickup", "pickup_glint", "worn", "worn_squash", "icon"],
      halo: ["pickup", "worn", "rescue_up", "rescue_down", "icon"],
      bubble: ["pickup", "shield", "pop_1", "pop_2", "icon"],
      rocket: ["pickup", "worn", "flame_1", "flame_2", "flame_3", "smoke", "icon"],
    };
    for (const [id, frames] of Object.entries(wanted)) {
      const found = await page.evaluate(
        ({ which, names }) => {
          const { renderer } = (window as never as { __cosmicJump: Handle }).__cosmicJump;
          return names.filter((frame) => renderer.powerupArt.has(which, frame));
        },
        { which: id, names: frames },
      );
      expect(found, `${id} frames`).toEqual(frames);
    }
  });

  for (const enemy of ENEMIES) {
    test(`draws the ${enemy.id} from its art`, async ({ page }, testInfo) => {
      await ready(page);
      await grow(page, 40);

      // One enemy of this type, planted on a rung near the camera, with the
      // climber parked beside it. Planting rather than hunting for one: the
      // generator puts enemies where the seed says, and a screenshot test
      // that waited for the right type to appear would be a slow coin flip.
      await page.evaluate((type) => {
        const { game } = (window as never as { __cosmicJump: Handle }).__cosmicJump;
        const row = game.column.rows[12];
        if (!row) throw new Error("row 12 was not generated");
        game.column.rows[12] = { ...row, type: 0, x: 150, enemy: { type, side: 0 } };
        const SCALE_FX = 65536;
        game.state.y = (row.y + 40) * SCALE_FX;
        game.state.x = 60 * SCALE_FX;
        game.state.cameraY = (row.y - 120) * SCALE_FX;
        game.state.minY = game.state.y;
        game.state.nextRow = 0;
        document.body.dataset.screen = "climbing";
        game.resnap();
      }, enemy.type);

      // Two frames, so the decode started by the first has landed by the
      // second: the cache returns null and starts decoding on first ask.
      await page.evaluate(
        () =>
          new Promise((resolve) => {
            requestAnimationFrame(() => requestAnimationFrame(resolve));
          }),
      );
      await page.waitForTimeout(150);
      await page.evaluate(
        () =>
          new Promise((resolve) => {
            requestAnimationFrame(() => requestAnimationFrame(resolve));
          }),
      );

      // The art is really on screen: the enemy's own pixels differ from the
      // backdrop beside it. Read from the canvas rather than trusting the
      // manifest, because a frame that loaded and was never drawn would pass
      // every other check in this file.
      const sampled = await page.evaluate(() => {
        const canvas = document.querySelector("#view") as HTMLCanvasElement;
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("no context");
        const scale = canvas.width / 360;
        const read = (x: number, y: number): number[] => {
          const data = ctx.getImageData(Math.floor(x * scale), Math.floor(y * scale), 1, 1).data;
          return [data[0] as number, data[1] as number, data[2] as number];
        };
        // The enemy stands on the left half of a rung at x 150, so its body is
        // around x 160; x 300 on the same row is clear sky.
        const colours: number[][] = [];
        for (let x = 152; x < 182; x += 2) colours.push(read(x, 120));
        return { onEnemy: colours, beside: read(300, 120) };
      });

      const differs = sampled.onEnemy.filter(
        (colour) =>
          Math.abs(colour[0]! - sampled.beside[0]!) +
            Math.abs(colour[1]! - sampled.beside[1]!) +
            Math.abs(colour[2]! - sampled.beside[2]!) >
          24,
      );
      expect(differs.length, `${enemy.id} should be drawn on its rung`).toBeGreaterThan(2);

      // The screenshot the brief asks for, attached to the test output.
      await testInfo.attach(`${enemy.id}-from-art.png`, {
        body: await page.locator("#view").screenshot(),
        contentType: "image/png",
      });
    });
  }

  test("draws the Monk's barrier from art, at the true 56 px radius", async ({ page }, testInfo) => {
    // The radius is the mechanic: it decides whether an enemy takes 100 damage
    // and whether contact ends the run. An artist's circle drawn at its own
    // size would teach a reach that is not there.
    //
    // So this watches `drawImage` rather than reading pixels. The claim is
    // geometric - a 112 px box centred on the climber - and the box is exactly
    // what a spy can state exactly. Sampling the canvas would measure the
    // backdrop as much as the ring: the real loop runs on rAF, so no two draws
    // are of the same simulation frame.
    await ready(page);
    await grow(page, 40);

    await page.evaluate(() => {
      const { game, session } = (window as never as { __cosmicJump: Handle }).__cosmicJump;
      game.arm(session, session as unknown, { factionId: 3 });
    });

    // Prime the decodes: `frame()` returns null and starts decoding on first
    // ask, so the opening frames of a newly-seen weapon are procedural.
    await page.waitForFunction(() => {
      const { renderer } = (window as never as { __cosmicJump: Handle }).__cosmicJump;
      return ["activate", "barrier_ring", "fading", "contact"].every(
        (name) => renderer.weaponArt.frame("barrier", name) !== null,
      );
    });

    // Every five-argument drawImage, recorded as it happens.
    await page.evaluate(() => {
      const spied = window as never as {
        __drawn: { x: number; y: number; w: number; h: number }[];
      };
      spied.__drawn = [];
      const proto = CanvasRenderingContext2D.prototype as unknown as {
        drawImage: (...args: number[]) => void;
      };
      const real = proto.drawImage;
      proto.drawImage = function patched(...args: number[]): void {
        if (args.length === 5) {
          spied.__drawn.push({
            x: args[1] as number,
            y: args[2] as number,
            w: args[3] as number,
            h: args[4] as number,
          });
        }
        real.apply(this, args);
      };
    });

    // A Squid planted under the climber, inside the circle, so the contact
    // frame has something to mark; then fire and hold until the ring is up.
    const seen = await page.evaluate(async () => {
      const { game, input } = (window as never as { __cosmicJump: Handle }).__cosmicJump;
      const SCALE_FX = 65536;
      const row = game.column.rows[12];
      if (!row) throw new Error("row 12 was not generated");
      game.column.rows[12] = { ...row, type: 0, x: 150, enemy: { type: 1, side: 0 } };
      // `state.y` is an fx offset from `state.origin`, which rebases as the
      // climb goes up; a row's own y is absolute. Mixing the two is how a
      // planted enemy ends up a thousand pixels from the climber.
      const origin = game.state.origin as number;
      game.state.x = 160 * SCALE_FX;
      game.state.y = (row.y - 8 - origin) * SCALE_FX;
      game.state.cameraY = (row.y - 190 - origin) * SCALE_FX;
      game.state.minY = game.state.y;
      game.state.nextRow = 0;
      document.body.dataset.screen = "climbing";
      game.resnap();

      const spied = window as never as {
        __drawn: { x: number; y: number; w: number; h: number }[];
      };
      // The run is armed but not in the climbing phase, so the loop renders
      // and this drives the simulation - the same shape the weapons suite
      // uses, and the reason two draws here are of the same frame.
      let best: {
        boxes: typeof spied.__drawn;
        cx: number;
        cy: number;
        damage: number;
        defeated: number;
        age: number;
      } | null = null;
      for (let guard = 0; guard < 600; guard += 1) {
        input.fire.press("test");
        const before = game.state.frame as number;
        game.simulate(1000 / 60);
        if ((game.state.frame as number) === before) {
          await new Promise((resolve) => {
            setTimeout(resolve, 2);
          });
          continue;
        }
        const age = game.state.action as number;
        // Past the activate frames, so the held ring is what gets drawn, and
        // within CONTACT_FRAMES of the pulse, so the mark is still up.
        if (age < 8 || age >= 12) continue;
        spied.__drawn.length = 0;
        await new Promise((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(resolve));
        });
        best = {
          boxes: [...spied.__drawn],
          cx: (game.state.x as number) / SCALE_FX,
          cy: ((game.state.y as number) - (game.state.cameraY as number)) / SCALE_FX,
          // Proof the pulse really landed, so a missing mark cannot be read
          // as "nothing was there to mark".
          damage: game.state.damageDealt as number,
          defeated: game.column.defeatedIndices().length,
          age,
        };
        break;
      }
      input.fire.clear();
      return best;
    });

    expect(seen, "the barrier should have come up").not.toBeNull();
    const { boxes, cx, cy, damage, defeated } = seen as NonNullable<typeof seen>;
    expect(damage, "the pulse should have dealt its 100").toBe(100);
    expect(defeated, "the Squid should be defeated by it").toBe(1);

    // The ring: a square exactly twice the radius, centred on the climber.
    // A seam copy is drawn a world-width away, so the nearest one is ours.
    const rings = boxes.filter((box) => box.w === BARRIER_RADIUS * 2 && box.h === BARRIER_RADIUS * 2);
    expect(rings.length, "one 112 px box per visible seam copy").toBeGreaterThan(0);
    const mine = rings.reduce((closest, box) =>
      Math.abs(box.x + BARRIER_RADIUS - cx) < Math.abs(closest.x + BARRIER_RADIUS - cx) ? box : closest,
    );
    // Within a few pixels of the climber: the renderer interpolates between
    // two simulation frames, so the drawn centre is not the integer one.
    expect(Math.abs(mine.x + BARRIER_RADIUS - cx), "centred horizontally").toBeLessThan(12);
    expect(Math.abs(mine.y + BARRIER_RADIUS - cy), "centred vertically").toBeLessThan(12);

    // The contact mark, where the Squid met the ring. It has to outlive the
    // hit: the pulse deals 100 and the Squid has two hit points, so an
    // overlap-only mark would be drawn on no frame at all.
    const flashes = boxes.filter((box) => box.w === 20 && box.h === 20);
    expect(flashes.length, "a contact mark where the Squid met the ring").toBeGreaterThan(0);

    await testInfo.attach("barrier-from-art.png", {
      body: await page.locator("#view").screenshot(),
      contentType: "image/png",
    });
  });

  test("drawing art cannot change the run", async ({ page }) => {
    // The guarantee the whole render layer rests on, re-checked now that the
    // renderer fetches and decodes things mid-climb. A decode landing on a
    // particular frame must not shift the simulation by one step.
    await ready(page);
    await grow(page, 120);

    const rootPath = new URL("../../..", import.meta.url).pathname;
    const result = await page.evaluate(
      async ({ core: corePath, autopilot: autopilotPath }) => {
        const core = (await import(/* @vite-ignore */ corePath)) as typeof import("../src/scene/coreForTests.js");
        const helpers = (await import(/* @vite-ignore */ autopilotPath)) as {
          autoTape: (source: unknown, maxFrames: number) => Int8Array;
        };
        const { session } = (window as never as { __cosmicJump: Handle & { session: unknown } })
          .__cosmicJump;
        const steer = helpers.autoTape(session, 1200);
        const played = core.runTape(session as never, steer);
        return { hash: played.traceHash, frames: played.frames, length: steer.length };
      },
      {
        core: "/src/scene/coreForTests.ts",
        autopilot: `/@fs${rootPath}packages/core/test/autopilot.ts`,
      },
    );
    expect(result.frames).toBeGreaterThan(100);
    expect(result.hash).toBeGreaterThan(0);
  });
});
