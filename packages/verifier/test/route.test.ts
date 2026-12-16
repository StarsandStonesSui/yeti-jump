/**
 * The bounded chunk route (amendment 4.1.6 v1.2, Phase 3C milestone 3).
 *
 * Phase 2 shipped progressive reveal as a *rate* limit and recorded the hole
 * it left: a client could walk `GET /chunks/:index` upwards as fast as the
 * network allowed, collect the whole column and solve it offline, and the
 * summit was findable by walking to the 404. These are the tests that say the
 * hole is shut, and - just as important - that an honest climb is not caught
 * by the thing that shuts it.
 */
import { PREFETCH_CHUNKS, ROCKET_FRAMES, ROWS_PER_CHUNK, runTape } from "@cosmic-jump/core";
import type { ChunkKeys, OpenRunResponse, SubmitRunResponse } from "@cosmic-jump/shared";
import { TAPE_VERSION, encodeTape } from "@cosmic-jump/shared";
import type { FastifyInstance } from "fastify";
import { beforeEach, describe, expect, it } from "vitest";
import { buildServer } from "../src/server.js";
import { MIN_SUBMISSION_GAP_MS } from "../src/service.js";
import { autoTape } from "../../core/test/helpers.js";
import {
  CLEAR_BANDS,
  FetchedChunks,
  type Harness,
  PICKUP_BANDS,
  ROCKET_BANDS,
  harness,
  honestTape,
} from "./helpers.js";

process.env.COSMIC_JUMP_LOG_LEVEL = "silent";

/** Opens a run and returns the id with the chunks `open` handed over. */
const open = async (
  app: FastifyInstance,
  ip = "10.0.0.1",
): Promise<{ runId: string; held: FetchedChunks; have: number }> => {
  const response = await app.inject({
    method: "POST",
    url: "/v1/runs/open",
    payload: {},
    remoteAddress: ip,
  });
  const opened = response.json() as OpenRunResponse;
  const held = new FetchedChunks();
  for (const chunk of opened.chunks) held.add(chunk);
  return { runId: opened.runId, held, have: opened.chunks.length - 1 };
};

const ask = (app: FastifyInstance, runId: string, index: number, tape?: string) =>
  app.inject({
    method: "POST",
    url: `/v1/runs/${runId}/chunks/${index}`,
    payload: tape === undefined ? {} : { tape },
  });

/**
 * Climbs as far as the column allows, asking for the next chunk each time -
 * the honest client's own loop. Returns the tape it ended on.
 */
const climb = async (
  app: FastifyInstance,
  h: Harness,
  runId: string,
  held: FetchedChunks,
  from: number,
  maxFrames = 3000,
): Promise<{ tape: string; steer: Int8Array; have: number; refused: number }> => {
  const openedAt = h.clock.now();
  let have = from;
  let steer: Int8Array = new Int8Array(0);
  let previous = -1;
  let refused = 0;
  for (let guard = 0; guard < 500; guard += 1) {
    steer = autoTape(held, maxFrames);
    if (steer.length === previous) break;
    previous = steer.length;
    h.clock.atLeast(openedAt + Math.round((steer.length * 1000) / 60));
    const next = await ask(app, runId, have + 1, honestTape(held, steer));
    if (next.statusCode !== 200) {
      refused += 1;
      break;
    }
    held.add(next.json() as ChunkKeys);
    have += 1;
  }
  return { tape: honestTape(held, steer), steer, have, refused };
};

