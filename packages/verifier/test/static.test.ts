/**
 * Serving the built client from the verifier (Phase 3H, decision A and
 * ground rule 4).
 *
 * Two of these are the milestone's acceptance criteria - no folder is ever
 * listed, and the bundle's caching is right - and the rest are the ways a
 * hand-written static handler goes wrong: a path that escapes the root, a
 * source map served because it happened to be on disk, an API route shadowed
 * by a file of the same name.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildServer } from "../src/server.js";
import { type Harness, harness } from "./helpers.js";

process.env.COSMIC_JUMP_LOG_LEVEL = "silent";

/** A hashed name, as Vite writes one. */
const HASHED_JS = "assets/index-C3hK9pQ2.js";

let h: Harness;
let app: ReturnType<typeof buildServer>;
let dist: string;

/**
 * A built client, as far as the server is concerned: an entry document, a
 * hashed bundle, a copied manifest under a folder, and two files that must
 * never be served however they got there.
 */
const buildDist = (): string => {
  const root = mkdtempSync(join(tmpdir(), "cosmic-jump-dist-"));
  mkdirSync(join(root, "assets"));
  mkdirSync(join(root, "scene", "07d13e5c0870"), { recursive: true });
  writeFileSync(join(root, "index.html"), "<!doctype html><title>Cosmic Jump</title>");
  writeFileSync(join(root, "player.html"), "<!doctype html><title>A climber</title>");
  writeFileSync(join(root, HASHED_JS), "export const climb = 1;\n");
  writeFileSync(join(root, "assets", "index-C3hK9pQ2.css"), "body{margin:0}\n");
  writeFileSync(join(root, "scene", "07d13e5c0870.json"), '{"layers":[]}');
  writeFileSync(join(root, "scene", "07d13e5c0870", "sky.webp"), "not really a webp");
  // Neither of these is in a real build. They are here because the rule is
  // about what a browser can fetch, not about what the build happened to emit.
  writeFileSync(join(root, "assets", "index-C3hK9pQ2.js.map"), '{"sources":["secrets"]}');
  writeFileSync(join(root, "leaked.ts"), "export const bands = [];\n");
  return root;
};

beforeEach(() => {
  dist = buildDist();
  h = harness();
  app = buildServer(h.service, { clientDir: dist });
});

afterEach(async () => {
  await app.close();
  h.store.close();
});

const get = (url: string, headers: Record<string, string> = {}) =>
  app.inject({ method: "GET", url, headers });

