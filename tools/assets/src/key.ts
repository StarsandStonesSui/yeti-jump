/**
 * Chroma key (amendment 3 section 3).
 *
 * Every raw asset except `sky` arrives on flat magenta. This turns that into
 * straight alpha in three passes - alpha from distance, edge unmixing, despill -
 * and then measures what is left rather than assuming it worked.
 */
import type { Rgba } from "./image.js";
import { clone } from "./image.js";

export const KEY: readonly [number, number, number] = [255, 0, 255];

export const DEFAULT_INNER = 40;
export const DEFAULT_OUTER = 90;

/** Where both red and blue exceed green by more than this, it is spill. */
export const DESPILL_THRESHOLD = 24;

// --- Oklab -------------------------------------------------------------------

const toLinear = (channel: number): number => {
  const c = channel / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};

const LINEAR = Float64Array.from({ length: 256 }, (_, i) => toLinear(i));

export const oklab = (r: number, g: number, b: number): [number, number, number] => {
  const lr = LINEAR[r] as number;
  const lg = LINEAR[g] as number;
  const lb = LINEAR[b] as number;
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
};

const KEY_LAB = oklab(KEY[0], KEY[1], KEY[2]);

const rawDistance = (r: number, g: number, b: number): number => {
  const [l, a, bb] = oklab(r, g, b);
  return Math.hypot(l - KEY_LAB[0], a - KEY_LAB[1], bb - KEY_LAB[2]);
};

/**
 * The spec gives tolerances on a 0-255 scale without saying what 255 is. Here
 * 0 is the key and 255 is the sRGB colour furthest from it, found by search.
 * Scaling raw Oklab distance by 255 instead would put pure red at about 78 -
 * inside the default ramp, so red art would come out half transparent.
 */
const FARTHEST = (() => {
  let best = 0;
  for (let r = 0; r <= 255; r += 15) {
    for (let g = 0; g <= 255; g += 15) {
      for (let b = 0; b <= 255; b += 15) best = Math.max(best, rawDistance(r, g, b));
    }
  }
  return best;
})();

/** Perceptual distance from magenta, 0 (the key) to 255 (as far as sRGB goes). */
export const keyDistance = (r: number, g: number, b: number): number =>
  Math.min(255, (rawDistance(r, g, b) / FARTHEST) * 255);

// --- The key -----------------------------------------------------------------

export interface KeyOptions {
  readonly inner?: number;
  readonly outer?: number;
  /** "edges" (default) despills only partly transparent pixels; "all" is the spec's literal reading. */
  readonly despill?: "edges" | "all" | "off";
  /** Opt-in 1 px alpha erosion for files that still fringe. Never on by default. */
  readonly erode?: number;
}

/**
 * True when the file's own alpha channel already separates the art. Those are
 * keyed by their alpha, not by colour: running a magenta key over art that was
 * never on magenta can only damage it.
 */
export const alphaIsSupplied = (image: Rgba, hadAlpha: boolean): boolean => {
  if (!hadAlpha) return false;
  let transparent = 0;
  for (let i = 3; i < image.data.length; i += 4) if ((image.data[i] as number) < 250) transparent += 1;
  return transparent / (image.width * image.height) > 0.01;
};

/** Sweeps of foreground propagation; each forward-and-back pair crosses a whole fade. */
export const PROPAGATION_PASSES = 4;
/** How far off the key-to-art line a pixel may sit and still count as a blend of the two. */
export const BLEND_TOLERANCE = 0.1;
/**
 * A pixel at least this far along its line counts as solid art. Neighbouring
 * shades that differ by noise sit a hair apart on nearly the same line, and
 * treating a 98% "blend" as a blend would thin out every textured surface.
 */
export const SOLID_FROM = 0.9;
/**
 * Colour alone cannot always tell a blend from a different colour: a flat grey
 * stone can sit almost exactly on the line from magenta to the green grass
 * above it, and would trace back to the grass and come out translucent green.
 * Space tells them apart. A fade changes towards the backdrop; a surface is
 * flat. So a pixel may take part in a fade only where its distance from the
 * key changes by at least this much across two pixels, or where the ramp was
 * already unsure of it.
 */
