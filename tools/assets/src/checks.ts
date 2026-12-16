/**
 * Checks (amendment 3 sections 4.2, 5 and 7). Pure functions over RGBA, so
 * `assets:build` and `assets:check` run exactly the same code, the second one
 * on output it reads back from disk.
 */
import { seamReport, type SeamReport } from "../../../packages/client/src/scene/seam.js";
import type { Rgba } from "./image.js";

export const OPAQUE = 8;

// --- Margins -----------------------------------------------------------------

export interface MarginReport {
  readonly top: number;
  readonly bottom: number;
  /** Row ranges with opaque pixels, inclusive, for the report. */
  readonly rows: Array<[number, number]>;
  /** One byte per pixel, 1 where an opaque pixel sits in a margin. */
  readonly mask: Uint8Array;
}

const toRanges = (rows: number[]): Array<[number, number]> => {
  const ranges: Array<[number, number]> = [];
  for (const row of rows) {
    const last = ranges[ranges.length - 1];
    if (last && row === last[1] + 1) last[1] = row;
    else ranges.push([row, row]);
  }
  return ranges;
};

/** The top and bottom `margin` rows must be fully transparent for a tile to loop cleanly. */
export const checkMargins = (image: Rgba, margin: number): MarginReport => {
  const { width, height, data } = image;
  const mask = new Uint8Array(width * height);
  let top = 0;
  let bottom = 0;
  const affected: number[] = [];
  for (let y = 0; y < height; y += 1) {
    const inTop = y < margin;
    const inBottom = y >= height - margin;
    if (!inTop && !inBottom) continue;
    let rowHit = false;
    for (let x = 0; x < width; x += 1) {
      if ((data[(y * width + x) * 4 + 3] as number) <= OPAQUE) continue;
      mask[y * width + x] = 1;
      rowHit = true;
      if (inTop) top += 1;
      else bottom += 1;
    }
    if (rowHit) affected.push(y);
  }
  return { top, bottom, rows: toRanges(affected), mask };
};

/** Opt-in only (sidecar `fixMargins` or `--fix-margins`). Clears the margins; returns pixels erased. */
export const eraseMargins = (image: Rgba, margin: number): number => {
  const { width, height, data } = image;
  let erased = 0;
  for (let y = 0; y < height; y += 1) {
    if (y >= margin && y < height - margin) continue;
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4;
      if ((data[i + 3] as number) > 0) erased += 1;
      data[i] = 0;
      data[i + 1] = 0;
      data[i + 2] = 0;
      data[i + 3] = 0;
    }
  }
  return erased;
};

export const describeRows = (rows: Array<[number, number]>, limit = 6): string => {
  const shown = rows.slice(0, limit).map(([a, b]) => (a === b ? `${a}` : `${a}-${b}`));
  return rows.length > limit ? `${shown.join(", ")} and ${rows.length - limit} more` : shown.join(", ");
};

// --- Tile density ------------------------------------------------------------

export interface DensityReport {
  /** Mean alpha-weighted coverage per row, 0 to 1. */
  readonly mean: number;
  /** Longest run of near-empty rows, measured around the loop. */
  readonly gap: number;
  /** Where that run starts, in rows from the top of the tile. */
  readonly gapStart: number;
  /** The gap a layer cannot avoid: the clear margin at each end, joined by the loop. */
  readonly unavoidable: number;
}

/** Rows below this share of the tile's mean coverage count as empty. */
export const EMPTY_SHARE = 0.25;

/**
 * How evenly a tiling layer's content is spread down its tile.
 *
 * A tile repeats for ever, so its content and its gaps repeat too. Content
 * painted as a single picture - a horizon with sky above and ground below -
 * leaves one long empty run, and that run scrolls through the viewport as a
 * stretch of nothing every time the tile comes round. Four layers each with
 * their own long gap drift in and out of phase, and the backdrop pulses
 * between crowded and bare. That reads as the scene coming apart, which is
 * exactly what a seamless loop is supposed to prevent.
 *
 * The run is measured around the loop, because the clear margin at the bottom
 * of the tile is joined to the clear margin at the top every time it repeats.
 */
export const checkDensity = (image: Rgba, margin: number): DensityReport => {
  const { width, height, data } = image;
  const rows = new Float64Array(height);
  let total = 0;
  for (let y = 0; y < height; y += 1) {
    let covered = 0;
    for (let x = 0; x < width; x += 1) {
      const alpha = data[(y * width + x) * 4 + 3] as number;
      if (alpha > OPAQUE) covered += alpha / 255;
    }
    rows[y] = covered / width;
    total += rows[y] as number;
  }
  const mean = total / height;
  const floor = mean * EMPTY_SHARE;

  // Walk twice round the tile so a run spanning the loop point is counted whole.
  let gap = 0;
  let gapStart = 0;
  let run = 0;
  for (let i = 0; i < height * 2; i += 1) {
    if ((rows[i % height] as number) < floor) {
      run += 1;
      if (run > gap) {
        gap = Math.min(run, height);
        gapStart = (i - run + 1 + height) % height;
      }
    } else {
      run = 0;
    }
  }
  return { mean, gap, gapStart, unavoidable: margin * 2 };
};

// --- Background ledges -------------------------------------------------------

export interface Ledge {
  readonly y: number;
  readonly x0: number;
  readonly x1: number;
}

