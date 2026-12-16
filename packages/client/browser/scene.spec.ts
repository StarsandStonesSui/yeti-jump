import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { sceneSlug } from "@cosmic-jump/bands";
import { bandIdentityFor, installServer } from "./server.js";

/**
 * Amendment 2: the illustrated layer system. Loading, memory, the truth line
 * and the wrap, all of which only exist once something is actually drawing.
 */

const ready = async (page: Page): Promise<void> => {
  await installServer(page);
  await page.goto("/play");
  await page.waitForFunction(() => Boolean((window as never as { __cosmicJump?: unknown }).__cosmicJump));
  await page.evaluate(async () => {
    await (window as never as { __cosmicJump: { startRun: () => Promise<void> } }).__cosmicJump.startRun();
    document.body.dataset.screen = "climbing";
  });
  await page.waitForFunction(
    () =>
      (window as never as { __cosmicJump: { game: { currentPhase: string } } }).__cosmicJump.game
        .currentPhase === "ready",
  );
};

/**
 * Tells the client what a band looks like, exactly as a chunk would. A test
 * that teleports the camera has not climbed there, so nothing has told it.
 */
const learnBandsFor = (page: Page, metres: number): Promise<void> => {
  const band = Math.floor(metres / 500);
  return page.evaluate(
    (entries) => {
      const { bands } = (
        window as never as {
          __cosmicJump: { bands: { learnBand: (i: number, id: Record<string, unknown>) => void } };
        }
      ).__cosmicJump;
      for (const entry of entries) bands.learnBand(entry.index, entry.identity);
    },
    [Math.max(0, band - 1), band, band + 1].map((index) => ({
      index,
      identity: bandIdentityFor(index),
    })),
  );
};

const flyTo = async (page: Page, metres: number): Promise<void> => {
  await learnBandsFor(page, metres);
  await page.evaluate((target) => {
    const SCALE = 65536;
    const { game } = (window as never as {
      __cosmicJump: { game: { state: Record<string, number>; resnap: () => void } };
    }).__cosmicJump;
    // No stepping: the column above has not been delivered. The renderer draws
    // between snapshots, so they have to be retaken by hand.
    const s = game.state;
    s.origin = -(target * 10);
    s.y = -18 * SCALE;
    s.vy = 0;
    s.vx = 0;
    s.cameraY = s.y - 288 * SCALE;
    s.minY = s.y;
    game.resnap();
  }, metres);
};

/**
 * Grows the column to at least `rows` rows, by asking the run for more chunks
 * the way the game does. A test cannot simply generate ahead any more: the
 * column arrives over the network, and nothing beyond the horizon exists yet.
 */
const growColumn = (page: Page, rows: number): Promise<void> =>
  page.evaluate(async (want) => {
    const { game, session } = (
      window as never as {
        __cosmicJump: {
          session: { pump: (chunk: number, frame: number) => void };
          game: { column: { topIndex: number; currentChunk: number; ensureRow: (i: number) => boolean } };
        };
      }
    ).__cosmicJump;
    for (let guard = 0; guard < 4000 && game.column.topIndex < want; guard += 1) {
      game.column.ensureRow(want);
      session.pump(game.column.currentChunk, 0);
      await new Promise((resolve) => {
        setTimeout(resolve, 2);
      });
    }
  }, rows);

const frames = (page: Page, count = 3): Promise<void> =>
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

/** Samples the canvas in world coordinates. */
const pixel = (page: Page, x: number, y: number): Promise<[number, number, number, number]> =>
  page.evaluate(
    ({ wx, wy }) => {
      const canvas = document.querySelector("#view") as HTMLCanvasElement;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("no context");
      const scale = canvas.width / 360;
      const data = ctx.getImageData(Math.floor(wx * scale), Math.floor(wy * scale), 1, 1).data;
      return [data[0], data[1], data[2], data[3]] as [number, number, number, number];
    },
    { wx: x, wy: y },
  );

