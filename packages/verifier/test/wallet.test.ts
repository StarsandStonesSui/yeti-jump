/**
 * Linking a Sui wallet (amendment 7.1, Phase 4A milestone 2).
 *
 * The four the brief asks for - a valid signature, the wrong address, a reused
 * challenge and an expired one - plus the rules §7.1.4 states about who may
 * hold what, and one test that exists only to pin down the trap the whole
 * feature turns on.
 *
 * **The signatures here are real.** Each test signs with an actual Ed25519
 * keypair and the check is the SDK's own, run offline so no test touches the
 * network. A stubbed "returns true" check would have proved nothing about the
 * thing most worth proving.
 */
import { Ed25519Keypair } from "@mysten/sui/keypairs/ed25519";
import { isValidPersonalMessageSignature } from "@mysten/sui/verify";
import type {
  WalletChallengeResponse,
  WalletLinkResponse,
  WalletState,
} from "@cosmic-jump/shared";
import { WALLET_CHALLENGE_TTL_MS } from "@cosmic-jump/shared";
import type { FastifyInstance } from "fastify";
import { beforeEach, describe, expect, it } from "vitest";
import { buildServer } from "../src/server.js";
import { type SignatureCheck, Wallets, challengeMessage } from "../src/wallet.js";
import { Clock, harness } from "./helpers.js";

process.env.COSMIC_JUMP_LOG_LEVEL = "silent";

/**
 * The SDK's own check, offline so nothing here needs a node.
 *
 * `address` is passed, which is the whole point: see the last test in this
 * file for what happens without it. Offline cannot verify zkLogin signatures
 * (it throws), which is exactly why production passes a client instead -
 * these tests sign with Ed25519, which offline handles.
 */
const offlineCheck: SignatureCheck = async (message, signature, address) => {
  try {
    return await isValidPersonalMessageSignature(message, signature, { offline: true, address });
  } catch {
    return false;
  }
};

const PLAYER = "a".repeat(32);
const OTHER_PLAYER = "b".repeat(32);

interface Fixture {
  app: FastifyInstance;
  clock: Clock;
}

const build = (check: SignatureCheck = offlineCheck): Fixture => {
  const { store, service, clock } = harness();
  const wallets = new Wallets(store.handle, check, clock.now);
  return { app: buildServer(service, { wallets }), clock };
};

const askForChallenge = async (
  app: FastifyInstance,
  address: string,
  player = PLAYER,
): Promise<WalletChallengeResponse> => {
  const response = await app.inject({
    method: "POST",
    url: "/v1/wallet/challenge",
    payload: { playerToken: player, address },
  });
  expect(response.statusCode).toBe(200);
  return response.json() as WalletChallengeResponse;
};

const link = async (
  app: FastifyInstance,
  payload: Record<string, unknown>,
): Promise<WalletLinkResponse> => {
  const response = await app.inject({ method: "POST", url: "/v1/wallet/link", payload });
  // Every verdict is a 200, as `open`'s are: a refused signature is an answer
  // the player is shown, not a transport failure.
  expect(response.statusCode).toBe(200);
  return response.json() as WalletLinkResponse;
};

const stateOf = async (app: FastifyInstance, player = PLAYER): Promise<WalletState> => {
  const response = await app.inject({
    method: "GET",
    url: `/v1/wallet/link?player=${player}`,
  });
  expect(response.statusCode).toBe(200);
  return response.json() as WalletState;
};

/** Signs a challenge exactly as a wallet would. */
const sign = async (
  keypair: Ed25519Keypair,
  challenge: WalletChallengeResponse,
): Promise<string> => {
  const { signature } = await keypair.signPersonalMessage(
    new TextEncoder().encode(challenge.message),
  );
  return signature;
};

