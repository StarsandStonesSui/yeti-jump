/**
 * Amendment 3 section 11, tests 6-8: platform placement, the surfaceY override
 * and player placement. Plus chunks and the player checks.
 */
import { describe, expect, it } from "vitest";
import { decode } from "../src/image.js";
import {
  ROBOT_GLOVE_H,
  ROBOT_REACH,
  SQUID_REACH,
  SQUID_TENTACLE_H,
} from "@cosmic-jump/core";
import { AUTHORING_SCALE } from "../../../packages/client/src/scene/manifest.js";
import { ENEMY_FRAMES } from "../src/discover.js";
import {
  GLOVE_CANVAS,
  PLAYER_CANVAS,
  SURFACE,
  TENTACLE_CANVAS,
  detectSurface,
  processChunks,
  processPlatform,
  processPlayer,
} from "../src/sprites.js";
import { magenta, rawFile, rect, rowCoverage, scratch, transparent } from "./helpers.js";

const STONE: [number, number, number] = [110, 100, 90];
const GRASS: [number, number, number] = [70, 150, 60];

/**
 * A platform whose landing surface is exactly 248 px wide starting at raw row
 * 60, with sparse tufts above it. 248 scales to 124 at exactly 0.5, so the
 * surface lands on a whole row and "exactly y 24" is a fair thing to ask.
 */
const platform = (tuftWidth: number) => {
  const image = magenta(400, 200);
  rect(image, 76, 60, 248, 50, STONE);
  // Tufts on rows 40-59: sparse enough (or not) to be mistaken for the surface.
  for (let x = 80; x < 80 + tuftWidth; x += 12) rect(image, x, 40, 6, 20, GRASS);
  return image;
};

/** First row, from the top, that is solidly covered across the collision box. */
const solidRow = (image: { width: number; height: number; data: Uint8Array }): number => {
  for (let y = 0; y < image.height; y += 1) {
    if (rowCoverage(image, y, 128, SURFACE.x0, SURFACE.x1) > 0.6) return y;
  }
  return -1;
};

describe("platform sprites", () => {
  it("6. places a known surface row at exactly y 24", async () => {
    const dir = scratch("platform");
    const file = await rawFile(dir, "static.png", platform(240), { kind: "platform", set: "green", sprite: "static" });
    const result = await processPlatform(file, "green", "static");

    expect(result.meta.surfaceRowRaw).toBe(60);
    expect(result.meta.scale).toBeCloseTo(0.5, 6);
    const out = await decode((result.outputs[0] as { bytes: Buffer }).bytes);
    expect([out.width, out.height]).toEqual([160, 72]);
    expect(solidRow(out)).toBe(SURFACE.y);
  });

  it("7. lets a sidecar surfaceY override detection", async () => {
    const dir = scratch("platform-override");
    // Dense tufts: rows 40-59 are now more than 60% covered, and detection is fooled.
    const image = magenta(400, 200);
    rect(image, 76, 60, 248, 50, STONE);
    rect(image, 76, 40, 248, 20, GRASS);
    for (let x = 90; x < 320; x += 30) rect(image, x, 40, 4, 20, [255, 0, 255]);

    const fooled = await rawFile(dir, "static.png", image, { kind: "platform", set: "green", sprite: "static" });
    const detected = await processPlatform(fooled, "green", "static");
    expect(detected.meta.surfaceRowRaw).toBe(40);

    const told = await rawFile(dir, "static2.png", image, { kind: "platform", set: "green", sprite: "static" }, { surfaceY: 60 });
    const overridden = await processPlatform(told, "green", "static");
    expect(overridden.meta.surfaceRowRaw).toBe(60);
    expect(overridden.applied.some((a) => a.includes("surface at raw row 60"))).toBe(true);
    const out = await decode((overridden.outputs[0] as { bytes: Buffer }).bytes);
    // The stone's top, not the grass's, is on the collision line.
    const at = (y: number) => [...out.data.subarray((y * 160 + 80) * 4, (y * 160 + 80) * 4 + 3)];
    expect(at(SURFACE.y + 2)).toEqual(expect.arrayContaining([expect.any(Number)]));
    expect(Math.abs((out.data[((SURFACE.y + 2) * 160 + 80) * 4] as number) - STONE[0])).toBeLessThan(12);
  });

  it("detects the surface as the first row over 60% covered", () => {
    const image = transparent(100, 50);
    rect(image, 0, 10, 50, 5, GRASS); // 50% covered: not a surface
    rect(image, 0, 20, 70, 20, STONE); // 70% covered: the surface
    expect(detectSurface(image)).toBe(20);
  });

  it("reports clipping when art overhangs the canvas", async () => {
    const dir = scratch("platform-clip");
    // A surface 248 wide with a tall pillar hanging far below: most of it clips.
    const image = magenta(400, 600);
    rect(image, 76, 60, 248, 20, STONE);
    rect(image, 150, 80, 100, 500, STONE);
    const file = await rawFile(dir, "moving.png", image, { kind: "platform", set: "green", sprite: "moving" });
    const result = await processPlatform(file, "green", "moving");
    expect(result.findings.find((f) => f.check === "platform clipped")?.level).toBe("WARN");
  });
});

