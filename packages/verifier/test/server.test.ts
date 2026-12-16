import { PREFETCH_CHUNKS, RULES_VERSION } from "@cosmic-jump/core";
import type { ChunkKeys, OpenRunResponse, SubmitRunResponse } from "@cosmic-jump/shared";
import { beforeEach, describe, expect, it } from "vitest";
import { buildServer } from "../src/server.js";
import { MIN_OPEN_GAP_MS, MIN_SUBMISSION_GAP_MS } from "../src/service.js";
import { autoTape } from "../../core/test/helpers.js";
import {
  DAY,
  FetchedChunks,
  type Harness,
  MONTH,
  harness,
  honestTape,
  playOverHttp,
} from "./helpers.js";

process.env.COSMIC_JUMP_LOG_LEVEL = "silent";

let h: Harness;
let app: ReturnType<typeof buildServer>;

beforeEach(() => {
  h = harness();
  app = buildServer(h.service);
});

const open = (payload: Record<string, unknown> = {}, ip = "10.0.0.1") =>
  app.inject({ method: "POST", url: "/v1/runs/open", payload, remoteAddress: ip });

const submit = (
  runId: string,
  tape: string,
  nickname = "Climber",
  ip = "10.0.0.1",
  characterId?: string,
) =>
  app.inject({
    method: "POST",
    url: `/v1/runs/${runId}/submit`,
    payload: { tape, nickname, ...(characterId === undefined ? {} : { characterId }) },
    remoteAddress: ip,
  });

