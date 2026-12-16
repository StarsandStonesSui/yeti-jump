/**
 * Props, platforms, springs, chunks, the player and the crown (amendment 3
 * sections 4.4-4.7).
 */
import { basename, extname, join } from "node:path";
import {
  BRIGHTEST_BACKGROUND,
  DARKEST_BACKGROUND,
  PLATFORM_GOLD,
  type PlatformSet,
  hexToRgb,
} from "./bands.js";
import { AUTHORING_SCALE } from "../../../packages/client/src/scene/manifest.js";
import { checkStraightAlpha } from "./checks.js";
import type { PlatformKind, PlayerPose, RawFile } from "./discover.js";
import { FileFailure, type Finding, fail, info, pass, warn } from "./findings.js";
import {
  type Rgba,
  blank,
  countOpaque,
  crop,
  decode,
  encodePng,
  encodeWebp,
  mirror,
  paste,
  resize,
  trim,
} from "./image.js";
import { oklab } from "./key.js";
import type { Output, Processed } from "./output.js";
import { ENEMIES_OUT, PLATFORMS_OUT, PLAYER_MASTER, PLAYER_OUT, POWERUPS_OUT, SCENE, UI_OUT, WEAPONS_OUT, sceneFolder } from "./paths.js";
import { prepare } from "./prepare.js";

// --- Shared ------------------------------------------------------------------

const trimmed = (file: RawFile, image: Rgba) => {
  const result = trim(image);
  if (result === null) {
    throw new FileFailure(fail(file.id, "empty", "nothing left after removing the background", "Check the file: the key removed everything."));
  }
  return result;
};

/**
 * Scale for a fit-within target, honouring a sidecar `scale`. Never above 1:
 * a source that would have to be enlarged to reach its target fails instead.
 */
const fitScale = (file: RawFile, width: number, height: number, maxWidth: number, maxHeight: number, applied: string[]): number => {
  let scale = Math.min(maxWidth / width, maxHeight / height);
  if (file.sidecar.scale !== undefined) {
    scale = file.sidecar.scale;
    applied.push(`sidecar: scale ${scale}`);
  }
  if (scale > 1) {
    throw new FileFailure(
      fail(
        file.id,
        "source too small",
        `trimmed art is ${width}x${height}; reaching ${maxWidth}x${maxHeight} would need ${scale.toFixed(2)}x enlargement`,
        "Supply a larger source. The pipeline never upscales.",
        file.sidecar.scale !== undefined ? "scale" : undefined,
      ),
    );
  }
  return scale;
};

const scaleBy = async (image: Rgba, scale: number): Promise<Rgba> => {
  const width = Math.max(1, Math.round(image.width * scale));
  const height = Math.max(1, Math.round(image.height * scale));
  if (width === image.width && height === image.height) return image;
  return resize(image, width, height);
};

const verifyAlpha = async (file: RawFile, intended: Rgba, bytes: Buffer, findings: Finding[], width: number, height: number): Promise<void> => {
  const decoded = await decode(bytes);
  if (decoded.width !== width || decoded.height !== height) {
    findings.push(fail(file.id, "output dimensions", `${decoded.width}x${decoded.height}, expected ${width}x${height}`, "A pipeline bug: report it."));
  } else {
    findings.push(pass(file.id, "output dimensions", `${width}x${height}`));
  }
  const alpha = checkStraightAlpha(intended, decoded);
  if (!alpha.straight) {
    findings.push(fail(file.id, "straight alpha", `colour ratio ${alpha.ratio.toFixed(2)} over ${alpha.samples} pixels`, "The export premultiplied alpha. A pipeline bug: report it."));
  } else {
    findings.push(pass(file.id, "straight alpha", `ratio ${alpha.ratio.toFixed(2)} over ${alpha.samples} pixels`));
  }
};

const done = (file: RawFile, outputs: Output[], findings: Finding[], applied: string[], meta: Record<string, unknown>): Processed => ({
  id: file.id,
  asset: file.asset,
  outputs,
  overlays: [],
  findings,
  applied,
  meta,
});

// --- Props -------------------------------------------------------------------

