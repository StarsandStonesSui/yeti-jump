/**
 * The wallet-safety review's fixes (Y3, before Mainnet).
 *
 * Each test is one finding from `Claude outputs/y3-review-findings.md`, named
 * for what a player or the owner is protected from.
 */
import { Ed25519Keypair } from "@mysten/sui/keypairs/ed25519";
import { isValidPersonalMessageSignature } from "@mysten/sui/verify";
import type { FastifyInstance } from "fastify";
import { beforeEach, describe, expect, it } from "vitest";
import { ADMIN_FAILURES_ALLOWED, scriptJson } from "../src/admin.js";
import { PlaytestStore } from "../src/playtest.js";
import { CONTENT_SECURITY_POLICY, RateLimit, fromThisSite } from "../src/security.js";
import { buildServer } from "../src/server.js";
import { type SignatureCheck, Wallets, sessionKey, signInMessage } from "../src/wallet.js";
import { type Harness, harness } from "./helpers.js";

process.env.COSMIC_JUMP_LOG_LEVEL = "silent";

const ADMIN_CODE = "admin-code-for-tests";

const offlineCheck: SignatureCheck = async (message, signature, address) => {
  try {
    return await isValidPersonalMessageSignature(message, signature, { offline: true, address });
  } catch {
    return false;
  }
};

interface Fixture {
  h: Harness;
  app: FastifyInstance;
  wallets: Wallets;
}

const build = (network: "testnet" | "mainnet" = "testnet"): Fixture => {
  const h = harness();
  const wallets = new Wallets(h.store.handle, offlineCheck, h.clock.now, {
    wording: { site: "cosmicjump.xyz", network },
  });
  const app = buildServer(h.service, {
    wallets,
    playtest: new PlaytestStore(h.store.handle),
    adminCode: ADMIN_CODE,
  });
  return { h, app, wallets };
};

let fixture: Fixture;
beforeEach(() => {
  fixture = build();
});

const challenge = (purpose: "link" | "session" | undefined, address: string, ip = "10.0.0.1") =>
  fixture.app.inject({
    method: "POST",
    url: "/v1/wallet/challenge",
    remoteAddress: ip,
    payload: { playerToken: "a".repeat(32), address, ...(purpose ? { purpose } : {}) },
  });

describe("the browser's safety settings (finding 4)", () => {
  it("are on a page, an API answer and an error alike", async () => {
    for (const url of ["/healthz", "/v1/verifier/key", "/no-such-page"]) {
      const response = await fixture.app.inject({ method: "GET", url });
      expect(response.headers["content-security-policy"]).toBe(CONTENT_SECURITY_POLICY);
      expect(response.headers["x-frame-options"]).toBe("DENY");
      expect(response.headers["referrer-policy"]).toBe("strict-origin-when-cross-origin");
      expect(response.headers["x-content-type-options"]).toBe("nosniff");
      expect(String(response.headers["strict-transport-security"])).toContain("max-age=");
    }
  });

  it("allow script from this site alone, and no framing", () => {
    expect(CONTENT_SECURITY_POLICY).toContain("script-src 'self'");
    expect(CONTENT_SECURITY_POLICY).not.toMatch(/script-src[^;]*unsafe/);
    expect(CONTENT_SECURITY_POLICY).toContain("frame-ancestors 'none'");
  });
});

