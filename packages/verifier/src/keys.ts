/**
 * Chunk key derivation (amendment 4.1.4).
 *
 * This is the only place in the project that turns a master seed into chunk
 * keys, and it lives here rather than in `packages/core` because core may not
 * import crypto (amendment 4.3). The core is handed sixteen raw bytes per
 * stream and has no opinion about where they came from.
 *
 *   key(c, s) = HMAC-SHA256(masterSeed, LABEL || u32be(c) || u8(s))[0..16]
 *
 * The label is versioned so that a later change to derivation cannot silently
 * collide with records already signed.
 */
import { createHmac, randomBytes } from "node:crypto";
import { STREAM_COUNT, STREAM_KEY_BYTES } from "@cosmic-jump/core";

/**
 * ASCII, no terminator.
 *
 * **An identifier fixed at launch. Do not change these bytes.** The text is
 * historical - it is the name the game shipped under - and renaming the game
 * does not rename it. No player ever sees it: it is not copy, it is the
 * domain separator every chunk key is an HMAC over.
 *
 * Change one character and two things break at once. Runs that are open when
 * the server restarts can no longer fetch their column, because the keys the
 * client already holds were derived under the old label; and the stored master
 * seeds stop regenerating the columns that past runs were played on, so
 * replaying a stored run fails. `test/keys.test.ts` pins the value.
 */
export const CHUNK_LABEL = "sui-jump/chunk/v1";
export const MASTER_SEED_BYTES = 32;

/** A master seed. 32 bytes from a CSPRNG, never sent to a client (4.1.2). */
export const drawMasterSeed = (): Uint8Array => new Uint8Array(randomBytes(MASTER_SEED_BYTES));

export const deriveChunkKey = (
  masterSeed: Uint8Array,
  chunkIndex: number,
  streamId: number,
): Uint8Array => {
  if (masterSeed.length !== MASTER_SEED_BYTES) {
    throw new Error(`master seed must be ${MASTER_SEED_BYTES} bytes, got ${masterSeed.length}`);
  }
  if (!Number.isInteger(chunkIndex) || chunkIndex < 0 || chunkIndex > 0xffffffff) {
    throw new Error(`chunk index out of range: ${chunkIndex}`);
  }
  if (!Number.isInteger(streamId) || streamId < 0 || streamId > 0xff) {
    throw new Error(`stream id out of range: ${streamId}`);
  }

  const message = Buffer.alloc(CHUNK_LABEL.length + 5);
  message.write(CHUNK_LABEL, 0, "ascii");
  message.writeUInt32BE(chunkIndex, CHUNK_LABEL.length);
  message.writeUInt8(streamId, CHUNK_LABEL.length + 4);

  const digest = createHmac("sha256", Buffer.from(masterSeed)).update(message).digest();
  return new Uint8Array(digest.subarray(0, STREAM_KEY_BYTES));
};

/** Every stream's key for one chunk, indexed by stream id. */
export const deriveChunkKeys = (masterSeed: Uint8Array, chunkIndex: number): Uint8Array[] => {
  const keys: Uint8Array[] = [];
  for (let stream = 0; stream < STREAM_COUNT; stream += 1) {
    keys.push(deriveChunkKey(masterSeed, chunkIndex, stream));
  }
  return keys;
};

export const toHex = (bytes: Uint8Array): string => Buffer.from(bytes).toString("hex");
export const fromHex = (hex: string): Uint8Array => new Uint8Array(Buffer.from(hex, "hex"));
