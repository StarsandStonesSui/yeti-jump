import { type Page, test } from "@playwright/test";
import { type FakeServerOptions, bandIdentityFor, installServer } from "./server.js";

/**
 * The climb's frame rate, with the panels on and with them taken away.
 *
 * **Off by default**, like `panels-shots.spec.ts`: it asserts nothing and the
 * standing rule is that suite runs stay lean. It exists because the desktop
 * panels brief's one hard condition is that the scenery must not cost the
 * climb frames, and that condition is otherwise unverifiable. Prompt G1
 * restyles every one of those boxes, so it is measured again.
 *
 *     COSMIC_JUMP_FPS=1 npx playwright test --config packages/client/playwright.config.ts \
 *       --project=chromium --project=webkit fps.spec.ts
 *
 * **The method is Phase 3J decision Q's**: time 180 animation frames with the
 * panels up and 180 with them taken away, back to back, in the same run and on
 * the same page, so the two numbers come off the same machine in the same
 * state. The figure printed is frames per second over that window; what
 * matters is the gap between the two, not the absolute.
 *
 * **One thing is new, and it had to be.** Decision Q took the two samples in
 * order, with and then without. Headless WebKit on this machine drifts by tens
 * of per cent over a minute, and by tens of per cent again between one run of
 * this file and the next: the same page, with the panels taken away, measured
 * 44 fps in one run and 33 in the one after it. An ordered pair, and a pair
 * taken from two runs, both measure that drift rather than the panels.
 *
 * So the two states are **interleaved and paired**. Five rounds of
 * with-then-without on the same page, and what is reported is the **median of
 * each round's own ratio** - what the panels cost, measured five times within
 * seconds of itself and with the middle one taken. A round the machine spoils
 * spoils both halves of that round together, and the median throws it out.
 * Everything else is decision Q's: 180 frames, the same page, the same way of
 * taking the panels away.
 */

const MEASURING = process.env.COSMIC_JUMP_FPS === "1";
const SCALE = 65536;
const BAND_METRES = 500;
/** Frames per sample. Decision Q's figure. */
const FRAMES = 180;
/** Rounds of with-then-without. The median round is the figure. */
const SAMPLES = 5;

interface Handle {
  startRun: () => Promise<void>;
  bands: { learnBand: (index: number, identity: Record<string, unknown>) => void };
  game: { begin: () => void; resnap: () => void; currentPhase: string; state: Record<string, number> };
}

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

/** One round: the frame rate with the panels, and then without them. */
interface Round {
  readonly on: number;
  readonly off: number;
}

/**
 * Frames per second with the panels and without, interleaved and paired.
 *
 * The panels are taken away exactly as decision Q took them: by clearing the
 * attribute the script writes, which is what every rule in that section of the
 * stylesheet is gated on, so the page is the page with no panels at all.
 */
const rounds = (page: Page): Promise<readonly Round[]> =>
  page.evaluate(
    async ({ frames, samples }) => {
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
      const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 400));

      const taken: { on: number; off: number }[] = [];
      for (let round = 0; round < samples; round += 1) {
        document.body.dataset.panels = "on";
        await settle();
        const on = await once();
        document.body.dataset.panels = "off";
        await settle();
        const off = await once();
        taken.push({ on, off });
      }
      document.body.dataset.panels = "on";
      return taken;
    },
    { frames: FRAMES, samples: SAMPLES },
  );

/** The middle of a list of numbers, which is what every figure here is. */
const median = (values: readonly number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[(sorted.length - 1) >> 1] ?? 0;
};

const to1 = (value: number): string => (Math.round(value * 10) / 10).toFixed(1);

test.describe("the climb's frame rate", () => {
  test.skip(!MEASURING, "on demand only: set COSMIC_JUMP_FPS=1");
  test.setTimeout(600_000);

  for (const [edition, path] of [
    ["Cosmic Jump", "/play"],
    ["Yeti Jump", "/yeti/play"],
  ] as const) {
    for (const size of [
      { name: "1920x1080", width: 1920, height: 1080 },
      { name: "1440x900", width: 1440, height: 900 },
    ]) {
      test(`${edition} at ${size.name}`, async ({ page }, info) => {
        await page.setViewportSize({ width: size.width, height: size.height });
        const rows = Array.from({ length: 12 }, (_unused, index) => ({
          rank: index + 1,
          nickname: `Climber ${index + 1}`,
          metres: 1200 - index * 70,
          frames: 3000 + index * 60,
          summited: false,
          runId: `run-${index + 1}`,
          at: 0,
        }));
        const options: FakeServerOptions = path.startsWith("/yeti")
          ? {
              wallets: true,
              sessionAddress: `0x${"7c".repeat(32)}`,
              yetiBoard: {
                all: rows.map((row) => ({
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
          : { daily: rows };
        await installServer(page, options);
        await page.goto(path);
        await page.waitForFunction(() =>
          Boolean((window as never as { __cosmicJump?: unknown }).__cosmicJump),
        );
        await climbing(page);
        await flyTo(page, 1180);
        // The panels' own tick, the sky's fade and the board's fetch all have
        // to have happened, or the "with" number is a number without them.
        await page.waitForTimeout(2500);

        const taken = await rounds(page);
        const withPanels = median(taken.map((round) => round.on));
        const without = median(taken.map((round) => round.off));
        // The median of the per-round ratios, not the ratio of the medians:
        // each round's two halves are seconds apart, so a round the machine
        // spoils is spoiled on both sides and cancels.
        const kept = median(taken.map((round) => (round.off === 0 ? 1 : round.on / round.off)));
        const drop = (1 - kept) * 100;
        const spread = taken
          .map((round) => `${to1(round.on)}/${to1(round.off)}`)
          .join(" ");
        const line = `${edition} ${size.name}: ${to1(withPanels)} fps with the panels, ${to1(without)} fps without, the panels cost ${drop >= 0 ? "-" : "+"}${Math.abs(drop).toFixed(1)}% [${spread}]`;
        // eslint-disable-next-line no-console
        console.log(line);
        await info.attach("fps", { body: line, contentType: "text/plain" });
      });
    }
  }
});
