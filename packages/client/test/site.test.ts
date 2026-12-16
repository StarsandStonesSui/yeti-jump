/**
 * The site's settings file (Phase 3J, decisions E and G).
 *
 * It is edited by hand, by somebody who is not a programmer, and a build
 * reads it. So two things are worth holding: the file in the repository is
 * the shape the code expects, and a file that is wrong in any of the ways a
 * person edits one leaves the site exactly as safe as it was.
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULTS, SETTINGS_FILE, readSiteSettings, robotsTxt } from "../scripts/site-settings.js";

const fileWith = (body: string): string => {
  const file = join(mkdtempSync(join(tmpdir(), "cosmic-jump-settings-")), "site.settings.json");
  writeFileSync(file, body);
  return file;
};

describe("the site's settings", () => {
  it("reads the file the repository ships", () => {
    const settings = readSiteSettings(SETTINGS_FILE);
    // The play-test is invite-only, so nothing is listed and nothing is
    // linked yet. These are the values the owner changes, and the ones the
    // landing page's "Link coming soon" rows depend on.
    expect(settings.listOnSearchEngines).toBe(false);
    expect(settings.community).toEqual({ x: "", discord: "", telegram: "" });
    expect(settings.partnerEmail).toBe("");
    expect(settings.siteUrl).toMatch(/^https:\/\//);
  });

  it("falls back to the safe answer when the file is missing or broken", () => {
    expect(readSiteSettings(join(tmpdir(), "no-such-settings.json"))).toEqual(DEFAULTS);
    // A missing comma, which is how a hand-edited JSON file usually breaks.
    expect(readSiteSettings(fileWith('{ "partnerEmail": "a@b.c" "siteUrl": "x" }'))).toEqual(
      DEFAULTS,
    );
    expect(DEFAULTS.listOnSearchEngines).toBe(false);
  });

  it("only lists the site for a literal yes", () => {
    for (const value of ['"true"', "1", "null", '""', "{}"]) {
      const settings = readSiteSettings(fileWith(`{ "listOnSearchEngines": ${value} }`));
      expect(settings.listOnSearchEngines, value).toBe(false);
    }
    expect(readSiteSettings(fileWith('{ "listOnSearchEngines": true }')).listOnSearchEngines).toBe(
      true,
    );
  });

  it("tidies what was typed", () => {
    const settings = readSiteSettings(
      fileWith(
        JSON.stringify({
          siteUrl: "  https://example.test/  ",
          community: { x: " https://x.test/jump ", discord: 42, telegram: null },
          partnerEmail: " hello@example.test ",
        }),
      ),
    );
    // A trailing slash would double up in the link-preview addresses.
    expect(settings.siteUrl).toBe("https://example.test");
    expect(settings.community.x).toBe("https://x.test/jump");
    // Anything that is not text is the same as not filled in.
    expect(settings.community.discord).toBe("");
    expect(settings.community.telegram).toBe("");
    expect(settings.partnerEmail).toBe("hello@example.test");
  });

  it("asks search engines to stay away until the switch is turned", () => {
    const closed = robotsTxt(readSiteSettings(SETTINGS_FILE));
    expect(closed).toContain("User-agent: *");
    expect(closed).toContain("Disallow: /");
    expect(closed).not.toContain("Allow: /");

    const open = robotsTxt({ ...DEFAULTS, listOnSearchEngines: true });
    expect(open).toContain("Allow: /");
    // The feedback page is the owner's, listed or not.
    expect(open).toContain("Disallow: /admin");
  });
});
