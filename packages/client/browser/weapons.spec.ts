import { type Page, expect, test } from "@playwright/test";
import { installServer } from "./server.js";

/**
 * Weapons, in a real browser, with the renderer attached (Phase 3B).
 *
 * The one that matters is the trace hash. A climb that fires, defeats
 * something and draws every bit of it - projectiles, a sword's arc, a
 * barrier's glow, a balloon animal, enemies flashing and dying - has to
 * produce exactly the hash a headless replay of the same tape produces. If it
 * ever does not, the render layer has reached into the simulation, and that is
 * the whole reason the render layer is kept out of `SimState`.
 *
 * One test per faction, so a failure names the weapon rather than "firing".
 */

const rootPath = new URL("../../..", import.meta.url).pathname;
const autopilotModule = `/@fs${rootPath}packages/core/test/autopilot.ts`;

/**
 * How close a melee weapon waits for, in whole pixels.
 *
 * The Sword's own envelope reaches 63 px - 42 of reach plus an 8 px blade plus
 * half a 26 px body - and the Barrier's circle is 56, so 72 covers both with a
 * little margin and nothing else.
 */
const MELEE_REACH = 72;

/** Faction ids, as `@cosmic-jump/shared` numbers them and the tape carries them. */
const ENEMY_PER_MILLE = 200;

const FACTIONS = [
  { id: 1, name: "Ninja", weapon: "Ninja Stars", character: "ninja_frog" },
  { id: 2, name: "Pirate", weapon: "Flintlock", character: "pirate_kangaroo" },
  { id: 3, name: "Monk", weapon: "Meditation Barrier", character: "monk_yeti" },
  { id: 4, name: "Knight", weapon: "Two-handed Sword", character: "knight_robot" },
  { id: 5, name: "Secret Agent", weapon: "Agent Pistol", character: "agent_human" },
  { id: 6, name: "Clown", weapon: "Balloon Animal", character: "clown_tree" },
  // Milly, the seventh (amendment 4 v1.9). Millhouse carries it, and the
  // character travels with the arming so the two-frame attack and the
  // spinning loaf are drawn by the real renderer during this climb.
  { id: 7, name: "Milly", weapon: "Baguette", character: "millhouse" },
] as const;

interface Handle {
  startRun: () => Promise<void>;
  session: { pump: (chunk: number, frame: number) => void };
  game: {
    arm: (
      source: unknown,
      horizon: unknown,
      identity?: { factionId?: number; characterId?: string },
    ) => void;
    simulate: (ms: number) => void;
    state: { outcome: string; frame: number; shots: number; damageDealt: number };
    column: {
      topIndex: number;
      currentChunk: number;
      ensureRow: (index: number) => boolean;
      defeatedIndices: () => number[];
    };
  };
  input: { stack: { clear: () => void; press: (d: -1 | 1) => void }; fire: { press: (by: string) => void; clear: () => void } };
  renderer: {
    lastPose: string;
    playerSprite: { select: (id: string) => Promise<void>; selected: { id: string } | null };
  };
}

/**
 * A column with squids on from the bottom.
 *
 * Squids, not a mix: two hit points is what every weapon here can clear
 * inside its own cooldown, so a climb that fires actually gets to defeat
 * something. A Pug's five outlast a Ninja's twenty-frame cooldown over the
 * frames these climbs last, and the test would then be measuring the Pug.
 *
 * 200 per thousand, chosen by measurement rather than taste. Below it the
 * climbs meet too few squids for the slow weapons to get a chance; above it
 * the unarmed autopilot plan that supplies the steering dies so early that
 * the Balloon Animal never finishes crafting.
 */
const open = async (page: Page, factionId: number, characterId?: string): Promise<void> => {
  await installServer(page, { enemyPerMille: ENEMY_PER_MILLE, enemyCumulative: [0, 100, 100, 100] });
  await page.goto("/play");
  await page.waitForFunction(() => Boolean((window as never as { __cosmicJump?: unknown }).__cosmicJump));
  await page.evaluate(async () => {
    await (window as never as { __cosmicJump: Handle }).__cosmicJump.startRun();
  });
  await page.waitForFunction(
    () =>
      (window as never as { __cosmicJump: Handle }).__cosmicJump.game.state.frame === 0 &&
      Boolean((window as never as { __cosmicJump: Handle }).__cosmicJump.session),
  );
  // Re-arm with the faction under test. The faction is fixed when a run is
  // armed, because it decides the weapon and the weapon changes the run.
  // **Wearing the character, not only carrying the faction** (Phase 3I).
  // The faction decides the weapon and the character decides the drawing, so
  // a test of the two-frame attack has to choose one of them as well.
  await page.evaluate(
    async ({ faction, character }) => {
      const { game, session, renderer } = (window as never as { __cosmicJump: Handle }).__cosmicJump;
      if (character !== undefined) await renderer.playerSprite.select(character);
      game.arm(session, session as unknown, {
        factionId: faction,
        ...(character === undefined ? {} : { characterId: character }),
      });
    },
    { faction: factionId, character: characterId },
  );
};

