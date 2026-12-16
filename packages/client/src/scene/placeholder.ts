/**
 * The placeholder renderer (amendment 2 section 0.1).
 *
 * Art does not exist yet, so this generates the same layer structure
 * procedurally from a band's base and accent colours. It satisfies the same
 * manifest contract as real artwork, which is the point: when the art arrives
 * it replaces these bitmaps and nothing else changes.
 *
 * Every tile it produces is seamless by construction. Content is windowed to
 * zero alpha at the top and bottom edges, so the first and last rows of a tile
 * are always the flat background; full-height elements such as the framing
 * columns are vertically uniform and so tile trivially.
 */
import { WORLD_W } from "@cosmic-jump/core";
import { shade, withAlpha } from "../theme.js";
import type { BandManifest, LayerId, LayerSpec } from "./manifest.js";

/** Deterministic, so a band looks the same on every reload and in every test. */
const makeRandom = (seed: number) => {
  let state = (seed * 2654435761) >>> 0 || 1;
  return (): number => {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state / 4294967296;
  };
};

/** Fades content out at both tile edges so the loop point cannot be seen. */
const edgeFade = (y: number, height: number): number => {
  const edge = Math.max(8, height * 0.12);
  if (y < edge) return y / edge;
  if (y > height - edge) return (height - y) / edge;
  return 1;
};

/**
 * Punches the alpha out at both tile edges. This is what makes a tile seamless
 * by construction rather than by care: whatever was drawn, the first and last
 * rows end up fully transparent, so they match.
 *
 * It is also the rule the commissioning brief gives the artist - nothing
 * critical at the very top or bottom of a tile - enforced rather than asked for.
 */
const fadeEdges = (ctx: CanvasRenderingContext2D, height: number): void => {
  const depth = Math.max(10, height * 0.12);
  ctx.save();
  ctx.globalCompositeOperation = "destination-out";

  const top = ctx.createLinearGradient(0, 0, 0, depth);
  top.addColorStop(0, "rgba(0,0,0,1)");
  top.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = top;
  ctx.fillRect(0, 0, WORLD_W, depth);

  const bottom = ctx.createLinearGradient(0, height - depth, 0, height);
  bottom.addColorStop(0, "rgba(0,0,0,0)");
  bottom.addColorStop(1, "rgba(0,0,0,1)");
  ctx.fillStyle = bottom;
  ctx.fillRect(0, height - depth, WORLD_W, depth);
  ctx.restore();
};

const canvasOf = (height: number): HTMLCanvasElement => {
  const canvas = document.createElement("canvas");
  canvas.width = WORLD_W;
  canvas.height = Math.max(1, Math.round(height));
  return canvas;
};

const drawSky = (manifest: BandManifest, height: number): HTMLCanvasElement => {
  const canvas = canvasOf(height);
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;
  const gradient = ctx.createLinearGradient(0, 0, 0, canvas.height);
  gradient.addColorStop(0, shade(manifest.fallbackBase, 0.22));
  gradient.addColorStop(0.55, shade(manifest.fallbackBase, 0.04));
  gradient.addColorStop(1, shade(manifest.fallbackBase, -0.12));
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  return canvas;
};

/** A ridge line: distant, low contrast, and nowhere near the tile edges. */
const drawFar = (manifest: BandManifest, height: number, random: () => number): HTMLCanvasElement => {
  const canvas = canvasOf(height);
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;
  const base = shade(manifest.fallbackBase, -0.2);

  for (let pass = 0; pass < 2; pass += 1) {
    const baseline = canvas.height * (pass === 0 ? 0.52 : 0.68);
    const peak = 60 - pass * 22;
    ctx.globalAlpha = (pass === 0 ? 0.55 : 0.8) * edgeFade(baseline, canvas.height);
    ctx.fillStyle = pass === 0 ? shade(base, 0.1) : base;
    ctx.beginPath();
    ctx.moveTo(0, canvas.height);
    let x = 0;
    let y = baseline;
    ctx.lineTo(0, y);
    while (x < WORLD_W) {
      const step = 28 + random() * 44;
      x += step;
      y = baseline - random() * peak;
      ctx.lineTo(Math.min(x, WORLD_W), y);
    }
    ctx.lineTo(WORLD_W, canvas.height);
    ctx.closePath();
    ctx.fill();
  }
  ctx.globalAlpha = 1;
  fadeEdges(ctx, canvas.height);
  return canvas;
};

