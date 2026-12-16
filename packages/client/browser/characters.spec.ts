import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { TAPE_VERSION, decodeTape, encodeTape } from "@cosmic-jump/shared";
import { RUN_ID, installServer } from "./server.js";

/**
 * Character choice. The screen itself, and - the part that matters - that a
 * choice of character is cosmetic and cannot reach the simulation.
 *
 * How many characters there are is art, not behaviour, so this reads the
 * manifest the pipeline shipped rather than naming a number. A test that
 * counted them would fail every time someone drew another one, which is the
 * wrong thing to be told.
 */

interface CharacterManifest {
  characters: { id: string; name: string; faction: number; climbs?: number[] }[];
}

const manifest = JSON.parse(
  readFileSync(new URL("../public/player/characters.json", import.meta.url), "utf8"),
) as CharacterManifest;

/**
 * The ones a player may pick **in Cosmic Jump**.
 *
 * Two rules, and both are read off the manifest rather than counted out here:
 * a character with no faction is not offered (it would leave the climber with
 * no weapon), and neither is one that belongs to a climb of its own
 * (amendment 6) - Yeti Jump's cast is Yeti Jump's, and `yeti.spec.ts` is
 * where it is checked.
 */
const shipped = manifest.characters.filter(
  (character) => character.faction > 0 && character.climbs === undefined,
);
/** Shipped, drawable, but kept out of the picker until it has a pairing. */
const hidden = manifest.characters.filter((character) => character.faction === 0);

/** Two of them, whichever two the pipeline shipped, for the swap tests. */
const first = shipped[0] as { id: string; name: string };
const second = shipped[1] as { id: string; name: string };

const ready = async (page: Page): Promise<void> => {
  await installServer(page);
  await page.goto("/play");
  await page.waitForFunction(() => Boolean((window as never as { __cosmicJump?: unknown }).__cosmicJump));
  await page.waitForFunction(() => {
    const { renderer } = (window as never as {
      __cosmicJump: { renderer: { playerSprite: { characters: readonly unknown[] } } };
    }).__cosmicJump;
    return renderer.playerSprite.characters.length > 0;
  });
};

