/**
 * The brand kit (Phase 3J, decisions A to C).
 *
 * Three logos and one palette, built from the owner's design reference
 * (`docs/design/logo.html`) rather than copied from it: the reference is a
 * mock-up in CSS, and these are the real files the site, the phone home
 * screen and a social banner are served.
 *
 * - **A, "Bounce"**: COSMIC over JUMP, each letter tilted and nudged. The big
 *   title: the landing page hero and the game's start screen.
 * - **B, "Platform"**: COSMIC JUMP on one line on a gold platform bar, with an
 *   optional bounce arc above for large sizes. The everyday logo.
 * - **C, "Badge"**: the gold circle with the CJ monogram and a chevron. The
 *   icon.
 *
 * Every letter is an outline (`glyphs.ts`), so none of these files names a
 * font or needs one installed. The CSS mock-up's three paint layers - gold
 * drop shadow, thick ink outline, cream fill - become three layers here, in
 * that order, which is what `paint-order: stroke fill` does to a whole line
 * of text at once.
 */
import {
  type Affine,
  type Box,
  type Font,
  compose,
  emptyBox,
  glyphBounds,
  glyphPath,
  rotationAbout,
  scaling,
  translation,
} from "./glyphs.js";

/**
 * The palette (decision B), defined once.
 *
 * `packages/client/src/brand.css` carries the same colours as CSS custom
 * properties, because a stylesheet cannot import TypeScript; the test in
 * `tools/assets/test/brand.test.ts` fails if the two ever drift apart.
 */
export const BRAND = {
  /** The page and the night sky. */
  navy: "#0D1230",
  /** Platforms, buttons, every accent. */
  gold: "#FFC24B",
  /** A link or a button under the pointer. */
  goldBright: "#FFD87F",
  /** Letters, and anything that has to read as paper. */
  cream: "#FFF3DA",
  /** Outlines and shadows. Never a background for body text. */
  ink: "#141026",
  /** A card on the page. */
  panel: "#161D45",
  /** A card inside a shaded section. */
  panelAlt: "#1B2354",
  /** A shaded section between two plain ones. */
  panelDeep: "#121839",
  /** The pane a logo is shown on, and the well behind character art. */
  well: "#10173A",
  /** Behind a character's picture on its card. */
  stand: "#222C66",
  /** A row waiting to become a link. */
  row: "#1F2860",
  /** A hairline between sections. */
  line: "#263063",
  /** A visible border inside a dark panel. */
  lineSoft: "#3A4480",
  /** Body text on navy. */
  text: "#C9CCE6",
  /** Body text that has to carry a paragraph on a picture. */
  textBright: "#E9E6F5",
  /** A label, a caption, the small print. */
  textDim: "#A9AFD3",
  /** The footer, a shade below the page. */
  footer: "#0A0E26",
} as const;

/** What a logo needs from a palette: a shadow, an outline and a fill. */
export interface LogoPalette {
  readonly gold: string;
  readonly ink: string;
  readonly cream: string;
}

/**
 * Yeti Jump's palette (amendment 6, decision D).
 *
 * **The same three jobs in icy blue and white**, for the hackathon section
 * and nothing else: Cosmic Jump's navy and gold are untouched and still the
 * site's. The shadow colour that `BRAND.gold` fills in Cosmic Jump is a bright
 * glacier blue here, and the cream fill is snow - which is what makes the
 * wordmark read as Lofi's without redrawing a letter.
 *
 * `packages/client/src/style.css` and `landing/yeti.css` carry the same
 * values as CSS tokens under `[data-edition="yeti"]`, the way `brand.css`
 * carries `BRAND`'s.
 */
