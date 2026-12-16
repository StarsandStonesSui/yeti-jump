import { type Page, expect, test } from "@playwright/test";
import { SUBMITTED_RUN_ID, installServer } from "./server.js";

/**
 * The private play-test (Phase 3H, decisions D, F, G and H): the invite code
 * asked for once per device, the nickname editor, and the feedback box after
 * a run.
 *
 * This is milestone 2's browser acceptance criterion. Everything here is
 * driven through the screen rather than through the debug handle, because
 * what is being tested is whether a friend with a link and a code can get in
 * and be heard.
 */

const CODE = "climb-together-2026";

interface Handle {
  startRun: () => Promise<void>;
  game: { begin: () => void; currentPhase: string; state: { nextRow: number } };
  session: { runId: string } | null;
}

const loaded = (page: Page): Promise<unknown> =>
  page.waitForFunction(() => Boolean((window as never as { __cosmicJump?: unknown }).__cosmicJump));

/** Play a real climb to its end, so the result screen has something on it. */
const finishAClimb = async (page: Page): Promise<void> => {
  await page.evaluate(async () => {
    await (window as never as { __cosmicJump: Handle }).__cosmicJump.startRun();
  });
  await page.waitForFunction(
    () => (window as never as { __cosmicJump: Handle }).__cosmicJump.game.currentPhase === "ready",
  );
  await page.evaluate(() => {
    const { game } = (window as never as { __cosmicJump: Handle }).__cosmicJump;
    // Past every row there will ever be: nothing to land on, so the climb is
    // a short fall and the result screen arrives.
    game.state.nextRow = 100_000;
    game.begin();
  });
  await expect(page.locator("#result")).toBeVisible({ timeout: 20_000 });
};

test.describe("the invite code", () => {
  test("is asked for once, then remembered", async ({ page }) => {
    await installServer(page, { invite: CODE });
    await page.goto("/play");
    await loaded(page);

    // Nothing of the game until the code is right: the server would refuse
    // every request behind it anyway.
    await expect(page.locator("#invite")).toBeVisible();
    await expect(page.locator("#attract")).toBeHidden();

    await page.locator("#invite-code").fill("not-the-code");
    await page.locator("#invite-go").click();
    await expect(page.locator("#invite-status")).toContainText("not right");
    await expect(page.locator("#invite")).toBeVisible();
    // A code that was refused is not remembered, so there is nothing to clear.
    expect(await page.evaluate(() => localStorage.getItem("cosmic-jump:invite"))).toBeNull();

    await page.locator("#invite-code").fill(CODE);
    await page.locator("#invite-go").click();
    await expect(page.locator("#invite")).toBeHidden();
    await expect(page.locator("#attract")).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem("cosmic-jump:invite"))).toBe(CODE);

    // Once per device: coming back does not ask again.
    await page.reload();
    await loaded(page);
    await expect(page.locator("#attract")).toBeVisible();
    await expect(page.locator("#invite")).toBeHidden();
  });

  test("is sent with every request, so a climb can be opened", async ({ page }) => {
    await installServer(page, { invite: CODE });
    await page.addInitScript(
      ([key, code]) => localStorage.setItem(key as string, code as string),
      ["cosmic-jump:invite", CODE],
    );
    await page.goto("/play");
    await loaded(page);

    await expect(page.locator("#invite")).toBeHidden();
    await page.locator("#attract-go").click();
    await expect(page.locator("#ready")).toBeVisible();
  });

  test("is asked for again if the owner changes it", async ({ page }) => {
    await installServer(page, { invite: CODE });
    await page.addInitScript(
      ([key, code]) => localStorage.setItem(key as string, code as string),
      ["cosmic-jump:invite", "the-old-code"],
    );
    await page.goto("/play");
    await loaded(page);

    await expect(page.locator("#invite")).toBeVisible();
    await page.locator("#invite-code").fill(CODE);
    await page.locator("#invite-go").click();
    await expect(page.locator("#attract")).toBeVisible();
  });

  test("is not asked for at all by a server that wants none", async ({ page }) => {
    // The dev server, and every other spec in this suite.
    await installServer(page);
    await page.goto("/play");
    await loaded(page);
    await expect(page.locator("#invite")).toBeHidden();
    await expect(page.locator("#attract")).toBeVisible();
  });
});