test.describe("the layer system", () => {
  // A band with no delivered art. Which bands those are changes as art lands,
  // so this picks one well above the delivered ones rather than naming the
  // first: band 0 and band 1 both have art now, and had to be moved off twice.
  const PLACEHOLDER_BAND = 5;

  test("renders all five layers of a placeholder band", async ({ page }) => {
    await ready(page);
    const report = await page.evaluate(async (band) => {
      const { renderer } = (window as never as {
        __cosmicJump: {
          renderer: {
            scene: {
              assets: {
                request: (b: number) => void;
                pump: () => void;
                scene: (b: number) => { layers: Map<string, unknown>; bytes: number; complete: boolean } | null;
              };
            };
          };
        };
      }).__cosmicJump;
      const assets = renderer.scene.assets;
      assets.request(band);
      for (let i = 0; i < 200; i += 1) {
        assets.pump();
        if (assets.scene(band)?.complete) break;
        await new Promise((r) => requestAnimationFrame(r));
      }
      const scene = assets.scene(band);
      return scene ? { layers: [...scene.layers.keys()].sort(), bytes: scene.bytes } : null;
    }, PLACEHOLDER_BAND);

    expect(report).not.toBeNull();
    expect(report!.layers).toEqual(["far", "fore", "mid", "near", "sky"]);
    expect(report!.bytes).toBeGreaterThan(0);
  });

  /**
   * The renderer draws exactly the layers the manifest names, and no others.
   *
   * This used to assert the literal list `["far", "fore", "sky"]`, because
   * band 0's mid and near had been retired with "skip" sidecars (DECISIONS.md,
   * "Band 1 keeps sky, far and fore"). The owner has since redrawn them and
   * removed those sidecars, so the list is five again - and a test that names
   * a list is a test that fails every time the art changes, which is not the
   * property worth pinning. It reads the shipped manifest instead, so what is
   * asserted is the agreement between manifest and renderer, whatever the art.
   */
  test("draws only the layers a delivered band's manifest names", async ({ page }) => {
    const manifest = JSON.parse(
      readFileSync(new URL(`../public/scene/${sceneSlug(0)}.json`, import.meta.url), "utf8"),
    ) as { layers: { id: string }[] };
    const named = manifest.layers.map((layer) => layer.id).sort();
    expect(named.length, "band 0 has no delivered art to assert against").toBeGreaterThan(0);

    await ready(page);
    const layers = await page.waitForFunction(() => {
      const { renderer } = (window as never as {
        __cosmicJump: { renderer: { scene: { assets: { scene: (b: number) => { layers: Map<string, unknown>; complete: boolean } | null } } } };
      }).__cosmicJump;
      const scene = renderer.scene.assets.scene(0);
      return scene?.complete ? [...scene.layers.keys()].sort() : null;
    });
    expect(await layers.jsonValue()).toEqual(named);
  });

  // Band 1 has delivered art, so its layers may be decoded images rather than
  // placeholder canvases. Either way every tiling layer must loop cleanly.
  test("builds tiles that loop without a seam, placeholder or delivered", async ({ page }) => {
    await ready(page);
    await frames(page, 30);

    const reports = await page.evaluate(async () => {
      const specifier = "/src/scene/seam.ts";
      const seam = (await import(/* @vite-ignore */ specifier)) as typeof import("../src/scene/seam.js");
      const { renderer } = (window as never as {
        __cosmicJump: {
          renderer: {
            scene: {
              assets: {
                scene: (b: number) => {
                  layers: Map<string, { image: HTMLCanvasElement | ImageBitmap; spec: { tile: boolean } }>;
                } | null;
              };
            };
          };
        };
      }).__cosmicJump;
      const scene = renderer.scene.assets.scene(0);
      const out: { id: string; seamless: boolean; reason: string }[] = [];
      if (!scene) return out;

      for (const [id, layer] of scene.layers) {
        if (!layer.spec.tile) continue;
        let canvas: HTMLCanvasElement;
        if (layer.image instanceof HTMLCanvasElement) {
          canvas = layer.image;
        } else {
          // A decoded image: draw it once to read its rows.
          canvas = document.createElement("canvas");
          canvas.width = layer.image.width;
          canvas.height = layer.image.height;
          canvas.getContext("2d")?.drawImage(layer.image, 0, 0);
        }
        const ctx = canvas.getContext("2d");
        if (!ctx) continue;
        const row = (y: number): number[] => [...ctx.getImageData(0, y, canvas.width, 1).data];
        const report = seam.seamReport({
          first: row(0),
          second: row(1),
          last: row(canvas.height - 1),
          penultimate: row(canvas.height - 2),
        });
        out.push({ id, seamless: report.seamless, reason: report.reason });
      }
      return out;
    });

    expect(reports.length).toBeGreaterThan(0);
    for (const report of reports) {
      expect(report.seamless, `${report.id}: ${report.reason}`).toBe(true);
    }
  });
});