export const YETI = {
  /** The page and the glacier night. */
  navy: "#0a1c3b",
  /** The accent: buttons, platforms, every highlight. Gold's job, in ice. */
  gold: "#6fd3ff",
  /** Under the pointer. */
  goldBright: "#a8e6ff",
  /** Letters, and anything that has to read as snow. */
  cream: "#ffffff",
  /** Outlines and shadows. */
  ink: "#0a1226",
  /** A card on the page. */
  panel: "#10254b",
  /** A card inside a shaded section. */
  panelAlt: "#15305e",
  /** A shaded section between two plain ones. */
  panelDeep: "#0b1d3e",
  /** The pane a logo is shown on, and the well behind character art. */
  well: "#0a1f42",
  /** Behind a character's picture on its card. */
  stand: "#1c3c73",
  /** A row waiting to become a link. */
  row: "#19356a",
  /** A hairline between sections. */
  line: "#22427c",
  /** A visible border inside a dark panel. */
  lineSoft: "#35609e",
  /** Body text on the glacier. */
  text: "#cbddf2",
  /** Body text that has to carry a paragraph on a picture. */
  textBright: "#eaf4ff",
  /** A label, a caption, the small print. */
  textDim: "#9fb8d6",
  /** The footer, a shade below the page. */
  footer: "#061328",
} as const;

/** The display face. Text faces are a stylesheet's business, not a logo's. */
export const DISPLAY_FONT = "assets/fonts/LilitaOne-Regular.ttf";

const round = (value: number): number => Math.round(value * 100) / 100;

export interface Letter {
  readonly ch: string;
  /** Down the page, as the design's `translateY`. */
  readonly dy?: number;
  /** Clockwise, as the design's `rotate`, about the letter's own centre. */
  readonly rotate?: number;
}

export interface Line {
  readonly letters: readonly Letter[];
  /** Where the letters sit, before each one's own nudge. */
  readonly baseline: number;
}

interface Laid {
  readonly paths: readonly string[];
  readonly box: Box;
  /** The advance width of the line, which is not the ink width. */
  readonly width: number;
}

/**
 * One line of letters as SVG paths, centred on x = 0.
 *
 * Each letter is placed by the pen, then nudged and turned about its own
 * centre, exactly as the mock-up's `transform` does to an inline-block span.
 */
export const layout = (
  font: Font,
  size: number,
  tracking: number,
  line: Line,
  into: Box = emptyBox(),
): Laid => {
  const scale = size / font.unitsPerEm;
  const glyphs = line.letters.map((letter) => {
    const glyph = font.glyph(letter.ch);
    if (glyph === null) throw new Error(`the display font has no glyph for "${letter.ch}"`);
    return glyph;
  });

  const advance =
    glyphs.reduce((total, glyph) => total + glyph.advance * scale, 0) +
    tracking * Math.max(0, line.letters.length - 1);

  const paths: string[] = [];
  let pen = -advance / 2;
  for (const [index, letter] of line.letters.entries()) {
    const glyph = glyphs[index];
    if (glyph === undefined) continue;
    if (glyph.contours.length > 0) {
      const base: Affine = compose(translation(pen, line.baseline), scaling(scale, -scale));
      const bounds = glyphBounds(glyph, base);
      const placed = compose(
        translation(0, letter.dy ?? 0),
        compose(
          rotationAbout(letter.rotate ?? 0, (bounds.minX + bounds.maxX) / 2, (bounds.minY + bounds.maxY) / 2),
          base,
        ),
      );
      paths.push(glyphPath(glyph, placed));
      glyphBounds(glyph, placed, into);
    }
    pen += glyph.advance * scale + tracking;
  }

  return { paths, box: into, width: advance };
};

const letters = (text: string): Letter[] => [...text].map((ch) => ({ ch }));

/** The nudges and tilts of logo A, letter by letter, from the design. */
/**
 * The top line, COSMIC, since the rename.
 *
 * **The alternation is the design's, extended, not a new one.** The bounce is
 * the logo: each letter sits a little above or below the last and tilts
 * against it, and the cycle the design gave SUI - `+6/-4`, `-8`, `+4/+3` - is
 * what YETI continued to four letters for amendment 6. COSMIC needs six, so
 * the same cycle runs round again from the start. No nudge, tilt, stroke
 * weight or tracking value here is new.
 */
const BOUNCE_TOP: Letter[] = [
  { ch: "C", dy: 6, rotate: -4 },
  { ch: "O", dy: -8 },
  { ch: "S", dy: 4, rotate: 3 },
  { ch: "M", dy: -6, rotate: -3 },
  { ch: "I", dy: 6, rotate: -4 },
  { ch: "C", dy: -8 },
];
export const BOUNCE_BOTTOM: Letter[] = [
  { ch: "J", dy: -4, rotate: -3 },
  { ch: "U", dy: 8 },
  { ch: "M", dy: -10, rotate: 4 },
  { ch: "P", dy: 2, rotate: -2 },
];