/** The band's main scene: blocky silhouettes, windowed away from the seam. */
const drawMid = (manifest: BandManifest, height: number, random: () => number): HTMLCanvasElement => {
  const canvas = canvasOf(height);
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;

  for (let i = 0; i < 16; i += 1) {
    const w = 18 + random() * 54;
    const h = 40 + random() * 130;
    const x = random() * (WORLD_W - w);
    const y = random() * (canvas.height - h);
    ctx.globalAlpha = 0.5 * edgeFade(y + h / 2, canvas.height);
    ctx.fillStyle = shade(manifest.fallbackBase, -0.34 + random() * 0.12);
    ctx.fillRect(x, y, w, h);
    // A rim of accent, so the silhouette reads as lit from one side.
    ctx.fillStyle = withAlpha(manifest.accent, 0.1);
    ctx.fillRect(x, y, 2, h);
  }
  ctx.globalAlpha = 1;
  fadeEdges(ctx, canvas.height);
  return canvas;
};

/** Close vegetation and rock: larger, darker, more contrast. */
const drawNear = (manifest: BandManifest, height: number, random: () => number): HTMLCanvasElement => {
  const canvas = canvasOf(height);
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;

  for (let i = 0; i < 10; i += 1) {
    const radius = 24 + random() * 44;
    const x = random() * WORLD_W;
    const y = random() * canvas.height;
    ctx.globalAlpha = 0.6 * edgeFade(y, canvas.height);
    ctx.fillStyle = shade(manifest.fallbackBase, -0.5);
    ctx.beginPath();
    ctx.ellipse(x, y, radius, radius * 0.55, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
  fadeEdges(ctx, canvas.height);
  return canvas;
};

/**
 * Framing columns and close foliage. The columns are the reason this layer
 * exists and are capped at 26 world px per side by section 3; they are drawn
 * uniformly down the tile so they cannot show a seam.
 */
export const COLUMN_WIDTH = 26;

const drawFore = (manifest: BandManifest, height: number, random: () => number): HTMLCanvasElement => {
  const canvas = canvasOf(height);
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;

  // Foliage first, then faded at the tile edges, because it is the only part
  // of this layer that could show a seam.
  for (let i = 0; i < 6; i += 1) {
    const side = random() < 0.5 ? 0 : 1;
    const x = side === 0 ? random() * 46 : WORLD_W - random() * 46;
    const y = random() * canvas.height;
    const radius = 16 + random() * 26;
    ctx.globalAlpha = 0.75;
    ctx.fillStyle = shade(manifest.fallbackBase, -0.7);
    ctx.beginPath();
    ctx.ellipse(x, y, radius, radius * 0.7, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
  fadeEdges(ctx, canvas.height);

  // The columns run the full height at constant width and opacity, so they
  // tile trivially and must not be faded: a column that dissolved every tile
  // would be a seam of its own.
  const column = ctx.createLinearGradient(0, 0, COLUMN_WIDTH, 0);
  column.addColorStop(0, withAlpha(shade(manifest.fallbackBase, -0.62), 1));
  column.addColorStop(1, withAlpha(shade(manifest.fallbackBase, -0.62), 0.45));
  ctx.fillStyle = column;
  ctx.fillRect(0, 0, COLUMN_WIDTH, canvas.height);

  ctx.save();
  ctx.translate(WORLD_W, 0);
  ctx.scale(-1, 1);
  ctx.fillStyle = column;
  ctx.fillRect(0, 0, COLUMN_WIDTH, canvas.height);
  ctx.restore();

  return canvas;
};

const DRAWERS: Record<LayerId, (m: BandManifest, h: number, r: () => number) => HTMLCanvasElement> = {
  sky: (m, h) => drawSky(m, h),
  far: drawFar,
  mid: drawMid,
  near: drawNear,
  fore: drawFore,
};

/** Builds a stand-in bitmap for one layer of one band. */
export const placeholderLayer = (
  manifest: BandManifest,
  layer: LayerSpec,
  worldTileHeight: number,
): HTMLCanvasElement => {
  const random = makeRandom(manifest.band * 977 + layer.id.charCodeAt(0));
  return DRAWERS[layer.id](manifest, worldTileHeight, random);
};

/** A stand-in landmark, so props can be exercised before any art exists. */
export const placeholderProp = (manifest: BandManifest, index: number): HTMLCanvasElement => {
  const canvas = document.createElement("canvas");
  canvas.width = 72;
  canvas.height = 96;
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;
  ctx.fillStyle = shade(manifest.fallbackBase, -0.72);
  ctx.fillRect(18, 30, 36, 66);
  ctx.beginPath();
  ctx.moveTo(6, 32);
  ctx.lineTo(36, 4 + index * 4);
  ctx.lineTo(66, 32);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = withAlpha(manifest.accent, 0.85);
  ctx.fillRect(30, 52, 12, 14);
  return canvas;
};