test.describe("delivered platform art", () => {
  test("draws every set's delivered sprites, and keeps a placeholder where there is none", async ({ page }) => {
    await ready(page);
    const delivered = await page.waitForFunction(() => {
      const { renderer } = (window as never as {
        __cosmicJump: {
          renderer: {
            sprites: {
              isDelivered: (set: string, type: number) => boolean;
              get: (set: string, type: number) => { width: number; height: number };
            };
          };
        };
      }).__cosmicJump;
      const sets = ["green", "arid", "storm", "ice"];
      const all = sets.map((set) => [0, 1, 2, 3].map((type) => renderer.sprites.isDelivered(set, type)));
      if (!all.every((set) => set.every(Boolean))) return null;
      // PlatformType.SUMMIT is 4 and has no sprite in any set: the summit is a
      // full-width bar the renderer draws itself. It is therefore the one kind
      // left to prove the fallback with, now that the other four are complete.
      return {
        all,
        summitDelivered: sets.map((set) => renderer.sprites.isDelivered(set, 4)),
        summitPlaceholder: renderer.sprites.get("green", 4),
      };
    });
    const result = (await delivered.jsonValue()) as {
      all: boolean[][];
      summitDelivered: boolean[];
      summitPlaceholder: { width: number; height: number };
    };
    // All four sets arrived with the 6 November delivery; before it only green
    // had any, and this test asserted that the other three had none.
    for (const set of result.all) expect(set).toEqual([true, true, true, true]);
    // And art-optional still holds: a kind with nothing delivered is built
    // procedurally rather than drawing nothing at all.
    expect(result.summitDelivered).toEqual([false, false, false, false]);
    expect(result.summitPlaceholder.width).toBeGreaterThan(0);
    expect(result.summitPlaceholder.height).toBeGreaterThan(0);
  });

  test("still marks the true collision top over delivered art", async ({ page }) => {
    await ready(page);
    await page.waitForFunction(() =>
      (window as never as {
        __cosmicJump: { renderer: { sprites: { isDelivered: (set: string, type: number) => boolean } } };
      }).__cosmicJump.renderer.sprites.isDelivered("green", 0),
    );
    await frames(page, 6);
    const platforms = await visiblePlatforms(page);
    const target = platforms.find((p) => p.x > 20 && p.x < 280);
    expect(target, "expected a platform clear of the framing columns").toBeTruthy();
    // Wherever the grass art sits, the one-pixel line at the collision top is
    // the truth line's colour.
    const onTheLine = await pixel(page, target!.x + 30, target!.y);
    expect(near([...onTheLine], CUT)).toBe(true);
  });
});