/** Grows the column over the network, the way the game does. */
const growColumn = (page: Page, rows: number): Promise<void> =>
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
 * Plays an autopilot climb that fires, through the real loop with the renderer
 * attached, folding the trace hash frame by frame; then replays the same two
 * tracks headless and reports both.
 *
 * **When to fire is not one rule, and that is a fact about the weapons rather
 * than a convenience for the test.** Measured over climbs of this length:
 *
 * - holding fire from frame 0 spends a 180-frame cooldown on an opening shot
 *   straight up at an empty sky, which is what `aimUp` does with no target -
 *   so the Flintlock, Sword, Barrier and Balloon all fired and all missed,
 *   while the two fast weapons hit by sheer rate of fire;
 * - firing whenever a target is **in view** works for everything that travels,
 *   because a projectile auto-aims and crosses the gap itself - but it wastes
 *   the Sword's swing and the Barrier's activation on an enemy 300 px away;
 * - firing only when a target is **in reach** fixes both melee weapons and
 *   breaks the Balloon Animal, which spends sixty frames crafting and so has
 *   to begin long before the enemy arrives.
 *
 * So: **a weapon that travels fires at anything in view; a melee weapon waits
 * until it can reach.** Two lines, and the same rule the armed solver wants.
 */
const climb = (page: Page, factionId: number) =>
  page.evaluate(
    async ({ core: corePath, autopilot: autopilotPath, faction, melee }) => {
      const core = (await import(/* @vite-ignore */ corePath)) as typeof import("../src/scene/coreForTests.js");
      const helpers = (await import(/* @vite-ignore */ autopilotPath)) as {
        autoTape: (source: unknown, maxFrames: number) => Int8Array;
      };
      const { game, input, session, renderer } = (
        window as never as { __cosmicJump: Handle & { session: unknown } }
      ).__cosmicJump;

      const steer = helpers.autoTape(session, 2000);
      game.arm(session, session as unknown, { factionId: faction });
      document.body.dataset.screen = "climbing";
      // Whether this faction's weapon travels, from the weapon table itself
      // rather than from a list in the test.
      const travels = core.statsOf(core.weaponOf(faction)).projectile;

      let hash = core.FNV_OFFSET_BASIS;
      let frame = 0;
      const fire: number[] = [];
      for (let guard = 0; frame < steer.length && guard < steer.length * 400; guard += 1) {
        if (game.state.outcome !== "climbing") break;
        const direction = steer[frame] as number;
        input.stack.clear();
        if (direction !== 0) input.stack.press(direction as -1 | 1);
        // Through the real input layer. A weapon that travels fires at
        // anything in view; a melee weapon waits until it can reach.
        const target = core.findTarget(game.state as never, game.column as never) as
          | { dx: number; dy: number }
          | null;
        const aiming =
          target !== null &&
          (travels || target.dx * target.dx + target.dy * target.dy <= melee * melee);
        if (aiming) input.fire.press("test");
        else input.fire.clear();
        const before = game.state.frame;
        game.simulate(1000 / 60);
        if (game.state.frame === before) {
          await new Promise((resolve) => {
            setTimeout(resolve, 2);
          });
          continue;
        }
        hash = core.foldFrame(hash, game.state as never);
        fire.push(aiming ? 1 : 0);
        frame += 1;
        // Let the renderer actually draw the weapon, mid-climb.
        if (frame % 24 === 0) await new Promise((r) => requestAnimationFrame(r));
      }

      // Draw twice more, so the last frame's effects are on screen.
      await new Promise((r) => requestAnimationFrame(r));
      await new Promise((r) => requestAnimationFrame(r));

      const headless = core.runTape(
        session as never,
        steer.subarray(0, frame),
        Int8Array.from(fire),
        faction,
      );
      return {
        attached: hash >>> 0,
        frames: frame,
        outcome: game.state.outcome,
        shots: game.state.shots,
        damage: game.state.damageDealt,
        defeated: game.column.defeatedIndices().length,
        pose: renderer.lastPose,
        headless: {
          hash: headless.traceHash,
          frames: headless.frames,
          shots: headless.shots,
          damage: headless.damageDealt,
          defeats: [...headless.defeats],
        },
      };
    },
    {
      core: "/src/scene/coreForTests.ts",
      autopilot: autopilotModule,
      faction: factionId,
      melee: MELEE_REACH,
    },
  );

