/**
 * The mint gate, the owner's four buttons, and the board switch
 * (amendment 8 §8.6.7, §8.8.11 and §8.8.12; Y2 milestone 4).
 *
 * The milestone's acceptance criteria, in order:
 *
 * - every eligibility rule, including a wallet one run short;
 * - a review run **before and after Clear**;
 * - a wallet with three bot runs **before and after Unblock**;
 * - the board switch tested **both ways**;
 * - Cosmic Jump's routes unchanged;
 * - Y1's secret checks still pass.
 *
 * **Nothing here touches a chain.** The mint reader is injected, the
 * eligibility key is a fixed test seed, and the contract is a made-up address
 * - what is being tested is the gate, not the network. The contract's own
 * behaviour is tested in Move and on a real chain (§8.8.16).
 */
import { Mode } from "@cosmic-jump/core";
import {
  SESSION_HEADER,
  type YetiBoardResponse,
  type YetiMintNoteResponse,
  type YetiProfileResponse,
} from "@cosmic-jump/shared";
import { Ed25519Keypair } from "@mysten/sui/keypairs/ed25519";
import { isValidPersonalMessageSignature } from "@mysten/sui/verify";
import type { FastifyInstance } from "fastify";
import { beforeEach, describe, expect, it } from "vitest";
import { Badges, CLIMBER_RUNS } from "../src/badges.js";
import type { BadgeChain } from "../src/badgeChain.js";
import type { SubmittedRun } from "../src/db.js";
import { EligibilitySigner, canonicalNote } from "../src/eligibility.js";
import { type MintReader, type Mints, NO_MINTS, noMints, unreachableChain } from "../src/mints.js";
import { PlaytestStore } from "../src/playtest.js";
import { buildServer } from "../src/server.js";
import { Service } from "../src/service.js";
import { BOT_RUNS_TO_BLOCK } from "../src/standing.js";
import { type SignatureCheck, Wallets } from "../src/wallet.js";
import { yetiVisibility } from "../src/visibility.js";
import { type Harness, harness } from "./helpers.js";

process.env.COSMIC_JUMP_LOG_LEVEL = "silent";

const ADMIN_CODE = "admin-code-for-tests";
const admin = { "x-cosmic-jump-admin": ADMIN_CODE };

/** A contract that does not exist. The gate never calls it. */
const CHAIN: BadgeChain = {
  network: "testnet",
  rpcUrl: "https://example.invalid",
  packageId: `0x${"ab".repeat(32)}`,
  registryId: `0x${"cd".repeat(32)}`,
  clockId: "0x6",
  slots: {
    climber: { module: "yeti_climber", mint: "mint_yeti_climber", type: "YetiClimber" },
    summit: { module: "summit_yeti", mint: "mint_summit_yeti", type: "SummitYeti" },
  },
};

const ELIGIBILITY_SEED = new Uint8Array(32).fill(0x33);

const offlineCheck: SignatureCheck = async (message, signature, address) => {
  try {
    return await isValidPersonalMessageSignature(message, signature, { offline: true, address });
  } catch {
    return false;
  }
};

/** A reader whose answer a test can set, standing in for the chain. */
class FakeMints implements MintReader {
  readonly held = new Map<string, Mints>();
  reads = 0;
  mintsFor(address: string): Promise<Mints | null> {
    this.reads += 1;
    return Promise.resolve(this.held.get(address) ?? NO_MINTS);
  }
}

interface Fixture {
  h: Harness;
  app: FastifyInstance;
  mints: FakeMints;
}

const build = (
  options: { hideUnverified?: boolean; mints?: MintReader; minting?: boolean } = {},
): Fixture => {
  const h = harness();
  const mints = new FakeMints();
  const service = new Service(h.store, h.runs, h.signer, h.clock.now, undefined, {
    badges: new Badges("test-secret"),
    mints: options.mints ?? mints,
    badgeChain: options.minting === false ? null : CHAIN,
    eligibility: options.minting === false ? null : new EligibilitySigner(ELIGIBILITY_SEED),
    visibility: yetiVisibility(options.hideUnverified === true),
  });
  const app = buildServer(service, {
    wallets: new Wallets(h.store.handle, offlineCheck, h.clock.now),
    playtest: new PlaytestStore(h.store.handle),
    adminCode: ADMIN_CODE,
  });
  return { h: { ...h, service }, app, mints };
};

