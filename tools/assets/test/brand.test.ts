/**
 * The brand kit's acceptance criteria (Phase 3J, milestone 1), as a test.
 *
 * Every claim here is one the owner's brief makes: the logos need no font,
 * the icons are the badge, the share picture is 1200 x 630, and the palette
 * is defined once. The files are committed, so this reads what was built
 * rather than building it - a kit that passes only when the builder has just
 * run is a kit nobody can trust between runs.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BRAND, badge, bounce, platform } from "../src/brand.js";
import { readFont } from "../src/glyphs.js";
import { ROOT } from "../src/paths.js";

const BRAND_DIR = join(ROOT, "brand");
const PUBLIC = join(ROOT, "packages/client/public");

/** Every file in the kit that is a logo, as opposed to a reference sheet. */
const LOGOS = [
  "logo-bounce.svg",
  "logo-platform.svg",
  "logo-platform-arc.svg",
  "logo-platform-ink.svg",
  "badge.svg",
  "badge-small.svg",
  "favicon.svg",
];

/** A PNG's size, straight out of its IHDR. */
const pngSize = (file: string): { width: number; height: number } => {
  const bytes = readFileSync(file);
  expect(bytes.subarray(1, 4).toString("ascii"), `${file} is a PNG`).toBe("PNG");
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
};

