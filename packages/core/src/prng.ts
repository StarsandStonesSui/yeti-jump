/**
 * xoshiro128** on four uint32 words (spec 3.2). Integer only: Math.imul and
 * >>> 0 keep every intermediate inside uint32 so this transliterates directly
 * into a language without floating point.
 */

const rotl = (x: number, k: number): number => (((x << k) | (x >>> (32 - k))) >>> 0);

export class Xoshiro128 {
  private s0: number;
  private s1: number;
  private s2: number;
  private s3: number;
  /** Number of outputs drawn. Used by the stream-alignment test. */
  private drawn = 0;

  constructor(words: readonly [number, number, number, number]) {
    this.s0 = words[0] >>> 0;
    this.s1 = words[1] >>> 0;
    this.s2 = words[2] >>> 0;
    this.s3 = words[3] >>> 0;
  }

  get count(): number {
    return this.drawn;
  }

  next(): number {
    const result = (Math.imul(rotl(Math.imul(this.s1, 5), 7), 9) >>> 0);

    const t = (this.s1 << 9) >>> 0;
    this.s2 = (this.s2 ^ this.s0) >>> 0;
    this.s3 = (this.s3 ^ this.s1) >>> 0;
    this.s1 = (this.s1 ^ this.s2) >>> 0;
    this.s0 = (this.s0 ^ this.s3) >>> 0;
    this.s2 = (this.s2 ^ t) >>> 0;
    this.s3 = rotl(this.s3, 11);

    this.drawn += 1;
    return result;
  }
}

/**
 * Seeds a stream from the sixteen raw bytes of a chunk key (amendment 4.1.5),
 * big-endian, four bytes per word.
 *
 * The all-zero guard exists because xoshiro128** is degenerate from an all-zero
 * state and would return zero for ever. An HMAC will not produce sixteen zero
 * bytes by chance, but the core must be total, and a guard two implementations
 * might each invent differently is a divergence waiting to happen. So it is
 * specified: if every word is zero, the first becomes 1.
 */
export const wordsFromKey = (key: Uint8Array): [number, number, number, number] => {
  if (key.length !== 16) throw new Error(`a stream key is 16 bytes, got ${key.length}`);
  const words: number[] = [];
  for (let w = 0; w < 4; w += 1) {
    let value = 0;
    for (let b = 0; b < 4; b += 1) value = ((value << 8) | (key[w * 4 + b] as number)) >>> 0;
    words.push(value);
  }
  if (((words[0] as number) | (words[1] as number) | (words[2] as number) | (words[3] as number)) === 0) {
    words[0] = 1;
  }
  return [words[0] as number, words[1] as number, words[2] as number, words[3] as number];
};

export const makeRngFromKey = (key: Uint8Array): Xoshiro128 => new Xoshiro128(wordsFromKey(key));

const HEX = /^[0-9a-f]{64}$/;

export const isValidSeed = (seed: string): boolean => HEX.test(seed);

/**
 * Seed words come from bytes 0-15 of the 32-byte round seed, big-endian.
 * Bytes 16-31 are reserved and must not be repurposed.
 */
export const seedToWords = (seed: string): [number, number, number, number] => {
  if (!isValidSeed(seed)) {
    throw new Error("seed must be 64 lowercase hex characters");
  }
  const words: number[] = [];
  for (let w = 0; w < 4; w += 1) {
    let value = 0;
    for (let b = 0; b < 4; b += 1) {
      const offset = (w * 4 + b) * 2;
      const byte = parseInt(seed.slice(offset, offset + 2), 16);
      value = ((value << 8) | byte) >>> 0;
    }
    words.push(value);
  }
  return [words[0] as number, words[1] as number, words[2] as number, words[3] as number];
};

export const makeRng = (seed: string): Xoshiro128 => new Xoshiro128(seedToWords(seed));
