import { type Page, expect, test } from "@playwright/test";
import { bandIdentityFor, installServer } from "./server.js";

/**
 * The desktop side panels, the thumb controls on a desktop, and the HUD's
 * top-left corner (the desktop panels brief).
 *
 * Everything here is presentation. Nothing in this prompt touches a game rule:
 * `RULES_VERSION` is 13, the golden digest and every trace hash are where
 * Phase 3 left them, and the claims those rest on are made in the suites that
 * already make them. What is asserted here is what a player sees.
 *
 * The four that matter:
 *
 * - **a phone is unchanged.** The panels are gated on an attribute the script
 *   writes, and a narrow window does not get it;
 * - **the tracker shows only bands the climber has stood in.** A chunk carries
 *   the bands ahead of the climber as well as the one they are in, so "what
 *   the client has been told" is the wrong source and the height is the right
 *   one. There is a test for exactly that difference;
 * - **the thumb controls go on a desktop and come back on a touch**;
 * - **the altitude readout and the weapon icon do not overlap**, at one digit
 *   and at four, which is item 6 and is read off the drawing calls rather than
 *   off a screenshot.
 */

const SCALE = 65536;
/** A band, in metres (amendment 1). The same number the client is handed. */
const BAND_METRES = 500;

interface Handle {
  startRun: () => Promise<void>;
  bands: {
    learnBand: (index: number, identity: Record<string, unknown>) => void;
    identity: (index: number) => { name: string };
  };
  game: {
    begin: () => void;
    resnap: () => void;
    currentPhase: string;
    metres: number;
    watch: (source: unknown, steer: Int8Array, horizon: unknown) => void;
    arm: (source: unknown, horizon: unknown, identity?: { factionId?: number }) => void;
    state: Record<string, number>;
  };
  session: unknown;
  renderer: { playerSprite: { selected: { name: string } | null } };
  panels: {
    showRunEnd: (run: { metres: number; newBest: boolean }) => Promise<void>;
    refresh: () => Promise<void>;
  };
}

const ready = async (
  page: Page,
  options: Parameters<typeof installServer>[1] = {},
  path = "/play",
): Promise<Awaited<ReturnType<typeof installServer>>> => {
  const log = await installServer(page, options);
  await page.goto(path);
  await page.waitForFunction(() => Boolean((window as never as { __cosmicJump?: unknown }).__cosmicJump));
  return log;
};

/** Opens a run and leaves the game on the climb screen. */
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

/**
 * Teleports the climber to an altitude, telling the client about the bands the
 * way a chunk does. `learn` is which bands are named, so a test can hand over
 * more than the climber has reached - which is what a chunk really does.
 */
const flyTo = async (page: Page, metres: number, learn?: readonly number[]): Promise<void> => {
  const band = Math.floor(metres / BAND_METRES);
  const named = learn ?? [Math.max(0, band - 1), band, band + 1];
  await page.evaluate(
    (entries) => {
      const { bands } = (window as never as { __cosmicJump: Handle }).__cosmicJump;
      for (const entry of entries) bands.learnBand(entry.index, entry.identity);
    },
    named.map((index) => ({ index, identity: bandIdentityFor(index) })),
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

/** The panels look at the climb twice a second, so give them a beat. */
const settle = (page: Page): Promise<void> => page.waitForTimeout(900);

const segments = (page: Page): Promise<number[]> =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>("#tracker .tracker-seg")].map((seg) =>
      Number(seg.dataset.band),
    ),
  );

/* ------------------------------------------------- where the panels appear */