test.describe("a climb that fires", () => {
  for (const faction of FACTIONS) {
    test(`defeats something with the ${faction.weapon} and reproduces the headless trace hash`, async ({
      page,
    }) => {
      test.setTimeout(60_000);
      await open(page, faction.id, faction.character);
      await growColumn(page, 120);

      const result = await climb(page, faction.id);

      expect(result.frames, "the climb should have run").toBeGreaterThan(60);
      expect(result.shots, `the ${faction.weapon} should have fired`).toBeGreaterThan(0);
      expect(result.damage, `the ${faction.weapon} should have dealt damage`).toBeGreaterThan(0);
      expect(result.defeated, `the ${faction.weapon} should have defeated something`).toBeGreaterThan(0);

      // The whole point: drawing a weapon cannot change the run.
      expect(result.attached).toBe(result.headless.hash);
      expect(result.headless.frames).toBe(result.frames);
      expect(result.headless.shots).toBe(result.shots);
      expect(result.headless.damage).toBe(result.damage);
      expect(
        result.headless.defeats.reduce((a, b) => a + b, 0),
        "and the replay agrees about the kills",
      ).toBe(result.defeated);
    });
  }

  test("draws nothing of a weapon into the simulation with no faction", async ({ page }) => {
    // The control. Faction 0 carries no weapon, so holding fire does nothing
    // at all - and if the weapon draw pass had touched the simulation, this is
    // the test that would still have passed by being wrong everywhere.
    await open(page, 0);
    await growColumn(page, 120);
    const result = await climb(page, 0);
    expect(result.shots).toBe(0);
    expect(result.damage).toBe(0);
    expect(result.attached).toBe(result.headless.hash);
  });

  test.describe("with reduced motion", () => {
    test.use({ reducedMotion: "reduce" });

    test("still draws every weapon, and still cannot change the run", async ({ page }) => {
      // Reduced motion changes what the weapon layer draws - a muzzle flash
      // holds instead of fading, the sword's trail is one shape rather than a
      // stack, the barrier does not pulse, the balloon dog does not hop - and
      // nothing is removed, because a reach a player cannot see is a reach
      // they cannot use.
      //
      // What it must not change is the run. The whole weapon layer is a second
      // code path under this media query, so the trace hash is checked again
      // here rather than assumed from the tests above.
      for (const faction of [1, 3, 4, 6]) {
        await open(page, faction);
        await growColumn(page, 120);
        const result = await climb(page, faction);
        expect(result.shots, `faction ${faction} fired`).toBeGreaterThan(0);
        expect(result.damage, `faction ${faction} dealt damage`).toBeGreaterThan(0);
        expect(result.attached, `faction ${faction} trace hash`).toBe(result.headless.hash);
      }
    });
  });

  test("shows the attack pose while attacking", async ({ page }) => {
    // The Monk, because its action is 180 frames long: a projectile weapon's
    // muzzle window is eight frames and would need the climb to end inside it.
    await open(page, 3);
    await growColumn(page, 60);
    const pose = await page.evaluate(async () => {
      const { game, input, session, renderer } = (
        window as never as { __cosmicJump: Handle & { session: unknown } }
      ).__cosmicJump;
      game.arm(session, session as unknown, { factionId: 3 });
      document.body.dataset.screen = "climbing";
      input.fire.press("test");
      // One frame to activate the barrier, then draw.
      game.simulate(1000 / 60);
      await new Promise((r) => requestAnimationFrame(r));
      const during = renderer.lastPose;
      // Let go and run past the barrier's 180-frame window.
      input.fire.clear();
      for (let i = 0; i < 200 && game.state.outcome === "climbing"; i += 1) {
        game.simulate(1000 / 60);
      }
      await new Promise((r) => requestAnimationFrame(r));
      return { during, after: renderer.lastPose };
    });
    expect(pose.during, "the barrier is an attack").toBe("attack");
    expect(pose.after, "and the pose goes back afterwards").not.toBe("attack");
  });
});