test.describe("loading and memory", () => {
  test("shows the fallback immediately when a band is cold, then fades art in", async ({ page }) => {
    await ready(page);
    await frames(page, 20);

    // Somewhere nothing has been loaded for, three bands up.
    await flyTo(page, 3750);
    await frames(page, 1);
    const immediately = await pixel(page, 180, 320);
    // Something was painted on the very first frame there: no stall, no blank.
    expect(immediately[3]).toBe(255);

    const faded = await page.evaluate(async () => {
      const { renderer } = (window as never as {
        __cosmicJump: { renderer: { scene: { assets: { scene: (b: number) => { fade: number } | null } } } };
      }).__cosmicJump;
      for (let i = 0; i < 240; i += 1) {
        await new Promise((resolve) => requestAnimationFrame(resolve));
        const scene = renderer.scene.assets.scene(7);
        if (scene && scene.fade >= 1) return scene.fade;
      }
      return renderer.scene.assets.scene(7)?.fade ?? -1;
    });
    expect(faded).toBe(1);
  });

  test("never holds more than three bands, and gives the memory back", async ({ page }) => {
    await ready(page);

    const trace = await page.evaluate(() => {
      const { renderer } = (window as never as {
        __cosmicJump: {
          renderer: {
            scene: {
              assets: {
                update: (m: number) => void;
                pump: () => void;
                placeholderOnly: boolean;
                residentBands: number[];
                residentBytes: number;
              };
            };
          };
        };
      }).__cosmicJump;
      const assets = renderer.scene.assets;
      // Build every band from the placeholder renderer rather than the network.
      // This loop is synchronous, so no fetch could resolve inside it: left to
      // fetch, every band would stay empty and the memory figures would be
      // whatever happened to be resident when the test started.
      assets.placeholderOnly = true;
      let worst = 0;
      let peakBytes = 0;

      // A full climb, 0 to 5000 m, in 10 m steps.
      for (let metres = 0; metres <= 5000; metres += 10) {
        assets.update(metres);
        for (let i = 0; i < 12; i += 1) assets.pump();
        worst = Math.max(worst, assets.residentBands.length);
        peakBytes = Math.max(peakBytes, assets.residentBytes);
      }
      return { worst, peakBytes, endBands: assets.residentBands.length, endBytes: assets.residentBytes };
    });

    expect(trace.worst).toBeLessThanOrEqual(3);
    expect(trace.endBands).toBeLessThanOrEqual(3);
    // The bands below were released, not merely forgotten about.
    expect(trace.endBytes).toBeLessThanOrEqual(trace.peakBytes);
    expect(trace.peakBytes).toBeGreaterThan(0);
  });

  test("prefetches the next band 300 m before the boundary", async ({ page }) => {
    await ready(page);
    const result = await page.evaluate(() => {
      const { renderer } = (window as never as {
        __cosmicJump: {
          renderer: { scene: { assets: { update: (m: number) => void; residentBands: number[] } } };
        };
      }).__cosmicJump;
      const assets = renderer.scene.assets;
      assets.update(250);
      const early = [...assets.residentBands];
      assets.update(299);
      const justBefore = [...assets.residentBands];
      assets.update(300);
      const atSixtyPercent = [...assets.residentBands];
      return { early, justBefore, atSixtyPercent };
    });

    expect(result.early).not.toContain(1);
    expect(result.justBefore).not.toContain(1);
    expect(result.atSixtyPercent).toContain(1);
  });
});

interface VisiblePlatform {
  index: number;
  x: number;
  y: number;
  width: number;
}

/** Platforms currently on screen, in world coordinates. */
const visiblePlatforms = (page: Page): Promise<VisiblePlatform[]> =>
  page.evaluate(() => {
    const SCALE = 65536;
    const { game } = (window as never as {
      __cosmicJump: {
        game: {
          state: { nextRow: number; origin: number; cameraY: number; frame: number };
          column: {
            topIndex: number;
            rowAt: (i: number) => { y: number; width: number; type: number };
            isDestroyed: (i: number) => boolean;
            platformX: (row: unknown, frame: number) => number;
          };
        };
      };
    }).__cosmicJump;
    const s = game.state;
    const c = game.column;
    const worldTop = (s.origin * SCALE + s.cameraY) / SCALE;
    const out: VisiblePlatform[] = [];
    for (let i = s.nextRow; i <= c.topIndex; i += 1) {
      if (c.isDestroyed(i)) continue;
      const row = c.rowAt(i);
      const screenY = row.y - worldTop;
      if (screenY < 40 || screenY > 600) continue;
      out.push({ index: i, x: c.platformX(row, s.frame), y: screenY, width: row.width });
    }
    return out;
  });

const CUT = [255, 176, 0];
const near = (actual: number[], expected: number[], tolerance = 26): boolean =>
  expected.every((value, i) => Math.abs((actual[i] as number) - value) <= tolerance);

