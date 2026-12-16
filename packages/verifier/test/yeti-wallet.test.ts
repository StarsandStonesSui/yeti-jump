/**
 * Wallet-only Yeti Jump, the Yeti boards, and the bot verdict in shadow mode
 * (amendment 8.1, 8.2, 8.6; Y1 milestone 2).
 *
 * **The signatures here are real**, as `wallet.test.ts`'s are: each test signs
 * with an actual Ed25519 keypair and the check is the SDK's own, run offline so
 * nothing here touches the network. A stubbed "returns true" check would prove
 * nothing about the thing most worth proving.
 *
 * What these tests are for, in the order the milestone asks for it:
 *
 * - a Yeti climb is refused with no session and opened with one, and the
 *   refusal happens at `open` - before the climb starts, never part-way;
 * - every Yeti run is recorded against the wallet, from the opened run rather
 *   than from anything on the wire;
 * - the boards hold one entry per wallet, over three windows;
 * - the run count and the summit flag come from verified runs only;
 * - a verdict is stored for every Yeti run and changes nothing else;
 * - the replay viewer replays a stored run to the same trace hash, and
 *   refuses anyone without the admin code;
 * - **Cosmic Jump with no wallet is exactly what it was.**
 */
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Mode, TapeRunner, runTape } from "@cosmic-jump/core";
import { Ed25519Keypair } from "@mysten/sui/keypairs/ed25519";
import { isValidPersonalMessageSignature } from "@mysten/sui/verify";
import {
  SESSION_HEADER,
  WALLET_SESSION_TTL_MS,
  type ChunkKeys,
  type OpenRunResponse,
  type SubmitRunResponse,
  type WalletChallengeResponse,
  type WalletSessionResponse,
  type WalletState,
  type YetiBoardResponse,
  chunkFromWire,
  decodeTape,
  shortAddress,
} from "@cosmic-jump/shared";
import type { FastifyInstance } from "fastify";
import { beforeEach, describe, expect, it } from "vitest";
import { clearClimb } from "../scripts/clear-yeti.js";
import type { SubmittedRun } from "../src/db.js";
import { SuiNames } from "../src/names.js";
import { PlaytestStore } from "../src/playtest.js";
import { buildServer } from "../src/server.js";
import { MIN_SUBMISSION_GAP_MS, Service } from "../src/service.js";
import { type SignatureCheck, Wallets } from "../src/wallet.js";
import { BOT_SCORE, REVIEW_SCORE, verdictOf } from "../src/verdict.js";
import { DAY, type Harness, harness, playOverHttp, wobble } from "./helpers.js";

process.env.COSMIC_JUMP_LOG_LEVEL = "silent";

const ADMIN_CODE = "admin-code-for-tests";

/** The SDK's own check, offline so nothing here needs a node. */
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
}

/**
 * A server with the wallet routes, the admin page and the replay viewer.
 *
 * **With the wallet routes**, which is what makes the Yeti gate real: a server
 * built without them cannot sign anybody in, so it does not pretend to check
 * (amendment 8.1.3). Every existing test builds one without, which is why none
 * of them had to change.
 */
const build = (): Fixture => {
  const h = harness();
  const wallets = new Wallets(h.store.handle, offlineCheck, h.clock.now);
  const app = buildServer(h.service, {
    wallets,
    playtest: new PlaytestStore(h.store.handle),
    adminCode: ADMIN_CODE,
  });
  return { h, app };
};

/** Signs in a fresh wallet and returns its session token and address. */
const signIn = async (
  fixture: Fixture,
  keypair: Ed25519Keypair = new Ed25519Keypair(),
  playerToken = "a".repeat(32),
): Promise<{ token: string; address: string; keypair: Ed25519Keypair }> => {
  const address = keypair.toSuiAddress();
  const asked = await fixture.app.inject({
    method: "POST",
    url: "/v1/wallet/challenge",
    payload: { playerToken, address, purpose: "session" },
  });
  expect(asked.statusCode).toBe(200);
  const challenge = asked.json() as WalletChallengeResponse;
  const { signature } = await keypair.signPersonalMessage(
    new TextEncoder().encode(challenge.message),
  );
  const response = await fixture.app.inject({
    method: "POST",
    url: "/v1/wallet/session",
    payload: { playerToken: challenge.playerToken, address, nonce: challenge.nonce, signature },
  });
  expect(response.statusCode).toBe(200);
  const result = response.json() as WalletSessionResponse;
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error("the session was refused");
  expect(result.session.address).toBe(address);
  return { token: result.session.token, address, keypair };
};

