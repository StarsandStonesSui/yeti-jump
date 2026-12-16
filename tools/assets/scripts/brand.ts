/**
 * Builds the brand kit (Phase 3J, milestone 1).
 *
 *   pnpm brand
 *
 * Writes `brand/` at the repository root - the kit the owner hands to anyone
 * who needs the logo - and the copies the site itself serves, under
 * `packages/client/public/`. Run by hand, like `pnpm icons` before it: every
 * file it writes is committed, so publishing never depends on an image
 * library.
 *
 * The letters are outlines, from `src/brand.ts` and `src/glyphs.ts`, so no
 * file here names a font. The share picture is the one thing that reads art:
 * it composes the hero sky and three climbers from `assets/raw` and
 * `assets/player/master`, which it only ever reads (ground rule 7).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import sharp from "sharp";
import { BRAND, DISPLAY_FONT, badge, bounce, platform, tile } from "../src/brand.js";
import { readFont } from "../src/glyphs.js";
import { ROOT } from "../src/paths.js";

const BRAND_DIR = join(ROOT, "brand");
const PUBLIC = join(ROOT, "packages/client/public");
const SITE_BRAND = join(PUBLIC, "brand");
const ICONS = join(PUBLIC, "icons");

const font = readFont(join(ROOT, DISPLAY_FONT));

const written: string[] = [];

const put = (file: string, body: Buffer | string): void => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, body);
  const size = typeof body === "string" ? Buffer.byteLength(body) : body.byteLength;
  written.push(`${String(Math.round(size / 102.4) / 10).padStart(7)} KB  ${file.slice(ROOT.length + 1).replace(/\\/g, "/")}`);
};

/**
 * The same drawing at a chosen width, in pixels.
 *
 * Rewriting the `width` and `height` attributes makes the renderer draw the
 * vectors at that size, which is not the same as rendering it small and
 * scaling the pixels up.
 */
const atWidth = (svg: string, width: number, height: number): string =>
  svg.replace(/ width="[\d.]+" height="[\d.]+"/, ` width="${width}" height="${Math.round(height)}"`);

const png = async (svg: { svg: string; width: number; height: number }, width: number): Promise<Buffer> => {
  const height = (width / svg.width) * svg.height;
  return sharp(Buffer.from(atWidth(svg.svg, width, height)))
    .png({ compressionLevel: 9 })
    .toBuffer();
};

