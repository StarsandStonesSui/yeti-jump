/**
 * Synthetic fixtures, drawn in code rather than committed (amendment 3 section
 * 11). Everything is drawn onto flat magenta with real anti-aliased edges,
 * because a hard-edged fixture would never exercise the edge unmixing that is
 * the point of the key.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import sharp from "sharp";
import type { RawFile, Sidecar } from "../src/discover.js";
import type { Rgba } from "../src/image.js";
import { KEY } from "../src/key.js";

export type Colour = readonly [number, number, number];

export const magenta = (width: number, height: number): Rgba => {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = KEY[0];
    data[i + 1] = KEY[1];
    data[i + 2] = KEY[2];
    data[i + 3] = 255;
  }
  return { width, height, data };
};

export const transparent = (width: number, height: number): Rgba => ({
  width,
  height,
  data: new Uint8Array(width * height * 4),
});

/** Blend `colour` over whatever is there, by `coverage`, as an anti-aliased renderer would. */
const blend = (image: Rgba, x: number, y: number, colour: Colour, coverage: number): void => {
  if (coverage <= 0 || x < 0 || y < 0 || x >= image.width || y >= image.height) return;
  const i = (y * image.width + x) * 4;
  const d = image.data;
  const over = (a: number, b: number): number => Math.round(a * coverage + b * (1 - coverage));
  d[i] = over(colour[0], d[i] as number);
  d[i + 1] = over(colour[1], d[i + 1] as number);
  d[i + 2] = over(colour[2], d[i + 2] as number);
  d[i + 3] = Math.max(d[i + 3] as number, Math.round(255 * coverage));
};

/** Coverage by 4x4 supersampling, so edges are genuinely soft. */
const shape = (image: Rgba, colour: Colour, inside: (x: number, y: number) => boolean, box: [number, number, number, number]): Rgba => {
  const [x0, y0, x1, y1] = box;
  for (let y = Math.max(0, Math.floor(y0)); y < Math.min(image.height, Math.ceil(y1)); y += 1) {
    for (let x = Math.max(0, Math.floor(x0)); x < Math.min(image.width, Math.ceil(x1)); x += 1) {
      let hits = 0;
      for (let sy = 0; sy < 4; sy += 1) for (let sx = 0; sx < 4; sx += 1) if (inside(x + (sx + 0.5) / 4, y + (sy + 0.5) / 4)) hits += 1;
      blend(image, x, y, colour, hits / 16);
    }
  }
  return image;
};

export const disc = (image: Rgba, cx: number, cy: number, r: number, colour: Colour): Rgba =>
  shape(image, colour, (x, y) => (x - cx) ** 2 + (y - cy) ** 2 <= r * r, [cx - r - 1, cy - r - 1, cx + r + 1, cy + r + 1]);

export const rect = (image: Rgba, x: number, y: number, w: number, h: number, colour: Colour): Rgba =>
  shape(image, colour, (px, py) => px >= x && px < x + w && py >= y && py < y + h, [x - 1, y - 1, x + w + 1, y + h + 1]);

/** A line from (x0, y0) to (x1, y1), `thickness` wide: for angled-edge fixtures. */
export const polygon = (image: Rgba, points: Array<[number, number]>, colour: Colour): Rgba => {
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  const inside = (x: number, y: number): boolean => {
    let hit = false;
    for (let i = 0, j = points.length - 1; i < points.length; j = i, i += 1) {
      const [xi, yi] = points[i] as [number, number];
      const [xj, yj] = points[j] as [number, number];
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
    }
    return hit;
  };
  return shape(image, colour, inside, [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]);
};

export const png = (image: Rgba, withAlpha = false): Promise<Buffer> => {
  const pipeline = sharp(Buffer.from(image.data), { raw: { width: image.width, height: image.height, channels: 4 } });
  return (withAlpha ? pipeline : pipeline.removeAlpha()).png().toBuffer();
};

/** A scratch directory. */
export const scratch = (label: string): string => mkdtempSync(join(tmpdir(), `cosmic-jump-assets-${label}-`));

export const writeFile = (path: string, bytes: Buffer | string): string => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, bytes);
  return path;
};

/** A RawFile for driving one processor directly, without discovery. */
export const rawFile = async (
  dir: string,
  name: string,
  image: Rgba,
  asset: RawFile["asset"],
  sidecar: Sidecar = {},
  withAlpha = false,
): Promise<RawFile> => {
  const path = writeFile(join(dir, name), await png(image, withAlpha));
  return { path, id: `test/${name}`, asset, sidecar, sidecarBytes: null };
};

export const rowCoverage = (image: Rgba, y: number, threshold: number, x0 = 0, x1 = image.width): number => {
  let covered = 0;
  for (let x = x0; x < x1; x += 1) if ((image.data[(y * image.width + x) * 4 + 3] as number) > threshold) covered += 1;
  return covered / (x1 - x0);
};
