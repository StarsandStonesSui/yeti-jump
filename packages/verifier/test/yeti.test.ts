/**
 * Yeti Jump on the server (amendment 6).
 *
 * The hackathon climb asks the server for two things and nothing else: open
 * a run in it, and keep its leaderboard to itself. Everything else about it
 * is deliberately the same - the same column, the same rules, the same
 * replay, the same signed record - and the tests that matter most here are
 * the ones that say so out loud:
 *
 * - a Yeti Jump climb and a first climb from the same seed and the same
 *   inputs produce the **same trace hash**, because the rules are the same;
 * - a Yeti Jump run is on the Yeti Jump board and on no other, and Cosmic Jump's
 *   boards are exactly what they were.
 */
import { Mode, Weapon, runTape, weaponOf } from "@cosmic-jump/core";
import type { SubmitRunResponse } from "@cosmic-jump/shared";
import { INVITE_HEADER, decodeTape } from "@cosmic-jump/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PlaytestStore } from "../src/playtest.js";
import { buildServer } from "../src/server.js";
import { MIN_SUBMISSION_GAP_MS } from "../src/service.js";
import {
  DAY,
  DENSE_BANDS,
  type Harness,
  type PlayedRun,
  TEST_SUMMIT_METRES,
  harness,
  playOverHttp,
  playRun,
  wobble,
} from "./helpers.js";

process.env.COSMIC_JUMP_LOG_LEVEL = "silent";

let h: Harness;

beforeEach(() => {
  h = harness();
});

const submit = async (played: PlayedRun, nickname = "Climber", ip = "10.0.0.1") => {
  h.clock.advance(MIN_SUBMISSION_GAP_MS);
  return h.service.submit({ runId: played.runId, tape: played.tape, nickname, ip });
};

describe("the Yeti Jump climb", () => {
  it("is a climb the server knows, and echoes it when a run opens", async () => {
    const opened = await h.service.open({ ip: "10.0.0.1", mode: Mode.YETI });
    expect(opened.ok && opened.run.mode).toBe(Mode.YETI);
  });

  it("is a guest id, so the house climbs keep the ids they were promised", () => {
    // Amendment 5 reserved 2 and 3 for House Marean and the Bastion Clans.
    // A guest climb taking one of them would have meant renumbering a climb
    // people had already played, which is the thing ids exist to avoid.
    expect(Mode.YETI).toBe(10);
    expect(Mode.CLASSIC).toBe(0);
    expect(Mode.CINDER).toBe(1);
  });

  it("plays by the first climb's rules, to the very same hash", async () => {
    // **The heart of "same game".** One column, one steering track, two
    // climbs: if a single rule read the mode, or a single field of the trace
    // hash moved, these two numbers would differ.
    const played = await playRun(h, wobble(1200), { mode: Mode.YETI });
    const classic = runTape(played.source, wobble(1200), undefined, 0, Mode.CLASSIC);
    const yeti = runTape(played.source, wobble(1200), undefined, 0, Mode.YETI);
    expect(yeti.traceHash).toBe(classic.traceHash);
    expect(yeti.metres).toBe(classic.metres);
    expect(yeti.frames).toBe(classic.frames);
    expect(yeti.outcome).toBe(classic.outcome);
  });

  it("carries the climb in the tape and replays to the score it was given", async () => {
    const played = await playRun(h, wobble(1500), { mode: Mode.YETI });
    const verdict = await submit(played);
    expect(verdict.accepted).toBe(true);
    const stored = h.store.runById(verdict.runId as string);
    expect(stored?.mode).toBe(Mode.YETI);
    const tape = decodeTape(stored?.tape as string);
    expect(tape.modeId).toBe(Mode.YETI);
    const again = runTape(played.source, tape.steer, tape.fire, tape.factionId, tape.modeId);
    expect(again.traceHash).toBe(stored?.traceHash);
    expect(again.metres).toBe(stored?.metres);
  });
});