/** A Sobel response above this is an edge: roughly a 100-level alpha step across two rows. */
export const LEDGE_GRADIENT = 400;
export const LEDGE_MIN_LENGTH = 80;
export const LEDGE_MAX_VARIATION = 4;

/**
 * Section 5. A decorative horizontal edge in the background - transparent above,
 * opaque below - reads as something to land on, and is the art defect most
 * likely to get a player killed. Heuristic, warnings only.
 *
 * A column counts toward a run when it has a strong edge somewhere inside a
 * window five rows tall; a run of such columns longer than 80 px is therefore
 * an edge that varies by no more than four rows along its whole length.
 */
export const findLedges = (image: Rgba): Ledge[] => {
  const { width, height, data } = image;
  const alpha = (x: number, y: number): number =>
    x < 0 || y < 0 || x >= width || y >= height ? 0 : (data[(y * width + x) * 4 + 3] as number);

  // Prefix sums of edge hits down each column.
  const window = LEDGE_MAX_VARIATION + 1;
  const prefix = new Uint16Array((height + 1) * width);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const below = alpha(x - 1, y + 1) + 2 * alpha(x, y + 1) + alpha(x + 1, y + 1);
      const above = alpha(x - 1, y - 1) + 2 * alpha(x, y - 1) + alpha(x + 1, y - 1);
      const hit = below - above > LEDGE_GRADIENT ? 1 : 0;
      prefix[(y + 1) * width + x] = (prefix[y * width + x] as number) + hit;
    }
  }

  const candidates: Ledge[] = [];
  for (let y = 0; y + window <= height; y += 1) {
    let start = -1;
    for (let x = 0; x <= width; x += 1) {
      const hit =
        x < width && (prefix[(y + window) * width + x] as number) - (prefix[y * width + x] as number) > 0;
      if (hit && start < 0) start = x;
      if (!hit && start >= 0) {
        if (x - start > LEDGE_MIN_LENGTH) candidates.push({ y, x0: start, x1: x - 1 });
        start = -1;
      }
    }
  }

  // Every window that contains an edge row reports it, and the Sobel response
  // itself spans two rows, so one edge shows up across a whole window's height
  // of starting rows. Keep one entry per edge, the widest.
  const merged: Ledge[] = [];
  for (const c of candidates) {
    const same = merged.find(
      (m) => Math.abs(m.y - c.y) <= window + LEDGE_MAX_VARIATION && c.x0 <= m.x1 && c.x1 >= m.x0,
    );
    if (!same) {
      merged.push({ ...c });
      continue;
    }
    if (c.x1 - c.x0 > same.x1 - same.x0) {
      (same as { y: number }).y = c.y;
      (same as { x0: number }).x0 = c.x0;
      (same as { x1: number }).x1 = c.x1;
    }
  }
  return merged;
};

// --- Seams -------------------------------------------------------------------

const row = (image: Rgba, y: number): Uint8Array =>
  image.data.subarray(y * image.width * 4, (y + 1) * image.width * 4);

/** The same measurement `pnpm check:tiles` makes, on the decoded output. */
export const checkSeam = (image: Rgba): SeamReport =>
  seamReport({
    first: row(image, 0),
    second: row(image, 1),
    last: row(image, image.height - 1),
    penultimate: row(image, image.height - 2),
  });

// --- Straight alpha ----------------------------------------------------------

export interface AlphaReport {
  /** Semi-transparent pixels compared. */
  readonly samples: number;
  /** Mean of output colour over input colour; ~1 for straight alpha, ~alpha for premultiplied. */
  readonly ratio: number;
  readonly straight: boolean;
}

/**
 * Section 3.4, verified rather than assumed. Premultiplied output darkens every
 * semi-transparent pixel in proportion to its alpha, so across a set of them the
 * decoded colour falls to roughly half the intended value. Straight output does
 * not. Comparing sums keeps lossy compression noise out of the verdict.
 */
export const checkStraightAlpha = (intended: Rgba, decoded: Rgba): AlphaReport => {
  let samples = 0;
  let wanted = 0;
  let got = 0;
  for (let i = 0; i < intended.data.length; i += 4) {
    const alpha = intended.data[i + 3] as number;
    if (alpha < 32 || alpha > 223) continue;
    const sum = (intended.data[i] as number) + (intended.data[i + 1] as number) + (intended.data[i + 2] as number);
    if (sum < 90) continue;
    samples += 1;
    wanted += sum;
    got += (decoded.data[i] as number) + (decoded.data[i + 1] as number) + (decoded.data[i + 2] as number);
  }
  const ratio = wanted === 0 ? 1 : got / wanted;
  return { samples, ratio, straight: samples === 0 || ratio > 0.85 };
};

// --- Structural --------------------------------------------------------------

/** Section 4.3: nothing but the two framing columns may be drawn. */
export const channelIsClear = (image: Rgba, from: number, to: number): number => {
  let opaque = 0;
  for (let y = 0; y < image.height; y += 1) {
    for (let x = from; x < to; x += 1) {
      if ((image.data[(y * image.width + x) * 4 + 3] as number) > 0) opaque += 1;
    }
  }
  return opaque;
};

/** Decoded bytes, the figure the memory budget is written in. */
export const decodedBytes = (width: number, height: number): number => width * height * 4;

export const BAND_BUDGET_BYTES = 16 * 1024 * 1024;