export const processProp = async (file: RawFile, band: number): Promise<Processed> => {
  const prepared = await prepare(file);
  const findings = [...prepared.findings];
  const applied = [...prepared.applied];
  const { image } = trimmed(file, prepared.image);

  // Scale down only if it will not fit a 720 x 1280 layer; never up.
  let scale = 1;
  if (file.sidecar.scale !== undefined) {
    scale = file.sidecar.scale;
    applied.push(`sidecar: scale ${scale}`);
    if (scale > 1) throw new FileFailure(fail(file.id, "source too small", `sidecar asks for ${scale}x`, "The pipeline never upscales.", "scale"));
  } else if (image.width > 720 || image.height > 1280) {
    scale = Math.min(720 / image.width, 1280 / image.height);
  }
  const sized = await scaleBy(image, scale);
  const name = basename(file.path, extname(file.path));
  const bytes = await encodeWebp(sized, { quality: 90 });
  await verifyAlpha(file, sized, bytes, findings, sized.width, sized.height);
  const src = `${sceneFolder(band)}/${name}.webp`;
  return done(file, [{ path: join(SCENE, src), bytes }], findings, applied, {
    band,
    src,
    raw: basename(file.path),
    width: sized.width,
    height: sized.height,
  });
};

// --- Platforms ---------------------------------------------------------------

export const PLATFORM_CANVAS = { width: 160, height: 72 } as const;
export const SURFACE = { x0: 18, x1: 142, y: 24, bottom: 48, width: 124, centre: 80 } as const;
export const SURFACE_COVERAGE = 0.6;
export const CLIP_WARN = 0.05;

/** Section 4.5 step 2: the first row, from the top, more than 60% covered. */
export const detectSurface = (image: Rgba): number | null => {
  for (let y = 0; y < image.height; y += 1) {
    let covered = 0;
    for (let x = 0; x < image.width; x += 1) if ((image.data[(y * image.width + x) * 4 + 3] as number) > 8) covered += 1;
    if (covered > image.width * SURFACE_COVERAGE) return y;
  }
  return null;
};

const rowExtent = (image: Rgba, y: number): { left: number; right: number } | null => {
  let left = -1;
  let right = -1;
  for (let x = 0; x < image.width; x += 1) {
    if ((image.data[(y * image.width + x) * 4 + 3] as number) <= 8) continue;
    if (left < 0) left = x;
    right = x;
  }
  return left < 0 ? null : { left, right };
};

export const processPlatform = async (file: RawFile, set: PlatformSet, sprite: Exclude<PlatformKind, "spring" | "chunks">): Promise<Processed> => {
  const prepared = await prepare(file);
  const findings = [...prepared.findings];
  const applied = [...prepared.applied];
  const { image, box } = trimmed(file, prepared.image);

  let surfaceRow: number;
  if (file.sidecar.surfaceY !== undefined) {
    surfaceRow = Math.round(file.sidecar.surfaceY) - box.y;
    applied.push(`sidecar: surface at raw row ${file.sidecar.surfaceY}`);
    if (surfaceRow < 0 || surfaceRow >= image.height) {
      throw new FileFailure(fail(file.id, "surface", `surfaceY ${file.sidecar.surfaceY} is outside the art (rows ${box.y}-${box.y + box.height - 1})`, "Give surfaceY in raw image pixels.", "surfaceY"));
    }
  } else {
    const detected = detectSurface(image);
    if (detected === null) {
      throw new FileFailure(fail(file.id, "surface", "no row is more than 60% covered", "Give the landing surface's row by hand.", "surfaceY"));
    }
    surfaceRow = detected;
  }

  const extent = rowExtent(image, surfaceRow);
  if (extent === null) {
    throw new FileFailure(fail(file.id, "surface", `row ${surfaceRow + box.y} has no opaque pixels`, "Pick a row that is on the platform's top edge.", "surfaceY"));
  }
  const surfaceWidth = extent.right - extent.left + 1;
  let scale = SURFACE.width / surfaceWidth;
  if (file.sidecar.scale !== undefined) {
    scale = file.sidecar.scale;
    applied.push(`sidecar: scale ${scale}`);
  }
  if (scale > 1) {
    throw new FileFailure(
      fail(file.id, "source too small", `landing surface is ${surfaceWidth} px wide, needs at least ${SURFACE.width}`, "Supply a larger source. The pipeline never upscales.", "scale"),
    );
  }

  const sized = await scaleBy(image, scale);
  const surfaceCentre = ((extent.left + extent.right + 1) / 2) * scale;
  const dx = Math.round(SURFACE.centre - surfaceCentre);
  const dy = Math.round(SURFACE.y - surfaceRow * scale);
  const canvas = blank(PLATFORM_CANVAS.width, PLATFORM_CANVAS.height);
  const clipped = paste(canvas, sized, dx, dy);
  const total = countOpaque(sized);
  const clippedFraction = total === 0 ? 0 : clipped / total;

  const clipValue = `${clipped} of ${total} opaque pixels (${(clippedFraction * 100).toFixed(1)}%) outside the 160x72 canvas`;
  if (clippedFraction > CLIP_WARN) {
    findings.push(
      warn(
        file.id,
        "platform clipped",
        clipValue,
        "Check the debug overlay. If the surface row is wrong, the art is being placed wrong.",
        "surfaceY",
      ),
    );
  } else {
    findings.push(pass(file.id, "platform clipped", clipValue));
  }

  const bytes = await encodeWebp(canvas, { lossless: true });
  await verifyAlpha(file, canvas, bytes, findings, PLATFORM_CANVAS.width, PLATFORM_CANVAS.height);
  const src = `platforms/${set}/${sprite}.webp`;
  return done(file, [{ path: join(PLATFORMS_OUT, set, `${sprite}.webp`), bytes }], findings, applied, {
    set,
    sprite,
    src,
    scale,
    surfaceRowRaw: surfaceRow + box.y,
    surfaceWidth,
    trim: box,
    clipped,
    clippedFraction,
  });
};