let fixture: Fixture;
beforeEach(() => {
  fixture = build();
});

const signIn = async (
  app: FastifyInstance,
  keypair = new Ed25519Keypair(),
): Promise<{ token: string; address: string }> => {
  const address = keypair.toSuiAddress();
  const asked = await app.inject({
    method: "POST",
    url: "/v1/wallet/challenge",
    payload: { playerToken: "a".repeat(32), address, purpose: "session" },
  });
  const challenge = asked.json() as { playerToken: string; nonce: string; message: string };
  const { signature } = await keypair.signPersonalMessage(
    new TextEncoder().encode(challenge.message),
  );
  const opened = await app.inject({
    method: "POST",
    url: "/v1/wallet/session",
    payload: { playerToken: challenge.playerToken, address, nonce: challenge.nonce, signature },
  });
  const result = opened.json() as { ok: true; session: { token: string } };
  return { token: result.session.token, address };
};

let placed = 0;
/** A stored Yeti run, without climbing one. */
const place = (address: string, overrides: Partial<SubmittedRun> = {}): SubmittedRun => {
  placed += 1;
  const id = `run-${placed}-${address.slice(2, 8)}`;
  const run: SubmittedRun = {
    id,
    day: "2026-11-27",
    nickname: "",
    metres: 100 + placed,
    frames: 500,
    tape: "",
    tapeHash: id,
    traceHash: 1,
    claimedMetres: 100,
    claimedFrames: 500,
    clientBuild: "test",
    flags: [],
    signals: {},
    rulesVersion: 13,
    summited: false,
    struck: false,
    thorny: false,
    burned: false,
    mode: Mode.YETI,
    ip: "10.0.0.1",
    createdAt: fixture.h.clock.now(),
    rejection: null,
    openRunId: id,
    seedHash: id,
    signature: "",
    playerToken: "a".repeat(32),
    walletAddress: address,
    characterId: "lofi-the-yeti",
    verdict: "clean",
    verdictScore: 0,
    decision: "",
    decidedAt: 0,
    shotsFired: 0,
    defeated: [],
    pickedUp: [],
    haloRescues: 0,
    haloDefeats: 0,
    bubblePops: 0,
    latency: {},
    playtest: true,
    ...overrides,
  };
  fixture.h.store.insertRun(run);
  return run;
};

const note = async (
  token: string,
  slot: "climber" | "summit",
): Promise<YetiMintNoteResponse> => {
  const response = await fixture.app.inject({
    method: "POST",
    url: "/v1/yeti/badges/note",
    headers: { [SESSION_HEADER]: token },
    payload: { slot },
  });
  expect(response.statusCode).toBe(200);
  return response.json() as YetiMintNoteResponse;
};

const profileOf = async (address: string, token?: string): Promise<YetiProfileResponse> => {
  const response = await fixture.app.inject({
    method: "GET",
    url: `/v1/yeti/profile/${address}`,
    ...(token === undefined ? {} : { headers: { [SESSION_HEADER]: token } }),
  });
  expect(response.statusCode).toBe(200);
  return response.json() as YetiProfileResponse;
};

const decide = async (runId: string, decision: string): Promise<void> => {
  const response = await fixture.app.inject({
    method: "POST",
    url: `/admin/yeti/runs/${runId}/decide`,
    headers: admin,
    payload: { decision, back: "all" },
  });
  expect(response.statusCode).toBe(303);
};

/* ------------------------------------------- the Yeti Climber badge */

