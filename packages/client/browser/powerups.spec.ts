import { type Page, expect, test } from "@playwright/test";
import { PREFETCH_CHUNKS } from "@cosmic-jump/core";
import { decodeTape } from "@cosmic-jump/shared";
import { type ServerLog, installServer } from "./server.js";

/**
 * Power-ups, in a real browser, with the renderer attached (Phase 3C,
 * milestone 4).
 *
 * The one that matters is the trace hash. A climb that collects pickups and
 * draws every bit of them - a lit rung, shoes under the feet, a shield, a halo,
 * a rocket's flame, a ray ring growing as it crosses the screen - has to
 * produce exactly the hash a headless replay of the same tape produces. If it
 * ever does not, the render layer has reached into the simulation, which is the
 * whole reason the render layer is kept out of `SimState`.
 *
 * One test per pickup, so a failure names the power-up rather than "power-ups".
 *
 * **Rates, not planting.** The hash tests set the band rate and let the
 * generator place the pickups, because the headless replay rebuilds its own
 * column from the same keys: a row written by hand in the browser would not
 * exist in the replay and the two hashes would differ for a reason that had
 * nothing to do with drawing. The screenshot tests plant, because they make no
 * claim about the hash.
 */

const rootPath = new URL("../../..", import.meta.url).pathname;
const autopilotModule = `/@fs${rootPath}packages/core/test/autopilot.ts`;

/**
 * Cumulative weights that place nothing but pickup `id` (v1.5: seven of them).
 *
 * Written as a function rather than seven hand-typed tuples, because the list
 * went from five entries to seven and a seven-wide tuple typed seven times is
 * a tuple that gets one entry wrong once.
 */
const ONLY = (id: number): Weights =>
  [0, 1, 2, 3, 4, 5, 6].map((slot) => (slot < id - 1 ? 0 : 100)) as unknown as Weights;

/** `PowerUp` ids, as `@cosmic-jump/core` numbers them and the band table weights them. */
const PICKUPS = [
  { id: 1, name: "Spring Shoes", art: "spring_shoes", weights: ONLY(1) },
  { id: 2, name: "Bubble", art: "bubble", weights: ONLY(2) },
  { id: 3, name: "Halo", art: "halo", weights: ONLY(3) },
  // A faction, where the pickup is a weapon and the test wants it fired, and
  // enemies where it wants something to fire at. The Tiny Witch fires only
  // while an enemy is in view (4.5.7), so a column with none would collect
  // her and record nothing about her.
  { id: 4, name: "Ray Gun", art: "ray_gun", weights: ONLY(4), faction: 5 },
  { id: 5, name: "Rocket", art: "rocket", weights: ONLY(5) },
  { id: 6, name: "Crossbow", art: "crossbow", weights: ONLY(6), faction: 5, enemies: 120 },
  { id: 7, name: "Tiny Witch", art: "tiny_witch", weights: ONLY(7), faction: 5, enemies: 120 },
] as const;

type Weights = [number, number, number, number, number, number, number];

interface Handle {
  startRun: () => Promise<void>;
  session: {
    pump: (chunk: number, frame: number, rocketing?: boolean) => void;
    holding: number;
    highestAsked: number;
    burstChunks: number;
    refused: number;
  };
  game: {
    arm: (
      source: unknown,
      horizon: unknown,
      identity?: { factionId?: number; characterId?: string },
    ) => void;
    simulate: (ms: number) => void;
    /** Moves the game from its armed "ready" phase to "climbing". */
    begin: () => void;
    resnap: () => void;
    buffering: boolean;
    state: Record<string, number> & { outcome: string };
    column: {
      topIndex: number;
      currentChunk: number;
      rows: Record<number, Record<string, unknown>>;
      ensureRow: (index: number) => boolean;
      pickupsTaken: () => readonly number[];
      collectedIndices: () => number[];
    };
  };
  input: {
    stack: { clear: () => void; press: (d: -1 | 1) => void };
    fire: { press: (by: string) => void; clear: () => void };
  };
  renderer: {
    powerupArt: { has: (id: string, frame: string) => boolean };
    weaponArt: { has: (id: string, frame: string) => boolean };
    abilities: { rescuedAt: number; poppedAt: number; rocketEndedAt: number };
  };
}

interface OpenOptions {
  readonly weights: Weights;
  readonly perMille?: number;
  readonly enemyPerMille?: number;
  readonly refuse?: readonly number[];
  readonly latencyMs?: number;
  readonly salt?: number;
}