const openYeti = (
  fixture: Fixture,
  token: string | null,
): Promise<{ statusCode: number; body: string }> =>
  fixture.app
    .inject({
      method: "POST",
      url: "/v1/runs/open",
      payload: { mode: Mode.YETI },
      remoteAddress: "10.0.0.1",
      ...(token === null ? {} : { headers: { [SESSION_HEADER]: token } }),
    })
    .then((response) => ({ statusCode: response.statusCode, body: response.body }));

/** A whole Yeti climb over HTTP, signed in, submitted, and stored. */
const climbYeti = async (
  fixture: Fixture,
  session: { token: string },
  options: { ip?: string; nickname?: string } = {},
): Promise<{ response: SubmitRunResponse; run: SubmittedRun }> => {
  const headers = { [SESSION_HEADER]: session.token };
  const played = await playOverHttp(fixture.app, fixture.h, {
    mode: Mode.YETI,
    headers,
    ip: options.ip ?? "10.0.0.1",
  });
  fixture.h.clock.advance(MIN_SUBMISSION_GAP_MS);
  const submitted = await fixture.app.inject({
    method: "POST",
    url: `/v1/runs/${played.runId}/submit`,
    payload: { tape: played.tape, nickname: options.nickname ?? "Climber" },
    remoteAddress: options.ip ?? "10.0.0.1",
    headers,
  });
  expect(submitted.statusCode).toBe(200);
  const response = submitted.json() as SubmitRunResponse;
  expect(response.accepted).toBe(true);
  const run = fixture.h.store.runById(response.runId ?? "");
  expect(run).not.toBeNull();
  return { response, run: run as SubmittedRun };
};

let fixture: Fixture;

beforeEach(() => {
  fixture = build();
});

describe("a Yeti climb needs a signed-in wallet", () => {
  it("refuses to open one with no session at all", async () => {
    const refused = await openYeti(fixture, null);
    // 403, not 401: a 401 means the invite code to this client, and a Yeti
    // player must never be shown a code screen for a climb that needs none.
    expect(refused.statusCode).toBe(403);
    expect(JSON.parse(refused.body)).toEqual({ rejection: "WALLET_REQUIRED" });
  });

  it("refuses a token that was never issued", async () => {
    const refused = await openYeti(fixture, "f".repeat(64));
    expect(refused.statusCode).toBe(403);
  });

  it("opens one for a wallet that signed in", async () => {
    const session = await signIn(fixture);
    const opened = await openYeti(fixture, session.token);
    expect(opened.statusCode).toBe(200);
    expect((JSON.parse(opened.body) as OpenRunResponse).mode).toBe(Mode.YETI);
  });

  it("refuses one whose session has gone stale, and keeps the runs", async () => {
    const session = await signIn(fixture);
    const { run } = await climbYeti(fixture, session);
    expect(run.walletAddress).toBe(session.address);

    // Past its last use by more than the whole window.
    fixture.h.clock.advance(WALLET_SESSION_TTL_MS + 1);
    const refused = await openYeti(fixture, session.token);
    expect(refused.statusCode).toBe(403);

    // The run is still the wallet's: nothing was ever keyed on the session.
    expect(fixture.h.service.yetiWalletStats(session.address).runs).toBe(1);
  });

  it("slides the session forward as it is used, so an active player stays in", async () => {
    const session = await signIn(fixture);
    // Most of the window passes, and then the player opens the game, which
    // reads the session - and that read is what moves the expiry.
    fixture.h.clock.advance(WALLET_SESSION_TTL_MS - 1000);
    const read = await fixture.app.inject({
      method: "GET",
      url: "/v1/wallet/session",
      headers: { [SESSION_HEADER]: session.token },
    });
    expect(read.statusCode).toBe(200);
    expect((read.json() as { address: string | null }).address).toBe(session.address);

    // A day later - well past the original expiry - they can still climb.
    fixture.h.clock.advance(24 * 60 * 60 * 1000);
    expect((await openYeti(fixture, session.token)).statusCode).toBe(200);
  });

  it("signs the same wallet in on a second device, and writes no link", async () => {
    const first = await signIn(fixture);
    const second = await signIn(fixture, first.keypair, "b".repeat(32));
    expect(second.address).toBe(first.address);
    expect(second.token).not.toBe(first.token);

    // Both devices can climb.
    expect((await openYeti(fixture, first.token)).statusCode).toBe(200);
    fixture.h.clock.advance(MIN_SUBMISSION_GAP_MS);
    expect((await openYeti(fixture, second.token)).statusCode).toBe(200);

    /**
     * And nothing was linked (amendment 8.1.4). This is the whole reason a
     * session is not a link: `wallet_links` allows one address per player
     * token, so the second device would have been refused with
     * `ADDRESS_TAKEN` - correctly, by the rules that keep one player off a
     * board twice.
     */
    for (const player of ["a".repeat(32), "b".repeat(32)]) {
      const state = await fixture.app.inject({
        method: "GET",
        url: `/v1/wallet/link?player=${player}`,
      });
      expect((state.json() as WalletState).address).toBeNull();
    }
  });

  it("signs out one device and leaves the other signed in", async () => {
    const first = await signIn(fixture);
    const second = await signIn(fixture, first.keypair, "b".repeat(32));
    const out = await fixture.app.inject({
      method: "POST",
      url: "/v1/wallet/session/end",
      payload: {},
      headers: { [SESSION_HEADER]: first.token },
    });
    expect(out.statusCode).toBe(200);
    expect((await openYeti(fixture, first.token)).statusCode).toBe(403);
    expect((await openYeti(fixture, second.token)).statusCode).toBe(200);
  });

  it("asks for no invite code, as it never has", async () => {
    // A server with a code set still lets Yeti Jump through (amendment 6,
    // decision E), and the wallet gate is the only thing in the way.
    const h = harness();
    const wallets = new Wallets(h.store.handle, offlineCheck, h.clock.now);
    const guarded: Fixture = {
      h,
      app: buildServer(h.service, { wallets, inviteCode: "the-code" }),
    };
    const session = await signIn(guarded);
    const opened = await openYeti(guarded, session.token);
    expect(opened.statusCode).toBe(200);
  });
});

