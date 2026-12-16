import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { installServer } from "./server.js";

/**
 * Milestone 8 asks for a Lighthouse accessibility score of at least 95.
 * Lighthouse computes that category from axe-core, so these run the same rules
 * directly, on each screen rather than only on the one that happens to load
 * first.
 */

const audit = (page: Page) =>
  new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "best-practice"]);

const ready = async (page: Page): Promise<void> => {
  await installServer(page);
  await page.goto("/play");
  await page.waitForFunction(() => Boolean((window as never as { __cosmicJump?: unknown }).__cosmicJump));
};

/** A run, opened against the fake verifier, for the screens that need one. */
const climbing = async (page: Page): Promise<void> => {
  await page.evaluate(async () => {
    await (window as never as { __cosmicJump: { startRun: () => Promise<void> } }).__cosmicJump.startRun();
  });
  await page.waitForFunction(
    () =>
      (window as never as { __cosmicJump: { game: { currentPhase: string } } }).__cosmicJump.game
        .currentPhase === "ready",
  );
};

const show = (page: Page, screen: string, controls: "on" | "off"): Promise<void> =>
  page.evaluate(
    ({ next, controlsState }) => {
      document.body.dataset.screen = next;
      document.body.dataset.controls = controlsState;
      // A touch, which is what a device with these controls has: a page that
      // has only ever seen a mouse hides them (the desktop panels brief, item 5).
      if (controlsState === "on") window.dispatchEvent(new Event("touchstart"));
      window.dispatchEvent(new Event("resize"));
    },
    { next: screen, controlsState: controls },
  );

test.describe("accessibility", () => {
  for (const screen of ["attract", "ready", "result"]) {
    test(`the ${screen} screen has no violations`, async ({ page }) => {
      await ready(page);
      await show(page, screen, "on");
      const results = await audit(page).analyze();
      expect(results.violations.map((violation) => `${violation.id}: ${violation.help}`)).toEqual([]);
    });
  }

  test("the climbing screen has no violations", async ({ page }) => {
    await ready(page);
    await show(page, "climbing", "on");
    const results = await audit(page).analyze();
    expect(results.violations.map((violation) => `${violation.id}: ${violation.help}`)).toEqual([]);
  });

  test("a running replay has no violations", async ({ page }) => {
    await ready(page);
    await climbing(page);
    await page.evaluate(() => {
      const cosmicJump = (
        window as never as {
          __cosmicJump: {
            session: unknown;
            game: { watch: (s: unknown, t: Int8Array, h: unknown) => void };
          };
        }
      ).__cosmicJump;
      cosmicJump.game.watch(cosmicJump.session, new Int8Array(6000), cosmicJump.session);
    });
    await expect(page.locator("#replay-exit")).toBeVisible();

    const results = await audit(page).analyze();
    expect(results.violations.map((violation) => `${violation.id}: ${violation.help}`)).toEqual([]);
  });

  test("the invite screen has no violations", async ({ page }) => {
    // Phase 3H, decision D. It is the first thing a friend ever sees, and for
    // some of them it is the only screen they will see on a slow connection.
    await installServer(page, { invite: "climb-together-2026" });
    await page.goto("/play");
    await page.waitForFunction(() =>
      Boolean((window as never as { __cosmicJump?: unknown }).__cosmicJump),
    );
    await expect(page.locator("#invite")).toBeVisible();

    const results = await audit(page).analyze();
    expect(results.violations.map((violation) => `${violation.id}: ${violation.help}`)).toEqual([]);
  });

  test("the result screen with the feedback box has no violations", async ({ page }) => {
    // Phase 3H, decision F. The box is hidden until a run has been stored, so
    // the result audit above never sees it.
    await ready(page);
    await show(page, "result", "on");
    await page.evaluate(() => {
      const panel = document.querySelector<HTMLElement>("#feedback");
      if (panel) panel.hidden = false;
    });
    const results = await audit(page).analyze();
    expect(results.violations.map((violation) => `${violation.id}: ${violation.help}`)).toEqual([]);
  });

  test("the page can be zoomed", async ({ page }) => {
    await ready(page);
    const viewport = await page.getAttribute('meta[name="viewport"]', "content");
    expect(viewport).not.toContain("user-scalable=no");
    expect(viewport).not.toContain("maximum-scale");
  });

  test("every control is reachable by keyboard", async ({ page }) => {
    await ready(page);
    await show(page, "attract", "off");
    await page.keyboard.press("Tab");
    const focused = await page.evaluate(() => document.activeElement?.id ?? "");
    expect(focused).not.toBe("");
  });

  test("all three on-screen controls are named and reachable", async ({ page }) => {
    // Phase 3B added a third control. A glass circle with an icon in it has no
    // accessible name of its own, so each carries an aria-label - and the icon
    // inside is hidden, or a screen reader would read the drawing as well.
    await ready(page);
    await show(page, "climbing", "on");

    const controls = await page.evaluate(() =>
      [...document.querySelectorAll("#controls .control")].map((element) => ({
        id: element.id,
        label: element.getAttribute("aria-label") ?? "",
        type: element.getAttribute("type") ?? "",
        iconHidden: element.querySelector("svg")?.getAttribute("aria-hidden") === "true",
      })),
    );

    expect(controls.map((control) => control.id)).toEqual([
      "steer-left",
      "steer-right",
      "fire",
    ]);
    expect(controls.map((control) => control.label)).toEqual([
      "Steer left",
      "Steer right",
      "Fire",
    ]);
    // Buttons, not divs with handlers: that is what makes them reachable.
    for (const control of controls) {
      expect(control.type, control.id).toBe("button");
      expect(control.iconHidden, control.id).toBe(true);
    }

    // And each one takes focus, in the order they appear.
    const reached: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      await page.keyboard.press("Tab");
      reached.push(await page.evaluate(() => document.activeElement?.id ?? ""));
    }
    for (const control of controls) expect(reached).toContain(control.id);
  });

  test("the readiness sweep is decoration, not content", async ({ page }) => {
    // The sweep carries the cooldown, and the altitude readout stays the only
    // number on screen (spec 7.6): a reader must not announce it, and it must
    // not be focusable either.
    await ready(page);
    await show(page, "climbing", "on");
    const sweep = await page.evaluate(() => {
      const element = document.querySelector("#fire .control-sweep");
      if (!element) return null;
      return {
        hidden: element.getAttribute("aria-hidden") === "true",
        text: (element.textContent ?? "").trim(),
        focusable: element.hasAttribute("tabindex"),
      };
    });
    expect(sweep).not.toBeNull();
    expect(sweep?.hidden).toBe(true);
    expect(sweep?.text).toBe("");
    expect(sweep?.focusable).toBe(false);
  });
});