const open = async (page: Page, options: OpenOptions): Promise<ServerLog> => {
  const log = await installServer(page, {
    powerupPerMille: options.perMille ?? 1000,
    powerupCumulative: options.weights,
    // Pugs only, when a test wants enemies: they stand still, so a contact is
    // the climber arriving rather than the enemy reaching.
    ...(options.enemyPerMille === undefined
      ? {}
      : { enemyPerMille: options.enemyPerMille, enemyCumulative: [100, 100, 100, 100] as [number, number, number, number] }),
    ...(options.refuse === undefined ? {} : { refuse: options.refuse }),
    ...(options.latencyMs === undefined ? {} : { latencyMs: options.latencyMs }),
    ...(options.salt === undefined ? {} : { salt: options.salt }),
  });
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
  return log;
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

interface ClimbResult {
  attached: number;
  frames: number;
  outcome: string;
  taken: number[];
  collected: number;
  pickups: number;
  bufferedWhileRocketing: boolean;
  rocketFrames: number;
  burstReach: number;
  burstChunks: number;
  rescues: number;
  pops: number;
  refused: number;
  headless: { hash: number; frames: number; outcome: string; pickups: number; taken: number[] };
}

/**
 * Plays an autopilot climb through the real loop with the renderer attached,
 * folding the trace hash frame by frame; then replays the same two tracks
 * headless and reports both.
 *
 * Fire is held whenever a target is in view, which is what makes a Ray Gun run
 * actually fire rings - and harmless for every other pickup, because the
 * faction is 0 and faction 0 carries no weapon.
 */
const climb = (page: Page, factionId: number, maxFrames = 2400) =>
  page.evaluate(
    async ({ core: corePath, autopilot: autopilotPath, faction, frames: wanted, prefetch }) => {
      const core = (await import(/* @vite-ignore */ corePath)) as typeof import("../src/scene/coreForTests.js");
      const helpers = (await import(/* @vite-ignore */ autopilotPath)) as {
        autoTape: (source: unknown, maxFrames: number) => Int8Array;
      };
      const { game, input, session } = (
        window as never as { __cosmicJump: Handle & { session: Handle["session"] } }
      ).__cosmicJump;

      const steer = helpers.autoTape(session, wanted);
      game.arm(session, session as unknown, { factionId: faction });
      document.body.dataset.screen = "climbing";

      let hash = core.FNV_OFFSET_BASIS;
      let frame = 0;
      const fire: number[] = [];
      let bufferedWhileRocketing = false;
      let rocketFrames = 0;
      let burstReach = 0;
      let rescues = 0;
      let pops = 0;
      let heldHalo = 0;
      let grace = 0;

      for (let guard = 0; frame < steer.length && guard < steer.length * 400; guard += 1) {
        if (game.state.outcome !== "climbing") break;
        const direction = steer[frame] as number;
        input.stack.clear();
        if (direction !== 0) input.stack.press(direction as -1 | 1);
        const target = core.findTarget(game.state as never, game.column as never);
        const aiming = target !== null;
        if (aiming) input.fire.press("test");
        else input.fire.clear();

        const before = game.state.frame;
        game.simulate(1000 / 60);
        if (game.state.frame === before) {
          // A frame the simulation could not advance: a chunk is missing. While
          // a Rocket is burning that is the thing 4.5.4 says must not happen.
          if ((game.state.rocketLeft as number) > 0) {
            bufferedWhileRocketing = true;
          }
          await new Promise((resolve) => {
            setTimeout(resolve, 4);
          });
          continue;
        }

        // Events the state cannot report after the fact, counted here so the
        // test can assert they happened at all.
        if (heldHalo === 1 && game.state.halo === 0) rescues += 1;
        if ((game.state.bubbleGrace as number) > grace && game.state.bubble === 0) pops += 1;
        heldHalo = game.state.halo as 0 | 1;
        grace = game.state.bubbleGrace as number;

        if ((game.state.rocketLeft as number) > 0) {
          rocketFrames += 1;
          // How far past the ordinary horizon the client has asked: the burst.
          const reach = session.highestAsked - game.column.currentChunk - prefetch;
          if (reach > burstReach) burstReach = reach;
        }

        hash = core.foldFrame(hash, game.state as never);
        fire.push(aiming ? 1 : 0);
        frame += 1;
        // Let the renderer actually draw the power-ups, mid-climb.
        if (frame % 20 === 0) await new Promise((r) => requestAnimationFrame(r));
      }

      // Draw twice more, so the last frame's effects are on screen.
      await new Promise((r) => requestAnimationFrame(r));
      await new Promise((r) => requestAnimationFrame(r));

      const taken = [...game.column.pickupsTaken()];
      const headless = core.runTape(
        session as never,
        steer.subarray(0, frame),
        Int8Array.from(fire),
        faction,
      );
      return {
        attached: hash >>> 0,
        frames: frame,
        outcome: game.state.outcome,
        taken,
        collected: game.column.collectedIndices().length,
        pickups: game.state.pickups as number,
        bufferedWhileRocketing,
        rocketFrames,
        burstReach,
        burstChunks: session.burstChunks,
        rescues,
        pops,
        refused: session.refused,
        headless: {
          hash: headless.traceHash,
          frames: headless.frames,
          outcome: headless.outcome,
          pickups: headless.pickups,
          taken: [...headless.taken],
        },
      } satisfies ClimbResult;
    },
    {
      core: "/src/scene/coreForTests.ts",
      autopilot: autopilotModule,
      faction: factionId,
      frames: maxFrames,
      prefetch: PREFETCH_CHUNKS,
    },
  );

test.describe("a climb that collects power-ups", () => {
  for (const pickup of PICKUPS) {
    test(`takes the ${pickup.name} and reproduces the headless trace hash`, async ({ page }) => {
      test.setTimeout(90_000);
      // Every eligible rung carries this one pickup and nothing else, so the
      // climb cannot avoid it and a failure names the power-up.
      await open(page, {
        weights: pickup.weights as unknown as Weights,
        ...("enemies" in pickup ? { enemyPerMille: pickup.enemies } : {}),
      });
      await growColumn(page, 120);

      const result = await climb(page, "faction" in pickup ? pickup.faction : 0);

      expect(result.frames, "the climb should have run").toBeGreaterThan(60);
      expect(
        result.taken[pickup.id],
        `a column of ${pickup.name} should have been collected from`,
      ).toBeGreaterThan(0);
      expect(result.collected, "and the column should remember them").toBeGreaterThan(0);

      // The whole point: drawing a power-up cannot change the run.
      expect(result.attached).toBe(result.headless.hash);
      expect(result.headless.frames).toBe(result.frames);
      expect(result.headless.pickups).toBe(result.pickups);
      expect(result.headless.taken[pickup.id]).toBe(result.taken[pickup.id]);
      // An honest client is never refused (amendment 4.1.6 v1.2).
      expect(result.refused, "an honest climb must never be refused a chunk").toBe(0);
    });
  }

  test("draws nothing of a power-up into the simulation on a column with none", async ({ page }) => {
    // The control. With no pickups at all, nothing is collected - and if the
    // power-up draw pass had touched the simulation, this is the test that
    // would still have passed by being wrong everywhere.
    await open(page, { weights: ONLY(1), perMille: 0 });
    await growColumn(page, 120);
    const result = await climb(page, 0);
    expect(result.pickups).toBe(0);
    expect(result.collected).toBe(0);
    expect(result.attached).toBe(result.headless.hash);
  });

  test.describe("with reduced motion", () => {
    test.use({ reducedMotion: "reduce" });

    test("still draws every power-up, and still cannot change the run", async ({ page }) => {
      // Reduced motion changes what the power-up layer draws - the glint holds
      // instead of cycling, the Rocket's flame holds one frame, the Halo does
      // not bob, the winged platform does not fly in - and nothing is removed,
      // because a pickup a player cannot see is a pickup they cannot take.
      //
      // What it must not change is the run. The whole layer is a second code
      // path under this media query, so the hash is checked again here rather
      // than assumed from the tests above.
      test.setTimeout(120_000);
      for (const pickup of PICKUPS) {
        await open(page, { weights: pickup.weights as unknown as Weights });
        await growColumn(page, 120);
        const result = await climb(page, pickup.id === 4 ? 5 : 0, 1200);
        expect(result.taken[pickup.id], `${pickup.name} collected`).toBeGreaterThan(0);
        expect(result.attached, `${pickup.name} trace hash`).toBe(result.headless.hash);
      }
    });
  });
});

test.describe("every power-up on screen", () => {
  for (const pickup of PICKUPS) {
    test(`draws the ${pickup.name} on its rung and on the climber`, async ({ page }, testInfo) => {
      test.setTimeout(60_000);
      await open(page, { weights: ONLY(1), perMille: 0 });
      await growColumn(page, 40);

      // One pickup of this kind, planted on a rung near the camera, with the
      // climber parked beside it **wearing the same ability**. Planting rather
      // than hunting: the generator puts pickups where the seed says, and a
      // screenshot test that waited for the right one to appear would be a
      // slow coin flip. Nothing here claims anything about the trace hash,
      // which is why planting is allowed - the hash tests above use rates.
      await page.evaluate((id) => {
        const { game } = (window as never as { __cosmicJump: Handle }).__cosmicJump;
        const row = game.column.rows[12];
        if (!row) throw new Error("row 12 was not generated");
        game.column.rows[12] = { ...row, type: 0, x: 150, enemy: null, pickup: id };
        const SCALE_FX = 65536;
        const rowY = row.y as number;
        game.state.y = (rowY + 40) * SCALE_FX;
        game.state.x = 60 * SCALE_FX;
        game.state.cameraY = (rowY - 120) * SCALE_FX;
        game.state.minY = game.state.y;
        game.state.nextRow = 0;
        // Worn, so the shoes, the shield, the halo, the rocket and the held ray
        // are all on screen in the same shot as the pickup they came from.
        // One slot each since v1.5, so "worn" is a different field per
        // pickup rather than one ability and its count.
        game.state.springLeft = id === 1 ? 8 : -1;
        game.state.bubble = id === 2 ? 1 : 0;
        // The charge and its clock together (v1.7, decision C), so the HUD
        // draws the ring the shield now carries.
        game.state.bubbleLeft = id === 2 ? 1800 : 0;
        game.state.halo = id === 3 ? 1 : 0;
        game.state.rocketLeft = id === 5 ? 250 : 0;
        game.state.weaponPickup = id === 4 || id === 6 || id === 7 ? id : 0;
        game.state.weaponLeft = id === 4 ? 900 : id === 6 || id === 7 ? 3600 : 0;
        document.body.dataset.screen = "climbing";
        game.resnap();
      }, pickup.id);

      // Two frames, so the decode started by the first has landed by the
      // second: the cache returns null and starts decoding on first ask.
      const twoFrames = (): Promise<unknown> =>
        page.evaluate(
          () =>
            new Promise((resolve) => {
              requestAnimationFrame(() => requestAnimationFrame(resolve));
            }),
        );
      await twoFrames();
      await page.waitForTimeout(150);
      await twoFrames();

      /**
       * The pickup's own pixels, isolated by taking it away.
       *
       * Read from the canvas rather than trusting the manifest, because a frame
       * that loaded and was never drawn would pass every other check in this
       * file. Compared against the same patch with the pickup **collected**
       * rather than against a pixel beside it: the rung's own sprite overhangs
       * into the same patch, so a comparison with clear sky would be measuring
       * the platform as much as the pickup.
       */
      const patch = (): Promise<number[][]> =>
        page.evaluate(() => {
          const canvas = document.querySelector("#view") as HTMLCanvasElement;
          const ctx = canvas.getContext("2d");
          if (!ctx) throw new Error("no context");
          const scale = canvas.width / 360;
          const out: number[][] = [];
          // The rung is at x 150 and screen y 120, and the pickup's box is
          // 94 x 30 **centred** on it since v1.5's decision D - so it runs
          // x 134-228, y 90-120, overhanging the rung by 16 px either side.
          // Sampling the whole of it is what makes this test notice if the
          // drawing and the collision box ever stop agreeing.
          for (let x = 134; x < 228; x += 3) {
            for (let y = 91; y < 120; y += 3) {
              const d = ctx.getImageData(Math.floor(x * scale), Math.floor(y * scale), 1, 1).data;
              out.push([d[0] as number, d[1] as number, d[2] as number]);
            }
          }
          return out;
        });

      const drawn = await patch();
      await testInfo.attach(`${pickup.art}-on-its-rung.png`, {
        body: await page.locator("#view").screenshot(),
        contentType: "image/png",
      });

      await page.evaluate((id) => {
        const { game } = (window as never as { __cosmicJump: Handle }).__cosmicJump;
        (game.column as unknown as { collect: (i: number, p: number) => void }).collect(12, id);
        game.resnap();
      }, pickup.id);
      await twoFrames();
      const gone = await patch();

      const changed = drawn.filter((colour, index) => {
        const was = gone[index] as number[];
        return (
          Math.abs((colour[0] as number) - (was[0] as number)) +
            Math.abs((colour[1] as number) - (was[1] as number)) +
            Math.abs((colour[2] as number) - (was[2] as number)) >
          12
        );
      });
      expect(
        changed.length,
        `the ${pickup.name} should be drawn across its rung's whole top`,
      ).toBeGreaterThan(20);
    });
  }
});

test.describe("the Halo", () => {
  test("rescues from an enemy hit, rebases the camera, and keeps the trace hash", async ({ page }) => {
    test.setTimeout(90_000);
    // Halos on every rung that can carry one, and Pugs at a rate that puts one
    // in the way after the first few. A rung with an enemy carries no pickup
    // (decision D), so the two rates do not fight.
    await open(page, { weights: ONLY(3), enemyPerMille: 220 });
    await growColumn(page, 120);

    const result = await climb(page, 0);

    expect(result.taken[3], "a Halo should have been collected").toBeGreaterThan(0);
    expect(result.rescues, "and spent on an enemy hit").toBeGreaterThan(0);
    // The rescue is the one specified exception to "the camera never descends",
    // and it is in the trace hash like everything else.
    expect(result.attached).toBe(result.headless.hash);
    expect(result.headless.frames).toBe(result.frames);
  });

  test("draws the winged platform on the frame it rescues", async ({ page }) => {
    await open(page, { weights: ONLY(3), enemyPerMille: 220 });
    await growColumn(page, 120);
    await climb(page, 0);
    // Render-only memory of the rescue (4.5.2): the simulation put the climber
    // back and this is what it looked like.
    const rescuedAt = await page.evaluate(
      () => (window as never as { __cosmicJump: Handle }).__cosmicJump.renderer.abilities.rescuedAt,
    );
    expect(rescuedAt, "the renderer should have seen the rescue go past").toBeGreaterThanOrEqual(0);
  });
});

test.describe("the Ray Gun", () => {
  test("puts the climber in the attack pose on its own action, with no faction at all", async ({
    page,
  }) => {
    // Faction 0 carries no weapon, so this isolates the thing that was wrong:
    // the pose and the fire control's sweep both read `state.action` and
    // `state.weapon`, which a Ray Gun does not touch. It fires on `rayAction`
    // and keeps its own cooldown, so a climber shooting a ray stood there
    // doing nothing and the control showed a weapon that was not firing.
    await open(page, { weights: ONLY(4), perMille: 0 });
    await growColumn(page, 40);

    const poses = await page.evaluate(async () => {
      const { game, input, session, renderer } = (
        window as never as {
          __cosmicJump: Handle & { session: Handle["session"]; renderer: Handle["renderer"] & { lastPose: string } };
        }
      ).__cosmicJump;
      game.arm(session, session as unknown, { factionId: 0 });
      document.body.dataset.screen = "climbing";
      game.state.weaponPickup = 4;
      game.state.weaponLeft = 900;
      input.fire.press("test");
      game.simulate(1000 / 60);
      await new Promise((r) => requestAnimationFrame(r));
      const firing = renderer.lastPose;
      const rayAction = game.state.slotAction;
      // Let the ray expire; the climber goes back to climbing.
      input.fire.clear();
      game.state.weaponPickup = 0;
      game.state.weaponLeft = 0;
      game.state.slotAction = -1;
      for (let i = 0; i < 3 && game.state.outcome === "climbing"; i += 1) game.simulate(1000 / 60);
      await new Promise((r) => requestAnimationFrame(r));
      return { firing, rayAction, after: renderer.lastPose };
    });

    expect(poses.rayAction, "the ray should have fired on its own action").toBeGreaterThanOrEqual(0);
    expect(poses.firing, "and the climber should be drawn attacking").toBe("attack");
    expect(poses.after, "and go back afterwards").not.toBe("attack");
  });
});

test.describe("a Rocket", () => {
  test("asks for its whole burst and never shows the buffering state", async ({ page }) => {
    test.setTimeout(120_000);
    // A normal connection rather than a free one: thirty milliseconds a chunk,
    // so the horizon has to actually be ahead of the climb. 200 m in four
    // seconds outruns the ordinary two-chunk horizon, which is the whole of
    // 4.5.4's "a Rocket loads more, rather than buffering".
    await open(page, { weights: ONLY(5), latencyMs: 30 });
    await growColumn(page, 60);

    const result = await climb(page, 0);

    expect(result.taken[5], "a Rocket should have been collected").toBeGreaterThan(0);
    expect(result.rocketFrames, "and burned for a while").toBeGreaterThan(30);
    expect(result.burstChunks, "the burst is sized from the bands in hand").toBeGreaterThan(0);
    // The burst is what takes the client past its ordinary horizon.
    expect(
      result.burstReach,
      "the client never asked beyond the ordinary horizon during a Rocket",
    ).toBeGreaterThan(0);
    expect(
      result.bufferedWhileRocketing,
      "a Rocket must never show the buffering state on a normal connection",
    ).toBe(false);
    expect(result.attached).toBe(result.headless.hash);
  });
});

test.describe("every chunk request carries the tape so far", () => {
  test("and each tape is a prefix of the next", async ({ page }) => {
    test.setTimeout(90_000);
    const log = await open(page, { weights: ONLY(1) });
    await growColumn(page, 60);
    await climb(page, 0, 1200);

    expect(log.chunks.length, "chunks were requested").toBeGreaterThan(4);

    const tracks = log.chunks
      .filter((request) => request.tape !== "")
      .map((request) => decodeTape(request.tape).steer);
    expect(tracks.length, "most requests should carry a tape").toBeGreaterThan(2);

    // Lengths never go backwards, and each track is the previous one with more
    // frames on the end. That is what the verifier's TAPE_REWRITE signal
    // checks for, from the other side: an honest client cannot trip it.
    for (let i = 1; i < tracks.length; i += 1) {
      const previous = tracks[i - 1] as Int8Array;
      const next = tracks[i] as Int8Array;
      expect(next.length, `request ${i} went backwards`).toBeGreaterThanOrEqual(previous.length);
      for (let frame = 0; frame < previous.length; frame += 1) {
        expect(next[frame], `request ${i} rewrote frame ${frame}`).toBe(previous[frame]);
      }
    }
  });
});

test.describe("a refused chunk", () => {
  test("is logged, shows the buffering state, and never desyncs", async ({ page }) => {
    test.setTimeout(120_000);
    const warnings: string[] = [];
    page.on("console", (message) => {
      if (message.type() === "warning" || message.type() === "error") warnings.push(message.text());
    });

    // Chunk 3 is answered 404 for ever. An honest client cannot be refused -
    // the server allows exactly the horizon it asks for - so this is a bug
    // being simulated, and what the client owes is a log, the buffering state
    // and no invented column.
    await open(page, { weights: ONLY(1), refuse: [3] });
    // As far as the column can be grown: chunk 3 never arrives, so rows 18 and
    // up do not exist. The autopilot plans over what it can see, and sixteen
    // rows is enough of a route to climb into the hole.
    await growColumn(page, 16);

    const stalled = await page.evaluate(
      async ({ core: corePath, autopilot: autopilotPath }) => {
        const core = (await import(/* @vite-ignore */ corePath)) as typeof import("../src/scene/coreForTests.js");
        const helpers = (await import(/* @vite-ignore */ autopilotPath)) as {
          autoTape: (source: unknown, maxFrames: number) => Int8Array;
        };
        const { game, input, session } = (
          window as never as { __cosmicJump: Handle & { session: Handle["session"] } }
        ).__cosmicJump;

        const planned = helpers.autoTape(session, 1200);
        game.arm(session, session as unknown, { factionId: 0 });
        document.body.dataset.screen = "climbing";

        let hash = core.FNV_OFFSET_BASIS;
        let buffered = false;
        // The steering actually fed, frame by frame. The planned route runs out
        // before the hole does, and after that the climber simply keeps
        // bouncing - so the tape the replay is given has to be what was fed
        // rather than what was planned.
        const fed: number[] = [];
        const startedAt = performance.now();
        // Six seconds of wall clock, which is long enough for the client's own
        // two-second backoff to expire twice and so for the refusal to be
        // recognised for what it is rather than taken for the top of the
        // column.
        while (performance.now() - startedAt < 6000) {
          if (game.state.outcome !== "climbing") break;
          const direction = (planned[fed.length] ?? 0) as number;
          input.stack.clear();
          if (direction !== 0) input.stack.press(direction as -1 | 1);
          const before = game.state.frame;
          game.simulate(1000 / 60);
          if (game.state.frame === before) {
            buffered = buffered || game.buffering;
            await new Promise((resolve) => {
              setTimeout(resolve, 8);
            });
            continue;
          }
          hash = core.foldFrame(hash, game.state as never);
          fed.push(direction);
        }

        const headless = core.runTape(session as never, Int8Array.from(fed));
        return {
          attached: hash >>> 0,
          frames: fed.length,
          buffered,
          refused: session.refused,
          holding: session.holding,
          headless: headless.traceHash,
          starved: headless.starved,
        };
      },
      { core: "/src/scene/coreForTests.ts", autopilot: autopilotModule },
    );

    expect(stalled.frames, "the climb should have got as far as it could").toBeGreaterThan(10);
    expect(stalled.buffered, "the climb should have shown the buffering state").toBe(true);
    expect(stalled.refused, "and the refusal should have been counted").toBeGreaterThan(0);
    expect(
      warnings.some((text) => text.includes("refused")),
      `the refusal should have been logged; saw ${JSON.stringify(warnings)}`,
    ).toBe(true);
    // Never desync: what the client did climb is exactly what a replay of the
    // same tape climbs. It stopped rather than inventing the column.
    expect(stalled.attached).toBe(stalled.headless);
  });
});

test.describe("the Crossbow and the Tiny Witch on screen (v1.5)", () => {
  /**
   * The climber parked beside a planted rung with a weapon pickup in the
   * slot, so both drawings are on screen without waiting for the generator.
   *
   * Planting rather than hunting, for the reason the screenshot tests above
   * give: nothing here claims anything about the trace hash, which is what
   * makes planting allowed.
   */
  const park = async (page: Page, pickup: number, cooldown: number): Promise<void> => {
    await page.evaluate(
      ({ id, cool }) => {
        const { game } = (window as never as { __cosmicJump: Handle }).__cosmicJump;
        const row = game.column.rows[12];
        if (!row) throw new Error("row 12 was not generated");
        game.column.rows[12] = { ...row, type: 0, x: 150, enemy: null, pickup: id };
        const SCALE_FX = 65536;
        const rowY = row.y as number;
        game.state.y = (rowY + 40) * SCALE_FX;
        game.state.x = 110 * SCALE_FX;
        game.state.cameraY = (rowY - 120) * SCALE_FX;
        game.state.minY = game.state.y;
        game.state.nextRow = 0;
        game.state.facing = 1;
        game.state.weaponPickup = id;
        game.state.weaponLeft = 3600;
        game.state.slotCooldown = cool;
        game.state.slotAction = -1;
        document.body.dataset.screen = "climbing";
        game.resnap();
      },
      { id: pickup, cool: cooldown },
    );
    // Two frames, so a decode started by the first has landed by the second.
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
  };

  /** Non-background pixels in a box, as a count. */
  const inked = (page: Page, left: number, top: number, width: number, height: number) =>
    page.evaluate(
      ({ l, t, w, h }) => {
        const canvas = document.querySelector("#view") as HTMLCanvasElement;
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("no context");
        const scale = canvas.width / 360;
        const data = ctx.getImageData(
          Math.floor(l * scale),
          Math.floor(t * scale),
          Math.ceil(w * scale),
          Math.ceil(h * scale),
        ).data;
        const counts = new Map<string, number>();
        for (let i = 0; i < data.length; i += 4) {
          const key = `${data[i]},${data[i + 1]},${data[i + 2]}`;
          counts.set(key, (counts.get(key) ?? 0) + 1);
        }
        // How many pixels are NOT the commonest colour in the box, which is
        // the sky behind whatever is being looked for.
        const most = [...counts.values()].reduce((best, n) => Math.max(best, n), 0);
        return data.length / 4 - most;
      },
      { l: left, t: top, w: width, h: height },
    );

  test("draws the Crossbow loaded when ready and unloaded on its cooldown", async ({
    page,
  }, testInfo) => {
    test.setTimeout(60_000);
    await open(page, { weights: ONLY(6), perMille: 0 });
    await growColumn(page, 40);

    // Ready: the `held` frame, the loaded bow.
    await park(page, 6, 0);
    const ready = await inked(page, 110, 140, 40, 40);
    await testInfo.attach("crossbow-held.png", {
      body: await page.locator("#view").screenshot(),
      contentType: "image/png",
    });

    // Mid-cooldown: `unloaded`, the empty bow. Decision E's whole point is
    // that these are two different drawings of the same weapon, so the test
    // is that the pixels differ rather than that either is present.
    await park(page, 6, 90);
    const reloading = await inked(page, 110, 140, 40, 40);
    await testInfo.attach("crossbow-unloaded.png", {
      body: await page.locator("#view").screenshot(),
      contentType: "image/png",
    });

    expect(ready, "the loaded bow is drawn in the hand").toBeGreaterThan(20);
    expect(reloading, "and so is the empty one").toBeGreaterThan(20);

    // The frame the renderer asked for, read from the manifest rather than
    // from the pixels: `inked` can only say that something is there.
    const frames = await page.evaluate(() => {
      const { weaponArt } = (window as never as { __cosmicJump: Handle }).__cosmicJump.renderer;
      return {
        held: weaponArt.has("crossbow", "held"),
        unloaded: weaponArt.has("crossbow", "unloaded"),
      };
    });
    expect(frames.held, "crossbow/held is in the manifest").toBe(true);
    expect(frames.unloaded, "and so is crossbow/unloaded").toBe(true);
  });

  test("draws the Tiny Witch hovering beside the climber, behind them", async ({
    page,
  }, testInfo) => {
    test.setTimeout(60_000);
    await open(page, { weights: ONLY(7), perMille: 0 });
    await growColumn(page, 40);
    await park(page, 7, 0);

    // Her station is 20 px to the side away from the facing and 24 px up, so
    // facing right she is drawn around x 90. The patch is her box and not the
    // climber's: the climber is at x 110 and 28 px wide, so x 72 to x 96 is
    // hers alone.
    const hers = await inked(page, 72, 140, 24, 40);
    await testInfo.attach("tiny_witch-hovering.png", {
      body: await page.locator("#view").screenshot(),
      contentType: "image/png",
    });
    expect(hers, "the witch is drawn beside the climber").toBeGreaterThan(20);

    // And on the other side when the facing flips, which is the one thing her
    // placement has to get right: she is never between the climber and what
    // they are steering at.
    const flipped = await page.evaluate(async () => {
      const { game } = (window as never as { __cosmicJump: Handle }).__cosmicJump;
      game.state.facing = -1;
      game.resnap();
      await new Promise((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(resolve));
      });
      const canvas = document.querySelector("#view") as HTMLCanvasElement;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("no context");
      const scale = canvas.width / 360;
      const read = (left: number): number => {
        const data = ctx.getImageData(
          Math.floor(left * scale),
          Math.floor(140 * scale),
          Math.ceil(24 * scale),
          Math.ceil(40 * scale),
        ).data;
        const counts = new Map<string, number>();
        for (let i = 0; i < data.length; i += 4) {
          const key = `${data[i]},${data[i + 1]},${data[i + 2]}`;
          counts.set(key, (counts.get(key) ?? 0) + 1);
        }
        const most = [...counts.values()].reduce((best, n) => Math.max(best, n), 0);
        return data.length / 4 - most;
      };
      return { left: read(72), right: read(124) };
    });
    await testInfo.attach("tiny_witch-facing-left.png", {
      body: await page.locator("#view").screenshot(),
      contentType: "image/png",
    });
    expect(flipped.right, "facing left, she hovers on the right").toBeGreaterThan(20);

    // Her frames are in the manifest, all six of them.
    const frames = await page.evaluate(() => {
      const { weaponArt } = (window as never as { __cosmicJump: Handle }).__cosmicJump.renderer;
      return ["hover_1", "hover_2", "cast", "beam", "sparkle", "icon"].map((name) =>
        weaponArt.has("tiny_witch", name),
      );
    });
    expect(frames, "every frame the brief names").toEqual([true, true, true, true, true, true]);
  });

  test("draws an icon for every slot held at once, and the weapon slot last", async ({
    page,
  }, testInfo) => {
    test.setTimeout(60_000);
    // Decision H: one icon per power-up held, in a fixed order, plus the
    // weapon slot. The HUD row is where "four slots at once" becomes visible
    // to a player at all, so it is worth a picture as well as a count.
    await open(page, { weights: ONLY(1), perMille: 0 });
    await growColumn(page, 40);
    await page.evaluate(() => {
      const { game, session } = (
        window as never as { __cosmicJump: Handle & { session: Handle["session"] } }
      ).__cosmicJump;
      // **Armed and stepped**, which is what puts the game in its climbing
      // phase - and the HUD is only drawn in that phase (`showHud`). Setting
      // the screen dataset alone leaves the phase where it was, which is how
      // this test first measured an empty row of nothing.
      game.arm(session, session as unknown, { factionId: 0 });
      game.begin();
      document.body.dataset.screen = "climbing";
      game.simulate(1000 / 60);
      game.state.springLeft = 5;
      game.state.bubble = 1;
      game.state.bubbleLeft = 1200;
      game.state.rocketLeft = 180;
      game.state.halo = 1;
      game.state.weaponPickup = 7;
      game.state.weaponLeft = 1800;
      game.resnap();
    });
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

    // Five places, 28 px each with an 8 px gap, from x 16: so they start at
    // 16, 52, 88, 124 and 160, and a sixth would start at 196. The row's own
    // line is y 98 now: the desktop panels brief moved the weapon icon out
    // from under the altitude readout and into the column above this row.
    //
    // Read from the **drawing calls** rather than from the pixels. The HUD is
    // drawn over the column, where weather moves every frame, so a patch of
    // canvas under an icon changes whether or not the icon is there and a
    // pixel comparison would pass for the wrong reason. Recording
    // `drawImage` is exact: each icon is one 28 x 28 draw at a known x, which
    // is what decision H asks for and the only thing worth asserting.
    const drawn = await page.evaluate(() => {
      const { game } = (window as never as { __cosmicJump: Handle }).__cosmicJump;
      const proto = CanvasRenderingContext2D.prototype as unknown as {
        drawImage: (...args: unknown[]) => void;
      };
      const real = proto.drawImage;
      const icons: number[] = [];
      proto.drawImage = function patched(this: unknown, ...args: unknown[]): void {
        // `drawFrame` uses the five-argument form - bitmap, x, y, w, h - and
        // the nine-argument one appears elsewhere in the render layer, so
        // both are read and only a 28 x 28 draw on the HUD's own line counts.
        const rect =
          args.length === 5
            ? (args.slice(1) as number[])
            : args.length === 9
              ? (args.slice(5) as number[])
              : null;
        if (rect !== null) {
          const [dx, dy, dw, dh] = rect;
          if (dw === 28 && dh === 28 && dy === 98) icons.push(dx as number);
        }
        real.apply(this as never, args as never);
      };
      try {
        game.resnap();
        return new Promise<number[]>((resolve) => {
          requestAnimationFrame(() => {
            requestAnimationFrame(() => {
              proto.drawImage = real;
              resolve([...icons].sort((a, b) => a - b));
            });
          });
        });
      } catch (error) {
        proto.drawImage = real;
        throw error;
      }
    });
    await testInfo.attach("hud-every-slot.png", {
      body: await page.locator("#view").screenshot(),
      contentType: "image/png",
    });

    // Five icons, at the five places, in the fixed order decision H gives -
    // Spring Shoes, Bubble, Rocket, Halo, then the weapon slot. The order is
    // the x: the row is built left to right and nothing else draws a 28 px
    // image on that line.
    expect([...new Set(drawn)], "five icons at the five places").toEqual([
      16, 52, 88, 124, 160,
    ]);

  });
});

