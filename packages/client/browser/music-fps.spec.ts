import { type Page, test } from "@playwright/test";
import { type FakeServerOptions, bandIdentityFor, installServer } from "./server.js";

/**
 * The climb's frame rate with the soundtrack playing, and with it off
 * (prompt M1, ground rule 6).
 *
 * **Off by default**, like `fps.spec.ts` and `volume-shots.spec.ts`: it
 * asserts nothing, and the standing rule is that suite runs stay lean. It
 * exists because the brief's one hard condition on the music is that it must
 * not cost the climb more than 5% of its frame rate, and that is otherwise
 * unverifiable.
 *
 *     COSMIC_JUMP_FPS=1 npx playwright test --config packages/client/playwright.config.ts \
 *       --project=chromium --project=webkit music-fps.spec.ts --workers=1
 *
 * **The method is decision J's**, which is decision Q's rebuilt: five rounds
 * of with-then-without on one page, 180 animation frames each, and the figure
 * reported is the **median of each round's own ratio**. Headless WebKit on
 * this machine drifts by tens of per cent over a minute, so an ordered pair
 * measures the drift; a round the machine spoils is spoiled on both halves
 * together and the median throws it out.
 *
 * **What "without" is.** Music off is the music volume at zero, which is the
 * state the brief's ground rule 7 requires: no track is fetched, no buffer is
 * held, and no source node is running. That is the page as it was before this
 * prompt, with one exception kept deliberately - the director's 250 ms tick
 * still runs, because it is part of the change and its cost belongs in the
 * "with" column as much as the decoding and the mixing do.
 *
 * Re-arming the "with" half means a fetch and a decode, so each round waits
 * for a track to be playing again before it times anything.
 */

const MEASURING = process.env.COSMIC_JUMP_FPS === "1";
const SCALE = 65536;
const BAND_METRES = 500;
/** Frames per sample. Decision Q's figure, kept. */
const FRAMES = 180;
/** Rounds of with-then-without. The median round is the figure. */
const SAMPLES = 5;
/** Where the climber is put: band 2, with a third band known above it. */
const METRES = 1_180;

interface Handle {
  startRun: () => Promise<void>;
  bands: { learnBand: (index: number, identity: Record<string, unknown>) => void };
  game: { begin: () => void; resnap: () => void; currentPhase: string; state: Record<string, number> };
  sound: {
    audio: {
      musicReady: boolean;
      musicPlaying: string | null;
      musicResident: readonly string[];
      musicBytes: number;
      setMusicVolume: (level: number) => void;
    };
    music: { atMetres: (metres: number) => void };
  };
}

type Planted = { __cosmicJump: Handle };

/**
 * Opens a climb the way a player does, because the press is the point: a real
 * user gesture is the only thing that may create an `AudioContext`.
 */
const openAndClimb = async (page: Page, path: string, options: FakeServerOptions): Promise<void> => {
  await installServer(page, options);
  await page.goto(path);
  await page.waitForFunction(() => Boolean((window as never as { __cosmicJump?: unknown }).__cosmicJump));
  /**
   * Playwright's WebKit build on Windows has no Web Audio at all - neither
   * `AudioContext` nor `webkitAudioContext` - so there is nothing to weigh
   * there and the pair would be two identical pages. `fps.spec.ts` is what
   * answers for WebKit: it says whether the climb's frame rate is where
   * decision J left it, which is the only question this change raises for a
   * browser that cannot play a note.
   */
  const audible = await page.evaluate(
    () => "AudioContext" in window || "webkitAudioContext" in window,
  );
  test.skip(!audible, "this browser build has no Web Audio at all, so there is nothing to weigh");
  await page.locator("#attract-go").click();
  await page.waitForFunction(() => (window as never as Planted).__cosmicJump.sound.audio.musicReady);
  await page.waitForFunction(
    () => (window as never as Planted).__cosmicJump.game.currentPhase === "ready",
  );
  await page.evaluate(() => {
    (window as never as Planted).__cosmicJump.game.begin();
  });
  await page.waitForFunction(() => document.body.dataset.screen === "climbing");
};

/** Puts the climber in band 2, with the bands around it known. */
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

/** One round: the frame rate with the music, and then without it. */
interface Round {
  readonly on: number;
  readonly off: number;
}

