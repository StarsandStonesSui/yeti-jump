import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { type Plugin, defineConfig } from "vite";
import { SETTINGS_FILE, readSiteSettings, robotsTxt } from "./scripts/site-settings.js";

const here = fileURLToPath(new URL(".", import.meta.url));
const workspaceRoot = fileURLToPath(new URL("../..", import.meta.url));

/**
 * Which build a tape was recorded by. It is stored with every run, so a crash
 * report or a score mismatch can name the version it came from.
 *
 * `COSMIC_JUMP_BUILD` wins where it is set, because the container build has no
 * `.git` to ask (Phase 3H): the repository is sent to the builder without it,
 * and the publish command stamps the commit in as a build argument instead.
 */
const clientBuild = (): string => {
  const stamped = process.env.COSMIC_JUMP_BUILD;
  if (stamped !== undefined && stamped !== "") return stamped;
  try {
    return execSync("git rev-parse --short HEAD", { stdio: ["ignore", "pipe", "ignore"] })
      .toString()
      .trim();
  } catch {
    return "dev";
  }
};

/**
 * Amendment 3 section 0.1: the asset pipeline and its image libraries are dev
 * tooling and must never reach a runtime bundle. Anything that tries to import
 * them fails the build outright, rather than shipping a native module that
 * cannot run in a browser and weighs several megabytes.
 */
const forbidDevTooling = (): Plugin => ({
  name: "cosmic-jump:forbid-dev-tooling",
  enforce: "pre",
  resolveId(source, importer) {
    const forbidden =
      source === "sharp" ||
      source.startsWith("sharp/") ||
      source === "@cosmic-jump/assets" ||
      /(^|[\\/])tools[\\/]assets([\\/]|$)/.test(source);
    if (forbidden) {
      throw new Error(
        `${importer ?? "the client"} imports "${source}", which is dev-only asset tooling (amendment 3 section 0.1)`,
      );
    }
    return null;
  },
});

/**
 * The site's settings, in the two places a build has to put them (Phase 3J,
 * decisions E, F and G).
 *
 * - `site.settings.json` is copied into the build, because the landing page
 *   fetches it to decide whether a community row is a link yet.
 * - `robots.txt` is written from it: while the play-test is invite-only the
 *   whole site asks not to be listed, and one switch in the settings file
 *   turns that round at public launch.
 * - Every page carries the matching `noindex` while listing is off - a
 *   `robots.txt` is a request not to *crawl*, and a page already known can
 *   still be listed without it.
 * - The link preview's picture needs an **absolute** address, which only the
 *   settings file knows.
 */
