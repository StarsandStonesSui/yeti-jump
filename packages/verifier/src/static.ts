/**
 * Serving the built client from the verifier (Phase 3H, decision A).
 *
 * One app, one address: the game and the API share an origin, so there is no
 * CORS, no second deployment and no second thing to keep in step. The API
 * routes are registered first and win on their own paths; everything else
 * falls through to here.
 *
 * Written by hand rather than with a static-file plugin, for three reasons
 * that are all ground rule 4:
 *
 * - **A folder is never listed.** Not "listing is switched off": there is no
 *   code here that can read a directory. A request that resolves to one is a
 *   404, exactly like a request for a file that is not there, so `/scene/`
 *   cannot be used to count the bands.
 * - **A source map is never served**, whatever ends up in the directory. The
 *   build emits none; this refuses to serve one anyway, because the rule is
 *   about what reaches a browser rather than about what Vite was configured
 *   to write.
 * - **The cache lifetime follows the name.** Vite's hashed files are
 *   immutable for a year; everything else, the entry HTML above all, must be
 *   re-checked, or a published update would never reach a phone that had
 *   already played.
 */
import { createHash } from "node:crypto";
import { type Stats, createReadStream, readFileSync, statSync } from "node:fs";
import { basename, extname, isAbsolute, join, resolve, sep } from "node:path";
import { gzipSync } from "node:zlib";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

export interface StaticOptions {
  /** The built client: Vite's `dist`. */
  readonly root: string;
  /**
   * One pre-built module answering every `.ts` request, or undefined.
   *
   * The browser suite imports the simulation and its test helpers by source
   * path, which the dev server transforms on demand. A production build has
   * no such thing, so running the suite against one needs this. The config
   * refuses it in production; nothing sets it on a real server.
   */
  readonly testModules?: string | undefined;
  /**
   * Rewrites a Yeti page as it is served (amendment 8 §8.9.5, §8.9.8): the
   * network tag, the notice line, and the badges once the reveal has
   * happened. Called on the Yeti landing page, every profile and the game at
   * `/yeti/play` - **never** on a Cosmic Jump page, which is served byte for
   * byte as built. Undefined means every page is served as built.
   */
  readonly yetiPage?: ((html: string, page: YetiPage) => string) | undefined;
}

/** The three Yeti pages the server may rewrite. */
export type YetiPage = "landing" | "player" | "play";

/** A year. Vite's hashed names change whenever their contents do. */
const IMMUTABLE = "public, max-age=31536000, immutable";
/** The entry HTML, and anything else whose name does not change. */
const REVALIDATE = "no-cache";
/** The copied art and manifests: named by hand, so cached for an hour only. */
const SHORT = "public, max-age=3600";