test.describe("the truth line", () => {
  test("marks the collision top, under overhanging sprite art", async ({ page }) => {
    await ready(page);
    await frames(page, 20);

    const platforms = await visiblePlatforms(page);
    expect(platforms.length).toBeGreaterThan(0);

    for (const platform of platforms.slice(0, 4)) {
      const centre = platform.x + platform.width / 2;
      const onTheLine = await pixel(page, centre, platform.y);
      expect(
        near([...onTheLine], CUT),
        `platform ${platform.index}: expected the cut line at its collision top, got ${onTheLine.join()}`,
      ).toBe(true);

      // The sprite overhangs above the line, which is exactly why the line
      // has to be drawn separately: what the art suggests is not the collision.
      const above = await pixel(page, centre, platform.y - 6);
      expect(above[3]).toBe(255);
    }
  });

  test("survives being under a framing column", async ({ page }) => {
    await ready(page);

    await growColumn(page, 90);

    // Find an altitude where a platform reaches into the left column.
    const found = await page.evaluate(() => {
      const SCALE = 65536;
      const { game } = (window as never as {
        __cosmicJump: {
          game: {
            state: Record<string, number>;
            resnap: () => void;
            column: {
              topIndex: number;
              rowAt: (i: number) => { y: number; x: number; width: number };
            };
          };
        };
      }).__cosmicJump;
      for (let i = 6; i <= game.column.topIndex; i += 1) {
        const row = game.column.rowAt(i);
        if (row.x > 18) continue; // must reach into the 26 px column
        const metres = -row.y / 10;
        for (let k = 0; k < 2; k += 1) {
          const s = game.state;
          s.origin = -Math.round(metres * 10) - 200;
          s.y = -18 * SCALE;
          s.vy = 0;
          s.cameraY = s.y - 288 * SCALE;
          s.minY = s.y;
          game.resnap();
        }
        return { x: row.x, y: row.y };
      }
      return null;
    });

    expect(found).not.toBeNull();
    await frames(page, 6);

    const platforms = await visiblePlatforms(page);
    const underColumn = platforms.find((platform) => platform.x <= 18);
    expect(underColumn, "expected a platform reaching into the framing column").toBeTruthy();

    // Sampled inside the column, where the art is drawn over the player.
    const onTheLine = await pixel(page, underColumn!.x + 4, underColumn!.y);
    expect(near([...onTheLine], CUT)).toBe(true);
  });
});

