import { type Page, expect, test } from "@playwright/test";
import { installServer } from "./server.js";

/**
 * Sound in a real browser (Phase 3G, decisions D and E).
 *
 * The unit tests say that each event fires its sound exactly once; what only a
 * browser can say is that **attaching sound changes nothing about the run**.
 * So the test that matters here is the trace hash: a full climb with sound on,
 * folded frame by frame in the page, against a headless replay of the same two
 * tracks. If the sound layer ever stepped the simulation, drew a random
 * number, or nudged a field to decide what to play, this is where it would
 * show.
 *
 * The rest is decision E's controls: a mute that is remembered per device, a
 * volume setting, and a button with a label - which `a11y.spec.ts` checks with
 * axe and this checks by name.
 */

const rootPath = new URL("../../..", import.meta.url).pathname;
const autopilotModule = `/@fs${rootPath}packages/core/test/autopilot.ts`;

interface Handle {
  startRun: () => Promise<void>;
  session: { pump: (chunk: number, frame: number) => void };
  game: {
    arm: (source: unknown, horizon: unknown, identity?: { factionId?: number }) => void;
    simulate: (ms: number) => void;
    begin: () => void;
    state: { outcome: string; frame: number; shots: number };
    column: { topIndex: number; currentChunk: number; ensureRow: (index: number) => boolean };
  };
  input: {
    stack: { clear: () => void; press: (d: -1 | 1) => void };
    fire: { press: (by: string) => void; clear: () => void };
  };
  sound: {
    audio: { isMuted: boolean; volume: number; ready: boolean };
    watch: { observe: (state: unknown, column: unknown, band?: number) => void };
  };
}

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

test.describe("a climb with sound on", () => {
  test("reproduces its headless trace hash, and plays something", async ({ page }) => {
    test.setTimeout(90_000);
    // Enemies on and a weapon in hand, so the climb has as much as possible
    // to make a noise about: landings, shots, hits, defeats and an ending.
    await open(page, 1, 300);
    await growColumn(page, 160);

    const result = await page.evaluate(
      async ({ core: corePath, autopilot: autopilotPath, faction }) => {
        const core = (await import(/* @vite-ignore */ corePath)) as typeof import("../src/scene/coreForTests.js");
        const helpers = (await import(/* @vite-ignore */ autopilotPath)) as {
          autoTape: (source: unknown, maxFrames: number, factionId?: number) => Int8Array;
        };
        const { game, input, session, sound } = (
          window as never as { __cosmicJump: Handle & { session: unknown } }
        ).__cosmicJump;

        // The real output, driven by the real watch, with the context never
        // unlocked: a browser test cannot tap, and every `play` is dropped
        // rather than queued until it has been. What is under test is that
        // the watch observing every frame changes none of them.
        const played: string[] = [];
        const audio = sound.audio as unknown as {
          play: (id: string) => void;
          loop: (id: string, on: boolean) => void;
        };
        const realPlay = audio.play.bind(audio);
        const realLoop = audio.loop.bind(audio);
        audio.play = (id: string): void => {
          played.push(id);
          realPlay(id);
        };
        audio.loop = (id: string, on: boolean): void => {
          played.push(`${id}:${on ? "on" : "off"}`);
          realLoop(id, on);
        };

        // Planned armed, as the golden armoury cases and the verifier's
        // harness now are: an unarmed plan dies at the first squid it cannot
        // dodge, which is three seconds of sound rather than a climb's worth.
        const steer = helpers.autoTape(session, 2400, faction);
        game.arm(session, session as unknown, { factionId: faction });
        document.body.dataset.screen = "climbing";

        let hash = core.FNV_OFFSET_BASIS;
        const fire: number[] = [];
        let frame = 0;
        for (let i = 0; i < steer.length; i += 1) {
          if (game.state.outcome !== "climbing") break;
          const direction = steer[i] as number;
          input.stack.clear();
          if (direction !== 0) input.stack.press(direction as -1 | 1);
          // Fire whenever there is something to aim at, which is what the
          // armed autopilot's own rule reduces to for a projectile weapon.
          const aiming = core.findTarget(game.state as never, game.column as never) !== null;
          if (aiming) input.fire.press("test");
          else input.fire.clear();

          const before = game.state.frame;
          game.simulate(1000 / 60);
          if (game.state.frame === before) {
            await new Promise((resolve) => {
              setTimeout(resolve, 2);
            });
            continue;
          }
          hash = core.foldFrame(hash, game.state as never);
          fire.push(aiming ? 1 : 0);
          frame += 1;
          if (frame % 24 === 0) await new Promise((r) => requestAnimationFrame(r));
        }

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
          played,
          ready: sound.audio.ready,
          headless: { hash: headless.traceHash, frames: headless.frames, shots: headless.shots },
        };
      },
      { core: "/src/scene/coreForTests.ts", autopilot: autopilotModule, faction: 1 },
    );

    expect(result.frames, "the climb should have run").toBeGreaterThan(120);
    // The whole point: every frame the sound layer watched is the frame Node
    // produced.
    expect(result.attached).toBe(result.headless.hash);
    expect(result.headless.frames).toBe(result.frames);

    // And it was not watching in silence: a climb this long lands, and a
    // landing is a sound. Nothing was heard - the context was never unlocked,
    // because a test cannot tap - which is the other half of decision E.
    expect(result.played.length, "sounds asked for").toBeGreaterThan(5);
    expect(result.played).toContain("jump");
    expect(result.ready, "no audio context without a tap").toBe(false);
    // The run ended, so its ending was asked for too.
    if (result.outcome !== "climbing") {
      expect(result.played.some((id) => id === "run_over" || id === "summit")).toBe(true);
    }
  });
});

