/**
 * Amendment 3 section 11, tests 1-3: the key, edge unmixing, straight alpha.
 */
import { describe, expect, it } from "vitest";
import { checkStraightAlpha } from "../src/checks.js";
import { decode, encodeWebp } from "../src/image.js";
import {
  KEY,
  alphaIsSupplied,
  chromaKey,
  interiorPartials,
  keyDistance,
  unmix,
} from "../src/key.js";
import { disc, magenta, transparent } from "./helpers.js";

describe("the chroma key", () => {
  it("1. turns a soft-edged shape on magenta into clean alpha", () => {
    const image = disc(magenta(200, 200), 100, 100, 60, [40, 160, 90]);
    const keyed = chromaKey(image);

    // Background gone, body solid.
    expect(keyed.data[3]).toBe(0);
    expect(keyed.data[(100 * 200 + 100) * 4 + 3]).toBe(255);

    // There really is a soft edge: partly transparent pixels around the rim.
    let edgePixels = 0;
    for (let i = 3; i < keyed.data.length; i += 4) {
      const alpha = keyed.data[i] as number;
      if (alpha > 8 && alpha < 255) edgePixels += 1;
    }
    expect(edgePixels).toBeGreaterThan(50);
  });

  /**
   * The case the spec's ramp alone gets wrong. Distance from the key outruns
   * coverage, so a two-thirds-covered edge pixel is called fully opaque and
   * keeps a third of its magenta. Each colour here is drawn with a known
   * coverage per pixel, so the key's alpha can be checked against the truth.
   */
  it("measures edge alpha as true coverage, for colours near and far from the key", () => {
    const colours: Array<[number, number, number]> = [
      [60, 150, 80], // green: the one that exposed the ramp
      [40, 110, 50],
      [30, 90, 200], // blue
      [240, 140, 40], // orange
      [245, 245, 240], // near white
      [25, 25, 35], // near black outline
    ];
    for (const colour of colours) {
      const image = disc(magenta(260, 260), 130.3, 129.7, 100, colour);
      const keyed = chromaKey(image);
      let checked = 0;
      for (let p = 0; p < 260 * 260; p += 1) {
        const i = p * 4;
        // Coverage recovered from the blend on the channel the key has least of.
        const coverage = (image.data[i + 1] as number) / Math.max(1, colour[1]);
        if (colour[1] < 60 || coverage <= 0.02 || coverage >= 0.97) continue;
        const alpha = (keyed.data[i + 3] as number) / 255;
        // Faint pixels inside the inner tolerance are background by design;
        // how faint that is depends on how close the colour is to magenta.
        // Everything past half coverage must be kept.
        if (alpha === 0) {
          expect(coverage, `${colour} dropped a pixel at coverage ${coverage.toFixed(2)}`).toBeLessThan(0.5);
          continue;
        }
        checked += 1;
        expect(Math.abs(alpha - coverage), `alpha for ${colour} at coverage ${coverage.toFixed(2)}`).toBeLessThan(0.08);
      }
      if (colour[1] >= 60) expect(checked, `${colour}`).toBeGreaterThan(40);
    }
  });

  /**
   * Fog that thins into the backdrop over 60 px, as band 1's far layer does.
   * The ramp alone calls most of such a fade solid and leaves it pink; tracing
   * each pixel back along the fade to the fog must recover both the fog's
   * colour and how much of it there is.
   */
  it("recovers a long soft fade into magenta as the art colour at falling alpha", () => {
    const fog: [number, number, number] = [170, 175, 165];
    const width = 160;
    const height = 40;
    const image = magenta(width, height);
    const coverageAt = (x: number): number => Math.max(0, Math.min(1, (100 - x) / 60));
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const c = coverageAt(x);
        const i = (y * width + x) * 4;
        for (let k = 0; k < 3; k += 1) image.data[i + k] = Math.round((fog[k] as number) * c + (KEY[k] as number) * (1 - c));
      }
    }
    const keyed = chromaKey(image);
    for (let x = 0; x < width; x += 1) {
      const c = coverageAt(x);
      const i = (20 * width + x) * 4;
      const alpha = (keyed.data[i + 3] as number) / 255;
      // Solid pixels within the last tenth of the fade stay solid by design;
      // faint ones inside the inner tolerance are background by design.
      // Below about 20% a pale colour is indistinguishable from backdrop noise.
      if (c >= 0.2 && c <= 0.88) expect(Math.abs(alpha - c), `alpha at x ${x}, coverage ${c.toFixed(2)}`).toBeLessThan(0.1);
      if (alpha > 0.12) {
        for (let k = 0; k < 3; k += 1) {
          expect(Math.abs((keyed.data[i + k] as number) - (fog[k] as number)), `colour at x ${x}`).toBeLessThan(24);
        }
      }
    }
    expect(keyed.untraced / keyed.art).toBeLessThan(0.02);
  });

  it("counts art that is itself near magenta as untraced, not as a fade", () => {
    const keyed = chromaKey(disc(magenta(120, 120), 60, 60, 50, [120, 60, 200]));
    expect(keyed.untraced / keyed.art).toBeGreaterThan(0.5);
  });

  it("keeps textured art solid: neighbouring shades are not blends of each other", () => {
    // A noisy green surface, every pixel a slightly different shade.
    const image = magenta(100, 100);
    for (let y = 10; y < 90; y += 1) {
      for (let x = 10; x < 90; x += 1) {
        const n = ((x * 7919 + y * 104729) % 23) - 11;
        image.data.set([60 + n, 150 + n, 80 + n, 255], (y * 100 + x) * 4);
      }
    }
    const keyed = chromaKey(image);
    for (let y = 16; y < 84; y += 1) {
      for (let x = 16; x < 84; x += 1) {
        if (keyed.data[(y * 100 + x) * 4 + 3] !== 255) throw new Error(`interior pixel ${x},${y} made translucent`);
      }
    }
  });

  it("keeps saturated colours that are merely near magenta opaque", () => {
    // Pure red sits inside the default ramp if distance is scaled naively;
    // this pins the scale that keeps it solid.
    expect(keyDistance(255, 0, 0)).toBeGreaterThan(90);
    expect(keyDistance(KEY[0], KEY[1], KEY[2])).toBe(0);
    const keyed = chromaKey(disc(magenta(60, 60), 30, 30, 20, [230, 20, 30]));
    expect(keyed.data[(30 * 60 + 30) * 4 + 3]).toBe(255);
  });

  it("does not despill the art itself, only its edge", () => {
    // A deep purple: far enough from the key to stay solid (distance ~116), but
    // with red and blue above green - exactly what a despill pulls down.
    const keyed = chromaKey(disc(magenta(80, 80), 40, 40, 30, [90, 40, 150]));
    const centre = (40 * 80 + 40) * 4;
    expect(keyed.data[centre + 3]).toBe(255);
    expect([keyed.data[centre], keyed.data[centre + 1], keyed.data[centre + 2]]).toEqual([90, 40, 150]);

    // The spec's literal reading, opt-in, does repaint it.
    const all = chromaKey(disc(magenta(80, 80), 40, 40, 30, [90, 40, 150]), { despill: "all" });
    expect(all.data[centre]).toBeLessThan(90);
  });

  it("reports when the key is eating art close to magenta", () => {
    // A purple at key distance ~87: inside the default 40-90 ramp, so every
    // pixel of it comes out slightly see-through. Purple characters on magenta
    // are the case this exists for.
    const keyed = chromaKey(disc(magenta(120, 120), 60, 60, 50, [120, 60, 200]));
    expect(interiorPartials(keyed).fraction).toBeGreaterThan(0.5);
  });

  it("takes a file's own alpha when it arrives on a transparent background", () => {
    const image = disc(transparent(100, 100), 50, 50, 30, [120, 60, 200]);
    expect(alphaIsSupplied(image, true)).toBe(true);
    expect(alphaIsSupplied(magenta(100, 100), true)).toBe(false);
    expect(alphaIsSupplied(image, false)).toBe(false);
  });
});

