/**
 * Amendment 3 section 11, tests 4, 5, 9 and 10: margins, fore, ledges, and
 * never upscaling.
 */
import { describe, expect, it } from "vitest";
import { checkDensity, checkSeam, findLedges } from "../src/checks.js";
import { FileFailure } from "../src/findings.js";
import { decode, wrapBlendVertical } from "../src/image.js";
import { AUTHORING_SCALE, FORE_COLUMN_WORLD } from "../../../packages/client/src/scene/manifest.js";
import { FORE_COLUMN, FORE_MARGIN, TILE_MARGIN, composeFore, processLayer } from "../src/layers.js";
import { disc, magenta, polygon, rawFile, rect, scratch, transparent } from "./helpers.js";

const GREEN: [number, number, number] = [60, 150, 80];

/** A mid layer with a clump right in the middle, clear of both margins. */
const cleanMid = () => rect(magenta(720, 1024), 200, 400, 300, 200, GREEN);

describe("the framing column's width", () => {
  it("is the width the client and the core are built around (v1.6, decision A)", () => {
    // Three packages have to agree on how much of the screen the columns
    // cover: this one crops the art to it, the client draws the tile across
    // the world, and the core refuses to place an enemy behind it (4.6).
    // None of them may import the others' internals, so the number is stated
    // once in the client's leaf manifest module and asserted here and in
    // `packages/client/test/scene.test.ts`. Widening the column a second time
    // therefore fails a test rather than hiding an enemy.
    expect(FORE_COLUMN).toBe(FORE_COLUMN_WORLD * AUTHORING_SCALE);
  });
});

describe("margins", () => {
  it("4. warns about art in the top margin and does not touch it", async () => {
    const dir = scratch("margins");
    // A clump crossing the top margin: rows 40-139 of a 96 px margin.
    const image = rect(cleanMid(), 300, 40, 120, 100, GREEN);
    const file = await rawFile(dir, "mid.png", image, { kind: "layer", band: 0, layer: "mid" });

    const result = await processLayer(file, "mid", 0, { fixMargins: false });
    const margins = result.findings.find((f) => f.check === "margins");
    expect(margins?.level).toBe("WARN");
    expect(margins?.sidecar).toBe("fixMargins");
    expect(margins?.value).toMatch(/top \d+/);

    // Not erased: the output still has the clump inside the margin.
    const out = await decode((result.outputs[0] as { bytes: Buffer }).bytes);
    expect(out.data[(60 * 720 + 360) * 4 + 3]).toBeGreaterThan(200);
    // And the report gets an overlay showing exactly where.
    expect(result.overlays).toHaveLength(1);
  });

  it("erases the margins only when a sidecar asks, and records it", async () => {
    const dir = scratch("margins-fix");
    const image = rect(cleanMid(), 300, 40, 120, 100, GREEN);
    const file = await rawFile(dir, "mid.png", image, { kind: "layer", band: 0, layer: "mid" }, { fixMargins: true });

    const result = await processLayer(file, "mid", 0, { fixMargins: false });
    const out = await decode((result.outputs[0] as { bytes: Buffer }).bytes);
    for (let y = 0; y < TILE_MARGIN; y += 1) expect(out.data[(y * 720 + 360) * 4 + 3]).toBe(0);
    // Below the margin the clump survives.
    expect(out.data[(120 * 720 + 360) * 4 + 3]).toBeGreaterThan(200);
    expect(result.applied.some((a) => a.includes("erased"))).toBe(true);
  });

  it("passes a layer whose margins are clear, and it tiles", async () => {
    const dir = scratch("margins-clean");
    const file = await rawFile(dir, "mid.png", cleanMid(), { kind: "layer", band: 0, layer: "mid" });
    const result = await processLayer(file, "mid", 0, { fixMargins: false });
    expect(result.findings.find((f) => f.check === "margins")?.level).toBe("PASS");
    expect(result.findings.find((f) => f.check === "tile seam")?.level).toBe("PASS");
    expect(result.findings.filter((f) => f.level === "FAIL")).toEqual([]);
  });
});

