/**
 * Amendment 3 section 11 test 14, and section 0.1: nothing in the runtime
 * packages may reach the asset pipeline or its image libraries.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BAND_TABLE } from "../src/bands.js";
import { ROOT } from "../src/paths.js";

const RUNTIME = ["packages/core", "packages/client", "packages/verifier", "packages/shared"];
const FORBIDDEN = /from\s+["'](sharp|@cosmic-jump\/assets|[^"']*tools\/assets[^"']*)["']|import\(\s*["'](sharp|@cosmic-jump\/assets|[^"']*tools\/assets[^"']*)["']|require\(\s*["'](sharp|@cosmic-jump\/assets)["']/;

const sources = (dir: string): string[] => {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist" || name === "test-results") continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...sources(full));
    else if (/\.(ts|tsx|js|mjs|cjs)$/.test(name)) out.push(full);
  }
  return out;
};

describe("isolation", () => {
  it("14. no runtime package imports from tools/assets or its image libraries", () => {
    const offenders: string[] = [];
    for (const pkg of RUNTIME) {
      for (const file of sources(join(ROOT, pkg))) {
        const text = readFileSync(file, "utf8");
        if (FORBIDDEN.test(text)) offenders.push(file.slice(ROOT.length + 1));
      }
    }
    expect(offenders).toEqual([]);
  });

  it("no runtime package depends on the pipeline or sharp", () => {
    for (const pkg of RUNTIME) {
      const manifest = JSON.parse(readFileSync(join(ROOT, pkg, "package.json"), "utf8"));
      const deps = { ...manifest.dependencies, ...manifest.devDependencies, ...manifest.peerDependencies };
      expect(Object.keys(deps).filter((d) => d === "sharp" || d === "@cosmic-jump/assets"), pkg).toEqual([]);
    }
  });

  it("the pipeline itself is a dev dependency only", () => {
    const manifest = JSON.parse(readFileSync(join(ROOT, "tools/assets/package.json"), "utf8"));
    expect(manifest.dependencies ?? {}).toEqual({});
    expect(manifest.devDependencies.sharp).toBeDefined();
  });

  it("the client build refuses to bundle the pipeline or sharp", () => {
    // The guard is a Vite plugin: it has to be there, and has to name both.
    const config = readFileSync(join(ROOT, "packages/client/vite.config.ts"), "utf8");
    expect(config).toMatch(/forbidDevTooling\(\)/);
    expect(config).toMatch(/sharp/);
    expect(config).toMatch(/tools.{0,8}assets/);
  });
});

describe("the band table", () => {
  it("matches the authoritative one in @cosmic-jump/bands", async () => {
    // The client used to hold this table and this test compared against it.
    // Amendment 4.2.2 took it out of the client, so the pipeline's copy is now
    // held against the server-side original instead - which is the pairing
    // that always mattered, since both write what the player sees.
    const { BAND_IDENTITIES } = await import("@cosmic-jump/bands");
    expect(BAND_TABLE).toHaveLength(BAND_IDENTITIES.length);
    for (const [index, identity] of BAND_IDENTITIES.entries()) {
      const entry = BAND_TABLE[index];
      expect(entry?.name, `band ${index + 1}`).toBe(identity.name);
      expect(entry?.base.toUpperCase()).toBe(identity.base.toUpperCase());
      expect(entry?.accent.toUpperCase()).toBe(identity.accent.toUpperCase());
      expect(entry?.platformSet).toBe(identity.platformSet);
    }
  });

  it("matches the platform set every band uses, and gives the summit none", async () => {
    const { sceneSlug } = await import("@cosmic-jump/bands");
    for (const entry of BAND_TABLE) {
      const manifest = JSON.parse(
        readFileSync(join(ROOT, "packages/client/public/scene", `${sceneSlug(entry.index)}.json`), "utf8"),
      );
      if (entry.index === 10) expect(entry.platformSet).toBeNull();
      else expect(entry.platformSet).toBe(manifest.platformSet);
    }
  });
});
