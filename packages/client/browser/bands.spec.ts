import { type Page, expect, test } from "@playwright/test";
import { TEST_BAND_COUNT, bandIdentityFor, installServer } from "./server.js";

/**
 * Amendment 1 sections 5 to 7, as amended by 4.2.2: the band ramp, the summit
 * and their accessibility paths. Colours are read back off the canvas, because
 * the point of the ramp is what the player actually sees.
 *
 * What changed with amendment 4 is where the ramp comes from. The client no
 * longer holds the band table, so these tests hand it a band's look the way a
 * chunk does and then assert that the field follows it. The *shape* of the real
 * ramp - band 6 brighter than band 5, band 8 not a white-out - is a property of
 * the table, and is asserted where the table lives, in
 * `packages/verifier/test/ramp.test.ts`.
 */

const SCALE = 65536;

interface Handle {
  startRun: () => Promise<void>;
  bands: {
    learnBand: (index: number, identity: Record<string, unknown>) => void;
    setSummitBand: (index: number) => void;
    identity: (index: number) => { name: string; base: string };
  };
  game: {
    begin: () => void;
    resnap: () => void;
    simulate: (ms: number) => void;
    currentPhase: string;
    watchFrameTime: (ms: number) => void;
    state: Record<string, number>;
    column: { ensureRow: (index: number) => boolean; topIndex: number };
  };
  renderer: {
    weather: {
      particleCount: number;
      flashStartedAt: number;
      degraded: boolean;
    };
  };
}

const ready = async (
  page: Page,
  options: Parameters<typeof installServer>[1] = {},
): Promise<void> => {
  await installServer(page, options);
  await page.goto("/play");
  await page.waitForFunction(() => Boolean((window as never as { __cosmicJump?: unknown }).__cosmicJump));
  await page.evaluate(async () => {
    await (window as never as { __cosmicJump: Handle }).__cosmicJump.startRun();
    document.body.dataset.screen = "climbing";
  });
  await page.waitForFunction(
    () => (window as never as { __cosmicJump: Handle }).__cosmicJump.game.currentPhase === "ready",
  );
};

/** Tells the client what a band looks like, exactly as a chunk would. */
const learnBands = (
  page: Page,
  indices: readonly number[],
  base?: string,
): Promise<void> =>
  page.evaluate(
    (entries) => {
      const { bands } = (window as never as { __cosmicJump: Handle }).__cosmicJump;
      for (const entry of entries) bands.learnBand(entry.index, entry.identity);
    },
    indices.map((index) => ({ index, identity: bandIdentityFor(index, base) })),
  );

/**
 * Teleports the camera to an altitude. Nothing is simulated: the column beyond
 * the first chunks has not been delivered, and the field is drawn from the live
 * state rather than from a step.
 */
const flyTo = async (page: Page, metres: number, base?: string): Promise<void> => {
  const band = Math.floor(metres / 500);
  await learnBands(page, [Math.max(0, band - 1), band, band + 1], base);
  await page.evaluate(
    ({ target, scale }) => {
      const { game } = (window as never as { __cosmicJump: Handle }).__cosmicJump;
      const s = game.state;
      s.origin = -(target * 10);
      s.y = -18 * scale;
      s.vy = 0;
      s.vx = 0;
      s.cameraY = s.y - 288 * scale;
      s.minY = s.y;
      // The renderer draws between two snapshots, so a state moved by hand
      // needs them retaken or it keeps drawing where the player was.
      game.resnap();
    },
    { target: metres, scale: SCALE },
  );
};

