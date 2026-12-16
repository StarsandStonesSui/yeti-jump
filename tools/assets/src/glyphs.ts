/**
 * Letters as outlines (Phase 3J, decision C).
 *
 * The brand kit asks for logos that "render identically with no fonts
 * installed". A logo that names `font-family: 'Lilita One'` does not: it draws
 * in whatever the reader happens to have, which for most readers is not that
 * font at all. So the letters are converted to outlines here, once, and the
 * SVGs that ship carry paths and nothing else - no `<text>`, no font name, no
 * external reference.
 *
 * This is a small, deliberately narrow TrueType reader. It handles exactly
 * what the brand kit needs: simple glyphs for the eight letters of "COSMIC JUMP"
 * and "SJ", their advance widths, and the units they are drawn in. Composite
 * glyphs (accented letters), kerning, shaping and hinting are all out of
 * scope and say so by throwing.
 *
 * The source font is `assets/fonts/LilitaOne-Regular.ttf`, under the SIL Open
 * Font Licence, with its licence kept beside it. Nothing here reads or writes
 * `assets/raw`.
 */
import { readFileSync } from "node:fs";

/** A point on a quadratic contour. Off-curve points are control points. */
interface Point {
  readonly x: number;
  readonly y: number;
  readonly on: boolean;
}

export interface Glyph {
  /** The contours, in font units, y up. */
  readonly contours: readonly (readonly Point[])[];
  /** How far the pen moves after drawing it, in font units. */
  readonly advance: number;
}

export interface Font {
  /** The em square's side in font units: every coordinate is relative to it. */
  readonly unitsPerEm: number;
  /** The outline of one character, or null when the font has no such glyph. */
  readonly glyph: (character: string) => Glyph | null;
}

const tag = (view: DataView, at: number): string =>
  String.fromCharCode(view.getUint8(at), view.getUint8(at + 1), view.getUint8(at + 2), view.getUint8(at + 3));

/** The glyph id a character maps to, from a format 4 `cmap` subtable. */
const lookupFormat4 = (view: DataView, subtable: number, code: number): number => {
  const segCountX2 = view.getUint16(subtable + 6);
  const segments = segCountX2 / 2;
  const endCodes = subtable + 14;
  const startCodes = endCodes + segCountX2 + 2;
  const deltas = startCodes + segCountX2;
  const rangeOffsets = deltas + segCountX2;

  for (let segment = 0; segment < segments; segment += 1) {
    const end = view.getUint16(endCodes + segment * 2);
    if (code > end) continue;
    const start = view.getUint16(startCodes + segment * 2);
    if (code < start) return 0;
    const delta = view.getInt16(deltas + segment * 2);
    const rangeOffset = view.getUint16(rangeOffsets + segment * 2);
    if (rangeOffset === 0) return (code + delta) & 0xffff;
    const at = rangeOffsets + segment * 2 + rangeOffset + (code - start) * 2;
    const id = view.getUint16(at);
    return id === 0 ? 0 : (id + delta) & 0xffff;
  }
  return 0;
};

/**
 * Reads a TrueType font far enough to hand back outlines.
 *
 * Throws rather than guessing: a font this cannot read is a font the brand kit
 * must not be built from, and a silent fallback would ship a logo drawn in
 * something else.
 */
