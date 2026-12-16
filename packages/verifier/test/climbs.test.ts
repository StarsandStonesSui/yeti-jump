/**
 * The climbs on the server (amendment 5).
 *
 * A run is opened for one climb and stays in it: the open response echoes
 * it, the chunk route and the submission both refuse a tape that names
 * another, the replay applies its rules, and the boards keep the climbs
 * apart. A client built before amendment 5 - opening with no climb and
 * submitting a version 2 tape - still climbs the classic climb, exactly as it
 * did.
 */
import { Mode, runTape } from "@cosmic-jump/core";
import { TAPE_VERSION, decodeTape, encodeTape, fromBase64Url, toBase64Url } from "@cosmic-jump/shared";
import { beforeEach, describe, expect, it } from "vitest";
import { MIN_SUBMISSION_GAP_MS } from "../src/service.js";
import { DAY, type Harness, type PlayedRun, harness, playRun, wobble } from "./helpers.js";

let h: Harness;

beforeEach(() => {
  h = harness();
});

const submit = async (played: PlayedRun, ip = "10.0.0.1") => {
  h.clock.advance(MIN_SUBMISSION_GAP_MS);
  return h.service.submit({ runId: played.runId, tape: played.tape, nickname: "Climber", ip });
};

/** The same tape with its climb byte rewritten, which is all a liar would need. */
const withMode = (tape: string, mode: number): string => {
  const decoded = decodeTape(tape);
  return encodeTape({ ...decoded, v: TAPE_VERSION, modeId: mode });
};

/** A v3 tape turned back into the v2 layout an older client sends. */
const asV2 = (tape: string): string => {
  const bytes = fromBase64Url(tape);
  // 36 is the first claimed figure; skip both varints and the faction byte to
  // find the climb byte, then drop it.
  let offset = 36;
  for (let varints = 0; varints < 2; varints += 1) {
    while (((bytes[offset] as number) & 0x80) !== 0) offset += 1;
    offset += 1;
  }
  offset += 1; // the faction
  const v2 = Uint8Array.from([...bytes.slice(0, offset), ...bytes.slice(offset + 1)]);
  v2[2] = 2;
  return toBase64Url(v2);
};

describe("opening a run", () => {
  it("opens the classic climb when no climb is named", async () => {
    const opened = await h.service.open({ ip: "10.0.0.1" });
    expect(opened.ok && opened.run.mode).toBe(Mode.CLASSIC);
  });

  it("opens and echoes the Cinder climb", async () => {
    const opened = await h.service.open({ ip: "10.0.0.1", mode: Mode.CINDER });
    expect(opened.ok && opened.run.mode).toBe(Mode.CINDER);
  });

  it("refuses a climb that does not exist", async () => {
    const opened = await h.service.open({ ip: "10.0.0.1", mode: 9 });
    expect(opened.ok).toBe(false);
    expect(!opened.ok && opened.rejection).toBe("MODE_MISMATCH");
  });
});

describe("submitting", () => {
  it("scores a Cinder climb with the flame, and stores it as one", async () => {
    // Standing still: the classic climb would bounce on the start platform for
    // ever, and the Cinder climb's fire arrives within twelve seconds or so.
    const played = await playRun(h, new Int8Array(2000), { mode: Mode.CINDER });
    const verdict = await submit(played);
    expect(verdict.accepted).toBe(true);
    const stored = h.store.runById(verdict.runId as string);
    expect(stored?.mode).toBe(Mode.CINDER);
    expect(stored?.burned).toBe(true);
    expect(stored?.frames).toBeLessThan(2000);
  });

  it("refuses a tape that names a different climb from the run's", async () => {
    const played = await playRun(h, wobble(600), { mode: Mode.CINDER });
    const lie = { ...played, tape: withMode(played.tape, Mode.CLASSIC) };
    const verdict = await submit(lie);
    expect(verdict.accepted).toBe(false);
    expect(verdict.rejection).toBe("MODE_MISMATCH");
    // The run stays open, so the honest tape can still be sent.
    const honest = await submit(played);
    expect(honest.accepted).toBe(true);
  });

  it("still takes a version 2 tape from an older client, as the classic climb", async () => {
    const played = await playRun(h, wobble(600));
    const old = { ...played, tape: asV2(played.tape) };
    expect(decodeTape(old.tape).v).toBe(2);
    const verdict = await submit(old);
    expect(verdict.accepted).toBe(true);
    expect(h.store.runById(verdict.runId as string)?.mode).toBe(Mode.CLASSIC);
  });

  it("refuses a version 2 tape for a Cinder run, which an older client cannot have climbed", async () => {
    const played = await playRun(h, wobble(600), { mode: Mode.CINDER });
    const verdict = await submit({ ...played, tape: asV2(played.tape) });
    expect(verdict.rejection).toBe("MODE_MISMATCH");
  });
});

describe("the chunk route", () => {
  it("refuses a chunk asked for with a tape that names another climb", async () => {
    const played = await playRun(h, wobble(300), { mode: Mode.CINDER });
    const wrong = withMode(played.tape, Mode.CLASSIC);
    expect(await h.service.chunk(played.runId, 0, wrong)).toBeNull();
    // The right climb's own tape still gets chunk 0.
    expect(await h.service.chunk(played.runId, 0, played.tape)).not.toBeNull();
  });
});

describe("the boards", () => {
  it("keep the climbs apart, and default to the classic climb's", async () => {
    const classic = await playRun(h, wobble(900), { playerToken: "1".repeat(32) });
    expect((await submit(classic)).accepted).toBe(true);
    const cinder = await playRun(h, wobble(900, 7), { playerToken: "2".repeat(32), mode: Mode.CINDER });
    expect((await submit(cinder)).accepted).toBe(true);

    const classicBoard = h.service.dailyBoard(DAY, "1".repeat(32));
    const cinderBoard = h.service.dailyBoard(DAY, "2".repeat(32), Mode.CINDER);
    expect(classicBoard?.entries.length).toBe(1);
    expect(cinderBoard?.entries.length).toBe(1);
    expect(classicBoard?.entries[0]?.runId).not.toBe(cinderBoard?.entries[0]?.runId);
    expect(classicBoard?.best?.rank).toBe(1);
    expect(cinderBoard?.best?.rank).toBe(1);
    // A player's best on one board is not their best on the other.
    expect(h.service.dailyBoard(DAY, "2".repeat(32))?.best).toBeNull();

    const month = DAY.slice(0, 7);
    expect(h.service.monthlyBoard(month, "")?.entries.length).toBe(1);
    expect(h.service.monthlyBoard(month, "", Mode.CINDER)?.entries.length).toBe(1);
    expect(h.service.dailyBoard(DAY, "", 9)).toBeNull();
  });

  it("replays a stored Cinder tape to the score it was given", async () => {
    const played = await playRun(h, wobble(1500), { mode: Mode.CINDER });
    const verdict = await submit(played);
    const stored = h.store.runById(verdict.runId as string);
    const tape = decodeTape(stored?.tape as string);
    expect(tape.modeId).toBe(Mode.CINDER);
    const again = runTape(played.source, tape.steer, tape.fire, tape.factionId, tape.modeId);
    expect(again.metres).toBe(stored?.metres);
    expect(again.traceHash).toBe(stored?.traceHash);
  });
});