describe("fore", () => {
  it("5. leaves the centre channel transparent and mirrors the left column exactly", () => {
    const strip = transparent(90, 1024);
    // Something asymmetric, so a mirror is distinguishable from a copy.
    for (let y = 200; y < 800; y += 1) {
      for (let x = 10; x < 40 + (y % 12); x += 1) strip.data.set([80 + (x % 50), 90, 110, 255], (y * 90 + x) * 4);
    }
    const image = composeFore(strip, 5);

    for (let y = 0; y < 1024; y += 1) {
      for (let x = FORE_COLUMN; x < 720 - FORE_COLUMN; x += 1) {
        if (image.data[(y * 720 + x) * 4 + 3] !== 0) throw new Error(`opaque pixel in the channel at ${x},${y}`);
      }
      for (let x = 0; x < FORE_COLUMN; x += 1) {
        const left = (y * 720 + x) * 4;
        const right = (y * 720 + (719 - x)) * 4;
        for (let c = 0; c < 4; c += 1) {
          if (image.data[left + c] !== image.data[right + c]) throw new Error(`not a mirror at ${x},${y}`);
        }
      }
    }
  });

  it("takes the densest window, and the encoded file keeps the channel clear", async () => {
    const dir = scratch("fore");
    // A 300 px strip, 1024 tall, with the dense part exactly one window
    // wide at x 200. Taking the block's width from FORE_COLUMN keeps the
    // densest position unique whatever that width is: shifting one column
    // either way drops part of the block and nothing replaces it. A fixed
    // 52 px block only pinned the answer while the window was 52 px too.
    const strip = magenta(300, 1024);
    rect(strip, 20, 300, 10, 400, GREEN);
    rect(strip, 200, FORE_MARGIN + 10, FORE_COLUMN, 700, GREEN);
    const file = await rawFile(dir, "fore.png", strip, { kind: "layer", band: 0, layer: "fore" });
    const result = await processLayer(file, "fore", 0, { fixMargins: false });

    expect(result.meta.columnX).toBeGreaterThanOrEqual(196);
    expect(result.meta.columnX).toBeLessThanOrEqual(204);
    expect(result.findings.find((f) => f.check === "fore centre channel")?.level).toBe("PASS");
    const out = await decode((result.outputs[0] as { bytes: Buffer }).bytes);
    for (let y = 0; y < out.height; y += 16) {
      for (let x = FORE_COLUMN; x < 720 - FORE_COLUMN; x += 8) expect(out.data[(y * 720 + x) * 4 + 3]).toBe(0);
    }
  });

  /**
   * The column runs up the side of the screen and has to read as one thing.
   * Left with clear margins it stops and starts every time the tile comes
   * round, so it is trimmed to its content and folded into itself instead.
   */
  it("trims the column's empty ends and closes the loop, so it repeats with no gap", async () => {
    const dir = scratch("fore-continuous");
    // 1400 px tall, with the grass only in the middle 800: ends to be trimmed.
    const strip = magenta(300, 1400);
    for (let y = 300; y < 1100; y += 1) {
      const width = 40 + Math.round(10 * Math.sin(y / 40));
      rect(strip, 120, y, width, 1, GREEN);
    }
    const file = await rawFile(dir, "fore.png", strip, { kind: "layer", band: 0, layer: "fore" });
    const result = await processLayer(file, "fore", 0, { fixMargins: false });
    const out = await decode((result.outputs[0] as { bytes: Buffer }).bytes);

    // Shorter than the table's 1024, because the empty ends are gone.
    expect(out.height).toBeLessThan(1024);
    expect(result.meta.overlap as number).toBeGreaterThan(0);

    // Every row of the tile carries some column, so there is no gap to see.
    for (let y = 0; y < out.height; y += 1) {
      let covered = 0;
      for (let x = 0; x < FORE_COLUMN; x += 1) if ((out.data[(y * 720 + x) * 4 + 3] as number) > 8) covered += 1;
      expect(covered, `row ${y} of ${out.height} is empty`).toBeGreaterThan(0);
    }

    // And the loop is closed, which is what the margins used to be for.
    expect(result.findings.find((f) => f.check === "tile seam")?.level).toBe("PASS");
    expect(result.findings.find((f) => f.check === "margins")?.level).toBe("PASS");
  });
});

describe("wrapping a tile into itself", () => {
  it("makes the join as smooth as the rows either side of it", () => {
    // A gradient that does not meet itself: raw, its ends are far apart.
    const image = transparent(8, 200);
    for (let y = 0; y < 200; y += 1) {
      const v = Math.round(40 + (y / 199) * 180);
      for (let x = 0; x < 8; x += 1) image.data.set([v, v, v, 255], (y * 8 + x) * 4);
    }
    expect(checkSeam(image).seamless).toBe(false);

    const wrapped = wrapBlendVertical(image, 50);
    expect(wrapped.height).toBe(150);
    expect(checkSeam(wrapped).seamless).toBe(true);
  });

  it("keeps the untouched part of the tile exactly as it was", () => {
    const image = transparent(4, 100);
    for (let y = 0; y < 100; y += 1) for (let x = 0; x < 4; x += 1) image.data.set([y, 2 * y, 3 * y, 255], (y * 4 + x) * 4);
    const wrapped = wrapBlendVertical(image, 20);
    // Rows at and after the overlap are the source untouched.
    for (let y = 20; y < 80; y += 1) {
      expect([...wrapped.data.subarray((y * 4) * 4, (y * 4) * 4 + 4)]).toEqual([y, 2 * y, 3 * y, 255]);
    }
  });

  it("does not drag colour out of transparent pixels", () => {
    // Opaque red over the top half, nothing over the bottom half.
    const image = transparent(4, 100);
    for (let y = 0; y < 50; y += 1) for (let x = 0; x < 4; x += 1) image.data.set([220, 30, 30, 255], (y * 4 + x) * 4);
    const wrapped = wrapBlendVertical(image, 30);
    // The tile opens on the tail, which here is nothing at all.
    expect([...wrapped.data.subarray(0, 4)]).toEqual([0, 0, 0, 0]);
    // Halfway through the overlap the red head is half faded in. Only its
    // alpha may fall: straight-alpha blending would drag the transparent
    // pixels' black into the colour and turn the red to maroon.
    const middle = [...wrapped.data.subarray(15 * 4 * 4, 15 * 4 * 4 + 4)];
    expect(middle[3]).toBeGreaterThan(100);
    expect(middle[3]).toBeLessThan(160);
    expect(middle[0]).toBeGreaterThan(200);
    expect(middle[1]).toBeLessThan(60);
  });
});