export const processSpring = async (file: RawFile, set: PlatformSet): Promise<Processed> => {
  const prepared = await prepare(file);
  const findings = [...prepared.findings];
  const applied = [...prepared.applied];
  const { image } = trimmed(file, prepared.image);
  const scale = fitScale(file, image.width, image.height, 48, 48, applied);
  const sized = await scaleBy(image, scale);
  const canvas = blank(64, 64);
  paste(canvas, sized, Math.round((64 - sized.width) / 2), 64 - sized.height);
  const bytes = await encodeWebp(canvas, { lossless: true });
  await verifyAlpha(file, canvas, bytes, findings, 64, 64);
  const src = `platforms/${set}/spring.webp`;
  return done(file, [{ path: join(PLATFORMS_OUT, set, "spring.webp"), bytes }], findings, applied, { set, sprite: "spring", src, scale });
};

// --- Chunks ------------------------------------------------------------------

export const MIN_FRAGMENT_AREA = 64;

export interface Component {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly area: number;
  readonly label: number;
}

/**
 * 8-connected components on alpha. Returns each component's bounding box and
 * area, and the per-pixel label map: two fragments' boxes can overlap, so a box
 * alone cannot say which pixels belong to which.
 */
export const components = (image: Rgba): { parts: Component[]; labels: Int32Array } => {
  const { width, height, data } = image;
  const labels = new Int32Array(width * height);
  const found: Component[] = [];
  const stack: number[] = [];
  let next = 1;
  for (let start = 0; start < labels.length; start += 1) {
    if (labels[start] !== 0 || (data[start * 4 + 3] as number) <= 8) continue;
    const label = next;
    next += 1;
    let minX = width;
    let minY = height;
    let maxX = -1;
    let maxY = -1;
    let area = 0;
    labels[start] = label;
    stack.push(start);
    while (stack.length > 0) {
      const at = stack.pop() as number;
      const x = at % width;
      const y = (at - x) / width;
      area += 1;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          const n = ny * width + nx;
          if (labels[n] !== 0 || (data[n * 4 + 3] as number) <= 8) continue;
          labels[n] = label;
          stack.push(n);
        }
      }
    }
    found.push({ x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1, area, label });
  }
  return { parts: found, labels };
};

export const processChunks = async (file: RawFile, set: PlatformSet, staticScale: number | undefined): Promise<Processed> => {
  if (staticScale === undefined) {
    throw new FileFailure(
      fail(file.id, "chunks", `set "${set}" has no processed static.png`, "Chunks are scaled to match the static platform. Add static.png to this set."),
    );
  }
  const prepared = await prepare(file);
  const findings = [...prepared.findings];
  const applied = [...prepared.applied];
  const source = prepared.image;

  const found = components(source);
  const labels = found.labels;
  const parts = found.parts.filter((c) => c.area >= MIN_FRAGMENT_AREA);
  if (parts.length < 4) {
    findings.push(warn(file.id, "break chunks", `${parts.length} fragments found`, "Fewer than four fragments reads as a platform splitting, not shattering. Separate the pieces further."));
  } else {
    findings.push(pass(file.id, "break chunks", `${parts.length} fragments`));
  }

  // Each fragment on its own: anything in its box that belongs to another
  // fragment, or to discarded specks, is cleared.
  const pieces: Rgba[] = [];
  for (const part of parts) {
    const piece = crop(source, part);
    for (let y = 0; y < part.height; y += 1) {
      for (let x = 0; x < part.width; x += 1) {
        if (labels[(part.y + y) * source.width + part.x + x] !== part.label) piece.data[(y * part.width + x) * 4 + 3] = 0;
      }
    }
    pieces.push(await scaleBy(piece, staticScale));
  }

  // Shelf packing, tallest first, 2 px apart.
  const PAD = 2;
  const order = pieces.map((_, i) => i).sort((a, b) => (pieces[b] as Rgba).height - (pieces[a] as Rgba).height || a - b);
  const sheetWidth = Math.max(128, ...pieces.map((p) => p.width + PAD * 2));
  const frames: Array<{ x: number; y: number; w: number; h: number }> = new Array(pieces.length);
  let x = PAD;
  let y = PAD;
  let shelf = 0;
  for (const index of order) {
    const piece = pieces[index] as Rgba;
    if (x + piece.width + PAD > sheetWidth) {
      x = PAD;
      y += shelf + PAD;
      shelf = 0;
    }
    frames[index] = { x, y, w: piece.width, h: piece.height };
    x += piece.width + PAD;
    shelf = Math.max(shelf, piece.height);
  }
  const sheet = blank(sheetWidth, Math.max(1, y + shelf + PAD));
  for (const [index, piece] of pieces.entries()) paste(sheet, piece, (frames[index] as { x: number }).x, (frames[index] as { y: number }).y);

  const bytes = await encodeWebp(sheet, { lossless: true });
  await verifyAlpha(file, sheet, bytes, findings, sheet.width, sheet.height);
  const json = Buffer.from(`${JSON.stringify({ image: "chunks.webp", scale: staticScale, frames }, null, 2)}\n`);
  applied.push(`scaled by ${staticScale.toFixed(4)} to match ${set}/static`);
  return done(
    file,
    [
      { path: join(PLATFORMS_OUT, set, "chunks.webp"), bytes },
      { path: join(PLATFORMS_OUT, set, "chunks.json"), bytes: json },
    ],
    findings,
    applied,
    { set, sprite: "chunks", src: `platforms/${set}/chunks.webp`, fragments: parts.length, frames },
  );
};

