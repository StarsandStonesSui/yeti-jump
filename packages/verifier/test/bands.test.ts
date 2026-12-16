/**
 * The fixtures in `packages/core` are generated against a copy of the band
 * table, because core may not depend on `@cosmic-jump/bands` (it would be a
 * cycle: the bands package is consumed by core's own tests). A copy that
 * drifted would silently regenerate different fixtures and no test anywhere
 * would notice, so this is where the two are held together.
 */
import { BANDS, SUMMIT_METRES } from "@cosmic-jump/bands";
import { describe, expect, it } from "vitest";
import {
  TEST_BANDS,
  TEST_BAND_COUNT,
  TEST_SUMMIT_METRES,
  TEST_SUMMIT_Y,
} from "../../core/test/source.js";

describe("the band table core's tests are generated against", () => {
  it("is identical to the real one", () => {
    expect(TEST_BANDS).toEqual(BANDS);
    expect(TEST_BAND_COUNT).toBe(BANDS.length);
  });

  it("agrees about the summit", () => {
    expect(TEST_SUMMIT_METRES).toBe(SUMMIT_METRES);
    expect(TEST_SUMMIT_Y).toBe(-(SUMMIT_METRES * 10));
  });
});
