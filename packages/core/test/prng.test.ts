import { describe, expect, it } from "vitest";
import { Xoshiro128, makeRng, seedToWords } from "../src/prng.js";

/**
 * An independent xoshiro128** in BigInt, written straight from the algorithm
 * rather than from the implementation under test. It shares no arithmetic with
 * it, so it catches exactly the class of bug that matters here: a wrong rotate,
 * a lost carry in Math.imul, or a sign leaking out of a shift.
 */
const MASK = 0xffffffffn;
const rotlBig = (x: bigint, k: bigint): bigint => ((x << k) | (x >> (32n - k))) & MASK;

class ReferenceXoshiro {
  private s: [bigint, bigint, bigint, bigint];
  constructor(words: readonly [number, number, number, number]) {
    this.s = [BigInt(words[0]), BigInt(words[1]), BigInt(words[2]), BigInt(words[3])];
  }
  next(): bigint {
    const result = (rotlBig((this.s[1] * 5n) & MASK, 7n) * 9n) & MASK;
    const t = (this.s[1] << 9n) & MASK;
    this.s[2] ^= this.s[0];
    this.s[3] ^= this.s[1];
    this.s[1] ^= this.s[2];
    this.s[0] ^= this.s[3];
    this.s[2] ^= t;
    this.s[3] = rotlBig(this.s[3], 11n);
    return result;
  }
}

describe("seedToWords", () => {
  it("reads bytes 0-15 big-endian and ignores the reserved half", () => {
    const seed = "0102030405060708090a0b0c0d0e0f10" + "f".repeat(32);
    expect(seedToWords(seed)).toEqual([0x01020304, 0x05060708, 0x090a0b0c, 0x0d0e0f10]);
  });

  it("rejects malformed seeds", () => {
    expect(() => seedToWords("abc")).toThrow();
    expect(() => seedToWords("A".repeat(64))).toThrow();
  });
});

describe("xoshiro128**", () => {
  it("matches an independent BigInt implementation over 10000 outputs", () => {
    const words: [number, number, number, number] = [0x9e3779b9, 0x243f6a88, 0x85a308d3, 0x13198a2e];
    const actual = new Xoshiro128(words);
    const reference = new ReferenceXoshiro(words);
    for (let i = 0; i < 10000; i += 1) {
      expect(BigInt(actual.next())).toBe(reference.next());
    }
  });

  it("produces uint32 values only", () => {
    const rng = makeRng("a".repeat(64));
    for (let i = 0; i < 1000; i += 1) {
      const v = rng.next();
      expect(Number.isInteger(v)).toBe(true);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(0xffffffff);
    }
  });

  it("is reproducible from the same seed", () => {
    const seed = "b".repeat(64);
    const a = makeRng(seed);
    const b = makeRng(seed);
    for (let i = 0; i < 500; i += 1) expect(a.next()).toBe(b.next());
  });

  it("counts every output drawn", () => {
    const rng = makeRng("c".repeat(64));
    for (let i = 0; i < 17; i += 1) rng.next();
    expect(rng.count).toBe(17);
  });
});
