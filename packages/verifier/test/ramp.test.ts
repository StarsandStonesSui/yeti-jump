/**
 * The shape of the band ramp (amendment 1 section 5).
 *
 * This used to be asserted in the browser, off the canvas, because the client
 * owned the table. Amendment 4.2.2 moved the table to the server, so the
 * assertions move with it: what the ramp looks like is now a property of
 * `@cosmic-jump/bands`, and the browser's job is only to draw what it is sent.
 *
 * Two things here are deliberate and should survive any retuning:
 * band 6 is brighter than band 5, and band 8 is snow on a dark sky rather than
 * a white-out.
 */
import { BANDS, BAND_COUNT, BAND_IDENTITIES, SCENE_SLUGS, SUMMIT_METRES } from "@cosmic-jump/bands";
import { describe, expect, it } from "vitest";

const luminance = (hex: string): number => {
  const value = Number.parseInt(hex.slice(1), 16);
  const r = (value >> 16) & 0xff;
  const g = (value >> 8) & 0xff;
  const b = value & 0xff;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

const bandAt = (number: number) => BAND_IDENTITIES[number - 1] as (typeof BAND_IDENTITIES)[number];

describe("the band ramp", () => {
  it("has one identity per generated band, plus the summit's", () => {
    expect(BANDS).toHaveLength(BAND_COUNT);
    expect(BAND_IDENTITIES).toHaveLength(BAND_COUNT + 1);
    expect(SCENE_SLUGS).toHaveLength(BAND_COUNT + 1);
  });

  it("gives every band its own base colour and its own name", () => {
    expect(new Set(BAND_IDENTITIES.map((band) => band.base.toUpperCase())).size).toBe(
      BAND_IDENTITIES.length,
    );
    expect(new Set(BAND_IDENTITIES.map((band) => band.name)).size).toBe(BAND_IDENTITIES.length);
    expect(new Set(SCENE_SLUGS).size).toBe(SCENE_SLUGS.length);
  });

  it("breaks the darkening at the relief band", () => {
    // Band 6 is brighter than band 5 on purpose: punching out of the storm
    // into calm sunlit cloud-tops is the strongest beat in the arc.
    expect(luminance(bandAt(6).base)).toBeGreaterThan(luminance(bandAt(5).base) + 8);
  });

  it("keeps the blizzard dark, not a white-out", () => {
    // A literal blizzard would be the brightest band in the game arriving
    // second from last, which destroys the altitude read.
    expect(luminance(bandAt(8).base)).toBeLessThan(luminance(bandAt(6).base));
  });

  it("darkens overall from the bottom to the top", () => {
    expect(luminance(bandAt(1).base)).toBeGreaterThan(luminance(bandAt(10).base));
    expect(luminance(bandAt(11).base)).toBeLessThan(luminance(bandAt(10).base));
  });

  it("gives only Aurora a second accent", () => {
    const withAlt = BAND_IDENTITIES.map((band, index) => ({ index, alt: band.accentAlt })).filter(
      (band) => band.alt !== undefined,
    );
    expect(withAlt.map((band) => band.index)).toEqual([9]);
  });

  it("gives the summit no platform set, because its bar is drawn in code", () => {
    expect(bandAt(11).platformSet).toBeNull();
    for (let number = 1; number <= BAND_COUNT; number += 1) {
      expect(bandAt(number).platformSet, `band ${number}`).not.toBeNull();
    }
  });

  it("keeps the weather plan inside the particle cap, and still at the summit", () => {
    for (const [index, band] of BAND_IDENTITIES.entries()) {
      expect(band.weather.count, `band ${index + 1}`).toBeLessThanOrEqual(120);
      if (band.weather.kind === null) expect(band.weather.count).toBe(0);
    }
    expect(bandAt(11).weather.kind).toBeNull();
  });

  it("puts the summit exactly one band above the last generated one", () => {
    // Which is what makes the summit band the eleventh, and why its name may
    // not ship to the browser.
    expect(Math.floor(SUMMIT_METRES / 500)).toBe(BAND_COUNT);
  });
});