describe("the chunk bound", () => {
  let h: Harness;
  let app: FastifyInstance;

  beforeEach(() => {
    h = harness();
    app = buildServer(h.service);
  });

  it("refuses chunk 40 to a tape that has only reached chunk 3", async () => {
    // The amendment's own example, word for word. The climb is real and the
    // request is not: a client that walked the route would be collecting the
    // column, which is the thing this route exists to stop.
    const { runId, held, have } = await open(app);
    const climbed = await climb(app, h, runId, held, have, 400);

    // It really did climb, and really did reach about chunk 3.
    const reached = runTape(held, climbed.steer);
    expect(reached.frames).toBeGreaterThan(200);
    expect(reached.chunkFrames.length - 1).toBeGreaterThanOrEqual(2);
    expect(climbed.have).toBeLessThan(10);

    const far = await ask(app, runId, 40, climbed.tape);
    expect(far.statusCode).toBe(404);
    // And the same tape still buys the chunk it has earned, so the refusal is
    // about the index rather than about the tape being rejected outright.
    const near = await ask(app, runId, climbed.have, climbed.tape);
    expect(near.statusCode).toBe(200);
  }, 60_000);

  it("refuses a chunk to a tape that claims a height it never climbed", async () => {
    // There is no field to lie in: the tape is two tracks of input, and the
    // height comes out of replaying them. The only way to claim a height is
    // to send a tape that reaches it, which is to say: to climb.
    const { runId, held, have } = await open(app);
    const steer = autoTape(held, 200);
    const honest = honestTape(held, steer);

    // A tape with the SAME frames but enormous claimed figures buys nothing,
    // because nothing reads them.
    const result = runTape(held, steer);
    const boastful = encodeTape({
      v: TAPE_VERSION,
      seed: "",
      steer: steer.slice(0, result.frames),
      fire: new Int8Array(result.frames),
      factionId: 0,
      claimedMetres: 9999,
      claimedFrames: 99_999,
      clientBuild: "liar",
    });

    const index = have + 6;
    expect((await ask(app, runId, index, honest)).statusCode).toBe(404);
    expect((await ask(app, runId, index, boastful)).statusCode).toBe(404);
  }, 30_000);

  it("refuses a tape that will not decode, and says nothing about why", async () => {
    const { runId, have } = await open(app);
    const refused = await ask(app, runId, have + 1, "not-a-tape");
    expect(refused.statusCode).toBe(404);
    expect(refused.json()).toEqual({ error: "NO_SUCH_CHUNK" });
  });

  it("lets a hundred honest climbs through with no refusal at all", async () => {
    // The other half of the bound: it has to be invisible to real play.
    // Power-ups on, because milestone 3's acceptance criterion names them -
    // a Rocket changes how fast the column is consumed, which is exactly the
    // thing a bound could get wrong.
    const picks = harness(undefined, PICKUP_BANDS);
    const picksApp = buildServer(picks.service);
    let refusals = 0;
    let climbed = 0;
    let pickedUp = 0;

    for (let run = 0; run < 100; run += 1) {
      // A fresh address per run: thirty submissions a day per IP is the spec's
      // own rate limit (6.2), and a hundred players is what this is modelling.
      const ip = `10.1.${Math.floor(run / 256)}.${run % 256}`;
      const opened = await open(picksApp, ip);
      const result = await climb(picksApp, picks, opened.runId, opened.held, opened.have, 1200);
      refusals += result.refused;

      picks.clock.advance(MIN_SUBMISSION_GAP_MS);
      const verdict = (
        await picksApp.inject({
          method: "POST",
          url: `/v1/runs/${opened.runId}/submit`,
          payload: { tape: result.tape, nickname: "Honest" },
          remoteAddress: ip,
        })
      ).json() as SubmitRunResponse;

      expect(verdict.rejection, `run ${run}`).not.toBe("SCORE_MISMATCH");
      expect(verdict.accepted, `run ${run}`).toBe(true);
      if (verdict.metres > 50) climbed += 1;
    }

    for (const stored of picks.store.allRuns()) {
      pickedUp += stored.pickedUp.reduce((sum, n) => sum + n, 0);
      expect(stored.signals.chunksRefused, "an honest run is never refused").toBe(0);
    }
    expect(refusals, "no honest request was refused").toBe(0);
    expect(climbed, "and they were climbs, not a hundred instant deaths").toBeGreaterThan(80);
    expect(pickedUp, "and power-ups were actually taken").toBeGreaterThan(50);

    picks.store.close();
    await picksApp.close();
  }, 180_000);

  it("refuses the walk to the 404, so the summit stays where it is", async () => {
    // Phase 2's known leak, closed. The summit of this harness is at 300 m,
    // which an unbounded walk would find in a handful of requests.
    const low = harness(300);
    const lowApp = buildServer(low.service);
    const { runId } = await open(lowApp);

    let reached = 0;
    for (let index = 0; index < 200; index += 1) {
      if ((await ask(lowApp, runId, index)).statusCode !== 200) break;
      reached = index;
    }
    // The summit of a 300 m column is around row 40, which is chunk 6 or 7.
    const summitChunk = Math.floor((300 * 10) / 78 / ROWS_PER_CHUNK);
    expect(reached).toBeLessThan(summitChunk);
    expect(reached).toBeGreaterThanOrEqual(PREFETCH_CHUNKS);

    low.store.close();
    await lowApp.close();
  }, 30_000);
});