describe("chunks", () => {
  it("splits fragments, scales them to match the static sprite, and packs a sheet", async () => {
    const dir = scratch("chunks");
    const image = magenta(400, 200);
    for (let i = 0; i < 5; i += 1) rect(image, 20 + i * 75, 50, 40, 30, STONE);
    rect(image, 390, 190, 3, 3, STONE); // a speck under 64 px, discarded
    const file = await rawFile(dir, "chunks.png", image, { kind: "platform", set: "green", sprite: "chunks" });
    const result = await processChunks(file, "green", 0.5);

    expect(result.meta.fragments).toBe(5);
    expect(result.findings.find((f) => f.check === "break chunks")?.level).toBe("PASS");
    const frames = result.meta.frames as Array<{ w: number; h: number }>;
    for (const frame of frames) {
      expect(frame.w).toBe(20);
      expect(frame.h).toBe(15);
    }
    expect(result.outputs.map((o) => o.path.replace(/\\/g, "/").split("/").pop())).toEqual(["chunks.webp", "chunks.json"]);
  });

  it("warns when there are fewer than four fragments", async () => {
    const dir = scratch("chunks-few");
    const image = magenta(200, 100);
    rect(image, 20, 20, 40, 30, STONE);
    rect(image, 120, 20, 40, 30, STONE);
    const file = await rawFile(dir, "chunks.png", image, { kind: "platform", set: "green", sprite: "chunks" });
    const result = await processChunks(file, "green", 0.5);
    expect(result.findings.find((f) => f.check === "break chunks")?.level).toBe("WARN");
  });
});

describe("player", () => {
  it("8. puts the lowest opaque row exactly on y 104", async () => {
    const dir = scratch("player");
    // A 200 x 300 figure: head, body, and two feet at the very bottom.
    const image = magenta(400, 500);
    rect(image, 150, 100, 100, 80, [230, 230, 240]);
    rect(image, 160, 180, 80, 180, [60, 90, 160]);
    rect(image, 150, 360, 40, 40, [30, 30, 40]);
    rect(image, 210, 360, 40, 40, [30, 30, 40]);
    const file = await rawFile(dir, "neutral.png", image, { kind: "player", character: "test_hero", pose: "neutral" });
    const result = await processPlayer(file, "test_hero", "neutral");

    const out = await decode((result.outputs[0] as { bytes: Buffer }).bytes);
    expect([out.width, out.height]).toEqual([PLAYER_CANVAS.width, PLAYER_CANVAS.height]);
    // The bottom row of the canvas is the soles; nothing is empty beneath them.
    expect(rowCoverage(out, PLAYER_CANVAS.height - 1, 8)).toBeGreaterThan(0);
    // Symmetric test figure, clear colours: no warnings about either.
    expect(result.findings.find((f) => f.check === "player symmetry")?.level).toBe("PASS");
    expect(result.findings.find((f) => f.check === "player gold")?.level).toBe("PASS");
    // A master at source resolution is written alongside.
    expect(result.outputs[1]?.path.replace(/\\/g, "/")).toMatch(/assets\/player\/master\/test_hero\/neutral\.png$/);
  });

  it("warns about a lopsided figure, since direction is shown by mirroring", async () => {
    const dir = scratch("player-lopsided");
    const image = magenta(400, 500);
    rect(image, 100, 100, 80, 300, [60, 90, 160]);
    rect(image, 180, 300, 150, 100, [60, 90, 160]);
    const file = await rawFile(dir, "neutral.png", image, { kind: "player", character: "test_hero", pose: "neutral" });
    const result = await processPlayer(file, "test_hero", "neutral");
    expect(result.findings.find((f) => f.check === "player symmetry")?.level).toBe("WARN");
  });

  it("warns about a gold character that would merge with the platform edges", async () => {
    const dir = scratch("player-gold");
    const image = magenta(300, 400);
    rect(image, 100, 50, 100, 300, [255, 194, 75]);
    const file = await rawFile(dir, "neutral.png", image, { kind: "player", character: "test_hero", pose: "neutral" });
    const result = await processPlayer(file, "test_hero", "neutral");
    expect(result.findings.find((f) => f.check === "player gold")?.level).toBe("WARN");
  });
});

/**
 * The two reaches. Everything else an enemy has is authored on its
 * body canvas; the Squid's tentacle and the Robot's glove are authored on the
 * hazard box they fill, because the renderer stretches them along it.
 *
 * The pipeline cannot import the game's numbers at run time without making a
 * dev-only tool a dependency of the build, so it repeats them - and this is
 * what stops the two copies drifting. A reach authored at the wrong size is a
 * drawn arm that is not the arm that can hit you, which is the one thing the
 * whole arrangement exists to prevent.
 */
describe("reach canvases", () => {
  it("are authored at exactly the size of the hazard box they fill", () => {
    expect(TENTACLE_CANVAS.width).toBe(SQUID_REACH * AUTHORING_SCALE);
    expect(TENTACLE_CANVAS.height).toBe(SQUID_TENTACLE_H * AUTHORING_SCALE);
    expect(GLOVE_CANVAS.width).toBe(ROBOT_REACH * AUTHORING_SCALE);
    expect(GLOVE_CANVAS.height).toBe(ROBOT_GLOVE_H * AUTHORING_SCALE);
  });

  it("gives every enemy that reaches a frame to reach with", () => {
    // The Robot had none until the glove frame, so its glove was drawn by the
    // procedural placeholder while the rest of it was art. See DECISIONS.md.
    expect(ENEMY_FRAMES.squid).toContain("tentacle");
    expect(ENEMY_FRAMES.robot).toContain("glove");
  });
});