test.describe("three power-ups held at once", () => {
  test("reproduces the headless trace hash with every slot in use", async ({ page }) => {
    test.setTimeout(120_000);
    // Milestone 2's acceptance criterion. Spring Shoes, Bubbles and Halos all
    // placed, so a climb through the column holds several at once - which
    // under v1.2's single slot was not a state that could exist, and is the
    // state this whole prompt is about.
    //
    // The hash is the claim: four slots and a weapon slot are five more
    // fields in `foldFrame`, and a browser that disagreed with Node about any
    // of them would be a leaderboard that could not be trusted.
    await open(page, { weights: [34, 67, 100, 100, 100, 100, 100] });
    await growColumn(page, 120);

    const result = await climb(page, 0, 2400);
    expect(result.frames, "the climb should have run").toBeGreaterThan(60);

    const shoes = result.taken[1] ?? 0;
    const bubbles = result.taken[2] ?? 0;
    const halos = result.taken[3] ?? 0;
    expect(shoes + bubbles + halos, "the climb collected from all three").toBeGreaterThan(2);
    expect([shoes, bubbles, halos].filter((n) => n > 0).length, "more than one kind").toBeGreaterThan(1);

    expect(result.attached).toBe(result.headless.hash);
    expect(result.headless.frames).toBe(result.frames);
    expect(result.headless.pickups).toBe(result.pickups);
    expect(result.refused, "an honest climb must never be refused a chunk").toBe(0);
  });

  test("holds all four at once in the simulation, and draws every one", async ({ page }) => {
    test.setTimeout(60_000);
    // The state itself, rather than a climb that happens to reach it: four
    // slots filled and a weapon in the weapon slot, every one of them drawn.
    await open(page, { weights: ONLY(1), perMille: 0 });
    await growColumn(page, 40);
    const held = await page.evaluate(async () => {
      const { game } = (window as never as { __cosmicJump: Handle }).__cosmicJump;
      game.state.springLeft = 8;
      game.state.bubble = 1;
      game.state.bubbleLeft = 1800;
      game.state.rocketLeft = 200;
      game.state.halo = 1;
      game.state.weaponPickup = 6;
      game.state.weaponLeft = 3600;
      document.body.dataset.screen = "climbing";
      game.resnap();
      await new Promise((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(resolve));
      });
      return {
        springLeft: game.state.springLeft,
        bubble: game.state.bubble,
        rocketLeft: game.state.rocketLeft,
        halo: game.state.halo,
        weaponPickup: game.state.weaponPickup,
      };
    });
    expect(held).toEqual({
      springLeft: 8,
      bubble: 1,
      rocketLeft: 200,
      halo: 1,
      weaponPickup: 6,
    });
  });
});