describe("serving the built client", () => {
  it("serves the entry document at the root", async () => {
    const response = await get("/");
    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toBe("text/html; charset=utf-8");
    expect(response.body).toContain("Cosmic Jump");
  });

  it("asks a browser to re-check the entry document every time", async () => {
    // Its name never changes, so a cached copy would pin a phone to the build
    // it first played and no update would ever reach it.
    for (const url of ["/", "/index.html"]) {
      const response = await get(url);
      expect(response.statusCode).toBe(200);
      expect(response.headers["cache-control"]).toBe("no-cache");
    }
  });

  it("lets a browser keep a hashed file for a year", async () => {
    const response = await get(`/${HASHED_JS}`);
    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
    expect(response.headers["content-type"]).toBe("text/javascript; charset=utf-8");
  });

  it("caches a file named by hand for an hour, not a year", async () => {
    // The art is copied, not hashed: a new one can arrive at the same name,
    // so a year would be a year of the old one.
    const response = await get("/scene/07d13e5c0870/sky.webp");
    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("public, max-age=3600");
  });

  it("asks a browser to re-check every manifest, like the entry document", async () => {
    // Amendment 6. A manifest is an index: it says which characters, weapons
    // and pieces of art exist. Cached for an hour, it meant a deploy did not
    // reach a player who had opened the game in the hour before it - which
    // is how a browser holding a `characters.json` from before Yeti Jump
    // existed came to draw somebody else's climber in it.
    //
    // The art it names stays at an hour: a manifest naming a new file names
    // a new address, which was never in anybody's cache.
    const response = await get("/scene/07d13e5c0870.json");
    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-cache");
    // And it is still answered with a 304 when it has not changed, so the
    // re-check costs headers rather than the file.
    const etag = String(response.headers.etag);
    const again = await get("/scene/07d13e5c0870.json", { "if-none-match": etag });
    expect(again.statusCode).toBe(304);
  });

  it("answers an unchanged file with 304", async () => {
    const first = await get(`/${HASHED_JS}`);
    const etag = String(first.headers.etag);
    expect(etag).toMatch(/^"[0-9a-f]+"$/);
    const second = await get(`/${HASHED_JS}`, { "if-none-match": etag });
    expect(second.statusCode).toBe(304);
    expect(second.body).toBe("");
  });

  it("gzips the bundle for a browser that will take it", async () => {
    const response = await get(`/${HASHED_JS}`, { "accept-encoding": "gzip, deflate, br" });
    expect(response.statusCode).toBe(200);
    expect(response.headers["content-encoding"]).toBe("gzip");
    expect(response.headers.vary).toBe("accept-encoding");
  });

  it("sends art uncompressed", async () => {
    // Already compressed. Gzipping a webp costs a phone time and saves it
    // nothing.
    const response = await get("/scene/07d13e5c0870/sky.webp", { "accept-encoding": "gzip" });
    expect(response.statusCode).toBe(200);
    expect(response.headers["content-encoding"]).toBeUndefined();
    expect(response.headers["content-type"]).toBe("image/webp");
  });

  /**
   * Ground rule 4: the server never lists a folder.
   *
   * The scene tree is the one that matters - its folders are named opaquely
   * so the bands cannot be counted (amendment 4.2.2), and a listing of
   * `/scene` would hand over every name at once and the count with them.
   */
  it("never lists a folder", async () => {
    for (const url of ["/assets", "/assets/", "/scene", "/scene/", "/scene/07d13e5c0870/"]) {
      const response = await get(url);
      expect(response.statusCode, url).toBe(404);
      expect(response.body).not.toContain("07d13e5c0870");
      expect(response.body).not.toContain("index-");
      expect(response.body).not.toContain("sky");
    }
  });

  it("refuses to serve a source map", async () => {
    // The build emits none (vite.config.ts), and this is the second lock:
    // a map published by accident would hand over the client's source.
    const response = await get(`/${HASHED_JS}.map`);
    expect(response.statusCode).toBe(404);
  });

  it("refuses to serve TypeScript", async () => {
    // Nothing in a build is `.ts`. A file that is would be source, and the
    // test-helper mount - the one thing that answers `.ts` - is off here, as
    // it is on every real server.
    const response = await get("/leaked.ts");
    expect(response.statusCode).toBe(404);
    expect(response.body).not.toContain("bands");
  });

  it("serves the test-helper module for any .ts path when it is mounted", async () => {
    const bundle = join(dist, "assets", "index-C3hK9pQ2.js");
    const suite = buildServer(h.service, { clientDir: dist, testModules: bundle });
    try {
      for (const url of [
        "/src/scene/coreForTests.ts",
        "/src/scene/seam.ts",
        "/@fs/C:/anywhere/packages/core/test/autopilot.ts",
      ]) {
        const response = await suite.inject({ method: "GET", url });
        expect(response.statusCode, url).toBe(200);
        expect(response.headers["content-type"]).toBe("text/javascript; charset=utf-8");
        expect(response.body).toContain("export const climb");
      }
    } finally {
      await suite.close();
    }
  });

  it("serves one page for every wallet's profile (amendment 8.5)", async () => {
    const address = `0x${"a".repeat(64)}`;
    const response = await get(`/yeti/player/${address}`);
    expect(response.statusCode).toBe(200);
    expect(response.body).toContain("A climber");
    // The address is the page's business and never the handler's: nothing
    // here reads it, so nothing can be walked out of the build with it.
    const climbed = await get(`/yeti/player/${address}/../../../DECISIONS.md`);
    expect(climbed.statusCode).toBe(404);
  });

  it("serves no document from the repository, however it got into the image", async () => {
    /**
     * Amendment 8.7.1, asserted rather than trusted: `docs/`, `DECISIONS.md`
     * and amendment 8 itself all name the secret badge, all travel in the
     * deployed image, and are reachable by **no route** - the site serves the
     * built client and nothing else, and the handler refuses anything outside
     * its root.
     */
    for (const path of [
      "/DECISIONS.md",
      "/docs/amendments/amendment-8.md",
      "/../DECISIONS.md",
      "/..%2fDECISIONS.md",
      "/%2e%2e%2fdocs%2famendments%2famendment-8.md",
      "/CLAUDE.md",
    ]) {
      const response = await get(path);
      expect(response.statusCode, path).toBe(404);
    }
  });

  it("refuses a path that tries to leave the build", async () => {
    for (const url of [
      "/../package.json",
      "/..%2fpackage.json",
      "/%2e%2e/%2e%2e/package.json",
      "/assets/../../package.json",
      "/scene/%2e%2e/%2e%2e/%2e%2e/DECISIONS.md",
    ]) {
      const response = await get(url);
      expect(response.statusCode, url).toBe(404);
      expect(response.body).not.toContain("cosmic-jump");
    }
  });

  it("refuses a dotfile", async () => {
    writeFileSync(join(dist, ".env"), "COSMIC_JUMP_SERVER_SECRET=nope");
    const response = await get("/.env");
    expect(response.statusCode).toBe(404);
    expect(response.body).not.toContain("SECRET");
  });

  it("answers an unknown path with 404 rather than the game", async () => {
    // No single-page fallback: the game is one screen and has no routes, and
    // a 200 for every misspelling would hide a missing file from every test
    // and from the owner.
    const response = await get("/leaderboard");
    expect(response.statusCode).toBe(404);
    expect(response.body).not.toContain("Cosmic Jump");
  });

  it("keeps the API in front of the files", async () => {
    // Registered after every route, so nothing on disk can shadow one.
    writeFileSync(join(dist, "healthz"), "a file called healthz");
    const response = await get("/healthz");
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ ok: true });
  });

  it("answers an unknown API path with 404, not a file", async () => {
    const response = await get("/v1/nothing/here");
    expect(response.statusCode).toBe(404);
  });

  it("serves nothing at all when no client directory is configured", async () => {
    // The dev run and every unit test: the client comes from Vite, and the
    // verifier is the API alone.
    const apiOnly = buildServer(h.service);
    try {
      const response = await apiOnly.inject({ method: "GET", url: "/" });
      expect(response.statusCode).toBe(404);
      const health = await apiOnly.inject({ method: "GET", url: "/healthz" });
      expect(health.statusCode).toBe(200);
    } finally {
      await apiOnly.close();
    }
  });
});