describe("Cosmic Jump is unchanged", () => {
  it("opens a classic climb with no wallet, no session and no header", async () => {
    const opened = await fixture.app.inject({
      method: "POST",
      url: "/v1/runs/open",
      payload: {},
      remoteAddress: "10.0.0.2",
    });
    expect(opened.statusCode).toBe(200);
    expect((opened.json() as OpenRunResponse).mode).toBe(Mode.CLASSIC);
  });

  it("plays a whole classic climb with no wallet, and it is judged by nothing", async () => {
    const played = await playOverHttp(fixture.app, fixture.h, { ip: "10.0.0.3" });
    fixture.h.clock.advance(MIN_SUBMISSION_GAP_MS);
    const submitted = await fixture.app.inject({
      method: "POST",
      url: `/v1/runs/${played.runId}/submit`,
      payload: { tape: played.tape, nickname: "Nobody" },
      remoteAddress: "10.0.0.3",
    });
    const response = submitted.json() as SubmitRunResponse;
    expect(response.accepted).toBe(true);
    const run = fixture.h.store.runById(response.runId ?? "") as SubmittedRun;
    // No wallet, and no verdict: a verdict on a Cosmic Jump run would be a
    // number nothing could ever act on (amendment 8.6).
    expect(run.walletAddress).toBe("");
    expect(run.verdict).toBe("");
    expect(run.verdictScore).toBe(0);
  });
});