export const readFont = (file: string): Font => {
  const bytes = readFileSync(file);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  const version = view.getUint32(0);
  // 0x00010000 is TrueType outlines; 'true' is the old Apple spelling.
  if (version !== 0x00010000 && tag(view, 0) !== "true") {
    throw new Error(`${file} is not a TrueType font with glyf outlines`);
  }

  const tables = new Map<string, { offset: number; length: number }>();
  const numTables = view.getUint16(4);
  for (let i = 0; i < numTables; i += 1) {
    const record = 12 + i * 16;
    tables.set(tag(view, record), {
      offset: view.getUint32(record + 8),
      length: view.getUint32(record + 12),
    });
  }

  const need = (name: string): { offset: number; length: number } => {
    const table = tables.get(name);
    if (!table) throw new Error(`${file} has no ${name} table`);
    return table;
  };

  const head = need("head").offset;
  const unitsPerEm = view.getUint16(head + 18);
  const longLoca = view.getInt16(head + 50) === 1;

  const numGlyphs = view.getUint16(need("maxp").offset + 4);
  const numberOfHMetrics = view.getUint16(need("hhea").offset + 34);
  const hmtx = need("hmtx").offset;
  const loca = need("loca").offset;
  const glyf = need("glyf").offset;

  // The Windows Unicode subtable, which is what every Google font carries.
  const cmap = need("cmap").offset;
  const encodings = view.getUint16(cmap + 2);
  let unicode = -1;
  for (let i = 0; i < encodings; i += 1) {
    const record = cmap + 4 + i * 8;
    const platform = view.getUint16(record);
    const encoding = view.getUint16(record + 2);
    const offset = cmap + view.getUint32(record + 4);
    if (platform === 3 && (encoding === 1 || encoding === 0)) unicode = offset;
  }
  if (unicode < 0) throw new Error(`${file} has no Unicode cmap subtable`);
  if (view.getUint16(unicode) !== 4) {
    throw new Error(`${file}'s Unicode cmap is format ${view.getUint16(unicode)}, not 4`);
  }

  const advanceOf = (id: number): number => {
    const at = id < numberOfHMetrics ? id : numberOfHMetrics - 1;
    return view.getUint16(hmtx + at * 4);
  };

  const outlineOf = (id: number): readonly (readonly Point[])[] => {
    const start = longLoca ? view.getUint32(loca + id * 4) : view.getUint16(loca + id * 2) * 2;
    const end = longLoca ? view.getUint32(loca + (id + 1) * 4) : view.getUint16(loca + (id + 1) * 2) * 2;
    // An empty entry is a glyph with no outline, such as the space.
    if (end <= start) return [];

    let at = glyf + start;
    const numberOfContours = view.getInt16(at);
    if (numberOfContours < 0) {
      throw new Error(`glyph ${id} is composite, which this reader does not handle`);
    }
    at += 10; // past the contour count and the bounding box

    const endPoints: number[] = [];
    for (let i = 0; i < numberOfContours; i += 1) {
      endPoints.push(view.getUint16(at));
      at += 2;
    }
    const pointCount = numberOfContours === 0 ? 0 : (endPoints[numberOfContours - 1] as number) + 1;

    at += 2 + view.getUint16(at); // the instructions, which are not outlines

    const flags: number[] = [];
    while (flags.length < pointCount) {
      const flag = view.getUint8(at);
      at += 1;
      flags.push(flag);
      // Bit 3: the next byte says how many more points repeat this flag.
      if ((flag & 0x08) !== 0) {
        let repeats = view.getUint8(at);
        at += 1;
        while (repeats > 0 && flags.length < pointCount) {
          flags.push(flag);
          repeats -= 1;
        }
      }
    }

    const readCoordinates = (shortBit: number, sameBit: number): number[] => {
      const out: number[] = [];
      let value = 0;
      for (const flag of flags) {
        if ((flag & shortBit) !== 0) {
          const delta = view.getUint8(at);
          at += 1;
          value += (flag & sameBit) !== 0 ? delta : -delta;
        } else if ((flag & sameBit) === 0) {
          value += view.getInt16(at);
          at += 2;
        }
        out.push(value);
      }
      return out;
    };

    const xs = readCoordinates(0x02, 0x10);
    const ys = readCoordinates(0x04, 0x20);

    const contours: Point[][] = [];
    let from = 0;
    for (const last of endPoints) {
      const contour: Point[] = [];
      for (let i = from; i <= last; i += 1) {
        contour.push({
          x: xs[i] as number,
          y: ys[i] as number,
          on: ((flags[i] as number) & 0x01) !== 0,
        });
      }
      if (contour.length > 0) contours.push(contour);
      from = last + 1;
    }
    return contours;
  };

  return {
    unitsPerEm,
    glyph: (character: string): Glyph | null => {
      const code = character.codePointAt(0);
      if (code === undefined) return null;
      const id = lookupFormat4(view, unicode, code);
      if (id === 0 || id >= numGlyphs) return null;
      return { contours: outlineOf(id), advance: advanceOf(id) };
    },
  };
};

/** A 2x3 affine transform, applied to font units to get page coordinates. */
export interface Affine {
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly d: number;
  readonly e: number;
  readonly f: number;
}

export const identity: Affine = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };

/** `second` applied after `first`. */
export const compose = (second: Affine, first: Affine): Affine => ({
  a: second.a * first.a + second.c * first.b,
  b: second.b * first.a + second.d * first.b,
  c: second.a * first.c + second.c * first.d,
  d: second.b * first.c + second.d * first.d,
  e: second.a * first.e + second.c * first.f + second.e,
  f: second.b * first.e + second.d * first.f + second.f,
});