export const FADE_GRADIENT = 2.5;
/**
 * AI "flat magenta" is not flat: it wanders a few levels either side. A pixel
 * the ramp called background joins a fade only if it is at least this far from
 * the key, or backdrop noise next to art would trace into a faint wash that
 * fills the tiling margins.
 */
export const NOISE_FLOOR = 10;
/**
 * The fallback for edge pixels that do not sit cleanly on any neighbour's line
 * - AI edges are sharpened and noisy, not ideal blends - measures against the
 * purest colour within this many pixels, provided the pixel is within this
 * much of that colour's line. The looser guard is what stops fog being
 * measured against a dark tree beside it, which overshoots into lime green.
 */
export const EDGE_RADIUS_FALLBACK = 3;
export const EDGE_TOLERANCE_FALLBACK = 0.25;

/** A keyed image, plus how much of it the key could not account for. */
export interface Keyed extends Rgba {
  /** Partly transparent pixels, away from any edge, that traced to no purer colour. */
  readonly untraced: number;
  /** Pixels the key kept at all. */
  readonly art: number;
}

/**
 * Section 3.1 and 3.2: alpha from distance, refined by tracing each blend back
 * to the art colour it came from, then the foreground colour recovered.
 *
 * The spec's ramp alone is not enough, and measurably so. Distance from the
 * key rises much faster than coverage does: a pixel 63% green and 37% magenta
 * is already past the default outer tolerance, so it is called fully opaque,
 * never unmixed, and keeps its 37% magenta as a grey-mauve halo - 9-50% of edge
 * pixels on plain green discs, when that halo was still being measured. Soft
 * fades are
 * worse: fog that thins out into the backdrop over forty pixels is mostly
 * "clearly art" to the ramp and keeps its pink the whole way.
 *
 * So the ramp does what it is good at - deciding what is background (inside
 * `inner`) - and every other pixel looks for the purest colour it could be a
 * blend of. A blend of art colour F with the key lies on the line from the key
 * to F, so a pixel adopts a neighbour's colour only if the pixel sits on that
 * neighbour's line and the neighbour is further along it. Adopted colours
 * travel pixel to pixel in raster sweeps, so a fade forty pixels wide traces
 * back to the fog at its core, while a tree beside the fog - not on the fog's
 * line - is never mistaken for it. Alpha is then how far along the line the
 * pixel sits, which for a genuine blend is its true coverage.
 *
 * A pixel with no purer neighbour on its line keeps the ramp's verdict, as the
 * spec describes. That keeps isolated specks in the backdrop faint instead of
 * promoting them to solid, and leaves art that is itself close to magenta to be
 * reported as "key eating art" rather than guessed at.
 */
