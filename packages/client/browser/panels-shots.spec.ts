import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Page, type TestInfo, test } from "@playwright/test";
import { bandIdentityFor, installServer } from "./server.js";

/**
 * The desktop side panels, photographed.
 *
 * **Off by default.** The standing rule is that suite runs stay lean, and
 * these tests assert nothing - they exist so the owner can be shown what the
 * panels look like, and so the same pictures can be taken again after a
 * change. `panels.spec.ts` is where the claims are.
 *
 *     COSMIC_JUMP_SHOTS=1 npx playwright test --config packages/client/playwright.config.ts \
 *       --project=chromium panels-shots.spec.ts
 *
 * The pictures land in `artifacts/side-panels/`, beside Phase 3J's.
 */

const SHOOTING = process.env.COSMIC_JUMP_SHOTS === "1";
const SHOTS = join(dirname(fileURLToPath(import.meta.url)), "../../../artifacts/side-panels");
const SCALE = 65536;
const BAND_METRES = 500;

interface Handle {
  startRun: () => Promise<void>;
  bands: { learnBand: (index: number, identity: Record<string, unknown>) => void };
  game: {
    begin: () => void;
    resnap: () => void;
    currentPhase: string;
    state: Record<string, number> & { outcome: string };
  };
  session: unknown;
  panels: { showRunEnd: (run: { metres: number; newBest: boolean }) => Promise<void> };
  refreshBoard: () => Promise<void>;
}

/** A populated board, so the right panel has something real in it. */
const BOARD = Array.from(
  [
    ["Pip", 4120, 7310],
    ["Rook", 3870, 6980],
    ["Robbo", 2550, 5120],
    ["Jules", 1980, 4400],
    ["Sam", 1240, 3010],
    ["Ada", 1180, 2890],
    ["Kit", 1105, 2740],
    ["Ned", 980, 2410],
    ["Mo", 870, 2180],
    ["Bea", 760, 1960],
    ["Wren", 610, 1700],
    ["Fox", 540, 1520],
  ] as const,
  ([nickname, metres, frames], index) => ({
    rank: index + 1,
    nickname,
    metres,
    frames,
    summited: false,
    runId: `run-${index + 1}`,
    at: 0,
  }),
);

/**
 * Recent climbs, for the feed under the board. Two of them are also rows on
 * the board above, so the picture shows a marked highlight and an unmarked one.
 */
const LATELY = (now: number) =>
  (
    [
      ["Ada", 1180, 2890, false, 90_000, "run-6"],
      ["Rook", 3870, 6980, false, 7_500_000, "run-2"],
      ["Wren", 610, 1700, false, 46_000_000, "run-11"],
      ["Pip", 4120, 7310, true, 180_000_000, "run-1"],
    ] as const
  ).map(([name, metres, frames, summited, agoMs, runId]) => ({
    name,
    named: false,
    metres,
    frames,
    summited,
    at: now - agoMs,
    runId,
  }));

const shoot = async (
  page: Page,
  info: TestInfo,
  name: string,
  clip?: { x: number; y: number; width: number; height: number },
): Promise<void> => {
  const body = await page.screenshot(clip === undefined ? {} : { clip });
  await info.attach(name, { body, contentType: "image/png" });
  mkdirSync(SHOTS, { recursive: true });
  writeFileSync(join(SHOTS, `${name}.png`), body);
};

/**
 * A device that has climbed here before, so the panel has a best height, a run
 * count and some band names to show. Exactly what a returning player's browser
 * holds; written before the page loads, which is when the game reads it.
 */
const seedProgress = async (page: Page, climb: number): Promise<void> => {
  await page.addInitScript(
    ({ key, value }) => {
      try {
        localStorage.setItem(key, value);
        localStorage.setItem("cosmic-jump:runs-started", "9");
      } catch {
        /* nothing to seed into */
      }
    },
    {
      key: `cosmic-jump:progress:${climb}`,
      value: JSON.stringify({
        best: 2360,
        runs: 12,
        bands: { 0: "One", 1: "Two", 2: "Three", 3: "Four", 4: "Five" },
      }),
    },
  );
};