/** A square PNG: the icons, which a launcher wants exactly square. */
const square = async (svg: { svg: string; width: number; height: number }, side: number): Promise<Buffer> =>
  sharp(Buffer.from(atWidth(svg.svg, side, (side / svg.width) * svg.height)))
    .resize(side, side, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .png({ compressionLevel: 9 })
    .toBuffer();

// ------------------------------------------------------------------ the logos

const logoA = bounce(font);
const logoB = platform(font);
const logoBArc = platform(font, { withArc: true });
const logoBInk = platform(font, { oneColour: true });
const logoC = badge(font);
const logoCSmall = badge(font, { small: true });

const svgs: [string, { svg: string; width: number; height: number }][] = [
  ["logo-bounce.svg", logoA],
  ["logo-platform.svg", logoB],
  ["logo-platform-arc.svg", logoBArc],
  ["logo-platform-ink.svg", logoBInk],
  ["badge.svg", logoC],
  ["badge-small.svg", logoCSmall],
];

for (const [name, svg] of svgs) {
  put(join(BRAND_DIR, name), svg.svg);
  put(join(SITE_BRAND, name), svg.svg);
}

// ------------------------------------------------------------- the PNG exports

for (const [name, svg, widths] of [
  ["logo-bounce", logoA, [512, 1024, 2048]],
  ["logo-platform", logoB, [512, 1024, 2048]],
  ["logo-platform-arc", logoBArc, [1024]],
  ["badge", logoC, [512, 1024]],
] as [string, typeof logoA, number[]][]) {
  for (const width of widths) {
    put(join(BRAND_DIR, "png", `${name}-${width}.png`), await png(svg, width));
  }
}

// --------------------------------------------------------------- the icon set

/**
 * The badge is the icon everywhere (decision C), replacing Phase 3H's drawn
 * rungs. The plain icons keep a small margin; the maskable one keeps a wide
 * one, because a launcher may crop it to a circle.
 */
const plainTile = tile(font, 0.82);
const maskableTile = tile(font, 0.62);

const icons: [string, { svg: string; width: number; height: number }, number][] = [
  ["icon-192.png", plainTile, 192],
  ["icon-512.png", plainTile, 512],
  ["icon-maskable-512.png", maskableTile, 512],
  // iOS, which does not read the manifest's icons.
  ["icon-180.png", plainTile, 180],
  // The browser tab, where the chevron and the thick outline would be mush.
  ["icon-32.png", logoCSmall, 32],
  ["icon-16.png", logoCSmall, 16],
];

for (const [name, svg, side] of icons) {
  const body = await square(svg, side);
  put(join(ICONS, name), body);
  put(join(BRAND_DIR, "icons", name), body);
}

// The tab icon a modern browser prefers: one file, every size.
put(join(PUBLIC, "favicon.svg"), logoCSmall.svg);
put(join(BRAND_DIR, "favicon.svg"), logoCSmall.svg);

// ------------------------------------------------------------ the share picture

/**
 * The 1200 x 630 picture a link unfurls into on X, Discord and messaging
 * apps: logo A over a bright sky, with three climbers standing on the
 * bottom edge.
 */
const SHARE_WIDTH = 1200;
const SHARE_HEIGHT = 630;

const climber = async (file: string, height: number): Promise<{ body: Buffer; width: number }> => {
  const trimmed = await sharp(join(ROOT, file))
    .trim({ threshold: 10 })
    .resize({ height, kernel: "lanczos3" })
    .png()
    .toBuffer({ resolveWithObject: true });
  return { body: trimmed.data, width: trimmed.info.width };
};

const shareSky = await sharp(join(ROOT, "assets/raw/b01/sky.png"))
  .resize(SHARE_WIDTH, SHARE_HEIGHT, { fit: "cover", position: "top", kernel: "lanczos3" })
  .toBuffer();

const shareLogo = await png(logoA, 560);
const shareLogoHeight = Math.round((560 / logoA.width) * logoA.height);

/** The gold bar the climbers stand on, across the foot of the picture. */
const SHARE_BAR = 16;

const cast = [
  { file: "assets/player/master/ninja_frog/rising.png", height: 300, from: "left" as const },
  { file: "assets/player/master/clown_tree/neutral.png", height: 320, from: "right" as const },
  { file: "assets/player/master/millhouse/neutral.png", height: 250, from: "right" as const },
];

const overlays: sharp.OverlayOptions[] = [
  {
    input: {
      create: {
        width: SHARE_WIDTH,
        height: SHARE_HEIGHT,
        channels: 4,
        // The sky is bright, and cream letters on it need the night behind them.
        background: { r: 0x0d, g: 0x12, b: 0x30, alpha: 0.46 },
      },
    },
    top: 0,
    left: 0,
  },
];

// Laid out from the two edges inwards, so nobody is clipped and nobody
// stands in front of anybody else.
let fromLeft = 56;
let fromRight = SHARE_WIDTH - 56;
for (const member of cast) {
  const drawn = await climber(member.file, member.height);
  const left = member.from === "left" ? fromLeft : fromRight - drawn.width;
  if (member.from === "left") fromLeft = left + drawn.width + 28;
  else fromRight = left - 28;
  overlays.push({
    input: drawn.body,
    top: SHARE_HEIGHT - SHARE_BAR - member.height,
    left: Math.max(0, Math.round(left)),
  });
}

overlays.push({
  input: shareLogo,
  top: Math.round((SHARE_HEIGHT - shareLogoHeight) / 2) - 70,
  left: Math.round((SHARE_WIDTH - 560) / 2),
});

// A gold platform bar across the foot of the picture, so the climbers stand
// on something and the frame reads as the game.
overlays.push({
  input: {
    create: {
      width: SHARE_WIDTH,
      height: SHARE_BAR,
      channels: 4,
      background: { r: 0xff, g: 0xc2, b: 0x4b, alpha: 1 },
    },
  },
  top: SHARE_HEIGHT - SHARE_BAR,
  left: 0,
});

const sharePicture = sharp(shareSky).composite(overlays);
const share = await sharePicture.png({ compressionLevel: 9 }).toBuffer();
/**
 * The same picture as a JPEG, which is what the site serves.
 *
 * A sky in PNG is three quarters of a megabyte; nobody but a link preview
 * ever fetches it, but there is no reason to make them wait. The PNG stays
 * in the kit as the master copy.
 */
const shareJpeg = await sharp(shareSky)
  .composite(overlays)
  .jpeg({ quality: 84, chromaSubsampling: "4:4:4", mozjpeg: true })
  .toBuffer();

for (const body of [share, shareJpeg]) {
  const meta = await sharp(body).metadata();
  if (meta.width !== SHARE_WIDTH || meta.height !== SHARE_HEIGHT) {
    throw new Error(`the share picture came out ${meta.width}x${meta.height}`);
  }
}

put(join(BRAND_DIR, "share-1200x630.png"), share);
put(join(BRAND_DIR, "share-1200x630.jpg"), shareJpeg);
put(join(SITE_BRAND, "share-1200x630.jpg"), shareJpeg);

// ------------------------------------------------------------------- the swatch

/** The palette as a picture, for anyone matching a colour by eye. */
const swatch = (): string => {
  const entries = Object.entries(BRAND);
  const cell = 120;
  const columns = 6;
  const rows = Math.ceil(entries.length / columns);
  const parts = entries.map(([name, colour], index) => {
    const x = (index % columns) * cell;
    const y = Math.floor(index / columns) * cell;
    return (
      `<rect x="${x}" y="${y}" width="${cell}" height="${cell}" fill="${colour}" stroke="${BRAND.ink}" stroke-width="2"/>` +
      `<text x="${x + 10}" y="${y + cell - 28}" font-size="13" fill="${BRAND.cream}" style="mix-blend-mode:difference">${name}</text>` +
      `<text x="${x + 10}" y="${y + cell - 12}" font-size="13" fill="${BRAND.cream}" style="mix-blend-mode:difference">${colour}</text>`
    );
  });
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${columns * cell}" height="${rows * cell}" viewBox="0 0 ${columns * cell} ${rows * cell}" font-family="sans-serif">` +
    `<rect width="100%" height="100%" fill="${BRAND.navy}"/>${parts.join("")}</svg>\n`
  );
};

put(join(BRAND_DIR, "palette.svg"), swatch());

console.log("cosmic-jump: brand kit written.");
for (const line of written) console.log(line);