export const chromaKey = (source: Rgba, options: KeyOptions = {}): Keyed => {
  const inner = options.inner ?? DEFAULT_INNER;
  const outer = Math.max(inner + 1, options.outer ?? DEFAULT_OUTER);
  const { width, height } = source;
  const src = source.data;
  const out = clone(source);
  const d = out.data;
  const count = width * height;

  // Colour distance is by far the dominant cost and flat backgrounds repeat
  // the same few colours, so it is memoised per packed RGB value.
  const memo = new Map<number, number>();
  const ramp = new Uint8Array(count);
  const distance = new Float32Array(count);

  for (let p = 0; p < count; p += 1) {
    const i = p * 4;
    const r = src[i] as number;
    const g = src[i + 1] as number;
    const b = src[i + 2] as number;
    const packed = (r << 16) | (g << 8) | b;
    let dist = memo.get(packed);
    if (dist === undefined) {
      dist = keyDistance(r, g, b);
      memo.set(packed, dist);
    }
    distance[p] = dist;
    let alpha: number;
    if (dist <= inner) alpha = 0;
    else if (dist >= outer) alpha = 255;
    else alpha = Math.round(((dist - inner) / (outer - inner)) * 255);
    // Respect any alpha the source already had: the key can only remove.
    ramp[p] = Math.min(alpha, src[i + 3] as number);
  }

  // --- Trace every blend back to the art colour it came from. ---
  // F is each pixel's best estimate of its pure art colour, as an offset from
  // the key; `purity` is |F|^2, how far along its line that colour sits; `base`
  // is the alpha of wherever F came from, since a source that is itself only
  // partly opaque passes that on.
  const Fr = new Float32Array(count);
  const Fg = new Float32Array(count);
  const Fb = new Float32Array(count);
  const purity = new Float32Array(count);
  const base = new Uint8Array(count);
  // Whether a pixel has a colour to offer. Art does from the start; a faint
  // pixel inside the inner tolerance only once it has traced back to art.
  const hasF = new Uint8Array(count);
  // Where the image is changing: the largest change in key distance to any
  // pixel two away. A flat surface scores near zero, a fade does not.
  const changing = new Uint8Array(count);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const p = y * width + x;
      const here = distance[p] as number;
      let most = 0;
      for (let dy = -2; dy <= 2; dy += 2) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -2; dx <= 2; dx += 2) {
          const nx = x + dx;
          if (nx < 0 || nx >= width || (dx === 0 && dy === 0)) continue;
          most = Math.max(most, Math.abs(here - (distance[ny * width + nx] as number)));
        }
      }
      changing[p] = most >= FADE_GRADIENT || (ramp[p] as number) < 255 ? 1 : 0;
    }
  }
  const adopted = new Uint8Array(count);
  for (let p = 0; p < count; p += 1) {
    if (ramp[p] === 0) continue;
    const i = p * 4;
    Fr[p] = (src[i] as number) - KEY[0];
    Fg[p] = (src[i + 1] as number) - KEY[1];
    Fb[p] = (src[i + 2] as number) - KEY[2];
    purity[p] = (Fr[p] as number) ** 2 + (Fg[p] as number) ** 2 + (Fb[p] as number) ** 2;
    base[p] = ramp[p] as number;
    hasF[p] = 1;
  }

  const tolerance2 = BLEND_TOLERANCE * BLEND_TOLERANCE;
  /** Adopts n's colour into p if p is a blend of the key and it, and it is purer. */
  const consider = (p: number, n: number): boolean => {
    if (!changing[p] || (ramp[p] === 0 && (distance[p] as number) < NOISE_FLOOR) || !hasF[n] || (purity[n] as number) <= (purity[p] as number) * 1.0001) return false;
    const i = p * 4;
    const dr = (src[i] as number) - KEY[0];
    const dg = (src[i + 1] as number) - KEY[1];
    const db = (src[i + 2] as number) - KEY[2];
    const er = Fr[n] as number;
    const eg = Fg[n] as number;
    const eb = Fb[n] as number;
    const e2 = purity[n] as number;
    const t = (dr * er + dg * eg + db * eb) / e2;
    if (t <= 0 || t > 1.02) return false;
    const pr = dr - t * er;
    const pg = dg - t * eg;
    const pb = db - t * eb;
    const d2 = dr * dr + dg * dg + db * db;
    // Off the line by more than the tolerance: a different colour, not a blend.
    if (pr * pr + pg * pg + pb * pb > Math.max(36, tolerance2 * d2)) return false;
    Fr[p] = er;
    Fg[p] = eg;
    Fb[p] = eb;
    purity[p] = e2;
    base[p] = base[n] as number;
    adopted[p] = 1;
    hasF[p] = 1;
    return true;
  };

  for (let pass = 0; pass < PROPAGATION_PASSES; pass += 1) {
    let changed = 0;
    // Forward: left, and the three above.
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const p = y * width + x;
        if ((distance[p] as number) < 1) continue;
        if (x > 0 && consider(p, p - 1)) changed += 1;
        if (y > 0) {
          if (x > 0 && consider(p, p - width - 1)) changed += 1;
          if (consider(p, p - width)) changed += 1;
          if (x < width - 1 && consider(p, p - width + 1)) changed += 1;
        }
      }
    }
    // Back: right, and the three below.
    for (let y = height - 1; y >= 0; y -= 1) {
      for (let x = width - 1; x >= 0; x -= 1) {
        const p = y * width + x;
        if ((distance[p] as number) < 1) continue;
        if (x < width - 1 && consider(p, p + 1)) changed += 1;
        if (y < height - 1) {
          if (x < width - 1 && consider(p, p + width + 1)) changed += 1;
          if (consider(p, p + width)) changed += 1;
          if (x > 0 && consider(p, p + width - 1)) changed += 1;
        }
      }
    }
    if (changed === 0) break;
  }

  // Pixels near cleared background, for the edge fallback and the stats.
  const nearEdge = within(ramp, width, height, EDGE_RADIUS_FALLBACK);
  let untraced = 0;
  let art = 0;

  for (let p = 0; p < count; p += 1) {
    const i = p * 4;
    let alpha = ramp[p] as number;

    // How far along the key -> art line this pixel sits: its coverage. Close
    // enough to the colour it traced back to, it simply is that colour, and
    // keeps its own shading under the ramp like any solid pixel.
    let t = 1;
    if (adopted[p]) {
      const dr = (src[i] as number) - KEY[0];
      const dg = (src[i + 1] as number) - KEY[1];
      const db = (src[i + 2] as number) - KEY[2];
      t = Math.max(0, Math.min(1, (dr * (Fr[p] as number) + dg * (Fg[p] as number) + db * (Fb[p] as number)) / (purity[p] as number)));
    }
    if (adopted[p] && t < SOLID_FROM) {
      alpha = Math.min(src[i + 3] as number, Math.round(t * (base[p] as number)));
      d[i + 3] = alpha;
      if (alpha === 0) {
        d[i] = 0;
        d[i + 1] = 0;
        d[i + 2] = 0;
        continue;
      }
      // The pixel's colour is the art colour it traced back to, recovered from
      // that source's own blend if the source was itself partly transparent.
      const fr = clamp((Fr[p] as number) + KEY[0]);
      const fg = clamp((Fg[p] as number) + KEY[1]);
      const fb = clamp((Fb[p] as number) + KEY[2]);
      const [ur, ug, ub] = (base[p] as number) < 255 ? unmix(fr, fg, fb, base[p] as number) : [fr, fg, fb];
      d[i] = ur;
      d[i + 1] = ug;
      d[i + 2] = ub;
      continue;
    }

    // Untraced, but at an edge: measure against the purest colour nearby,
    // provided the pixel is at least roughly on that colour's line.
    if (alpha > 0 && !(adopted[p] && t < SOLID_FROM) && nearEdge[p]) {
      const refined = edgeFallback(p, src, distance, ramp, width, height);
      if (refined !== null && refined < SOLID_FROM) alpha = Math.min(src[i + 3] as number, Math.round(refined * 255));
    } else if (alpha > 0 && alpha < 255) {
      // Partly transparent, deep in the art, and traceable to nothing purer:
      // the ramp's guess stands, and it is counted so the report can say so.
      untraced += 1;
    }

    d[i + 3] = alpha;
    if (alpha === 0) {
      d[i] = 0;
      d[i + 1] = 0;
      d[i + 2] = 0;
    } else if (alpha < 255) {
      const [ur, ug, ub] = unmix(src[i] as number, src[i + 1] as number, src[i + 2] as number, alpha);
      d[i] = ur;
      d[i + 1] = ug;
      d[i + 2] = ub;
    }
  }

  for (let p = 0; p < count; p += 1) if ((d[p * 4 + 3] as number) > 0) art += 1;

  despill(out, options.despill ?? "edges");
  if ((options.erode ?? 0) > 0) erode(out, options.erode ?? 0);
  return { ...out, untraced, art };
};