describe("a Rocket's burst", () => {
  let h: Harness;
  let app: FastifyInstance;

  beforeEach(() => {
    h = harness(undefined, ROCKET_BANDS);
    app = buildServer(h.service);
  });

  /** Climbs until the replay says a Rocket has been collected. */
  const untilFlying = async (
    runId: string,
    held: FetchedChunks,
    from: number,
  ): Promise<{ tape: string; steer: Int8Array; have: number; startedAt: number }> => {
    let have = from;
    let steer: Int8Array = new Int8Array(0);
    let previous = -1;
    for (let guard = 0; guard < 200; guard += 1) {
      steer = autoTape(held, 1500);
      const result = runTape(held, steer);
      if (result.rocketFrames.length > 0) {
        return {
          tape: honestTape(held, steer),
          steer,
          have,
          startedAt: result.rocketFrames[result.rocketFrames.length - 1] as number,
        };
      }
      if (steer.length === previous) break;
      previous = steer.length;
      const next = await ask(app, runId, have + 1, honestTape(held, steer));
      if (next.statusCode !== 200) break;
      held.add(next.json() as ChunkKeys);
      have += 1;
    }
    throw new Error("no Rocket was ever collected");
  };

  it("is allowed in one go, and is not flagged for pace", async () => {
    const { runId, held, have } = await open(app);
    const flying = await untilFlying(runId, held, have);
    const openedAt = h.clock.now();

    // The whole burst at once, on the Rocket's own frame, which is what
    // 4.5.4 tells the client to do. Seven chunks in one frame is precisely
    // the shape PACE_MISMATCH is built to catch.
    h.clock.atLeast(openedAt + Math.round((flying.startedAt * 1000) / 60));
    let granted = 0;
    for (let index = flying.have + 1; index <= flying.have + 7; index += 1) {
      const next = await ask(app, runId, index, flying.tape);
      if (next.statusCode !== 200) break;
      held.add(next.json() as ChunkKeys);
      granted += 1;
    }
    expect(granted, "the whole burst is served at once").toBe(7);

    // And the run that did it is not flagged for the burst it was told to make.
    const steer = autoTape(held, 1500);
    h.clock.atLeast(openedAt + Math.round((steer.length * 1000) / 60) + MIN_SUBMISSION_GAP_MS);
    const verdict = (
      await app.inject({
        method: "POST",
        url: `/v1/runs/${runId}/submit`,
        payload: { tape: honestTape(held, steer), nickname: "Rocket" },
      })
    ).json() as SubmitRunResponse;

    expect(verdict.accepted).toBe(true);
    expect(verdict.flags, "a Rocket is not a pace mismatch").not.toContain("PACE_MISMATCH");
    const stored = h.store.allRuns()[0];
    expect(stored?.pickedUp.reduce((sum, n) => sum + n, 0)).toBeGreaterThan(0);
  }, 120_000);

  it("is refused to a run that never picked one up", async () => {
    // The exemption cannot be forged, because there is nothing to forge with:
    // the burst comes from the replay, and a column with no Rockets in it
    // produces no burst however the tape is written.
    const clear = harness(undefined, CLEAR_BANDS);
    const clearApp = buildServer(clear.service);
    const { runId, held, have } = await open(clearApp);
    const climbed = await climb(clearApp, clear, runId, held, have, 1200);

    const played = runTape(held, climbed.steer);
    expect(played.rocketFrames, "this column has no Rockets").toEqual([]);

    // The same seven-chunk ask that the flying run was granted.
    const index = climbed.have + 7;
    expect((await ask(clearApp, runId, index, climbed.tape)).statusCode).toBe(404);

    clear.store.close();
    await clearApp.close();
  }, 60_000);

  it("raises the bound only while the burst is still burning", async () => {
    const { runId, held, have } = await open(app);
    const flying = await untilFlying(runId, held, have);

    // Mid-burst: the allowance applies.
    expect((await ask(app, runId, flying.have + 6, flying.tape)).statusCode).toBe(200);

    // A tape that flew long ago gets nothing extra. Climbing on past the
    // burst's 250 frames and then asking for the same lead is refused.
    let tape = flying.tape;
    let steer = flying.steer;
    for (let guard = 0; guard < 60; guard += 1) {
      steer = autoTape(held, 4000);
      const played = runTape(held, steer);
      const last = played.rocketFrames[played.rocketFrames.length - 1] ?? 0;
      tape = honestTape(held, steer);
      if (played.frames - last > ROCKET_FRAMES && played.rocketFrames.length > 0) break;
      const next = await ask(app, runId, held.count, tape);
      if (next.statusCode !== 200) break;
      held.add(next.json() as ChunkKeys);
    }

    const played = runTape(held, steer);
    const stale = played.frames - (played.rocketFrames[played.rocketFrames.length - 1] ?? 0);
    // Only assert the bound once the burst really is over; on a column of
    // nothing but Rockets the climber may simply never stop flying, and a
    // test that asserted anyway would be asserting the wrong thing.
    if (stale > ROCKET_FRAMES) {
      const horizon = played.chunkFrames.length - 1;
      expect((await ask(app, runId, horizon + 7, tape)).statusCode).toBe(404);
    }
  }, 120_000);
});

