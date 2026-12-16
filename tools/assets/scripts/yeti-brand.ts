/**
 * Yeti Jump's wordmarks (amendment 6, decision D).
 *
 *   pnpm brand:yeti
 *
 * The hackathon section needs a name over its own start screen and its own
 * landing page, and nothing else: it is a section of Cosmic Jump's site, so it
 * shares the site's favicon, home-screen icons and manifest. Three files,
 * drawn by exactly the functions that draw Cosmic Jump's three logos, with the
 * letters and the palette passed in - so the bounce, the tilts, the stroke
 * weights and the drop shadow are the same design, in ice and snow.
 *
 * Written to `brand/yeti/` (the kit the owner hands out) and to
 * `packages/client/public/brand/yeti/` (what the site serves), the way
 * `brand.ts` writes the main kit. Every file is committed, so publishing
 * never depends on an image library.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import sharp from "sharp";
import { BOUNCE_BOTTOM, DISPLAY_FONT, YETI, YETI_TOP, badge, bounce, platform } from "../src/brand.js";
import { readFont } from "../src/glyphs.js";
import { ROOT } from "../src/paths.js";

const KIT = join(ROOT, "brand/yeti");
const SITE = join(ROOT, "packages/client/public/brand/yeti");

const font = readFont(join(ROOT, DISPLAY_FONT));

const put = (file: string, body: Buffer | string): void => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, body);
  const size = typeof body === "string" ? Buffer.byteLength(body) : body.byteLength;
  console.log(`${String(Math.round(size / 102.4) / 10).padStart(7)} KB  ${file.slice(ROOT.length + 1).replace(/\\/g, "/")}`);
};

const files: [string, string][] = [
  // A, "Bounce": YETI over JUMP. The big title, over the landing hero and the
  // game's start screen.
  ["logo-bounce.svg", bounce(font, { top: YETI_TOP, bottom: BOUNCE_BOTTOM, title: "Yeti Jump", palette: YETI }).svg],
  // B, "Platform": one line on a bar. The nav and the footer.
  ["logo-platform.svg", platform(font, { text: "YETI JUMP", title: "Yeti Jump", palette: YETI }).svg],
  // C, "Badge": the disc with the monogram, beside the nav wordmark.
  ["badge.svg", badge(font, { monogram: "YJ", title: "Yeti Jump", palette: YETI }).svg],
];

for (const [name, svg] of files) {
  put(join(KIT, name), svg);
  put(join(SITE, name), svg);
}

// ------------------------------------------------------------ the share card

/**
 * The 1200 x 630 picture a link to `/yeti` unfurls into.
 *
 * The same recipe as the site's own share card: a sky behind a wash dark
 * enough to carry the letters, the wordmark over it, a climber standing on a
 * bar across the foot. One climber rather than three, because the section has
 * one - and the bar is ice rather than gold, for the same reason everything
 * else here is.
 */
const WIDTH = 1200;
const HEIGHT = 630;
const BAR = 16;

const rgb = (hex: string): { r: number; g: number; b: number } => ({
  r: Number.parseInt(hex.slice(1, 3), 16),
  g: Number.parseInt(hex.slice(3, 5), 16),
  b: Number.parseInt(hex.slice(5, 7), 16),
});

const sky = await sharp(join(ROOT, "assets/raw/b08/sky.png"))
  .resize(WIDTH, HEIGHT, { fit: "cover", position: "top", kernel: "lanczos3" })
  .toBuffer();

const logoWidth = 520;
const logo = bounce(font, { top: YETI_TOP, bottom: BOUNCE_BOTTOM, title: "Yeti Jump", palette: YETI });
const logoHeight = Math.round((logoWidth / logo.width) * logo.height);
const logoPng = await sharp(
  Buffer.from(logo.svg.replace(/ width="[\d.]+" height="[\d.]+"/, ` width="${logoWidth}" height="${logoHeight}"`)),
)
  .png()
  .toBuffer();

const lofiHeight = 360;
const lofi = await sharp(join(ROOT, "assets/raw/player/lofi_the_yeti/rising.png"))
  .trim({ threshold: 10 })
  .resize({ height: lofiHeight, kernel: "lanczos3" })
  .png()
  .toBuffer({ resolveWithObject: true });

const card = await sharp(sky)
  .composite([
    {
      input: {
        create: { width: WIDTH, height: HEIGHT, channels: 4, background: { ...rgb(YETI.navy), alpha: 0.5 } },
      },
      top: 0,
      left: 0,
    },
    { input: logoPng, top: Math.round((HEIGHT - logoHeight) / 2) - 40, left: 90 },
    {
      input: lofi.data,
      top: HEIGHT - BAR - lofiHeight,
      left: WIDTH - 110 - lofi.info.width,
    },
    {
      input: { create: { width: WIDTH, height: BAR, channels: 4, background: { ...rgb(YETI.gold), alpha: 1 } } },
      top: HEIGHT - BAR,
      left: 0,
    },
  ])
  .png({ compressionLevel: 9 })
  .toBuffer();

put(join(KIT, "share-1200x630.png"), card);
put(join(SITE, "share-1200x630.jpg"), await sharp(card).jpeg({ quality: 82 }).toBuffer());

// The kit's README, for whoever is handed the hackathon artwork.
put(
  join(KIT, "README.md"),
  [
    "# Yeti Jump logos",
    "",
    "Yeti Jump is the CLAY Hackathon section of Cosmic Jump: the same game, with",
    "Lofi the Yeti and his snowball, at `/yeti`.",
    "",
    "| File | Use it for |",
    "| --- | --- |",
    "| `logo-bounce.svg` | The big title: the landing hero and the game's start screen |",
    "| `logo-platform.svg` | The everyday logo: a header, a footer, a slide |",
    "| `badge.svg` | The round mark, beside the wordmark or on its own |",
    "| `share-1200x630.png` | What a link to the page unfurls into |",
    "",
    "## The colours",
    "",
    `- Glacier night (background): \`${YETI.navy.toUpperCase()}\``,
    `- Ice (buttons and accents): \`${YETI.gold.toUpperCase()}\``,
    `- Snow (letters): \`${YETI.cream.toUpperCase()}\``,
    `- Ink (outlines): \`${YETI.ink.toUpperCase()}\``,
    "",
    "They are the same values the site uses, defined in",
    "`tools/assets/src/brand.ts` as `YETI` and in",
    "`packages/client/src/landing/yeti.css` as CSS tokens.",
    "",
    "Rebuild every file here with `pnpm brand:yeti`. None of them needs a font",
    "installed: the letters are outlines, like Cosmic Jump's.",
    "",
  ].join("\n"),
);
