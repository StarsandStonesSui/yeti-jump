import { readFileSync } from "node:fs";
import { type Page, expect, test } from "@playwright/test";
import { installServer } from "./server.js";

/**
 * The weapon art, drawn, and the Halo worn (Phase 3D milestone 1).
 *
 * 3C's milestone 1 connected the enemy and power-up manifests and drew the
 * Monk's barrier; every other weapon was still procedural because no
 * frame-to-state mapping had been decided. This is that mapping, checked the
 * way `art.spec.ts` checks the enemies: the frames are in the manifest, they
 * really reach the canvas, and the drawing changes nothing about the run.
 *
 * Each faction gets three screenshots in the test output - equipped, firing
 * and hitting - and each character gets one of the Halo worn, which is how
 * the brief asks for proof that the art is on screen rather than fetched.
 */

const SCALE_FX = 65536;
/** Half the player's collision box, which the halo is placed above. */
const PLAYER_HALF_H = 18;
/** Squids: two hit points, so every weapon here can defeat one. */
const ENEMY_PER_MILLE = 200;

const FACTIONS = [
  { id: 1, name: "Ninja", art: "ninja_stars" },
  { id: 2, name: "Pirate", art: "flintlock" },
  { id: 3, name: "Monk", art: "barrier" },
  { id: 4, name: "Knight", art: "sword" },
  { id: 5, name: "Agent", art: "agent_pistol" },
  { id: 6, name: "Clown", art: "balloon_animals" },
  // Milly, the seventh (amendment 4 v1.9). The held frame exists and is
  // never drawn on Millhouse (decision E), so the three screenshots here are
  // the loaf in the air and its impact.
  { id: 7, name: "Milly", art: "baguette" },
] as const;

/** Read from the shipped manifest, so the list is the art that exists. */
const characters = (
  JSON.parse(
    readFileSync(new URL("../public/player/characters.json", import.meta.url), "utf8"),
  ) as { characters: { id: string; faction: number; artTop?: number }[] }
).characters;

interface Handle {
  startRun: () => Promise<void>;
  session: { pump: (chunk: number, frame: number) => void };
  game: {
    resnap: () => void;
    arm: (source: unknown, horizon: unknown, identity?: { factionId?: number }) => void;
    simulate: (ms: number) => void;
    state: Record<string, number> & { outcome: string };
    column: {
      topIndex: number;
      currentChunk: number;
      ensureRow: (index: number) => boolean;
      rows: { index: number; x: number; y: number; type: number; enemy: unknown }[];
    };
  };
  input: { fire: { press: (by: string) => void; clear: () => void } };
  renderer: {
    weaponArt: { ready: boolean; frame: (id: string, name: string) => unknown };
    playerSprite: {
      artRise: number;
      characters: { id: string }[];
      select: (id: string) => Promise<void>;
    };
  };
}

