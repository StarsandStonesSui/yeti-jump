/**
 * The bundle check has to fail when it should, or it is theatre. These build
 * small pretend bundles and point it at them.
 */
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BAND_IDENTITIES, SCENE_SLUGS, SUMMIT_METRES } from "@cosmic-jump/bands";
import { describe, expect, it } from "vitest";
import { bundleNeedles, checkBundle, exemptedNeedles } from "../scripts/check-bundle.js";

const bundleOf = (files: Record<string, string>): string => {
  const dir = mkdtempSync(join(tmpdir(), "cosmic-jump-bundle-"));
  for (const [name, content] of Object.entries(files)) {
    const full = join(dir, name);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, content);
  }
  return dir;
};

describe("the bundle check", () => {
  it("passes a bundle that says nothing about the shape of the climb", () => {
    const report = checkBundle(
      bundleOf({
        "assets/index.js": "const a=1;console.log('climb');",
        "index.html": "<!doctype html><p>Every climb is its own column.</p>",
      }),
    );
    expect(report.failures).toEqual([]);
    expect(report.files).toBe(2);
    expect(report.checked).toBe(bundleNeedles().length);
  });

  it("catches a band name", () => {
    const report = checkBundle(bundleOf({ "assets/index.js": `const n="Starfield";` }));
    expect(report.failures).toHaveLength(1);
    expect(report.failures[0]).toContain("the name of band 11");
  });

  it("catches the band table's colours and weights", () => {
    const colours = checkBundle(bundleOf({ "assets/index.css": ".x{color:#4A5038}" }));
    expect(colours.failures.join(" ")).toContain("base colour");

    const weights = checkBundle(bundleOf({ "assets/index.js": "const w=[38, 68, 84, 100];" }));
    expect(weights.failures.join(" ")).toContain("platform weights");
  });

  it("catches the summit constants, by name and by value", () => {
    const named = checkBundle(bundleOf({ "assets/index.js": "export const SUMMIT_METRES=1;" }));
    expect(named.failures.join(" ")).toContain("SUMMIT_METRES by name");

    const valued = checkBundle(
      bundleOf({ "assets/index.js": `const y=-${SUMMIT_METRES * 10};` }),
    );
    expect(valued.failures.join(" ")).toContain("the summit height in pixels");
  });

  it("catches a scene slug, which would let anyone count the bands", () => {
    const report = checkBundle(
      bundleOf({ "assets/index.js": `fetch("/scene/${SCENE_SLUGS[4]}.json")` }),
    );
    expect(report.failures.join(" ")).toContain("scene name");
  });

  it("catches sequential names left in the public folder", () => {
    const report = checkBundle(
      bundleOf({ "assets/index.js": "const a=1;", "scene/b11.json": "{}" }),
    );
    expect(report.failures).toContain("scene/b11.json is a guessable, sequential name");
  });

  it("does not read the copied scene tree for band names", () => {
    // A band's own manifest carries that band's name. It sits at an opaque
    // name the client is told only when it gets there, which is the design.
    const report = checkBundle(
      bundleOf({
        "assets/index.js": "const a=1;",
        [`scene/${SCENE_SLUGS[10]}.json`]: '{"name":"Starfield","fallbackBase":"#050508"}',
      }),
    );
    expect(report.failures).toEqual([]);
  });

  /**
   * The soundtrack (prompt M1, ground rule 4). Three claims, and together
   * they are "the bundle holds no list of music files and no band count":
   * a music file may only be reached by a slug the client was told, the
   * development record that lists all eleven never ships, and the folder
   * itself cannot be walked.
   */
  describe("the soundtrack", () => {
    it("passes eleven tracks published at their bands' slugs", () => {
      const files: Record<string, string> = { "assets/index.js": "const a=1;" };
      for (const slug of SCENE_SLUGS) {
        files[`music/${slug}.mp3`] = "ID3";
        files[`music/${slug}.json`] = '{"loopStart":0.5,"loopEnd":90}';
      }
      const report = checkBundle(bundleOf(files));
      expect(report.failures).toEqual([]);
    });

    it("catches a track named after its band's number", () => {
      const report = checkBundle(
        bundleOf({ "assets/index.js": "const a=1;", "music/band_01.mp3": "ID3" }),
      );
      expect(report.failures).toContain(
        "music/band_01.mp3 is not a band's opaque slug, so it says there is a list",
      );
    });

    it("catches the loop record, which lists all eleven tracks in order", () => {
      const shipped = checkBundle(
        bundleOf({ "assets/index.js": "const a=1;", "music/loops.json": "{}" }),
      );
      expect(shipped.failures).toContain(
        "music/loops.json is not a band's opaque slug, so it says there is a list",
      );

      // And by name, wherever in the bundle it is mentioned: a client that
      // fetches it is as much of a leak as a build that copies it.
      const named = checkBundle(bundleOf({ "assets/index.js": `fetch("music/loops.json")` }));
      expect(named.failures.join(" ")).toContain("the soundtrack's loop record");
    });

    it("catches a sequential music path built in the bundle", () => {
      const report = checkBundle(
        bundleOf({ "assets/index.js": `const t="music/band_01.mp3";` }),
      );
      expect(report.failures.join(" ")).toContain("a sequential music file name");
    });

    it("does not mind a track's own loop points, which say nothing", () => {
      // Two numbers at an opaque name. They are the whole of what travels
      // with a track, which is why they can travel with it at all.
      const report = checkBundle(
        bundleOf({
          "assets/index.js": "const a=1;",
          [`music/${SCENE_SLUGS[10]}.json`]: '{"loopStart":0.5,"loopEnd":90.5}',
        }),
      );
      expect(report.failures).toEqual([]);
    });
  });

  it("insists the landing page is in the build, so it was really checked", () => {
    // Phase 3J, ground rule 3. The check walks what it finds, so a page that
    // stopped being built would pass by not being there.
    const both = checkBundle(
      bundleOf({ "index.html": "<!doctype html>", "play.html": "<!doctype html>" }),
      { pages: ["index.html", "play.html"] },
    );
    expect(both.failures).toEqual([]);

    const missing = checkBundle(bundleOf({ "play.html": "<!doctype html>" }), {
      pages: ["index.html", "play.html"],
    });
    expect(missing.failures).toEqual([
      "index.html is not in the build, so it was never checked",
    ]);
  });

  it("exempts the brand's colours, and only those, and says which", () => {
    /**
     * The owner settled this when the landing page was built: the brand's
     * platform gold is also the top band's accent, and a colour printed on
     * every page cannot be evidence of anything.
     *
     * This test is the guard on that exemption. If the brand palette ever
     * grew to cover a second band's colour, the band table would quietly
     * stop being guarded in one more place - and this fails instead.
     */
    const exempt = exemptedNeedles();
    expect(exempt.map((needle) => `${needle.what} (${needle.find})`)).toEqual([
      "band 11's accent colour (#ffc24b)",
    ]);

    // It covers colours and nothing else: the band's name is still a needle.
    const names = bundleNeedles().filter((needle) => needle.what.includes("the name of band"));
    expect(names).toHaveLength(BAND_IDENTITIES.length);
    const report = checkBundle(bundleOf({ "assets/index.css": ".x{color:#ffc24b}" }));
    expect(report.failures).toEqual([]);
  });
});