describe("the admin page (findings 1, 2 and 11)", () => {
  it("writes JSON into a script element that cannot end the element", () => {
    const hostile = "</script><script>alert(1)</script>";
    const written = scriptJson(hostile);
    expect(written).not.toContain("<");
    expect(JSON.parse(written)).toBe(hostile);
  });

  it("answers a run id that is not a run id with a 404, not a page", async () => {
    const response = await fixture.app.inject({
      method: "GET",
      url: `/admin/replay/${encodeURIComponent("</script><script>alert(1)</script>")}`,
      headers: { "x-cosmic-jump-admin": ADMIN_CODE },
    });
    expect(response.statusCode).toBe(404);
    expect(response.body).not.toContain("<script>alert");
  });

  it("refuses a button pressed from another website", async () => {
    const response = await fixture.app.inject({
      method: "POST",
      url: "/admin/yeti/runs/some-run/decide",
      headers: {
        "x-cosmic-jump-admin": ADMIN_CODE,
        "content-type": "application/x-www-form-urlencoded",
        "sec-fetch-site": "cross-site",
        origin: "https://somewhere.example",
      },
      payload: "decision=cleared",
    });
    expect(response.statusCode).toBe(403);
  });

  it("takes a button pressed on the admin page itself", async () => {
    const response = await fixture.app.inject({
      method: "POST",
      url: "/admin/yeti/runs/some-run/decide",
      headers: {
        "x-cosmic-jump-admin": ADMIN_CODE,
        "content-type": "application/x-www-form-urlencoded",
        "sec-fetch-site": "same-origin",
        host: "cosmicjump.xyz",
        origin: "https://cosmicjump.xyz",
      },
      payload: "decision=cleared",
    });
    expect(response.statusCode).toBe(303);
  });

  it("locks an address out after too many wrong codes, even for the right one", async () => {
    const ask = (code: string) =>
      fixture.app.inject({
        method: "GET",
        url: "/admin",
        remoteAddress: "10.9.9.9",
        headers: { "x-cosmic-jump-admin": code },
      });
    for (let tries = 0; tries < ADMIN_FAILURES_ALLOWED; tries += 1) {
      expect((await ask("wrong")).statusCode).toBe(401);
    }
    expect((await ask("wrong")).statusCode).toBe(401);
    expect((await ask(ADMIN_CODE)).statusCode).toBe(401);
    // Another address is not locked out.
    const other = await fixture.app.inject({
      method: "GET",
      url: "/admin",
      remoteAddress: "10.9.9.10",
      headers: { "x-cosmic-jump-admin": ADMIN_CODE },
    });
    expect(other.statusCode).toBe(200);
  });
});

describe("who is asking (finding 2)", () => {
  it("passes a same-site request and a request from no browser at all", () => {
    expect(fromThisSite({ "sec-fetch-site": "same-origin" })).toBe(true);
    expect(fromThisSite({})).toBe(true);
    expect(fromThisSite({ origin: "https://a.example", host: "a.example" })).toBe(true);
  });

  it("refuses another site, by either header", () => {
    expect(fromThisSite({ "sec-fetch-site": "cross-site" })).toBe(false);
    expect(fromThisSite({ "sec-fetch-site": "same-site" })).toBe(false);
    expect(fromThisSite({ origin: "https://evil.example", host: "a.example" })).toBe(false);
    expect(fromThisSite({ origin: "null", host: "a.example" })).toBe(false);
  });
});