test.describe("the wrap", () => {
  test("draws the player at both edges, behind the framing column", async ({ page }) => {
    await ready(page);
    // Which character is drawn depends on the list's order and on what the
    // browser remembered, and they are different shapes. Pin one, so this
    // measures the wrap rather than whoever happened to be selected.
    await page.evaluate(async () => {
      const { renderer } = (window as never as {
        __cosmicJump: { renderer: { playerSprite: { select: (id: string) => Promise<void> } } };
      }).__cosmicJump;
      await renderer.playerSprite.select("tv_head");
    });
    await frames(page, 20);

    /**
     * Wait for the framing layer to be loaded **and fully faded in**.
     *
     * This test compares five samples against each other, and the first two are
     * taken with the column drawn. Twenty frames used to be enough for the art
     * to arrive; the 6 November delivery changed what band 1 loads and how big
     * its `fore` tile is, and the first two samples started landing before the
     * fade finished - so they measured an unoccluded figure and the occlusion
     * assertion at the end compared two unoccluded measurements. The fade is a
     * state the renderer publishes, so waiting on it beats counting frames.
     */
    await page.waitForFunction(() => {
      const { renderer } = (window as never as {
        __cosmicJump: {
          renderer: {
            scene: { assets: { scene: (b: number) => { fade: number; layers: Map<string, unknown> } | null } };
          };
        };
      }).__cosmicJump;
      const scene = renderer.scene.assets.scene(0);
      return scene !== null && scene.fade >= 1 && scene.layers.has("fore");
    });

    // The seed and the frame count are fixed, so the figure is at a known
    // height here. It is still only a constant, and the character sprite is
    // far taller than its collision box with a gap between its legs, so a row
    // that drifts onto transparent art would leave this test passing while
    // measuring nothing. The first assertion checks the row before trusting it.
    const SAMPLE_ROW = 285;
    /**
     * How far in from each edge to look for the figure.
     *
     * The sprite is 40 world px wide against a 28 px box, so a player at the
     * seam puts about twenty columns of art on each side. This used to sample
     * one fixed column per side, three pixels in - and that column turned out
     * to be nearly transparent on WebKit while being solid on Chromium, which
     * is resampling, not a bug in either. The band naturally differs from the
     * engine. Scanning a strip and taking the strongest column asks the
     * question the test is actually about - does the figure appear at both
     * edges - without betting on which column of artwork is thickest.
     *
     * Thirty-four, and that is wider than it was for a measured reason. The
     * framing column is 45 world px now rather than 26, and **it does not fill
     * that width on every row**: b01's strip paints about 15 world px at some
     * heights, 10 px in from the edge of its own tile, and transparent either
     * side of it. So a twelve-column strip at the very edge can miss the paint
     * entirely, which is what made the occlusion assertion below compare two
     * unoccluded measurements and read whichever came out larger as a failure.
     * Thirty-four columns reach across the whole column at any row and stop
     * well short of the clear centre channel, which begins at 45.
     */
    const STRIP = 34;

    /**
     * The height the figure is pinned at for every sample.
     *
     * **Every sample has to measure the figure in the same place.** Each one
     * advances the simulation, so the climber used to be a little further
     * through its bounce in each of the five - and the five are compared
     * against each other pixel for pixel at one fixed row. With the figure
     * drifting vertically, a row on its chest in the first sample was on its
     * legs by the last, and the comparison was reading that drift as
     * occlusion. Pinning `y` and `vy` as well as `x` costs nothing the test
     * was measuring and removes the drift.
     */
    const pinnedY = await page.evaluate(() => {
      const { game } = (window as never as { __cosmicJump: { game: { state: { y: number } } } }).__cosmicJump;
      return game.state.y;
    });

    /** One scanline strip at each edge, plus the two single probes. */
    const sample = async (
      worldX: number,
    ): Promise<{ left: number[][]; right: number[][]; centre: number[] }> => {
      await page.evaluate(
        ({ x, y }) => {
          const SCALE = 65536;
          const { game } = (window as never as {
            __cosmicJump: {
              game: {
                state: Record<string, number>;
                simulate: (ms: number) => void;
                resnap: () => void;
              };
            };
          }).__cosmicJump;
          for (let i = 0; i < 2; i += 1) {
            game.state.x = x * SCALE;
            game.state.vx = 0;
            game.state.y = y;
            game.state.vy = 0;
            game.simulate(1000 / 60);
          }
          game.state.x = x * SCALE;
          game.state.y = y;
          game.state.vx = 0;
          game.state.vy = 0;
          // Both interpolation snapshots, or the renderer keeps drawing the
          // position the last `simulate` left behind.
          game.resnap();
        },
        { x: worldX, y: pinnedY },
      );
      await frames(page, 3);
      const strip = (from: number): Promise<number[][]> =>
        page.evaluate(
          ({ x0, y, width }) => {
            const canvas = document.querySelector("#view") as HTMLCanvasElement;
            const ctx = canvas.getContext("2d");
            if (!ctx) throw new Error("no context");
            const scale = canvas.width / 360;
            const out: number[][] = [];
            for (let i = 0; i < width; i += 1) {
              const data = ctx.getImageData(Math.floor((x0 + i) * scale), Math.floor(y * scale), 1, 1).data;
              out.push([data[0] as number, data[1] as number, data[2] as number]);
            }
            return out;
          },
          { x0: from, y: SAMPLE_ROW, width: STRIP },
        );
      return {
        left: await strip(1),
        right: await strip(360 - STRIP - 1),
        centre: [...(await pixel(page, 180, SAMPLE_ROW))],
      };
    };

    const setFore = (drawn: boolean): Promise<void> =>
      page.evaluate((on) => {
        const { renderer } = (window as never as {
          __cosmicJump: { renderer: { scene: { quality: { dropFore: boolean } } } };
        }).__cosmicJump;
        renderer.scene.quality.dropFore = !on;
      }, drawn);

    const away = await sample(180);
    const straddling = await sample(0);
    await setFore(false);
    const bareAway = await sample(180);
    const bare = await sample(0);
    await setFore(true);
    // The same centre pixel with the figure somewhere else entirely, as the
    // reference for "no figure here". Taken last so the samples above are not
    // left measuring a player parked out of position.
    const vacated = await sample(60);

    const difference = (a: number[], b: number[]): number =>
      Math.abs((a[0] as number) - (b[0] as number)) +
      Math.abs((a[1] as number) - (b[1] as number)) +
      Math.abs((a[2] as number) - (b[2] as number));

    /** The strongest column in a strip: how much the figure changed the edge. */
    const strongest = (withFigure: number[][], without: number[][]): number =>
      withFigure.reduce(
        (most, column, index) => Math.max(most, difference(column, without[index] as number[])),
        0,
      );

    // Is the sample row actually on the figure? This compares the centre pixel
    // with the figure there against the same pixel with the figure moved away,
    // which isolates the sprite exactly.
    //
    // It used to compare two different x on the same row - the centre against
    // x 120 - and read any difference as "the figure is here". That held only
    // while the backdrop was flat across the row. Band 0 regained its mid and
    // near layers, both x landed on the same piece of art, and the guard
    // reported the figure missing when the figure was plainly there. Comparing
    // one pixel against itself takes the backdrop out of the measurement.
    expect(
      difference(away.centre, vacated.centre),
      `nothing is drawn at row ${SAMPLE_ROW}: the sample row has drifted off the figure`,
    ).toBeGreaterThan(30);

    // Both edges change at once while crossing: the figure is drawn twice.
    // Measured as a difference, not as brightness - the sprite is artwork and
    // may be darker or lighter than whatever band it is crossing - and with
    // the framing column dropped, so that what is measured is the figure
    // rather than how much of it the column happens to let through. The column
    // runs the full height of its tile now and covers the edges at 85%, which
    // leaves too little of the figure showing to assert a threshold on.
    const bareLeft = strongest(bare.left, bareAway.left);
    const bareRight = strongest(bare.right, bareAway.right);
    expect(bareLeft, "the figure is not drawn at the left edge").toBeGreaterThan(30);
    expect(bareRight, "the figure is not drawn at the right edge").toBeGreaterThan(30);

    // And the column is over the top, so the wrap reads as passing behind it
    // rather than through it.
    //
    // **Measured only where the column actually paints**, which the test finds
    // rather than assumes. The column is not a solid 45 px band: it is art, and
    // on any given row some of its width is transparent. Comparing the
    // strongest column of the strip either way therefore compared whichever
    // column showed the figure best, which with the figure visible through a
    // clear part of the column is no comparison at all.
    //
    // So: the painted columns are the ones the fore layer changes with the
    // figure out of the way, and on those - and only those - the figure has to
    // come through dimmer than it does with the layer dropped. Summed across
    // them rather than taken per column, because a single column can tie when
    // the figure is dark and the column is dark.
    const painted = away.left.map(
      (column, index) => difference(column, bareAway.left[index] as number[]) > 8,
    );
    const paintedRight = away.right.map(
      (column, index) => difference(column, bareAway.right[index] as number[]) > 8,
    );
    // If this ever fails the test has stopped measuring occlusion, which is
    // exactly how the previous version went quiet. Better to say so.
    expect(
      painted.filter(Boolean).length,
      "the framing column paints nothing in the sampled strip at the left edge",
    ).toBeGreaterThan(0);
    expect(
      paintedRight.filter(Boolean).length,
      "the framing column paints nothing in the sampled strip at the right edge",
    ).toBeGreaterThan(0);

    const throughColumn = (
      withFigure: number[][],
      without: number[][],
      mask: boolean[],
    ): number =>
      withFigure.reduce(
        (sum, column, index) =>
          mask[index] === true ? sum + difference(column, without[index] as number[]) : sum,
        0,
      );

    const bareThroughLeft = throughColumn(bare.left, bareAway.left, painted);
    const bareThroughRight = throughColumn(bare.right, bareAway.right, paintedRight);
    expect(
      throughColumn(straddling.left, away.left, painted),
      "the figure is not dimmed by the column at the left edge",
    ).toBeLessThan(bareThroughLeft);
    expect(
      throughColumn(straddling.right, away.right, paintedRight),
      "the figure is not dimmed by the column at the right edge",
    ).toBeLessThan(bareThroughRight);
    // The unoccluded figure still has to be there to be dimmed, or the
    // comparison above is two zeroes.
    expect(bareThroughLeft).toBeGreaterThan(30);
    expect(bareThroughRight).toBeGreaterThan(30);
  });
});