/** The canvas repaints on the next animation frame, so wait for a few. */
const nextFrames = (page: Page, count = 2): Promise<void> =>
  page.evaluate(
    (n) =>
      new Promise<void>((resolve) => {
        let left = n;
        const tick = (): void => {
          left -= 1;
          if (left <= 0) resolve();
          else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
    count,
  );

/**
 * The median pixel of the upper middle of the world, which is robust to
 * platforms, particles and the player.
 *
 * Deliberately not the whole canvas. The canvas is letterboxed around a
 * 360x640 world, and the bars either side are dark whatever band it is - so a
 * median over all of it reads the letterbox rather than the band the moment a
 * band is lighter than the frame around it.
 */
const fieldColour = (page: Page): Promise<[number, number, number]> =>
  page.evaluate(() => {
    const canvas = document.querySelector("#view") as HTMLCanvasElement;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("no context");
    const x0 = Math.floor(canvas.width * 0.3);
    const y0 = Math.floor(canvas.height * 0.08);
    const width = Math.max(1, Math.floor(canvas.width * 0.4));
    const height = Math.max(1, Math.floor(canvas.height * 0.26));
    const data = ctx.getImageData(x0, y0, width, height).data;
    const channels: number[][] = [[], [], []];
    for (let i = 0; i < width * height; i += 1) {
      for (let c = 0; c < 3; c += 1) channels[c]?.push(data[i * 4 + c] as number);
    }
    return channels.map((list) => {
      list.sort((a, b) => a - b);
      return list[list.length >> 1] as number;
    }) as [number, number, number];
  });

const sample = async (page: Page): Promise<[number, number, number]> => {
  await nextFrames(page, 3);
  return fieldColour(page);
};

test.describe("the band ramp", () => {
  test("knows only the bands its chunks have mentioned", async ({ page }) => {
    await ready(page);
    // The open response carries chunks 0 and 1, whose rows are in the first
    // band or two. Nothing above that has been named, and the client has no
    // way to work it out: no table, no count, no ceiling.
    const known = await page.evaluate(() => {
      const { bands } = (window as never as { __cosmicJump: Handle }).__cosmicJump;
      const out: { index: number; name: string }[] = [];
      for (let index = 0; index < 40; index += 1) {
        const name = bands.identity(index).name;
        if (name !== "") out.push({ index, name });
      }
      return out;
    });

    expect(known.length).toBeGreaterThan(0);
    expect(known.length).toBeLessThan(TEST_BAND_COUNT);
    expect(known[0]).toEqual({ index: 0, name: bandIdentityFor(0).name });
    // Contiguous from the bottom: a gap would mean a band arrived early.
    expect(known.map((band) => band.index)).toEqual(known.map((_band, at) => at));
  });

  test("follows the colour the server sent, not one of its own", async ({ page }) => {
    // The same altitude, twice, against two servers that disagree about what
    // the band looks like. The field has to follow the server. This is the
    // whole of "band visuals load from chunk data".
    const fieldWith = async (base: string): Promise<number> => {
      const context = await page.context().browser()?.newContext();
      if (!context) throw new Error("no browser");
      const fresh = await context.newPage();
      await ready(fresh, { base });
      await flyTo(fresh, 1250, base);
      const [r, g, b] = await sample(fresh);
      await context.close();
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };

    const dark = await fieldWith("#101014");
    const light = await fieldWith("#D0D0C0");
    expect(light).toBeGreaterThan(dark + 40);
  });

  test("stays inside the particle budget", async ({ page }) => {
    await ready(page);
    await flyTo(page, 3750); // the densest band in the test palette
    await nextFrames(page, 3);
    const count = await page.evaluate(
      () => (window as never as { __cosmicJump: Handle }).__cosmicJump.renderer.weather.particleCount,
    );
    expect(count).toBeGreaterThan(0);
    expect(count).toBeLessThanOrEqual(120);
  });

  test("draws nothing for a band it has not been told about", async ({ page }) => {
    await ready(page);
    // Band 40 exists as far as the client is concerned - it has no ceiling -
    // but nothing has described it, so the renderer must stay total.
    await page.evaluate(
      ({ scale }) => {
        const { game } = (window as never as { __cosmicJump: Handle }).__cosmicJump;
        const s = game.state;
        s.origin = -200_000;
        s.y = -18 * scale;
        s.cameraY = s.y - 288 * scale;
        s.minY = s.y;
        game.resnap();
      },
      { scale: SCALE },
    );
    await nextFrames(page, 3);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await nextFrames(page, 3);
    expect(errors).toEqual([]);
  });
});

/**
 * Drops the player onto the summit bar, the way a real climb ends. The summit
 * is put within the first chunks so that the client has the terminal row and
 * the whole column it needs, which is the only way to land on it without
 * actually climbing five kilometres.
 */
const SUMMIT_METRES = 60;

const landOnSummit = (page: Page): Promise<void> =>
  page.evaluate(
    ({ scale, summit }) => {
      const { game } = (window as never as { __cosmicJump: Handle }).__cosmicJump;
      // The column ends at the summit, so this generates the whole of it.
      game.column.ensureRow(40);
      const s = game.state;
      s.origin = -(summit * 10);
      s.nextRow = game.column.topIndex;
      s.x = 180 * scale;
      s.y = -23 * scale;
      s.vy = 3 * scale;
      s.vx = 0;
      s.cameraY = s.y - 288 * scale;
      s.minY = s.y;
      game.begin();
      game.simulate(1000 / 60);
      game.simulate(1000 / 60);
    },
    { scale: SCALE, summit: SUMMIT_METRES },
  );

test.describe("the summit", () => {
  test("crowns the result and scores exactly the summit height", async ({ page }) => {
    await ready(page, { summitMetres: SUMMIT_METRES });
    await landOnSummit(page);

    await expect(page.locator("#result")).toBeVisible({ timeout: 8000 });
    await expect(page.locator("#result-metres")).toHaveText(String(SUMMIT_METRES));
    await expect(page.locator("#result-crown")).toBeVisible();
    await expect(page.locator("#result-crown svg")).toBeVisible();
  });

  test("never says the word anywhere in the page", async ({ page }) => {
    // Amendment 4.2: result and leaderboard text may not announce the ending.
    await ready(page, { summitMetres: SUMMIT_METRES });
    await landOnSummit(page);
    await expect(page.locator("#result")).toBeVisible({ timeout: 8000 });
    const text = await page.evaluate(() => document.body.innerText);
    expect(text.toLowerCase()).not.toContain("summit");
  });

  test.describe("with reduced motion", () => {
    test.use({ reducedMotion: "reduce" });

    test("settles without animating", async ({ page }) => {
      await ready(page, { summitMetres: SUMMIT_METRES });
      const started = Date.now();
      await landOnSummit(page);
      await expect(page.locator("#result")).toBeVisible({ timeout: 4000 });
      // The full sequence takes 2.7s; cutting to the settled state is immediate.
      expect(Date.now() - started).toBeLessThan(1500);
      await expect(page.locator("#result-crown")).toBeVisible();
    });

    test("never flashes lightning", async ({ page }) => {
      await ready(page);
      await flyTo(page, 2250); // the storm band in the test palette
      await page.waitForTimeout(3200);
      const flashed = await page.evaluate(
        () =>
          (window as never as { __cosmicJump: Handle }).__cosmicJump.renderer.weather.flashStartedAt,
      );
      expect(Number.isFinite(flashed)).toBe(false);
    });
  });

  test("gives up particles before it gives up the glass", async ({ page }) => {
    test.setTimeout(40_000);
    await ready(page);
    await flyTo(page, 3750);
    await nextFrames(page, 3);

    const weather = (): Promise<{ degraded: boolean; particles: number }> =>
      page.evaluate(() => {
        const w = (window as never as { __cosmicJump: Handle }).__cosmicJump.renderer.weather;
        return { degraded: w.degraded, particles: w.particleCount };
      });

    const feed = (): Promise<void> =>
      page.evaluate(() => {
        const { game } = (window as never as { __cosmicJump: Handle }).__cosmicJump;
        for (let i = 0; i < 130; i += 1) game.watchFrameTime(40);
      });

    const until = Date.now() + 2600;
    while (Date.now() < until) {
      await feed();
      await page.waitForTimeout(100);
    }
    await feed();
    await nextFrames(page, 3);

    const after = await weather();
    // Weather degrades first, and the glass is still untouched when it does.
    expect(after.degraded).toBe(true);
    expect(after.particles).toBeLessThanOrEqual(50); // half of the snow budget
    await expect(page.locator("#controls")).toHaveAttribute("data-glass", "on");
  });
});