describe("a Yeti run belongs to its wallet", () => {
  it("records the address from the opened run, not from the submission", async () => {
    const session = await signIn(fixture);
    const { run } = await climbYeti(fixture, session);
    expect(run.walletAddress).toBe(session.address);
    expect(run.mode).toBe(Mode.YETI);
    // The address is nowhere in the tape, so there is nothing on the wire to
    // change: it is the server's own note of who opened the run.
    expect(run.tape).not.toContain(session.address);
  });

  it("counts verified runs and remembers a summit, from the runs themselves", async () => {
    const session = await signIn(fixture);
    await climbYeti(fixture, session);
    expect(fixture.h.service.yetiWalletStats(session.address)).toEqual({
      runs: 1,
      summited: false,
    });

    // A rejected run, written straight to the store: a SCORE_MISMATCH row
    // exists for investigation and counts for nothing.
    const rejected = fixture.h.store.runById(
      (await climbYeti(fixture, session)).response.runId ?? "",
    ) as SubmittedRun;
    fixture.h.store.insertRun({
      ...rejected,
      id: "rejected-run",
      tapeHash: "rejected-hash",
      openRunId: "rejected-open",
      rejection: "SCORE_MISMATCH",
      summited: true,
      metres: 5000,
    });
    expect(fixture.h.service.yetiWalletStats(session.address)).toEqual({
      runs: 2,
      summited: false,
    });

    // And an accepted summit, which does count.
    fixture.h.store.insertRun({
      ...rejected,
      id: "summit-run",
      tapeHash: "summit-hash",
      openRunId: "summit-open",
      summited: true,
      metres: 5000,
    });
    expect(fixture.h.service.yetiWalletStats(session.address)).toEqual({
      runs: 3,
      summited: true,
    });
  });

  it("knows nothing about a wallet that has never played", async () => {
    const stranger = new Ed25519Keypair().toSuiAddress();
    expect(fixture.h.service.yetiWalletStats(stranger)).toEqual({ runs: 0, summited: false });
  });
});

describe("the Yeti boards", () => {
  /** A stored Yeti run for a wallet, at a height, without climbing one. */
  const place = (
    template: SubmittedRun,
    address: string,
    metres: number,
    overrides: Partial<SubmittedRun> = {},
  ): void => {
    fixture.h.store.insertRun({
      ...template,
      id: `${address}-${metres}-${overrides.day ?? template.day}-${Math.random()}`,
      tapeHash: `${address}-${metres}-${Math.random()}`,
      openRunId: `${address}-${metres}-${Math.random()}`,
      walletAddress: address,
      metres,
      ...overrides,
    });
  };

  it("holds one entry per wallet: that wallet's best run", async () => {
    const session = await signIn(fixture);
    const { run } = await climbYeti(fixture, session);
    const other = new Ed25519Keypair().toSuiAddress();

    place(run, session.address, 100);
    place(run, session.address, 900);
    place(run, session.address, 400);
    place(run, other, 700);

    const board = (await fixture.h.service.yetiBoard("all", fixture.h.clock.now())) as
      YetiBoardResponse;
    // Four runs by one wallet and one by another: two rows.
    expect(board.entries.map((entry) => entry.address)).toEqual([session.address, other]);
    expect(board.entries[0]?.metres).toBe(900);
    expect(board.entries[1]?.metres).toBe(700);
    expect(board.entries[0]?.rank).toBe(1);
  });

  it("falls back to the shortened address when there is no name", async () => {
    const session = await signIn(fixture);
    await climbYeti(fixture, session);
    const board = await fixture.h.service.yetiBoard("all", fixture.h.clock.now());
    expect(board.entries[0]?.name).toBe(shortAddress(session.address));
    expect(board.entries[0]?.named).toBe(false);
  });

  it("puts a wallet's SuiNS name on its board row (amendment 8.3)", async () => {
    const session = await signIn(fixture);
    await climbYeti(fixture, session);
    /**
     * The same store and the same runs, read by a service that has a
     * resolver. Every other test in the suite uses `addressesOnly`, so no
     * test anywhere depends on somebody else's public node; this one hands in
     * a lookup of its own, which is the seam working.
     */
    const named = new Service(
      fixture.h.store,
      fixture.h.runs,
      fixture.h.signer,
      fixture.h.clock.now,
      undefined,
      { names: new SuiNames(fixture.h.store, async () => "lofi.sui", fixture.h.clock.now) },
    );
    const board = await named.yetiBoard("all", fixture.h.clock.now());
    expect(board.entries[0]?.name).toBe("lofi.sui");
    expect(board.entries[0]?.named).toBe(true);
    // Nothing is keyed on it: the row still carries the full address.
    expect(board.entries[0]?.address).toBe(session.address);
  });

  it("has three windows, and the all-time board is the one that is never empty", async () => {
    const session = await signIn(fixture);
    const { run } = await climbYeti(fixture, session);
    // A run from an earlier month, which only the all-time board can see.
    place(run, session.address, 4000, { day: "2026-07-04" });

    const all = await fixture.h.service.yetiBoard("all", fixture.h.clock.now());
    const month = await fixture.h.service.yetiBoard("month", fixture.h.clock.now());
    const day = await fixture.h.service.yetiBoard("day", fixture.h.clock.now());

    expect(all.entries[0]?.metres).toBe(4000);
    expect(all.key).toBe("");
    expect(month.key).toBe(DAY.slice(0, 7));
    expect(day.key).toBe(DAY);
    // The month and the day see only this month's run, which is the climb.
    expect(month.entries[0]?.metres).toBe(run.metres);
    expect(day.entries[0]?.metres).toBe(run.metres);
  });

  it("leaves off rejected runs and runs with no wallet", async () => {
    const session = await signIn(fixture);
    const { run } = await climbYeti(fixture, session);
    place(run, "", 9000, { walletAddress: "" });
    place(run, new Ed25519Keypair().toSuiAddress(), 8000, { rejection: "SCORE_MISMATCH" });

    const board = await fixture.h.service.yetiBoard("all", fixture.h.clock.now());
    expect(board.entries).toHaveLength(1);
    expect(board.entries[0]?.address).toBe(session.address);
  });

  it("is public: the route answers with no session and no code", async () => {
    const session = await signIn(fixture);
    await climbYeti(fixture, session);
    const response = await fixture.app.inject({
      method: "GET",
      url: "/v1/yeti/leaderboard?window=all",
    });
    expect(response.statusCode).toBe(200);
    const board = response.json() as YetiBoardResponse;
    expect(board.entries).toHaveLength(1);
    // Nothing of the reader's: with no session there is no row of their own.
    expect(board.best).toBeNull();
  });

  it("names the caller's own row when their session says who they are", async () => {
    const session = await signIn(fixture);
    const { run } = await climbYeti(fixture, session);
    for (let n = 0; n < 3; n += 1) {
      place(run, new Ed25519Keypair().toSuiAddress(), 9000 + n);
    }
    const response = await fixture.app.inject({
      method: "GET",
      url: "/v1/yeti/leaderboard?window=all",
      headers: { [SESSION_HEADER]: session.token },
    });
    const board = response.json() as YetiBoardResponse;
    expect(board.best?.address).toBe(session.address);
    expect(board.best?.rank).toBe(4);
  });

  it("does not touch Cosmic Jump's boards", async () => {
    const session = await signIn(fixture);
    await climbYeti(fixture, session);
    // The classic climb's daily board is empty, as it was.
    expect(fixture.h.service.dailyBoard(DAY, "", Mode.CLASSIC)?.entries).toHaveLength(0);
    // And the Yeti climb's own daily board, which amendment 5 built, still
    // answers: nothing was taken away, a shape was added.
    expect(fixture.h.service.dailyBoard(DAY, "", Mode.YETI)?.entries).toHaveLength(1);
  });
});