test.describe("the sound controls (decision E)", () => {
  /**
   * Mute moved inside the volume panel (prompt M1, milestone 3).
   *
   * The speaker button opens the panel now and Mute is the first control in
   * it, so the two clicks below are where one used to be. Everything decision
   * E claimed is still claimed: it is one toggle, it is remembered per
   * device, and the button still shows a muted game at a glance - from
   * `data-muted` rather than from `aria-pressed`, because the button is an
   * expander now and a toggle's state would be a lie to a screen reader.
   */
  test("mute is remembered across a reload", async ({ page }) => {
    await open(page, 1);
    const button = page.locator("#sound");
    await expect(button).toBeVisible();
    await expect(button).toHaveAttribute("aria-expanded", "false");
    await expect(button).not.toHaveAttribute("data-muted", /.*/);

    await button.click();
    await page.locator("#volume-mute").click();
    await expect(page.locator("#volume-mute")).toHaveAttribute("aria-pressed", "true");
    await expect(button).toHaveAttribute("data-muted", "yes");

    // The reload is the test: it is remembered per device, which is what
    // `localStorage` is for here.
    await page.reload();
    await page.waitForFunction(() =>
      Boolean((window as never as { __cosmicJump?: unknown }).__cosmicJump),
    );
    await expect(page.locator("#sound")).toHaveAttribute("data-muted", "yes");
    expect(
      await page.evaluate(
        () => (window as never as { __cosmicJump: Handle }).__cosmicJump.sound.audio.isMuted,
      ),
    ).toBe(true);

    // And unmuting is remembered just as well, so the state is a setting
    // rather than a default with one sticky side.
    await page.locator("#sound").click();
    await page.locator("#volume-mute").click();
    await page.reload();
    await page.waitForFunction(() =>
      Boolean((window as never as { __cosmicJump?: unknown }).__cosmicJump),
    );
    await expect(page.locator("#sound")).not.toHaveAttribute("data-muted", /.*/);
  });

  // `#volume` is the sound effects slider since prompt M1 - it kept its name
  // so that a device which has already set one keeps it. The music level has
  // its own, and `volume.spec.ts` is where the pair of them is tested.
  test("the volume setting is remembered too", async ({ page }) => {
    await open(page, 1);
    await page.evaluate(() => {
      document.body.dataset.screen = "attract";
    });
    const slider = page.locator("#volume");
    await expect(slider).toBeVisible();
    await slider.fill("30");
    await slider.dispatchEvent("change");
    expect(
      await page.evaluate(
        () => (window as never as { __cosmicJump: Handle }).__cosmicJump.sound.audio.volume,
      ),
    ).toBeCloseTo(0.3, 5);

    await page.reload();
    await page.waitForFunction(() =>
      Boolean((window as never as { __cosmicJump?: unknown }).__cosmicJump),
    );
    expect(
      await page.evaluate(
        () => (window as never as { __cosmicJump: Handle }).__cosmicJump.sound.audio.volume,
      ),
    ).toBeCloseTo(0.3, 5);
    await expect(page.locator("#volume")).toHaveValue("30");
  });

  test("the speaker button shows on every screen the game has", async ({ page }) => {
    /**
     * Decision E named two places, because the button only muted. Prompt M1
     * gave it the volume panel, and the volume is worth changing on every
     * screen - the tap-to-begin and the result screen have the music playing
     * under them too. It is one button everywhere, so that a player who finds
     * it once has found it.
     */
    await open(page, 1);
    for (const screen of ["attract", "ready", "climbing", "result"]) {
      await page.evaluate((next) => {
        document.body.dataset.screen = next;
      }, screen);
      await expect(page.locator("#sound"), screen).toBeVisible();
    }
    // Except behind the invite gate, where there is nothing to listen to.
    await page.evaluate(() => {
      document.body.dataset.gate = "on";
    });
    await expect(page.locator("#sound")).toBeHidden();
  });

  test("the button is clear of the play area and of the controls", async ({ page }) => {
    await open(page, 1);
    await page.evaluate(() => {
      document.body.dataset.screen = "climbing";
      document.body.dataset.controls = "on";
      // A touch, which is what a device with these controls has: a page that has
      // only ever seen a mouse hides them (the desktop panels brief, item 5).
      window.dispatchEvent(new Event("touchstart"));
    });
    const button = await page.locator("#sound").boundingBox();
    const fire = await page.locator("#fire").boundingBox();
    expect(button).not.toBeNull();
    expect(fire).not.toBeNull();
    if (!button || !fire) return;
    // Nowhere near the thumb: the controls are at the bottom and this is at
    // the top right.
    expect(button.y + button.height).toBeLessThan(fire.y);
    // And big enough to hit.
    expect(button.width).toBeGreaterThanOrEqual(32);
    expect(button.height).toBeGreaterThanOrEqual(32);
  });

  test("muting stops the loop rather than leaving it under a silent master", async ({ page }) => {
    await open(page, 1);
    const stopped = await page.evaluate(() => {
      const { sound } = (window as never as { __cosmicJump: Handle }).__cosmicJump;
      const audio = sound.audio as unknown as {
        loop: (id: string, on: boolean) => void;
        setMuted: (muted: boolean) => void;
      };
      const calls: { id: string; on: boolean }[] = [];
      const real = audio.loop.bind(audio);
      audio.loop = (id: string, on: boolean): void => {
        calls.push({ id, on });
        real(id, on);
      };
      audio.setMuted(true);
      audio.setMuted(false);
      return calls;
    });
    // A Rocket's burn is the one sound that is not retriggered, so a mute has
    // to take it with it: otherwise unmuting into a Rocket that had ended
    // would bring back a sound with nothing making it.
    expect(stopped).toEqual([{ id: "rocket_burn", on: false }]);
  });
});