test.describe("the render layer never reaches into the simulation", () => {
  test("a run with the renderer attached produces the headless trace hash", async ({ page }) => {
    await ready(page);

    const result = await page.evaluate(async () => {
      const specifier = "/src/scene/coreForTests.ts";
      const core = (await import(/* @vite-ignore */ specifier)) as typeof import("../src/scene/coreForTests.js");

      const steer = new Int8Array(900);
      for (let i = 0; i < steer.length; i += 1) {
        const phase = Math.floor(i / 23) % 3;
        steer[i] = phase === 0 ? -1 : phase === 1 ? 1 : 0;
      }

      const { game, input, session } = (window as never as {
        __cosmicJump: {
          session: unknown;
          game: {
            arm: (source: unknown, horizon: unknown) => void;
            simulate: (ms: number) => void;
            state: { outcome: string; frame: number };
          };
          input: { stack: { clear: () => void; press: (d: -1 | 1) => void } };
        };
      }).__cosmicJump;
      game.arm(session, session);
      document.body.dataset.screen = "climbing";

      let hash = core.FNV_OFFSET_BASIS;
      let frame = 0;
      let guard = 0;
      while (frame < steer.length && game.state.outcome === "climbing" && guard < steer.length * 400) {
        guard += 1;
        // Drive the real input path, so this is the loop the player uses.
        const direction = steer[frame] as number;
        input.stack.clear();
        if (direction !== 0) input.stack.press(direction as -1 | 1);
        const before = game.state.frame;
        game.simulate(1000 / 60);
        if (game.state.frame === before) {
          // Waiting for a chunk. No frame happened, so nothing is folded, and
          // the trace cannot know a pause ever occurred (amendment 4.1.9).
          await new Promise((resolve) => {
            setTimeout(resolve, 2);
          });
          continue;
        }
        hash = core.foldFrame(hash, game.state as never);
        frame += 1;
        // Let the renderer actually draw, mid-run, every so often.
        if (frame % 60 === 0) await new Promise((r) => requestAnimationFrame(r));
      }

      // Headless last, by which point the run holds every chunk the climb
      // needed, so the two are replaying the same column.
      const headless = core.runTape(session as never, steer);
      return { attached: hash >>> 0, frames: frame, headless };
    });

    expect(result.frames).toBeGreaterThan(100);
    expect(result.headless.starved).toBe(false);
    expect(result.attached).toBe(result.headless.traceHash);
  });
});

