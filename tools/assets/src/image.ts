/**
 * The only file that talks to sharp for decoding and encoding. Everything else
 * works on plain RGBA buffers, which keeps the pixel logic testable without a
 * codec and makes it obvious where straight alpha could be lost.
 */
import sharp from "sharp";

/** Straight (unpremultiplied) RGBA, 8 bits per channel. */
export interface Rgba {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
}

export const blank = (width: number, height: number): Rgba => ({
  width,
  height,
  data: new Uint8Array(width * height * 4),
});

export const clone = (image: Rgba): Rgba => ({
  width: image.width,
  height: image.height,
  data: new Uint8Array(image.data),
});

/** Decode any supported input to straight RGBA, alpha channel added if absent. */
export const decode = async (input: string | Buffer): Promise<Rgba & { hadAlpha: boolean }> => {
  const pipeline = sharp(input, { failOn: "error" });
  const meta = await pipeline.metadata();
  const { data, info } = await pipeline.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  if (info.channels !== 4) throw new Error(`expected 4 channels after ensureAlpha, got ${info.channels}`);
  return {
    width: info.width,
    height: info.height,
    data: new Uint8Array(data.buffer, data.byteOffset, data.length),
    hadAlpha: meta.hasAlpha === true,
  };
};

const fromRaw = (image: Rgba) =>
  sharp(Buffer.from(image.data.buffer, image.data.byteOffset, image.data.length), {
    raw: { width: image.width, height: image.height, channels: 4 },
  });

/**
 * Resize with Lanczos3 (section 0.2). sharp premultiplies around the resample
 * and unpremultiplies after, so edges do not pick up the colour of fully
 * transparent neighbours; the result is straight alpha again.
 */
export const resize = async (
  image: Rgba,
  width: number,
  height: number,
  fit: "cover" | "fill" = "fill",
): Promise<Rgba> => {
  const { data, info } = await fromRaw(image)
    .resize(width, height, { kernel: "lanczos3", fit, position: "centre" })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return {
    width: info.width,
    height: info.height,
    data: new Uint8Array(data.buffer, data.byteOffset, data.length),
  };
};

export interface WebpOptions {
  readonly quality?: number;
  readonly lossless?: boolean;
  /** Drop the alpha channel entirely. Used for `sky`, which must be opaque. */
  readonly opaque?: boolean;
}

/**
 * Encode to WebP. `exact` keeps the RGB of transparent pixels as given rather
 * than letting libwebp rewrite them, so what was written is what was checked.
 * Effort is fixed so the same input always encodes to the same bytes.
 */
export const encodeWebp = async (image: Rgba, options: WebpOptions): Promise<Buffer> => {
  let pipeline = fromRaw(image);
  if (options.opaque) pipeline = pipeline.removeAlpha();
  return pipeline
    .webp({
      quality: options.quality ?? 90,
      lossless: options.lossless ?? false,
      alphaQuality: 100,
      exact: true,
      effort: 4,
      smartSubsample: false,
    })
    .toBuffer();
};

export const encodePng = async (image: Rgba): Promise<Buffer> =>
  fromRaw(image).png({ compressionLevel: 9, adaptiveFiltering: false }).toBuffer();

export const hasAlphaChannel = async (input: Buffer): Promise<boolean> =>
  (await sharp(input).metadata()).hasAlpha === true;