describe("the bot verdict, in shadow mode", () => {
  it("stores a verdict for every Yeti run", async () => {
    const session = await signIn(fixture);
    const { run } = await climbYeti(fixture, session);
    expect(["clean", "review", "bot"]).toContain(run.verdict);
    // And it is the verdict the flags produce, recomputed from the row.
    expect(run.verdict).toBe(verdictOf(run.flags).verdict);
    expect(run.verdictScore).toBe(verdictOf(run.flags).score);
  });

  it("weighs flags rather than counting them", () => {
    expect(verdictOf([]).verdict).toBe("clean");
    // One weak signal alone is a good player having a good run.
    expect(verdictOf(["PERFECT_LANDING"]).verdict).toBe("clean");
    // One strong signal alone is worth a look.
    expect(verdictOf(["REACTION_FLOOR"]).verdict).toBe("review");
    // Two strong ones are not an accident.
    expect(verdictOf(["REACTION_FLOOR", "FIRE_REACTION"]).verdict).toBe("bot");
    // Hold lengths from a handful of values flagged five people and nothing
    // else in the Testnet period (amendment 8 §8.9.7): alone it is clean now,
    // and beside a strong sign it is still worth a look.
    expect(verdictOf(["DWELL_QUANTISED"]).verdict).toBe("clean");
    expect(verdictOf(["REACTION_FLOOR", "DWELL_QUANTISED"]).verdict).toBe("review");
    // Two weak ones are worth a look; four are not an accident.
    expect(verdictOf(["PERFECT_LANDING", "NO_DEAD_TIME"]).verdict).toBe("review");
    expect(
      verdictOf(["PERFECT_LANDING", "NO_DEAD_TIME", "NO_CORRECTION", "DWELL_UNIFORM"]).verdict,
    ).toBe("bot");
    expect(REVIEW_SCORE).toBeLessThan(BOT_SCORE);
  });

  it("scores a flag nobody has weighed as nothing", () => {
    // A later phase adding a signal must weigh it deliberately. Until
    // somebody does, an unweighed flag must not start marking people as bots.
    expect(verdictOf(["SOMETHING_NEW"]).verdict).toBe("clean");
    expect(verdictOf(["SOMETHING_NEW"]).score).toBe(0);
  });

  it("changes nothing a player can see", async () => {
    const session = await signIn(fixture);
    const { response, run } = await climbYeti(fixture, session);
    // Not in the submission's answer.
    expect(JSON.stringify(response)).not.toContain("verdict");

    // A run marked a bot is still on the board, still counted, and still
    // ranked, because Y1 enforces nothing (amendment 8.6.3).
    fixture.h.store.insertRun({
      ...run,
      id: "the-second-run",
      tapeHash: "second-hash",
      openRunId: "second-open",
      metres: run.metres + 500,
      verdict: "bot",
      verdictScore: 6,
    });
    const board = await fixture.h.service.yetiBoard("all", fixture.h.clock.now());
    expect(board.entries[0]?.metres).toBe(run.metres + 500);
    expect(fixture.h.service.yetiWalletStats(session.address).runs).toBe(2);
    // And nothing about it is in the public board's answer either.
    const response2 = await fixture.app.inject({
      method: "GET",
      url: "/v1/yeti/leaderboard?window=all",
    });
    expect(response2.body).not.toContain("verdict");
    expect(response2.body).not.toContain("bot");
  });
});