// --- Enemies -----------------------------------------------------------------

/**
 * Each enemy is drawn on a canvas the size of its collision body at authoring
 * scale, with the feet on the bottom row, exactly as the player is. The two
 * **reaches** are the exception: the Squid's tentacle and the Robot's glove
 * are separate frames drawn at their own reach rather than on the body, for
 * the reason given at `TENTACLE_CANVAS` and `GLOVE_CANVAS` below.
 *
 * Nothing in `assets/raw/enemies` exists yet. Every enemy falls back to the
 * procedural placeholder until it does, which is the art-optional rule bands
 * and platforms already follow.
 */
export const ENEMY_CANVAS: Readonly<Record<string, { width: number; height: number }>> = {
  robot: { width: 28 * AUTHORING_SCALE, height: 30 * AUTHORING_SCALE },
  squid: { width: 28 * AUTHORING_SCALE, height: 26 * AUTHORING_SCALE },
  pug: { width: 26 * AUTHORING_SCALE, height: 22 * AUTHORING_SCALE },
  pug_helmet: { width: 26 * AUTHORING_SCALE, height: 26 * AUTHORING_SCALE },
};

/**
 * A reach is authored at the size of the hazard box it fills, so the renderer
 * can stretch it along that box and the drawn arm is the arm that can hit.
 *
 * Both are `SQUID_REACH x SQUID_TENTACLE_H` and `ROBOT_REACH x ROBOT_GLOVE_H`
 * from `core/enemies.ts`, repeated here rather than imported because the
 * pipeline does not depend on the game at run time. `sprites.test.ts` pins
 * the two copies together.
 *
 * **Drawn reaching right**, both of them. The renderer mirrors a reach that
 * goes the other way, as it already does for weapons and platform art, so
 * there is one drawing rather than two to keep in step.
 */
export const TENTACLE_CANVAS = { width: 62 * AUTHORING_SCALE, height: 10 * AUTHORING_SCALE };

/** The robot's glove: 28 px of reach, 12 px thick. */
export const GLOVE_CANVAS = { width: 28 * AUTHORING_SCALE, height: 12 * AUTHORING_SCALE };

/**
 * How big each weapon frame is authored, in world pixels before the authoring
 * scale (Phase 3B).
 *
 * The numbers come from the mechanics rather than from taste, so art that
 * fits them is art that lines up with what can actually hit something:
 *
 * - a **projectile** is 6 px across, the box `PROJECTILE_HALF` describes;
 * - the **sword's** arc is 42 px of reach and an 8 px blade, so a full arc is
 *   drawn in the 96 x 96 that a half circle of that radius needs;
 * - the **barrier** is a 56 px radius, so 112 square;
 * - a **held** weapon sits in the climber's hand, which is a quarter of the
 *   80 x 104 player canvas;
 * - an **icon** is 24 square, for a picker that does not exist yet.
 *
 * A frame not named here falls back to the held size, which is the common
 * case and the one a missing entry should not break.
 */