/** 1 where a pixel is within `radius` of a zero in `alpha`, by square dilation. */
const within = (alpha: Uint8Array, width: number, height: number, radius: number): Uint8Array => {
  const horizontal = new Uint8Array(width * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let hit = 0;
      for (let dx = -radius; dx <= radius && !hit; dx += 1) {
        const nx = x + dx;
        if (nx >= 0 && nx < width && alpha[y * width + nx] === 0) hit = 1;
      }
      horizontal[y * width + x] = hit;
    }
  }
  const out = new Uint8Array(width * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let hit = 0;
      for (let dy = -radius; dy <= radius && !hit; dy += 1) {
        const ny = y + dy;
        if (ny >= 0 && ny < height && horizontal[ny * width + x]) hit = 1;
      }
      out[y * width + x] = hit;
    }
  }
  return out;
};

/**
 * Coverage of an edge pixel measured against the purest colour within
 * EDGE_RADIUS_FALLBACK whose line the pixel is roughly on, or null when no
 * such colour is close enough to trust.
 */
const edgeFallback = (
  p: number,
  src: Uint8Array,
  distance: Float32Array,
  ramp: Uint8Array,
  width: number,
  height: number,
): number | null => {
  const x = p % width;
  const y = (p - x) / width;
  const i = p * 4;
  const dr = (src[i] as number) - KEY[0];
  const dg = (src[i + 1] as number) - KEY[1];
  const db = (src[i + 2] as number) - KEY[2];
  const d2 = dr * dr + dg * dg + db * db;
  let best: number | null = null;
  let bestDistance = -1;
  for (let yy = Math.max(0, y - EDGE_RADIUS_FALLBACK); yy <= Math.min(height - 1, y + EDGE_RADIUS_FALLBACK); yy += 1) {
    for (let xx = Math.max(0, x - EDGE_RADIUS_FALLBACK); xx <= Math.min(width - 1, x + EDGE_RADIUS_FALLBACK); xx += 1) {
      const n = yy * width + xx;
      if (ramp[n] === 0 || (distance[n] as number) <= bestDistance) continue;
      const er = (src[n * 4] as number) - KEY[0];
      const eg = (src[n * 4 + 1] as number) - KEY[1];
      const eb = (src[n * 4 + 2] as number) - KEY[2];
      const e2 = er * er + eg * eg + eb * eb;
      if (e2 < 400) continue;
      const t = (dr * er + dg * eg + db * eb) / e2;
      if (t <= 0 || t > 1.02) continue;
      const pr = dr - t * er;
      const pg = dg - t * eg;
      const pb = db - t * eb;
      if (pr * pr + pg * pg + pb * pb > EDGE_TOLERANCE_FALLBACK * EDGE_TOLERANCE_FALLBACK * d2) continue;
      best = Math.min(1, t);
      bestDistance = distance[n] as number;
    }
  }
  return best;
};