const siteSettings = (): Plugin => {
  const settings = () => readSiteSettings(SETTINGS_FILE);

  return {
    name: "cosmic-jump:site-settings",
    transformIndexHtml: {
      order: "post",
      handler(html, ctx) {
        const site = settings();
        let out = html;
        /**
         * Where this page lives, for its link preview (amendment 6).
         *
         * `og:url` is the address a share card points back at, so every page
         * needs its own: a link to Yeti Jump that unfurled with the site root
         * as its address would send everyone who clicked it to Cosmic Jump.
         */
        // A profile page is a page per wallet and the build cannot know
        // which, so its share card points at the section it belongs to
        // rather than at the site root, which is a different game.
        const page = /(yeti|player)[.]html$/.test(ctx.filename) ? "/yeti" : "/";
        if (!site.listOnSearchEngines) {
          out = out.replace(
            "</head>",
            '    <meta name="robots" content="noindex, nofollow" />\n  </head>',
          );
        }
        if (site.siteUrl !== "") {
          out = out
            .replace(
              /(<meta property="og:image" content=")\/([^"]*")/,
              `$1${site.siteUrl}/$2`,
            )
            .replace(
              '<meta property="og:type" content="website" />',
              `<meta property="og:type" content="website" />\n    <meta property="og:url" content="${site.siteUrl}${page}" />`,
            );
        }
        return out;
      },
    },
    // In development the two generated files are served from memory; in a
    // build they are emitted, so the static server finds them on disk.
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const url = request.url ?? "/";
        const path = url.split("?")[0] ?? "/";
        if (path === "/robots.txt") {
          response.setHeader("content-type", "text/plain; charset=utf-8");
          response.end(robotsTxt(settings()));
          return;
        }
        if (path === "/site.settings.json") {
          response.setHeader("content-type", "application/json; charset=utf-8");
          response.setHeader("cache-control", "no-cache");
          response.end(readFileSync(SETTINGS_FILE, "utf8"));
          return;
        }
        /**
         * The old address of a replay (decision F). The game used to be at
         * `/`, so every `?watch=` link the feedback page has ever written
         * points there; it now redirects to the game's own address. The
         * production server does the same thing in `static.ts`, and this is
         * the development half, so the browser suite tests one behaviour in
         * both places.
         */
        if (path === "/" && url.includes("watch=")) {
          const query = url.slice(url.indexOf("?"));
          response.statusCode = 308;
          response.setHeader("location", `/play${query}`);
          response.end();
          return;
        }
        /**
         * Yeti Jump's two addresses (amendment 6, decision D), which Vite's
         * dev server would otherwise answer with a 404: `/yeti` is the
         * section's landing page and `/yeti/play` is the game - the **same**
         * `play.html`, which reads the address and dresses itself. The
         * production server does the same thing in `static.ts`, and this is
         * the development half, so the browser suite tests one behaviour in
         * both places.
         */
        if (path === "/yeti" || path === "/yeti/") {
          request.url = "/yeti.html";
        } else if (path === "/yeti/play" || path === "/yeti/play/") {
          request.url = `/play.html${url.slice(path.length)}`;
        } else if (path.startsWith("/yeti/player/")) {
          // Every profile is the same page (amendment 8.5). The production
          // server does the same thing in `static.ts`, and this is the
          // development half, so the browser suite tests one behaviour in
          // both places.
          request.url = "/player.html";
        }
        next();
      });
    },
    generateBundle() {
      const site = settings();
      this.emitFile({ type: "asset", fileName: "robots.txt", source: robotsTxt(site) });
      this.emitFile({
        type: "asset",
        fileName: "site.settings.json",
        source: readFileSync(SETTINGS_FILE, "utf8"),
      });
    },
  };
};

export default defineConfig({
  plugins: [forbidDevTooling(), siteSettings()],
  root: here,
  define: {
    __CLIENT_BUILD__: JSON.stringify(clientBuild()),
  },
  // The workspace packages are TypeScript source, linked, not built. Vite must
  // transform them rather than pre-bundling them as dependencies.
  optimizeDeps: {
    exclude: ["@cosmic-jump/core", "@cosmic-jump/shared"],
  },
  server: {
    // Bind IPv4 explicitly: the default leaves the server on [::1] only,
    // which anything probing 127.0.0.1 (Playwright, curl) cannot reach.
    host: "127.0.0.1",
    port: 5173,
    fs: { allow: [workspaceRoot] },
    proxy: {
      "/v1": { target: "http://127.0.0.1:8787", changeOrigin: false },
    },
  },
  build: {
    target: "es2022",
    outDir: "dist",
    /**
     * Two pages (Phase 3J, decision F): the landing page at `/`, and the
     * game at `/play`. They share the brand's stylesheet and nothing else -
     * the landing page carries none of the game's code, and the game carries
     * none of the landing page's.
     */
    rollupOptions: {
      input: {
        landing: resolve(here, "index.html"),
        play: resolve(here, "play.html"),
        /**
         * Yeti Jump's landing page (amendment 6, decision D), served at
         * `/yeti`. A third page and **not** a third copy of the game: the
         * game at `/yeti/play` is `play.html` itself, handed out at a second
         * address by the static server, which is why there is no fourth
         * entry here. One bundle, one page, two sections.
         */
        yeti: resolve(here, "yeti.html"),
        /**
         * A wallet's public profile (amendment 8.5), served at
         * `/yeti/player/<address>`. One page for every wallet: it reads the
         * address out of the address bar and asks the server for that
         * profile, so there is no page per player and nothing to build when
         * somebody new climbs.
         */
        player: resolve(here, "player.html"),
      },
    },
    /**
     * No source maps (Phase 3H, ground rule 4).
     *
     * This is Vite's default and is written out anyway, because here it is a
     * rule rather than a default: a published map would hand a reader the
     * client's source, and `check-bundle` searches `.map` files for the band
     * table precisely because one must never be published. The static server
     * refuses to serve one as well.
     */
    sourcemap: false,
  },
});