describe("TAPE_REWRITE", () => {
  let h: Harness;
  let app: FastifyInstance;

  beforeEach(() => {
    h = harness();
    app = buildServer(h.service);
  });

  it("trips on a prefix that contradicts the last one, and is recorded", async () => {
    // An honest climb first, so there is a consumed prefix to contradict.
    // The autopilot needs column before it will plan a route at all, which is
    // why this cannot start from the two chunks `open` hands over.
    const { runId, held, have } = await open(app);
    const climbed = await climb(app, h, runId, held, have, 1500);
    const steer = climbed.steer;
    const first = runTape(held, steer);
    expect(first.frames).toBeGreaterThan(100);

    // The same climb with one frame of its history changed. Not a longer
    // tape: a different one, which is a different run.
    const rewritten = Int8Array.from(steer);
    rewritten[10] = (steer[10] === 0 ? 1 : 0) as number;
    await ask(app, runId, climbed.have, honestTape(held, rewritten));

    h.clock.advance(MIN_SUBMISSION_GAP_MS);
    const verdict = (
      await app.inject({
        method: "POST",
        url: `/v1/runs/${runId}/submit`,
        payload: { tape: honestTape(held, rewritten), nickname: "Rewriter" },
      })
    ).json() as SubmitRunResponse;

    expect(verdict.flags).toContain("TAPE_REWRITE");
    // Recorded, never enforced: the one thing it cannot tell apart is a
    // client that crashed and resumed.
    expect(verdict.accepted).toBe(true);
    expect(h.store.allRuns()[0]?.flags).toContain("TAPE_REWRITE");
  }, 60_000);

  it("does not trip on an honest climb, which only ever extends its tape", async () => {
    const { runId, held, have } = await open(app);
    const climbed = await climb(app, h, runId, held, have, 1500);

    h.clock.advance(MIN_SUBMISSION_GAP_MS);
    const verdict = (
      await app.inject({
        method: "POST",
        url: `/v1/runs/${runId}/submit`,
        payload: { tape: climbed.tape, nickname: "Honest" },
      })
    ).json() as SubmitRunResponse;

    expect(verdict.flags).not.toContain("TAPE_REWRITE");
    expect(verdict.accepted).toBe(true);
  }, 60_000);

  it("does not trip on the same tape sent twice", async () => {
    // A client that retries a request it never saw the answer to is honest,
    // and sends a tape that extends the last one by nothing at all.
    const { runId, held, have } = await open(app);
    const climbed = await climb(app, h, runId, held, have, 1200);
    const tape = climbed.tape;

    expect((await ask(app, runId, climbed.have, tape)).statusCode).toBe(200);
    expect((await ask(app, runId, climbed.have, tape)).statusCode).toBe(200);

    h.clock.advance(MIN_SUBMISSION_GAP_MS);
    const verdict = (
      await app.inject({
        method: "POST",
        url: `/v1/runs/${runId}/submit`,
        payload: { tape, nickname: "Retrier" },
      })
    ).json() as SubmitRunResponse;
    expect(verdict.flags).not.toContain("TAPE_REWRITE");
  }, 60_000);

  it("trips when the faction changes mid-climb", async () => {
    // The faction is in the tape header and fixed for the run, because it
    // decides the weapon. A tape that changes it describes a different climb
    // just as surely as one that changes a frame.
    const { runId, held, have } = await open(app);
    const climbed = await climb(app, h, runId, held, have, 1200);
    const steer = climbed.steer;

    expect(
      (await ask(app, runId, climbed.have, honestTape(held, steer, { factionId: 1 }))).statusCode,
    ).toBe(200);
    await ask(app, runId, climbed.have, honestTape(held, steer, { factionId: 4 }));

    h.clock.advance(MIN_SUBMISSION_GAP_MS);
    const verdict = (
      await app.inject({
        method: "POST",
        url: `/v1/runs/${runId}/submit`,
        payload: { tape: honestTape(held, steer, { factionId: 4 }), nickname: "Switcher" },
      })
    ).json() as SubmitRunResponse;
    expect(verdict.flags).toContain("TAPE_REWRITE");
  }, 60_000);
});
