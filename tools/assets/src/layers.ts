/**
 * Band layers: sky, far, mid, near and fore (amendment 3 sections 4.1-4.3).
 */
import { join } from "node:path";
import { BAND_TABLE, hexToRgb } from "./bands.js";
import { AUTHORING_SCALE, LAYER_DEFAULTS } from "../../../packages/client/src/scene/manifest.js";
import { PX_PER_METRE, WORLD_H } from "@cosmic-jump/core";
import {
  type Ledge,
  channelIsClear,
  checkDensity,
  checkMargins,
  checkSeam,
  checkStraightAlpha,
  describeRows,
  eraseMargins,
  findLedges,
} from "./checks.js";
import type { Layer, RawFile } from "./discover.js";
import { FileFailure, type Finding, fail, pass, warn } from "./findings.js";
import {
  type Rgba,
  blank,
  crop,
  decode,
  encodeWebp,
  hasAlphaChannel,
  mirror,
  opaqueBounds,
  paste,
  resize,
  wrapBlendVertical,
} from "./image.js";
import { type Overlay, type Processed, overlayName } from "./output.js";
import { SCENE, sceneFolder } from "./paths.js";
import { prepare } from "./prepare.js";

export const LAYER_SIZE: Record<Layer, { width: number; height: number; quality: number }> = {
  sky: { width: 720, height: 1280, quality: 80 },
  far: { width: 720, height: 1280, quality: 80 },
  mid: { width: 720, height: 1024, quality: 90 },
  near: { width: 720, height: 768, quality: 90 },
  fore: { width: 720, height: 1024, quality: 90 },
};

export const TILE_MARGIN = 96;
/** Fore margins are 15% of the tile, top and bottom. */
export const FORE_MARGIN = Math.round(1024 * 0.15);
/**
 * How much of each side the framing column may take, in the 720 px tile.
 *
 * Amendment 2 section 5 set this at 52 px, chosen before any fore art
 * existed. Every delivered strip paints a column wider than that - 56 px at
 * the narrowest, 90 px at the widest - so a 52 px window cut all ten of them
 * off down a dead straight vertical line, which reads as the art ending
 * rather than as a frame. 90 px is the width at which the widest column is
 * whole; the narrower ones simply leave transparent space beside themselves.
 *
 * This widens the two columns to 45 world px each and narrows the clear
 * centre channel to 540 px of the tile, 270 world px. The channel is still
 * clear - nothing is drawn in it - but it is below the 616 px amendment 2
 * section 5 asks for, so that clause needs rewriting to match.
 */
export const FORE_COLUMN = 90;

export interface LayerContext {
  readonly fixMargins: boolean;
}

const neverUpscale = (file: RawFile, image: Rgba, width: number, height: number): void => {
  if (image.width < width || image.height < height) {
    throw new FileFailure(
      fail(
        file.id,
        "source too small",
        `${image.width}x${image.height}, needs at least ${width}x${height}`,
        "Supply a larger source. The pipeline never upscales: enlarged art looks soft next to art that was not.",
      ),
    );
  }
};

/**
 * Section 4.3: the chosen window at the left edge, its mirror image at the
 * right, and nothing in between. The mirror is exact here, before encoding;
 * lossy WebP is not symmetric, so the encoded file is only very nearly so.
 */
export const composeFore = (strip: Rgba, columnX: number, height = LAYER_SIZE.fore.height): Rgba => {
  const { width } = LAYER_SIZE.fore;
  const column = crop(strip, { x: columnX, y: 0, width: FORE_COLUMN, height });
  const image = blank(width, height);
  paste(image, column, 0, 0);
  paste(image, mirror(column), width - FORE_COLUMN, 0);
  return image;
};

/** How much of the column is folded back over itself to close the loop. */
export const FORE_OVERLAP_SHARE = 0.25;

/**
 * Trims the column to its content and folds it into a tile that loops.
 *
 * A framing column is read as one continuous thing running up the side of the
 * screen, so dead space at the ends of its tile does not read as a quiet
 * passage - it reads as the column stopping and starting again. This drops
 * that dead space and closes the loop by blending, which is what lets the
 * column run without a break.
 */