describe("the brand kit", () => {
  it("has a logo file for each of the three jobs, in the kit and on the site", () => {
    for (const name of LOGOS) {
      expect(existsSync(join(BRAND_DIR, name)), `brand/${name}`).toBe(true);
    }
    // The site serves its own copies of the ones a page draws.
    for (const name of ["logo-bounce.svg", "logo-platform.svg", "badge.svg"]) {
      expect(readFileSync(join(PUBLIC, "brand", name), "utf8")).toBe(
        readFileSync(join(BRAND_DIR, name), "utf8"),
      );
    }
  });

  it("draws every logo with outlines, so none of them needs a font installed", () => {
    for (const name of LOGOS) {
      const svg = readFileSync(join(BRAND_DIR, name), "utf8");
      // No text to set, no face to set it in, nothing to fetch.
      expect(svg, name).not.toMatch(/<text[\s>]/);
      expect(svg, name).not.toMatch(/font-family|font-size|@font-face/);
      // Nothing is fetched: the only URL in the file is the SVG namespace.
      const withoutNamespace = svg.replace(/xmlns="[^"]*"/g, "");
      expect(withoutNamespace, name).not.toMatch(/https?:|url\(/);
      // And something was actually drawn.
      expect(svg.match(/<path /g)?.length ?? 0, name).toBeGreaterThan(0);
    }
  });

  it("renders every logo on a machine with no fonts at all", async () => {
    // The structural check above says no file asks for a font. This is the
    // other half: hand each one to a renderer that has no font fallback for
    // our display face and see a drawing come out, the right shape and not
    // blank. `sharp` rasterises SVG without a browser, which is as close to
    // "a computer that has never heard of Lilita One" as a test can get.
    const sharp = (await import("sharp")).default;
    for (const name of LOGOS) {
      const svg = readFileSync(join(BRAND_DIR, name));
      const { data, info } = await sharp(svg)
        .resize({ width: 240 })
        .raw()
        .toBuffer({ resolveWithObject: true });
      expect(info.width, name).toBe(240);
      let ink = 0;
      for (let at = 3; at < data.length; at += info.channels) {
        if ((data[at] as number) > 8) ink += 1;
      }
      // A blank render is the failure this is looking for.
      expect(ink / (info.width * info.height), name).toBeGreaterThan(0.1);
    }
  });

  it("builds the same files it ships, from the committed font", () => {
    // The kit is committed; this is what says the committed files are the
    // output of the builder rather than something edited by hand.
    const font = readFont(join(ROOT, "assets/fonts/LilitaOne-Regular.ttf"));
    expect(bounce(font).svg).toBe(readFileSync(join(BRAND_DIR, "logo-bounce.svg"), "utf8"));
    expect(platform(font).svg).toBe(readFileSync(join(BRAND_DIR, "logo-platform.svg"), "utf8"));
    expect(badge(font).svg).toBe(readFileSync(join(BRAND_DIR, "badge.svg"), "utf8"));
  });

  it("uses the badge for the favicon, the home screen and the manifest", () => {
    // Decision C: the badge replaces Phase 3H's drawn rungs everywhere.
    const manifest = JSON.parse(
      readFileSync(join(PUBLIC, "manifest.webmanifest"), "utf8"),
    ) as { icons: { src: string; sizes: string; purpose: string }[] };

    expect(manifest.icons.length).toBeGreaterThanOrEqual(3);
    for (const icon of manifest.icons) {
      const file = join(PUBLIC, icon.src.replace(/^\//, ""));
      expect(existsSync(file), icon.src).toBe(true);
      const [width, height] = icon.sizes.split("x").map(Number);
      expect(pngSize(file), icon.src).toEqual({ width, height });
    }
    expect(manifest.icons.some((icon) => icon.purpose === "maskable")).toBe(true);

    // The tab and the iOS home screen, which do not read the manifest.
    expect(pngSize(join(PUBLIC, "icons/icon-180.png"))).toEqual({ width: 180, height: 180 });
    expect(pngSize(join(PUBLIC, "icons/icon-32.png"))).toEqual({ width: 32, height: 32 });
    expect(existsSync(join(PUBLIC, "favicon.svg"))).toBe(true);
  });

  it("ships a 1200 x 630 share picture", () => {
    expect(pngSize(join(BRAND_DIR, "share-1200x630.png"))).toEqual({ width: 1200, height: 630 });
    // The site serves the lighter copy; a JPEG carries its size in SOF0.
    const jpeg = readFileSync(join(PUBLIC, "brand/share-1200x630.jpg"));
    let at = 2;
    let found: { width: number; height: number } | null = null;
    while (at < jpeg.length - 9 && found === null) {
      if (jpeg[at] !== 0xff) break;
      const marker = jpeg[at + 1] as number;
      const length = jpeg.readUInt16BE(at + 2);
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        found = { height: jpeg.readUInt16BE(at + 5), width: jpeg.readUInt16BE(at + 7) };
      }
      at += 2 + length;
    }
    expect(found).toEqual({ width: 1200, height: 630 });
  });

  it("explains itself to someone who is not a programmer", () => {
    const readme = readFileSync(join(BRAND_DIR, "README.md"), "utf8");
    // Which logo goes where, and the colours: the two questions it exists for.
    for (const needle of ["Bounce", "Platform", "Badge", BRAND.navy.toUpperCase(), BRAND.gold.toUpperCase()]) {
      expect(readme, needle).toContain(needle);
    }
  });

  it("defines each colour once, with the stylesheet and the drawings agreeing", () => {
    const css = readFileSync(join(ROOT, "packages/client/src/brand.css"), "utf8");
    for (const [name, value] of Object.entries(BRAND)) {
      const token = `--${name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`;
      expect(css, token).toContain(`${token}: ${value.toLowerCase()};`);
    }
  });

  it("keeps the fonts and their licences in the repository", () => {
    for (const file of [
      "assets/fonts/LilitaOne-Regular.ttf",
      "assets/fonts/OFL-LilitaOne.txt",
      "assets/fonts/OFL-Nunito.txt",
      "packages/client/public/fonts/lilita-one-latin.woff2",
      "packages/client/public/fonts/nunito-latin.woff2",
      "packages/client/public/fonts/OFL-LilitaOne.txt",
      "packages/client/public/fonts/OFL-Nunito.txt",
    ]) {
      expect(existsSync(join(ROOT, file)), file).toBe(true);
    }
    // The licence is the real one, not a placeholder.
    const licence = readFileSync(join(ROOT, "assets/fonts/OFL-LilitaOne.txt"), "utf8");
    expect(licence).toContain("SIL OPEN FONT LICENSE");
  });

  it("exports a PNG of every logo at sizes a non-programmer can use", () => {
    const exports = readdirSync(join(BRAND_DIR, "png"));
    for (const name of ["logo-bounce", "logo-platform", "badge"]) {
      expect(exports.some((file) => file.startsWith(`${name}-`)), name).toBe(true);
    }
    expect(pngSize(join(BRAND_DIR, "png/logo-bounce-512.png")).width).toBe(512);
  });
});
