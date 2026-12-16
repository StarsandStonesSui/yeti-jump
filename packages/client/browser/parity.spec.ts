import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";

interface Golden {
  cases: {
    name: string;
    seed: string;
    /**
     * Which test table the case was recorded against: "dense" is enemy-rich,
     * "armoury" is enemies and pickups together (Phase 3E), and absent means
     * the real shipped table.
     *
     * **Every table named in the fixture has to be resolved here**, or a case
     * recorded against one of them replays against a different column and
     * fails for a reason that has nothing to do with the engine - which is
     * exactly what the armoury cases did the first time they were generated.
     */
    bands?: string;
    runs: [number, number][];
    /** The fire track (Phase 3B). Absent when the run never fired. */
    fire?: [number, number][];
    /** The tape's faction, which picks the weapon. Absent means none. */
    faction?: number;
    /** The climb (amendment 5). Absent means the classic climb. */
    mode?: number;
    metres: number;
    frames: number;
    traceHash: number;
  }[];
}

// A URL pathname is already slash-separated on Windows: "/C:/Users/...".
const rootPath = new URL("../../..", import.meta.url).pathname;
const golden = JSON.parse(
  readFileSync(new URL("../../../fixtures/golden.json", import.meta.url), "utf8"),
) as Golden;

/** Vite serves workspace files under /@fs, so the browser runs the same source Node did. */
const coreModule = "/@fs" + rootPath + "packages/core/src/index.ts";
/**
 * The fixtures are generated against the documented test chunk source, whose
 * key derivation is written out in its own header. The browser has to use the
 * same one or it is not replaying the same column.
 */
const sourceModule = "/@fs" + rootPath + "packages/core/test/source.ts";

test.describe("cross-engine determinism", () => {
  test("reproduces every golden trace hash", async ({ page }) => {
    await page.goto("/play");

    const results = await page.evaluate(
      async ({ modulePath, sourcePath, cases }) => {
        const core = (await import(/* @vite-ignore */ modulePath)) as {
          runTape: (
            source: unknown,
            steer: Int8Array,
            fire?: Int8Array,
            factionId?: number,
            mode?: number,
          ) => { metres: number; frames: number; traceHash: number };
        };
        const fixtures = (await import(/* @vite-ignore */ sourcePath)) as {
          testSource: (seed: string, options?: { bands?: unknown }) => unknown;
          TEST_BANDS_DENSE: unknown;
          TEST_BANDS_ARMOURY: unknown;
        };
        const tableFor = (name: string | undefined): unknown =>
          name === "dense"
            ? fixtures.TEST_BANDS_DENSE
            : name === "armoury"
              ? fixtures.TEST_BANDS_ARMOURY
              : undefined;
        const expand = (runs: [number, number][]): Int8Array => {
          const total = runs.reduce((sum, run) => sum + run[1], 0);
          const track = new Int8Array(total);
          let index = 0;
          for (const [value, length] of runs) {
            for (let i = 0; i < length; i += 1, index += 1) track[index] = value;
          }
          return track;
        };
        return cases.map((item) => {
          const bands = tableFor(item.bands);
          const source =
            bands === undefined
              ? fixtures.testSource(item.seed)
              : fixtures.testSource(item.seed, { bands });
          // Both tracks and the faction, or the browser is replaying a
          // different run from the one Node recorded (Phase 3B).
          const result = core.runTape(
            source,
            expand(item.runs),
            item.fire === undefined ? undefined : expand(item.fire),
            item.faction ?? 0,
            // The climb (amendment 5): a Cinder case replayed as a classic
            // one would have no flame, and would not be the run recorded.
            item.mode ?? 0,
          );
          return { name: item.name, ...result };
        });
      },
      { modulePath: coreModule, sourcePath: sourceModule, cases: golden.cases },
    );

    expect(results).toHaveLength(golden.cases.length);
    for (const [index, actual] of results.entries()) {
      const expected = golden.cases[index]!;
      expect(
        { name: actual.name, metres: actual.metres, frames: actual.frames, traceHash: actual.traceHash },
        `golden case ${expected.name}`,
      ).toEqual({
        name: expected.name,
        metres: expected.metres,
        frames: expected.frames,
        traceHash: expected.traceHash,
      });
    }
  });

  test("agrees with Node on fixed-point edge cases", async ({ page }) => {
    await page.goto("/play");
    const values = await page.evaluate(
      async ({ modulePath }) => {
        const core = (await import(/* @vite-ignore */ modulePath)) as {
          fxMul: (a: number, b: number) => number;
          fxDiv: (a: number, b: number) => number;
          toFx: (n: number) => number;
        };
        const { fxMul, fxDiv, toFx } = core;
        return [
          fxMul(toFx(-1.5), toFx(1.5)),
          fxMul(1, 1),
          fxMul(-1, 1),
          fxDiv(toFx(10), toFx(4)),
          fxDiv(toFx(-10), toFx(3)),
          toFx(-11.5),
          toFx(0.42),
        ];
      },
      { modulePath: coreModule },
    );
    // These are the values Node produces; any engine that disagrees has a float.
    expect(values).toEqual([-147456, 0, 0, 163840, -218453, -753664, 27525]);
  });
});