describe("routes", () => {
  it("reports liveness", async () => {
    const response = await app.inject({ method: "GET", url: "/healthz" });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ ok: true });
  });

  it("publishes the key a record's signature is checked against", async () => {
    const response = await app.inject({ method: "GET", url: "/v1/verifier/key" });
    expect(response.statusCode).toBe(200);
    const body = response.json() as { algorithm: string; publicKey: string };
    expect(body.algorithm).toBe("ed25519");
    expect(body.publicKey).toMatch(/^[0-9a-f]{64}$/);
  });

  it("opens a run and hands over the first chunks and a player token", async () => {
    const response = await open();
    expect(response.statusCode).toBe(200);
    const body = response.json() as OpenRunResponse;

    expect(body.runId).toMatch(/^[0-9a-f-]{36}$/);
    expect(body.rulesVersion).toBe(RULES_VERSION);
    expect(body.playerToken).toMatch(/^[0-9a-f]{32}$/);
    expect(body.chunks).toHaveLength(PREFETCH_CHUNKS);
    expect(body.chunks[0]?.index).toBe(0);
    // Nothing in the first chunk says how tall the climb is.
    expect(JSON.stringify(body)).not.toContain("terminal");
    expect(body.chunks[0]?.bands.map((band) => band.index)).toEqual([0]);
  });

  it("keeps a token it is given and refuses one that is not a token", async () => {
    const first = (await open()).json() as OpenRunResponse;
    h.clock.advance(MIN_OPEN_GAP_MS);
    const again = (await open({ playerToken: first.playerToken })).json() as OpenRunResponse;
    expect(again.playerToken).toBe(first.playerToken);

    expect((await open({ playerToken: "nope" })).statusCode).toBe(400);
    expect((await open({ playerToken: 7 })).statusCode).toBe(400);
  });

  it("answers a rate limited open with 429", async () => {
    expect((await open()).statusCode).toBe(200);
    const again = await open();
    expect(again.statusCode).toBe(429);
    expect((again.json() as { rejection: string }).rejection).toBe("RATE_LIMITED");
  });

  it("serves a chunk by index, to a climb that has reached it", async () => {
    const low = harness(300);
    const lowApp = buildServer(low.service);
    const opened = (
      await lowApp.inject({ method: "POST", url: "/v1/runs/open", payload: {} })
    ).json() as OpenRunResponse;

    const first = await lowApp.inject({
      method: "POST",
      url: `/v1/runs/${opened.runId}/chunks/0`,
      payload: {},
    });
    expect(first.statusCode).toBe(200);
    expect((first.json() as ChunkKeys).keys).toHaveLength(3);

    // Walking up without climbing stops almost at once now (amendment 4.1.6
    // v1.2): an empty tape entitles a client to exactly the chunks `open`
    // already handed over, and the summit is nowhere near.
    let index = 0;
    for (; index < 200; index += 1) {
      const response = await lowApp.inject({
        method: "POST",
        url: `/v1/runs/${opened.runId}/chunks/${index}`,
        payload: {},
      });
      if (response.statusCode === 404) break;
    }
    // A handful, not a column: a fresh run generates two screens of rows
    // before frame zero, so its own horizon already covers a few chunks. The
    // summit of this 300 m harness is many chunks above that, and the walk
    // never gets near it.
    expect(index, "an empty tape stops at the opening horizon").toBeLessThanOrEqual(
      PREFETCH_CHUNKS + 4,
    );
    expect(index).toBeGreaterThan(PREFETCH_CHUNKS);

    // A climb that really got there is served, summit and all. This is the
    // same walk, with the tape that earns each step.
    const held = new FetchedChunks();
    for (const chunk of opened.chunks) held.add(chunk);
    let have = opened.chunks.length - 1;
    let terminals = 0;
    for (let guard = 0; guard < 400; guard += 1) {
      const steer = autoTape(held, 20_000);
      const response = await lowApp.inject({
        method: "POST",
        url: `/v1/runs/${opened.runId}/chunks/${have + 1}`,
        payload: { tape: honestTape(held, steer) },
      });
      if (response.statusCode !== 200) break;
      const chunk = response.json() as ChunkKeys;
      if (chunk.terminal) terminals += 1;
      held.add(chunk);
      have += 1;
    }
    expect(have).toBeGreaterThan(PREFETCH_CHUNKS);
    expect(terminals).toBe(1);
  }, 60_000);

  it("404s a chunk of a run it never issued, and rejects an index that is not one", async () => {
    const ask = (url: string) => app.inject({ method: "POST", url, payload: {} });
    expect((await ask("/v1/runs/made-up/chunks/0")).statusCode).toBe(404);
    expect((await ask("/v1/runs/made-up/chunks/-1")).statusCode).toBe(400);
    expect((await ask("/v1/runs/made-up/chunks/abc")).statusCode).toBe(400);
    // The old GET is gone rather than deprecated: leaving it would leave the
    // hole the POST closes wide open (amendment 4.1.6 v1.2).
    expect(
      (await app.inject({ method: "GET", url: "/v1/runs/made-up/chunks/0" })).statusCode,
    ).toBe(404);
  });

  it("accepts a run and puts it on the board", async () => {
    const played = await playOverHttp(app, h);
    h.clock.advance(MIN_SUBMISSION_GAP_MS);
    const response = await submit(played.runId, played.tape);

    expect(response.statusCode).toBe(200);
    const verdict = response.json() as SubmitRunResponse;
    expect(verdict.accepted).toBe(true);
    expect(verdict.rank).toBe(1);
    expect(verdict.flags).not.toContain("PACE_MISMATCH");

    const board = await app.inject({ method: "GET", url: `/v1/leaderboard/daily/${DAY}` });
    expect(board.statusCode).toBe(200);
    const body = board.json() as { entries: { metres: number }[] };
    expect(body.entries).toHaveLength(1);
    expect(body.entries[0]?.metres).toBe(verdict.metres);
  });

  it("validates the request body before the service sees it", async () => {
    const played = await playOverHttp(app, h);
    h.clock.advance(MIN_SUBMISSION_GAP_MS);

    expect((await submit(played.runId, "abc", "a nickname far too long to be allowed")).statusCode).toBe(400);
    expect((await submit(played.runId, "abc", "<script>")).statusCode).toBe(400);
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/v1/runs/${played.runId}/submit`,
          payload: { nickname: "Climber" },
        })
      ).statusCode,
    ).toBe(400);

    // Fastify strips properties the schema does not declare, so a client that
    // invents a score field simply has it thrown away before the handler runs.
    const withExtra = await app.inject({
      method: "POST",
      url: `/v1/runs/${played.runId}/submit`,
      payload: { tape: "abc", nickname: "Climber", metres: 99999 },
    });
    expect(withExtra.statusCode).toBe(200);
    expect((withExtra.json() as SubmitRunResponse).rejection).toBe("BAD_ENCODING");
  });

  it("answers a rate limited submission with 429", async () => {
    const first = await playOverHttp(app, h);
    const second = await playOverHttp(app, h);

    h.clock.advance(MIN_SUBMISSION_GAP_MS);
    expect((await submit(first.runId, first.tape)).statusCode).toBe(200);
    const again = await submit(second.runId, second.tape);
    expect(again.statusCode).toBe(429);
    expect((again.json() as SubmitRunResponse).rejection).toBe("RATE_LIMITED");
  });

  it("rejects a day or month that is not one, and 404s an unknown run", async () => {
    expect((await app.inject({ method: "GET", url: "/v1/leaderboard/daily/nope" })).statusCode).toBe(400);
    expect((await app.inject({ method: "GET", url: "/v1/leaderboard/monthly/2026-9" })).statusCode).toBe(400);
    expect((await app.inject({ method: "GET", url: "/v1/runs/missing/tape" })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: "/v1/runs/missing/record" })).statusCode).toBe(404);
  });

  it("hands back a stored tape, and the signed record, so any run can be checked", async () => {
    const played = await playOverHttp(app, h);
    h.clock.advance(MIN_SUBMISSION_GAP_MS);
    await submit(played.runId, played.tape);
    const runId = h.store.allRuns()[0]?.id as string;

    const tape = await app.inject({ method: "GET", url: `/v1/runs/${runId}/tape` });
    expect(tape.statusCode).toBe(200);
    expect((tape.json() as { tape: string }).tape).toBe(played.tape);

    const record = await app.inject({ method: "GET", url: `/v1/runs/${runId}/record` });
    expect(record.statusCode).toBe(200);
    const signed = record.json() as {
      record: { runId: string; seedHash: string; rulesVersion: number };
      signature: string;
      publicKey: string;
    };
    expect(signed.record.runId).toBe(runId);
    expect(signed.record.rulesVersion).toBe(RULES_VERSION);
    expect(signed.record.seedHash).toMatch(/^[0-9a-f]{64}$/);
    expect(signed.signature).toMatch(/^[0-9a-f]{128}$/);
  });

  it("stores the costume a run was climbed in and hands it back with the tape", async () => {
    // Amendment 4.7.2, v1.2: the character travels beside the tape, not in
    // it, so a replay can wear what the climber wore once a faction has six
    // costumes and the old faction-to-character inversion no longer works.
    const played = await playOverHttp(app, h);
    h.clock.advance(MIN_SUBMISSION_GAP_MS);
    const verdict = await submit(played.runId, played.tape, "Climber", "10.0.0.1", "monk_yeti");
    expect(verdict.statusCode).toBe(200);
    expect((verdict.json() as SubmitRunResponse).accepted).toBe(true);

    const runId = h.store.allRuns()[0]?.id as string;
    const tape = await app.inject({ method: "GET", url: `/v1/runs/${runId}/tape` });
    expect((tape.json() as { characterId: string }).characterId).toBe("monk_yeti");
  });

  it("accepts a submission with no costume, and reports none", async () => {
    // What an older client sends. The run is accepted exactly as before and
    // the replay falls back to the faction in the tape.
    const played = await playOverHttp(app, h);
    h.clock.advance(MIN_SUBMISSION_GAP_MS);
    expect((await submit(played.runId, played.tape)).statusCode).toBe(200);

    const runId = h.store.allRuns()[0]?.id as string;
    const tape = await app.inject({ method: "GET", url: `/v1/runs/${runId}/tape` });
    expect((tape.json() as { characterId: string }).characterId).toBe("");
  });

  it("refuses a costume that is not a usable id", async () => {
    const played = await playOverHttp(app, h);
    h.clock.advance(MIN_SUBMISSION_GAP_MS);
    // The pattern keeps the column a usable identifier. It does not vouch for
    // the costume: the verifier has no character list, by design.
    const bad = await submit(played.runId, played.tape, "Climber", "10.0.0.1", "../../etc/passwd");
    expect(bad.statusCode).toBe(400);
  });

  it("serves the monthly board, grouped by the caller's token", async () => {
    const played = await playOverHttp(app, h);
    h.clock.advance(MIN_SUBMISSION_GAP_MS);
    await submit(played.runId, played.tape);

    const board = await app.inject({
      method: "GET",
      url: `/v1/leaderboard/monthly/${MONTH}?player=${played.playerToken}`,
    });
    expect(board.statusCode).toBe(200);
    const body = board.json() as { entries: { points: number }[]; best: { points: number } | null };
    expect(body.entries[0]?.points).toBe(100);
    expect(body.best?.points).toBe(100);

    // A player query that is not a token is refused rather than ignored.
    expect(
      (await app.inject({ method: "GET", url: `/v1/leaderboard/monthly/${MONTH}?player=nope` }))
        .statusCode,
    ).toBe(400);
  });
});