test.describe("the side panels", () => {
  test("appear beside the column on a wide desktop screen", async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await ready(page);
    await climbing(page);

    expect(await page.evaluate(() => document.body.dataset.panels)).toBe("on");
    await expect(page.locator("#side-left")).toBeVisible();
    await expect(page.locator("#side-right")).toBeVisible();

    // Beside it, never over it: the column is the game and the panels are the
    // margins.
    const column = await page.locator("#view").boundingBox();
    const left = await page.locator("#side-left").boundingBox();
    const right = await page.locator("#side-right").boundingBox();
    expect(column).not.toBeNull();
    expect(left!.x + left!.width).toBeLessThanOrEqual(column!.x + 1);
    expect(right!.x).toBeGreaterThanOrEqual(column!.x + column!.width - 1);
    // Wide enough to read.
    expect(left!.width).toBeGreaterThanOrEqual(240);
  });

  test("never reach the mute button in the corner", async ({ page }) => {
    await page.setViewportSize({ width: 1200, height: 800 });
    await ready(page);
    await climbing(page);

    const sound = await page.locator("#sound").boundingBox();
    const right = await page.locator("#side-right").boundingBox();
    expect(sound).not.toBeNull();
    expect(right).not.toBeNull();
    // The panel starts below it, so they cannot collide at any width.
    expect(right!.y).toBeGreaterThanOrEqual(sound!.y + sound!.height);
  });

  test("are not drawn on a phone, which looks exactly as it did", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await ready(page);
    await climbing(page);

    expect(await page.evaluate(() => document.body.dataset.panels)).toBe("off");
    await expect(page.locator("#side-left")).toBeHidden();
    await expect(page.locator("#side-right")).toBeHidden();
  });

  test("are not drawn in a narrow window on a desktop", async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 900 });
    await ready(page);
    await climbing(page);
    expect(await page.evaluate(() => document.body.dataset.panels)).toBe("off");
  });

  /**
   * The bug the owner found on the published build.
   *
   * Their PC reports a coarse pointer and no hover and has a mouse, so the
   * first rule - a hovering fine pointer - was told "this is a phone" about a
   * 2,000 px window with 740 px going spare at each side, and left the margins
   * black with the thumb controls still in them. A wide window with no touch
   * in it is a desktop whatever the browser says about its pointer.
   */
  test.describe("on a wide window that reports no mouse at all", () => {
    test.use({ hasTouch: true });

    test("are still drawn, until something is actually touched", async ({ page }) => {
      await page.setViewportSize({ width: 2000, height: 987 });
      await ready(page);
      await climbing(page);

      expect(
        await page.evaluate(() => matchMedia("(any-pointer: fine)").matches),
        "this browser reports no fine pointer, like the owner's",
      ).toBe(false);
      expect(await page.evaluate(() => document.body.dataset.panels)).toBe("on");
      await expect(page.locator("#side-left")).toBeVisible();
      await expect(page.locator("#steer-left")).toBeHidden();

      // And a finger settles it: this is a touchscreen after all.
      await page.evaluate(() => {
        window.dispatchEvent(new Event("touchstart"));
      });
      await expect(page.locator("#steer-left")).toBeVisible();
      await expect(page.locator("#side-left")).toBeHidden();
    });
  });

  test("are not drawn behind the invite gate", async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await ready(page, { invite: "open-sesame" });
    await page.waitForFunction(() => document.body.dataset.gate === "on");
    await expect(page.locator("#side-left")).toBeHidden();
    await expect(page.locator("#sky")).toBeHidden();
  });
});

/* ------------------------------------------------------------- the tracker */

test.describe("the band tracker", () => {
  test("shows the bands the climber has stood in, and a ? above them", async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await ready(page);
    await climbing(page);
    await flyTo(page, 1100);
    await settle(page);

    expect(await segments(page)).toEqual([0, 1, 2]);
    await expect(page.locator("#tracker .tracker-cap")).toHaveText("?");
  });

  test("shows no band the chunks know about but the climber has not reached", async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await ready(page);
    await climbing(page);

    // A chunk carries the bands its rows fall in, which runs ahead of the
    // climber: the client is told about six bands here and the climber is in
    // the second. The tracker must show two.
    await flyTo(page, 600, [0, 1, 2, 3, 4, 5]);
    await settle(page);

    expect(await segments(page)).toEqual([0, 1]);
  });

  test("records nothing from a replay of somebody else's climb", async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await ready(page);
    await climbing(page);
    await flyTo(page, 600, [0, 1, 2, 3, 4, 5]);
    await settle(page);

    // Watch a short tape back. Its height is not the reader's, so the marker
    // goes away and nothing new is written: otherwise watching the top of the
    // leaderboard would be a way of reading the top of the climb.
    await page.evaluate(() => {
      const cosmicJump = (window as never as { __cosmicJump: Handle }).__cosmicJump;
      cosmicJump.game.watch(cosmicJump.session, new Int8Array(40), cosmicJump.session);
    });
    await page.evaluate(() => {
      const { game } = (window as never as { __cosmicJump: Handle }).__cosmicJump;
      const state = game.state;
      state.origin = -(2600 * 10);
      state.minY = state.y ?? 0;
      game.resnap();
    });
    await settle(page);

    expect(await segments(page)).toEqual([0, 1]);
    expect(
      await page.evaluate(() => document.querySelector<HTMLElement>(".tracker-at")?.hidden),
    ).toBe(true);
  });
});