const flyTo = async (page: Page, metres: number): Promise<void> => {
  const band = Math.floor(metres / BAND_METRES);
  await page.evaluate(
    (entries) => {
      const { bands } = (window as never as { __cosmicJump: Handle }).__cosmicJump;
      for (const entry of entries) bands.learnBand(entry.index, entry.identity);
    },
    [0, 1, 2, band - 1, band, band + 1]
      .filter((index) => index >= 0)
      .map((index) => ({ index, identity: bandIdentityFor(index) })),
  );
  await page.evaluate(
    ({ target, scale }) => {
      const { game } = (window as never as { __cosmicJump: Handle }).__cosmicJump;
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

/** The sky, the band names and the marker all settle on the panels' own tick. */
const settle = (page: Page): Promise<void> => page.waitForTimeout(2400);

test.describe("side panel screenshots", () => {
  test.skip(!SHOOTING, "on demand only: set COSMIC_JUMP_SHOTS=1");

  for (const size of [
    /** The size prompt G1's design canvas was drawn at. */
    { name: "1440x900", width: 1440, height: 900, scale: 1 },
    { name: "1920x1080", width: 1920, height: 1080, scale: 1 },
    /**
     * A 2,560 px layout, rastered at three quarters.
     *
     * The window here is smaller than 2,560 px, and a capture of a viewport
     * wider than its window comes back with tiles from the wrong place: the
     * left panel arrived with four of the leaderboard's rows ghosted across
     * it, while a screenshot of that element alone, and its own text, were
     * both clean. Rastering at 0.75 keeps the whole picture inside what the
     * window can draw. **The layout is the 2,560 px one** - the column, the
     * margins and the panels are laid out exactly as they are on that screen -
     * and only the number of pixels in the file is smaller.
     */
    { name: "2560x1440", width: 2560, height: 1440, scale: 0.75 },
  ]) {
    test(`Cosmic Jump at ${size.name}`, async ({ browser }, info) => {
      const context = await browser.newContext({
        viewport: { width: size.width, height: size.height },
        deviceScaleFactor: size.scale,
      });
      const page = await context.newPage();
      await seedProgress(page, 0);
      await installServer(page, { daily: BOARD, highlights: LATELY(Date.now()) });
      await page.goto("/play");
      await page.waitForFunction(() =>
        Boolean((window as never as { __cosmicJump?: unknown }).__cosmicJump),
      );
      await climbing(page);
      await flyTo(page, 1180);
      await settle(page);
      await shoot(page, info, `cosmic-climbing-${size.name}`);

      // The game-over screen, with the panels in their expanded state.
      await page.evaluate(async () => {
        const cosmicJump = (window as never as { __cosmicJump: Handle }).__cosmicJump;
        const { panels } = cosmicJump;
        document.body.dataset.screen = "result";
        window.dispatchEvent(new Event("resize"));
        const metres = document.querySelector("#result-metres");
        const time = document.querySelector("#result-time");
        const status = document.querySelector("#result-status");
        if (metres) metres.textContent = "1180";
        if (time) time.textContent = "02:41.35";
        if (status) status.textContent = "Verified at 1180 m, rank 6.";
        await cosmicJump.refreshBoard();
        await panels.showRunEnd({ metres: 1180, newBest: false });
      });
      await page.waitForTimeout(900);
      await shoot(page, info, `cosmic-game-over-${size.name}`);
      await context.close();
    });
  }

  test("the HUD at one digit and at four", async ({ page }, info) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await installServer(page);
    await page.goto("/play");
    await page.waitForFunction(() =>
      Boolean((window as never as { __cosmicJump?: unknown }).__cosmicJump),
    );
    await climbing(page);
    // A faction, so there is a weapon icon under the readout at all.
    await page.evaluate(() => {
      const cosmicJump = (window as never as { __cosmicJump: Handle }).__cosmicJump;
      (
        cosmicJump as unknown as {
          game: { arm: (a: unknown, b: unknown, c: { factionId: number }) => void };
        }
      ).game.arm(cosmicJump.session, cosmicJump.session, { factionId: 1 });
      cosmicJump.game.begin();
    });
    await page.waitForFunction(() => document.body.dataset.screen === "climbing");

    const canvas = await page.locator("#view").boundingBox();
    if (canvas === null) throw new Error("no column on screen");
    // The top-left 170 x 140 world pixels, which is the whole of the corner
    // the readout, the weapon icon and the power-up row share.
    const perWorldPx = canvas.width / 360;
    const clip = {
      x: Math.round(canvas.x),
      y: Math.round(canvas.y),
      width: Math.round(170 * perWorldPx),
      height: Math.round(140 * perWorldPx),
    };

    for (const [name, height] of [
      ["one-digit", 1],
      ["four-digit", 4200],
    ] as const) {
      await flyTo(page, height);
      // One drawn frame and no more: the climb is still running, and a pause
      // here would let the climber add a digit to the number being looked at.
      await page.evaluate(
        () =>
          new Promise<void>((resolve) => {
            requestAnimationFrame(() => {
              requestAnimationFrame(() => resolve());
            });
          }),
      );
      await shoot(page, info, `hud-${name}`, clip);
    }
  });

  test("a phone, unchanged", async ({ page }, info) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await seedProgress(page, 0);
    await installServer(page, { daily: BOARD, highlights: LATELY(Date.now()) });
    await page.goto("/play");
    await page.waitForFunction(() =>
      Boolean((window as never as { __cosmicJump?: unknown }).__cosmicJump),
    );
    await climbing(page);
    // A phone has no hovering pointer; the suite's browser does, so the touch
    // is what puts the page in a phone's state.
    await page.evaluate(() => {
      window.dispatchEvent(new Event("touchstart"));
    });
    await flyTo(page, 1180);
    await settle(page);
    await shoot(page, info, "phone-climbing");
  });

  for (const size of [
    /** The size prompt G1's design canvas was drawn at. */
    { name: "1440x900", width: 1440, height: 900 },
    { name: "1920x1080", width: 1920, height: 1080 },
  ]) {
    test(`Yeti Jump at ${size.name}`, async ({ page }, info) => {
      const wallet = `0x${"7c".repeat(32)}`;
      await page.setViewportSize({ width: size.width, height: size.height });
      await seedProgress(page, 10);
      await installServer(page, {
        wallets: true,
        sessionAddress: wallet,
        highlights: (
          [
            ["lofi.sui", 1180, 9681, false, 120_000, "yeti-day-1"],
            ["0x4411…9f2c", 2870, 5980, false, 5_400_000, "yeti-3"],
            ["frosty.sui", 940, 8120, false, 54_000_000, "yeti-day-2"],
          ] as const
        ).map(([name, metres, frames, summited, agoMs, runId]) => ({
          name,
          named: String(name).endsWith(".sui"),
          metres,
          frames,
          summited,
          at: Date.now() - agoMs,
          runId,
        })),
        yetiBoard: {
          day: [
            ["lofi.sui", 1180, 9681, wallet],
            ["frosty.sui", 940, 8120, `0x${"11".repeat(32)}`],
          ].map(([name, metres, frames, address], index) => ({
            rank: index + 1,
            address,
            name,
            named: String(name).endsWith(".sui"),
            metres,
            frames,
            summited: false,
            runId: `yeti-day-${index + 1}`,
            at: 0,
          })),
          all: [
            ["lofi.sui", 3980, 7120, wallet],
            ["frosty.sui", 3410, 6540, `0x${"11".repeat(32)}`],
            ["0x4411…9f2c", 2870, 5980, `0x${"22".repeat(32)}`],
            ["snowcap.sui", 2210, 4870, `0x${"33".repeat(32)}`],
            ["0x90ab…77de", 1640, 3920, `0x${"44".repeat(32)}`],
          ].map(([name, metres, frames, address], index) => ({
            rank: index + 1,
            address,
            name,
            named: String(name).endsWith(".sui"),
            metres,
            frames,
            summited: false,
            runId: `yeti-${index + 1}`,
            at: 0,
          })),
        },
        yetiProfile: {
          address: wallet,
          name: "lofi.sui",
          named: true,
          runs: 7,
          trophies: [
            {
              slot: "climber",
              name: "A Badge",
              state: "locked",
              art: "/badges/a.webp",
              how: "Climb ten times.",
              progress: { have: 7, need: 10 },
            },
          ],
        },
      });
      await page.goto("/yeti/play");
      await page.waitForFunction(() =>
        Boolean((window as never as { __cosmicJump?: unknown }).__cosmicJump),
      );
      await climbing(page);
      await flyTo(page, 1180);
      await settle(page);
      await shoot(page, info, `yeti-climbing-${size.name}`);

      await page.evaluate(async () => {
        const cosmicJump = (window as never as { __cosmicJump: Handle }).__cosmicJump;
        document.body.dataset.screen = "result";
        window.dispatchEvent(new Event("resize"));
        const metres = document.querySelector("#result-metres");
        const time = document.querySelector("#result-time");
        const status = document.querySelector("#result-status");
        if (metres) metres.textContent = "1180";
        if (time) time.textContent = "02:41.35";
        if (status) status.textContent = "Verified at 1180 m, rank 6.";
        await cosmicJump.refreshBoard();
        await cosmicJump.panels.showRunEnd({ metres: 1180, newBest: true });
      });
      await page.waitForTimeout(900);
      await shoot(page, info, `yeti-game-over-${size.name}`);
    });
  }
});

/**
 * The guide's two panels, photographed (prompt G1, milestone 2).
 *
 * Both editions, open over the right-hand margin on a 1,440 px desktop - the
 * size the design canvas was drawn at - and both over the column on a phone,
 * which is the one placement the design does not show.
 */
test.describe("guide screenshots", () => {
  test.skip(!SHOOTING, "on demand only: set COSMIC_JUMP_SHOTS=1");

  for (const [edition, slug, path] of [
    ["Cosmic Jump", "cosmic", "/play"],
    ["Yeti Jump", "yeti", "/yeti/play"],
  ] as const) {
    test(`${edition}'s guide on a desktop`, async ({ page }, info) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await seedProgress(page, slug === "yeti" ? 10 : 0);
      await installServer(page, { daily: BOARD, highlights: LATELY(Date.now()) });
      await page.goto(path);
      await page.waitForFunction(() =>
        Boolean((window as never as { __cosmicJump?: unknown }).__cosmicJump),
      );
      await climbing(page);
      await flyTo(page, 1180);
      await settle(page);
      for (const [tab, name] of [
        ["#guide-kit-tab", "kit"],
        ["#guide-rules-tab", "rules"],
      ] as const) {
        await page.locator(tab).click();
        await page.waitForTimeout(250);
        await shoot(page, info, `${slug}-guide-${name}-1440x900`);
      }
    });

    test(`${edition}'s guide on a phone`, async ({ page }, info) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await seedProgress(page, slug === "yeti" ? 10 : 0);
      await installServer(page, { daily: BOARD, highlights: LATELY(Date.now()) });
      await page.goto(path);
      await page.waitForFunction(() =>
        Boolean((window as never as { __cosmicJump?: unknown }).__cosmicJump),
      );
      await page.evaluate(() => {
        window.dispatchEvent(new Event("touchstart"));
      });
      await page.locator("#guide-kit-tab").click();
      await page.waitForTimeout(250);
      await shoot(page, info, `${slug}-guide-kit-phone`);
      await page.locator("#guide-rules-tab").click();
      await page.waitForTimeout(250);
      await shoot(page, info, `${slug}-guide-rules-phone`);
    });
  }
});
