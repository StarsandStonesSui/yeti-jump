import { type Page, expect, test } from "@playwright/test";
import { installServer } from "./server.js";

/**
 * The weapon-ready icon, and a shot across the screen (amendment 4 v1.6,
 * decisions E and B).
 *
 * Two things the owner can see going wrong, so two things worth seeing in a
 * real browser:
 *
 * 1. **The icon**, which says what pressing fire would use and whether it
 *    would do anything. It is drawn at 40% opacity while the weapon cannot
 *    fire and at full opacity the moment it can, for every faction weapon and
 *    both weapon pickups.
 * 2. **A shot at an enemy on the far side of the screen**, which under v1.5
 *    left one edge and arrived at the other. It has to behave the same here
 *    as it does headless, which is what the trace hash says.
 */

const rootPath = new URL("../../..", import.meta.url).pathname;
const autopilotModule = `/@fs${rootPath}packages/core/test/autopilot.ts`;

const FACTIONS = [
  { id: 1, weapon: "Ninja Stars" },
  { id: 2, weapon: "Flintlock" },
  { id: 3, weapon: "Meditation Barrier" },
  { id: 4, weapon: "Two-handed Sword" },
  { id: 5, weapon: "Agent Pistol" },
  { id: 6, weapon: "Balloon Animal" },
  // Milly, the seventh (amendment 4 v1.9).
  { id: 7, weapon: "Baguette" },
] as const;

/** The two weapon pickups that have a fire button: the witch fires herself. */
const PICKUPS = [
  { pickup: 4, weapon: "Ray Gun" },
  { pickup: 6, weapon: "Crossbow" },
] as const;

interface Handle {
  startRun: () => Promise<void>;
  session: { pump: (chunk: number, frame: number) => void };
  game: {
    arm: (
      source: unknown,
      horizon: unknown,
      identity?: { factionId?: number; characterId?: string },
    ) => void;
    simulate: (ms: number) => void;
    state: {
      outcome: string;
      frame: number;
      shots: number;
      damageDealt: number;
      weaponPickup: number;
      weaponLeft: number;
      slotCooldown: number;
      slotAction: number;
    };
    column: {
      topIndex: number;
      currentChunk: number;
      ensureRow: (index: number) => boolean;
      rowAt: (index: number) => { x: number; enemy: unknown };
      defeatedIndices: () => number[];
    };
  };
  input: {
    stack: { clear: () => void; press: (d: -1 | 1) => void };
    fire: { press: (by: string) => void; clear: () => void };
  };
}

/**
 * Opens a run and arms it. **No enemies by default**, which is what makes the
 * readiness test possible: with nothing in view a shot still fires - straight
 * up, which 4.7.1 is explicit about - and still spends the whole cooldown, so
 * every weapon's recovery can be watched without the climb having to survive
 * a squid for three hundred frames as well.
 */
