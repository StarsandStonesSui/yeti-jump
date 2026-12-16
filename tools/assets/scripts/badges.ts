/**
 * The badge art, from the owner's raw images to where the verifier can read it
 * (amendment 8.7.1, Y1).
 *
 *   pnpm badges:art
 *
 * **Where it must not go.** The processed badges may not land in
 * `packages/client/public`: that directory is the published site, and the
 * asset pipeline would publish them by doing exactly what it is for - which
 * would put the secret badge's picture at a guessable address, under its own
 * name, for anybody to find. They go to `packages/verifier/badges/` instead,
 * which the static handler cannot reach and no route reads except the one that
 * serves a badge at its opaque address.
 *
 * **Why they are copied at all.** `assets/raw` is excluded from the Docker
 * build context (it is most of the repository by weight), so the raw files are
 * not on the server. These are, they are a twentieth of the size, and they are
 * committed.
 *
 * `assets/raw` is **read and never written**, as everywhere else.
 */
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { ROOT } from "../src/paths.js";

const FROM = join(ROOT, "assets/raw/badges");
/** Inside the verifier, outside the served client. */
const OUT = join(ROOT, "packages/verifier/badges");

/**
 * 512 px square, which is the size a badge is ever drawn at twice over: the
 * profile's cabinet draws it at 120, a phone at two pixels per pixel, and Y2's
 * Sui Display will point a marketplace at the same file.
 */
const SIZE = 512;

const BADGES = ["yeti-climber-badge", "yeti-summit-badge"] as const;

const run = async (): Promise<void> => {
  mkdirSync(OUT, { recursive: true });
  for (const name of BADGES) {
    const from = join(FROM, `${name}.png`);
    if (!existsSync(from)) {
      console.log(`cosmic-jump: ${name}.png is not in assets/raw/badges yet - skipped.`);
      continue;
    }
    // Trimmed first: the art is drawn on a square canvas with a transparent
    // margin, and a badge with a margin reads as a smaller badge.
    const square = sharp(from)
      .trim()
      .resize(SIZE, SIZE, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } });

    /**
     * Both formats, deliberately.
     *
     * **WebP** is what a page is served - a tenth of the weight for a picture
     * drawn at 120 px - and **PNG** is kept beside it because Y2's Sui Display
     * points marketplaces, explorers and wallets at a file, and a PNG is the
     * format every one of them can draw.
     *
     * **The PNG is palette-quantised** (Y2 milestone 3). The art is flat
     * colour with hard outlines, so 256 colours is indistinguishable from
     * 32-bit and about a fifth of the weight - which matters once the file is
     * the one a wallet, an explorer and a marketplace each fetch over somebody
     * else's connection. It does not change what Walrus charges, because a
     * blob this small is under the minimum encoded unit either way.
     */
    const webp = await square
      .clone()
      .webp({ quality: 88 })
      .toFile(join(OUT, `${name}.webp`));
    const png = await square
      .clone()
      .png({ compressionLevel: 9, palette: true, quality: 95, effort: 10 })
      .toFile(join(OUT, `${name}.png`));
    console.log(
      `cosmic-jump: ${name} -> ${webp.width}x${webp.height}, ` +
        `${Math.round(webp.size / 1024)} KB webp and ${Math.round(png.size / 1024)} KB png`,
    );
  }
};

await run();