export const continuousColumn = (column: Rgba): { image: Rgba; trimmed: number; overlap: number } => {
  const bounds = opaqueBounds(column, 8);
  if (bounds === null) return { image: column, trimmed: 0, overlap: 0 };
  const content = crop(column, { x: 0, y: bounds.y, width: column.width, height: bounds.height });
  const overlap = Math.min(Math.floor(content.height / 2) - 1, Math.round(content.height * FORE_OVERLAP_SHARE));
  if (overlap <= 0) return { image: content, trimmed: column.height - content.height, overlap: 0 };
  return {
    image: wrapBlendVertical(content, overlap),
    trimmed: column.height - content.height,
    overlap,
  };
};

/** Red where a margin holds opaque pixels, transparent elsewhere. */
const marginOverlay = (width: number, height: number, mask: Uint8Array): Rgba => {
  const out = blank(width, height);
  for (let i = 0; i < mask.length; i += 1) {
    if (!mask[i]) continue;
    out.data[i * 4] = 255;
    out.data[i * 4 + 1] = 32;
    out.data[i * 4 + 2] = 32;
    out.data[i * 4 + 3] = 230;
  }
  return out;
};

/** Checks every encoded layer shares: exact size, straight alpha, and the seam. */
const verifyEncoded = async (
  file: RawFile,
  layer: Layer,
  intended: Rgba,
  bytes: Buffer,
  findings: Finding[],
  expectedHeight?: number,
): Promise<void> => {
  const { width } = LAYER_SIZE[layer];
  const height = expectedHeight ?? LAYER_SIZE[layer].height;
  const decoded = await decode(bytes);
  if (decoded.width !== width || decoded.height !== height) {
    findings.push(fail(file.id, "output dimensions", `${decoded.width}x${decoded.height}, expected ${width}x${height}`, "A pipeline bug: report it."));
  } else {
    findings.push(pass(file.id, "output dimensions", `${width}x${height}`));
  }

  if (layer !== "sky") {
    const alpha = checkStraightAlpha(intended, decoded);
    if (!alpha.straight) {
      findings.push(fail(file.id, "straight alpha", `colour ratio ${alpha.ratio.toFixed(2)} over ${alpha.samples} pixels`, "The export premultiplied alpha. A pipeline bug: report it."));
    } else {
      findings.push(pass(file.id, "straight alpha", `ratio ${alpha.ratio.toFixed(2)} over ${alpha.samples} pixels`));
    }
  }

  if (layer !== "sky") {
    const seam = checkSeam(decoded);
    if (!seam.seamless) {
      findings.push(fail(file.id, "tile seam", seam.reason, "The tile does not loop. Keep the margins clear, or repaint the join."));
    } else {
      findings.push(pass(file.id, "tile seam", seam.reason));
    }
  }
};