const open = async (page: Page, factionId: number, enemyPerMille = 0): Promise<void> => {
  await installServer(page, { enemyPerMille, enemyCumulative: [0, 100, 100, 100] });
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
  await page.evaluate((faction) => {
    const { game, session } = (window as never as { __cosmicJump: Handle }).__cosmicJump;
    game.arm(session, session as unknown, { factionId: faction });
    document.body.dataset.screen = "climbing";
  }, factionId);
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
 * Fires once, lets go, and watches the icon until the weapon is ready again.
 *
 * `slotPickup` puts a weapon pickup in the slot first, which is how the Ray
 * Gun and the Crossbow are tested: they are the other two weapons the fire
 * button can fire (4.5.5, 4.5.6).
 *
 * Fire is **released** after the first shot deliberately. With it held the
 * weapon fires on the very frame it becomes ready, inside the same `step`, so
 * `canFire` is false again by the time anything could draw it - which is
 * correct and unobservable. The icon's promise is about the frame the weapon
 * *can* fire, so the test has to leave the button alone to see it.
 *
 * **Every frame waits for a real animation frame**, because the icon is
 * written by the game's own render pass rather than by `simulate`: the loop
 * renders on `requestAnimationFrame` and the phase is still `ready`, so it
 * draws without simulating and the test keeps the simulation to itself. That
 * is what makes "on the frame the weapon is ready" a thing the DOM can be
 * asked about.
 */
const watchReadiness = (page: Page, factionId: number, slotPickup = 0) =>
  page.evaluate(
    async ({ core: corePath, autopilot: autopilotPath, faction, pickup }) => {
      const core = (await import(/* @vite-ignore */ corePath)) as typeof import("../src/scene/coreForTests.js");
      const helpers = (await import(/* @vite-ignore */ autopilotPath)) as {
        autoTape: (source: unknown, maxFrames: number) => Int8Array;
      };
      const { game, input, session } = (
        window as never as { __cosmicJump: Handle & { session: unknown } }
      ).__cosmicJump;

      const icon = document.querySelector("#weapon-ready") as HTMLCanvasElement;
      const steer = helpers.autoTape(session, 1200);
      game.arm(session, session as unknown, { factionId: faction });
      document.body.dataset.screen = "climbing";
      if (pickup !== 0) {
        // Handed over rather than collected: where a pickup comes from is
        // `powerups.spec.ts`'s business, and what this test needs is the
        // weapon in the slot.
        game.state.weaponPickup = pickup;
        game.state.weaponLeft = 3600;
        game.state.slotCooldown = 0;
        game.state.slotAction = -1;
      }

      const samples: { frame: number; canFire: boolean; ready: string | undefined }[] = [];
      let fired = -1;
      for (let i = 0; i < steer.length; i += 1) {
        if (game.state.outcome !== "climbing") break;
        const direction = steer[i] as number;
        input.stack.clear();
        if (direction !== 0) input.stack.press(direction as -1 | 1);
        // One press, then let go: see the header.
        if (fired < 0) input.fire.press("test");
        else input.fire.clear();

        const before = game.state.frame;
        game.simulate(1000 / 60);
        if (game.state.frame === before) {
          await new Promise((resolve) => {
            setTimeout(resolve, 2);
          });
          continue;
        }
        if (fired < 0 && game.state.shots > 0) fired = game.state.frame;
        // The game's render pass is what writes the icon, and it runs on an
        // animation frame.
        await new Promise((r) => requestAnimationFrame(r));
        samples.push({
          frame: game.state.frame,
          canFire: core.canFire(game.state as never),
          ready: icon.dataset.ready,
        });
        // Stop a little after it comes back, so the samples are short.
        if (fired > 0 && samples.length > 2 && core.canFire(game.state as never)) break;
      }

      /**
       * The opacity has a 90 ms transition on it, so it is read once the
       * transition has settled rather than on the frame itself. What happens
       * on the frame is the attribute, which is asserted from `samples`.
       *
       * **Waited for rather than slept through** (Phase 3J). This was a flat
       * 160 ms, which is 90 ms of transition and 70 ms of margin - and the
       * transition does not start until the browser gets a frame in which to
       * apply the attribute. On a loaded machine that frame can be 80 ms
       * late, and the read then lands mid-fade at 0.93, which is a true
       * statement about the clock and nothing at all about the icon. It now
       * waits for the value instead, and still fails if the icon never
       * reaches full opacity, which is the thing being tested.
       */
      const settled = async (): Promise<string> => {
        // A run with no weapon has no icon on screen, so there is no fade to
        // wait for and nothing to wait with: read it and go.
        if (getComputedStyle(icon).display === "none") return getComputedStyle(icon).opacity;
        const deadline = Date.now() + 1000;
        let opacity = getComputedStyle(icon).opacity;
        while (opacity !== "1" && Date.now() < deadline) {
          await new Promise((resolve) => {
            setTimeout(resolve, 20);
          });
          opacity = getComputedStyle(icon).opacity;
        }
        return opacity;
      };

      return {
        fired,
        samples,
        weapon: core.activeWeapon(game.state as never),
        shown: icon.dataset.weapon,
        displayed: getComputedStyle(icon).display,
        readyOpacity: await settled(),
        outcome: game.state.outcome,
      };
    },
    {
      core: "/src/scene/coreForTests.ts",
      autopilot: autopilotModule,
      faction: factionId,
      pickup: slotPickup,
    },
  );

test.describe("the weapon-ready icon", () => {
  for (const faction of FACTIONS) {
    test(`goes from 40% to full opacity on the frame the ${faction.weapon} is ready`, async ({
      page,
    }) => {
      test.setTimeout(60_000);
      await open(page, faction.id);
      await growColumn(page, 120);

      const result = await watchReadiness(page, faction.id);

      expect(result.shown, "the icon is on screen for a run with a weapon").toBe("on");
      expect(result.displayed).toBe("block");
      expect(result.fired, "it fired once").toBeGreaterThan(0);

      // The icon says "cannot fire" from the shot until the weapon is back:
      // a cooldown for the four that shoot, and the active window plus the
      // cooldown for the Barrier and the craft for the Balloon Animal.
      const cooling = result.samples.filter((sample) => !sample.canFire);
      expect(cooling.length, "the weapon was unavailable for a while").toBeGreaterThan(5);
      for (const sample of cooling) expect(sample.ready, `frame ${sample.frame}`).toBe("0");

      // And it flips on exactly the frame the weapon can fire again.
      const back = result.samples.find((sample) => sample.canFire);
      expect(back, "the weapon came back").toBeTruthy();
      expect(back?.ready, "the attribute flipped on that frame").toBe("1");
      // 40% and full, once the transition has settled.
      expect(result.readyOpacity).toBe("1");
    });
  }

  for (const entry of PICKUPS) {
    test(`follows the ${entry.weapon} while it holds the weapon slot`, async ({ page }) => {
      test.setTimeout(60_000);
      // A Monk, so that the weapon on the icon is unmistakably the pickup's:
      // a Ray Gun and a Crossbow displace the faction weapon (4.5.5, 4.5.6),
      // and the Barrier is the one weapon that is nothing like them.
      await open(page, 3);
      await growColumn(page, 120);

      const result = await watchReadiness(page, 3, entry.pickup);

      expect(result.shown).toBe("on");
      expect(result.fired, `the ${entry.weapon} fired`).toBeGreaterThan(0);
      const cooling = result.samples.filter((sample) => !sample.canFire);
      for (const sample of cooling) expect(sample.ready, `frame ${sample.frame}`).toBe("0");
      const back = result.samples.find((sample) => sample.canFire);
      expect(back?.ready).toBe("1");
      expect(result.readyOpacity).toBe("1");
    });
  }

  test("shows nothing at all for a run with no faction", async ({ page }) => {
    // The control. Faction 0 carries no weapon, so there is nothing the fire
    // button would use and nothing to draw - and the control keeps its star.
    await open(page, 0);
    await growColumn(page, 60);
    const result = await watchReadiness(page, 0);
    expect(result.shown).toBe("off");
    expect(result.displayed).toBe("none");
    expect(result.samples.every((sample) => !sample.canFire)).toBe(true);
  });

  test("sits over the fire control with the on-screen controls, and never over the world", async ({
    page,
  }) => {
    await open(page, 1);
    await growColumn(page, 60);
    await watchReadiness(page, 1);

    // Keyboard play: in the band below the world, which `KEYBOARD_RESERVE`
    // keeps clear for it.
    const keys = await page.evaluate(() => {
      const icon = document.querySelector("#weapon-ready") as HTMLElement;
      const view = document.querySelector("#view") as HTMLElement;
      const box = icon.getBoundingClientRect();
      return {
        icon: box,
        view: view.getBoundingClientRect(),
        iconCentre: (box.left + box.right) / 2,
        viewportCentre: window.innerWidth / 2,
      };
    });
    expect(keys.icon.top).toBeGreaterThanOrEqual(keys.view.bottom - 1);
    // And centred on the viewport, which is where the world is centred too.
    expect(Math.abs(keys.iconCentre - keys.viewportCentre)).toBeLessThan(2);

    // Touch play: inside the centre fire control.
    const touch = await page.evaluate(() => {
      document.body.dataset.controls = "on";
      // A touch, which is what a device with these controls has: a page that has
      // only ever seen a mouse hides them (the desktop panels brief, item 5).
      window.dispatchEvent(new Event("touchstart"));
      window.dispatchEvent(new Event("resize"));
      const icon = document.querySelector("#weapon-ready") as HTMLElement;
      const fire = document.querySelector("#fire") as HTMLElement;
      const view = document.querySelector("#view") as HTMLElement;
      return {
        icon: icon.getBoundingClientRect(),
        fire: fire.getBoundingClientRect(),
        view: view.getBoundingClientRect(),
      };
    });
    expect(touch.icon.left).toBeGreaterThanOrEqual(touch.fire.left - 1);
    expect(touch.icon.right).toBeLessThanOrEqual(touch.fire.right + 1);
    expect(touch.icon.top).toBeGreaterThanOrEqual(touch.fire.top - 1);
    expect(touch.icon.bottom).toBeLessThanOrEqual(touch.fire.bottom + 1);
    // Still clear of the world.
    expect(touch.icon.top).toBeGreaterThanOrEqual(touch.view.bottom - 1);
  });

  test("is screenshotted ready and on cooldown", async ({ page }, testInfo) => {
    test.setTimeout(60_000);
    await open(page, 2); // the Flintlock: 180 frames of cooldown to be caught in
    await growColumn(page, 120);
    await page.evaluate(() => {
      document.body.dataset.controls = "on";
      // A touch, which is what a device with these controls has: a page that has
      // only ever seen a mouse hides them (the desktop panels brief, item 5).
      window.dispatchEvent(new Event("touchstart"));
      window.dispatchEvent(new Event("resize"));
    });

    // Ready: nothing has been fired yet, so the weapon is up.
    await page.waitForFunction(
      () => (document.querySelector("#weapon-ready") as HTMLElement).dataset.ready === "1",
      undefined,
      { timeout: 10_000 },
    );
    await testInfo.attach("weapon-ready-full-opacity", {
      body: await page.locator("#fire").screenshot(),
      contentType: "image/png",
    });

    // On cooldown: one press, and the icon drops to 40%.
    await page.evaluate(() => {
      const { game, input } = (window as never as { __cosmicJump: Handle }).__cosmicJump;
      input.fire.press("test");
      for (let i = 0; i < 4; i += 1) game.simulate(1000 / 60);
      input.fire.clear();
      game.simulate(1000 / 60);
    });
    await page.waitForFunction(
      () => (document.querySelector("#weapon-ready") as HTMLElement).dataset.ready === "0",
      undefined,
      { timeout: 10_000 },
    );
    await testInfo.attach("weapon-ready-cooldown-40-percent", {
      body: await page.locator("#fire").screenshot(),
      contentType: "image/png",
    });
  });

  test.describe("with reduced motion", () => {
    test.use({ reducedMotion: "reduce" });

    test("still changes opacity, and does not pulse", async ({ page }) => {
      test.setTimeout(60_000);
      await open(page, 1);
      await growColumn(page, 120);
      const result = await watchReadiness(page, 1);
      expect(result.readyOpacity).toBe("1");
      // The pulse is an animation, and reduced motion switches it off rather
      // than shortening it: the readiness is information and the beat is
      // decoration.
      const animation = await page.evaluate(
        () => getComputedStyle(document.querySelector("#weapon-ready") as HTMLElement).animationName,
      );
      expect(animation === "none" || animation === "").toBe(true);
    });
  });
});

/**
 * A shot at an enemy on the far side of the screen (decision B).
 *
 * The acceptance criterion is "a shot is fired at an enemy near the seam and
 * reproduces the headless trace hash", and what "near the seam" means has
 * changed under decision A: no enemy stands behind a fore column any more, so
 * the nearest one to the seam is just inside the clear centre. The case that
 * used to wrap is the one worth catching - a target more than half the screen
 * away across the screen, which is **nearer the wrapped way round** - so the
 * test looks for exactly that and then compares the hashes.
 */
const climbAcrossTheSeam = (page: Page, factionId: number) =>
  page.evaluate(
    async ({ core: corePath, autopilot: autopilotPath, faction }) => {
      const core = (await import(/* @vite-ignore */ corePath)) as typeof import("../src/scene/coreForTests.js");
      const helpers = (await import(/* @vite-ignore */ autopilotPath)) as {
        autoTape: (source: unknown, maxFrames: number, factionId?: number) => Int8Array;
      };
      const { game, input, session } = (
        window as never as { __cosmicJump: Handle & { session: unknown } }
      ).__cosmicJump;

      const steer = helpers.autoTape(session, 2000, faction);
      game.arm(session, session as unknown, { factionId: faction });
      document.body.dataset.screen = "climbing";

      let hash = core.FNV_OFFSET_BASIS;
      let frame = 0;
      const fire: number[] = [];
      /**
       * Every shot fired at the auto-aim target, with how far across the
       * screen it was and where the enemy's whole body sat. `span` is what
       * decision A constrains, so recording it checks the generator from
       * inside the browser as well as naming the shots that used to wrap.
       */
      const shotsAt: {
        frame: number;
        dx: number;
        left: number;
        right: number;
      }[] = [];

      for (let guard = 0; frame < steer.length && guard < steer.length * 400; guard += 1) {
        if (game.state.outcome !== "climbing") break;
        const direction = steer[frame] as number;
        input.stack.clear();
        if (direction !== 0) input.stack.press(direction as -1 | 1);

        const target = core.findTarget(game.state as never, game.column as never) as
          | { index: number; dx: number; dy: number }
          | null;
        const aiming = target !== null;
        if (aiming) input.fire.press("test");
        else input.fire.clear();

        const shotsBefore = game.state.shots;
        const before = game.state.frame;
        game.simulate(1000 / 60);
        if (game.state.frame === before) {
          await new Promise((resolve) => {
            setTimeout(resolve, 2);
          });
          continue;
        }
        if (target !== null && game.state.shots > shotsBefore) {
          const row = game.column.rowAt(target.index);
          const enemy = row.enemy as { type: number; side: number } | null;
          const span =
            enemy === null
              ? { left: 0, right: 0 }
              : core.enemySpan(row.x, enemy.type as never, enemy.side);
          shotsAt.push({
            frame: game.state.frame,
            dx: target.dx,
            left: span.left,
            right: span.right,
          });
        }
        hash = core.foldFrame(hash, game.state as never);
        fire.push(aiming ? 1 : 0);
        frame += 1;
        if (frame % 24 === 0) await new Promise((r) => requestAnimationFrame(r));
      }

      await new Promise((r) => requestAnimationFrame(r));

      const headless = core.runTape(
        session as never,
        steer.subarray(0, frame),
        Int8Array.from(fire),
        faction,
      );
      return {
        attached: hash >>> 0,
        frames: frame,
        shots: game.state.shots,
        damage: game.state.damageDealt,
        shotsAt,
        clear: { from: core.FORE_CLEAR, to: core.CLEAR_RIGHT },
        headless: { hash: headless.traceHash, frames: headless.frames, shots: headless.shots },
      };
    },
    { core: "/src/scene/coreForTests.ts", autopilot: autopilotModule, faction: factionId },
  );

test.describe("a shot that would have wrapped", () => {
  test("crosses the screen instead, and reproduces the headless trace hash", async ({ page }) => {
    test.setTimeout(90_000);
    // Ninja Stars, at one shot every 20 frames, so the climb gets many
    // chances to be shooting while its target is across the screen.
    await open(page, 1, 300);
    await growColumn(page, 160);

    const result = await climbAcrossTheSeam(page, 1);

    expect(result.frames, "the climb should have run").toBeGreaterThan(60);
    expect(result.shots, "it should have fired").toBeGreaterThan(0);
    expect(result.shotsAt.length, "shots aimed at something").toBeGreaterThan(5);

    // **A shot at an enemy as near the seam as one can now be.** Decision A
    // keeps every body, glove and tentacle inside the clear centre, so the
    // closest an enemy gets to the seam is the inside edge of a fore column:
    // at least one of these shots is at an enemy within 20 px of one.
    const nearTheSeam = result.shotsAt.filter(
      (shot) =>
        shot.left <= result.clear.from + 20 || shot.right >= result.clear.to - 20,
    );
    expect(nearTheSeam.length, "a shot at an enemy beside a fore column").toBeGreaterThan(0);

    // **And at least one the wrapped way would have been nearer**, which is
    // the shot v1.5 sent off one edge of the screen and in at the other: more
    // than half the screen away across it.
    const wouldHaveWrapped = result.shotsAt.filter((shot) => Math.abs(shot.dx) > 180);
    expect(
      wouldHaveWrapped.length,
      "a shot at a target that was nearer the wrapped way round",
    ).toBeGreaterThan(0);

    // Every enemy shot at is inside the clear centre, which is decision A
    // checked in a real generated column from inside the browser.
    for (const shot of result.shotsAt) {
      expect(shot.left, `frame ${shot.frame}`).toBeGreaterThanOrEqual(result.clear.from);
      expect(shot.right, `frame ${shot.frame}`).toBeLessThanOrEqual(result.clear.to);
    }

    // And the whole point: the browser agrees with Node about every frame.
    expect(result.attached).toBe(result.headless.hash);
    expect(result.headless.frames).toBe(result.frames);
    expect(result.headless.shots).toBe(result.shots);
  });
});