const rounds = (page: Page, metres: number): Promise<readonly Round[]> =>
  page.evaluate(
    async ({ frames, samples, at }) => {
      const { sound } = (window as never as { __cosmicJump: Handle }).__cosmicJump;
      const once = (): Promise<number> =>
        new Promise<number>((resolve) => {
          let seen = 0;
          const started = performance.now();
          const step = (): void => {
            seen += 1;
            if (seen >= frames) {
              resolve((frames * 1000) / (performance.now() - started));
              return;
            }
            requestAnimationFrame(step);
          };
          requestAnimationFrame(step);
        });
      const settle = (ms: number): Promise<void> =>
        new Promise((resolve) => setTimeout(resolve, ms));

      /** Turns the music on and waits for a track to actually be running. */
      const arm = async (): Promise<void> => {
        sound.audio.setMusicVolume(0.7);
        const until = performance.now() + 20_000;
        while (sound.audio.musicPlaying === null && performance.now() < until) {
          sound.music.atMetres(at);
          await settle(100);
        }
      };

      const taken: { on: number; off: number }[] = [];
      for (let round = 0; round < samples; round += 1) {
        await arm();
        await settle(600);
        const on = await once();
        sound.audio.setMusicVolume(0);
        await settle(600);
        const off = await once();
        taken.push({ on, off });
      }
      await arm();
      return taken;
    },
    { frames: FRAMES, samples: SAMPLES, at: metres },
  );

/** The middle of a list of numbers, which is what every figure here is. */
const median = (values: readonly number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[(sorted.length - 1) >> 1] ?? 0;
};

const to1 = (value: number): string => (Math.round(value * 10) / 10).toFixed(1);

const boardRows = Array.from({ length: 12 }, (_unused, index) => ({
  rank: index + 1,
  nickname: `Climber ${index + 1}`,
  metres: 1200 - index * 70,
  frames: 3000 + index * 60,
  summited: false,
  runId: `run-${index + 1}`,
  at: 0,
}));

const serverFor = (path: string): FakeServerOptions =>
  path.startsWith("/yeti")
    ? {
        wallets: true,
        sessionAddress: `0x${"7c".repeat(32)}`,
        yetiBoard: {
          all: boardRows.map((row) => ({
            rank: row.rank,
            address: `0x${String(row.rank).padStart(2, "0").repeat(32)}`,
            name: row.nickname,
            named: false,
            metres: row.metres,
            frames: row.frames,
            summited: false,
            runId: row.runId,
            at: 0,
          })),
        },
      }
    : { daily: boardRows };

/**
 * Three cases rather than decision J's four. Nothing in `music.ts` or
 * `engine.ts` asks which edition it is - the slug comes from the band
 * registry either way - so one Yeti case is there to show that, and the
 * second size is Cosmic Jump's, where decision J found the size mattered.
 */
const CASES = [
  { edition: "Cosmic Jump", path: "/play", name: "1920x1080", width: 1920, height: 1080 },
  { edition: "Cosmic Jump", path: "/play", name: "1440x900", width: 1440, height: 900 },
  { edition: "Yeti Jump", path: "/yeti/play", name: "1440x900", width: 1440, height: 900 },
] as const;

test.describe("the climb's frame rate with the soundtrack", () => {
  test.skip(!MEASURING, "on demand only: set COSMIC_JUMP_FPS=1");
  test.setTimeout(600_000);

  for (const one of CASES) {
    test(`${one.edition} at ${one.name}`, async ({ page }, info) => {
      await page.setViewportSize({ width: one.width, height: one.height });
      await openAndClimb(page, one.path, serverFor(one.path));
      await flyTo(page, METRES);
      // The panels' tick, the sky's fade and the board's fetch all have to
      // have happened, or the music is measured against a busier page.
      await page.waitForTimeout(2_500);

      const taken = await rounds(page, METRES);
      const withMusic = median(taken.map((round) => round.on));
      const without = median(taken.map((round) => round.off));
      const kept = median(taken.map((round) => (round.off === 0 ? 1 : round.on / round.off)));
      const drop = (1 - kept) * 100;
      const spread = taken.map((round) => `${to1(round.on)}/${to1(round.off)}`).join(" ");
      const held = await page.evaluate(() => {
        const { audio } = (window as never as Planted).__cosmicJump.sound;
        return { resident: audio.musicResident.length, bytes: audio.musicBytes };
      });
      const line =
        `${one.edition} ${one.name}: ${to1(withMusic)} fps with the music, ${to1(without)} fps without, ` +
        `the music costs ${drop >= 0 ? "-" : "+"}${Math.abs(drop).toFixed(1)}% [${spread}] ` +
        `(${held.resident} decoded, ${(held.bytes / 1_048_576).toFixed(1)} MB)`;
      // eslint-disable-next-line no-console
      console.log(line);
      await info.attach("fps", { body: line, contentType: "text/plain" });
    });
  }
});