const WEAPON_CANVAS: Readonly<Record<string, { width: number; height: number }>> = {
  projectile: { width: 8, height: 8 },
  muzzle: { width: 16, height: 16 },
  muzzle_1: { width: 16, height: 16 },
  muzzle_2: { width: 16, height: 16 },
  shot: { width: 16, height: 16 },
  impact: { width: 20, height: 20 },
  stuck: { width: 10, height: 10 },
  arc_start: { width: 96, height: 96 },
  arc_full: { width: 96, height: 96 },
  arc_end: { width: 96, height: 96 },
  barrier_opaque: { width: 112, height: 112 },
  barrier_glass: { width: 112, height: 112 },
  barrier_ring: { width: 112, height: 112 },
  activate: { width: 112, height: 112 },
  fading: { width: 112, height: 112 },
  contact: { width: 32, height: 32 },
  dog: { width: 24, height: 18 },
  dog_jump: { width: 24, height: 22 },
  bird: { width: 22, height: 16 },
  bird_flap: { width: 22, height: 20 },
  giraffe_body: { width: 20, height: 20 },
  giraffe_neck: { width: 16, height: 48 },
  giraffe_head: { width: 16, height: 16 },
  pop: { width: 28, height: 28 },
  icon: { width: 24, height: 24 },
};

const WEAPON_HELD = { width: 20, height: 26 };

export const weaponCanvas = (frame: string): { width: number; height: number } => {
  const size = WEAPON_CANVAS[frame] ?? WEAPON_HELD;
  return { width: size.width * AUTHORING_SCALE, height: size.height * AUTHORING_SCALE };
};

/**
 * One weapon frame.
 *
 * Centred rather than stood on the bottom row, because a weapon is not
 * standing on anything: a projectile, a muzzle flash and an arc are all
 * placed from their middle by the renderer.
 */
export const processWeapon = async (
  file: RawFile,
  weapon: string,
  frame: string,
): Promise<Processed> => {
  const prepared = await prepare(file);
  const findings = [...prepared.findings];
  const applied = [...prepared.applied];
  const { image: art } = trimmed(file, prepared.image);

  const target = weaponCanvas(frame);
  const scale = fitScale(file, art.width, art.height, target.width, target.height, applied);
  const sized = await scaleBy(art, scale);
  const canvas = blank(target.width, target.height);
  paste(
    canvas,
    sized,
    Math.round((target.width - sized.width) / 2),
    Math.round((target.height - sized.height) / 2),
  );

  const bytes = await encodeWebp(canvas, { lossless: true });
  await verifyAlpha(file, canvas, bytes, findings, target.width, target.height);
  return done(file, [{ path: join(WEAPONS_OUT, weapon, `${frame}.webp`), bytes }], findings, applied, {
    weapon,
    frame,
    src: `${weapon}/${frame}.webp`,
    scale,
    canvas: [target.width, target.height],
  });
};

/**
 * How big each power-up frame is authored, in world pixels before the
 * authoring scale (Phase 3C).
 *
 * A pickup sits on a rung and has to read at a glance without hiding the rung
 * it is on, so it is 20 square - a third of a platform's width. The worn
 * frames are sized to the player's own 80 x 104 canvas, because that is what
 * they are drawn against: shoes under the feet, a halo over the head, a
 * shield around the whole figure.
 */
const POWERUP_CANVAS: Readonly<Record<string, { width: number; height: number }>> = {
  pickup: { width: 20, height: 20 },
  pickup_glint: { width: 20, height: 20 },
  icon: { width: 24, height: 24 },
  // Under the feet, so as wide as the collision box and short.
  worn: { width: 28, height: 14 },
  worn_squash: { width: 28, height: 14 },
  // Around the whole climber, with room to spare: the Bubble is a shield.
  shield: { width: 56, height: 64 },
  pop_1: { width: 56, height: 64 },
  pop_2: { width: 56, height: 64 },
  // Behind the climber, and the flame below that.
  flame_1: { width: 24, height: 28 },
  flame_2: { width: 24, height: 28 },
  flame_3: { width: 24, height: 28 },
  smoke: { width: 40, height: 40 },
  // The winged platform that flies in to catch a falling climber.
  rescue_up: { width: 64, height: 32 },
  rescue_down: { width: 64, height: 32 },
};

/** The Halo is worn above the head rather than under the feet. */
const POWERUP_CANVAS_BY_ID: Readonly<
  Record<string, Readonly<Record<string, { width: number; height: number }>>>
> = {
  halo: { worn: { width: 28, height: 16 } },
  rocket: { worn: { width: 24, height: 36 } },
};

export const powerupCanvas = (
  powerup: string,
  frame: string,
): { width: number; height: number } => {
  const size =
    POWERUP_CANVAS_BY_ID[powerup]?.[frame] ?? POWERUP_CANVAS[frame] ?? { width: 20, height: 20 };
  return { width: size.width * AUTHORING_SCALE, height: size.height * AUTHORING_SCALE };
};

