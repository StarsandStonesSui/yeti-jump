import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Page, type TestInfo, expect, test } from "@playwright/test";
import { installServer } from "./server.js";

/**
 * Millhouse, the Baguette, and where a held weapon sits (Phase 3I).
 *
 * Three decisions are drawn rather than simulated, so three things have to be
 * checked on a real canvas rather than in a unit test:
 *
 * - **decision D**, the two-frame attack: `attack_1` for the first four
 *   frames of the window and `attack_2` for the rest, with the loaf leaving
 *   on the frame the simulation says it does either way;
 * - **decision B**, the loaf spinning end over end in the air;
 * - **decisions E and J**, no held weapon on Millhouse at all, and on every
 *   other character a held weapon that moves with the pose because it is
 *   placed from the pose's own hand.
 *
 * `weapons.spec.ts` already climbs as Milly and reproduces the headless trace
 * hash, which is the statement that none of this reaches the simulation.
 */

const SCALE_FX = 65536;
/** Squids: two hit points, so one baguette defeats one. */
const ENEMY_PER_MILLE = 200;
/** Frames of the eight-frame attack window the wind-up is shown for. */
const WINDUP = 4;

const manifest = JSON.parse(
  readFileSync(new URL("../public/player/characters.json", import.meta.url), "utf8"),
) as {
  characters: {
    id: string;
    name: string;
    faction: number;
    poses: Record<string, string>;
    grips?: Record<string, { x: number; y: number; angle: number }>;
  }[];
};

const millhouse = manifest.characters.find((c) => c.id === "millhouse");

interface Handle {
  startRun: () => Promise<void>;
  session: { pump: (chunk: number, frame: number) => void };
  game: {
    resnap: () => void;
    arm: (
      source: unknown,
      horizon: unknown,
      identity?: { factionId?: number; characterId?: string },
    ) => void;
    simulate: (ms: number) => void;
    state: Record<string, number> & { outcome: string; projectiles: { kind: number }[] };
    column: {
      topIndex: number;
      currentChunk: number;
      ensureRow: (index: number) => boolean;
      rows: Record<number, Record<string, unknown>>;
    };
  };
  input: { fire: { press: (by: string) => void; clear: () => void } };
  renderer: {
    lastPose: string;
    weaponArt: { ready: boolean; has: (id: string, frame: string) => boolean };
    playerSprite: {
      characters: { id: string }[];
      select: (id: string) => Promise<void>;
      hasPose: (pose: string) => boolean;
    };
  };
}

const open = async (page: Page, factionId: number, characterId: string): Promise<void> => {
  await installServer(page, {
    enemyPerMille: ENEMY_PER_MILLE,
    enemyCumulative: [0, 100, 100, 100],
  });
  await page.goto("/play");
  await page.waitForFunction(() => Boolean((window as never as { __cosmicJump?: unknown }).__cosmicJump));
  await page.evaluate(async () => {
    await (window as never as { __cosmicJump: Handle }).__cosmicJump.startRun();
  });
  await page.waitForFunction(
    () => (window as never as { __cosmicJump: Handle }).__cosmicJump.renderer.weaponArt.ready,
  );
  await page.waitForFunction(
    () =>
      (window as never as { __cosmicJump: Handle }).__cosmicJump.renderer.playerSprite.characters.length >
      0,
  );
  await page.evaluate(
    async ({ faction, character }) => {
      const { game, session, renderer } = (window as never as { __cosmicJump: Handle }).__cosmicJump;
      await renderer.playerSprite.select(character);
      game.arm(session, session as unknown, { factionId: faction, characterId: character });
    },
    { faction: factionId, character: characterId },
  );
};

const grow = (page: Page, rows: number): Promise<void> =>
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

/**
 * A Squid on row 12, with the climber parked just above and beside it.
 *
 * `apart` is how far across the screen the two stand. The default puts them
 * close, which is what the pose tests want - a shot crosses the gap in three
 * frames and the window can be watched without the enemy moving. The spin
 * screenshot asks for a long gap instead, because a loaf that has already
 * landed cannot be photographed in the air.
 */