describe("the Yeti Jump leaderboard", () => {
  it("is its own contest, and leaves Cosmic Jump's boards alone", async () => {
    const classic = await playRun(h, wobble(900), { playerToken: "1".repeat(32) });
    expect((await submit(classic, "Frog")).accepted).toBe(true);
    const yeti = await playRun(h, wobble(900, 7), {
      playerToken: "2".repeat(32),
      mode: Mode.YETI,
    });
    expect((await submit(yeti, "Lofi")).accepted).toBe(true);

    const classicBoard = h.service.dailyBoard(DAY, "1".repeat(32));
    const yetiBoard = h.service.dailyBoard(DAY, "2".repeat(32), Mode.YETI);
    expect(classicBoard?.entries.length).toBe(1);
    expect(yetiBoard?.entries.length).toBe(1);
    // Neither climb's run is on the other's table.
    expect(classicBoard?.entries[0]?.nickname).toBe("Frog");
    expect(yetiBoard?.entries[0]?.nickname).toBe("Lofi");
    // The Cinder climb is untouched by both, which is the property amendment
    // 5 established and amendment 6 must not quietly spend.
    expect(h.service.dailyBoard(DAY, "", Mode.CINDER)?.entries.length).toBe(0);
    // A Yeti climber has no place on the first climb's table, and the
    // other way round.
    expect(h.service.dailyBoard(DAY, "2".repeat(32))?.best).toBeNull();
    expect(h.service.dailyBoard(DAY, "1".repeat(32), Mode.YETI)?.best).toBeNull();

    const month = DAY.slice(0, 7);
    expect(h.service.monthlyBoard(month, "")?.entries.length).toBe(1);
    expect(h.service.monthlyBoard(month, "", Mode.YETI)?.entries.length).toBe(1);
  });

  it("refuses a tape that claims a different climb from the run's", async () => {
    // The same over-reach amendment 5 refuses for the Cinder climb: a run
    // opened in Yeti Jump cannot be submitted as a first climb, which is what
    // keeps one board from being filled from the other.
    const played = await playRun(h, wobble(600), { mode: Mode.YETI });
    const classic = await playRun(h, wobble(600), { ip: "10.0.0.2" });
    const lie = { ...played, tape: classic.tape };
    const verdict = await submit(lie, "Climber", "10.0.0.1");
    expect(verdict.accepted).toBe(false);
    expect(verdict.rejection).toBe("MODE_MISMATCH");
  });
});

describe("the Lofi faction through the HTTP path", () => {
  it("climbs Yeti Jump with the snowball, and the throws are counted", async () => {
    // The same acceptance the Milly faction got in 3I, for the faction this
    // amendment adds: a tape carrying faction 8 and climb 10 opens a run,
    // walks the chunk route, submits, and is replayed by the server from the
    // tape alone. Against the dense table, because the shipped one puts
    // nothing to shoot below a thousand metres.
    expect(weaponOf(8)).toBe(Weapon.SNOWBALL);

    const dense = harness(TEST_SUMMIT_METRES, DENSE_BANDS);
    const app = buildServer(dense.service);

    const verdicts: SubmitRunResponse[] = [];
    for (let index = 0; index < 6; index += 1) {
      const ip = `10.9.0.${index + 1}`;
      const played = await playOverHttp(app, dense, {
        ip,
        maxFrames: 2500,
        factionId: 8,
        mode: Mode.YETI,
        fire: (steer) => new Int8Array(steer.length).fill(1),
      });
      dense.clock.advance(MIN_SUBMISSION_GAP_MS);
      const response = await app.inject({
        method: "POST",
        url: `/v1/runs/${played.runId}/submit`,
        payload: { tape: played.tape, nickname: `Lofi${index}`, characterId: "lofi_the_yeti" },
        remoteAddress: ip,
      });
      expect(response.statusCode, `run ${index}`).toBe(200);
      verdicts.push(response.json() as SubmitRunResponse);
    }

    expect(verdicts.filter((v) => v.rejection === "SCORE_MISMATCH")).toHaveLength(0);
    expect(verdicts.every((v) => v.accepted)).toBe(true);

    const stored = dense.store.allRuns();
    expect(stored).toHaveLength(6);
    expect(stored.every((run) => run.rejection === null)).toBe(true);
    expect(stored.every((run) => run.characterId === "lofi_the_yeti")).toBe(true);
    expect(stored.every((run) => run.mode === Mode.YETI)).toBe(true);
    // Snowballs really left the hand: without this, six honest climbs that
    // never fired would pass every assertion above.
    const shots = stored.reduce((sum, run) => sum + run.shotsFired, 0);
    expect(shots, "snowballs thrown over six climbs").toBeGreaterThan(0);
  }, 120_000);
});