/**
 * One power-up frame.
 *
 * Centred, like a weapon frame: a pickup is placed from its middle by the
 * renderer, and so is everything worn.
 *
 * **The Bubble's shield keeps its real alpha.** Every other sprite may be
 * snapped solid by a `solidify` sidecar, and the shield must never be: it is
 * see-through by design, and solidifying it would hide the climber inside it.
 * Nothing here applies solidify - that is opt-in per file - but the check
 * below reports whether the art arrived translucent, so a shield that was
 * flattened before it reached the pipeline is noticed rather than shipped.
 */
export const processPowerup = async (
  file: RawFile,
  powerup: string,
  frame: string,
): Promise<Processed> => {
  const prepared = await prepare(file);
  const findings = [...prepared.findings];
  const applied = [...prepared.applied];
  const { image: art } = trimmed(file, prepared.image);

  const target = powerupCanvas(powerup, frame);
  const scale = fitScale(file, art.width, art.height, target.width, target.height, applied);
  const sized = await scaleBy(art, scale);
  const canvas = blank(target.width, target.height);
  paste(
    canvas,
    sized,
    Math.round((target.width - sized.width) / 2),
    Math.round((target.height - sized.height) / 2),
  );

  if (powerup === "bubble" && frame === "shield") {
    findings.push(seeThrough(file, canvas));
  }

  const bytes = await encodeWebp(canvas, { lossless: true });
  await verifyAlpha(file, canvas, bytes, findings, target.width, target.height);
  return done(
    file,
    [{ path: join(POWERUPS_OUT, powerup, `${frame}.webp`), bytes }],
    findings,
    applied,
    { powerup, frame, src: `${powerup}/${frame}.webp`, scale, canvas: [target.width, target.height] },
  );
};

/**
 * Whether a sprite that is meant to be see-through actually is.
 *
 * The Bubble's shield is drawn around the climber, so a fully opaque one
 * hides the one thing on screen the player is tracking. This measures the
 * share of its drawn pixels that are partly transparent and says so either
 * way - it is a property of the art, and the pipeline's job is to report it.
 */
const seeThrough = (file: RawFile, image: Rgba): Finding => {
  let drawn = 0;
  let partial = 0;
  for (let i = 3; i < image.data.length; i += 4) {
    const alpha = image.data[i] as number;
    if (alpha === 0) continue;
    drawn += 1;
    if (alpha < 255) partial += 1;
  }
  const share = drawn === 0 ? 0 : partial / drawn;
  const value = `${(share * 100).toFixed(1)}% of the shield is partly transparent`;
  if (share >= 0.5) return info(file.id, "see-through", value);
  return warn(
    file.id,
    "see-through",
    value,
    "The Bubble's shield is drawn around the climber, so an opaque one hides them. " +
      "Re-export it with real alpha, and never put a solidify sidecar on this file.",
  );
};

export const processEnemy = async (
  file: RawFile,
  enemy: string,
  frame: string,
): Promise<Processed> => {
  const prepared = await prepare(file);
  const findings = [...prepared.findings];
  const applied = [...prepared.applied];
  const { image: art } = trimmed(file, prepared.image);

  const target =
    frame === "tentacle"
      ? TENTACLE_CANVAS
      : frame === "glove"
        ? GLOVE_CANVAS
        : (ENEMY_CANVAS[enemy] as { width: number; height: number });
  const scale = fitScale(file, art.width, art.height, target.width, target.height, applied);
  const sized = await scaleBy(art, scale);
  const canvas = blank(target.width, target.height);
  // Feet on the bottom row, like the player, so an enemy stands on its
  // platform rather than floating above it.
  paste(canvas, sized, Math.round((target.width - sized.width) / 2), target.height - sized.height);

  const bytes = await encodeWebp(canvas, { lossless: true });
  await verifyAlpha(file, canvas, bytes, findings, target.width, target.height);
  return done(file, [{ path: join(ENEMIES_OUT, enemy, `${frame}.webp`), bytes }], findings, applied, {
    enemy,
    frame,
    src: `${enemy}/${frame}.webp`,
    scale,
    canvas: [target.width, target.height],
  });
};

// --- Player ------------------------------------------------------------------

export const PLAYER_CANVAS = { width: 80, height: 104 } as const;
export const PLAYER_BOX = { x0: 12, x1: 68, y0: 32, y1: 104 } as const;
export const BODY_LIMITS = { x0: 8, x1: 72 } as const;

