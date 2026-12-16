/**
 * A contact sheet of an enemy's frames, each one drawn inside the body box it
 * collides as, so a delivery can be checked by eye for two things the report
 * cannot say: whether the art fills the box, and whether it jumps in size
 * from one frame to the next.
 *
 * The box is the **simulation's**, imported from `@cosmic-jump/core` rather
 * than copied, because the whole point of the sheet is that the drawing and
 * the thing that can hit you are the same rectangle. The client draws each
 * frame stretched into exactly that box (`scene/enemies.ts`), so a frame at
 * game size is the frame at the box's size in world pixels.
 *
 *   pnpm tsx tools/assets/scripts/enemy-sheet.ts [--zoom N] [--out PATH]
 *                                                [--compare DIR] [enemies...]
 *
 * `--compare DIR` adds a second row per enemy from another folder of built
 * frames - a previous delivery, extracted from git - so before and after can
 * be read off one picture.
 *
 * Writes one PNG per enemy into artifacts/enemy-sheets/ by default.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { EnemyType, bodyOf } from "@cosmic-jump/core";
import sharp from "sharp";
import { ENEMY_FRAMES } from "../src/discover.js";
import { ENEMIES_OUT, ROOT } from "../src/paths.js";

/** The enemy folder each simulation type draws from, as the client's table has it. */
const TYPE_OF: Readonly<Record<string, EnemyType>> = {
  pug: EnemyType.PUG,
  squid: EnemyType.SQUID,
  robot: EnemyType.ROBOT,
  pug_helmet: EnemyType.PUG_HELMET,
};

const args = process.argv.slice(2);
let zoom = 8;
let outDir = join(ROOT, "artifacts/enemy-sheets");
let compare: string | null = null;
const wanted: string[] = [];
for (let i = 0; i < args.length; i += 1) {
  const arg = args[i] as string;
  if (arg === "--zoom") zoom = Number(args[++i]);
  else if (arg === "--out") outDir = args[++i] as string;
  else if (arg === "--compare") compare = args[++i] as string;
  else wanted.push(arg);
}
const enemies = wanted.length > 0 ? wanted : Object.keys(ENEMY_FRAMES);

mkdirSync(outDir, { recursive: true });

const LABEL = 24;
const GAP = 12;
const FOOT = 42;

/** Alpha bounding box of a built frame, in the frame's own pixels. */
const inkBox = async (bytes: Buffer) => {
  const { data, info } = await sharp(bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let x0 = info.width;
  let y0 = info.height;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < info.height; y += 1) {
    for (let x = 0; x < info.width; x += 1) {
      if ((data[(y * info.width + x) * 4 + 3] as number) <= 8) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  if (x1 < 0) return null;
  return { x0, y0, width: x1 - x0 + 1, height: y1 - y0 + 1, frameW: info.width, frameH: info.height };
};

for (const enemy of enemies) {
  const type = TYPE_OF[enemy];
  if (type === undefined) {
    console.log(`${enemy}: not an enemy the pipeline knows, skipped`);
    continue;
  }
  const body = bodyOf(type);
  const frames = (ENEMY_FRAMES[enemy] as readonly string[]).filter((frame) =>
    existsSync(join(ENEMIES_OUT, enemy, `${frame}.webp`)),
  );
  if (frames.length === 0) {
    console.log(`${enemy}: no built frames, skipped`);
    continue;
  }

  const rows: { label: string; dir: string }[] = [{ label: "now", dir: join(ENEMIES_OUT, enemy) }];
  if (compare !== null && existsSync(join(compare, enemy))) rows.push({ label: "before", dir: join(compare, enemy) });

  const W = body.width * zoom;
  const H = body.height * zoom;
  const cell = W + GAP;
  const sheetW = GAP + frames.length * cell;
  const rowH = LABEL + H + FOOT;
  const sheetH = LABEL + rows.length * (rowH + GAP);

  const tiles: sharp.OverlayOptions[] = [];
  const marks: string[] = [];

  marks.push(
    `<text x="${GAP}" y="${LABEL - 8}" font-family="monospace" font-size="15" fill="#ffffff">` +
      `${enemy} — body box ${body.width} x ${body.height} world px, every frame drawn into it, ${zoom}x</text>`,
  );

  for (const [r, row] of rows.entries()) {
    const rowTop = LABEL + r * (rowH + GAP);
    for (const [index, frame] of frames.entries()) {
      const bytes = readFileSync(join(row.dir, `${frame}.webp`));
      const left = GAP + index * cell;
      const top = rowTop + LABEL;
      tiles.push({
        input: await sharp(bytes).resize(W, H, { kernel: "nearest" }).png().toBuffer(),
        left,
        top,
      });
      // The body box, which is both the drawn size and the box that can hit you.
      marks.push(
        `<rect x="${left}" y="${top}" width="${W}" height="${H}" fill="none" stroke="#ffee00" stroke-opacity="0.9" stroke-width="2"/>`,
      );
      marks.push(
        `<text x="${left}" y="${rowTop + LABEL - 7}" font-family="monospace" font-size="14" fill="#cfd4ff">${frame}${r === 0 ? "" : ` (${row.label})`}</text>`,
      );

      const ink = await inkBox(bytes);
      if (ink !== null) {
        const sx = W / ink.frameW;
        const sy = H / ink.frameH;
        // What the art actually occupies, in world px, and how much of the box.
        const inkW = (ink.width * body.width) / ink.frameW;
        const inkH = (ink.height * body.height) / ink.frameH;
        marks.push(
          `<rect x="${(left + ink.x0 * sx).toFixed(1)}" y="${(top + ink.y0 * sy).toFixed(1)}" width="${(ink.width * sx).toFixed(1)}" height="${(ink.height * sy).toFixed(1)}" fill="none" stroke="#49e0a6" stroke-opacity="0.85" stroke-width="1.5" stroke-dasharray="5 4"/>`,
        );
        marks.push(
          `<text x="${left}" y="${top + H + 17}" font-family="monospace" font-size="13" fill="#49e0a6">` +
            `${inkW.toFixed(1)} x ${inkH.toFixed(1)} px</text>`,
          `<text x="${left}" y="${top + H + 33}" font-family="monospace" font-size="13" fill="#9aa0b4">` +
            `${((inkW / body.width) * 100).toFixed(0)}% wide, ${((inkH / body.height) * 100).toFixed(0)}% tall</text>`,
        );
      }

      // Game size, 1:1, beside the blown-up one so the real thing is on the sheet too.
      tiles.push({
        input: await sharp(bytes).resize(body.width, body.height, { kernel: "lanczos3" }).png().toBuffer(),
        left: left + W - body.width,
        top: top + H + FOOT - body.height - 2,
      });
    }
  }

  const overlay = `<svg xmlns="http://www.w3.org/2000/svg" width="${sheetW}" height="${sheetH}">${marks.join("")}</svg>`;
  const sheet = await sharp({
    create: { width: sheetW, height: sheetH, channels: 4, background: { r: 24, g: 24, b: 32, alpha: 1 } },
  })
    .composite([...tiles, { input: Buffer.from(overlay), left: 0, top: 0 }])
    .png()
    .toBuffer();

  const path = join(outDir, `${enemy}.png`);
  writeFileSync(path, sheet);
  console.log(`${enemy}: ${frames.join(", ")} -> ${path}`);
}