test.describe("the nickname", () => {
  test("can be edited and is remembered", async ({ page }) => {
    const log = await installServer(page);
    await page.goto("/play");
    await loaded(page);

    const field = page.locator("#nickname");
    // It starts at whatever this device is already called, which is never
    // empty: a player who changes nothing still has a name on the board.
    await expect(field).not.toHaveValue("");

    await field.fill("Pat");
    expect(await page.evaluate(() => localStorage.getItem("cosmic-jump:nickname"))).toBe("Pat");

    await finishAClimb(page);
    expect(log.submissions.at(-1)?.nickname).toBe("Pat");

    await page.reload();
    await loaded(page);
    await expect(page.locator("#nickname")).toHaveValue("Pat");
  });

  test("keeps out what the server would refuse", async ({ page }) => {
    await installServer(page);
    await page.goto("/play");
    await loaded(page);

    const field = page.locator("#nickname");
    await field.fill("Pat!!! <script>");
    // NICKNAME_PATTERN is letters, digits, spaces, hyphens and underscores.
    await expect(field).toHaveValue("Pat script");
    await expect(page.locator("#nickname-status")).toContainText("only");
    await field.fill("0123456789abcdefghij");
    await expect(field).toHaveValue("0123456789abcdef");
  });
});

test.describe("feedback after a run", () => {
  test("is offered, sent and acknowledged", async ({ page }) => {
    const log = await installServer(page);
    await page.goto("/play");
    await loaded(page);

    // Not before a run: there is no climb for it to be about.
    await expect(page.locator("#feedback")).toBeHidden();

    await finishAClimb(page);
    await expect(page.locator("#feedback")).toBeVisible();

    await page.locator("#feedback-text").fill("The thorns in band four are brutal.");
    await page.locator("#feedback-send").click();

    await expect(page.locator("#feedback-status")).toContainText("Thank you");
    expect(log.feedback).toHaveLength(1);
    expect(log.feedback[0]?.text).toBe("The thorns in band four are brutal.");
    // Attached to the run the server stored, not to the opened run id.
    expect(log.feedback[0]?.runId).toBe(SUBMITTED_RUN_ID);
  });

  test("says so rather than sending nothing", async ({ page }) => {
    await installServer(page);
    await page.goto("/play");
    await loaded(page);
    await finishAClimb(page);

    await page.locator("#feedback-send").click();
    await expect(page.locator("#feedback-status")).toContainText("Write something");
  });

  test("starts empty again on the next climb", async ({ page }) => {
    await installServer(page);
    await page.goto("/play");
    await loaded(page);

    await finishAClimb(page);
    await page.locator("#feedback-text").fill("about the first climb");
    await page.locator("#feedback-send").click();
    await expect(page.locator("#feedback-status")).toContainText("Thank you");

    await finishAClimb(page);
    await expect(page.locator("#feedback-text")).toHaveValue("");
    await expect(page.locator("#feedback-text")).toBeEnabled();
  });
});

test.describe("the network log", () => {
  test("travels with the submission", async ({ page }) => {
    // Decision J: kept on in production and stored per run, so chunk size and
    // prefetch can be set from real networks later.
    const log = await installServer(page);
    await page.goto("/play");
    await loaded(page);
    await finishAClimb(page);

    const latency = log.submissions.at(-1)?.latency;
    expect(latency).toBeDefined();
    expect(latency?.requests).toBeGreaterThanOrEqual(0);
    expect(latency?.framesWaited).toBeGreaterThanOrEqual(0);
    expect(latency?.refusals).toBe(0);
  });
});

test.describe("crash reports", () => {
  test("an uncaught error reaches the server, once", async ({ page }) => {
    const log = await installServer(page);
    await page.goto("/play");
    await loaded(page);

    await page.evaluate(() => {
      // Two of the same, and a different one: the client sends each distinct
      // message once, so a game that throws every frame does not spend the
      // player's data saying so.
      window.dispatchEvent(
        new ErrorEvent("error", { message: "TypeError: it broke", error: new Error("it broke") }),
      );
      window.dispatchEvent(
        new ErrorEvent("error", { message: "TypeError: it broke", error: new Error("it broke") }),
      );
      window.dispatchEvent(new ErrorEvent("error", { message: "RangeError: and again" }));
    });

    await expect.poll(() => log.crashes.length).toBe(2);
    expect(log.crashes[0]?.message).toContain("TypeError: it broke");
    expect(log.crashes[1]?.message).toContain("RangeError");
  });

  test("carries the run it happened on", async ({ page }) => {
    const log = await installServer(page);
    await page.goto("/play");
    await loaded(page);
    await page.evaluate(async () => {
      await (window as never as { __cosmicJump: Handle }).__cosmicJump.startRun();
    });
    await page.waitForFunction(
      () => (window as never as { __cosmicJump: Handle }).__cosmicJump.game.currentPhase === "ready",
    );

    await page.evaluate(() => {
      window.dispatchEvent(new ErrorEvent("error", { message: "broke mid-climb" }));
    });

    await expect.poll(() => log.crashes.length).toBe(1);
    const runId = await page.evaluate(
      () => (window as never as { __cosmicJump: Handle }).__cosmicJump.session?.runId,
    );
    expect(log.crashes[0]?.runId).toBe(runId);
  });
});