const plantSquid = (page: Page, where = { rung: 150, player: 120 }): Promise<void> =>
  page.evaluate(
    ({ scale, rung, player }) => {
      const { game } = (window as never as { __cosmicJump: Handle }).__cosmicJump;
      const row = game.column.rows[12] as { y: number } | undefined;
      if (!row) throw new Error("row 12 was not generated");
      game.column.rows[12] = { ...row, type: 0, x: rung, enemy: { type: 1, side: 0 } };
      const origin = game.state.origin as number;
      game.state.x = player * scale;
      game.state.y = (row.y - 24 - origin) * scale;
      game.state.cameraY = (row.y - 200 - origin) * scale;
      game.state.minY = game.state.y;
      game.state.nextRow = 0;
      document.body.dataset.screen = "climbing";
      game.resnap();
    },
    { scale: SCALE_FX, rung: where.rung, player: where.player },
  );

/** Two rendered frames, so a decode started by the first has landed. */
const settle = async (page: Page): Promise<void> => {
  for (let i = 0; i < 2; i += 1) {
    await page.evaluate(
      () =>
        new Promise((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(resolve));
        }),
    );
    await page.waitForTimeout(120);
  }
};

/**
 * Records every five-argument drawImage **in the canvas's own coordinates**.
 *
 * The held weapon is drawn inside a translate-and-rotate that puts the origin
 * on the hand, so its raw arguments are the same numbers in every pose - they
 * are the weapon's grip offset and nothing else. What moves is the transform,
 * so the transform is what has to be read: `e` and `f` of the current matrix
 * are the hand itself, which is exactly the point decision J places.
 */
const spyOnDraws = (page: Page): Promise<void> =>
  page.evaluate(() => {
    const spied = window as never as {
      __drawn: { x: number; y: number; w: number; h: number }[];
    };
    spied.__drawn = [];
    const proto = CanvasRenderingContext2D.prototype as unknown as {
      drawImage: (...args: number[]) => void;
      getTransform: () => DOMMatrix;
    };
    const real = proto.drawImage;
    proto.drawImage = function patched(...args: number[]): void {
      if (args.length === 5) {
        const m = (this as unknown as { getTransform: () => DOMMatrix }).getTransform();
        // `w` and `h` are the **asked-for** size, in the local space, because
        // that is what identifies a draw: a rotated transform scales them by
        // a cosine and two poses of one weapon would stop looking alike.
        spied.__drawn.push({ x: m.e, y: m.f, w: args[3] as number, h: args[4] as number });
      }
      real.apply(this, args);
    };
  });

const drawnBoxes = (page: Page): Promise<{ x: number; y: number; w: number; h: number }[]> =>
  page.evaluate(() => (window as never as { __drawn: never[] }).__drawn);

/**
 * Where the owner's copies of these screenshots go.
 *
 * They are attached to the run as well, which is how every other spec hands
 * one over, but an attachment lives inside a Playwright report and the brief
 * asks for pictures the owner can look at. A folder of named PNGs is that.
 */
const SHOTS = new URL("../../../artifacts/3i-screens/", import.meta.url).pathname.replace(
  /^\/([A-Za-z]:)/,
  "$1",
);

const shot = async (page: Page, testInfo: TestInfo, name: string): Promise<void> => {
  const body = await page.locator("#view").screenshot();
  await testInfo.attach(`${name}.png`, { body, contentType: "image/png" });
  mkdirSync(SHOTS, { recursive: true });
  writeFileSync(join(SHOTS, `${name}.png`), body);
};