describe("edge unmixing", () => {
  it("2. recovers the original colour from a known blend with magenta", () => {
    const colour: [number, number, number] = [30, 120, 200];
    for (const alpha of [32, 64, 128, 192, 240]) {
      const a = alpha / 255;
      const observed = colour.map((c, i) => Math.round(c * a + (KEY[i] as number) * (1 - a))) as [number, number, number];
      const recovered = unmix(observed[0], observed[1], observed[2], alpha);
      for (let i = 0; i < 3; i += 1) {
        // Rounding the blend to 8 bits costs up to half a level, magnified by 1/a.
        expect(Math.abs((recovered[i] as number) - (colour[i] as number))).toBeLessThanOrEqual(Math.ceil(0.5 / a) + 1);
      }
    }
  });
});

describe("straight alpha", () => {
  it("3. exports a semi-transparent pixel unpremultiplied", async () => {
    const image = transparent(4, 4);
    for (let i = 0; i < image.data.length; i += 4) {
      image.data[i] = 200;
      image.data[i + 1] = 100;
      image.data[i + 2] = 50;
      image.data[i + 3] = 128;
    }

    const lossless = await decode(await encodeWebp(image, { lossless: true }));
    // Premultiplied would come back as roughly 100, 50, 25.
    expect([...lossless.data.subarray(0, 4)]).toEqual([200, 100, 50, 128]);

    const lossy = await decode(await encodeWebp(image, { quality: 80 }));
    expect(lossy.data[3]).toBe(128);
    expect(checkStraightAlpha(image, lossy).straight).toBe(true);
  });

  it("catches premultiplied output when it sees it", () => {
    const intended = transparent(8, 8);
    const premultiplied = transparent(8, 8);
    for (let i = 0; i < intended.data.length; i += 4) {
      intended.data.set([200, 160, 120, 128], i);
      premultiplied.data.set([100, 80, 60, 128], i);
    }
    expect(checkStraightAlpha(intended, premultiplied).straight).toBe(false);
  });
});