export const translation = (x: number, y: number): Affine => ({ a: 1, b: 0, c: 0, d: 1, e: x, f: y });

export const scaling = (x: number, y: number): Affine => ({ a: x, b: 0, c: 0, d: y, e: 0, f: 0 });

export const rotation = (degrees: number): Affine => {
  const radians = (degrees * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  return { a: cos, b: sin, c: -sin, d: cos, e: 0, f: 0 };
};

/** Rotation about a point, which is what a rotated letter wants. */
export const rotationAbout = (degrees: number, x: number, y: number): Affine =>
  compose(translation(x, y), compose(rotation(degrees), translation(-x, -y)));

const apply = (transform: Affine, x: number, y: number): { x: number; y: number } => ({
  x: transform.a * x + transform.c * y + transform.e,
  y: transform.b * x + transform.d * y + transform.f,
});

/** Two decimals: enough for a 2000 px poster, short enough to read. */
const round = (value: number): string => {
  const fixed = value.toFixed(2);
  return fixed.replace(/\.00$/, "").replace(/(\.\d)0$/, "$1");
};

const mid = (one: Point, two: Point): Point => ({
  x: (one.x + two.x) / 2,
  y: (one.y + two.y) / 2,
  on: true,
});

/**
 * One glyph as an SVG `d`, with the transform baked into the coordinates.
 *
 * Baked rather than applied by a `transform` attribute, because the logos
 * stroke these paths: a transform would scale the stroke with the letter, and
 * the ink outline is specified in page pixels.
 *
 * TrueType contours are quadratic, which is `Q` with one subtlety: two
 * consecutive off-curve points imply an on-curve point halfway between them.
 */
export const glyphPath = (glyph: Glyph, transform: Affine): string => {
  const parts: string[] = [];

  for (const contour of glyph.contours) {
    if (contour.length === 0) continue;
    const at = (index: number): Point => contour[((index % contour.length) + contour.length) % contour.length] as Point;
    const put = (point: Point): string => {
      const moved = apply(transform, point.x, point.y);
      return `${round(moved.x)} ${round(moved.y)}`;
    };

    const first = contour.findIndex((point) => point.on);
    if (first < 0) {
      // Every point is a control point: the contour is one smooth loop, and
      // each implied on-curve point is a midpoint.
      const start = mid(at(contour.length - 1), at(0));
      parts.push(`M${put(start)}`);
      for (let i = 0; i < contour.length; i += 1) {
        parts.push(`Q${put(at(i))} ${put(mid(at(i), at(i + 1)))}`);
      }
      parts.push("Z");
      continue;
    }

    const origin = at(first);
    parts.push(`M${put(origin)}`);
    let control: Point | null = null;
    for (let step = 1; step <= contour.length; step += 1) {
      const point = at(first + step);
      if (point.on) {
        parts.push(control === null ? `L${put(point)}` : `Q${put(control)} ${put(point)}`);
        control = null;
        continue;
      }
      if (control !== null) parts.push(`Q${put(control)} ${put(mid(control, point))}`);
      control = point;
    }
    if (control !== null) parts.push(`Q${put(control)} ${put(origin)}`);
    parts.push("Z");
  }

  return parts.join("");
};

export interface Box {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export const emptyBox = (): Box => ({
  minX: Number.POSITIVE_INFINITY,
  minY: Number.POSITIVE_INFINITY,
  maxX: Number.NEGATIVE_INFINITY,
  maxY: Number.NEGATIVE_INFINITY,
});

export const grow = (box: Box, x: number, y: number): void => {
  if (x < box.minX) box.minX = x;
  if (x > box.maxX) box.maxX = x;
  if (y < box.minY) box.minY = y;
  if (y > box.maxY) box.maxY = y;
};

/**
 * The bounds of a transformed glyph, control points included.
 *
 * A control point lies outside the curve it bends, so this is a little wider
 * than the ink. That is the safe direction: the logos pad their view box by
 * the stroke width anyway, and a box that is a pixel generous clips nothing.
 */
export const glyphBounds = (glyph: Glyph, transform: Affine, into: Box = emptyBox()): Box => {
  for (const contour of glyph.contours) {
    for (const point of contour) {
      const moved = apply(transform, point.x, point.y);
      grow(into, moved.x, moved.y);
    }
  }
  return into;
};
