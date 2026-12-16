/**
 * A contact sheet of the weapon frames a climber holds, blown up with a
 * coordinate grid, so each one's grip point can be read off the art by eye
 * (Phase 3I, decision J).
 *
 * The grid is in the frame's own **authored canvas pixels** - what
 * `weaponCanvas` gives, which is `AUTHORING_SCALE` times the world size - for
 * the same reason the pose sheet uses the sprite canvas: it is the coordinate
 * system the grip is recorded in and the one the renderer places the art with.
 *
 *   pnpm tsx tools/assets/scripts/weapon-sheet.ts [--zoom N] [--out PATH]
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { HELD_FRAMES } from "../src/grips.js";
import { ROOT, WEAPONS_OUT } from "../src/paths.js";
import { weaponCanvas } from "../src/sprites.js";

const args = process.argv.slice(2);
let zoom = 10;
let outDir = join(ROOT, "artifacts/pose-sheets");
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === "--zoom") zoom = Number(args[++i]);
  else if (args[i] === "--out") outDir = args[++i] as string;
}
mkdirSync(outDir, { recursive: true });

const LABEL = 22;
const canvas = weaponCanvas("held");
const W = canvas.width * zoom;
const H = canvas.height * zoom;

const tilesWanted: { weapon: string; frame: string }[] = [];
for (const [weapon, frames] of Object.entries(HELD_FRAMES)) {
  for (const frame of frames) {
    if (existsSync(join(WEAPONS_OUT, weapon, `${frame}.webp`))) tilesWanted.push({ weapon, frame });
  }
}

const grid = (offsetX: number): string => {
  const lines: string[] = [];
  for (let x = 0; x <= canvas.width; x += 5) {
    const major = x % 10 === 0;
    lines.push(
      `<line x1="${offsetX + x * zoom}" y1="${LABEL}" x2="${offsetX + x * zoom}" y2="${LABEL + H}" stroke="#ff00ff" stroke-opacity="${major ? 0.55 : 0.2}"/>`,
    );
    if (major) {
      lines.push(
        `<text x="${offsetX + x * zoom + 2}" y="${LABEL - 6}" font-family="monospace" font-size="13" fill="#ff44ff">${x}</text>`,
      );
    }
  }
  for (let y = 0; y <= canvas.height; y += 5) {
    const major = y % 10 === 0;
    lines.push(
      `<line x1="${offsetX}" y1="${LABEL + y * zoom}" x2="${offsetX + W}" y2="${LABEL + y * zoom}" stroke="#00ffff" stroke-opacity="${major ? 0.55 : 0.2}"/>`,
    );
    if (major) {
      lines.push(
        `<text x="${offsetX + 3}" y="${LABEL + y * zoom - 3}" font-family="monospace" font-size="13" fill="#44ffff">${y}</text>`,
      );
    }
  }
  return lines.join("");
};

const sheetW = tilesWanted.length * W;
const sheetH = H + LABEL;

const tiles = await Promise.all(
  tilesWanted.map(async (tile, index) => ({
    input: await sharp(readFileSync(join(WEAPONS_OUT, tile.weapon, `${tile.frame}.webp`)))
      .resize(W, H, { kernel: "nearest" })
      .png()
      .toBuffer(),
    left: index * W,
    top: LABEL,
  })),
);

const overlay = [
  `<svg xmlns="http://www.w3.org/2000/svg" width="${sheetW}" height="${sheetH}">`,
  tilesWanted.map((_tile, index) => grid(index * W)).join(""),
  tilesWanted
    .map(
      (tile, index) =>
        `<text x="${index * W + W / 2}" y="${LABEL - 6}" text-anchor="middle" font-family="monospace" font-size="15" fill="#ffffff">${tile.weapon}/${tile.frame}</text>`,
    )
    .join(""),
  `</svg>`,
].join("");

const sheet = await sharp({
  create: {
    width: sheetW,
    height: sheetH,
    channels: 4,
    background: { r: 24, g: 24, b: 32, alpha: 1 },
  },
})
  .composite([...tiles, { input: Buffer.from(overlay), left: 0, top: 0 }])
  .png()
  .toBuffer();

const path = join(outDir, "weapons-held.png");
writeFileSync(path, sheet);
console.log(`${tilesWanted.map((t) => `${t.weapon}/${t.frame}`).join(", ")} -> ${path}`);
