import { expect, test, type Page } from "@playwright/test";
import { installServer } from "./server.js";

/**
 * Spec tests 10 and 11. The two input sources must not drift apart, and key
 * auto-repeat must be invisible to the simulation.
 *
 * The simulation is driven a step at a time from the test rather than by the
 * animation frame loop, so the frame an input lands on is fixed. Input itself
 * is delivered through real keyboard and pointer events, so the whole path,
 * including pointer capture, is exercised.
 */

const STEP_MS = 1000 / 60;

type Control = "left" | "right" | "fire";

type Move = { press: Control } | { release: Control } | { steps: number };

/**
 * The same logical sequence, delivered two different ways.
 *
 * Phase 3B put fire through it as well, and fire **overlaps** the steering
 * rather than taking turns with it, because the two are independent: a tape
 * where fire was only ever held while the climber stood still would pass
 * while the two sources disagreed about every frame that did both at once.
 */
const SEQUENCE: Move[] = [
  { steps: 4 },
  { press: "left" },
  { steps: 12 },
  { press: "fire" }, // fire while already steering
  { steps: 5 },
  { press: "right" }, // roll onto the other direction without releasing
  { steps: 7 },
  { release: "right" },
  { steps: 5 },
  { release: "left" },
  { steps: 4 },
  { release: "fire" },
  { steps: 5 },
  { press: "right" },
  { steps: 8 },
  { press: "fire" }, // a second burst, so one press is not the whole test
  { steps: 12 },
  { release: "right" },
  { release: "fire" },
  { steps: 6 },
];

const arm = async (page: Page): Promise<void> => {
  // The column comes from a run opened against the fake verifier: there is no
  // offline play any more (amendment 4.1.1).
  await installServer(page);
  await page.goto("/play");
  await page.waitForFunction(() => Boolean((window as never as { __cosmicJump?: unknown }).__cosmicJump));
  await page.evaluate(async () => {
    const cosmicJump = (window as never as { __cosmicJump: { startRun: () => Promise<void> } }).__cosmicJump;
    await cosmicJump.startRun();
    // Leave the phase at "ready" so the frame loop never simulates: the test
    // owns the clock. Showing the climbing screen only gets the ready panel out
    // of the way of the on-screen controls.
    document.body.dataset.screen = "climbing";
    document.body.dataset.controls = "on";
    // A touch, which is what a device with these controls has: a page that has
    // only ever seen a mouse hides them (the desktop panels brief, item 5).
    window.dispatchEvent(new Event("touchstart"));
  });
  await page.waitForFunction(
    () =>
      (window as never as { __cosmicJump: { game: { currentPhase: string } } }).__cosmicJump.game
        .currentPhase === "ready",
  );
};

/**
 * Advances exactly `count` simulated frames.
 *
 * A frame the column cannot supply does not happen at all: no frame advances
 * and no input is recorded (amendment 4.1.9). So this counts frames that
 * actually ran and gives the pending chunk request a moment to land when one
 * does not, which keeps the mapping from step to frame exact even though the
 * column now arrives over the network.
 */
const stepTimes = (page: Page, count: number): Promise<void> =>
  page.evaluate(
    async ({ n, ms }) => {
      const { game } = (
        window as never as {
          __cosmicJump: { game: { simulate: (d: number) => void; tape: number[] } };
        }
      ).__cosmicJump;
      let ran = 0;
      for (let guard = 0; ran < n && guard < n * 400; guard += 1) {
        const before = game.tape.length;
        game.simulate(ms);
        if (game.tape.length > before) {
          ran += 1;
          continue;
        }
        await new Promise((resolve) => {
          setTimeout(resolve, 2);
        });
      }
      if (ran < n) throw new Error(`only ${ran} of ${n} frames ran`);
    },
    { n: count, ms: STEP_MS },
  );

const tapeOf = (page: Page): Promise<number[]> =>
  page.evaluate(() => [
    ...(window as never as { __cosmicJump: { game: { tape: number[] } } }).__cosmicJump.game.tape,
  ]);

/** The fire track the run has recorded so far (tape v2, Phase 3B). */
const fireTapeOf = (page: Page): Promise<number[]> =>
  page.evaluate(() => [
    ...(window as never as { __cosmicJump: { game: { fireTape: number[] } } }).__cosmicJump.game
      .fireTape,
  ]);

/**
 * Two thumbs are two pointers. Playwright emulates a single mouse, which cannot
 * hold both controls at once, so the button path is driven with pointer events
 * carrying a distinct pointerId per side - which is what a real second thumb
 * sends. The genuine mouse path, including pointer capture, is covered
 * separately below.
 */
const CONTROL_SELECTOR: Record<Control, string> = {
  left: "#steer-left",
  right: "#steer-right",
  fire: "#fire",
};

/** A distinct pointer id per control, as a distinct thumb would send. */
const CONTROL_POINTER: Record<Control, number> = { left: 11, right: 12, fire: 13 };

