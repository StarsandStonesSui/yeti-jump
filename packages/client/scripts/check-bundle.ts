/**
 * The bundle check (amendment 4.2.5).
 *
 *   pnpm check:bundle
 *
 * Fails the build if the client bundle contains the band table, any band name,
 * the band count or the summit constants. A rule nobody can verify is a rule
 * that quietly stops being true, and this one has exactly one failure mode - a
 * stray `import` from somewhere that knows - which a grep over the built files
 * catches for the cost of a few seconds.
 *
 * It reads the bundle: the JavaScript, CSS and HTML Vite emits. It does not
 * read the copied `public/` tree. A band's own manifest naturally carries that
 * band's name and colours, and it sits at an opaque name the client is told
 * only when it reaches that band - which is the arrangement, not a leak. What
 * the check does assert about `public/` is that nothing there is numbered in a
 * sequence anyone could walk to count the bands.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { BANDS, BAND_COUNT, BAND_IDENTITIES, SCENE_SLUGS, SUMMIT_METRES } from "@cosmic-jump/bands";

const here = dirname(fileURLToPath(import.meta.url));
const CLIENT = resolve(here, "..");
const DEFAULT_DIST = resolve(CLIENT, "dist");

/** Everything Vite generated, as opposed to everything it copied. */
const BUNDLE_EXTENSIONS = new Set([".js", ".mjs", ".css", ".html", ".map"]);
const COPIED = new Set(["scene", "player", "ui", "music"]);

export interface Needle {
  readonly what: string;
  readonly find: string;
}

const needles: Needle[] = [];
const add = (what: string, find: string): void => {
  if (find.length > 0) needles.push({ what, find });
};

/**
 * The brand's own colours (Phase 3J, decision B).
 *
 * `src/brand.css` is the one place the published palette is written down.
 * Every one of these is on every page already - in the logo, in a button, in
 * the app icon a phone puts on its home screen - so none of them can be
 * evidence of anything about the climb.
 */
const brandColours = (): Set<string> => {
  const found = new Set<string>();
  try {
    const css = readFileSync(resolve(CLIENT, "src/brand.css"), "utf8");
    for (const match of css.matchAll(/--[a-z-]+:\s*(#[0-9a-f]{3,8})\s*;/gi)) {
      found.add((match[1] as string).toLowerCase());
    }
  } catch {
    // No stylesheet: nothing is exempt, which is the strict direction.
  }
  return found;
};

const BRAND = brandColours();

/**
 * Colour needles that are not checked, because they are brand colours.
 *
 * **The owner settled this** when the landing page was built: the brand's
 * platform gold, `#FFC24B`, is also the top band's accent. A colour printed
 * on every page, in the logo and in the icon on a phone's home screen, tells
 * a reader nothing about a band they have not climbed to - and the only way
 * to notice the coincidence is to already have the band table.
 *
 * The exemption is narrow and visible: it covers colours and nothing else,
 * the check prints every one it granted, and a test asserts the list is
 * exactly what it is expected to be, so a brand palette that grew to cover a
 * second band's colour would fail rather than quietly stop guarding it. The
 * band's name, its base colour, its platform weights, its scene folder, the
 * weather table, the band count and the summit constants are all still
 * checked, and nothing can import the band table without bringing those too.
 */
const exempt: Needle[] = [];
const addColour = (what: string, find: string): void => {
  const colour = find.toLowerCase();
  if (BRAND.has(colour)) {
    exempt.push({ what, find: colour });
    return;
  }
  add(what, colour);
};

/** What the check deliberately does not look for, and why. */
export const exemptedNeedles = (): readonly Needle[] => exempt;

// The band names. The most direct form of the disclosure: "Starfield" in the
// bundle says there is a band above Aurora, and that it is the last.
for (const [index, band] of BAND_IDENTITIES.entries()) {
  add(`the name of band ${index + 1}`, band.name.toLowerCase());
  addColour(`band ${index + 1}'s base colour`, band.base);
  addColour(`band ${index + 1}'s accent colour`, band.accent);
  if (band.accentAlt) addColour(`band ${index + 1}'s second accent`, band.accentAlt);
}

// The generation parameters. A minifier writes an array as `[a,b,c,d]`, so the
// comma-joined cumulative weights are what survives.
for (const [index, band] of BANDS.entries()) {
  add(`band ${index + 1}'s platform weights`, band.cumulative.join(","));
}

// The weather plan, which is also one row per band and therefore also the
// band count. It travels with a band now.
add("the weather table", BAND_IDENTITIES.map((band) => band.weather.count).join(","));

// The constants themselves, by name and by value.
add("the summit height in pixels", String(SUMMIT_METRES * 10));
add("SUMMIT_METRES by name", "summit_metres");
add("SUMMIT_Y by name", "summit_y");
add("BAND_COUNT by name", "band_count");
add("the band table by name", "band_identities");
add("the band count", `bandcount:${BAND_COUNT}`);

// The scene slugs. Shipping them would let anyone fetch every manifest and
// count the bands, which is what the opaque names exist to stop. **They are
// also the music's names** (prompt M1, ground rule 4): a track is published at
// its band's slug, so a table of music files in the bundle would fail here
// exactly as a table of manifests would.
for (const [index, slug] of SCENE_SLUGS.entries()) {
  add(`band ${index + 1}'s scene name`, slug);
}

// The soundtrack's own development record, which lists all eleven tracks in
// climb order with their names (prompt M1, ground rule 4). It lives in
// `tools/music` and must never reach a browser, by that name or by content.
add("the soundtrack's loop record", "loops.json");
add("the soundtrack's seam-check aid", "seam-check");
// A music file named by its band's number, in the bundle or in a path it
// builds. `band_01.mp3` is the band count as surely as `b01.json` is.
add("a sequential music file name", "band_01.mp3");
add("a sequential music file name", "band_11.mp3");

/** Everything the bundle must not contain, and what each one is. */
export const bundleNeedles = (): readonly Needle[] => needles;

const walk = (dir: string, root: string, out: string[] = []): string[] => {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (COPIED.has(entry) && dirname(full) === root) continue;
      walk(full, root, out);
      continue;
    }
    if (BUNDLE_EXTENSIONS.has(extname(entry))) out.push(full);
  }
  return out;
};