describe("the Yeti Climber rule: ten runs that count", () => {
  it("refuses a wallet one run short, and says only that it is being verified", async () => {
    const { token, address } = await signIn(fixture.app);
    for (let at = 0; at < CLIMBER_RUNS - 1; at += 1) place(address);

    const answer = await note(token, "climber");
    expect(answer.ok).toBe(false);
    if (answer.ok) throw new Error("it should have refused");
    expect(answer.reason).toBe("PENDING");
    // No verdict, no signal, no number, no threshold (§8.6.1).
    expect(JSON.stringify(answer)).not.toMatch(/clean|review|bot|score|\b9\b|\b10\b/);
  });

  it("signs for a wallet with ten, and the note is the server's own bytes", async () => {
    const { token, address } = await signIn(fixture.app);
    for (let at = 0; at < CLIMBER_RUNS; at += 1) place(address);

    const answer = await note(token, "climber");
    expect(answer.ok).toBe(true);
    if (!answer.ok) throw new Error("it should have signed");

    expect(answer.call.target).toBe(`${CHAIN.packageId}::yeti_climber::mint_yeti_climber`);
    expect(answer.network).toBe("testnet");
    const [registry, signature, expiry, clock] = answer.call.arguments;
    expect(registry).toEqual({ kind: "object", value: CHAIN.registryId });
    expect(clock).toEqual({ kind: "object", value: "0x6" });
    expect(expiry).toEqual({ kind: "u64", value: String(answer.expiresAt) });

    // The signature is over the note this server would build, by this key.
    const { createPublicKey, verify } = await import("node:crypto");
    const signer = new EligibilitySigner(ELIGIBILITY_SEED);
    const key = createPublicKey({
      key: Buffer.concat([
        Buffer.from("302a300506032b6570032100", "hex"),
        Buffer.from(signer.publicKeyHex, "hex"),
      ]),
      format: "der",
      type: "spki",
    });
    const message = canonicalNote({
      registryId: CHAIN.registryId,
      slot: "climber",
      address,
      expiresAt: answer.expiresAt,
    });
    expect(signature?.kind).toBe("vector_u8");
    expect(
      verify(null, message, key, Buffer.from(String(signature?.value ?? ""), "hex")),
    ).toBe(true);
  });

  it("is short-lived", async () => {
    const { token, address } = await signIn(fixture.app);
    for (let at = 0; at < CLIMBER_RUNS; at += 1) place(address);
    const answer = await note(token, "climber");
    if (!answer.ok) throw new Error("it should have signed");
    expect(answer.expiresAt - fixture.h.clock.now()).toBe(5 * 60 * 1000);
  });

  it("will not sign twice for a badge the wallet already owns", async () => {
    const { token, address } = await signIn(fixture.app);
    for (let at = 0; at < CLIMBER_RUNS; at += 1) place(address);
    fixture.mints.held.set(address, { climber: true, summit: false });
    const answer = await note(token, "climber");
    expect(answer.ok).toBe(false);
  });

  it("needs a session: a signed-out caller is refused like anybody else", async () => {
    const response = await fixture.app.inject({
      method: "POST",
      url: "/v1/yeti/badges/note",
      payload: { slot: "climber" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ ok: false, reason: "PENDING" });
  });

  it("does not count another wallet's runs", async () => {
    const { token, address } = await signIn(fixture.app);
    const other = new Ed25519Keypair().toSuiAddress();
    for (let at = 0; at < CLIMBER_RUNS; at += 1) place(other);
    place(address);
    expect((await note(token, "climber")).ok).toBe(false);
  });

  it("does not count a rejected run", async () => {
    const { token, address } = await signIn(fixture.app);
    for (let at = 0; at < CLIMBER_RUNS - 1; at += 1) place(address);
    place(address, { rejection: "SCORE_MISMATCH" });
    expect((await note(token, "climber")).ok).toBe(false);
  });

  it("does not count a Cosmic Jump run", async () => {
    const { token, address } = await signIn(fixture.app);
    for (let at = 0; at < CLIMBER_RUNS - 1; at += 1) place(address);
    place(address, { mode: Mode.CLASSIC });
    expect((await note(token, "climber")).ok).toBe(false);
  });
});

/* -------------------------------------------- the summit badge's rule */

describe("the summit rule: one accepted summit run", () => {
  it("refuses a wallet that has climbed but not summited", async () => {
    const { token, address } = await signIn(fixture.app);
    for (let at = 0; at < CLIMBER_RUNS; at += 1) place(address);
    expect((await note(token, "summit")).ok).toBe(false);
  });

  it("signs for one summit run, however few runs the wallet has", async () => {
    const { token, address } = await signIn(fixture.app);
    place(address, { summited: true });
    const answer = await note(token, "summit");
    expect(answer.ok).toBe(true);
    if (!answer.ok) throw new Error("it should have signed");
    expect(answer.call.target).toBe(`${CHAIN.packageId}::summit_yeti::mint_summit_yeti`);
  });

  it("does not count a summit the verifier rejected", async () => {
    const { token, address } = await signIn(fixture.app);
    place(address, { summited: true, rejection: "SCORE_MISMATCH" });
    expect((await note(token, "summit")).ok).toBe(false);
  });
});

/* ----------------------------------- a run in review, before and after Clear */

describe("a run in review", () => {
  it("counts for nothing until the owner clears it, and then it counts", async () => {
    const { token, address } = await signIn(fixture.app);
    for (let at = 0; at < CLIMBER_RUNS - 1; at += 1) place(address);
    const waiting = place(address, { verdict: "review", verdictScore: 2 });

    // Ten accepted runs, but one of them is waiting, so the gate says no.
    expect((await note(token, "climber")).ok).toBe(false);
    // And the profile agrees with the gate rather than contradicting it.
    expect((await profileOf(address)).runs).toBe(CLIMBER_RUNS - 1);

    await decide(waiting.id, "cleared");

    expect((await note(token, "climber")).ok).toBe(true);
    expect((await profileOf(address)).runs).toBe(CLIMBER_RUNS);
  });

  it("a cleared run keeps its verdict, so the record shows both", async () => {
    const { address } = await signIn(fixture.app);
    const waiting = place(address, { verdict: "review", verdictScore: 2 });
    await decide(waiting.id, "cleared");
    const after = fixture.h.store.runById(waiting.id);
    expect(after?.verdict).toBe("review");
    expect(after?.decision).toBe("cleared");
    expect(after?.decidedAt).toBe(fixture.h.clock.now());
  });

  it("Reverse puts it back to the verdict", async () => {
    const { token, address } = await signIn(fixture.app);
    for (let at = 0; at < CLIMBER_RUNS - 1; at += 1) place(address);
    const waiting = place(address, { verdict: "review" });
    await decide(waiting.id, "cleared");
    expect((await note(token, "climber")).ok).toBe(true);
    await decide(waiting.id, "");
    expect((await note(token, "climber")).ok).toBe(false);
    expect(fixture.h.store.runById(waiting.id)?.verdict).toBe("review");
  });

  it("Confirm takes a clean run out of the count", async () => {
    const { token, address } = await signIn(fixture.app);
    for (let at = 0; at < CLIMBER_RUNS; at += 1) place(address);
    const runs = fixture.h.service.yetiRuns(50);
    expect((await note(token, "climber")).ok).toBe(true);
    await decide(runs[0]?.id ?? "", "confirmed");
    expect((await note(token, "climber")).ok).toBe(false);
  });
});

/* ------------------------ three bot runs, before and after Unblock */

describe("a wallet with three bot runs", () => {
  const unblock = async (address: string, yes: boolean): Promise<void> => {
    const response = await fixture.app.inject({
      method: "POST",
      url: `/admin/yeti/wallets/${address}/unblock`,
      headers: admin,
      payload: { unblock: yes ? "yes" : "no", back: "all" },
    });
    expect(response.statusCode).toBe(303);
  };

  it("is blocked at three and not at two", async () => {
    const { token, address } = await signIn(fixture.app);
    place(address, { summited: true });
    for (let at = 0; at < BOT_RUNS_TO_BLOCK - 1; at += 1) {
      place(address, { verdict: "bot", verdictScore: 4 });
    }
    expect((await note(token, "summit")).ok).toBe(true);

    place(address, { verdict: "bot", verdictScore: 4 });
    expect((await note(token, "summit")).ok).toBe(false);
  });

  it("mints again after the owner unblocks it, and is blocked again after three more", async () => {
    const { token, address } = await signIn(fixture.app);
    place(address, { summited: true });
    for (let at = 0; at < BOT_RUNS_TO_BLOCK; at += 1) {
      place(address, { verdict: "bot", verdictScore: 4 });
    }
    expect((await note(token, "summit")).ok).toBe(false);

    await unblock(address, true);
    // The unblock is a TIME: the three bot runs behind it stop counting.
    expect((await note(token, "summit")).ok).toBe(true);

    // And the rule still stands in front of it.
    fixture.h.clock.advance(1000);
    for (let at = 0; at < BOT_RUNS_TO_BLOCK; at += 1) {
      place(address, { verdict: "bot", verdictScore: 4 });
    }
    expect((await note(token, "summit")).ok).toBe(false);
  });

  it("can have its unblock undone", async () => {
    const { token, address } = await signIn(fixture.app);
    place(address, { summited: true });
    for (let at = 0; at < BOT_RUNS_TO_BLOCK; at += 1) {
      place(address, { verdict: "bot", verdictScore: 4 });
    }
    await unblock(address, true);
    expect((await note(token, "summit")).ok).toBe(true);
    await unblock(address, false);
    expect((await note(token, "summit")).ok).toBe(false);
  });

  it("is unblocked by clearing enough of its bot runs, as §8.6.6 says", async () => {
    const { token, address } = await signIn(fixture.app);
    place(address, { summited: true });
    const bots = [0, 1, 2].map(() => place(address, { verdict: "bot", verdictScore: 4 }));
    expect((await note(token, "summit")).ok).toBe(false);
    await decide(bots[0]?.id ?? "", "cleared");
    expect((await note(token, "summit")).ok).toBe(true);
  });

  it("shows on the admin page as blocked, with the button", async () => {
    const { address } = await signIn(fixture.app);
    for (let at = 0; at < BOT_RUNS_TO_BLOCK; at += 1) {
      place(address, { verdict: "bot", verdictScore: 4 });
    }
    const page = await fixture.app.inject({ method: "GET", url: "/admin?yeti=all", headers: admin });
    expect(page.body).toContain("This wallet is blocked.");
    expect(page.body).toContain(`/admin/yeti/wallets/${address}/unblock`);
    expect(page.body).toContain("1 wallet is blocked");
  });

  it("the admin page says how many runs are waiting", async () => {
    const { address } = await signIn(fixture.app);
    place(address, { verdict: "review" });
    place(address, { verdict: "review" });
    const page = await fixture.app.inject({ method: "GET", url: "/admin?yeti=all", headers: admin });
    expect(page.body).toContain("2 runs are waiting on you");
  });

  it("refuses the buttons to anybody without the admin code", async () => {
    const { address } = await signIn(fixture.app);
    const run = place(address, { verdict: "review" });
    const refused = await fixture.app.inject({
      method: "POST",
      url: `/admin/yeti/runs/${run.id}/decide`,
      payload: { decision: "cleared" },
    });
    expect(refused.statusCode).toBe(401);
    expect(fixture.h.store.runById(run.id)?.decision).toBe("");
  });
});

/* ------------------------- the buttons, posted exactly as a browser does */

describe("the admin buttons as a browser posts them", () => {
  /** A plain HTML form: url-encoded, not JSON. */
  const form = (fields: Record<string, string>) => ({
    headers: { ...admin, "content-type": "application/x-www-form-urlencoded" },
    payload: new URLSearchParams(fields).toString(),
  });

  it("Clear, Confirm and Reverse each redirect and save the decision", async () => {
    const { address } = await signIn(fixture.app);
    const run = place(address, { verdict: "review" });
    for (const decision of ["cleared", "confirmed", ""]) {
      const response = await fixture.app.inject({
        method: "POST",
        url: `/admin/yeti/runs/${run.id}/decide`,
        ...form({ back: "all", decision }),
      });
      expect(response.statusCode).toBe(303);
      expect(response.headers.location).toBe("/admin?yeti=all#top");
      expect(fixture.h.store.runById(run.id)?.decision).toBe(decision);
    }
  });

  it("Unblock redirects and unblocks the wallet", async () => {
    const { address } = await signIn(fixture.app);
    for (let at = 0; at < BOT_RUNS_TO_BLOCK; at += 1) {
      place(address, { verdict: "bot", verdictScore: 4 });
    }
    expect(fixture.h.service.yetiWalletBlocked(address)).toBe(true);
    const response = await fixture.app.inject({
      method: "POST",
      url: `/admin/yeti/wallets/${address}/unblock`,
      ...form({ back: "review", unblock: "yes" }),
    });
    expect(response.statusCode).toBe(303);
    expect(response.headers.location).toBe("/admin?yeti=review#top");
    expect(fixture.h.service.yetiWalletBlocked(address)).toBe(false);
  });

  it("leaves every other route taking JSON only", async () => {
    const { token } = await signIn(fixture.app);
    const response = await fixture.app.inject({
      method: "POST",
      url: "/v1/yeti/badges/note",
      headers: { [SESSION_HEADER]: token, "content-type": "application/x-www-form-urlencoded" },
      payload: "slot=climber",
    });
    expect(response.statusCode).toBe(415);
  });
});

/* ----------------------------------------- the board switch, both ways */

describe("the board switch", () => {
  const boardOf = async (app: FastifyInstance): Promise<YetiBoardResponse> => {
    const response = await app.inject({ method: "GET", url: "/v1/yeti/leaderboard?window=all" });
    expect(response.statusCode).toBe(200);
    return response.json() as YetiBoardResponse;
  };

  it("is OFF by default, and the boards are exactly what they were", async () => {
    const { address } = await signIn(fixture.app);
    place(address, { metres: 500, verdict: "review" });
    const bot = new Ed25519Keypair().toSuiAddress();
    place(bot, { metres: 900, verdict: "bot" });

    const board = await boardOf(fixture.app);
    // Every run shows, whatever its verdict. This is the assertion the
    // owner's decision of 27 November 2026 turns on.
    expect(board.entries.map((entry) => entry.metres)).toEqual([900, 500]);
    expect(fixture.h.service.hidingUnverified).toBe(false);
  });

  it("hides review and bot runs when it is ON", async () => {
    fixture = build({ hideUnverified: true });
    const { address } = await signIn(fixture.app);
    place(address, { metres: 500, verdict: "review" });
    const bot = new Ed25519Keypair().toSuiAddress();
    place(bot, { metres: 900, verdict: "bot" });
    const clean = new Ed25519Keypair().toSuiAddress();
    place(clean, { metres: 200, verdict: "clean" });

    const board = await boardOf(fixture.app);
    expect(board.entries.map((entry) => entry.metres)).toEqual([200]);
  });

  it("shows a wallet's next best run when its best one is hidden", async () => {
    fixture = build({ hideUnverified: true });
    const { address } = await signIn(fixture.app);
    place(address, { metres: 900, verdict: "review" });
    place(address, { metres: 400, verdict: "clean" });

    const board = await boardOf(fixture.app);
    expect(board.entries.map((entry) => entry.metres)).toEqual([400]);
  });

  it("takes a blocked wallet off the board entirely when it is ON", async () => {
    fixture = build({ hideUnverified: true });
    const { address } = await signIn(fixture.app);
    place(address, { metres: 900, verdict: "clean" });
    for (let at = 0; at < BOT_RUNS_TO_BLOCK; at += 1) {
      place(address, { metres: 10, verdict: "bot" });
    }
    const board = await boardOf(fixture.app);
    expect(board.entries).toEqual([]);
  });

  it("puts a cleared run back on the board when it is ON", async () => {
    fixture = build({ hideUnverified: true });
    const { address } = await signIn(fixture.app);
    const waiting = place(address, { metres: 700, verdict: "review" });
    expect((await boardOf(fixture.app)).entries).toEqual([]);
    await decide(waiting.id, "cleared");
    expect((await boardOf(fixture.app)).entries.map((entry) => entry.metres)).toEqual([700]);
  });
});

/* --------------------------------------------- the cabinet and the chain */

describe("the trophy cabinet reads the chain", () => {
  it("marks a badge minted, and says so to anybody", async () => {
    const { address } = await signIn(fixture.app);
    for (let at = 0; at < CLIMBER_RUNS; at += 1) place(address);
    fixture.mints.held.set(address, { climber: true, summit: false });

    const anyone = await profileOf(address);
    const climber = anyone.trophies.find((slot) => slot.slot === "climber");
    expect(climber?.minted).toBe(true);
    expect(climber?.mintNote).toBe("Minted, and in this wallet.");
    // Nobody else gets a Mint button.
    expect(climber?.mintable).not.toBe(true);
  });

  it("offers a Mint button only to the wallet itself", async () => {
    const { token, address } = await signIn(fixture.app);
    for (let at = 0; at < CLIMBER_RUNS; at += 1) place(address);

    const stranger = await profileOf(address);
    expect(stranger.trophies[0]?.mintable).not.toBe(true);
    expect(stranger.trophies[0]?.mintNote).toBe("Earned. Not minted yet.");

    const own = await profileOf(address, token);
    expect(own.trophies[0]?.mintable).toBe(true);
    expect(own.trophies[0]?.mintNote).toBe("Earned, and ready to mint.");
  });

  it("does not offer one for a badge that is earned but not clean", async () => {
    const { token, address } = await signIn(fixture.app);
    for (let at = 0; at < CLIMBER_RUNS; at += 1) place(address);
    const extra = place(address, { verdict: "bot" });
    place(address, { verdict: "bot" });
    place(address, { verdict: "bot" });
    expect(extra).toBeDefined();

    const own = await profileOf(address, token);
    const climber = own.trophies[0];
    expect(climber?.state).toBe("earned");
    expect(climber?.mintable).not.toBe(true);
    // And it never says why (§8.6.1).
    expect(climber?.mintNote).toBe("Earned. This climb is still being verified.");
    expect(JSON.stringify(own)).not.toMatch(/\bbot\b|\breview\b|blocked/);
  });

  /**
   * The half of open question 10 that Y1 could not build: once somebody has
   * summited **and minted**, anybody who opens their profile sees the badge.
   */
  it("shows the summit badge to anybody once it is minted, and to nobody before", async () => {
    const { address } = await signIn(fixture.app);
    place(address, { summited: true });

    const before = await profileOf(address);
    expect(before.trophies.map((slot) => slot.slot)).toEqual(["climber"]);

    fixture.mints.held.set(address, { climber: false, summit: true });
    const after = await profileOf(address);
    expect(after.trophies.map((slot) => slot.slot)).toEqual(["climber", "summit"]);
    const summit = after.trophies.find((slot) => slot.slot === "summit");
    // With a line on how it was earned, which is the rest of question 10.
    expect(summit?.how).toContain("summit");
    expect(summit?.minted).toBe(true);
  });

  /**
   * A badge in the wallet outranks the run count.
   *
   * The live site found this one: the proving script minted against its own
   * throwaway database, so the real server saw a wallet holding a badge and
   * no runs - and drew the slot as **locked**, above a badge sitting in
   * somebody's wallet. Y3 makes that the ordinary case rather than a corner,
   * because the Mainnet launch resets the runs (§8.9) and leaves every
   * Testnet minter exactly here.
   */
  it("calls a minted badge earned, however few runs the wallet has now", async () => {
    const { address } = await signIn(fixture.app);
    // No runs at all, and both badges held on-chain.
    fixture.mints.held.set(address, { climber: true, summit: true });

    const profile = await profileOf(address);
    expect(profile.runs).toBe(0);
    const climber = profile.trophies.find((slot) => slot.slot === "climber");
    expect(climber?.state).toBe("earned");
    expect(climber?.mintNote).toBe("Minted, and in this wallet.");
    const summit = profile.trophies.find((slot) => slot.slot === "summit");
    expect(summit?.state).toBe("earned");
    expect(summit?.mintNote).toBe("Minted, and in this wallet.");
  });

  it("says nothing about minting when the chain cannot be reached", async () => {
    fixture = build({ mints: unreachableChain });
    const { token, address } = await signIn(fixture.app);
    for (let at = 0; at < CLIMBER_RUNS; at += 1) place(address);
    const own = await profileOf(address, token);
    // Absent, not false: a node being down must not turn a minted badge into
    // an unminted one.
    expect(own.trophies[0]?.minted).toBeUndefined();
  });

  it("offers nothing at all on a server with no contract", async () => {
    fixture = build({ minting: false, mints: noMints });
    const { token, address } = await signIn(fixture.app);
    for (let at = 0; at < CLIMBER_RUNS; at += 1) place(address);
    const own = await profileOf(address, token);
    expect(own.trophies[0]?.mintable).not.toBe(true);
    expect((await note(token, "climber")).ok).toBe(false);
  });
});

/* ------------------------------------------------- the secret, still kept */

describe("the secret badge is still a secret", () => {
  const secretName = (): string => {
    const badges = new Badges("test-secret");
    const slot = badges
      .cabinet({ runs: 1, summited: true, own: true })
      .find((entry) => entry.slot !== "climber");
    if (slot === undefined) throw new Error("the summit slot is missing");
    return slot.name;
  };

  it("is in no answer to a wallet that has not summited", async () => {
    const { token, address } = await signIn(fixture.app);
    for (let at = 0; at < CLIMBER_RUNS; at += 1) place(address);

    const profile = JSON.stringify(await profileOf(address, token));
    const climberNote = JSON.stringify(await note(token, "climber"));
    const refusedSummit = JSON.stringify(await note(token, "summit"));

    for (const body of [profile, climberNote, refusedSummit]) {
      expect(body).not.toContain(secretName());
      expect(body).not.toContain("SummitYeti");
      expect(body).not.toContain("summit_yeti");
      expect(body).not.toContain("mint_summit_yeti");
    }
  });

  it("is in the note only once the wallet has earned it", async () => {
    const { token, address } = await signIn(fixture.app);
    place(address, { summited: true });
    const answer = JSON.stringify(await note(token, "summit"));
    expect(answer).toContain("mint_summit_yeti");
  });
});

/* ------------------------------------------- Cosmic Jump is untouched */

describe("Cosmic Jump", () => {
  it("still ranks its own runs with no wallet and no verdict", async () => {
    const address = "";
    place(address, { mode: Mode.CLASSIC, metres: 300, nickname: "Someone", verdict: "" });
    const response = await fixture.app.inject({
      method: "GET",
      url: "/v1/leaderboard/daily/2026-11-27",
    });
    expect(response.statusCode).toBe(200);
    const board = response.json() as { entries: { metres: number; nickname: string }[] };
    expect(board.entries[0]).toMatchObject({ metres: 300, nickname: "Someone" });
  });

  it("has no badge routes of its own that answer without a session", async () => {
    const refresh = await fixture.app.inject({ method: "POST", url: "/v1/yeti/badges/refresh" });
    expect(refresh.statusCode).toBe(403);
  });
});