const TYPES = new Map<string, string>([
  [".html", "text/html; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".mjs", "text/javascript; charset=utf-8"],
  [".css", "text/css; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".webmanifest", "application/manifest+json; charset=utf-8"],
  [".txt", "text/plain; charset=utf-8"],
  [".svg", "image/svg+xml"],
  [".webp", "image/webp"],
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".ico", "image/x-icon"],
  [".m4a", "audio/mp4"],
  [".mp3", "audio/mpeg"],
  [".wav", "audio/wav"],
  [".woff2", "font/woff2"],
]);

/** Worth gzipping, and small enough that doing it in memory is honest. */
const COMPRESSIBLE = new Set([".html", ".js", ".mjs", ".css", ".json", ".svg", ".webmanifest"]);
const COMPRESS_LIMIT = 4 * 1024 * 1024;

/** Nothing here is ever served, whatever is in the directory. */
const REFUSED_EXTENSIONS = new Set([".map", ".ts", ".tsx"]);

/**
 * A Vite-hashed name: `index-C3hK9pQ2.js`. The hash is what makes a year-long
 * lifetime safe, so only a name carrying one gets it.
 */
const HASHED = /-[A-Za-z0-9_-]{8,}\.[a-z0-9]+$/;

/**
 * A manifest is an index, and an index may not go stale (amendment 6).
 *
 * `characters.json` says which characters exist, `weapons.json` which weapons,
 * and the scene and set manifests which pieces of art a band is made of. They
 * are named by hand, so they were being cached for an hour like the art they
 * name - which meant a deploy did not reach a player who had opened the game
 * in the hour before it.
 *
 * That is how Yeti Jump's first day went wrong: a returning player's browser
 * answered from a `characters.json` recorded before Lofi existed, found no
 * cast for the climb, and drew somebody else's climber. The client no longer
 * crosses climbs to fill that hole (`rememberedCharacter`), and this is the
 * other half - the hole stops being dug.
 *
 * The art itself is untouched at an hour: a manifest that names a new file
 * names a new address, which was never in anybody's cache. It is the index
 * that has to be current, and it is a few hundred bytes answered with a 304.
 */
const isManifest = (file: string): boolean => extname(file).toLowerCase() === ".json";

const cacheControlFor = (file: string): string => {
  const extension = extname(file).toLowerCase();
  if (extension === ".html") return REVALIDATE;
  if (HASHED.test(basename(file))) return IMMUTABLE;
  if (isManifest(file)) return REVALIDATE;
  return SHORT;
};

interface Compressed {
  readonly body: Buffer;
  readonly etag: string;
  /** mtime and size of the file it was made from, so a rebuild invalidates it. */
  readonly from: string;
}

const etagOf = (stats: Stats, extra = ""): string =>
  `"${createHash("sha1")
    .update(`${stats.size}-${stats.mtimeMs}${extra}`)
    .digest("hex")
    .slice(0, 24)}"`;

/**
 * Installs the client. Call it **after** every API route, so a path the API
 * owns is never read off the disk.
 */
export const serveClient = (app: FastifyInstance, options: StaticOptions): void => {
  const root = resolve(options.root);
  const testModules =
    options.testModules === undefined || options.testModules === ""
      ? null
      : resolve(options.testModules);

  /** Gzipped bodies, made once each. The whole build is a few megabytes. */
  const gzipped = new Map<string, Compressed>();

  const missing = (reply: FastifyReply): FastifyReply =>
    // The same answer for a file that is not there, a directory, a refused
    // extension and a path that tried to leave the root. A caller cannot tell
    // which, and nothing above a 404 is disclosed by any of them.
    reply.code(404).type("text/plain; charset=utf-8").send("Not found\n");

  const serve = (request: FastifyRequest, reply: FastifyReply, file: string): FastifyReply => {
    let stats: Stats;
    try {
      stats = statSync(file);
    } catch {
      return missing(reply);
    }
    // A directory is a 404, not a listing: there is no branch here that reads
    // one (ground rule 4).
    if (!stats.isFile()) return missing(reply);

    const extension = extname(file).toLowerCase();
    const type = TYPES.get(extension) ?? "application/octet-stream";
    const wantsGzip = /\bgzip\b/.test(String(request.headers["accept-encoding"] ?? ""));
    const compressible = COMPRESSIBLE.has(extension) && stats.size <= COMPRESS_LIMIT;

    reply
      .header("cache-control", cacheControlFor(file))
      .header("x-content-type-options", "nosniff")
      .type(type);

    if (wantsGzip && compressible) {
      const from = `${stats.size}-${stats.mtimeMs}`;
      let held = gzipped.get(file);
      if (held === undefined || held.from !== from) {
        held = { body: gzipSync(readFileSync(file)), etag: etagOf(stats, "gzip"), from };
        gzipped.set(file, held);
      }
      if (request.headers["if-none-match"] === held.etag) {
        return reply.code(304).header("etag", held.etag).send();
      }
      return reply
        .header("etag", held.etag)
        .header("content-encoding", "gzip")
        .header("vary", "accept-encoding")
        .header("content-length", held.body.byteLength)
        .send(held.body);
    }

    const etag = etagOf(stats);
    if (request.headers["if-none-match"] === etag) {
      return reply.code(304).header("etag", etag).send();
    }
    return reply
      .header("etag", etag)
      .header("content-length", stats.size)
      .send(createReadStream(file));
  };

  /**
   * A Yeti page, rewritten and served from memory.
   *
   * HTML is `no-cache` anyway, so the cost is one small string replace per
   * view. The etag is the hash of what was **sent**, not of the file, so a
   * browser holding the Testnet page revalidates and gets the Mainnet one the
   * moment the setting changes - or the reveal happens - with no rebuild.
   */
  const serveYeti = (
    request: FastifyRequest,
    reply: FastifyReply,
    file: string,
    page: YetiPage,
  ): FastifyReply => {
    const transform = options.yetiPage;
    if (transform === undefined) return serve(request, reply, file);
    let html: string;
    try {
      html = transform(readFileSync(file, "utf8"), page);
    } catch {
      return missing(reply);
    }
    const body = Buffer.from(html, "utf8");
    const wantsGzip = /\bgzip\b/.test(String(request.headers["accept-encoding"] ?? ""));
    const etag = `"${createHash("sha1").update(body).digest("hex").slice(0, 24)}${wantsGzip ? "-gz" : ""}"`;
    reply
      .header("cache-control", REVALIDATE)
      .header("x-content-type-options", "nosniff")
      .header("vary", "accept-encoding")
      .type("text/html; charset=utf-8");
    if (request.headers["if-none-match"] === etag) return reply.code(304).header("etag", etag).send();
    if (wantsGzip) {
      const zipped = gzipSync(body);
      return reply
        .header("etag", etag)
        .header("content-encoding", "gzip")
        .header("content-length", zipped.byteLength)
        .send(zipped);
    }
    return reply.header("etag", etag).header("content-length", body.byteLength).send(body);
  };

  const index = join(root, "index.html");
  /**
   * The game's own page (Phase 3J, decision F). The landing page is at `/`
   * and the game moved to `/play`, which is a page rather than a folder:
   * `play.html` is the second entry Vite builds, so a request for `/play`
   * has to be pointed at it by name. Nothing else about the game changed -
   * the invite gate is still the first thing it does.
   */
  const play = join(root, "play.html");
  /**
   * Yeti Jump (amendment 6, decision D): the CLAY Hackathon's section.
   *
   * `/yeti` is a landing page of its own, and `/yeti/play` is **`play.html`
   * again** - the same file, the same bundle, the same simulation. The page
   * reads the address it was served at and dresses itself as the section it
   * is in (`edition.ts`), which is why there is one game page rather than two
   * that would have to be kept in step.
   *
   * Both are pages rather than folders, so both are pointed at by name, as
   * `/play` already is.
   */
  const yeti = join(root, "yeti.html");
  /**
   * A wallet's public profile (amendment 8.5): `/yeti/player/0x…`.
   *
   * A **path**, not a query, so it can be linked, bookmarked and shared, and
   * one page for every wallet: `player.html` reads the address out of the
   * address bar and asks the server for that profile. Pointed at by name here
   * for the reason `/play` and `/yeti` are - it is a page, not a folder - and
   * the address itself is never used to find a file.
   */
  const player = join(root, "player.html");

  app.get("/", (request, reply) => {
    /**
     * `/?watch=<run>` is where every replay link the feedback page has ever
     * written points, and those links are in the owner's notes and in their
     * friends' messages. They keep working: the query is carried over to the
     * game's new address. 308 rather than 302, because the move is permanent
     * and the method must not change.
     */
    const watch = (request.query as Record<string, unknown> | undefined)?.["watch"];
    if (typeof watch === "string" && watch !== "") {
      return reply.redirect(`/play?watch=${encodeURIComponent(watch)}`, 308);
    }
    return serve(request, reply, index);
  });

  app.get("/play", (request, reply) => serve(request, reply, play));
  app.get("/play/", (request, reply) => serve(request, reply, play));

  app.get("/yeti", (request, reply) => serveYeti(request, reply, yeti, "landing"));
  app.get("/yeti/", (request, reply) => serveYeti(request, reply, yeti, "landing"));
  app.get("/yeti/play", (request, reply) => serveYeti(request, reply, play, "play"));
  app.get("/yeti/play/", (request, reply) => serveYeti(request, reply, play, "play"));
  /**
   * Every profile is the same page. The address after `/yeti/player/` is the
   * page's business and never this handler's: nothing here reads it, so
   * nothing here can be walked out of the build with it.
   */
  app.get("/yeti/player/*", (request, reply) => serveYeti(request, reply, player, "player"));

  app.get<{ Params: { "*": string } }>("/*", (request, reply) => {
    const raw = request.params["*"] ?? "";

    let path: string;
    try {
      // The browser percent-encodes; `%2e%2e%2f` is `../` and has to be read
      // as such before anything is resolved, or the check below is checking
      // the wrong string.
      path = decodeURIComponent(raw);
    } catch {
      return missing(reply);
    }
    if (path.includes("\0")) return missing(reply);

    /**
     * The test-helper bundle (see `StaticOptions.testModules`).
     *
     * Every `.ts` path the suite imports - `/src/scene/coreForTests.ts`, and
     * the `/@fs/<absolute path>/packages/core/test/autopilot.ts` form, which
     * is machine-specific - is answered with the same module, which exports
     * the union of what those specs import. One file rather than a mapping,
     * so there is nothing to keep in step, and one module instance rather
     * than several, so the specs see the simulation exactly once.
     */
    if (testModules !== null && path.toLowerCase().endsWith(".ts")) {
      return reply
        .header("cache-control", "no-store")
        .type("text/javascript; charset=utf-8")
        .send(createReadStream(testModules));
    }

    const extension = extname(path).toLowerCase();
    if (REFUSED_EXTENSIONS.has(extension)) return missing(reply);
    // A dotfile is never part of a build anyone meant to publish.
    if (path.split(/[\\/]/).some((segment) => segment.startsWith("."))) return missing(reply);
    if (isAbsolute(path)) return missing(reply);

    const file = resolve(root, path);
    // `resolve` has already collapsed every `..`: if the result is still
    // inside the root, the request never left it.
    if (file !== root && !file.startsWith(root + sep)) return missing(reply);

    return serve(request, reply, file);
  });
};