describe("the admin replay viewer", () => {
  const admin = { authorization: `Basic ${Buffer.from(`:${ADMIN_CODE}`).toString("base64")}` };

  it("refuses anyone without the admin code", async () => {
    const session = await signIn(fixture);
    const { run } = await climbYeti(fixture, session);
    for (const url of [
      `/admin/replay/${run.id}`,
      `/admin/replay/${run.id}/data`,
      "/admin/replay/app.js",
    ]) {
      const response = await fixture.app.inject({ method: "GET", url });
      expect(response.statusCode).toBe(401);
      // And nothing about the run leaks in the refusal.
      expect(response.body).not.toContain(run.tape);
    }
  });

  it("replays a stored run to the same trace hash the verifier recorded", async () => {
    const session = await signIn(fixture);
    const { run } = await climbYeti(fixture, session);

    const response = await fixture.app.inject({
      method: "GET",
      url: `/admin/replay/${run.id}/data`,
      headers: admin,
    });
    expect(response.statusCode).toBe(200);
    const data = response.json() as {
      tape: string;
      chunks: ChunkKeys[];
      traceHash: number;
      moments: { flag: string; frame: number }[];
      factionId: number;
      mode: number;
    };

    /**
     * The viewer's own replay, frame by frame, exactly as `admin/replay.ts`
     * drives it: the verifier's own `TapeRunner` over the column the data
     * route handed back. If this hash did not match, the owner would be
     * watching a climb that never happened.
     */
    const held = new Map(data.chunks.map((wire) => [wire.index, chunkFromWire(wire)]));
    const tape = decodeTape(data.tape);
    const runner = new TapeRunner({ chunk: (index) => held.get(index) ?? null }, data.factionId, data.mode);
    for (let frame = 0; frame < tape.steer.length; frame += 1) {
      runner.advance(tape.steer.subarray(0, frame + 1), tape.fire.subarray(0, frame + 1), frame);
    }
    expect(runner.result().traceHash).toBe(data.traceHash);
    expect(data.traceHash).toBe(run.traceHash);

    // And one pass of the whole tape agrees with it, which is what the
    // verifier itself did.
    expect(
      runTape(
        { chunk: (index) => held.get(index) ?? null },
        tape.steer,
        tape.fire,
        data.factionId,
        data.mode,
      ).traceHash,
    ).toBe(run.traceHash);
  });

  it("marks the signals at the frames they fired", async () => {
    const session = await signIn(fixture);
    const { run } = await climbYeti(fixture, session);
    const response = await fixture.app.inject({
      method: "GET",
      url: `/admin/replay/${run.id}/data`,
      headers: admin,
    });
    const data = response.json() as { moments: { flag: string; frame: number }[]; frames: number };
    // Every moment is a real frame of this run, and only the three
    // per-moment signals have one (amendment 8.6.5).
    for (const moment of data.moments) {
      expect(moment.frame).toBeGreaterThanOrEqual(0);
      expect(moment.frame).toBeLessThanOrEqual(run.frames);
      expect(["REACTION_FLOOR", "FIRE_REACTION", "PERFECT_LANDING"]).toContain(moment.flag);
    }
  });

  it("lists Yeti runs on the admin page with their verdict, behind the code", async () => {
    const session = await signIn(fixture);
    const { run } = await climbYeti(fixture, session);
    fixture.h.store.insertRun({
      ...run,
      id: "a-bot-run",
      tapeHash: "a-bot-hash",
      openRunId: "a-bot-open",
      verdict: "bot",
      verdictScore: 5,
      flags: ["REACTION_FLOOR", "FIRE_REACTION"],
    });

    const refused = await fixture.app.inject({ method: "GET", url: "/admin?yeti=all" });
    expect(refused.statusCode).toBe(401);

    const page = await fixture.app.inject({ method: "GET", url: "/admin?yeti=all", headers: admin });
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain("Yeti runs");
    // Y1 asserted "shadow mode" here. From Y2 the mint gate is on, so the
    // page says what is actually true: minting is gated and the boards are
    // not (amendment 8 §8.8.11). The verdict is still never shown to a
    // player - this page is behind the admin code.
    expect(page.body).toContain("Minting is gated");
    expect(page.body).toContain("The boards are");
    expect(page.body).toContain("REACTION_FLOOR");
    // In plain words as well as the code (the reason the owner reads first).
    expect(page.body).toContain("Changed direction within 133 ms of a new platform appearing");
    expect(page.body).toContain("2 strong signs, scoring");
    expect(page.body).toContain(shortAddress(session.address));
    expect(page.body).toContain(`/admin/replay/a-bot-run`);

    // The bot filter shows the bot run and not the clean one.
    const bots = await fixture.app.inject({ method: "GET", url: "/admin?yeti=bot", headers: admin });
    expect(bots.body).toContain("a-bot-run");
    expect(bots.body).not.toContain(run.id);
  });
});