test.describe("the character screen", () => {
  test("offers every delivered character on the first screen", async ({ page }) => {
    await ready(page);
    const options = page.locator("#character-list [data-character]");
    expect(shipped.length).toBeGreaterThan(1);
    await expect(options).toHaveCount(shipped.length);
    await expect(page.locator("#characters")).toBeVisible();

    // Each shows its own art and its own name.
    for (const character of shipped) {
      const option = page.locator(`[data-character="${character.id}"]`);
      const art = new RegExp(`${character.id}/neutral[.]webp`);
      await expect(option.locator("img")).toHaveAttribute("src", art);
      await expect(option.locator(".character-name")).toHaveText(character.name);
    }

    // A character with no faction is shipped but not offered: choosing it
    // would put faction 0 in the tape and leave the climber with no weapon.
    for (const character of hidden) {
      await expect(page.locator(`[data-character="${character.id}"]`)).toHaveCount(0);
    }

    // Exactly one is chosen, and it is announced as a radio group.
    await expect(page.locator('#character-list [aria-checked="true"]')).toHaveCount(1);
    await expect(page.locator("#character-list")).toHaveAttribute("role", "radiogroup");
  });

  test("changes the character on click, and remembers it next time", async ({ page }) => {
    await ready(page);
    await page.locator(`[data-character="${second.id}"]`).click();
    await expect(page.locator(`[data-character="${second.id}"]`)).toHaveAttribute("aria-checked", "true");
    await expect(page.locator(`[data-character="${first.id}"]`)).toHaveAttribute("aria-checked", "false");

    await page.reload();
    await ready(page);
    await expect(page.locator(`[data-character="${second.id}"]`)).toHaveAttribute("aria-checked", "true");

    // And back again, so the memory is not a one-way door.
    await page.locator(`[data-character="${first.id}"]`).click();
    await page.reload();
    await ready(page);
    await expect(page.locator(`[data-character="${first.id}"]`)).toHaveAttribute("aria-checked", "true");
  });

  /**
   * The guarantee the whole design rests on. A character is artwork hung on a
   * fixed collision box, so switching between them mid-run must not alter a
   * single frame of the simulation.
   */
  test("choosing a character cannot change the run", async ({ page }) => {
    await ready(page);
    const result = await page.evaluate(async () => {
      const { game, input, renderer, startRun, session } = (window as never as {
        __cosmicJump: {
          startRun: () => Promise<void>;
          session: unknown;
          game: {
            arm: (source: unknown, horizon: unknown) => void;
            state: Record<string, number> & { outcome: string };
            simulate: (ms: number) => void;
          };
          input: { stack: { clear: () => void; press: (d: -1 | 1) => void } };
          renderer: { playerSprite: { select: (id: string) => Promise<void>; characters: { id: string }[] } };
        };
      }).__cosmicJump;
      // Indirected through a variable so TypeScript does not try to resolve a
      // dev-server path at build time, as scene.spec.ts does.
      const specifier = "/src/scene/coreForTests.ts";
      const core = (await import(/* @vite-ignore */ specifier)) as typeof import("../src/scene/coreForTests.js");

      await startRun();
      const run = (window as never as { __cosmicJump: { session: unknown } }).__cosmicJump.session;
      void session;
      const ids = renderer.playerSprite.characters.map((c) => c.id);

      // A fixed tape, replayed once per character, switching mid-run.
      const steer: number[] = [];
      for (let i = 0; i < 900; i += 1) {
        const phase = Math.floor(i / 23) % 3;
        steer.push(phase === 0 ? -1 : phase === 1 ? 1 : 0);
      }
      const tape = Int8Array.from(steer);

      const hashes: number[] = [];
      for (const id of ids) {
        await renderer.playerSprite.select(id);
        game.arm(run, run);
        document.body.dataset.screen = "climbing";
        let hash = core.FNV_OFFSET_BASIS;
        let frame = 0;
        let guard = 0;
        while (frame < tape.length && game.state.outcome === "climbing" && guard < tape.length * 400) {
          guard += 1;
          // Swap character mid-run, while the climb is live.
          if (frame === 40) await renderer.playerSprite.select(ids[(ids.indexOf(id) + 1) % ids.length] as string);
          const direction = tape[frame] as number;
          input.stack.clear();
          if (direction !== 0) input.stack.press(direction as -1 | 1);
          const before = game.state.frame;
          game.simulate(1000 / 60);
          if (game.state.frame === before) {
            // Waiting for a chunk: no frame happened, so nothing is folded.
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
        hashes.push(hash >>> 0);
      }

      // Headless last, by which point the run holds every chunk the climb
      // needed, so the two are replaying the same column.
      const headless = core.runTape(run as never, tape);
      return { ids, hashes, headless: headless.traceHash >>> 0, frames: headless.frames, starved: headless.starved };
    });

    expect(result.ids.length).toBeGreaterThan(1);
    expect(result.frames).toBeGreaterThan(100);
    expect(result.starved).toBe(false);
    // The swap happens inside the run, not after it.
    // Every character, and a swap mid-run, produce the one true trace.
    for (const hash of result.hashes) expect(hash).toBe(result.headless);
  });
});

test.describe("the faction a character belongs to", () => {
  test("is what the tape records, not the character", async ({ page }) => {
    const log = await installServer(page);
    await page.goto("/play");
    await page.waitForFunction(() => Boolean((window as never as { __cosmicJump?: unknown }).__cosmicJump));
    await page.waitForFunction(
      () =>
        (window as never as { __cosmicJump: { renderer: { playerSprite: { characters: readonly unknown[] } } } })
          .__cosmicJump.renderer.playerSprite.characters.length > 0,
    );

    // A character other than the default, so the tape cannot pass by accident.
    const chosen = shipped[shipped.length - 1] as { id: string; faction: number };
    await page.locator(`[data-character="${chosen.id}"]`).click();
    await expect(page.locator(`[data-character="${chosen.id}"]`)).toHaveAttribute(
      "aria-checked",
      "true",
    );

    // A climb that ends almost at once, so there is a tape to submit.
    await page.locator("#attract-go").click();
    await expect(page.locator("#ready")).toBeVisible();
    await page.evaluate(() => {
      const { game } = (
        window as never as {
          __cosmicJump: { game: { begin: () => void; state: { nextRow: number } } };
        }
      ).__cosmicJump;
      game.state.nextRow = 100_000;
      game.begin();
    });
    await expect(page.locator("#result")).toBeVisible({ timeout: 20_000 });
    await expect.poll(() => log.submissions.length, { timeout: 10_000 }).toBeGreaterThan(0);

    const sent = decodeTape((log.submissions[0] as { tape: string }).tape);
    expect(sent.factionId).toBe(chosen.faction);
    expect(sent.factionId).toBeGreaterThan(0);

    // The costume rides beside the tape, not inside it (amendment 4.7.2,
    // v1.2): the simulation reads the faction, and a replay reads this.
    expect((log.submissions[0] as { characterId?: string }).characterId).toBe(chosen.id);
  });

  test("does not decide the costume when the run recorded one of its own", async ({ page }) => {
    // The point of v1.2. A faction will have six costumes at launch, so the
    // faction cannot pick one out: the run says which. Here the two disagree
    // deliberately, and the recorded costume has to win.
    const wearer = shipped[shipped.length - 1] as { id: string; faction: number };
    const costume = shipped[1] as { id: string };
    expect(costume.id).not.toBe(wearer.id);

    const steer = new Int8Array(600);
    const tape = encodeTape({
      v: TAPE_VERSION,
      seed: "",
      steer,
      fire: new Int8Array(steer.length),
      factionId: wearer.faction,
      claimedMetres: 12,
      claimedFrames: steer.length,
      clientBuild: "testbuild",
    });

    await installServer(page, {
      storedTape: {
        id: "run-1",
        openRunId: RUN_ID,
        day: "2026-09-16",
        nickname: "Someone",
        metres: 12,
        frames: steer.length,
        tape,
        characterId: costume.id,
      },
      daily: [
        {
          rank: 1,
          nickname: "Someone",
          metres: 12,
          frames: steer.length,
          summited: false,
          runId: "run-1",
          at: 0,
        },
      ],
    });
    await page.goto("/play");
    await page.waitForFunction(() => Boolean((window as never as { __cosmicJump?: unknown }).__cosmicJump));
    await page.waitForFunction(
      () =>
        (window as never as { __cosmicJump: { renderer: { playerSprite: { characters: readonly unknown[] } } } })
          .__cosmicJump.renderer.playerSprite.characters.length > 0,
    );

    await page.locator("#attract-board li button").first().click();
    await expect(page.locator("#replay-banner")).toBeVisible();

    const wearing = await page.evaluate(
      () =>
        (
          window as never as {
            __cosmicJump: { renderer: { playerSprite: { selected: { id: string } | null } } };
          }
        ).__cosmicJump.renderer.playerSprite.selected?.id,
    );
    expect(wearing).toBe(costume.id);
    expect(wearing).not.toBe(wearer.id);
  });

  test("decides which character a replay is shown in", async ({ page }) => {
    const other = shipped[shipped.length - 1] as { id: string; faction: number };
    const mine = shipped[0] as { id: string };

    // A stored tape from someone climbing as the other character.
    const steer = new Int8Array(600);
    const tape = encodeTape({
      v: TAPE_VERSION,
      seed: "",
      steer,
      fire: new Int8Array(steer.length),
      factionId: other.faction,
      claimedMetres: 12,
      claimedFrames: steer.length,
      clientBuild: "testbuild",
    });

    await installServer(page, {
      storedTape: {
        id: "run-1",
        openRunId: RUN_ID,
        day: "2026-09-16",
        nickname: "Someone",
        metres: 12,
        frames: steer.length,
        tape,
      },
      daily: [
        {
          rank: 1,
          nickname: "Someone",
          metres: 12,
          frames: steer.length,
          summited: false,
          runId: "run-1",
          at: 0,
        },
      ],
    });
    await page.goto("/play");
    await page.waitForFunction(() => Boolean((window as never as { __cosmicJump?: unknown }).__cosmicJump));
    await page.waitForFunction(
      () =>
        (window as never as { __cosmicJump: { renderer: { playerSprite: { characters: readonly unknown[] } } } })
          .__cosmicJump.renderer.playerSprite.characters.length > 0,
    );

    // Watching as somebody else: the replay wears their costume, not mine.
    await page.locator(`[data-character="${mine.id}"]`).click();
    await page.locator("#attract-board li button").first().click();
    await expect(page.locator("#replay-banner")).toBeVisible();

    const wearing = (): Promise<string | undefined> =>
      page.evaluate(
        () =>
          (
            window as never as {
              __cosmicJump: { renderer: { playerSprite: { selected: { id: string } | null } } };
            }
          ).__cosmicJump.renderer.playerSprite.selected?.id,
      );
    expect(await wearing()).toBe(other.id);

    // And my own character comes back when the replay does.
    await page.locator("#replay-exit").click();
    await expect(page.locator("#replay-banner")).toBeHidden();
    await expect.poll(wearing).toBe(mine.id);
  });
});