/* -------------------------------------------------------- the right panel */

test.describe("the side board", () => {
  const rows = Array.from({ length: 12 }, (_unused, index) => ({
    rank: index + 1,
    nickname: `Climber ${index + 1}`,
    metres: 1200 - index * 70,
    frames: 3000 + index * 60,
    summited: false,
    runId: `run-${index + 1}`,
    at: 0,
  }));

  test("shows ten rows, and says what is needed to make the board", async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await ready(page, { daily: rows });
    await climbing(page);
    await settle(page);

    await expect(page.locator("#side-board .side-rows li")).toHaveCount(10);
    // This device has never climbed, so it is measured against the lowest
    // listed score - rank 12, at 430 m.
    await expect(page.locator("#side-stats")).toContainText("431 m to make the board");
  });

  test("is not fetched again while a run is on", async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    const log = await ready(page, { daily: rows });
    await climbing(page);
    await settle(page);

    const before = log.boards.length;
    await flyTo(page, 1400);
    await page.waitForTimeout(1600);
    expect(log.boards.length, "no board is fetched mid-climb").toBe(before);
  });

  test("shows nothing at all in the feed for a climb nobody has played", async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await ready(page, { daily: rows });
    await climbing(page);
    await settle(page);
    // No placeholder, no "nothing yet", no invented row.
    await expect(page.locator("#side-highlights")).toBeEmpty();
  });
});

/* -------------------------------------------------- the highlights feed */

test.describe("the highlights feed", () => {
  const rows = [
    { rank: 1, nickname: "Pip", metres: 4120, frames: 7310, summited: true, runId: "r-1", at: 0 },
    { rank: 2, nickname: "Rook", metres: 3870, frames: 6980, summited: false, runId: "r-2", at: 0 },
  ];

  /** Newest first, as the route sends them. */
  const lately = (now: number) => [
    { name: "Ada", named: false, metres: 1180, frames: 2890, summited: false, at: now - 60_000, runId: "r-9" },
    { name: "Rook", named: false, metres: 3870, frames: 6980, summited: false, at: now - 7_200_000, runId: "r-2" },
    { name: "Pip", named: false, metres: 4120, frames: 7310, summited: true, at: now - 172_800_000, runId: "r-1" },
  ];

  const open = async (page: Page): Promise<Awaited<ReturnType<typeof installServer>>> => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    const log = await ready(page, { daily: rows, highlights: lately(Date.now()) });
    await climbing(page);
    await settle(page);
    return log;
  };

  test("lists the newest climbs, with how long ago each one was", async ({ page }) => {
    await open(page);
    const items = page.locator("#side-highlights .side-lately li");
    await expect(items).toHaveCount(3);
    await expect(items.nth(0)).toContainText("Ada");
    await expect(items.nth(0)).toContainText("1180 m");
    await expect(items.nth(0)).toContainText("1m ago");
    await expect(items.nth(1)).toContainText("2h ago");
    await expect(items.nth(2)).toContainText("2d ago");
  });

  test("marks a climb that is on the board with that board row's own rank", async ({ page }) => {
    await open(page);
    const items = page.locator("#side-highlights .side-lately li");
    // Ada's climb is on no board row, so it is marked with nothing.
    await expect(items.nth(0)).not.toHaveAttribute("data-rank", /.*/);
    await expect(items.nth(1)).toHaveAttribute("data-rank", "2");
    await expect(items.nth(1)).toContainText("#2");
    await expect(items.nth(2)).toHaveAttribute("data-rank", "1");
    await expect(items.nth(2)).toContainText("#1");
  });

  /**
   * Amendment 4.2 rules out leaderboard text as a place the ending may be
   * announced, and this feed sits under a leaderboard. Pip's climb reached the
   * top: it wears the crown the boards already draw, and the feed says nothing.
   */
  test("says nothing in words about a climb that reached the top", async ({ page }) => {
    await open(page);
    const feed = page.locator("#side-highlights");
    await expect(feed.locator('.lately-metres[data-summited="yes"]')).toHaveCount(1);
    for (const word of ["summit", "top", "crown", "finish"]) {
      await expect(feed, `the feed must not say "${word}"`).not.toContainText(word, {
        ignoreCase: true,
      });
    }
  });

  test("is not fetched again while a run is on", async ({ page }) => {
    const log = await open(page);
    const before = log.boards.filter((board) => board.kind === "highlights").length;
    expect(before, "fetched once as the page came up").toBeGreaterThan(0);
    await flyTo(page, 1400);
    await page.waitForTimeout(1600);
    expect(log.boards.filter((board) => board.kind === "highlights").length).toBe(before);
  });

  test("reads the climb being played, and never another", async ({ page }) => {
    const log = await open(page);
    // Cosmic Jump's first climb is sent as no climb at all, exactly as its
    // board is, so a server built before this route still answers.
    for (const board of log.boards.filter((entry) => entry.kind === "highlights")) {
      expect(board.mode).toBeNull();
    }
  });
});

