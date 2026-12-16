/**
 * **The contact sheet decision J asks for**: every character, in every pose
 * that can show a held weapon, with that weapon drawn in the hand.
 *
 *   pnpm tsx tools/assets/scripts/grip-sheet.ts [--zoom N] [--out PATH] [--weapon ID]
 *
 * It composes the shipped sprites with the shipped weapon art through exactly
 * the arithmetic `drawHeldWeapon` uses - the pose's grip point, the weapon's
 * grip point, and the pose's angle - so what the owner reviews here is what
 * the game draws, not a picture of the intention.
 *
 * The one thing it cannot show is the squash and the lean, which the renderer
 * applies to the sprite and the weapon together; those move both, so a grip
 * that sits right here sits right under them.
 *
 * By default each character is shown with **its own faction's weapon**, and a
 * character whose faction weapon is never held - the Monk's Barrier, the
 * Clown's balloons - is shown with the Ray Gun, which anyone can pick up.
 * `--weapon` overrides that and puts one weapon in every hand, which is how
 * to check a single weapon's grip across seven characters.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { AUTHORING_SCALE } from "../../../packages/client/src/scene/manifest.js";
import { CHARACTERS } from "../src/characters.js";
import { GRIP_POSES, POSE_GRIPS, WEAPON_GRIPS } from "../src/grips.js";
import { PLAYER_OUT, ROOT, WEAPONS_OUT } from "../src/paths.js";
import { PLAYER_CANVAS, weaponCanvas } from "../src/sprites.js";

/**
 * The art folder each faction's weapon lives in, for the default pairing.
 * A faction whose weapon is never in the hand falls back to the Ray Gun,
 * which every character can pick up.
 */
const FACTION_ART: Readonly<Record<number, string>> = {
  1: "ninja_stars",
  2: "flintlock",
  3: "ray_gun", // the Monk's Barrier is not an object
  4: "sword",
  5: "agent_pistol",
  6: "ray_gun", // the Clown's balloons have no held frame
  7: "baguette",
  8: "snowball", // Lofi (amendment 6)
};

/** How big the held art is drawn, across, in world px. `HELD_PX` in the client. */
const HELD_PX = 20;

const args = process.argv.slice(2);
let zoom = 6;
let outDir = join(ROOT, "artifacts/pose-sheets");
let only: string | null = null;
for (let i = 0; i < args.length; i += 1) {
  const arg = args[i] as string;
  if (arg === "--zoom") zoom = Number(args[++i]);
  else if (arg === "--out") outDir = args[++i] as string;
  else if (arg === "--weapon") only = args[++i] as string;
}
mkdirSync(outDir, { recursive: true });

const W = PLAYER_CANVAS.width * zoom;
const H = PLAYER_CANVAS.height * zoom;
const LABEL = 22;
const ROW = H + LABEL;

const characters = Object.keys(CHARACTERS);
const sheetW = GRIP_POSES.length * W;
const sheetH = characters.length * ROW;

const tiles: sharp.OverlayOptions[] = [];
const marks: string[] = [];

for (const [row, character] of characters.entries()) {
  const art = only ?? FACTION_ART[CHARACTERS[character]?.faction ?? 0] ?? "ray_gun";
  const held = join(WEAPONS_OUT, art, "held.webp");
  const weaponGrip = WEAPON_GRIPS[art];
  const top = row * ROW;

  for (const [col, pose] of GRIP_POSES.entries()) {
    const sprite = join(PLAYER_OUT, character, `${pose}.webp`);
    const left = col * W;
    if (!existsSync(sprite)) continue;

    tiles.push({
      input: await sharp(readFileSync(sprite)).resize(W, H, { kernel: "nearest" }).png().toBuffer(),
      left,
      top: top + LABEL,
    });

    const grip = POSE_GRIPS[character]?.[pose];
    if (grip === undefined || weaponGrip === undefined || !existsSync(held)) {
      marks.push(
        `<text x="${left + W / 2}" y="${top + LABEL + H / 2}" text-anchor="middle" font-family="monospace" font-size="18" fill="#ff8888">no held weapon</text>`,
      );
      continue;
    }

    // The same arithmetic `drawHeldWeapon` uses. The held art is drawn
    // HELD_PX world px across, which is HELD_PX * AUTHORING_SCALE canvas px
    // of the character's own canvas, so one `zoom` serves both.
    // **A square, exactly as the client draws it.** `drawHeldWeapon` puts the
    // held frame in a HELD_PX by HELD_PX box, so the 20 x 26 authored canvas
    // is squashed to fit. That is pre-existing and deliberately not changed
    // here: decision J is about where the art sits, and a sheet drawn at a
    // different size would not be a picture of the game.
    const canvas = weaponCanvas("held");
    const drawnW = Math.round(HELD_PX * AUTHORING_SCALE * zoom);
    const drawnH = drawnW;
    const scaleX = drawnW / canvas.width;
    const scaleY = drawnH / canvas.height;

    const resized = await sharp(readFileSync(held))
      .resize(drawnW, drawnH, { kernel: "nearest" })
      .png()
      .toBuffer();
    const rotated = await sharp(resized)
      .rotate(grip.angle, { background: { r: 0, g: 0, b: 0, alpha: 0 } })
      .png()
      .toBuffer();
    const after = await sharp(rotated).metadata();

    // Where the weapon's own grip ended up after the rotation. sharp rotates
    // clockwise about the image's centre and grows the canvas to the bounding
    // box, so the vector from the old centre turns and the new centre is the
    // new box's.
    const radians = (grip.angle * Math.PI) / 180;
    const vx = weaponGrip.x * scaleX - drawnW / 2;
    const vy = weaponGrip.y * scaleY - drawnH / 2;
    const rx = vx * Math.cos(radians) - vy * Math.sin(radians) + (after.width ?? drawnW) / 2;
    const ry = vx * Math.sin(radians) + vy * Math.cos(radians) + (after.height ?? drawnH) / 2;

    const gx = left + grip.x * zoom;
    const gy = top + LABEL + grip.y * zoom;
    tiles.push({ input: rotated, left: Math.round(gx - rx), top: Math.round(gy - ry) });
    marks.push(
      `<circle cx="${gx}" cy="${gy}" r="5" fill="none" stroke="#00ff66" stroke-width="2"/>`,
    );
  }

  marks.push(
    `<text x="8" y="${top + LABEL - 6}" font-family="monospace" font-size="15" fill="#ffffff">${character} - ${art}</text>`,
  );
  for (const [col, pose] of GRIP_POSES.entries()) {
    marks.push(
      `<text x="${col * W + W - 8}" y="${top + LABEL - 6}" text-anchor="end" font-family="monospace" font-size="13" fill="#9999aa">${pose}</text>`,
    );
  }
}

const overlay = `<svg xmlns="http://www.w3.org/2000/svg" width="${sheetW}" height="${sheetH}">${marks.join("")}</svg>`;

const sheet = await sharp({
  create: {
    width: sheetW,
    height: sheetH,
    channels: 4,
    background: { r: 20, g: 22, b: 30, alpha: 1 },
  },
})
  .composite([...tiles, { input: Buffer.from(overlay), left: 0, top: 0 }])
  .png()
  .toBuffer();

const path = join(outDir, only === null ? "grips.png" : `grips-${only}.png`);
writeFileSync(path, sheet);
console.log(`-> ${path}`);