describe("the blank slate", () => {
  it("backs up every Yeti row before it clears one", async () => {
    const session = await signIn(fixture);
    const { run } = await climbYeti(fixture, session);

    /**
     * Against a **copy** of a database on disk, which is the acceptance
     * criterion: the script writes files and removes rows, and finding out
     * whether it does that correctly is not something to do on the live
     * server.
     */
    const home = mkdtempSync(join(tmpdir(), "cosmic-jump-clear-"));
    const copy = join(home, "copy.db");
    await fixture.h.store.backupTo(copy);

    const dry = await clearClimb(copy, { clear: false });
    expect(dry.rows).toBe(1);
    expect(dry.removed).toBe(0);
    expect(dry.copyPath).toBeNull();

    const cleared = await clearClimb(copy, { clear: true });
    expect(cleared.removed).toBe(1);
    expect(cleared.wallets).toBe(1);
    expect(existsSync(cleared.copyPath ?? "")).toBe(true);
    const saved = JSON.parse(readFileSync(cleared.rowsPath ?? "", "utf8")) as {
      runs: SubmittedRun[];
    };
    // The tape is in the backup, because a run without its tape is a score
    // rather than a run.
    expect(saved.runs[0]?.tape).toBe(run.tape);
    expect(saved.runs[0]?.walletAddress).toBe(session.address);

    // And the rows really are gone from the copy, while the original is
    // untouched.
    const after = await clearClimb(copy, { clear: false });
    expect(after.rows).toBe(0);
    expect(fixture.h.store.runsForBackup(Mode.YETI)).toHaveLength(1);
  });

  it("clears only the Yeti climb", async () => {
    const session = await signIn(fixture);
    await climbYeti(fixture, session);
    // A Cosmic Jump run, which must survive.
    const played = await playOverHttp(fixture.app, fixture.h, { ip: "10.0.0.9" });
    fixture.h.clock.advance(MIN_SUBMISSION_GAP_MS);
    await fixture.app.inject({
      method: "POST",
      url: `/v1/runs/${played.runId}/submit`,
      payload: { tape: played.tape, nickname: "Cosmic" },
      remoteAddress: "10.0.0.9",
    });

    const home = mkdtempSync(join(tmpdir(), "cosmic-jump-clear-"));
    const copy = join(home, "copy.db");
    await fixture.h.store.backupTo(copy);
    await clearClimb(copy, { clear: true });

    const { Store } = await import("../src/db.js");
    const reopened = new Store(copy);
    try {
      expect(reopened.runsForBackup(Mode.YETI)).toHaveLength(0);
      expect(reopened.runsForBackup(Mode.CLASSIC)).toHaveLength(1);
      // And the session survives the clearing: a player signed in on their
      // phone is still signed in afterwards.
      const sessions = reopened.handle
        .prepare("SELECT COUNT(*) AS n FROM wallet_sessions")
        .get() as { n: number };
      expect(sessions.n).toBeGreaterThan(0);
    } finally {
      reopened.close();
    }
  });
});