const pressButton = (page: Page, side: Control, down: boolean): Promise<void> =>
  page.evaluate(
    ({ selector, pointerId, isDown }) => {
      const element = document.querySelector(selector);
      if (!element) throw new Error("control is not in the page: " + selector);
      element.dispatchEvent(
        new PointerEvent(isDown ? "pointerdown" : "pointerup", {
          pointerId,
          pointerType: "touch",
          bubbles: true,
          cancelable: true,
        }),
      );
    },
    { selector: CONTROL_SELECTOR[side], pointerId: CONTROL_POINTER[side], isDown: down },
  );

/**
 * The key each control is bound to, for the parity sequence.
 *
 * **ArrowUp rather than Space**, and the reason is about the product rather
 * than the test. Space also starts a climb from the ready screen, and these
 * tests deliberately leave the phase at "ready" so the test owns the clock -
 * a Space press would start the real frame loop and race it. ArrowUp is an
 * equally real fire binding with no second job, so the sequence uses it. The
 * Space binding is covered on its own below, where the binding lives.
 */
const CONTROL_KEY: Record<Control, string> = {
  left: "ArrowLeft",
  right: "ArrowRight",
  fire: "ArrowUp",
};

const play = async (
  page: Page,
  source: "keys" | "buttons",
): Promise<{ steer: number[]; fire: number[] }> => {
  await arm(page);
  for (const move of SEQUENCE) {
    if ("steps" in move) {
      await stepTimes(page, move.steps);
      continue;
    }
    const side = "press" in move ? move.press : move.release;
    const down = "press" in move;
    if (source === "keys") {
      const key = CONTROL_KEY[side];
      if (down) await page.keyboard.down(key);
      else await page.keyboard.up(key);
    } else {
      await pressButton(page, side, down);
    }
  }
  return { steer: await tapeOf(page), fire: await fireTapeOf(page) };
};