export interface Svg {
  readonly svg: string;
  readonly width: number;
  readonly height: number;
}

interface ViewBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

const document = (view: ViewBox, title: string, body: string): Svg => {
  const width = round(view.width);
  const height = round(view.height);
  return {
    svg:
      `<svg xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${title}"` +
      ` viewBox="${round(view.x)} ${round(view.y)} ${width} ${height}"` +
      ` width="${width}" height="${height}">\n` +
      `<title>${title}</title>\n${body}\n</svg>\n`,
    width,
    height,
  };
};

/**
 * The three paint layers, over one copy of the letters.
 *
 * `<use>` rather than three copies of the path data: it is plain SVG 1.1, it
 * renders the same everywhere, and it keeps a logo a third of the size. The
 * reference is internal, so the file still stands alone.
 */
const painted = (
  id: string,
  paths: readonly string[],
  stroke: number,
  shadow: number,
  palette: LogoPalette = BRAND,
): string => {
  const defs =
    `<defs><g id="${id}">${paths.map((path) => `<path d="${path}"/>`).join("")}</g></defs>`;
  const layers = [
    // The gold drop shadow: the whole shape, outline included, moved down.
    `<use href="#${id}" transform="translate(0 ${round(shadow)})" fill="${palette.gold}" stroke="${palette.gold}" stroke-width="${stroke}" stroke-linejoin="round" stroke-linecap="round"/>`,
    // The ink outline, under every fill (paint-order: stroke fill).
    `<use href="#${id}" fill="none" stroke="${palette.ink}" stroke-width="${stroke}" stroke-linejoin="round" stroke-linecap="round"/>`,
    `<use href="#${id}" fill="${palette.cream}"/>`,
  ];
  return `${defs}\n${layers.join("\n")}`;
};

export interface BounceOptions {
  /** The two lines, each letter with its own nudge and tilt. */
  readonly top?: readonly Letter[];
  readonly bottom?: readonly Letter[];
  /** The accessible name, which is the wordmark read aloud. */
  readonly title?: string;
  /** Which palette paints it. Cosmic Jump's unless a section has its own. */
  readonly palette?: LogoPalette;
}

/**
 * Logo A, "Bounce": the big title.
 *
 * The letters, the name and the colours are arguments (amendment 6) so that a
 * section of the site can have its own wordmark drawn by **this** function
 * rather than by a second one that would drift: Yeti Jump is YETI over JUMP
 * in ice and snow, and every number below - the size, the stroke, the drop,
 * the tracking - is the same drawing. With no options it is Cosmic Jump's, byte
 * for byte, which is what `brand.test.ts` holds it to.
 */
export const bounce = (font: Font, options: BounceOptions = {}): Svg => {
  const size = 104;
  const stroke = 14;
  const shadow = 9;
  const box = emptyBox();
  const top = layout(font, size, 2, { letters: options.top ?? BOUNCE_TOP, baseline: 0 }, box);
  const bottom = layout(
    font,
    size,
    2,
    { letters: options.bottom ?? BOUNCE_BOTTOM, baseline: size * 0.92 },
    box,
  );
  const paths = [...top.paths, ...bottom.paths];

  const pad = stroke / 2 + 2;
  return document(
    {
      x: box.minX - pad,
      y: box.minY - pad,
      width: box.maxX - box.minX + pad * 2,
      height: box.maxY - box.minY + pad * 2 + shadow,
    },
    options.title ?? "Cosmic Jump",
    painted("w", paths, stroke, shadow, options.palette ?? BRAND),
  );
};

/**
 * Yeti Jump's two lines (amendment 6, decision D). The same nudges and tilts
 * the design gives its own wordmark, letter for letter, because the bounce is
 * the logo and the word is what changes. Written when the top line was SUI;
 * the rename to Cosmic Jump made it COSMIC and left this untouched, which is
 * the point of the letters being an argument.
 */
export const YETI_TOP: Letter[] = [
  { ch: "Y", dy: 6, rotate: -4 },
  { ch: "E", dy: -8 },
  { ch: "T", dy: 4, rotate: 3 },
  { ch: "I", dy: -6, rotate: -3 },
];