/* ----------------------------------------------------- the thumb controls */

test.describe("the on-screen controls", () => {
  test("are not drawn on a desktop", async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await ready(page);
    await climbing(page);

    expect(await page.evaluate(() => document.body.dataset.pointer)).toBe("fine");
    await expect(page.locator("#steer-left")).toBeHidden();
    await expect(page.locator("#steer-right")).toBeHidden();
    await expect(page.locator("#fire")).toBeHidden();
  });

  test("come back for the session as soon as a touch arrives", async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await ready(page);
    await climbing(page);

    await page.evaluate(() => {
      // A touchscreen laptop: the buttons are what a finger needs, so the
      // first touch anywhere brings them back.
      window.dispatchEvent(new Event("touchstart"));
    });
    await expect(page.locator("#steer-left")).toBeVisible();
    expect(await page.evaluate(() => document.body.dataset.pointer)).toBe("touch");
  });

  test("stay exactly where they were on a phone", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await ready(page);
    await climbing(page);
    /**
     * A browser the suite drives has a mouse, so this reaches a phone's state
     * the way a phone does: by being touched. On a real phone there is no
     * hovering pointer to begin with and the controls are never hidden at all;
     * here the first touch is what puts the page in that state, and it is the
     * same attribute either way.
     */
    await page.evaluate(() => {
      window.dispatchEvent(new Event("touchstart"));
    });

    await expect(page.locator("#steer-left")).toBeVisible();
    await expect(page.locator("#fire")).toBeVisible();
    const canvas = await page.locator("#view").boundingBox();
    const fire = await page.locator("#fire").boundingBox();
    // The world still sits entirely above the controls, which is what the
    // 136 px reservation is for.
    expect(canvas!.y + canvas!.height).toBeLessThanOrEqual(fire!.y + 1);
  });
});

/* --------------------------------------------------------- the HUD corner */

/**
 * The altitude readout against the weapon icon (item 6).
 *
 * Read off the **drawing calls**, not off the pixels: the HUD is drawn over a
 * column where weather moves every frame, so a patch of canvas under the icon
 * changes whether or not the icon is there. The number's box is measured with
 * the font the renderer set, which is the only honest way to know how wide
 * four digits are.
 */
