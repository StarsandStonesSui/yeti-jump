/**
 * A contact sheet of a character's poses, blown up with a coordinate grid, so
 * a grip point can be read off the art by eye (Phase 3I, decision J).
 *
 * The grid is in **sprite-canvas pixels** - the 80 x 104 canvas the character
 * manifest's `box` and `artTop` are already given in - because that is the
 * coordinate system a grip point is recorded in and the one the renderer
 * places the held art with. Reading it off a blown-up copy of the shipped
 * sprite means the number means the same thing in all three places.
 *
 *   pnpm tsx tools/assets/scripts/pose-sheet.ts [--zoom N] [--out PATH] [characters...]
 *
 * Writes one PNG per character into artifacts/pose-sheets/ by default.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { CHARACTERS } from "../src/characters.js";
import { PLAYER_OUT, ROOT } from "../src/paths.js";
import { PLAYER_BOX, PLAYER_CANVAS } from "../src/sprites.js";

/** The poses that can show a held weapon (decision J), in drawing order. */
const POSES = ["neutral", "rising", "falling", "hit"] as const;

const args = process.argv.slice(2);
let zoom = 6;
let outDir = join(ROOT, "artifacts/pose-sheets");
const wanted: string[] = [];
for (let i = 0; i < args.length; i += 1) {
  const arg = args[i] as string;
  if (arg === "--zoom") zoom = Number(args[++i]);
  else if (arg === "--out") outDir = args[++i] as string;
  else wanted.push(arg);
}
const characters = wanted.length > 0 ? wanted : Object.keys(CHARACTERS);

mkdirSync(outDir, { recursive: true });

const W = PLAYER_CANVAS.width * zoom;
const H = PLAYER_CANVAS.height * zoom;
const LABEL = 22;

const grid = (offsetX: number): string => {
  const lines: string[] = [];
  for (let x = 0; x <= PLAYER_CANVAS.width; x += 5) {
    const major = x % 10 === 0;
    lines.push(
      `<line x1="${offsetX + x * zoom}" y1="${LABEL}" x2="${offsetX + x * zoom}" y2="${LABEL + H}" stroke="${major ? "#ff00ff" : "#ff00ff"}" stroke-opacity="${major ? 0.55 : 0.2}" stroke-width="1"/>`,
    );
    if (major) {
      lines.push(
        `<text x="${offsetX + x * zoom + 2}" y="${LABEL - 6}" font-family="monospace" font-size="13" fill="#ff44ff">${x}</text>`,
      );
    }
  }
  for (let y = 0; y <= PLAYER_CANVAS.height; y += 5) {
    const major = y % 10 === 0;
    lines.push(
      `<line x1="${offsetX}" y1="${LABEL + y * zoom}" x2="${offsetX + W}" y2="${LABEL + y * zoom}" stroke="#00ffff" stroke-opacity="${major ? 0.55 : 0.2}" stroke-width="1"/>`,
    );
    if (major) {
      lines.push(
        `<text x="${offsetX + 3}" y="${LABEL + y * zoom - 3}" font-family="monospace" font-size="13" fill="#44ffff">${y}</text>`,
      );
    }
  }
  // The collision box, so the figure can be read against what it collides as.
  lines.push(
    `<rect x="${offsetX + PLAYER_BOX.x0 * zoom}" y="${LABEL + PLAYER_BOX.y0 * zoom}" width="${(PLAYER_BOX.x1 - PLAYER_BOX.x0) * zoom}" height="${(PLAYER_BOX.y1 - PLAYER_BOX.y0) * zoom}" fill="none" stroke="#ffee00" stroke-opacity="0.8" stroke-width="2"/>`,
  );
  return lines.join("");
};

for (const character of characters) {
  const present = POSES.filter((pose) => existsSync(join(PLAYER_OUT, character, `${pose}.webp`)));
  if (present.length === 0) {
    console.log(`${character}: no built poses, skipped`);
    continue;
  }
  const sheetW = present.length * W;
  const sheetH = H + LABEL;

  const tiles = await Promise.all(
    present.map(async (pose, index) => ({
      input: await sharp(readFileSync(join(PLAYER_OUT, character, `${pose}.webp`)))
        .resize(W, H, { kernel: "nearest" })
        .png()
        .toBuffer(),
      left: index * W,
      top: LABEL,
    })),
  );

  const overlay = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${sheetW}" height="${sheetH}">`,
    present.map((pose, index) => grid(index * W)).join(""),
    present
      .map(
        (pose, index) =>
          `<text x="${index * W + W / 2}" y="${LABEL - 6}" text-anchor="middle" font-family="monospace" font-size="15" fill="#ffffff">${character} / ${pose}</text>`,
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

  const path = join(outDir, `${character}.png`);
  writeFileSync(path, sheet);
  console.log(`${character}: ${present.join(", ")} -> ${path}`);
}