const open = async (page: Page, factionId: number): Promise<void> => {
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
  await page.evaluate((faction) => {
    const { game, session } = (window as never as { __cosmicJump: Handle }).__cosmicJump;
    game.arm(session, session as unknown, { factionId: faction });
  }, factionId);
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

/** A Squid on row 12, with the climber parked just above and beside it. */
const plantSquid = (page: Page): Promise<void> =>
  page.evaluate((scale) => {
    const { game } = (window as never as { __cosmicJump: Handle }).__cosmicJump;
    const row = game.column.rows[12];
    if (!row) throw new Error("row 12 was not generated");
    game.column.rows[12] = { ...row, type: 0, x: 150, enemy: { type: 1, side: 0 } };
    // `state.y` is an fx offset from `state.origin`; a row's y is absolute.
    const origin = game.state.origin as number;
    game.state.x = 120 * scale;
    game.state.y = (row.y - 24 - origin) * scale;
    game.state.cameraY = (row.y - 200 - origin) * scale;
    game.state.minY = game.state.y;
    game.state.nextRow = 0;
    document.body.dataset.screen = "climbing";
    game.resnap();
  }, SCALE_FX);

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

/** Records every five-argument drawImage, so a drawn box can be measured. */
const spyOnDraws = (page: Page): Promise<void> =>
  page.evaluate(() => {
    const spied = window as never as {
      __drawn: { x: number; y: number; w: number; h: number }[];
    };
    spied.__drawn = [];
    const proto = CanvasRenderingContext2D.prototype as unknown as {
      drawImage: (...args: number[]) => void;
    };
    const real = proto.drawImage;
    proto.drawImage = function patched(...args: number[]): void {
      if (args.length === 5) {
        spied.__drawn.push({
          x: args[1] as number,
          y: args[2] as number,
          w: args[3] as number,
          h: args[4] as number,
        });
      }
      real.apply(this, args);
    };
  });

test.describe("the weapon art", () => {
  test("the manifest carries every frame the brief maps", async ({ page }) => {
    // The mapping is only as good as the art behind it, and a frame renamed
    // in a future delivery would otherwise show up as a silently procedural
    // weapon rather than as a failure.
    await open(page, 1);
    const wanted: Record<string, string[]> = {
      ninja_stars: ["held", "projectile", "impact", "stuck", "icon"],
      flintlock: ["held", "shot", "muzzle_1", "muzzle_2", "impact", "icon"],
      sword: ["held", "arc_start", "arc_full", "arc_end", "impact", "icon"],
      agent_pistol: ["held", "shot", "muzzle", "impact", "icon"],
      balloon_animals: [
        "dog",
        "dog_jump",
        "bird",
        "bird_flap",
        "giraffe_body",
        "giraffe_neck",
        "giraffe_head",
        "pop",
        "icon",
      ],
      // The two weapon pickups Phase 3E added (4.5.6, 4.5.7). They are in the
      // weapon manifest with the faction weapons, because what each of them
      // is, is a weapon - the slot is how you get it, not what it does.
      // "pickup" on both arrived in Phase 3I (decision H), so each rung draws
      // the art rather than the procedural glyph, exactly as the Ray Gun's
      // rung already did.
      crossbow: ["pickup", "held", "unloaded", "bolt", "impact", "icon"],
      tiny_witch: ["pickup", "hover_1", "hover_2", "cast", "beam", "sparkle", "icon"],
      // The Milly faction's (amendment 4 v1.9, decision F). Four frames, and
      // "held" is never drawn on Millhouse himself (decision E).
      baguette: ["held", "projectile", "impact", "icon"],
    };
    for (const [id, frames] of Object.entries(wanted)) {
      const found = await page.evaluate(
        ({ which, names }) => {
          const { renderer } = (window as never as { __cosmicJump: Handle }).__cosmicJump;
          const art = renderer.weaponArt as unknown as {
            has: (id: string, frame: string) => boolean;
          };
          return names.filter((frame) => art.has(which, frame));
        },
        { which: id, names: frames },
      );
      expect(found, `${id} frames`).toEqual(frames);
    }
  });

  for (const faction of FACTIONS) {
    test(`draws the ${faction.name}'s weapon equipped, firing and hitting`, async ({
      page,
    }, testInfo) => {
      await open(page, faction.id);
      await grow(page, 40);
      await plantSquid(page);
      await settle(page);

      // Equipped and idle: decision E's whole point, that a climber carrying
      // a weapon is seen to be carrying it even when nothing is happening.
      await testInfo.attach(`${faction.art}-equipped.png`, {
        body: await page.locator("#view").screenshot(),
        contentType: "image/png",
      });

      // Fire, and keep firing until the Squid has taken damage. The run is
      // armed but not in the climbing phase, so this drives the simulation
      // itself - the shape `weapons.spec.ts` and `art.spec.ts` both use.
      const firing = await page.evaluate(async () => {
        const { game, input } = (window as never as { __cosmicJump: Handle }).__cosmicJump;
        let fired = -1;
        for (let guard = 0; guard < 900; guard += 1) {
          input.fire.press("test");
          const before = game.state.frame as number;
          game.simulate(1000 / 60);
          if ((game.state.frame as number) === before) {
            await new Promise((resolve) => {
              setTimeout(resolve, 2);
            });
            continue;
          }
          if (fired < 0 && (game.state.shots as number) > 0) fired = game.state.frame as number;
          if ((game.state.damageDealt as number) > 0) break;
        }
        input.fire.clear();
        return { shots: game.state.shots as number, damage: game.state.damageDealt as number };
      });
      expect(firing.shots, `${faction.name} should have fired`).toBeGreaterThan(0);
      await settle(page);
      await testInfo.attach(`${faction.art}-firing.png`, {
        body: await page.locator("#view").screenshot(),
        contentType: "image/png",
      });

      expect(firing.damage, `${faction.name} should have hit the Squid`).toBeGreaterThan(0);
      await testInfo.attach(`${faction.art}-hitting.png`, {
        body: await page.locator("#view").screenshot(),
        contentType: "image/png",
      });
    });
  }

  test("the held weapon is drawn when equipped, and not over the attack pose", async ({ page }) => {
    // Decision E, as the two halves it actually has. The Knight is the clearest
    // case: the sword is a tall shape, and its attack pose holds one overhead.
    await open(page, 4);
    await grow(page, 40);
    await plantSquid(page);
    // Prime every frame this test measures. `frame()` returns null and starts
    // the decode on the first ask, so a swing caught before `arc_full` has
    // landed is drawn procedurally and the box is not there to find.
    await page.waitForFunction(() => {
      const { renderer } = (window as never as { __cosmicJump: Handle }).__cosmicJump;
      return ["held", "arc_start", "arc_full", "arc_end"].every(
        (name) => renderer.weaponArt.frame("sword", name) !== null,
      );
    });
    await spyOnDraws(page);

    const seen = await page.evaluate(async () => {
      const { game, input } = (window as never as { __cosmicJump: Handle }).__cosmicJump;
      const spied = window as never as { __drawn: { w: number; h: number }[] };
      const boxes = async (): Promise<{ w: number; h: number }[]> => {
        spied.__drawn.length = 0;
        await new Promise((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(resolve));
        });
        return [...spied.__drawn];
      };
      // Idle: the held sword, a 20 px box.
      const idle = await boxes();
      // Swinging: fire and catch a frame inside the twelve.
      let swinging: { w: number; h: number }[] = [];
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
        const age = game.state.action as number;
        if (age < 2 || age >= 10) continue;
        swinging = await boxes();
        break;
      }
      input.fire.clear();
      return { idle, swinging };
    });

    const held = (boxes: { w: number; h: number }[]): number =>
      boxes.filter((box) => box.w === 20 && box.h === 20).length;
    expect(held(seen.idle), "the sword is in the hand while idle").toBeGreaterThan(0);
    expect(seen.swinging.length, "a swinging frame was caught").toBeGreaterThan(0);
    expect(held(seen.swinging), "and not drawn over the attack pose").toBe(0);
    // The swing itself is drawn: one crescent box, two reaches across.
    expect(
      seen.swinging.filter((box) => box.w === 84 && box.h === 84).length,
      "the arc is drawn at the sword's own reach",
    ).toBeGreaterThan(0);
  });
});