describe("linking a wallet", () => {
  let fixture: Fixture;
  let keypair: Ed25519Keypair;
  let address: string;

  beforeEach(() => {
    fixture = build();
    keypair = new Ed25519Keypair();
    address = keypair.toSuiAddress();
  });

  it("links an address whose owner signs the challenge", async () => {
    const challenge = await askForChallenge(fixture.app, address);
    const result = await link(fixture.app, {
      playerToken: PLAYER,
      address,
      nonce: challenge.nonce,
      signature: await sign(keypair, challenge),
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.state.address).toBe(address);
    expect(await stateOf(fixture.app)).toEqual(result.state);
  });

  it("asks the player to sign something they can read", async () => {
    const challenge = await askForChallenge(fixture.app, address);
    // A player taught to sign opaque blobs has been taught the habit every
    // wallet-draining site relies on (§7.1.2).
    expect(challenge.message).toContain("Cosmic Jump");
    expect(challenge.message).toContain(address);
    expect(challenge.message).toContain(challenge.nonce);
    expect(challenge.message).toContain("costs no gas");
    expect(challenge.message).toBe(
      challengeMessage(address, challenge.nonce, challenge.expiresAt),
    );
  });

  it("refuses a signature made by somebody other than the address claimed", async () => {
    // The attack this stops: an attacker signs the challenge perfectly well,
    // with their own key, and presents the victim's address.
    const challenge = await askForChallenge(fixture.app, address);
    const attacker = new Ed25519Keypair();
    const result = await link(fixture.app, {
      playerToken: PLAYER,
      address,
      nonce: challenge.nonce,
      signature: await sign(attacker, challenge),
    });

    expect(result).toEqual({ ok: false, rejection: "BAD_SIGNATURE" });
    expect((await stateOf(fixture.app)).address).toBeNull();
  });

  it("refuses a request naming an address the challenge was not issued for", async () => {
    const challenge = await askForChallenge(fixture.app, address);
    const other = new Ed25519Keypair();
    const result = await link(fixture.app, {
      playerToken: PLAYER,
      address: other.toSuiAddress(),
      nonce: challenge.nonce,
      signature: await sign(other, challenge),
    });

    expect(result).toEqual({ ok: false, rejection: "NO_CHALLENGE" });
  });

  it("refuses a challenge that has already been used", async () => {
    const challenge = await askForChallenge(fixture.app, address);
    const signature = await sign(keypair, challenge);
    const payload = { playerToken: PLAYER, address, nonce: challenge.nonce, signature };

    expect((await link(fixture.app, payload)).ok).toBe(true);
    expect(await link(fixture.app, payload)).toEqual({
      ok: false,
      rejection: "CHALLENGE_USED",
    });
  });

  it("spends the challenge even when the signature was refused", async () => {
    // Otherwise a nonce survives a failed attempt and an attacker can keep
    // trying signatures against it.
    const challenge = await askForChallenge(fixture.app, address);
    const attacker = new Ed25519Keypair();

    expect(
      await link(fixture.app, {
        playerToken: PLAYER,
        address,
        nonce: challenge.nonce,
        signature: await sign(attacker, challenge),
      }),
    ).toEqual({ ok: false, rejection: "BAD_SIGNATURE" });

    // Now the right signature, on the same nonce. Too late.
    expect(
      await link(fixture.app, {
        playerToken: PLAYER,
        address,
        nonce: challenge.nonce,
        signature: await sign(keypair, challenge),
      }),
    ).toEqual({ ok: false, rejection: "CHALLENGE_USED" });
  });

  it("refuses a challenge that has expired", async () => {
    const challenge = await askForChallenge(fixture.app, address);
    const signature = await sign(keypair, challenge);
    fixture.clock.advance(WALLET_CHALLENGE_TTL_MS + 1);

    expect(
      await link(fixture.app, { playerToken: PLAYER, address, nonce: challenge.nonce, signature }),
    ).toEqual({ ok: false, rejection: "CHALLENGE_EXPIRED" });
  });

  it("accepts a signature given right up to the expiry", async () => {
    const challenge = await askForChallenge(fixture.app, address);
    const signature = await sign(keypair, challenge);
    // The boundary itself is still good: a player who signs on the last
    // second has done nothing wrong.
    fixture.clock.advance(WALLET_CHALLENGE_TTL_MS);

    expect(
      (await link(fixture.app, { playerToken: PLAYER, address, nonce: challenge.nonce, signature }))
        .ok,
    ).toBe(true);
  });

  it("refuses a nonce that belongs to a different player", async () => {
    const challenge = await askForChallenge(fixture.app, address, OTHER_PLAYER);
    // "No such challenge" rather than anything that confirms who holds it.
    expect(
      await link(fixture.app, {
        playerToken: PLAYER,
        address,
        nonce: challenge.nonce,
        signature: await sign(keypair, challenge),
      }),
    ).toEqual({ ok: false, rejection: "NO_CHALLENGE" });
  });

  it("refuses an address already linked to another player", async () => {
    const first = await askForChallenge(fixture.app, address, OTHER_PLAYER);
    expect(
      (
        await link(fixture.app, {
          playerToken: OTHER_PLAYER,
          address,
          nonce: first.nonce,
          signature: await sign(keypair, first),
        })
      ).ok,
    ).toBe(true);

    const second = await askForChallenge(fixture.app, address, PLAYER);
    expect(
      await link(fixture.app, {
        playerToken: PLAYER,
        address,
        nonce: second.nonce,
        signature: await sign(keypair, second),
      }),
    ).toEqual({ ok: false, rejection: "ADDRESS_TAKEN" });
  });

  it("gives a player one wallet, and lets them change it", async () => {
    const firstChallenge = await askForChallenge(fixture.app, address);
    await link(fixture.app, {
      playerToken: PLAYER,
      address,
      nonce: firstChallenge.nonce,
      signature: await sign(keypair, firstChallenge),
    });

    const second = new Ed25519Keypair();
    const secondAddress = second.toSuiAddress();
    const secondChallenge = await askForChallenge(fixture.app, secondAddress);
    expect(
      (
        await link(fixture.app, {
          playerToken: PLAYER,
          address: secondAddress,
          nonce: secondChallenge.nonce,
          signature: await sign(second, secondChallenge),
        })
      ).ok,
    ).toBe(true);

    // One wallet, and it is the new one.
    expect((await stateOf(fixture.app)).address).toBe(secondAddress);
  });

  it("asking for a second challenge spends the first", async () => {
    const first = await askForChallenge(fixture.app, address);
    const signature = await sign(keypair, first);
    await askForChallenge(fixture.app, address);

    expect(
      await link(fixture.app, { playerToken: PLAYER, address, nonce: first.nonce, signature }),
    ).toEqual({ ok: false, rejection: "CHALLENGE_USED" });
  });

  it("reports no wallet for a player who has never linked one", async () => {
    expect(await stateOf(fixture.app)).toEqual({ address: null, linkedAt: null });
  });

  it("disconnects without losing anything", async () => {
    const challenge = await askForChallenge(fixture.app, address);
    await link(fixture.app, {
      playerToken: PLAYER,
      address,
      nonce: challenge.nonce,
      signature: await sign(keypair, challenge),
    });

    const response = await fixture.app.inject({
      method: "POST",
      url: "/v1/wallet/unlink",
      payload: { playerToken: PLAYER },
    });
    expect(response.statusCode).toBe(200);
    expect(await stateOf(fixture.app)).toEqual({ address: null, linkedAt: null });

    // And the address is free again, because unlinking is a disconnect.
    const again = await askForChallenge(fixture.app, address);
    expect(
      (
        await link(fixture.app, {
          playerToken: PLAYER,
          address,
          nonce: again.nonce,
          signature: await sign(keypair, again),
        })
      ).ok,
    ).toBe(true);
  });

  it("refuses an address that is not a Sui address", async () => {
    const response = await fixture.app.inject({
      method: "POST",
      url: "/v1/wallet/challenge",
      payload: { playerToken: PLAYER, address: "0xnot-an-address" },
    });
    expect(response.statusCode).toBe(400);
  });

  it("does not link when the check cannot reach the network", async () => {
    // `nodeSignatureCheck` answers false rather than throwing, and a server
    // that cannot verify must not link.
    const offline = build(async () => false);
    const challenge = await askForChallenge(offline.app, address);
    expect(
      await link(offline.app, {
        playerToken: PLAYER,
        address,
        nonce: challenge.nonce,
        signature: await sign(keypair, challenge),
      }),
    ).toEqual({ ok: false, rejection: "BAD_SIGNATURE" });
  });
});

describe("the wallet routes are absent without a Wallets", () => {
  it("answers 404, so an older server simply shows no button", async () => {
    const { service } = harness();
    const app = buildServer(service, {});
    const response = await app.inject({
      method: "GET",
      url: `/v1/wallet/link?player=${PLAYER}`,
    });
    expect(response.statusCode).toBe(404);
  });
});

describe("the trap this whole feature turns on", () => {
  /**
   * Not a test of our code: a test of the SDK, pinned here because the entire
   * security of §7.1.2 rests on one option being passed.
   *
   * Without `address`, verification asks "is this a well-formed signature",
   * not "is this *their* signature" - so a signature anyone can make passes.
   * If a refactor ever drops the option, the `BAD_SIGNATURE` tests above would
   * still pass for the right reason only by luck; this one says plainly why
   * the option is there.
   */
  it("verifies any valid signature when no address is given", async () => {
    const message = new TextEncoder().encode("link my wallet");
    const anybody = new Ed25519Keypair();
    const { signature } = await anybody.signPersonalMessage(message);
    const victim = new Ed25519Keypair().toSuiAddress();

    // No address: passes, although the signer is not the victim.
    expect(await isValidPersonalMessageSignature(message, signature, { offline: true })).toBe(true);
    // With the address, which is what the server does: refused.
    expect(
      await isValidPersonalMessageSignature(message, signature, {
        offline: true,
        address: victim,
      }),
    ).toBe(false);
  });
});

describe("a player who has never climbed", () => {
  /**
   * There is no token until the first `open` (amendment 4.1.11), and wanting
   * to connect a wallet before the first climb is ordinary. The challenge
   * route issues one with the same function `open` uses, and the client keeps
   * it exactly as it keeps that one.
   */
  it("is given a player token with the challenge, and can link with it", async () => {
    const fixture = build();
    const keypair = new Ed25519Keypair();
    const address = keypair.toSuiAddress();

    const response = await fixture.app.inject({
      method: "POST",
      url: "/v1/wallet/challenge",
      payload: { address },
    });
    expect(response.statusCode).toBe(200);
    const challenge = response.json() as WalletChallengeResponse;
    expect(challenge.playerToken).toMatch(/^[0-9a-f]{32}$/);

    const result = await link(fixture.app, {
      playerToken: challenge.playerToken,
      address,
      nonce: challenge.nonce,
      signature: await sign(keypair, challenge),
    });
    expect(result.ok).toBe(true);
    expect((await stateOf(fixture.app, challenge.playerToken)).address).toBe(address);
  });
});
