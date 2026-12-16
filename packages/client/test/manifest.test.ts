import { describe, expect, it } from "vitest";
import { ART_IGNORE, ignoresProp, propIgnored } from "../src/scene/ignored.js";
import { LAYER_DEFAULTS, parseManifest } from "../src/scene/manifest.js";

const minimal = { fallbackBase: "#3E4436", accent: "#C9723A" };

describe("band manifests", () => {
  it("accepts the full form from the amendment", () => {
    const parsed = parseManifest({
      band: 3,
      name: "Autumn Squall",
      fallbackBase: "#3E4436",
      accent: "#C9723A",
      platformSet: "storm",
      layers: [
        { id: "sky", src: "b04/sky.webp", parallax: 0, tile: false },
        { id: "far", src: "b04/far.webp", parallax: 0.15, tile: true, tileHeight: 1280 },
        { id: "mid", src: "b04/mid.webp", parallax: 0.4, tile: true, tileHeight: 1024 },
        { id: "near", src: "b04/near.webp", parallax: 0.75, tile: true, tileHeight: 768 },
        {
          id: "fore",
          src: "b04/fore.webp",
          parallax: 1.15,
          tile: true,
          tileHeight: 1024,
          opacity: 0.85,
          drawOverPlayer: true,
        },
      ],
      props: [
        { src: "b04/prop_cabin.webp", metres: 1720, x: 240, layer: "mid" },
        { src: "b04/prop_mast.webp", metres: 1880, x: 60 },
      ],
    });

    expect(parsed.band).toBe(3);
    expect(parsed.platformSet).toBe("storm");
    expect(parsed.layers).toHaveLength(5);
    expect(parsed.layers[4]?.drawOverPlayer).toBe(true);
    expect(parsed.props).toHaveLength(2);
    expect(parsed.props[1]?.layer).toBe("mid");
  });

  it("renders a flat band from only a base and an accent", () => {
    const parsed = parseManifest(minimal);
    expect(parsed.layers).toEqual([]);
    expect(parsed.props).toEqual([]);
    expect(parsed.fallbackBase).toBe("#3E4436");
    expect(parsed.band).toBe(0);
  });

  it("fills in the layer defaults from the amendment's table", () => {
    const parsed = parseManifest({ ...minimal, layers: [{ id: "fore" }] });
    const fore = parsed.layers[0];
    expect(fore?.parallax).toBe(LAYER_DEFAULTS.fore.parallax);
    expect(fore?.tile).toBe(true);
    expect(fore?.opacity).toBe(0.85);
    expect(fore?.drawOverPlayer).toBe(true);
    expect(fore?.src).toBeNull();
  });

  describe("fails loudly", () => {
    const bad = (value: unknown): string => {
      try {
        parseManifest(value, "b04.json");
        return "no error";
      } catch (error) {
        return (error as Error).message;
      }
    };

    it("on a missing or malformed colour", () => {
      expect(bad({ accent: "#C9723A" })).toMatch(/fallbackBase: expected a #rrggbb colour/);
      expect(bad({ fallbackBase: "green", accent: "#C9723A" })).toMatch(/expected a #rrggbb/);
    });

    it("on an unknown layer id", () => {
      expect(bad({ ...minimal, layers: [{ id: "background" }] })).toMatch(
        /b04.json.layers\[0\]: id must be one of sky, far, mid, near, fore/,
      );
    });

    it("on a duplicated layer", () => {
      expect(bad({ ...minimal, layers: [{ id: "mid" }, { id: "mid" }] })).toMatch(
        /duplicate layer mid/,
      );
    });

    it("on an out of range parallax or opacity", () => {
      expect(bad({ ...minimal, layers: [{ id: "mid", parallax: 9 }] })).toMatch(/out of range: 9/);
      expect(bad({ ...minimal, layers: [{ id: "mid", opacity: 4 }] })).toMatch(
        /must be between 0 and 1/,
      );
    });

    it("on a tiling layer with no height", () => {
      expect(bad({ ...minimal, layers: [{ id: "mid", tile: true, tileHeight: 0 }] })).toMatch(
        /a tiling layer needs a positive height/,
      );
    });

    it("on a prop with no source or altitude", () => {
      expect(bad({ ...minimal, props: [{ metres: 10, x: 0 }] })).toMatch(/a prop needs a source/);
      expect(bad({ ...minimal, props: [{ src: "p.webp", x: 0 }] })).toMatch(
        /props\[0\].metres: expected a finite number/,
      );
    });

    it("on something that is not a manifest at all", () => {
      expect(bad("nonsense")).toMatch(/b04.json: expected an object/);
      expect(bad({ ...minimal, layers: "no" })).toMatch(/layers: expected an array/);
    });
  });

  it("ships one manifest per band, at its opaque name, with every file it declares", async () => {
    const { existsSync, readFileSync } = await import("node:fs");
    const { SCENE_SLUGS } = await import("@cosmic-jump/bands");
    const dir = "packages/client/public/scene";

    // By slug rather than by listing the folder: a numbered listing is the
    // disclosure amendment 4.2.2 removed, and a test that walked one would
    // quietly bring it back the moment anyone reintroduced it.
    for (const [index, slug] of SCENE_SLUGS.entries()) {
      const file = `${slug}.json`;
      expect(existsSync(`${dir}/${file}`), file).toBe(true);
      const parsed = parseManifest(JSON.parse(readFileSync(`${dir}/${file}`, "utf8")), file);
      expect(parsed.band).toBe(index);
      // A band either has no art yet (every layer on the placeholder renderer)
      // or has art from the pipeline, in which case every file it names is real:
      // a manifest pointing at a missing image renders the fallback forever.
      for (const layer of parsed.layers) {
        if (layer.src !== null) expect(existsSync(`${dir}/${layer.src}`), `${file}: ${layer.src}`).toBe(true);
      }
      for (const prop of parsed.props) expect(existsSync(`${dir}/${prop.src}`), `${file}: ${prop.src}`).toBe(true);
    }
  });
});

/**
 * The props are off (owner, 3 December 2026). The art stays delivered and the
 * manifests stay exactly as the pipeline wrote them: one JSON file decides
 * what the game draws, so turning the props back on is an edit to it and to
 * nothing else.
 */
describe("the art the game is told to ignore", () => {
  it("covers every prop the shipped manifests declare, and the stand-ins", async () => {
    const { readFileSync } = await import("node:fs");
    const { SCENE_SLUGS } = await import("@cosmic-jump/bands");
    const dir = "packages/client/public/scene";

    let declared = 0;
    for (const slug of SCENE_SLUGS) {
      const file = `${slug}.json`;
      const parsed = parseManifest(JSON.parse(readFileSync(`${dir}/${file}`, "utf8")), file);
      for (const prop of parsed.props) {
        declared += 1;
        expect(propIgnored(prop.src), `${file}: ${prop.src}`).toBe(true);
      }
    }
    // There is prop art to ignore, which is what makes the assertion above
    // worth making: a run that found none would pass having checked nothing.
    expect(declared).toBeGreaterThan(0);

    // A band with no delivered art drops two procedural stand-ins in. Those
    // are props too, and the climb may not show them either.
    expect(propIgnored("placeholder-0")).toBe(true);
    expect(propIgnored("placeholder-1")).toBe(true);
  });

  it("can name props one at a time once the blanket switch is off", () => {
    const rules = { allProps: false, props: ["b00/prop_kite.webp"] };
    expect(ignoresProp(rules, "b00/prop_kite.webp")).toBe(true);
    expect(ignoresProp(rules, "b00/prop_owl.webp")).toBe(false);
    expect(ignoresProp({ allProps: false, props: [] }, "b00/prop_kite.webp")).toBe(false);
    // And the blanket switch beats the list, in both directions.
    expect(ignoresProp({ allProps: true, props: [] }, "anything.webp")).toBe(true);
  });

  it("is the shipped list, with the props switched off", () => {
    expect(ART_IGNORE.allProps).toBe(true);
  });
});
