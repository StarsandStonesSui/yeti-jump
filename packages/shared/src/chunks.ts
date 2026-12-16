/**
 * Turning a chunk off the wire into something the core can generate from.
 *
 * The wire carries hex keys and a terminal row in whole pixels (amendment
 * 4.1.6); the core wants raw bytes and a `TerminalRow`. One conversion, shared
 * by the client and by anything that replays a run the way a client saw it, so
 * the two cannot drift.
 */
import {
  type BandDelivery,
  type ChunkData,
  STREAM_KEY_BYTES,
  terminalFromY,
} from "@cosmic-jump/core";
import type { ChunkKeys } from "./wire.js";

/** No Buffer: this runs in the browser. */
export const hexToBytes = (hex: string): Uint8Array => {
  if (hex.length % 2 !== 0 || !/^[0-9a-f]*$/.test(hex)) {
    throw new Error("a key must be an even number of lowercase hex characters");
  }
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
};

export const chunkFromWire = (wire: ChunkKeys): ChunkData => {
  const keys = wire.keys.map((key) => {
    const bytes = hexToBytes(key);
    if (bytes.length !== STREAM_KEY_BYTES) {
      throw new Error(`a stream key is ${STREAM_KEY_BYTES} bytes, got ${bytes.length}`);
    }
    return bytes;
  });

  const bands: BandDelivery[] = wire.bands.map((band) => ({
    index: band.index,
    band: {
      cumulative: band.params.cumulative,
      springPerMille: band.params.springPerMille,
      spacing: band.params.spacing,
      jitter: band.params.jitter,
      movePeriod: band.params.movePeriod,
      moveRange: band.params.moveRange,
      enemyPerMille: band.params.enemyPerMille,
      enemyCumulative: band.params.enemyCumulative,
      powerupPerMille: band.params.powerupPerMille,
      powerupCumulative: band.params.powerupCumulative,
      angledPerCent: band.params.angledPerCent,
      thornyPerCent: band.params.thornyPerCent,
      solidPerCent: band.params.solidPerCent,
    },
  }));

  return {
    index: wire.index,
    keys,
    bands,
    ...(wire.terminal === undefined ? {} : { terminal: terminalFromY(wire.terminal.y) }),
  };
};