const luminance = (r: number, g: number, b: number): number => {
  const lin = (c: number): number => {
    const v = c / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
};

const contrastAgainst = (image: Rgba, hex: string): number => {
  const [r, g, b] = hexToRgb(hex);
  const background = luminance(r, g, b);
  let total = 0;
  let n = 0;
  for (let i = 0; i < image.data.length; i += 4) {
    if ((image.data[i + 3] as number) <= 128) continue;
    const l = luminance(image.data[i] as number, image.data[i + 1] as number, image.data[i + 2] as number);
    total += (Math.max(l, background) + 0.05) / (Math.min(l, background) + 0.05);
    n += 1;
  }
  return n === 0 ? 0 : total / n;
};

/** Percentage difference between a sprite and its mirror image, over the pixels either one covers. */
export const asymmetry = (image: Rgba): number => {
  const flipped = mirror(image);
  let difference = 0;
  let pixels = 0;
  for (let i = 0; i < image.data.length; i += 4) {
    const a1 = image.data[i + 3] as number;
    const a2 = flipped.data[i + 3] as number;
    if (a1 <= 8 && a2 <= 8) continue;
    pixels += 1;
    const colour =
      (Math.abs((image.data[i] as number) - (flipped.data[i] as number)) +
        Math.abs((image.data[i + 1] as number) - (flipped.data[i + 1] as number)) +
        Math.abs((image.data[i + 2] as number) - (flipped.data[i + 2] as number))) /
      3;
    difference += Math.max(Math.abs(a1 - a2), (colour * Math.min(a1, a2)) / 255) / 255;
  }
  return pixels === 0 ? 0 : (difference / pixels) * 100;
};

const goldFraction = (image: Rgba): number => {
  const [gr, gg, gb] = hexToRgb(PLATFORM_GOLD);
  const gold = oklab(gr, gg, gb);
  let near = 0;
  let opaque = 0;
  for (let i = 0; i < image.data.length; i += 4) {
    if ((image.data[i + 3] as number) <= 128) continue;
    opaque += 1;
    const [l, a, b] = oklab(image.data[i] as number, image.data[i + 1] as number, image.data[i + 2] as number);
    if (Math.hypot(l - gold[0], a - gold[1], b - gold[2]) < 0.1) near += 1;
  }
  return opaque === 0 ? 0 : near / opaque;
};

/**
 * One character, one scale.
 *
 * Every pose is scaled by the factor that fits the NEUTRAL pose, not by one
 * that fits itself. Fitting each pose on its own is what made a character
 * change size between frames: a raised-arms pose is taller, so fitting it
 * shrank the whole figure, and the climber visibly shrank every time they
 * jumped. The cost is that a pose taller than neutral runs off the top of the
 * canvas and is clipped there; that is the deliberate trade (Phase 3A), and
 * the clipping is reported rather than silently absorbed so the owner can
 * decide per character - by lowering the arms in the art, or by a sidecar
 * scale sidecar on the neutral pose, which pulls every pose down with it.
 */
export const processPlayer = async (
  file: RawFile,
  character: string,
  pose: PlayerPose,
  neutralScale?: number,
): Promise<Processed> => {
  const prepared = await prepare(file);
  const findings = [...prepared.findings];
  const applied = [...prepared.applied];
  const { image: art } = trimmed(file, prepared.image);

  const ownScale = fitScale(file, art.width, art.height, PLAYER_CANVAS.width, PLAYER_CANVAS.height, applied);
  const scale = neutralScale ?? ownScale;
  if (neutralScale !== undefined && neutralScale !== ownScale) {
    applied.push(`scaled with the neutral pose, ${neutralScale.toFixed(4)} rather than ${ownScale.toFixed(4)}`);
  }
  const sized = await scaleBy(art, scale);
  const canvas = blank(PLAYER_CANVAS.width, PLAYER_CANVAS.height);
  // The lowest opaque row lands exactly on the canvas's bottom row: the soles.
  const offsetX = Math.round((PLAYER_CANVAS.width - sized.width) / 2);
  const offsetY = PLAYER_CANVAS.height - sized.height;
  const clipped = paste(canvas, sized, offsetX, offsetY);

  const over = {
    top: Math.max(0, -offsetY),
    left: Math.max(0, -offsetX),
    right: Math.max(0, offsetX + sized.width - PLAYER_CANVAS.width),
  };
  if (clipped > 0) {
    const where = [
      over.top > 0 ? `${over.top} px off the top` : "",
      over.left > 0 || over.right > 0 ? `${Math.max(over.left, over.right)} px off the side` : "",
    ]
      .filter(Boolean)
      .join(" and ");
    findings.push(
      warn(
        file.id,
        "pose overhang",
        `${where}, ${clipped} pixels lost at the character's scale`,
        "Every pose shares the neutral pose's scale, so a taller pose overhangs. Lower the arms in the art, or set a sidecar scale on neutral to pull every pose down.",
      ),
    );
  } else if (neutralScale !== undefined) {
    findings.push(pass(file.id, "pose overhang", `fits at the character's scale, ${sized.width}x${sized.height}`));
  }

  // Body mass: the solid part of the figure, ignoring soft edges.
  let minX: number = PLAYER_CANVAS.width;
  let maxX = -1;
  let minY: number = PLAYER_CANVAS.height;
  let maxY = -1;
  let inBox = 0;
  let solid = 0;
  for (let y = 0; y < canvas.height; y += 1) {
    for (let x = 0; x < canvas.width; x += 1) {
      if ((canvas.data[(y * canvas.width + x) * 4 + 3] as number) <= 128) continue;
      solid += 1;
      if (x >= PLAYER_BOX.x0 && x < PLAYER_BOX.x1 && y >= PLAYER_BOX.y0 && y < PLAYER_BOX.y1) inBox += 1;
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
  }
  const body = { x0: minX, x1: maxX + 1, y0: minY, y1: maxY + 1, insideBox: solid === 0 ? 0 : inBox / solid };
  const bodyValue = `body x ${body.x0}-${body.x1}, y ${body.y0}-${body.y1}; ${(body.insideBox * 100).toFixed(0)}% inside the collision box`;
  if (body.x0 < BODY_LIMITS.x0 || body.x1 > BODY_LIMITS.x1) {
    findings.push(warn(file.id, "player body", bodyValue, "Arms or props reach past x 8-72 and crowd the sprite edge. Bring them in, or accept it."));
  } else {
    findings.push(pass(file.id, "player body", bodyValue));
  }

  const mismatch = asymmetry(canvas);
  if (mismatch > 15) {
    findings.push(warn(file.id, "player symmetry", `${mismatch.toFixed(1)}% mismatch with its mirror`, "Direction is shown by mirroring, so a lopsided figure visibly flips. Consider a more symmetric pose."));
  } else {
    findings.push(pass(file.id, "player symmetry", `${mismatch.toFixed(1)}% mismatch with its mirror`));
  }

  for (const background of [DARKEST_BACKGROUND, BRIGHTEST_BACKGROUND]) {
    const ratio = contrastAgainst(canvas, background);
    if (ratio < 3) {
      findings.push(warn(file.id, "player contrast", `${ratio.toFixed(2)}:1 against ${background}`, "The character will be hard to pick out in that band. Add a lighter or darker rim."));
    } else {
      findings.push(pass(file.id, "player contrast", `${ratio.toFixed(2)}:1 against ${background}`));
    }
  }

  const gold = goldFraction(canvas);
  if (gold > 0.25) {
    findings.push(warn(file.id, "player gold", `${(gold * 100).toFixed(0)}% of the figure is close to ${PLATFORM_GOLD}`, "A gold character merges with the platform edges. Shift the palette."));
  } else {
    findings.push(pass(file.id, "player gold", `${(gold * 100).toFixed(0)}% close to ${PLATFORM_GOLD}`));
  }

  const bytes = await encodeWebp(canvas, { lossless: true });
  await verifyAlpha(file, canvas, bytes, findings, PLAYER_CANVAS.width, PLAYER_CANVAS.height);
  // The master is the trimmed source at its own resolution, never the game sprite scaled up.
  const master = await encodePng(art);
  return done(
    file,
    [
      { path: join(PLAYER_OUT, character, `${pose}.webp`), bytes },
      { path: join(PLAYER_MASTER, character, `${pose}.png`), bytes: master },
    ],
    findings,
    applied,
    {
      character,
      pose,
      src: `${character}/${pose}.webp`,
      master: `assets/player/master/${character}/${pose}.png`,
      scale,
      // The scale this pose would have taken on its own, for the report.
      ownScale,
      clipped,
      body,
      mismatch,
      gold,
      masterSize: [art.width, art.height],
    },
  );
};

// --- Crown -------------------------------------------------------------------

export const processCrown = async (file: RawFile): Promise<Processed> => {
  const prepared = await prepare(file);
  const findings = [...prepared.findings];
  const applied = [...prepared.applied];
  const { image } = trimmed(file, prepared.image);
  const scale = fitScale(file, image.width, image.height, 192, 192, applied);
  const sized = await scaleBy(image, scale);
  const canvas = blank(192, 192);
  paste(canvas, sized, Math.round((192 - sized.width) / 2), Math.round((192 - sized.height) / 2));
  const bytes = await encodeWebp(canvas, { lossless: true });
  await verifyAlpha(file, canvas, bytes, findings, 192, 192);
  return done(file, [{ path: join(UI_OUT, "crown.webp"), bytes }], findings, applied, { src: "ui/crown.webp", scale });
};
