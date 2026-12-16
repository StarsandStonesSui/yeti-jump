import { readFileSync } from "node:fs";
import { TEST_BANDS_ARMOURY, TEST_BANDS_DENSE, testSource } from "./source.js";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { runTape } from "../src/runner.js";

interface Golden {
  version: number;
  cases: {
    name: string;
    seed: string;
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
    outcome: string;
    /**
     * Which test table: "dense" is enemy-rich, "armoury" is enemies and
     * pickups together (Phase 3E), absent is the real shipped table.
     */
    bands?: string;
    shots?: number;
    defeats?: number[];
    /** Pickups taken, and which (Phase 3E). */
    pickups?: number;
    taken?: number[];
  }[];
}

const path = fileURLToPath(new URL("../../../fixtures/golden.json", import.meta.url));
const golden = JSON.parse(readFileSync(path, "utf8")) as Golden;

const expand = (runs: [number, number][]): Int8Array => {
  const total = runs.reduce((sum, run) => sum + run[1], 0);
  const steer = new Int8Array(total);
  let index = 0;
  for (const [direction, length] of runs) {
    for (let i = 0; i < length; i += 1, index += 1) steer[index] = direction;
  }
  return steer;
};

describe("golden tapes", () => {
  it("has enough coverage to be worth trusting", () => {
    expect(golden.cases.length).toBeGreaterThanOrEqual(20);
    expect(Math.max(...golden.cases.map((item) => item.metres))).toBeGreaterThan(500);
  });

  it("covers every weapon pickup being taken and carried (Phase 3E)", () => {
    // The same correction the enemy cases needed in 3A and the weapon cases
    // in 3B: a fixture set that recorded no Crossbow would pin the stats and
    // nothing about holding one. The armoury cases are what place them.
    const armoury = golden.cases.filter((item) => item.bands === "armoury");
    expect(armoury.length, "one case per faction").toBeGreaterThanOrEqual(7);
    const taken = new Array(8).fill(0) as number[];
    for (const item of armoury) {
      for (const [id, count] of (item.taken ?? []).entries()) {
        taken[id] = (taken[id] as number) + count;
      }
    }
    // PowerUp ids: 4 Ray Gun, 6 Crossbow, 7 Tiny Witch.
    expect(taken[4], "Ray Guns taken").toBeGreaterThan(0);
    expect(taken[6], "Crossbows taken").toBeGreaterThan(0);
    expect(taken[7], "Tiny Witches taken").toBeGreaterThan(0);
    // And the four power-up slots, so the fold over every slot is exercised.
    expect(taken[1], "Spring Shoes").toBeGreaterThan(0);
    expect(taken[2], "Bubbles").toBeGreaterThan(0);
    expect(taken[3], "Halos").toBeGreaterThan(0);
    expect(taken[5], "Rockets").toBeGreaterThan(0);
  });

  it("covers every faction firing, and some of them defeating something", () => {
    // A fixture set that recorded no shots would pin the weapon tables and
    // nothing about using them, which is the mistake the enemy cases had to
    // be corrected for in 3A.
    const armed = golden.cases.filter((item) => item.faction !== undefined);
    // Seven since amendment 4 v1.9 added Milly and the Baguette. A case set
    // that stopped at six would pin the Baguette's table and nothing about
    // throwing one, which is the mistake 3A's enemy cases had to be
    // corrected for and 3B's weapon cases after them.
    expect(new Set(armed.map((item) => item.faction))).toEqual(new Set([1, 2, 3, 4, 5, 6, 7]));
    expect(armed.filter((item) => (item.shots ?? 0) > 0).length).toBeGreaterThanOrEqual(7);
    const kills = armed.reduce(
      (sum, item) => sum + (item.defeats ?? []).reduce((a, b) => a + b, 0),
      0,
    );
    expect(kills, "the fixtures should contain real kills").toBeGreaterThan(0);
  });

  it("covers the Cinder climb, including a climber the flame reaches (amendment 5)", () => {
    // Recorded beside the classic cases rather than instead of them: the
    // classic climb's fixtures are what prove amendment 5 changed nothing
    // about it, so they stay exactly as they were.
    const cinder = golden.cases.filter((item) => item.mode === 1);
    expect(cinder.length).toBeGreaterThanOrEqual(6);
    expect(cinder.some((item) => item.outcome === "burned")).toBe(true);
    expect(golden.cases.filter((item) => item.mode === undefined).length).toBeGreaterThanOrEqual(58);
  });

  for (const testCase of golden.cases) {
    it(`reproduces ${testCase.name}`, () => {
      const bands =
        testCase.bands === "dense"
          ? TEST_BANDS_DENSE
          : testCase.bands === "armoury"
            ? TEST_BANDS_ARMOURY
            : undefined;
      const source =
        bands === undefined
          ? testSource(testCase.seed)
          : testSource(testCase.seed, { bands });
      const result = runTape(
        source,
        expand(testCase.runs),
        testCase.fire === undefined ? undefined : expand(testCase.fire),
        testCase.faction ?? 0,
        testCase.mode ?? 0,
      );
      expect(result.metres).toBe(testCase.metres);
      expect(result.frames).toBe(testCase.frames);
      expect(result.traceHash).toBe(testCase.traceHash);
      expect(result.outcome).toBe(testCase.outcome);
      if (testCase.shots !== undefined) expect(result.shots).toBe(testCase.shots);
      if (testCase.defeats !== undefined) expect([...result.defeats]).toEqual(testCase.defeats);
      if (testCase.pickups !== undefined) expect(result.pickups).toBe(testCase.pickups);
      if (testCase.taken !== undefined) expect([...result.taken]).toEqual(testCase.taken);
    });
  }
});
