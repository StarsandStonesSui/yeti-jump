/**
 * Chunked generation (amendment 4 sections 4.1.3 to 4.1.5, and 4.3).
 *
 * The column is generated a chunk at a time from keys the server issues as the
 * camera approaches, so that a client never holds much more column than the
 * player can see. Core knows nothing about where a key came from: it receives
 * sixteen raw bytes per stream per chunk and seeds from them. Deriving those
 * bytes needs HMAC, and core may not import crypto.
 */
import { type Band, PX_PER_METRE } from "./constants.js";

/** Chunks are a fixed number of rows, not a fixed height. See amendment 4.1.3. */
export const ROWS_PER_CHUNK = 6;

/**
 * How many chunks the client holds ahead of the row the player is standing on,
 * and therefore how many the server hands over when a run opens (amendment
 * 4.1.8). A starting point, to be set by the latency log's first real
 * measurements.
 */
export const PREFETCH_CHUNKS = 2;

export const STREAM_PLATFORMS = 0;
export const STREAM_ENEMIES = 1;
export const STREAM_POWERUPS = 2;
export const STREAM_COUNT = 3;

/**
 * Outputs each stream consumes per row, on every row, whether or not they are
 * used. Enemy and power-up draws are consumed and discarded until Phase 3
 * lands, which is the point: adding that content cannot move a single platform
 * of an existing seed.
 */
export const DRAWS_PER_ROW: readonly number[] = [4, 3, 2];

export const STREAM_KEY_BYTES = 16;

/** The row a chunk starts at. */
export const chunkFirstRow = (chunkIndex: number): number => chunkIndex * ROWS_PER_CHUNK;

/** The chunk a row belongs to. */
export const chunkOf = (rowIndex: number): number => Math.floor(rowIndex / ROWS_PER_CHUNK);

/** Band parameters for one band, as delivered with a chunk. */
export interface BandDelivery {
  readonly index: number;
  readonly band: Band;
}

/**
 * The summit, delivered only inside the chunk that contains it. A client that
 * has not reached the final chunk cannot tell whether the next chunk is the
 * last, which is the whole of amendment 4.2.1.
 */
export interface TerminalRow {
  /** Whole pixels, negative upward. */
  readonly y: number;
  /** Altitude in metres, for the score cap. */
  readonly metres: number;
}

/**
 * The summit descriptor from its row's y. The wire carries the row and its y
 * (amendment 4.1.6); metres is the same number in the other unit, and deriving
 * it in one place stops the client and the verifier each doing the division
 * their own way.
 */
export const terminalFromY = (y: number): TerminalRow => ({
  y,
  metres: Math.floor(-y / PX_PER_METRE),
});

export interface ChunkData {
  readonly index: number;
  /** One key of STREAM_KEY_BYTES bytes per stream, indexed by stream id. */
  readonly keys: ReadonlyArray<Uint8Array>;
  /** Parameters for every band this chunk's rows can fall in. */
  readonly bands: readonly BandDelivery[];
  readonly terminal?: TerminalRow;
}

/**
 * Where chunks come from. Returns null when a chunk has not arrived: the core
 * never blocks, never waits and never fetches. The caller pauses instead.
 */
export interface ChunkSource {
  chunk(index: number): ChunkData | null;
}