/** Opaque bounds, or null when nothing reaches the threshold. */
export const opaqueBounds = (
  image: Rgba,
  threshold = 8,
): { x: number; y: number; width: number; height: number } | null => {
  let minX = image.width;
  let minY = image.height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < image.height; y += 1) {
    for (let x = 0; x < image.width; x += 1) {
      if ((image.data[(y * image.width + x) * 4 + 3] as number) <= threshold) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  if (maxX < 0) return null;
  return { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
};

export const crop = (
  image: Rgba,
  box: { x: number; y: number; width: number; height: number },
): Rgba => {
  const out = blank(box.width, box.height);
  for (let y = 0; y < box.height; y += 1) {
    const from = ((box.y + y) * image.width + box.x) * 4;
    out.data.set(image.data.subarray(from, from + box.width * 4), y * box.width * 4);
  }
  return out;
};

/** Trim to opaque content. Null when the image is empty after keying. */
export const trim = (image: Rgba, threshold = 8): { image: Rgba; box: { x: number; y: number; width: number; height: number } } | null => {
  const box = opaqueBounds(image, threshold);
  if (box === null) return null;
  return { image: crop(image, box), box };
};

/**
 * Paste `src` into `dst` at (dx, dy), clipping at the edges. Returns how many
 * opaque source pixels fell outside, which the platform step has to report.
 */
export const paste = (dst: Rgba, src: Rgba, dx: number, dy: number, threshold = 8): number => {
  let clipped = 0;
  for (let y = 0; y < src.height; y += 1) {
    for (let x = 0; x < src.width; x += 1) {
      const s = (y * src.width + x) * 4;
      const tx = dx + x;
      const ty = dy + y;
      if (tx < 0 || ty < 0 || tx >= dst.width || ty >= dst.height) {
        if ((src.data[s + 3] as number) > threshold) clipped += 1;
        continue;
      }
      const d = (ty * dst.width + tx) * 4;
      dst.data[d] = src.data[s] as number;
      dst.data[d + 1] = src.data[s + 1] as number;
      dst.data[d + 2] = src.data[s + 2] as number;
      dst.data[d + 3] = src.data[s + 3] as number;
    }
  }
  return clipped;
};

/**
 * Turns a strip into a tile that loops into itself, by folding its tail back
 * over its head.
 *
 * The returned tile is `overlap` rows shorter than the source. Row y of the
 * result, for y below `overlap`, is the source's row y faded up over the
 * source's row P+y, where P is the new height; everything below that is the
 * source unchanged. The join is therefore the source's own adjacency between
 * rows P-1 and P, which is seamless by construction rather than by care.
 *
 * This is the alternative to keeping a clear margin at each end. A margin hides
 * the loop by making sure nothing is there to see; this hides it by making the
 * two ends the same picture, which is what a layer wants when it has to read
 * as one continuous column rather than as a row of separate copies.
 *
 * Blending is done on premultiplied alpha. Straight alpha would drag the
 * colour of transparent pixels into the result and fringe every blade.
 */
export const wrapBlendVertical = (image: Rgba, overlap: number): Rgba => {
  const period = image.height - overlap;
  if (overlap <= 0 || period <= 0) return clone(image);

  const out = blank(image.width, period);
  const row = image.width * 4;
  out.data.set(image.data.subarray(0, period * row));

  for (let y = 0; y < overlap; y += 1) {
    const weight = y / overlap; // 0 at the top: all tail. 1: all head.
    for (let x = 0; x < image.width; x += 1) {
      const head = (y * image.width + x) * 4;
      const tail = ((period + y) * image.width + x) * 4;
      const ha = (image.data[head + 3] as number) / 255;
      const ta = (image.data[tail + 3] as number) / 255;
      const alpha = ha * weight + ta * (1 - weight);
      const o = (y * image.width + x) * 4;
      if (alpha <= 0) {
        out.data[o] = 0;
        out.data[o + 1] = 0;
        out.data[o + 2] = 0;
        out.data[o + 3] = 0;
        continue;
      }
      for (let c = 0; c < 3; c += 1) {
        const premultiplied =
          (image.data[head + c] as number) * ha * weight + (image.data[tail + c] as number) * ta * (1 - weight);
        out.data[o + c] = Math.max(0, Math.min(255, Math.round(premultiplied / alpha)));
      }
      out.data[o + 3] = Math.round(alpha * 255);
    }
  }
  return out;
};

export const mirror = (image: Rgba): Rgba => {
  const out = blank(image.width, image.height);
  for (let y = 0; y < image.height; y += 1) {
    for (let x = 0; x < image.width; x += 1) {
      const s = (y * image.width + x) * 4;
      const d = (y * image.width + (image.width - 1 - x)) * 4;
      out.data.set(image.data.subarray(s, s + 4), d);
    }
  }
  return out;
};

export const countOpaque = (image: Rgba, threshold = 8): number => {
  let total = 0;
  for (let i = 3; i < image.data.length; i += 4) if ((image.data[i] as number) > threshold) total += 1;
  return total;
};
