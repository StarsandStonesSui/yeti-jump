/**
 * The site's settings file (Phase 3J, decisions E and G).
 *
 * One file at the top of the repository, `site.settings.json`, holds the four
 * things the owner will want to change without a programmer: the three
 * community links, the partner contact, the address the site lives at, and
 * whether search engines may list it yet.
 *
 * It is read in two places and this module is both of their source:
 *
 * - **At build time**, by the Vite plugin in `vite.config.ts`, which writes
 *   `robots.txt`, puts the `noindex` meta in the pages while the play-test is
 *   invite-only, and makes the link-preview addresses absolute.
 * - **In the browser**, by `src/landing/landing.ts`, which turns a filled-in
 *   community row into a real link. The file is copied into the build and
 *   fetched from `/site.settings.json`, so the page can be told about a new
 *   link without being rebuilt by hand.
 *
 * A missing or broken file is not an error: the defaults are the invite-only
 * play-test's own settings - nothing listed, nothing linked - which is the
 * safe way round.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

/** `site.settings.json`, at the repository root. */
export const SETTINGS_FILE = resolve(here, "../../../site.settings.json");

export interface SiteSettings {
  /** Where the site lives, for the link preview's absolute addresses. */
  readonly siteUrl: string;
  /** Decision G: off while the play-test is invite-only. */
  readonly listOnSearchEngines: boolean;
  readonly community: {
    readonly x: string;
    readonly discord: string;
    readonly telegram: string;
  };
  readonly partnerEmail: string;
}

export const DEFAULTS: SiteSettings = {
  siteUrl: "",
  listOnSearchEngines: false,
  community: { x: "", discord: "", telegram: "" },
  partnerEmail: "",
};

const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

/** Reads the file, filling in anything missing. Never throws. */
export const readSiteSettings = (file: string = SETTINGS_FILE): SiteSettings => {
  let raw: Record<string, unknown> = {};
  try {
    raw = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  } catch {
    return DEFAULTS;
  }
  const community = (raw["community"] ?? {}) as Record<string, unknown>;
  return {
    siteUrl: text(raw["siteUrl"]).replace(/\/+$/, ""),
    // Anything but a literal `true` leaves the site unlisted.
    listOnSearchEngines: raw["listOnSearchEngines"] === true,
    community: {
      x: text(community["x"]),
      discord: text(community["discord"]),
      telegram: text(community["telegram"]),
    },
    partnerEmail: text(raw["partnerEmail"]),
  };
};

/**
 * What `robots.txt` says, which is decision G's one switch.
 *
 * While the play-test is invite-only the whole site asks not to be listed -
 * there is nothing on the other side of the invite gate for a search engine,
 * and a half-finished game in a results page is worse than no game at all.
 * The admin page is refused either way, as it has been since Phase 3H.
 */
export const robotsTxt = (settings: SiteSettings): string => {
  if (!settings.listOnSearchEngines) {
    return [
      "# The play-test is invite-only, so nothing here is listed.",
      "# Turn listing on by setting listOnSearchEngines to true in",
      "# site.settings.json, then publishing.",
      "User-agent: *",
      "Disallow: /",
      "",
    ].join("\n");
  }
  return [
    "User-agent: *",
    "Allow: /",
    "# The feedback page is the owner's, and is password-protected anyway.",
    "Disallow: /admin",
    "",
  ].join("\n");
};
