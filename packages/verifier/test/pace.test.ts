import { describe, expect, it } from "vitest";
import { PACE_LEAD_ALLOWANCE, PACE_TOLERANCE_MS, pace } from "../src/pace.js";

const OPENED = 1_700_000_000_000;
/** Frames to milliseconds at 60 Hz, which is what the comparison is made of. */
const ms = (frames: number): number => (frames * 1000) / 60;

describe("the pace signal", () => {
  it("leaves an honest climb alone", () => {
    // Four chunks, reached at 0, 2, 7 and 13 seconds, each fetched as the
    // column got near it.
    const chunkFrames = [0, 120, 420, 780];
    const result = pace({
      chunkFrames,
      keyRequests: new Map([
        [0, OPENED],
        [1, OPENED],
        [2, OPENED + ms(120)],
        [3, OPENED + ms(420)],
      ]),
      openedAt: OPENED,
    });

    expect(result.flags).toEqual([]);
    expect(result.signals.chunksRequested).toBe(4);
    expect(result.signals.chunksReached).toBe(4);
    expect(result.signals.paceLeadChunks).toBe(0);
    expect(result.signals.paceSlackMs).toBeGreaterThanOrEqual(0);
  });

  it("allows the horizon the client is meant to hold", () => {
    // The open response alone hands over PREFETCH_CHUNKS while the column has
    // only reached chunk 0. That is the design, not a signal.
    const requests = new Map<number, number>();
    for (let index = 0; index <= PACE_LEAD_ALLOWANCE; index += 1) requests.set(index, OPENED);
    const result = pace({ chunkFrames: [0], keyRequests: requests, openedAt: OPENED });
    expect(result.flags).toEqual([]);
    expect(result.signals.paceLeadChunks).toBe(PACE_LEAD_ALLOWANCE);
  });

  it("catches a client that fetched the whole column up front", () => {
    const requests = new Map<number, number>();
    for (let index = 0; index < 120; index += 1) requests.set(index, OPENED + index);
    const result = pace({ chunkFrames: [0, 120], keyRequests: requests, openedAt: OPENED });

    expect(result.flags).toEqual(["PACE_MISMATCH"]);
    expect(result.signals.paceLeadChunks).toBe(118);
    expect(result.signals.chunksRequested).toBe(120);
    expect(result.signals.chunksReached).toBe(2);
  });

  it("catches keys arriving far faster than the implied climb", () => {
    // The column did not reach chunk 1 until frame 600 - ten seconds of play -
    // so an honest client could not have wanted chunk 3's key within a tenth
    // of a second of opening.
    const result = pace({
      chunkFrames: [0, 600, 1200, 1800],
      keyRequests: new Map([
        [0, OPENED],
        [1, OPENED],
        [2, OPENED + 50],
        [3, OPENED + 100],
      ]),
      openedAt: OPENED,
    });

    expect(result.flags).toEqual(["PACE_MISMATCH"]);
    expect(result.signals.paceSlackMs).toBeLessThan(-PACE_TOLERANCE_MS);
  });

  it("forgives a lag of less than the tolerance", () => {
    const result = pace({
      chunkFrames: [0, 120, 420],
      keyRequests: new Map([
        [0, OPENED],
        [1, OPENED],
        [2, OPENED + ms(120) - (PACE_TOLERANCE_MS - 100)],
      ]),
      openedAt: OPENED,
    });
    expect(result.flags).toEqual([]);
  });

  it("says nothing about a run that fetched nothing", () => {
    const result = pace({ chunkFrames: [], keyRequests: new Map(), openedAt: OPENED });
    expect(result.flags).toEqual([]);
    expect(result.signals).toEqual({
      chunksRequested: 0,
      chunksReached: 0,
      paceLeadChunks: 0,
      paceSlackMs: 0,
      burstRequests: 0,
    });
  });
});