const hudBoxes = (page: Page) =>
  page.evaluate(async () => {
    const { game } = (window as never as { __cosmicJump: Handle }).__cosmicJump;
    const proto = CanvasRenderingContext2D.prototype as unknown as {
      fillText: (...args: unknown[]) => void;
      drawImage: (...args: unknown[]) => void;
      strokeRect: (...args: unknown[]) => void;
    };
    const realText = proto.fillText;
    const realImage = proto.drawImage;
    const realStroke = proto.strokeRect;
    const texts: { x: number; y: number; w: number; ascent: number; font: string }[] = [];
    const icons: { x: number; y: number; w: number; h: number }[] = [];

    proto.fillText = function patched(this: CanvasRenderingContext2D, ...args: unknown[]): void {
      const [content, x, y] = args as [string, number, number];
      const box = this.measureText(content);
      texts.push({ x, y, w: box.width, ascent: box.actualBoundingBoxAscent, font: this.font });
      realText.apply(this as never, args as never);
    };
    proto.drawImage = function patched(this: unknown, ...args: unknown[]): void {
      const rect =
        args.length === 5
          ? (args.slice(1) as number[])
          : args.length === 9
            ? (args.slice(5) as number[])
            : null;
      if (rect !== null) {
        const [x, y, w, h] = rect as [number, number, number, number];
        // The weapon icon's own box: 22 x 22, and nothing else on the HUD is.
        if (w === 22 && h === 22) icons.push({ x, y, w, h });
      }
      realImage.apply(this as never, args as never);
    };
    proto.strokeRect = function patched(this: unknown, ...args: unknown[]): void {
      // The same box, outlined, which is what the HUD draws while the weapon's
      // icon frame is still being fetched. It is inset by half a pixel, so the
      // box it stands for is the whole 22.
      const [x, y, w, h] = args as [number, number, number, number];
      if (w === 21 && h === 21) icons.push({ x: x - 0.5, y: y - 0.5, w: 22, h: 22 });
      realStroke.apply(this as never, args as never);
    };

    try {
      game.resnap();
      await new Promise<void>((resolve) => {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => resolve());
        });
      });
    } finally {
      proto.fillText = realText;
      proto.drawImage = realImage;
      proto.strokeRect = realStroke;
    }
    return { texts, icons };
  });

test.describe("the top-left HUD", () => {
  for (const [name, height] of [
    ["one digit", 4],
    ["four digits", 4200],
  ] as const) {
    test(`keeps the weapon icon clear of the altitude readout at ${name}`, async ({ page }) => {
      await page.setViewportSize({ width: 1920, height: 1080 });
      await ready(page);
      await climbing(page);
      // A faction, so there is a weapon to draw an icon for at all, and back
      // on to the climb screen - the readout is only drawn while climbing.
      await page.evaluate(() => {
        const cosmicJump = (window as never as { __cosmicJump: Handle }).__cosmicJump;
        cosmicJump.game.arm(cosmicJump.session, cosmicJump.session, { factionId: 1 });
        cosmicJump.game.begin();
      });
      await page.waitForFunction(() => document.body.dataset.screen === "climbing");
      await flyTo(page, height);

      const { texts, icons } = await hudBoxes(page);
      // The readout is the 46 px one. Nothing else on the HUD is set in it.
      const readout = texts.find((entry) => entry.font.includes("46px"));
      expect(readout, "the altitude readout was drawn").toBeDefined();
      expect(icons.length, "the weapon icon was drawn").toBeGreaterThan(0);

      const number = {
        left: readout!.x,
        right: readout!.x + readout!.w,
        top: readout!.y - readout!.ascent,
        bottom: readout!.y,
      };
      for (const icon of icons) {
        const overlaps =
          icon.x < number.right &&
          icon.x + icon.w > number.left &&
          icon.y < number.bottom &&
          icon.y + icon.h > number.top;
        expect(
          overlaps,
          `the icon at ${icon.x},${icon.y} is clear of the ${name} readout`,
        ).toBe(false);
      }
    });
  }
});

/* ------------------------------------------------------------ between runs */