test.describe("the degradation ladder", () => {
  test("gives up the render layer in order, and the glass last", async ({ page }) => {
    await ready(page);

    const states = await page.evaluate(() => {
      const { renderer } = (window as never as {
        __cosmicJump: {
          renderer: {
            degrade: (rung: number) => boolean;
            scene: { quality: { dropFore: boolean; dropNear: boolean; flatOnly: boolean } };
            weather: { degraded: boolean };
          };
        };
      }).__cosmicJump;
      const out: { rung: number; engaged: boolean; quality: Record<string, boolean> }[] = [];
      for (let rung = 1; rung <= 6; rung += 1) {
        const engaged = renderer.degrade(rung);
        out.push({
          rung,
          engaged,
          quality: {
            weather: renderer.weather.degraded,
            dropFore: renderer.scene.quality.dropFore,
            dropNear: renderer.scene.quality.dropNear,
            flatOnly: renderer.scene.quality.flatOnly,
          },
        });
      }
      return out;
    });

    expect(states[0]?.quality.weather).toBe(true);
    expect(states[1]?.engaged).toBe(true);
    expect(states[2]?.quality.dropFore).toBe(true);
    expect(states[3]?.quality.dropNear).toBe(true);
    expect(states[4]?.quality.flatOnly).toBe(true);
    // Rung 6 is not the renderer's to give: it is the glass, and it goes last.
    expect(states[5]?.engaged).toBe(false);

    // The framing layer went before the near layer, which went before flat.
    expect(states[2]?.quality.dropNear).toBe(false);
    expect(states[3]?.quality.flatOnly).toBe(false);
  });

  test("still renders a band once it is flat", async ({ page }) => {
    await ready(page);
    await frames(page, 20);
    await page.evaluate(() => {
      const { renderer } = (window as never as {
        __cosmicJump: { renderer: { degrade: (r: number) => boolean } };
      }).__cosmicJump;
      for (let rung = 1; rung <= 5; rung += 1) renderer.degrade(rung);
    });
    await frames(page, 4);

    const field = await pixel(page, 180, 500);
    expect(field[3]).toBe(255);
    // The truth line is the one thing the ladder never takes away.
    const platforms = await visiblePlatforms(page);
    expect(platforms.length).toBeGreaterThan(0);
    const first = platforms[0]!;
    const onTheLine = await pixel(page, first.x + first.width / 2, first.y);
    expect(near([...onTheLine], CUT)).toBe(true);
  });
});
