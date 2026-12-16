import { type Page, expect, test } from "@playwright/test";
import { installServer } from "./server.js";

/**
 * The two expandable tabs in the bottom right (prompt G1, milestone 2).
 *
 * The panels themselves are checked by eye against the design, in
 * `panels-shots.spec.ts`. What is checked here is everything about them that
 * has a right answer:
 *
 * - **one open at a time**, and `aria-expanded` saying which;
 * - **three ways to close**: the tab again, the ×, and Escape - and focus
 *   coming back to the tab that opened it, because a player who opened a
 *   panel from the keyboard has nowhere to be after it closes;
 * - **Space still fires.** A focused button activates on Space, and the fire
 *   key is Space: a player who opens the guide with the mouse and then climbs
 *   must not find that firing opens the guide. `input.ts` calls
 *   `preventDefault()` on it at the window, and this is the test that says so;
 * - **where the tabs are shown.** On a phone they are not drawn during a
 *   climb at all - the climb is the whole screen there - and they are drawn
 *   on the three screens around it.
 */

interface Handle {
  startRun: () => Promise<void>;
  game: { begin: () => void; currentPhase: string };
}

const ready = async (page: Page, path = "/play"): Promise<void> => {
  await installServer(page);
  await page.goto(path);
  await page.waitForFunction(() =>
    Boolean((window as never as { __cosmicJump?: unknown }).__cosmicJump),
  );
};

const climbing = async (page: Page): Promise<void> => {
  await page.evaluate(async () => {
    await (window as never as { __cosmicJump: Handle }).__cosmicJump.startRun();
  });
  await page.waitForFunction(
    () => (window as never as { __cosmicJump: Handle }).__cosmicJump.game.currentPhase === "ready",
  );
  await page.evaluate(() => {
    (window as never as { __cosmicJump: Handle }).__cosmicJump.game.begin();
  });
  await page.waitForFunction(() => document.body.dataset.screen === "climbing");
};

const DESKTOP = { width: 1920, height: 1080 };
const PHONE = { width: 390, height: 844 };

/** A phone has no hovering pointer; the suite's browser does, so it is touched. */
const asPhone = async (page: Page): Promise<void> => {
  await page.setViewportSize(PHONE);
  await page.evaluate(() => {
    window.dispatchEvent(new Event("touchstart"));
  });
};

const tabs = (page: Page) => ({
  kit: page.locator("#guide-kit-tab"),
  rules: page.locator("#guide-rules-tab"),
  kitPanel: page.locator("#guide-kit"),
  rulesPanel: page.locator("#guide-rules"),
});