test.describe("add to home screen", () => {
  test("the page offers a manifest and an icon", async ({ page }) => {
    // Decision I. The manifest is what lets a phone save the game and open it
    // without browser furniture; iOS reads the touch icon instead.
    await installServer(page);
    await page.goto("/play");
    await loaded(page);

    const manifest = page.locator('link[rel="manifest"]');
    await expect(manifest).toHaveAttribute("href", "/manifest.webmanifest");
    await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveCount(1);

    const response = await page.request.get("/manifest.webmanifest");
    expect(response.ok()).toBe(true);
    const body = (await response.json()) as {
      name: string;
      display: string;
      icons: { src: string; sizes: string }[];
    };
    expect(body.name).toBe("Cosmic Jump");
    expect(body.display).toBe("fullscreen");
    expect(body.icons.length).toBeGreaterThanOrEqual(2);

    for (const icon of body.icons) {
      const file = await page.request.get(icon.src);
      expect(file.ok(), icon.src).toBe(true);
      expect(file.headers()["content-type"]).toContain("image/png");
    }
  });
});

test.describe("on a phone", () => {
  test("every control is inside the part of the screen you can see", async ({ page }) => {
    /**
     * The owner opened the published game on their phone and had nothing to
     * steer with (Phase 3H). A phone browser keeps a toolbar that slides
     * away, so "the height of the page" and "the height you can see" are two
     * numbers: the stage was sized to the first and the canvas to the
     * second, and the controls, which hang off the bottom of the stage, sat
     * in the gap between them.
     *
     * No browser here has a sliding toolbar, so this cannot reproduce that -
     * it would have passed before the fix. What it does is hold the
     * invariant the fix restores: whatever the screen, every control is
     * inside it, and inside it far enough to put a thumb on.
     */
    await installServer(page);
    await page.setViewportSize({ width: 390, height: 664 });
    await page.goto("/play");
    await loaded(page);

    // Touch play, climbing: the one arrangement in which the controls show.
    await page.evaluate(() => {
      document.body.dataset.controls = "on";
      document.body.dataset.screen = "climbing";
      window.dispatchEvent(new Event("resize"));
    });

    const placed = await page.evaluate(() => {
      const seen = ["#steer-left", "#fire", "#steer-right", "#weapon-ready"].map((selector) => {
        const element = document.querySelector(selector) as HTMLElement | null;
        if (!element) return { selector, missing: true };
        const rect = element.getBoundingClientRect();
        return {
          selector,
          missing: false,
          top: Math.round(rect.top),
          bottom: Math.round(rect.bottom),
          left: Math.round(rect.left),
          right: Math.round(rect.right),
        };
      });
      return { seen, height: window.innerHeight, width: window.innerWidth };
    });

    for (const control of placed.seen) {
      expect(control.missing, control.selector).toBe(false);
      // Fully inside the visible viewport, top and bottom.
      expect(control.bottom, `${control.selector} bottom`).toBeLessThanOrEqual(placed.height);
      expect(control.top, `${control.selector} top`).toBeGreaterThanOrEqual(0);
      expect(control.left, `${control.selector} left`).toBeGreaterThanOrEqual(0);
      expect(control.right, `${control.selector} right`).toBeLessThanOrEqual(placed.width);
    }

    // And the stage itself is the visible height, which is what makes that
    // true rather than a coincidence of this viewport.
    const stage = await page.evaluate(() => {
      const element = document.querySelector("#stage") as HTMLElement;
      return { height: Math.round(element.getBoundingClientRect().height), visible: window.innerHeight };
    });
    expect(stage.height).toBe(stage.visible);
  });
});
