import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Page, type TestInfo, test } from "@playwright/test";
import { bandIdentityFor, installServer } from "./server.js";

/**
 * The volume panel, photographed (prompt M1, milestone 3).
 *
 * **Off by default**, like `panels-shots.spec.ts` and for the same reason:
 * the standing rule is that suite runs stay lean, and these assert nothing.
 * They exist so the owner can see the panel open mid-climb at the two sizes
 * the brief names, in both editions, and so the same four pictures can be
 * taken again after a change. `volume.spec.ts` is where the claims are.
 *
 *     COSMIC_JUMP_SHOTS=1 npx playwright test --config packages/client/playwright.config.ts \
 *       --project=chromium volume-shots.spec.ts
 *
 * The pictures land in `artifacts/volume/`.
 */

const SHOOTING = process.env.COSMIC_JUMP_SHOTS === "1";
const SHOTS = join(dirname(fileURLToPath(import.meta.url)), "../../../artifacts/volume");
const SCALE = 65536;
const BAND_METRES = 500;

interface Handle {
  startRun: () => Promise<void>;
  bands: { learnBand: (index: number, identity: Record<string, unknown>) => void };
  game: {
    begin: () => void;
    resnap: () => void;
    currentPhase: string;
    state: Record<string, number>;
  };
}

type Planted = { __cosmicJump: Handle };

const shoot = async (page: Page, info: TestInfo, name: string): Promise<void> => {
  const body = await page.screenshot();
  await info.attach(name, { body, contentType: "image/png" });
  mkdirSync(SHOTS, { recursive: true });
  writeFileSync(join(SHOTS, `${name}.png`), body);
};

/** Puts the climber part-way up, so the picture is of a climb in progress. */
const flyTo = async (page: Page, metres: number): Promise<void> => {
  const band = Math.floor(metres / BAND_METRES);
  await page.evaluate(
    (entries) => {
      const { bands } = (window as never as Planted).__cosmicJump;
      for (const entry of entries) bands.learnBand(entry.index, entry.identity);
    },
    [0, 1, 2, band - 1, band, band + 1]
      .filter((index) => index >= 0)
      .map((index) => ({ index, identity: bandIdentityFor(index) })),
  );
  await page.evaluate(
    ({ target, scale }) => {
      const { game } = (window as never as Planted).__cosmicJump;
      const state = game.state;
      state.origin = -(target * 10);
      state.y = -18 * scale;
      state.vy = 0;
      state.vx = 0;
      state.cameraY = state.y - 288 * scale;
      state.minY = state.y;
      game.resnap();
    },
    { target: metres, scale: SCALE },
  );
};

const climbing = async (page: Page): Promise<void> => {
  await page.evaluate(async () => {
    await (window as never as Planted).__cosmicJump.startRun();
  });
  await page.waitForFunction(
    () => (window as never as Planted).__cosmicJump.game.currentPhase === "ready",
  );
  await page.evaluate(() => {
    (window as never as Planted).__cosmicJump.game.begin();
  });
  await page.waitForFunction(() => document.body.dataset.screen === "climbing");
};

test.describe("volume panel screenshots", () => {
  test.skip(!SHOOTING, "on demand only: set COSMIC_JUMP_SHOTS=1");

  for (const edition of [
    { name: "cosmic", path: "/play" },
    { name: "yeti", path: "/yeti/play" },
  ]) {
    for (const size of [
      { name: "390x844", width: 390, height: 844 },
      { name: "1440x900", width: 1440, height: 900 },
    ]) {
      test(`${edition.name} at ${size.name}`, async ({ browser }, info) => {
        const context = await browser.newContext({
          viewport: { width: size.width, height: size.height },
        });
        const page = await context.newPage();
        await installServer(page);
        await page.goto(edition.path);
        await page.waitForFunction(() =>
          Boolean((window as never as { __cosmicJump?: unknown }).__cosmicJump),
        );
        await climbing(page);
        await flyTo(page, 1_180);
        if (size.width < 768) {
          // A phone has no hovering pointer; the touch is what puts the page
          // into a phone's state and brings the on-screen controls up, which
          // is the layout the panel has to stay clear of.
          await page.evaluate(() => {
            window.dispatchEvent(new Event("touchstart"));
          });
        }
        await page.waitForTimeout(1_200);
        await page.locator("#sound").click();
        /**
         * The panel closes itself three seconds after the last change during
         * a climb, so the picture is taken inside that window rather than
         * after a wait for things to settle.
         */
        await page.waitForTimeout(250);
        await shoot(page, info, `${edition.name}-volume-${size.name}`);
        await context.close();
      });
    }
  }
});