describe("the sign-in message (finding 5)", () => {
  it("names the site, the network and what signing does", async () => {
    const keypair = new Ed25519Keypair();
    const response = await challenge("session", keypair.toSuiAddress());
    const { message } = response.json() as { message: string };
    expect(message.split("\n")[0]).toBe("Yeti Jump - sign in");
    expect(message).toContain("Site: cosmicjump.xyz");
    expect(message).toContain("Network: Sui Testnet");
    expect(message).toContain(`Address: ${keypair.toSuiAddress()}`);
    expect(message).toContain("It is not a transaction, it costs no gas, and it moves nothing.");
  });

  it("says Mainnet on a Mainnet server", () => {
    const text = signInMessage({ site: "cosmicjump.xyz", network: "mainnet" }, "0x1", "n", 0);
    expect(text).toContain("Network: Sui Mainnet");
  });

  it("leaves Cosmic Jump's link message exactly as it was", async () => {
    const response = await challenge(undefined, new Ed25519Keypair().toSuiAddress());
    const { message } = response.json() as { message: string };
    expect(message.split("\n")[0]).toBe("Cosmic Jump - link your wallet");
    expect(message).not.toContain("Site:");
  });

  it("will not let a signature given to link a wallet sign anybody in", async () => {
    const keypair = new Ed25519Keypair();
    const address = keypair.toSuiAddress();
    const asked = (await challenge("link", address)).json() as {
      playerToken: string;
      nonce: string;
      message: string;
    };
    const { signature } = await keypair.signPersonalMessage(new TextEncoder().encode(asked.message));
    const response = await fixture.app.inject({
      method: "POST",
      url: "/v1/wallet/session",
      payload: { playerToken: asked.playerToken, address, nonce: asked.nonce, signature },
    });
    expect(response.json()).toEqual({ ok: false, rejection: "NO_CHALLENGE" });
  });

  it("nor the other way round", async () => {
    const keypair = new Ed25519Keypair();
    const address = keypair.toSuiAddress();
    const asked = (await challenge("session", address)).json() as {
      playerToken: string;
      nonce: string;
      message: string;
    };
    const { signature } = await keypair.signPersonalMessage(new TextEncoder().encode(asked.message));
    const response = await fixture.app.inject({
      method: "POST",
      url: "/v1/wallet/link",
      payload: { playerToken: asked.playerToken, address, nonce: asked.nonce, signature },
    });
    expect(response.json()).toEqual({ ok: false, rejection: "NO_CHALLENGE" });
  });
});

describe("session tokens (finding 8)", () => {
  it("are kept only as a hash, and still sign the player in", async () => {
    const keypair = new Ed25519Keypair();
    const address = keypair.toSuiAddress();
    const asked = (await challenge("session", address)).json() as {
      playerToken: string;
      nonce: string;
      message: string;
    };
    const { signature } = await keypair.signPersonalMessage(new TextEncoder().encode(asked.message));
    const opened = (
      await fixture.app.inject({
        method: "POST",
        url: "/v1/wallet/session",
        payload: { playerToken: asked.playerToken, address, nonce: asked.nonce, signature },
      })
    ).json() as { ok: true; session: { token: string } };
    const token = opened.session.token;
    const stored = fixture.h.store.handle
      .prepare("SELECT token FROM wallet_sessions")
      .all() as { token: string }[];
    expect(stored).toEqual([{ token: sessionKey(token) }]);
    expect(stored[0]?.token).not.toContain(token);
    expect(fixture.wallets.resolve(token)).toBe(address);
    fixture.wallets.endSession(token);
    expect(fixture.wallets.resolve(token)).toBeNull();
  });

  it("written before the change are hashed when the server starts, and still work", () => {
    const token = "f".repeat(64);
    const at = fixture.h.clock.now();
    fixture.h.store.handle
      .prepare(
        `INSERT INTO wallet_sessions (token, address, player_token, issued_at, expires_at, last_used_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(token, "0xabc", "p", at, at + 60_000, at);
    const restarted = new Wallets(fixture.h.store.handle, offlineCheck, fixture.h.clock.now);
    const stored = fixture.h.store.handle.prepare("SELECT token FROM wallet_sessions").all();
    expect(stored).toEqual([{ token: sessionKey(token) }]);
    expect(restarted.resolve(token)).toBe("0xabc");
  });
});

describe("rate limits (finding 6)", () => {
  it("stop one address asking for challenges in a loop, and no other", async () => {
    const address = new Ed25519Keypair().toSuiAddress();
    let last = 0;
    for (let asked = 0; asked < 31; asked += 1) {
      last = (await challenge("session", address, "10.1.1.1")).statusCode;
    }
    expect(last).toBe(429);
    expect((await challenge("session", address, "10.1.1.2")).statusCode).toBe(200);
  });

  it("forget a window once it has passed", () => {
    let now = 0;
    const limit = new RateLimit(2, 1000, () => now);
    expect(limit.take("a")).toBe(true);
    expect(limit.take("a")).toBe(true);
    expect(limit.take("a")).toBe(false);
    now = 1000;
    expect(limit.take("a")).toBe(true);
  });
});