test.describe("between runs", () => {
  /** The game-over screen, with the panels in their expanded state. */
  const gameOver = async (page: Page, metres: number, newBest: boolean): Promise<void> => {
    await page.evaluate(
      async (run) => {
        const { panels } = (window as never as { __cosmicJump: Handle }).__cosmicJump;
        document.body.dataset.screen = "result";
        window.dispatchEvent(new Event("resize"));
        await panels.showRunEnd(run);
      },
      { metres, newBest },
    );
  };

  test("shows the run against the best, and the equipped skin", async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await ready(page);
    await climbing(page);
    await gameOver(page, 1284, true);

    await expect(page.locator("#side-left")).toBeVisible();
    await expect(page.locator("#side-extra .side-run-value")).toContainText("1");
    await expect(page.locator("#side-extra .side-run-note")).toHaveText("A new best");
    // The equipped skin, by the name the character picker shows.
    const skin = await page.evaluate(
      () =>
        (window as never as { __cosmicJump: Handle }).__cosmicJump.renderer.playerSprite.selected
          ?.name ?? "",
    );
    if (skin !== "") await expect(page.locator("#side-extra .side-skin-name")).toHaveText(skin);
  });

  test("leaves room for the result screen between the two panels", async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await ready(page);
    await climbing(page);
    await gameOver(page, 400, false);

    // The game-over screen is narrowed to the column, so the panels sit beside
    // it rather than being covered by it.
    const result = await page.locator("#result").boundingBox();
    const left = await page.locator("#side-left").boundingBox();
    const right = await page.locator("#side-right").boundingBox();
    expect(result).not.toBeNull();
    expect(left!.x + left!.width).toBeLessThanOrEqual(result!.x + 1);
    expect(right!.x).toBeGreaterThanOrEqual(result!.x + result!.width - 1);
    // And everything the Y2 badge lines sit in is still inside it.
    await expect(page.locator("#result #climber-earned")).toHaveCount(1);
    await expect(page.locator("#result #summit-panel")).toHaveCount(1);
  });

  test("shows no wallet card for a player who has not connected one", async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await ready(page);
    await climbing(page);
    await gameOver(page, 400, false);
    // No prompt, no empty slot, no nag: a wallet is optional.
    await expect(page.locator("#side-extra .side-card")).toHaveCount(0);
  });
});

/* ------------------------------------------------------------- Yeti Jump */

test.describe("Yeti Jump", () => {
  const WALLET = `0x${"ab".repeat(32)}`;

  test("shows its own board in the side panel, never Cosmic Jump's", async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    const log = await ready(
      page,
      {
        wallets: true,
        sessionAddress: WALLET,
        yetiBoard: {
          all: [
            {
              rank: 1,
              address: WALLET,
              name: "lofi.sui",
              named: true,
              metres: 980,
              frames: 4000,
              summited: false,
              runId: "yeti-1",
              at: 0,
            },
          ],
        },
      },
      "/yeti/play",
    );
    await climbing(page);
    await settle(page);

    await expect(page.locator("#side-board")).toContainText("lofi.sui");
    expect(
      log.boards.some((board) => board.kind === "daily" || board.kind === "monthly"),
      "no Cosmic Jump board is read in Yeti Jump",
    ).toBe(false);
    expect(log.boards.some((board) => board.kind === "yeti")).toBe(true);
  });

  test("shows badge progress in the stats, and names no badge", async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await ready(
      page,
      {
        wallets: true,
        sessionAddress: WALLET,
        yetiProfile: {
          address: WALLET,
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
      },
      "/yeti/play",
    );
    await climbing(page);
    await settle(page);

    await expect(page.locator("#side-stats")).toContainText("7 / 10 runs to your badge");
    // The cabinet's own name for the badge is the server's and belongs on the
    // profile; the stat line says only how far there is to go.
    await expect(page.locator("#side-stats")).not.toContainText("A Badge");
  });
});

/* ------------------------------------------------ what the panels look like */

/**
 * The drawn panels (prompt G1).
 *
 * The restyle is a stylesheet's business and is checked by eye against the
 * design, in `panels-shots.spec.ts`. What is checked here is the handful of
 * things the stylesheet cannot draw on its own, because the script has to say
 * which row or which section they belong to - and each of them would fail
 * silently, as a panel that is merely a little plainer than it should be.
 */