/** The dashed bounce arc of the design, scaled to a logo this wide. */
const arc = (
  left: number,
  top: number,
  width: number,
  palette: LogoPalette = BRAND,
): { body: string; height: number } => {
  // The design draws it in a 300 x 70 box; this is the same curve, resampled.
  const scale = width / 300;
  const at = (x: number, y: number): string => `${round(left + x * scale)} ${round(top + y * scale)}`;
  return {
    body:
      `<g fill="none" stroke="${palette.cream}" stroke-opacity="0.55" stroke-width="${round(4 * scale)}" stroke-linecap="round" stroke-linejoin="round">` +
      `<path d="M${at(20, 66)} C ${at(70, -4)}, ${at(150, -4)}, ${at(196, 52)}" stroke-dasharray="${round(2 * scale)} ${round(12 * scale)}"/>` +
      `<path d="M${at(186, 40)} L${at(196, 52)} L${at(202, 37)}"/>` +
      `</g>`,
    height: 70 * scale,
  };
};

/** The gold platform bar the wordmark stands on. */
const platformBar = (
  x: number,
  y: number,
  width: number,
  options: { readonly flat?: boolean; readonly palette?: LogoPalette } = {},
): string => {
  const palette = options.palette ?? BRAND;
  const height = 26;
  const border = 4;
  const radius = 14;
  const rect = (dy: number, fill: string, stroke: string | null): string =>
    `<rect x="${round(x + border / 2)}" y="${round(y + dy + border / 2)}" width="${round(width - border)}" height="${height - border}" rx="${radius - border / 2}" fill="${fill}"` +
    (stroke === null ? "" : ` stroke="${stroke}" stroke-width="${border}"`) +
    "/>";
  if (options.flat === true) return rect(0, palette.ink, null);
  // The ink shadow under it, then the bar itself with its ink border.
  return `${rect(6, palette.ink, palette.ink)}\n${rect(0, palette.gold, palette.ink)}`;
};

export interface PlatformOptions {
  /** The bounce arc above, which the design keeps for large sizes only. */
  readonly withArc?: boolean;
  /** One colour, for print and merch: ink letters, ink bar, no shadow. */
  readonly oneColour?: boolean;
  /** The words on the bar. "COSMIC JUMP" unless a section has its own. */
  readonly text?: string;
  /** The accessible name, when the words are not the default. */
  readonly title?: string;
  /** Which palette paints it. */
  readonly palette?: LogoPalette;
}

/** Logo B, "Platform": the everyday logo. */
export const platform = (font: Font, options: PlatformOptions = {}): Svg => {
  const size = 76;
  const oneColour = options.oneColour === true;
  const palette = options.palette ?? BRAND;
  const stroke = oneColour ? 0 : 11;
  const shadow = 7;
  const box = emptyBox();
  const line = layout(font, size, 1, { letters: letters(options.text ?? "COSMIC JUMP"), baseline: 0 }, box);

  const pad = stroke / 2 + 2;
  const inkLeft = box.minX - stroke / 2;
  const inkWidth = box.maxX - box.minX + stroke;
  const barTop = box.maxY + stroke / 2 + 14;

  const body: string[] = [];
  let top = box.minY - pad;

  if (options.withArc === true) {
    const height = arc(0, 0, inkWidth).height;
    top = box.minY - pad - height - 6;
    body.push(arc(inkLeft, top, inkWidth, palette).body);
  }

  if (oneColour) {
    body.push(line.paths.map((path) => `<path d="${path}" fill="${palette.ink}"/>`).join(""));
    body.push(platformBar(inkLeft, barTop, inkWidth, { flat: true, palette }));
  } else {
    body.push(painted("w", line.paths, stroke, shadow, palette));
    body.push(platformBar(inkLeft, barTop, inkWidth, { palette }));
  }

  const bottom = barTop + 26 + (oneColour ? 0 : 6) + 2;
  return document(
    { x: inkLeft - 2, y: top, width: inkWidth + 4, height: bottom - top },
    options.title ?? "Cosmic Jump",
    body.join("\n"),
  );
};

