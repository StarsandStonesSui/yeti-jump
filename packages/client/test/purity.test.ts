import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * Amendment 2 section 0: everything in the illustrated layer system is render
 * layer. It may read a simulation value in order to draw it, and it may do
 * nothing else with one.
 *
 * The behavioural half of this lives in the browser suite, which runs a real
 * climb with the renderer attached and compares the trace hash to a headless
 * replay. This half is the static check.
 */
const RENDER_LAYER = [
  "src/render.ts",
  "src/weather.ts",
  "src/theme.ts",
  ...readdirSync("packages/client/src/scene")
    .filter((name) => name.endsWith(".ts"))
    .map((name) => `src/scene/${name}`),
  /**
   * Sound is held to the same rule (Phase 3G, ground rule 6): it lives in the
   * client and never reads or writes simulation state except to observe it.
   * That is the render layer's rule in different words, so it is the render
   * layer's test - the sound modules may read a field in order to decide what
   * to play, and may do nothing else with one.
   */
  ...readdirSync("packages/client/src/sound")
    .filter((name) => name.endsWith(".ts"))
    .map((name) => `src/sound/${name}`),
];

const strip = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/[^\n]*/g, " ");

const sources = RENDER_LAYER.map((path) => ({
  path,
  code: strip(readFileSync(`packages/client/${path}`, "utf8")),
}));

/**
 * Amendment 4.2.2: the band table, the band names, the band count and the
 * summit constants must not reach the browser. The bundle check catches them
 * after a build; this catches the import that would put them there, in the
 * file that wrote it, where it is cheap to fix.
 *
 * `@cosmic-jump/bands` is a devDependency of this package so that tests and the
 * bundle check can read the real table. Nothing under `src` may touch it.
 */
describe("the client does not know the shape of the climb", () => {
  const everySource = (dir: string, out: string[] = []): string[] => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = `${dir}/${entry.name}`;
      if (entry.isDirectory()) everySource(full, out);
      else if (entry.name.endsWith(".ts")) out.push(full);
    }
    return out;
  };
  const shipped = everySource("packages/client/src").map((path) => ({
    path,
    code: strip(readFileSync(path, "utf8")),
  }));

  it("covers the whole of src", () => {
    expect(shipped.length).toBeGreaterThanOrEqual(10);
  });

  it("never imports the band table", () => {
    const offenders = shipped
      .filter((file) => /@cosmic-jump\/bands/.test(file.code))
      .map((file) => file.path);
    expect(offenders).toEqual([]);
  });

  it("never names a summit constant or a band count", () => {
    const offenders = shipped
      .filter((file) => /SUMMIT_METRES|SUMMIT_Y|BAND_COUNT|SUMMIT_BAND/.test(file.code))
      .map((file) => file.path);
    expect(offenders).toEqual([]);
  });
});

describe("render layer isolation", () => {
  it("covers every render-layer module", () => {
    expect(sources.length).toBeGreaterThanOrEqual(8);
    expect(sources.map((file) => file.path)).toContain("src/scene/scene.ts");
    // And the sound layer, which the same rule covers (Phase 3G).
    expect(sources.map((file) => file.path)).toContain("src/sound/observer.ts");
    expect(sources.map((file) => file.path)).toContain("src/sound/engine.ts");
  });

  it("never steps the simulation from the sound layer", () => {
    // The observer is handed a frame that has already run. A sound layer that
    // could call `step` could make a run sound different from the run it was.
    const sound = sources.filter((file) => file.path.startsWith("src/sound/"));
    expect(sound.length).toBeGreaterThanOrEqual(4);
    for (const file of sound) {
      expect(file.code, file.path).not.toMatch(/\bstep\s*\(/);
      expect(file.code, file.path).not.toMatch(/\bMath\.random\b/);
    }
  });

  it("never touches the simulation's generator", () => {
    const offenders = sources
      .filter((file) => /\bmakeRng\b|\bXoshiro128\b|\brngDraws\b/.test(file.code))
      .map((file) => file.path);
    expect(offenders).toEqual([]);
  });

  it("never writes a simulation field", () => {
    // Reading state to draw it is the whole job. Writing one is the bug.
    const assignment = /\bstate\s*\.\s*(x|y|vx|vy|frame|origin|cameraY|minY|outcome|nextRow)\s*=[^=]/;
    const offenders = sources.filter((file) => assignment.test(file.code)).map((file) => file.path);
    expect(offenders).toEqual([]);
  });

  it("never destroys or generates a row", () => {
    const offenders = sources
      .filter((file) => /\.destroy\(|\.ensureRow\(/.test(file.code))
      .map((file) => file.path);
    expect(offenders).toEqual([]);
  });

  it("keeps its own generator, seeded from the wall clock", () => {
    const weather = sources.find((file) => file.path === "src/weather.ts");
    expect(weather?.code).toMatch(/performance\.now\(\)/);
    const placeholder = sources.find((file) => file.path === "src/scene/placeholder.ts");
    // The placeholder is deterministic instead, so a band looks the same twice.
    expect(placeholder?.code).not.toMatch(/Math\.random|performance\.now/);
  });
});