const clamp = (value: number): number => Math.max(0, Math.min(255, Math.round(value)));

/**
 * Section 3.2. An edge pixel is a blend of the art and the magenta behind it:
 * observed = a * fg + (1 - a) * key, so fg = (observed - (1 - a) * key) / a.
 * Removing alpha alone would leave the magenta in the colour: a pink halo.
 */
export const unmix = (r: number, g: number, b: number, alpha: number): [number, number, number] => {
  const a = alpha / 255;
  return [clamp((r - (1 - a) * KEY[0]) / a), clamp((g - (1 - a) * KEY[1]) / a), clamp((b - (1 - a) * KEY[2]) / a)];
};

/**
 * Section 3.3. Pulls red and blue down toward green where both sit above it by
 * more than the threshold.
 *
 * The spec says to despill every remaining pixel. Doing that repaints any
 * purple, violet or pink in the art itself - every one of those has red and
 * blue above green - and the pipeline must never repaint. Spill in AI art on a
 * flat backdrop lives in the antialiased edge, which is exactly the partly
 * transparent pixels, so that is the default. "all" is available per file.
 */
export const despill = (image: Rgba, mode: "edges" | "all" | "off"): void => {
  if (mode === "off") return;
  const d = image.data;
  for (let i = 0; i < d.length; i += 4) {
    const alpha = d[i + 3] as number;
    if (alpha === 0) continue;
    if (mode === "edges" && alpha === 255) continue;
    const r = d[i] as number;
    const g = d[i + 1] as number;
    const b = d[i + 2] as number;
    const excess = Math.min(r, b) - g - DESPILL_THRESHOLD;
    if (excess <= 0) continue;
    d[i] = r - excess;
    d[i + 2] = b - excess;
  }
};