test.describe("the Meditation Barrier's new cycle", () => {
  test("the HUD and the fire button follow 180 of every 300 frames", async ({ page }, testInfo) => {
    // Amendment 4 v1.4, decision C: the cooldown is 300 rather than 600, so
    // the Monk is immune 60% of the time instead of 30%. Nothing in the
    // client holds either number - the sweep reads
    // `statsOf(weapon).cooldown` - and this is what says so out loud, since
    // a hard-coded 600 somewhere would have gone on looking right.
    await open(page, 3);
    await grow(page, 40);
    await plantSquid(page);

    const seen = await page.evaluate(async () => {
      const { game, input } = (window as never as { __cosmicJump: Handle }).__cosmicJump;
      const button = document.querySelector("#fire") as HTMLElement;
      const readAt = new Map<number, number>();
      const active: number[] = [];
      const opened: number[] = [];

      let frames = 0;
      for (let guard = 0; frames < 320 && guard < 4000; guard += 1) {
        input.fire.press("test");
        const before = game.state.frame as number;
        game.simulate(1000 / 60);
        if ((game.state.frame as number) === before) {
          await new Promise((resolve) => {
            setTimeout(resolve, 2);
          });
          continue;
        }
        if ((game.state.action as number) >= 0) active.push(frames);
        if ((game.state.action as number) === 0) opened.push(frames);
        // The sweep is written on a rendered frame, so take one.
        await new Promise((r) => requestAnimationFrame(r));
        if (frames === 1 || frames === 150 || frames === 299) {
          readAt.set(frames, Number(button.style.getPropertyValue("--ready")));
        }
        frames += 1;
      }
      input.fire.clear();
      return {
        activeFrames: active.length,
        firstActive: active[0] ?? -1,
        lastActive: active[active.length - 1] ?? -1,
        opened,
        ready: [...readAt].sort((a, b) => a[0] - b[0]),
        cooldown: game.state.cooldown as number,
      };
    });

    // The window is 180 frames, unchanged, and it opens on the first frame
    // - then again at 300, which is the whole of decision C. Over the 320
    // frames watched that is 180 + 20 frames of circle.
    expect(seen.firstActive).toBe(0);
    expect(seen.opened, "one activation per 300-frame cycle").toEqual([0, 300]);
    expect(seen.activeFrames, "180 frames, then the next window opening").toBe(200);

    // And the sweep fills over 300, not 600: half way at frame 150 and
    // full by the time the next activation is due.
    const ready = new Map(seen.ready);
    expect(ready.get(1), "just fired").toBeLessThan(0.1);
    const half = ready.get(150) as number;
    expect(half, "half way through the cycle at frame 150").toBeGreaterThan(0.4);
    expect(half).toBeLessThan(0.6);
    expect(ready.get(299), "ready again by frame 300").toBeGreaterThan(0.95);

    await testInfo.attach("barrier-cycle.png", {
      body: await page.locator("#view").screenshot(),
      contentType: "image/png",
    });
  });
});