test.describe("input sources", () => {
  test("keyboard and on-screen buttons record byte-identical tapes", async ({ page }) => {
    const fromKeys = await play(page, "keys");
    const fromButtons = await play(page, "buttons");

    expect(fromButtons.steer).toEqual(fromKeys.steer);
    // Both tracks, because tape v2 has two: a client that recorded the right
    // steering against the wrong firing would still fail to replay.
    expect(fromKeys.fire.length).toBe(fromKeys.steer.length);
    expect(fromButtons.fire).toEqual(fromKeys.fire);

    // And the sequence really did use all of it, so this is not two tapes of
    // zeroes agreeing with each other.
    expect(new Set(fromKeys.steer)).toEqual(new Set([-1, 0, 1]));
    expect(new Set(fromKeys.fire)).toEqual(new Set([0, 1]));
    // Fire overlapped steering rather than taking turns with it.
    const overlapped = fromKeys.fire.filter(
      (held, frame) => held === 1 && fromKeys.steer[frame] !== 0,
    );
    expect(overlapped.length).toBeGreaterThan(5);
  });

  test("ArrowUp fires for exactly the frames it is held", async ({ page }) => {
    await arm(page);
    await stepTimes(page, 3);
    await page.keyboard.down("ArrowUp");
    await stepTimes(page, 6);
    await page.keyboard.up("ArrowUp");
    await stepTimes(page, 4);
    const fire = await fireTapeOf(page);
    expect(fire).toEqual([0, 0, 0, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0]);
  });

  test("Space starts a climb, is not the first shot, and fires on the next press", async ({
    page,
  }) => {
    // Space does both jobs (amendment 4.7.2), and the order matters. Taking
    // the starting press as a shot would spend a Flintlock's three-second
    // cooldown on frame 0, on a press the player meant as "begin" - so the
    // climb consumes it, and the player fires by pressing again.
    await installServer(page);
    await page.goto("/play");
    await page.waitForFunction(() =>
      Boolean((window as never as { __cosmicJump?: unknown }).__cosmicJump),
    );
    await page.evaluate(async () => {
      await (window as never as { __cosmicJump: { startRun: () => Promise<void> } }).__cosmicJump
        .startRun();
    });
    await page.waitForFunction(
      () =>
        (window as never as { __cosmicJump: { game: { currentPhase: string } } }).__cosmicJump.game
          .currentPhase === "ready",
    );

    const look = (): Promise<{ phase: string; firing: boolean }> =>
      page.evaluate(() => {
        const { game, input } = (
          window as never as {
            __cosmicJump: { game: { currentPhase: string }; input: { fire: { held: boolean } } };
          }
        ).__cosmicJump;
        return { phase: game.currentPhase, firing: input.fire.held };
      });

    // Held down, not tapped: the press is consumed even while the key is
    // still physically down, or a player who held Space to start would be
    // firing from frame 0 regardless.
    await page.keyboard.down("Space");
    const started = await look();
    expect(started.phase, "Space still starts the climb").toBe("climbing");
    expect(started.firing, "and is not also a shot").toBe(false);

    // Releasing and pressing again is a fire press, and Space is a real
    // binding rather than only a start key.
    await page.keyboard.up("Space");
    await page.keyboard.down("Space");
    expect((await look()).firing, "the next press fires").toBe(true);
    await page.keyboard.up("Space");
    expect((await look()).firing, "and releasing lets go").toBe(false);
  });

  test("a held fire key is immune to auto-repeat", async ({ page }) => {
    // The same guarantee steering has, and it matters more here: FIRE_REACTION
    // counts presses, so auto-repeat read as thirty presses a second would
    // play wrongly AND flag the player for it.
    await arm(page);
    await page.keyboard.down("ArrowUp");
    await page.evaluate(() => {
      for (let i = 0; i < 30; i += 1) {
        window.dispatchEvent(new KeyboardEvent("keydown", { code: "ArrowUp", repeat: true }));
      }
    });
    await stepTimes(page, 10);
    await page.keyboard.up("ArrowUp");
    await stepTimes(page, 4);
    const fire = await fireTapeOf(page);
    expect(fire).toEqual([1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0]);
  });

  test("fire is let go when the window loses focus", async ({ page }) => {
    // A key held while the player alt-tabs must not stay stuck down, which is
    // the same thing releaseAll already does for steering.
    await arm(page);
    await page.keyboard.down("ArrowUp");
    await stepTimes(page, 3);
    const held = (): Promise<boolean> =>
      page.evaluate(
        () =>
          (window as never as { __cosmicJump: { input: { fire: { held: boolean } } } }).__cosmicJump
            .input.fire.held,
      );
    expect(await held()).toBe(true);

    await page.evaluate(() => {
      window.dispatchEvent(new Event("blur"));
    });
    expect(await held()).toBe(false);
    await page.keyboard.up("ArrowUp");
  });

  test("a held key is immune to auto-repeat", async ({ page }) => {
    await arm(page);
    await page.keyboard.down("ArrowLeft");
    // Auto-repeat, as the platform would deliver it.
    await page.evaluate(() => {
      for (let i = 0; i < 30; i += 1) {
        window.dispatchEvent(new KeyboardEvent("keydown", { code: "ArrowLeft", repeat: true }));
      }
    });
    await stepTimes(page, 20);
    await page.keyboard.up("ArrowLeft");
    await stepTimes(page, 5);
    const repeated = await tapeOf(page);

    await arm(page);
    await page.keyboard.down("ArrowLeft");
    await stepTimes(page, 20);
    await page.keyboard.up("ArrowLeft");
    await stepTimes(page, 5);
    const single = await tapeOf(page);

    expect(repeated).toEqual(single);
    expect(single.slice(0, 20)).toEqual(new Array(20).fill(-1));
  });

  test("the A and D aliases steer the same way as the arrows", async ({ page }) => {
    await arm(page);
    await page.keyboard.down("KeyA");
    await stepTimes(page, 10);
    await page.keyboard.up("KeyA");
    const aliased = await tapeOf(page);

    await arm(page);
    await page.keyboard.down("ArrowLeft");
    await stepTimes(page, 10);
    await page.keyboard.up("ArrowLeft");
    expect(aliased).toEqual(await tapeOf(page));
  });

  test("a real mouse press on a control steers and releases", async ({ page }) => {
    await arm(page);
    const button = page.locator("#steer-right");
    const box = await button.boundingBox();
    if (!box) throw new Error("the right control is not visible");

    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await expect(button).toHaveAttribute("data-held", "true");
    await stepTimes(page, 8);
    await page.mouse.up();
    await expect(button).not.toHaveAttribute("data-held", "true");
    await stepTimes(page, 4);

    expect(await tapeOf(page)).toEqual([...new Array(8).fill(1), 0, 0, 0, 0]);
  });

  test("two thumbs on two controls are independent", async ({ page }) => {
    await arm(page);
    const left = page.locator("#steer-left");
    const right = page.locator("#steer-right");

    await pressButton(page, "left", true);
    await stepTimes(page, 3);
    await pressButton(page, "right", true); // second thumb, second pointer id
    await stepTimes(page, 3);
    await expect(left).toHaveAttribute("data-held", "true");
    await expect(right).toHaveAttribute("data-held", "true");

    await pressButton(page, "right", false);
    await stepTimes(page, 3);
    // Releasing the newer thumb falls back to the one still held.
    await expect(left).toHaveAttribute("data-held", "true");
    await expect(right).not.toHaveAttribute("data-held", "true");
    await pressButton(page, "left", false);
    await stepTimes(page, 3);

    expect(await tapeOf(page)).toEqual([-1, -1, -1, 1, 1, 1, -1, -1, -1, 0, 0, 0]);
  });

  test("losing focus mid-hold releases the key", async ({ page }) => {
    await arm(page);
    await page.keyboard.down("ArrowRight");
    await stepTimes(page, 5);
    await page.evaluate(() => window.dispatchEvent(new Event("blur")));
    await stepTimes(page, 5);
    const tape = await tapeOf(page);
    expect(tape.slice(0, 5)).toEqual([1, 1, 1, 1, 1]);
    expect(tape.slice(5)).toEqual([0, 0, 0, 0, 0]);
  });
});