export const processLayer = async (file: RawFile, layer: Layer, band: number, ctx: LayerContext): Promise<Processed> => {
  const findings: Finding[] = [];
  const applied: string[] = [];
  const overlays: Overlay[] = [];
  const { width, height, quality } = LAYER_SIZE[layer];
  const outPath = join(SCENE, sceneFolder(band), `${layer}.webp`);
  const src = `${sceneFolder(band)}/${layer}.webp`;
  // The height the tile ends up at. Only fore moves off the table value: its
  // tile is trimmed to its content so the column runs without a gap.
  let tileHeight = height;
  let wrapped = false;
  const meta: Record<string, unknown> = { band, layer, src, width, height };

  // --- sky: no key, flattened, opaque. ---
  if (layer === "sky") {
    const source = await decode(file.path);
    neverUpscale(file, source, width, height);
    const [br, bg, bb] = hexToRgb((BAND_TABLE[band] as { base: string }).base);
    const flat = { width: source.width, height: source.height, data: new Uint8Array(source.data) };
    for (let i = 0; i < flat.data.length; i += 4) {
      const a = (flat.data[i + 3] as number) / 255;
      flat.data[i] = Math.round((flat.data[i] as number) * a + br * (1 - a));
      flat.data[i + 1] = Math.round((flat.data[i + 1] as number) * a + bg * (1 - a));
      flat.data[i + 2] = Math.round((flat.data[i + 2] as number) * a + bb * (1 - a));
      flat.data[i + 3] = 255;
    }
    if (source.hadAlpha) applied.push("alpha flattened against the band's base colour");
    const sized = await resize(flat, width, height, "cover");
    const bytes = await encodeWebp(sized, { quality, opaque: true });
    if (await hasAlphaChannel(bytes)) {
      findings.push(fail(file.id, "sky has no alpha", "output carries an alpha channel", "A pipeline bug: report it."));
    } else {
      findings.push(pass(file.id, "sky has no alpha", "opaque"));
    }
    await verifyEncoded(file, layer, sized, bytes, findings);
    return { id: file.id, asset: file.asset, outputs: [{ path: outPath, bytes }], overlays, findings, applied, meta };
  }

  const prepared = await prepare(file);
  findings.push(...prepared.findings);
  applied.push(...prepared.applied);

  let image: Rgba;
  let margin: number;

  if (layer === "fore") {
    // A single tall strip: scale to 1024 high, take the densest FORE_COLUMN
    // pixels of it, mirror that.
    const strip = prepared.image;
    if (strip.height < height) {
      throw new FileFailure(fail(file.id, "source too small", `strip is ${strip.height} px tall, needs ${height}`, "Supply a taller strip. The pipeline never upscales."));
    }
    const scaledWidth = Math.round((strip.width * height) / strip.height);
    if (scaledWidth < FORE_COLUMN) {
      throw new FileFailure(fail(file.id, "source too small", `strip is ${scaledWidth} px wide at 1024 tall, needs ${FORE_COLUMN}`, "Supply a wider strip."));
    }
    const scaled = await resize(strip, scaledWidth, height);

    let columnX: number;
    if (file.sidecar.columnX !== undefined) {
      columnX = Math.max(0, Math.min(scaled.width - FORE_COLUMN, Math.round(file.sidecar.columnX)));
      applied.push(`sidecar: column taken from x ${columnX}`);
    } else if (file.sidecar.column === "left" || file.sidecar.column === "right") {
      columnX = file.sidecar.column === "left" ? 0 : scaled.width - FORE_COLUMN;
      applied.push(`sidecar: ${file.sidecar.column}-most column`);
    } else {
      const sums = new Float64Array(scaled.width);
      for (let y = 0; y < scaled.height; y += 1) {
        for (let x = 0; x < scaled.width; x += 1) sums[x] = (sums[x] as number) + (scaled.data[(y * scaled.width + x) * 4 + 3] as number);
      }
      let best = -1;
      columnX = 0;
      let running = 0;
      for (let x = 0; x < scaled.width; x += 1) {
        running += sums[x] as number;
        if (x >= FORE_COLUMN) running -= sums[x - FORE_COLUMN] as number;
        if (x >= FORE_COLUMN - 1 && running > best) {
          best = running;
          columnX = x - FORE_COLUMN + 1;
        }
      }
    }
    meta.columnX = columnX;

    // The column runs up the edge of the screen without a break, so its tile
    // is trimmed to its content and folded into itself rather than being left
    // with clear margins. The seam check below is what proves the loop.
    const column = crop(scaled, { x: columnX, y: 0, width: FORE_COLUMN, height });
    const continuous = continuousColumn(column);
    tileHeight = continuous.image.height;
    image = blank(width, tileHeight);
    paste(image, continuous.image, 0, 0);
    paste(image, mirror(continuous.image), width - FORE_COLUMN, 0);
    wrapped = true;
    meta.overlap = continuous.overlap;
    meta.trimmed = continuous.trimmed;
    applied.push(
      `trimmed ${continuous.trimmed} px of empty ends and folded ${continuous.overlap} px back over itself, ` +
        `so the column repeats every ${tileHeight} px with no gap`,
    );

    const intrusions = channelIsClear(image, FORE_COLUMN, width - FORE_COLUMN);
    if (intrusions > 0) {
      findings.push(fail(file.id, "fore centre channel", `${intrusions} pixels drawn in x ${FORE_COLUMN}-${width - FORE_COLUMN}`, "A pipeline bug: report it."));
    } else {
      findings.push(pass(file.id, "fore centre channel", `x ${FORE_COLUMN}-${width - FORE_COLUMN} fully transparent`));
    }
    margin = FORE_MARGIN;
  } else {
    neverUpscale(file, prepared.image, width, height);
    image = await resize(prepared.image, width, height, "cover");
    margin = TILE_MARGIN;
  }

  // --- Margins: reported, never erased unless asked. ---
  // A clear margin at each end is one way to hide the loop; folding the tile
  // into itself is the other, and this tile has been folded. Asking it to also
  // keep its ends empty would be asking for the gap back.
  const margins = wrapped ? null : checkMargins(image, margin);
  const opaqueInMargins = margins ? margins.top + margins.bottom : 0;
  const fix = file.sidecar.fixMargins === true || ctx.fixMargins;
  if (margins && opaqueInMargins > 0) {
    const name = overlayName(file.id, "margins");
    overlays.push({ name, image: marginOverlay(width, tileHeight, margins.mask) });
    meta.marginOverlay = name;
    if (fix) {
      const erased = eraseMargins(image, margin);
      applied.push(
        `${file.sidecar.fixMargins ? "sidecar" : "--fix-margins"}: erased ${erased} pixels from the ${margin} px margins (rows ${describeRows(margins.rows)})`,
      );
      findings.push(pass(file.id, "margins", `erased ${erased} px on request`));
    } else {
      findings.push(
        warn(
          file.id,
          "margins",
          `${opaqueInMargins} opaque pixels in the ${margin} px margins (top ${margins.top}, bottom ${margins.bottom}); rows ${describeRows(margins.rows)}`,
          "The loop point can land anywhere on screen, so anything in the margins can be cut in half. " +
            "Repaint, or opt in to erasing them - but check the overlay first, because erasing clips whatever is there.",
          "fixMargins",
        ),
      );
    }
  } else if (wrapped) {
    findings.push(pass(file.id, "margins", "not required: the tile is folded into itself"));
  } else {
    findings.push(pass(file.id, "margins", `top and bottom ${margin} px clear`));
  }
  meta.margin = margin;

  // --- Density: how evenly the content is spread down the repeat. ---
  const density = checkDensity(image, wrapped ? 0 : margin);
  // Beyond the unavoidable margin pair, this much of the tile may be empty
  // before the layer starts to read as pulsing rather than scrolling.
  const allowance = Math.round(tileHeight * 0.15);
  const budget = density.unavoidable + allowance;
  const worldGap = Math.round(density.gap / AUTHORING_SCALE);
  const repeatMetres = tileHeight / AUTHORING_SCALE / LAYER_DEFAULTS[layer].parallax / PX_PER_METRE;
  meta.density = { gap: density.gap, gapStart: density.gapStart, mean: density.mean, budget };
  if (density.gap > budget) {
    findings.push(
      warn(
        file.id,
        "tile density",
        `${density.gap} px of the ${height} px tile is empty in one run, from row ${density.gapStart} ` +
          `(budget ${budget} px: a ${margin} px clear margin at each end plus ${allowance} px)`,
        `That run is ${worldGap} px of the ${WORLD_H} px screen, and it comes round every ` +
          `${repeatMetres.toFixed(0)} m of climb, so the layer empties out and refills rather than scrolling past. ` +
          `Spread the content down the whole tile and keep the gaps small and frequent, rather than ` +
          `painting one scene with empty space above and below it.`,
      ),
    );
  } else {
    findings.push(pass(file.id, "tile density", `longest empty run ${density.gap} px of ${tileHeight} (budget ${budget})`));
  }

  // --- Ledges: far, mid and near only. ---
  if (layer !== "fore") {
    const ledges: Ledge[] = findLedges(image);
    meta.ledges = ledges;
    for (const ledge of ledges.slice(0, 12)) {
      findings.push(
        warn(
          file.id,
          "background ledge",
          `flat edge ${ledge.x1 - ledge.x0 + 1} px long at y ${ledge.y}, x ${ledge.x0}-${ledge.x1}`,
          "A horizontal edge in the background reads as something to land on. Break it up, soften it, or accept it if it is clearly scenery.",
        ),
      );
    }
    if (ledges.length > 12) {
      findings.push(warn(file.id, "background ledge", `${ledges.length - 12} further candidates`, "See the overlay in the report."));
    }
    if (ledges.length === 0) findings.push(pass(file.id, "background ledge", "no flat edges found"));
  }

  meta.height = tileHeight;
  const bytes = await encodeWebp(image, { quality });
  await verifyEncoded(file, layer, image, bytes, findings, tileHeight);
  return { id: file.id, asset: file.asset, outputs: [{ path: outPath, bytes }], overlays, findings, applied, meta };
};