test.describe("the Halo, worn", () => {
  for (const character of characters.filter((c) => c.faction > 0)) {
    test(`floats above ${character.id}'s art`, async ({ page }, testInfo) => {
      // Decision I: placed from the top of the character's drawing, not from
      // the collision box. Measured rather than eyeballed, because the bug it
      // fixes - a halo cutting into the head - is a few pixels either way.
      await open(page, character.faction);
      await grow(page, 20);
      await page.evaluate(async (id) => {
        const { renderer } = (window as never as { __cosmicJump: Handle }).__cosmicJump;
        await renderer.playerSprite.select(id);
      }, character.id);
      await plantSquid(page);
      await page.evaluate(() => {
        const { game } = (window as never as { __cosmicJump: Handle }).__cosmicJump;
        game.state.halo = 1;
        game.resnap();
      });
      await settle(page);
      await spyOnDraws(page);

      const seen = await page.evaluate(async (halfH) => {
        const { game, renderer } = (window as never as { __cosmicJump: Handle }).__cosmicJump;
        const spied = window as never as {
          __drawn: { x: number; y: number; w: number; h: number }[];
        };
        spied.__drawn.length = 0;
        await new Promise((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(resolve));
        });
        const SCALE = 65536;
        const screenY =
          ((game.state.y as number) - (game.state.cameraY as number)) / SCALE;
        return {
          boxes: [...spied.__drawn],
          artRise: renderer.playerSprite.artRise,
          boxTop: screenY - halfH,
        };
      }, PLAYER_HALF_H);

      expect(seen.artRise, `${character.id} should have a measured art top`).toBeGreaterThan(0);

      // The halo's own box: 21 x 8, which is 1.5 player half-widths across.
      const halos = seen.boxes.filter((box) => Math.abs(box.w - 21) < 0.01 && box.h === 8);
      expect(halos.length, "the halo is drawn").toBeGreaterThan(0);
      const halo = halos.reduce((highest, box) => (box.y < highest.y ? box : highest));

      // Its bottom edge is above the top of the art, not merely above the
      // collision box. The bob moves it 1.5 px either way, and the renderer
      // interpolates between two simulation frames, so a small slack.
      const artTop = seen.boxTop - seen.artRise;
      expect(halo.y + halo.h, `${character.id}: halo clears the head`).toBeLessThanOrEqual(
        artTop + 2,
      );

      await testInfo.attach(`halo-${character.id}.png`, {
        body: await page.locator("#view").screenshot(),
        contentType: "image/png",
      });
    });
  }
});