/** Shrinks the alpha by `radius` pixels: a min filter over a square window. */
export const erode = (image: Rgba, radius: number): void => {
  const { width, height, data } = image;
  const alpha = new Uint8Array(width * height);
  for (let i = 0; i < alpha.length; i += 1) alpha[i] = data[i * 4 + 3] as number;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let lowest = 255;
      for (let dy = -radius; dy <= radius; dy += 1) {
        for (let dx = -radius; dx <= radius; dx += 1) {
          const nx = x + dx;
          const ny = y + dy;
          const value = nx < 0 || ny < 0 || nx >= width || ny >= height ? 0 : (alpha[ny * width + nx] as number);
          if (value < lowest) lowest = value;
        }
      }
      data[(y * width + x) * 4 + 3] = lowest;
    }
  }
};

// --- Measurement -------------------------------------------------------------

/** Alpha at or below this is background: invisible specks, not art. */
export const BACKGROUND_ALPHA = 8;
/** How far from the background a pixel may sit and still count as edge. */
export const EDGE_RADIUS = 2;

/**
 * 1 where a pixel is within EDGE_RADIUS of the background, by square dilation
 * of the background mask. Outside the image counts as background.
 *
 * "Edge" has to mean this, not "partly transparent". Art from a background
 * remover is often translucent all the way through - every body pixel at
 * alpha 245 - and counting all of it as edge buries the real edge under the
 * body, which is what `interiorPartials` has to tell apart from a fade.
 */
export const nearBackground = (image: Rgba): Uint8Array => {
  const { width, height, data } = image;
  const r = EDGE_RADIUS;
  const horizontal = new Uint8Array(width * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let hit = 0;
      for (let dx = -r; dx <= r && !hit; dx += 1) {
        const nx = x + dx;
        if (nx < 0 || nx >= width || (data[(y * width + nx) * 4 + 3] as number) <= BACKGROUND_ALPHA) hit = 1;
      }
      horizontal[y * width + x] = hit;
    }
  }
  const out = new Uint8Array(width * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let hit = 0;
      for (let dy = -r; dy <= r && !hit; dy += 1) {
        const ny = y + dy;
        if (ny < 0 || ny >= height || horizontal[ny * width + x]) hit = 1;
      }
      out[y * width + x] = hit;
    }
  }
  return out;
};

/**
 * Partly transparent pixels away from any edge. A real edge always borders the
 * background; translucency deep inside the art means one of two things. After
 * a chroma key, the key has started eating a colour close to magenta - purples
 * and pinks - and the art is coming out see-through. In art supplied with its
 * own alpha, the body itself was never made fully opaque.
 */
export const interiorPartials = (
  image: Rgba,
  near: Uint8Array = nearBackground(image),
): { interior: number; opaque: number; fraction: number } => {
  let interior = 0;
  let opaque = 0;
  for (let p = 0; p < near.length; p += 1) {
    const alpha = image.data[p * 4 + 3] as number;
    if (alpha <= BACKGROUND_ALPHA) continue;
    opaque += 1;
    if (alpha < 255 && !near[p]) interior += 1;
  }
  return { interior, opaque, fraction: opaque === 0 ? 0 : interior / opaque };
};

/** Opt-in (sidecar `solidify`): alpha at or above the threshold becomes fully opaque. */
export const solidify = (image: Rgba, threshold: number): number => {
  let changed = 0;
  for (let i = 3; i < image.data.length; i += 4) {
    const alpha = image.data[i] as number;
    if (alpha >= threshold && alpha < 255) {
      image.data[i] = 255;
      changed += 1;
    }
  }
  return changed;
};