describe("tile density", () => {
  it("passes a layer whose content is spread down the whole tile", async () => {
    const dir = scratch("density-even");
    const image = magenta(720, 1024);
    // Clumps every 64 px from the top margin to the bottom margin.
    for (let y = 100; y < 924; y += 64) rect(image, 40 + ((y * 7) % 500), y, 180, 48, GREEN);
    const file = await rawFile(dir, "mid.png", image, { kind: "layer", band: 0, layer: "mid" });
    const result = await processLayer(file, "mid", 0, { fixMargins: false });
    expect(result.findings.find((f) => f.check === "tile density")?.level).toBe("PASS");
  });

  it("warns when the content is one band with empty space above and below", async () => {
    const dir = scratch("density-banded");
    // A horizon picture: everything in the middle third, nothing elsewhere.
    const image = rect(magenta(720, 1024), 0, 380, 720, 300, GREEN);
    const file = await rawFile(dir, "mid.png", image, { kind: "layer", band: 0, layer: "mid" });
    const result = await processLayer(file, "mid", 0, { fixMargins: false });
    const finding = result.findings.find((f) => f.check === "tile density");
    expect(finding?.level).toBe("WARN");
    expect(finding?.value).toMatch(/empty in one run/);
    // The gap is measured around the loop, so it spans the tile's two ends.
    const density = result.meta.density as { gap: number };
    expect(density.gap).toBeGreaterThan(600);
  });

  it("measures the empty run around the loop, not just inside the tile", () => {
    const image = transparent(100, 400);
    // Content only at the very middle: the gap wraps through the tile's ends.
    rect(image, 0, 180, 100, 40, GREEN);
    const report = checkDensity(image, 20);
    expect(report.gap).toBe(360);
    expect(report.unavoidable).toBe(40);
  });
});

describe("ledges", () => {
  it("9. flags a flat horizontal edge longer than 80 px", () => {
    const image = rect(transparent(720, 1024), 100, 500, 300, 200, GREEN);
    const ledges = findLedges(image);
    expect(ledges.length).toBe(1);
    const ledge = ledges[0] as { y: number; x0: number; x1: number };
    expect(ledge.x1 - ledge.x0).toBeGreaterThan(250);
    expect(Math.abs(ledge.y - 497)).toBeLessThanOrEqual(4);
  });

  it("does not flag a curved edge", () => {
    expect(findLedges(disc(transparent(720, 1024), 360, 500, 90, GREEN))).toEqual([]);
  });

  it("does not flag an angled edge", () => {
    // The top edge climbs 60 px over 300: far more than 4 px in any 80 px run.
    const image = polygon(transparent(720, 1024), [[100, 560], [400, 500], [400, 800], [100, 800]], GREEN);
    expect(findLedges(image)).toEqual([]);
  });

  it("does not flag a short flat edge", () => {
    expect(findLedges(rect(transparent(720, 1024), 100, 500, 70, 200, GREEN))).toEqual([]);
  });
});

describe("never upscale", () => {
  it("10. fails a source smaller than its target", async () => {
    const dir = scratch("small");
    const file = await rawFile(dir, "far.png", magenta(640, 1280), { kind: "layer", band: 0, layer: "far" });
    const failure = await processLayer(file, "far", 0, { fixMargins: false }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(FileFailure);
    expect((failure as FileFailure).finding.level).toBe("FAIL");
    expect((failure as FileFailure).finding.value).toMatch(/640x1280, needs at least 720x1280/);
  });

  it("fails an undersized sky as well", async () => {
    const dir = scratch("small-sky");
    const file = await rawFile(dir, "sky.png", magenta(720, 1000), { kind: "layer", band: 0, layer: "sky" });
    await expect(processLayer(file, "sky", 0, { fixMargins: false })).rejects.toBeInstanceOf(FileFailure);
  });
});