describe("the Mainnet reset (Y3, §8.9.9)", () => {
  it("removes only rows from before the switch, after a backup, and can be undone", async () => {
    const session = await signIn(fixture);
    const { run: old } = await climbYeti(fixture, session);
    const home = mkdtempSync(join(tmpdir(), "cosmic-jump-reset-"));
    const copy = join(home, "copy.db");
    await fixture.h.store.backupTo(copy);

    // The switch happens after the first run; a second run lands after it.
    const { Store } = await import("../src/db.js");
    const { YetiState } = await import("../src/yetiState.js");
    const { mainnetSince, restoreRows } = await import("../scripts/clear-yeti.js");
    const switchedAt = old.createdAt + 1;
    const opened = new Store(copy);
    new YetiState(opened.handle).startOn("mainnet", switchedAt);
    opened.insertRun({ ...old, id: "after-the-switch", openRunId: "o2", tapeHash: "h2", createdAt: switchedAt + 10 });
    opened.close();
    expect(mainnetSince(copy)).toBe(switchedAt);

    const reset = await clearClimb(copy, {
      clear: true,
      before: switchedAt,
      backupDir: join(home, "backups"),
      prefix: "yeti-testnet",
    });
    expect(reset.removed).toBe(1);
    expect(reset.copyPath).toContain(join(home, "backups", "yeti-testnet-backup-"));
    expect(existsSync(reset.copyPath ?? "")).toBe(true);

    const after = new Store(copy);
    expect(after.runsForBackup(Mode.YETI).map((run) => run.id)).toEqual(["after-the-switch"]);
    after.close();

    // --restore puts it back, and running it twice changes nothing.
    expect(restoreRows(copy, reset.rowsPath ?? "")).toBe(1);
    expect(restoreRows(copy, reset.rowsPath ?? "")).toBe(0);
    const restored = new Store(copy);
    expect(restored.runsForBackup(Mode.YETI)).toHaveLength(2);
    restored.close();
  });
});

describe("the simulation did not move", () => {
  it("replays a Yeti run to the same trace hash as a first climb from the same inputs", async () => {
    // Amendment 6 asserts this outright and Y1's ground rule 2 repeats it.
    // One more time here, through the wallet path, because that is the part
    // that is new: the wallet changes who a run belongs to and nothing about
    // what it scored.
    const session = await signIn(fixture);
    const { run } = await climbYeti(fixture, session);
    const tape = decodeTape(run.tape);
    const opened = fixture.h.store.runById(run.id) as SubmittedRun;

    const data = await fixture.h.service.watchable(run.id);
    expect(data).not.toBeNull();
    const held = new Map((data?.chunks ?? []).map((wire) => [wire.index, chunkFromWire(wire)]));
    const source = { chunk: (index: number) => held.get(index) ?? null };
    const asYeti = runTape(source, tape.steer, tape.fire, tape.factionId, Mode.YETI);
    const asClassic = runTape(source, tape.steer, tape.fire, tape.factionId, Mode.CLASSIC);
    expect(asYeti.traceHash).toBe(opened.traceHash);
    expect(asClassic.traceHash).toBe(asYeti.traceHash);
  });
});

// `wobble` is imported for the shape of the other test files in this folder;
// the climbs here are played by the autopilot through HTTP instead.
void wobble;
