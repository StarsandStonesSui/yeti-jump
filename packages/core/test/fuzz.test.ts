import { describe, expect, it } from "vitest";
import { testSource } from "./source.js";
import { runTape } from "../src/runner.js";
import { TestRandom, makeTape, seedOf } from "./helpers.js";

describe("fuzz replay", () => {
  it(
    "replays 10,000 tapes across 100 seeds to identical trace hashes",
    () => {
      const random = new TestRandom(20260916);
      let longest = 0;

      for (let s = 0; s < 100; s += 1) {
        const seed = seedOf(`fuzz-${s}`);
        for (let t = 0; t < 100; t += 1) {
          const steer = makeTape(random, 200 + random.below(3000));
          const first = runTape(testSource(seed), steer);
          const second = runTape(testSource(seed), steer);
          expect(second).toEqual(first);
          longest = Math.max(longest, first.frames);
        }
      }

      // A fuzz suite where every run dies on frame two proves nothing.
      expect(longest).toBeGreaterThan(200);
    },
    { timeout: 300000 },
  );

  it("gives different seeds different columns", () => {
    const steer = new Int8Array(600);
    const a = runTape(testSource(seedOf("a")), steer);
    const b = runTape(testSource(seedOf("b")), steer);
    expect(a.traceHash).not.toBe(b.traceHash);
  });

  it("stops at the end of a tape without dying", () => {
    const result = runTape(testSource(seedOf("short")), new Int8Array(10));
    expect(result.frames).toBe(10);
    expect(result.outcome).toBe("climbing");
  });
});
