/**
 * Yeti Jump's wordmarks (amendment 6, decision D).
 *
 * The same claims the main kit is held to, for the section's three files:
 * they are committed, they need no font installed, they are what the builder
 * produces, and the colours in the stylesheets are the colours in the
 * drawings. A re-skin that drifted from its own palette would be the most
 * likely way for this to go wrong and the least likely to be noticed.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BOUNCE_BOTTOM, BRAND, YETI, YETI_TOP, badge, bounce, platform } from "../src/brand.js";
import { readFont } from "../src/glyphs.js";
import { ROOT } from "../src/paths.js";

const KIT = join(ROOT, "brand/yeti");
const SITE = join(ROOT, "packages/client/public/brand/yeti");
const LOGOS = ["logo-bounce.svg", "logo-platform.svg", "badge.svg"];

const font = readFont(join(ROOT, "assets/fonts/LilitaOne-Regular.ttf"));

describe("the Yeti Jump kit", () => {
  it("ships the three files the section draws, in the kit and on the site", () => {
    for (const name of LOGOS) {
      expect(existsSync(join(KIT, name)), `brand/yeti/${name}`).toBe(true);
      expect(readFileSync(join(SITE, name), "utf8")).toBe(readFileSync(join(KIT, name), "utf8"));
    }
    // The share picture a link to /yeti unfurls into. Cosmic Jump's would be the
    // wrong game, which is the whole reason this one exists.
    expect(existsSync(join(SITE, "share-1200x630.jpg"))).toBe(true);
  });

  it("draws them with outlines, so none of them needs a font installed", () => {
    for (const name of LOGOS) {
      const svg = readFileSync(join(KIT, name), "utf8");
      expect(svg, name).not.toMatch(/<text[\s>]/);
      expect(svg, name).not.toMatch(/font-family|font-size|@font-face/);
      const withoutNamespace = svg.replace(/xmlns="[^"]*"/g, "");
      expect(withoutNamespace, name).not.toMatch(/https?:|url\(/);
      expect(svg.match(/<path /g)?.length ?? 0, name).toBeGreaterThan(0);
      // Each one says what it is, which is what a screen reader reads out.
      expect(svg, name).toContain("<title>Yeti Jump</title>");
    }
  });

  it("builds the same files it ships", () => {
    expect(bounce(font, { top: YETI_TOP, bottom: BOUNCE_BOTTOM, title: "Yeti Jump", palette: YETI }).svg).toBe(
      readFileSync(join(KIT, "logo-bounce.svg"), "utf8"),
    );
    expect(platform(font, { text: "YETI JUMP", title: "Yeti Jump", palette: YETI }).svg).toBe(
      readFileSync(join(KIT, "logo-platform.svg"), "utf8"),
    );
    expect(badge(font, { monogram: "YJ", title: "Yeti Jump", palette: YETI }).svg).toBe(
      readFileSync(join(KIT, "badge.svg"), "utf8"),
    );
  });

  it("leaves Cosmic Jump's own logos untouched", () => {
    // The palette is an argument with a default, so the obvious way to break
    // this would be to change the default. These are the files the main kit's
    // own test compares against; this says the section did not move them.
    expect(bounce(font).svg).toBe(readFileSync(join(ROOT, "brand/logo-bounce.svg"), "utf8"));
    expect(platform(font).svg).toBe(readFileSync(join(ROOT, "brand/logo-platform.svg"), "utf8"));
    expect(badge(font).svg).toBe(readFileSync(join(ROOT, "brand/badge.svg"), "utf8"));
  });

  it("defines each colour once, with the stylesheets and the drawings agreeing", () => {
    // The same arrangement `brand.css` and `BRAND` have: a stylesheet cannot
    // import TypeScript, so a test holds the two together. Both stylesheets
    // carry the palette - the landing page's and the game screens' - and both
    // have to agree with the drawings.
    const landing = readFileSync(join(ROOT, "packages/client/src/landing/yeti.css"), "utf8");
    const screens = readFileSync(join(ROOT, "packages/client/src/style.css"), "utf8");
    for (const [name, value] of Object.entries(YETI)) {
      const token = `--${name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`;
      expect(landing, `landing ${token}`).toContain(`${token}: ${value.toLowerCase()};`);
      expect(screens, `screens ${token}`).toContain(`${token}: ${value.toLowerCase()};`);
    }
  });

  it("is a different palette from Cosmic Jump's, in every colour that is seen", () => {
    // A re-skin that quietly kept the navy and the gold would look like a bug
    // report rather than a collaboration.
    for (const key of ["navy", "gold", "cream", "panel", "text"] as const) {
      expect(YETI[key], key).not.toBe(BRAND[key]);
    }
  });
});