test.describe("the guide tabs", () => {
  test("open and close on the tab, one at a time", async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await ready(page);
    await climbing(page);
    const { kit, rules, kitPanel, rulesPanel } = tabs(page);

    await expect(kit).toHaveAttribute("aria-expanded", "false");
    await expect(kitPanel).toBeHidden();

    await kit.click();
    await expect(kitPanel).toBeVisible();
    await expect(kit).toHaveAttribute("aria-expanded", "true");

    // The other tab closes this one as it opens its own.
    await rules.click();
    await expect(kitPanel).toBeHidden();
    await expect(rulesPanel).toBeVisible();
    await expect(kit).toHaveAttribute("aria-expanded", "false");
    await expect(rules).toHaveAttribute("aria-expanded", "true");

    // And its own tab shuts it again.
    await rules.click();
    await expect(rulesPanel).toBeHidden();
    await expect(rules).toHaveAttribute("aria-expanded", "false");
  });

  test("close on the × and on Escape, and hand focus back to the tab", async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await ready(page);
    await climbing(page);
    const { kit, rules, kitPanel, rulesPanel } = tabs(page);

    await kit.click();
    await page.locator("#guide-kit-close").click();
    await expect(kitPanel).toBeHidden();
    await expect(kit).toHaveAttribute("aria-expanded", "false");
    await expect(kit).toBeFocused();

    // **Escape from outside the panel**, which is where a player's focus is:
    // WebKit does not focus a button when it is clicked, so after a mouse
    // click focus is still on the body. Pressing the key inside the panel is
    // the easy case and it was hiding a bug that only showed on the live site.
    await rules.click();
    await page.locator("body").press("Escape");
    await expect(rulesPanel).toBeHidden();
    await expect(rules).toHaveAttribute("aria-expanded", "false");
    await expect(rules).toBeFocused();
  });

  /**
   * **The one that would have bitten.** Space is the fire key and a focused
   * button activates on Space, so without `preventDefault` a player who had
   * opened the guide with the mouse would reopen it every time they fired.
   */
  test("leave Space and the up arrow firing, and never toggle on them", async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await ready(page);
    await climbing(page);
    const { kit, kitPanel } = tabs(page);

    // Opened and closed with the mouse, and then focused: Chromium focuses a
    // button when it is clicked and WebKit does not, so the state this test is
    // about is reached the one way both browsers agree on - which is also the
    // state a player is in after tabbing to it.
    await kit.click();
    await kit.click();
    await kit.focus();
    await expect(kit).toBeFocused();
    await expect(kitPanel).toBeHidden();

    for (const key of ["Space", "ArrowUp"]) {
      await page.keyboard.down(key);
      await expect(kitPanel, `${key} does not open the guide`).toBeHidden();
      await expect(page.locator("#fire"), `${key} still fires`).toHaveAttribute("data-held", "true");
      await page.keyboard.up(key);
    }

    // Enter is what activates a tab from the keyboard, and it still does.
    await page.keyboard.press("Enter");
    await expect(kitPanel).toBeVisible();
  });

  test("are not drawn over a climb on a phone, and are there around it", async ({ page }) => {
    await ready(page);
    await asPhone(page);
    const { kit } = tabs(page);

    // The start screen, on every device.
    await expect(kit).toBeVisible();

    await climbing(page);
    await expect(kit, "nothing out here during a climb at this width").toBeHidden();

    // The result screen, which is where a player reads it.
    await page.evaluate(() => {
      document.body.dataset.screen = "result";
    });
    await expect(kit).toBeVisible();

    await page.evaluate(() => {
      document.body.dataset.screen = "ready";
    });
    await expect(kit, "and the tap-to-begin screen").toBeVisible();
  });

  test("open as a sheet on a phone without the page scrolling", async ({ page }) => {
    await ready(page);
    await asPhone(page);
    const { kit, kitPanel } = tabs(page);

    await kit.click();
    await expect(kitPanel).toBeVisible();
    const box = await kitPanel.boundingBox();
    expect(box, "the sheet is on screen").not.toBeNull();
    if (box !== null) {
      expect(box.y, "its top is on the page").toBeGreaterThanOrEqual(0);
      expect(box.y + box.height).toBeLessThanOrEqual(PHONE.height);
    }
    // The panel scrolls inside itself; the document does not scroll at all.
    expect(
      await page.evaluate(() => document.scrollingElement?.scrollHeight ?? 0),
    ).toBeLessThanOrEqual(PHONE.height);
  });

  test("close when the screen changes under them", async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await ready(page);
    const { kit, kitPanel } = tabs(page);

    await kit.click();
    await expect(kitPanel).toBeVisible();
    await climbing(page);
    await expect(kitPanel).toBeHidden();
    await expect(kit).toHaveAttribute("aria-expanded", "false");
  });

  test("say what each pickup does, in the words the simulation supports", async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await ready(page);
    await climbing(page);
    await page.locator("#guide-kit-tab").click();

    const kit = page.locator("#guide-kit");
    // Every pickup the game has, whichever climb is being played: showing only
    // the ones this climb can place would need the band table (4.2.2).
    for (const name of ["Spring Shoes", "Bubble", "Halo", "Rocket", "Ray Gun", "Crossbow", "Tiny Witch"]) {
      await expect(kit).toContainText(name);
    }
    // The durations, as the core's constants give them.
    for (const chip of ["8 bounces", "30 s", "1 save", "about 4 s", "15 s", "60 s"]) {
      await expect(kit.locator(".kit-chip", { hasText: chip }).first()).toBeVisible();
    }
    // And the climber's own weapon at the head of it.
    await expect(kit.locator(".kit-row").first()).toContainText("yours");
  });

  test("say nothing about how high the climb goes", async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await ready(page);
    await climbing(page);
    await page.locator("#guide-kit-tab").click();
    await page.locator("#guide-rules-tab").click();

    const words = (await page.locator("#guide").innerText()).toLowerCase();
    // Not the summit, not a band, and not the badge that is earned at the top
    // (amendment 8 §8.7). "Nobody is saying" is the whole of the answer.
    for (const secret of ["summit", "band", "metre", " m ", "summit badge"]) {
      expect(words, `the guide does not say "${secret}"`).not.toContain(secret);
    }
  });

  test("dress Yeti Jump's kit in Yeti Jump's words", async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await ready(page, "/yeti/play");
    await climbing(page);

    await expect(page.locator("#guide-kit-tab")).toContainText("Field kit");
    await page.locator("#guide-kit-tab").click();
    await expect(page.locator("#guide-kit-title")).toHaveText("Field kit");
    // Lofi's own snowball leads it, and it is a weapon rather than a pickup.
    await expect(page.locator("#guide-kit .kit-row").first()).toContainText("Snowball");

    await page.locator("#guide-rules-tab").click();
    const rules = page.locator("#guide-rules");
    await expect(rules).toContainText("Sui wallet");
    await expect(rules).toContainText("Yeti Climber");
    // The Rising Flame is the Cinder climb's, and there is no Cinder climb here.
    await expect(rules).not.toContainText("Rising Flame");
  });

  test("name the Rising Flame in Cosmic Jump, where a climb has one", async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await ready(page);
    await climbing(page);
    await page.locator("#guide-rules-tab").click();

    const rules = page.locator("#guide-rules");
    await expect(rules).toContainText("Rising Flame");
    // And nothing about a wallet, which Cosmic Jump does not require.
    await expect(rules).not.toContainText("Yeti Climber");
  });

  test("draw the controls from the real bindings", async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await ready(page);
    await climbing(page);
    await page.locator("#guide-rules-tab").click();

    expect(await page.locator("#guide-rules .cap").allTextContents()).toEqual([
      "←",
      "→",
      "A",
      "D",
      "Space",
      "↑",
    ]);
  });
});
