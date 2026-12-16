/**
 * The browser's safety settings, on every answer this server gives (Y3, the
 * wallet-safety review's finding 4).
 *
 * Yeti Jump asks a wallet holding real money to sign things. These headers do
 * not make a page safe on their own; they make a future mistake less
 * dangerous:
 *
 * - **Content-Security-Policy.** Script only from this site, so an injected
 *   `<script>` or `onclick=` does nothing, and a wallet prompt can only ever
 *   come from the game's own code. Network calls only to this site and the Sui
 *   network's public nodes. `frame-ancestors 'none'`: nobody can show the game
 *   inside their own page and trick a player into pressing Connect or Mint
 *   (clickjacking).
 * - **X-Frame-Options: DENY**, the older spelling of the same, for older
 *   browsers.
 * - **Referrer-Policy**, so an address bar's path and query never leave the
 *   site in a `Referer`.
 * - **Strict-Transport-Security**, so a browser that has been here once never
 *   speaks plain HTTP to it again. Browsers ignore it over HTTP, so a local
 *   run is unaffected.
 *
 * `style-src` allows inline styles: the wallet's own buttons are web
 * components that put `<style>` inside their shadow roots, and a style cannot
 * prompt a wallet. Scripts get no such allowance.
 */
import type { FastifyInstance } from "fastify";

/** Where the page may connect: itself, and Sui's public nodes and wallet. */
const CONNECT = [
  "'self'",
  "https://fullnode.testnet.sui.io",
  "https://fullnode.mainnet.sui.io",
  // Slush's web wallet reads its own metadata. The extension needs nothing.
  "https://api.slush.app",
];

export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  `connect-src ${CONNECT.join(" ")}`,
  "img-src 'self' data: blob:",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self' data:",
  "media-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "content-security-policy": CONTENT_SECURITY_POLICY,
  "x-frame-options": "DENY",
  "referrer-policy": "strict-origin-when-cross-origin",
  "strict-transport-security": "max-age=31536000; includeSubDomains",
  "x-content-type-options": "nosniff",
};

/** Adds the headers to every reply that has not set its own. */
export const addSecurityHeaders = (app: FastifyInstance): void => {
  app.addHook("onSend", async (_request, reply, payload) => {
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
      if (!reply.hasHeader(name)) reply.header(name, value);
    }
    return payload;
  });
};

/**
 * Whether a state-changing request came from this site's own pages (finding 2).
 *
 * A browser says where a request came from in `Sec-Fetch-Site` and `Origin`,
 * and another website cannot forge either. A request with neither is not from
 * a browser at all (a script, a test), and cross-site request forgery is only
 * a browser problem - so it passes.
 */
export const fromThisSite = (headers: Record<string, string | string[] | undefined>): boolean => {
  const one = (name: string): string => {
    const value = headers[name];
    return (Array.isArray(value) ? value[0] : value) ?? "";
  };
  const site = one("sec-fetch-site");
  if (site !== "" && site !== "same-origin") return false;
  const origin = one("origin");
  if (origin === "") return true;
  const host = one("host");
  if (host === "") return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
};

/**
 * A small fixed-window limit, per key (finding 6).
 *
 * In memory, because one machine serves the site and a restart forgetting the
 * counts is harmless: the limits are there to stop a loop, not to keep score.
 */
export class RateLimit {
  private readonly hits = new Map<string, { count: number; since: number }>();

  constructor(
    private readonly max: number,
    private readonly windowMs: number,
    private readonly now: () => number = () => Date.now(),
  ) {}

  /** True if this key may go ahead, counting it. */
  take(key: string): boolean {
    const at = this.now();
    const held = this.hits.get(key);
    if (held === undefined || at - held.since >= this.windowMs) {
      this.hits.set(key, { count: 1, since: at });
      if (this.hits.size > 50_000) this.sweep(at);
      return true;
    }
    held.count += 1;
    return held.count <= this.max;
  }

  /** True if the key is over its limit, without counting. */
  blocked(key: string): boolean {
    const held = this.hits.get(key);
    return held !== undefined && this.now() - held.since < this.windowMs && held.count > this.max;
  }

  private sweep(at: number): void {
    for (const [key, held] of this.hits) {
      if (at - held.since >= this.windowMs) this.hits.delete(key);
    }
  }
}