export interface BadgeOptions {
  /**
   * The small badge: no chevron, and a thinner outline.
   *
   * At 32 px the chevron and a 12 px letter outline come out as three grey
   * pixels, so the browser tab and the smallest app grid get the mark the
   * design draws for them - the disc and the monogram - rather than a
   * shrunken copy of the big one.
   */
  readonly small?: boolean;
  /** The monogram inside the disc. "CJ" unless a section has its own. */
  readonly monogram?: string;
  /** The accessible name, when the monogram is not the default. */
  readonly title?: string;
  /** Which palette paints it. */
  readonly palette?: LogoPalette;
}

/** The badge's drawing and the box it needs, so a tile can embed it. */
const badgeParts = (font: Font, options: BadgeOptions = {}): { body: string; view: ViewBox } => {
  const small = options.small === true;
  const palette = options.palette ?? BRAND;
  const radius = 115;
  const border = small ? 11 : 8;
  const drop = small ? 0 : 10;
  const stroke = small ? 9 : 12;
  const size = small ? 116 : 96;

  // The design stacks a chevron above the monogram inside the disc, with the
  // pair centred: the chevron takes its 30, the letters take what is left.
  // The gap is wider than the design's zero because these letters carry a
  // 12 px outline, and without it the chevron's feet touch the S.
  const chevronHeight = small ? 0 : 30;
  const gap = small ? 0 : 14;

  const box = emptyBox();
  const line = layout(font, size, 2, { letters: letters(options.monogram ?? "CJ"), baseline: 0 }, box);
  const inkHeight = box.maxY - box.minY + stroke;
  // Centre chevron and letters together, then put the letters under it.
  const stackTop = -(chevronHeight + gap + inkHeight) / 2;
  const shift = stackTop + chevronHeight + gap + stroke / 2 - box.minY;

  const letterGroup =
    `<g transform="translate(0 ${round(shift)})">` +
    `<g fill="none" stroke="${palette.ink}" stroke-width="${stroke}" stroke-linejoin="round">${line.paths
      .map((path) => `<path d="${path}"/>`)
      .join("")}</g>` +
    `<g fill="${palette.cream}">${line.paths.map((path) => `<path d="${path}"/>`).join("")}</g>` +
    `</g>`;

  const chevron = small
    ? ""
    : `<path d="M-26 ${round(stackTop + 26)} L0 ${round(stackTop + 4)} L26 ${round(stackTop + 26)}" fill="none" stroke="${palette.ink}" stroke-width="8" stroke-linecap="round" stroke-linejoin="round"/>`;

  const body = [
    drop === 0 ? "" : `<circle cx="0" cy="${drop}" r="${radius}" fill="${palette.ink}"/>`,
    `<circle cx="0" cy="0" r="${radius}" fill="${palette.gold}"/>`,
    `<circle cx="0" cy="0" r="${round(radius - border / 2)}" fill="none" stroke="${palette.ink}" stroke-width="${border}"/>`,
    chevron,
    letterGroup,
  ].filter((part) => part !== "");

  const pad = 2;
  return {
    body: body.join("\n"),
    view: {
      x: -radius - pad,
      y: -radius - pad,
      width: (radius + pad) * 2,
      height: (radius + pad) * 2 + drop,
    },
  };
};

/** Logo C, "Badge": the icon. */
export const badge = (font: Font, options: BadgeOptions = {}): Svg => {
  const parts = badgeParts(font, options);
  return document(parts.view, options.title ?? "Cosmic Jump", parts.body);
};

/**
 * The icon as a phone draws it: the badge on a navy tile.
 *
 * A home screen puts the icon on whatever wallpaper is there, so a gold disc
 * with nothing behind it floats. `safe` is the fraction of the tile the mark
 * keeps to, because a launcher may crop a maskable icon to any shape.
 */
export const tile = (font: Font, safe: number): Svg => {
  const side = 512;
  const parts = badgeParts(font);
  const scale = (side * safe) / Math.max(parts.view.width, parts.view.height);
  return document(
    { x: 0, y: 0, width: side, height: side },
    "Cosmic Jump",
    `<rect width="${side}" height="${side}" fill="${BRAND.navy}"/>\n` +
      `<g transform="translate(${side / 2} ${side / 2}) scale(${round(scale)}) ` +
      // The badge is centred on its disc, which sits above the middle of its
      // own box by half the drop shadow.
      `translate(0 ${round(-(parts.view.y + parts.view.height / 2))})">${parts.body}</g>`,
  );
};