/**
 * The in-game guide (prompt G1, milestone 2).
 *
 * Its own tests say that the tabs behave; this says that what they open is
 * readable. Both panels, on a wide screen and on a phone, and both editions,
 * because the icy palette is a different set of colours against a different
 * background and contrast is the rule most likely to be broken by a theme.
 */
test.describe("the guide", () => {
  for (const [edition, path] of [
    ["Cosmic Jump", "/play"],
    ["Yeti Jump", "/yeti/play"],
  ] as const) {
    for (const size of [
      { name: "a desktop", width: 1920, height: 1080 },
      { name: "a phone", width: 390, height: 844 },
    ]) {
      test(`${edition}'s panels have no violations on ${size.name}`, async ({ page }) => {
        await page.setViewportSize({ width: size.width, height: size.height });
        await installServer(page);
        await page.goto(path);
        await page.waitForFunction(() =>
          Boolean((window as never as { __cosmicJump?: unknown }).__cosmicJump),
        );
        for (const tab of ["#guide-kit-tab", "#guide-rules-tab"]) {
          await page.locator(tab).click();
          const results = await audit(page).analyze();
          expect(
            results.violations.map((violation) => `${violation.id}: ${violation.help}`),
            `${tab} open`,
          ).toEqual([]);
        }
      });
    }
  }
});

/**
 * The volume panel (prompt M1, milestone 3, ground rule 8).
 *
 * Open, on both screens it can be opened on, at both sizes, in both editions:
 * a toggle and two ranges with visible labels, a button carrying
 * `aria-expanded` and `aria-controls`, and text at 4.5:1 or better over the
 * edition's own panel fill. Axe checks the contrast against what is actually
 * computed, which is why this is a test and not a note in a stylesheet.
 */
test.describe("the volume panel", () => {
  for (const [edition, path] of [
    ["Cosmic Jump", "/play"],
    ["Yeti Jump", "/yeti/play"],
  ] as const) {
    for (const size of [
      { name: "a desktop", width: 1440, height: 900 },
      { name: "a phone", width: 390, height: 844 },
    ]) {
      test(`${edition}'s volume panel has no violations on ${size.name}`, async ({ page }) => {
        await page.setViewportSize({ width: size.width, height: size.height });
        await installServer(page);
        await page.goto(path);
        await page.waitForFunction(() =>
          Boolean((window as never as { __cosmicJump?: unknown }).__cosmicJump),
        );
        // The start screen, and then over a climb, which is the case the
        // brief is really about: the panel is drawn over the world there.
        for (const screen of ["attract", "climbing"]) {
          await show(page, screen, "on");
          await page.locator("#sound").click();
          await expect(page.locator("#volume-panel")).toBeVisible();
          const results = await audit(page).analyze();
          expect(
            results.violations.map((violation) => `${violation.id}: ${violation.help}`),
            `${screen}, panel open`,
          ).toEqual([]);
          await page.locator("#sound").click();
        }
      });
    }
  }
});