test.describe("Millhouse and the Milly faction", () => {
  test("is the seventh character in the picker, and the only one with a two-frame attack", async ({
    page,
  }) => {
    await installServer(page);
    await page.goto("/play");
    await page.waitForFunction(() =>
      Boolean((window as never as { __cosmicJump?: unknown }).__cosmicJump),
    );
    await page.waitForFunction(
      () =>
        (window as never as { __cosmicJump: Handle }).__cosmicJump.renderer.playerSprite.characters
          .length > 0,
    );

    // Seven choosable characters on Cosmic Jump's start screen, and Millhouse
    // by name among them. A character belonging to a climb of its own is not
    // one of them (amendment 6): Lofi has a faction and is Yeti Jump's.
    const choosable = manifest.characters.filter(
      (c) => c.faction > 0 && (c as { climbs?: number[] }).climbs === undefined,
    );
    expect(choosable).toHaveLength(7);
    await expect(page.locator("#character-list [data-character]")).toHaveCount(7);
    const option = page.locator('[data-character="millhouse"]');
    await expect(option).toHaveCount(1);
    await expect(option.locator(".character-name")).toHaveText("Millhouse");
    await expect(option.locator("img")).toHaveAttribute("src", /millhouse\/neutral[.]webp/);

    // His two attack frames are shipped, and nobody else's are: decision D
    // accepts them for any character and only he has delivered them.
    expect(Object.keys(millhouse?.poses ?? {}).sort()).toEqual([
      "attack_1",
      "attack_2",
      "falling",
      "hit",
      "neutral",
      "rising",
      "summit",
    ]);
    for (const character of manifest.characters) {
      if (character.id === "millhouse") continue;
      expect(character.poses.attack_1, `${character.id} attack_1`).toBeUndefined();
      expect(character.poses.attack_2, `${character.id} attack_2`).toBeUndefined();
    }
  });

  test("shows the wind-up, then the throw, and the loaf leaves on the simulation's frame", async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await open(page, 7, "millhouse");
    await grow(page, 40);
    await plantSquid(page);
    await settle(page);

    // Hold fire and watch the pose through one whole attack window, frame by
    // frame, recording what was drawn and when a projectile appeared.
    const windows: { action: number; pose: string; shots: number; inAir: number }[] =
      await page.evaluate(async () => {
        const { game, input, renderer } = (window as never as { __cosmicJump: Handle }).__cosmicJump;
        const seen: { action: number; pose: string; shots: number; inAir: number }[] = [];
        input.fire.press("test");
        for (let guard = 0; guard < 600 && seen.length < 10; guard += 1) {
          const before = game.state.frame as number;
          game.simulate(1000 / 60);
          if ((game.state.frame as number) === before) {
            await new Promise((resolve) => {
              setTimeout(resolve, 2);
            });
            continue;
          }
          await new Promise((r) => requestAnimationFrame(r));
          const action = game.state.action as number;
          if (action < 0) continue;
          seen.push({
            action,
            pose: renderer.lastPose,
            shots: game.state.shots as number,
            inAir: game.state.projectiles.length,
          });
        }
        input.fire.clear();
        return seen;
      });

    expect(windows.length, "the attack window should have been observed").toBeGreaterThan(5);
    for (const frame of windows) {
      const expected = frame.action < WINDUP ? "attack_1" : "attack_2";
      expect(frame.pose, `action frame ${frame.action}`).toBe(expected);
    }
    // Both drawings were actually on screen, not just one of them.
    expect(windows.some((f) => f.pose === "attack_1"), "the wind-up showed").toBe(true);
    expect(windows.some((f) => f.pose === "attack_2"), "the throw showed").toBe(true);

    // **The loaf leaves on the simulation's own frame, not on the drawing's.**
    // The first observed frame of the window already has a shot in the air,
    // which is the whole of "the two frames are drawing only": the throw
    // happened on action frame 0, while the wind-up was still showing.
    expect(windows[0]?.action).toBe(0);
    expect(windows[0]?.shots, "the shot is spent on frame 0 of the window").toBeGreaterThan(0);
    expect(windows[0]?.inAir, "and the baguette is already flying").toBeGreaterThan(0);
  });

  test("screenshots the wind-up, the throw and the loaf mid-spin", async ({ page }, testInfo) => {
    test.setTimeout(60_000);
    await open(page, 7, "millhouse");
    await grow(page, 40);
    await plantSquid(page);
    await settle(page);

    await shot(page, testInfo, "millhouse-equipped");

    /** Steps the simulation to a given frame of the attack window and draws. */
    const atAction = (want: number): Promise<string> =>
      page.evaluate(async (target) => {
        const { game, input, renderer } = (window as never as { __cosmicJump: Handle }).__cosmicJump;
        for (let guard = 0; guard < 600; guard += 1) {
          input.fire.press("test");
          const before = game.state.frame as number;
          game.simulate(1000 / 60);
          if ((game.state.frame as number) === before) {
            await new Promise((resolve) => {
              setTimeout(resolve, 2);
            });
            continue;
          }
          if ((game.state.action as number) === target) break;
        }
        input.fire.clear();
        await new Promise((r) => requestAnimationFrame(r));
        await new Promise((r) => requestAnimationFrame(r));
        return renderer.lastPose;
      }, want);

    expect(await atAction(1)).toBe("attack_1");
    await shot(page, testInfo, "millhouse-attack_1");

    expect(await atAction(5)).toBe("attack_2");
    await shot(page, testInfo, "millhouse-attack_2");

    // The loaf in the air, a quarter of a turn after it left, which at one
    // turn every 20 frames (decision B) is five frames. The Squid is moved
    // right across the screen first, so the baguette is still travelling
    // rather than already landed: at 11 px a frame a close one arrives in
    // three.
    await plantSquid(page, { rung: 290, player: 70 });
    await settle(page);
    const spinning = await page.evaluate(async () => {
      const { game, input } = (window as never as { __cosmicJump: Handle }).__cosmicJump;
      let flying = 0;
      for (let guard = 0; guard < 400 && flying === 0; guard += 1) {
        input.fire.press("test");
        const before = game.state.frame as number;
        game.simulate(1000 / 60);
        if ((game.state.frame as number) === before) {
          await new Promise((resolve) => {
            setTimeout(resolve, 2);
          });
          continue;
        }
        flying = game.state.projectiles.length;
      }
      input.fire.clear();
      // Five more frames, so the loaf has turned a quarter of the way round
      // and is clear of the climber.
      for (let step = 0; step < 5; step += 1) {
        const before = game.state.frame as number;
        game.simulate(1000 / 60);
        if ((game.state.frame as number) === before) {
          await new Promise((resolve) => {
            setTimeout(resolve, 2);
          });
          step -= 1;
        }
      }
      await new Promise((r) => requestAnimationFrame(r));
      await new Promise((r) => requestAnimationFrame(r));
      return game.state.projectiles.length;
    });
    expect(spinning, "a baguette should still be in the air").toBeGreaterThan(0);
    await shot(page, testInfo, "baguette-mid-spin");
  });

  test("draws the Crossbow's and the Tiny Witch's pickup frames on a rung", async ({
    page,
  }, testInfo) => {
    // Decision H. Both folders gained a `pickup.png`, and the client has
    // preferred a `pickup` frame for every weapon pickup since 3C - so until
    // now these two rungs drew the procedural glyph because there was no
    // frame to find. The Ray Gun is in the shot as the thing they match.
    await open(page, 5, "agent_human");
    await grow(page, 40);

    for (const name of ["crossbow", "tiny_witch", "ray_gun"] as const) {
      const has = await page.evaluate(
        (id) =>
          (window as never as { __cosmicJump: Handle }).__cosmicJump.renderer.weaponArt.has(
            id,
            "pickup",
          ),
        name,
      );
      expect(has, `${name} should have a pickup frame in the manifest`).toBe(true);
    }

    // Three rungs, one pickup each, with the climber parked below them.
    await page.evaluate((scale) => {
      const { game } = (window as never as { __cosmicJump: Handle }).__cosmicJump;
      const origin = game.state.origin as number;
      const base = game.column.rows[12] as { y: number } | undefined;
      if (!base) throw new Error("row 12 was not generated");
      for (const [offset, pickup, x] of [
        [0, 6, 90],
        [1, 7, 180],
        [2, 4, 270],
      ] as const) {
        const row = game.column.rows[12 + offset] as { y: number } | undefined;
        if (!row) continue;
        game.column.rows[12 + offset] = { ...row, type: 0, x, enemy: null, pickup };
      }
      game.state.x = 180 * scale;
      game.state.y = (base.y + 60 - origin) * scale;
      game.state.cameraY = (base.y - 150 - origin) * scale;
      game.state.minY = game.state.y;
      game.state.nextRow = 0;
      document.body.dataset.screen = "climbing";
      game.resnap();
    }, SCALE_FX);
    await settle(page);

    await shot(page, testInfo, "weapon-pickups-on-rungs");
  });

  test("draws no held weapon on Millhouse, in any pose (decisions E and J)", async ({ page }) => {
    await open(page, 7, "millhouse");
    await grow(page, 40);
    await plantSquid(page);
    await settle(page);

    // The manifest states it: no grips at all, so there is no pose in which a
    // held weapon could be placed. Both his hands are full.
    expect(millhouse?.grips).toEqual({});

    // And the canvas agrees. The baguette's held frame is 20 px square; a
    // drawn box of that size would be a second loaf over the one his own art
    // already holds.
    await spyOnDraws(page);
    await settle(page);
    const boxes = await drawnBoxes(page);
    expect(boxes.length, "the climber was drawn").toBeGreaterThan(0);
    expect(
      boxes.filter((box) => box.w === 20 && box.h === 20),
      "no 20 px held weapon anywhere on screen",
    ).toHaveLength(0);
  });

  test("puts every other character's weapon in the hand the pose gives it", async ({ page }) => {
    // Decision J, as the thing it fixes: the held weapon used to be drawn at
    // a fixed offset from the collision box, so it sat in the same place
    // whatever the climber was doing. It now comes from the pose's own grip,
    // so two poses of one character put it in two places - and the Secret
    // Agent is the character the owner saw it floating on.
    await open(page, 5, "agent_human");
    await grow(page, 40);
    await plantSquid(page);
    await settle(page);

    const agent = manifest.characters.find((c) => c.id === "agent_human");
    const knight = manifest.characters.find((c) => c.id === "knight_robot");
    expect(agent?.grips?.neutral, "the Agent has a neutral grip").toBeTruthy();
    expect(knight?.grips?.neutral, "and the Knight has one of its own").toBeTruthy();

    /**
     * Where the hand was, in canvas pixels, and which pose was drawn.
     *
     * The weapon is 20 world px square, which identifies its draw among the
     * platforms, the climber and the enemies; the position is the transform's
     * own translation, which is the grip point.
     */
    const heldAt = async (): Promise<{ x: number; y: number; pose: string } | null> => {
      await spyOnDraws(page);
      await settle(page);
      const boxes = await drawnBoxes(page);
      const pose = await page.evaluate(
        () => (window as never as { __cosmicJump: Handle }).__cosmicJump.renderer.lastPose,
      );
      const held = boxes.filter((box) => box.w === 20 && box.h === 20);
      return held.length === 0 ? null : { x: held[0]?.x ?? 0, y: held[0]?.y ?? 0, pose };
    };

    // The Agent, standing still, with the pistol in the Agent's own hand.
    const asAgent = await heldAt();
    expect(asAgent?.pose, "standing shows the neutral pose").toBe("neutral");
    expect(asAgent, "the pistol is drawn while standing").not.toBeNull();

    // **Now swap the costume and change nothing else.** The faction is in the
    // tape, so the weapon and its own grip are unchanged; the climber has not
    // moved, so the squash, the lean and the screen position are unchanged.
    // The only thing left that can move the pistol is the character's hand -
    // which is the whole claim decision J makes.
    await page.evaluate(async () => {
      const { renderer } = (window as never as { __cosmicJump: Handle }).__cosmicJump;
      await renderer.playerSprite.select("knight_robot");
    });
    const asKnight = await heldAt();
    expect(asKnight?.pose, "and so does the Knight").toBe("neutral");
    expect(asKnight, "the pistol is still drawn").not.toBeNull();

    // The canvas is drawn at a scale of its own, and the grips are in the
    // sprite's authoring pixels, which are twice world pixels.
    const scale = await page.evaluate(() => {
      const canvas = document.querySelector("#view") as HTMLCanvasElement;
      return canvas.width / 360;
    });
    const expected = (from: number, to: number): number => ((to - from) / 2) * scale;
    const dx = expected(agent?.grips?.neutral?.x ?? 0, knight?.grips?.neutral?.x ?? 0);
    const dy = expected(agent?.grips?.neutral?.y ?? 0, knight?.grips?.neutral?.y ?? 0);
    // The two hands really are in two places, or the comparison says nothing.
    expect(Math.abs(dx) + Math.abs(dy), "the two hands are in two places").toBeGreaterThan(2);

    // To the pixel, because nothing but the grip changed between the two
    // readings. Under the old behaviour both numbers were exactly zero: the
    // weapon hung off the collision box, which is the same box for every
    // character in the game.
    expect(
      (asKnight?.x ?? 0) - (asAgent?.x ?? 0),
      "the pistol moves across by what the two grips differ by",
    ).toBeCloseTo(dx, 1);
    expect((asKnight?.y ?? 0) - (asAgent?.y ?? 0), "and down by the same").toBeCloseTo(dy, 1);
  });
});