describe("the gate, with Yeti Jump open to anyone (amendment 6, decision E)", () => {
  const INVITE = "climb-together-2026";
  const withCode = { [INVITE_HEADER]: INVITE };

  let gated: Harness;
  let playtest: PlaytestStore;
  let app: ReturnType<typeof buildServer>;

  beforeEach(() => {
    gated = harness();
    playtest = new PlaytestStore(gated.store.handle);
    app = buildServer(gated.service, { inviteCode: INVITE, playtest });
  });

  afterEach(async () => {
    await app.close();
    gated.store.close();
  });

  /** A climb played straight through with no invite code at all. */
  const playOpenly = async (ip: string) =>
    playOverHttp(app, gated, { ip, maxFrames: 1200, mode: Mode.YETI });

  it("tells a client in the hackathon section that it needs no code", async () => {
    const asked = await app.inject({ method: "GET", url: `/v1/invite/check?mode=${Mode.YETI}` });
    expect(asked.statusCode).toBe(200);
    expect(asked.json()).toEqual({ required: false, ok: true });

    // And a client anywhere else is asked for one, exactly as before.
    const classic = await app.inject({ method: "GET", url: "/v1/invite/check" });
    expect(classic.statusCode).toBe(401);
    const cinder = await app.inject({ method: "GET", url: `/v1/invite/check?mode=${Mode.CINDER}` });
    expect(cinder.statusCode).toBe(401);
  });

  it("says so even to a browser carrying a stale code", async () => {
    // A visitor who played the beta months ago still has a code in their
    // browser. The question is about the climb, and the climb is open.
    const asked = await app.inject({
      method: "GET",
      url: `/v1/invite/check?mode=${Mode.YETI}`,
      headers: { [INVITE_HEADER]: "last-years-code" },
    });
    expect(asked.statusCode).toBe(200);
    expect(asked.json()).toEqual({ required: false, ok: true });
  });

  it("lets a stranger climb Yeti Jump end to end with no code", async () => {
    // The acceptance criterion in one test: open, walk the chunk route,
    // submit, and read the board back, with no invite header anywhere.
    const played = await playOpenly("10.20.0.1");
    // The chunk route really answered, rather than the climb quietly ending
    // at the chunks `open` handed over: `playOverHttp` breaks out of its loop
    // on any non-200, so a gated chunk route would look like a short climb.
    expect(played.fetched, "chunks fetched with no code").toBeGreaterThan(2);
    const chunk = await app.inject({
      method: "POST",
      url: `/v1/runs/${played.runId}/chunks/1`,
      payload: {},
      remoteAddress: "10.20.0.1",
    });
    expect(chunk.statusCode).toBe(200);
    gated.clock.advance(MIN_SUBMISSION_GAP_MS);
    const submitted = await app.inject({
      method: "POST",
      url: `/v1/runs/${played.runId}/submit`,
      payload: { tape: played.tape, nickname: "Passerby", characterId: "lofi_the_yeti" },
      remoteAddress: "10.20.0.1",
    });
    expect(submitted.statusCode).toBe(200);
    const verdict = submitted.json() as SubmitRunResponse;
    expect(verdict.accepted).toBe(true);

    const board = await app.inject({
      method: "GET",
      url: `/v1/leaderboard/daily/${DAY}?mode=${Mode.YETI}`,
    });
    expect(board.statusCode).toBe(200);
    expect((board.json() as { entries: unknown[] }).entries.length).toBe(1);

    // And the highlights feed under that board, which is open for the same
    // reason the board is.
    const lately = await app.inject({
      method: "GET",
      url: `/v1/highlights?mode=${Mode.YETI}`,
    });
    expect(lately.statusCode).toBe(200);
    expect((lately.json() as { entries: unknown[] }).entries.length).toBe(1);

    // And they can watch it back, which is what the board's links do.
    const tape = await app.inject({ method: "GET", url: `/v1/runs/${verdict.runId}/tape` });
    expect(tape.statusCode).toBe(200);

    // And say what they thought of it.
    const note = await app.inject({
      method: "POST",
      url: `/v1/runs/${verdict.runId}/feedback`,
      payload: { text: "the yeti is great" },
      remoteAddress: "10.20.0.1",
    });
    expect(note.statusCode).toBe(200);
  });

  it("still refuses everything private to the same stranger", async () => {
    // The other half, and the one that matters: opening the gate on one
    // climb must not open it on any other.
    const refused: [string, string, Record<string, unknown>][] = [
      ["POST", "/v1/runs/open", {}],
      ["POST", "/v1/runs/open", { mode: Mode.CLASSIC }],
      ["POST", "/v1/runs/open", { mode: Mode.CINDER }],
    ];
    for (const [method, url, payload] of refused) {
      const response = await app.inject({ method: method as "POST", url, payload });
      expect(response.statusCode, `${url} ${JSON.stringify(payload)}`).toBe(401);
    }

    for (const url of [
      `/v1/leaderboard/daily/${DAY}`,
      `/v1/leaderboard/daily/${DAY}?mode=${Mode.CINDER}`,
      `/v1/leaderboard/monthly/${DAY.slice(0, 7)}`,
      // And the highlights feed, per climb, exactly as the boards are.
      "/v1/highlights",
      `/v1/highlights?mode=${Mode.CINDER}`,
    ]) {
      expect((await app.inject({ method: "GET", url })).statusCode, url).toBe(401);
    }
  });

  it("will not hand over a private run to a climber who came in the open door", async () => {
    // A classic run exists, played by somebody with the code. Its chunks,
    // its submission and its stored tape are all still behind the gate, and
    // the climb is read off the run rather than off the request, so there is
    // nothing for a caller to claim.
    const priv = await playOverHttp(app, gated, {
      ip: "10.20.0.9",
      maxFrames: 900,
      headers: withCode,
    });
    gated.clock.advance(MIN_SUBMISSION_GAP_MS);
    const stored = await app.inject({
      method: "POST",
      url: `/v1/runs/${priv.runId}/submit`,
      payload: { tape: priv.tape, nickname: "Insider" },
      remoteAddress: "10.20.0.9",
      headers: withCode,
    });
    const verdict = stored.json() as SubmitRunResponse;
    expect(verdict.accepted).toBe(true);

    expect(
      (await app.inject({ method: "GET", url: `/v1/runs/${verdict.runId}/tape` })).statusCode,
    ).toBe(401);
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/v1/runs/${priv.runId}/chunks/2`,
          payload: {},
          remoteAddress: "10.20.0.8",
        })
      ).statusCode,
    ).toBe(401);
  });

  it("asks for the code whenever it cannot tell which climb a request is about", async () => {
    // An unknown run, and a query that is not a whole number. Both are
    // "cannot tell", and cannot tell is gated.
    const unknown = "00000000-1111-4222-8333-444444444444";
    expect(
      (await app.inject({ method: "GET", url: `/v1/runs/${unknown}/tape` })).statusCode,
    ).toBe(401);
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/v1/runs/${unknown}/chunks/1`,
          payload: {},
        })
      ).statusCode,
    ).toBe(401);
    expect(
      (await app.inject({ method: "GET", url: `/v1/leaderboard/daily/${DAY}?mode=banana` }))
        .statusCode,
    ).toBe(401);
  });

  it("keeps the open climb open when there is no gate at all", async () => {
    // A dev run and every other test in this suite: no code configured, so
    // nothing changes for any climb.
    const open = buildServer(gated.service, { playtest });
    try {
      for (const mode of [Mode.CLASSIC, Mode.CINDER, Mode.YETI]) {
        const check = await open.inject({ method: "GET", url: `/v1/invite/check?mode=${mode}` });
        expect(check.json(), String(mode)).toEqual({ required: false, ok: true });
      }
    } finally {
      await open.close();
    }
  });
});