test.describe("the drawn panels", () => {
  const rows = Array.from({ length: 12 }, (_unused, index) => ({
    rank: index + 1,
    nickname: `Climber ${index + 1}`,
    metres: 1200 - index * 70,
    frames: 3000 + index * 60,
    summited: false,
    runId: `run-${index + 1}`,
    at: 0,
  }));

  test("marks the band the climber is in, and moves the mark as they climb", async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await ready(page);
    await climbing(page);
    await flyTo(page, 1100);
    await settle(page);

    const here = page.locator("#tracker .tracker-seg[data-here='yes']");
    await expect(here).toHaveCount(1);
    await expect(here).toHaveAttribute("data-band", "2");

    // Down into a band already on the rail. The rail is not rebuilt - it only
    // ever grows - so the mark has to follow the height on the panels' own
    // tick rather than on a redraw.
    await flyTo(page, 600);
    await settle(page);
    await expect(here).toHaveCount(1);
    await expect(here).toHaveAttribute("data-band", "1");
  });

  test("puts a medal on the top three and on nobody else", async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await ready(page, { daily: rows });
    await climbing(page);
    await settle(page);

    await expect(page.locator("#side-board .side-rows li[data-medal]")).toHaveCount(3);
    expect(
      await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>("#side-board .side-rows li")].map(
          (row) => row.dataset.medal ?? "",
        ),
      ),
    ).toEqual(["1", "2", "3", "", "", "", "", "", "", ""]);
  });

  test("tags the reader's own row and dots the jump down to it", async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await ready(page, { daily: rows, dailyBest: rows[11] });
    await climbing(page);
    await settle(page);

    // Ten rows, the dots, and the reader's own row pulled up under them.
    await expect(page.locator("#side-board .side-rows > li")).toHaveCount(12);
    await expect(page.locator("#side-board .side-rows .side-gap .side-gap-dot")).toHaveCount(3);
    const mine = page.locator("#side-board .side-rows li.mine");
    await expect(mine).toHaveCount(1);
    await expect(mine.locator(".side-you")).toHaveText("You");
    await expect(mine).toContainText("Climber 12");
  });

  test("draws the keyboard hint as the keys the game really listens for", async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await ready(page);
    await climbing(page);
    await settle(page);

    // The first key bound to each job, which is what the hint has always
    // said. The second way of doing it is the guide's business, not a
    // three-word line's.
    const caps = page.locator("#side-hint .cap");
    expect(await caps.allTextContents()).toEqual(["←", "→", "Space"]);
    await expect(page.locator("#side-hint")).toContainText("move");
    await expect(page.locator("#side-hint")).toContainText("fire");
  });

  test("gives each edition its own furniture", async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await ready(page);
    await climbing(page);
    await settle(page);

    // Cosmic Jump's vine hangs off the tracker, and nothing out here is iced.
    await expect(page.locator("#tracker .tracker-hanging")).toHaveCount(1);
    await expect(page.locator(".side .card-snow")).toHaveCount(0);
  });

  test("ices Yeti Jump's panels instead", async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await ready(
      page,
      {
        yetiBoard: {
          all: [
            {
              rank: 1,
              address: `0x${"ab".repeat(32)}`,
              name: "lofi.sui",
              named: true,
              metres: 980,
              frames: 4000,
              summited: false,
              runId: "yeti-1",
              at: 0,
            },
          ],
        },
      },
      "/yeti/play",
    );
    await climbing(page);
    await settle(page);

    await expect(page.locator("#tracker .tracker-hanging")).toHaveCount(0);
    // Snow over the tracker and over the board; the feed is empty here, and
    // an empty card is not drawn at all.
    await expect(page.locator(".side .card-snow")).toHaveCount(2);
    await expect(page.locator(".side-title .plaque-drip svg")).toHaveCount(2);
    await expect(page.locator("#tracker .tracker-foot-label")).toHaveText("Base camp");
  });
});