export interface BundleReport {
  files: number;
  checked: number;
  failures: string[];
}

/**
 * The pages a build is expected to contain (Phase 3J, ground rule 3).
 *
 * The check walks whatever it finds, so a page that stopped being built
 * would pass by being absent. The landing page is public - it is the first
 * thing anyone sees, and nobody needs an invite code to read it - so it is
 * the one page where a leak would be most costly, and this says it was
 * looked at rather than merely not found.
 */
const PAGES = ["index.html", "play.html", "yeti.html"];

const SEQUENTIAL = /^b\d{2}(\.json)?$/i;

/**
 * Reads a built client and reports every disclosure in it. An empty failure
 * list is a clean bundle; anything else fails the build.
 */
export const checkBundle = (
  dist: string = DEFAULT_DIST,
  options: { readonly pages?: readonly string[] } = {},
): BundleReport => {
  const files = walk(dist, dist);
  const failures: string[] = [];

  // Both pages are in the build, and therefore in what follows.
  const seen = new Set(files.map((file) => relative(dist, file).replace(/\\/g, "/")));
  for (const page of options.pages ?? []) {
    if (!seen.has(page)) failures.push(`${page} is not in the build, so it was never checked`);
  }

  for (const file of files) {
    const text = readFileSync(file, "utf8").toLowerCase();
    // Whitespace between array elements survives in an unminified build and in
    // a source map; the needles are written without it.
    const squashed = text.replace(/\s+/g, "");
    for (const needle of needles) {
      if (text.includes(needle.find) || squashed.includes(needle.find)) {
        failures.push(`${relative(dist, file)} contains ${needle.what} (${needle.find})`);
      }
    }
  }

  // Nothing under the copied scene tree may be numbered in a walkable sequence.
  try {
    for (const entry of readdirSync(join(dist, "scene"))) {
      if (SEQUENTIAL.test(entry)) {
        failures.push(`scene/${entry} is a guessable, sequential name`);
      }
    }
  } catch {
    // No scene tree in this build. Nothing to walk.
  }

  /**
   * The soundtrack (prompt M1, ground rule 4), checked the strict way round.
   *
   * The scene tree is checked for names that are *obviously* walkable, because
   * it holds whole folders of art whose inner names are the artist's. The
   * music folder is eleven files and nothing else, so it can be held to a
   * whitelist instead: every entry must be `<slug>.mp3` or `<slug>.json` for a
   * slug the band table knows. That refuses a sequential name, and it also
   * refuses `loops.json` and `seam-check.mp3` - the two development files that
   * list all eleven tracks or play them back to back - without having to name
   * them, which is the kind of rule that is still true next year.
   */
  const allowed = new Set<string>();
  for (const slug of SCENE_SLUGS) {
    allowed.add(`${slug}.mp3`);
    allowed.add(`${slug}.json`);
  }
  try {
    for (const entry of readdirSync(join(dist, "music"))) {
      if (!allowed.has(entry)) {
        failures.push(`music/${entry} is not a band's opaque slug, so it says there is a list`);
      }
    }
  } catch {
    // No music in this build. Nothing to walk.
  }

  return { files: files.length, checked: needles.length, failures };
};

/** The command line. Importing this module runs nothing. */
export const main = (dist: string = DEFAULT_DIST): number => {
  let report: BundleReport;
  try {
    report = checkBundle(dist, { pages: PAGES });
  } catch {
    console.error(`cosmic-jump: no bundle at ${dist}. Run the client build first.`);
    return 2;
  }
  if (report.files === 0) {
    console.error(`cosmic-jump: nothing to check in ${dist}. Run the client build first.`);
    return 2;
  }
  if (report.failures.length > 0) {
    console.error("cosmic-jump: the client bundle discloses the shape of the climb.");
    console.error("");
    for (const failure of report.failures) console.error(`  ${failure}`);
    console.error("");
    console.error("Amendment 4.2.2: the band table, the band names, the band count and the");
    console.error("summit constants must not ship to the browser. They arrive with chunk");
    console.error("data, one band at a time, as the climb reaches them. Find the import.");
    return 1;
  }
  console.log(
    `cosmic-jump: bundle clean. ${report.files} files - the landing page and the game among them - checked against ${report.checked} things that must not be in them.`,
  );
  for (const needle of exemptedNeedles()) {
    console.log(
      `cosmic-jump: not checked - ${needle.what} (${needle.find}), which is one of the brand colours and is on every page.`,
    );
  }
  return 0;
};

// Run only when invoked directly, so a test can import the check itself.
const invoked = (process.argv[1] ?? "").replace(/\\/g, "/");
if (invoked.endsWith("check-bundle.ts")) {
  process.exit(main(process.argv[2] ?? DEFAULT_DIST));
}
