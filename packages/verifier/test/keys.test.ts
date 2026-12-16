import { createHmac } from "node:crypto";
import { STREAM_COUNT, STREAM_KEY_BYTES } from "@cosmic-jump/core";
import { describe, expect, it } from "vitest";
import {
  CHUNK_LABEL,
  MASTER_SEED_BYTES,
  deriveChunkKey,
  deriveChunkKeys,
  drawMasterSeed,
  toHex,
} from "../src/keys.js";

const seed = new Uint8Array(32);
for (let i = 0; i < 32; i += 1) seed[i] = i * 7 + 1;

/**
 * The amendment's formula written out again, independently of the
 * implementation, so the test fails if the implementation drifts rather than
 * agreeing with itself.
 *
 *   key(c, s) = HMAC-SHA256(masterSeed, "sui-jump/chunk/v1" || u32be(c) || u8(s))[0..16]
 */
const byHand = (chunk: number, stream: number): string => {
  const label = Buffer.from("sui-jump/chunk/v1", "ascii");
  const index = Buffer.alloc(4);
  index.writeUInt32BE(chunk);
  const id = Buffer.from([stream]);
  const digest = createHmac("sha256", Buffer.from(seed))
    .update(Buffer.concat([label, index, id]))
    .digest();
  return digest.subarray(0, 16).toString("hex");
};

describe("chunk key derivation", () => {
  it("is exactly the formula in amendment 4.1.4", () => {
    expect(CHUNK_LABEL).toBe("sui-jump/chunk/v1");
    for (const chunk of [0, 1, 2, 255, 256, 70000]) {
      for (let stream = 0; stream < STREAM_COUNT; stream += 1) {
        expect(toHex(deriveChunkKey(seed, chunk, stream)), `chunk ${chunk} stream ${stream}`).toBe(
          byHand(chunk, stream),
        );
      }
    }
  });

  it("takes the first sixteen bytes of the digest", () => {
    const key = deriveChunkKey(seed, 3, 1);
    expect(key.length).toBe(STREAM_KEY_BYTES);
    const full = createHmac("sha256", Buffer.from(seed))
      .update(
        Buffer.concat([
          Buffer.from(CHUNK_LABEL, "ascii"),
          Buffer.from([0, 0, 0, 3]),
          Buffer.from([1]),
        ]),
      )
      .digest();
    expect(toHex(key)).toBe(full.subarray(0, 16).toString("hex"));
  });

  it("gives every chunk and every stream its own key", () => {
    const seen = new Set<string>();
    for (let chunk = 0; chunk < 40; chunk += 1) {
      for (const key of deriveChunkKeys(seed, chunk)) seen.add(toHex(key));
    }
    expect(seen.size).toBe(40 * STREAM_COUNT);
  });

  it("depends on the master seed", () => {
    const other = Uint8Array.from(seed);
    other[31] = (other[31] as number) ^ 1;
    expect(toHex(deriveChunkKey(other, 0, 0))).not.toBe(toHex(deriveChunkKey(seed, 0, 0)));
  });

  it("refuses a seed, chunk or stream outside the specified shape", () => {
    expect(() => deriveChunkKey(new Uint8Array(31), 0, 0)).toThrow(/32 bytes/);
    expect(() => deriveChunkKey(seed, -1, 0)).toThrow(/chunk index/);
    expect(() => deriveChunkKey(seed, 1.5, 0)).toThrow(/chunk index/);
    expect(() => deriveChunkKey(seed, 0x1_0000_0000, 0)).toThrow(/chunk index/);
    expect(() => deriveChunkKey(seed, 0, 256)).toThrow(/stream id/);
  });

  it("draws a master seed of the specified length, and a different one each time", () => {
    const first = drawMasterSeed();
    expect(first.length).toBe(MASTER_SEED_BYTES);
    expect(toHex(first)).not.toBe(toHex(drawMasterSeed()));
  });
});
