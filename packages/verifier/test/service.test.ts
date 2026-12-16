import { runTape } from "@cosmic-jump/core";
import {
  DEFAULT_FACTION,
  TAPE_VERSION,
  encodeTape,
  toBase64Url,
} from "@cosmic-jump/shared";
import { beforeEach, describe, expect, it } from "vitest";
import {
  MAX_OPENS_PER_DAY,
  MAX_SUBMISSIONS_PER_DAY,
  MIN_OPEN_GAP_MS,
  MIN_SUBMISSION_GAP_MS,
} from "../src/service.js";
import { type Harness, type PlayedRun, harness, playRun, wobble } from "./helpers.js";

let h: Harness;

beforeEach(() => {
  h = harness();
});

/** Each submission has to clear the one-per-ten-seconds bucket. */
const submit = async (played: PlayedRun, nickname = "Climber", ip = "10.0.0.1") => {
  h.clock.advance(MIN_SUBMISSION_GAP_MS);
  return h.service.submit({ runId: played.runId, tape: played.tape, nickname, ip });
};

/**
 * A version 1 tape, from the retired daily rounds, written by hand. It decodes
 * perfectly well; it just belongs to a world that no longer exists.
 */
const v1Tape = (): string => {
  const bytes: number[] = [0x53, 0x54, 1, 0];
  for (let i = 0; i < 32; i += 1) bytes.push(0xab);
  const varint = (value: number): void => {
    let v = value;
    while (v >= 0x80) {
      bytes.push((v & 0x7f) | 0x80);
      v = Math.floor(v / 128);
    }
    bytes.push(v);
  };
  varint(99); // claimedMetres
  varint(4); // claimedFrames
  const build = "old1234";
  bytes.push(build.length);
  for (const ch of build) bytes.push(ch.charCodeAt(0));
  bytes.push(1); // direction 0
  varint(4); // held for four frames
  return toBase64Url(Uint8Array.from(bytes));
};

describe("submission", () => {
  it("scores a run by replaying it, not by believing it", async () => {
    const played = await playRun(h, wobble(900));
    const truth = runTape(played.source, wobble(900));
    const verdict = await submit(played);

    expect(verdict.accepted).toBe(true);
    expect(verdict.metres).toBe(truth.metres);
    expect(verdict.frames).toBe(truth.frames);
    expect(verdict.rank).toBe(1);
    expect(verdict.rejection).toBeUndefined();
    expect(verdict.flags).not.toContain("PACE_MISMATCH");
  });

  it("signs an accepted run, and commits to the master seed", async () => {
    const played = await playRun(h, wobble(700));
    await submit(played);

    const stored = h.store.allRuns()[0];
    expect(stored?.rejection).toBeNull();
    expect(stored?.seedHash).toMatch(/^[0-9a-f]{64}$/);
    expect(stored?.signature).toMatch(/^[0-9a-f]{128}$/);
    expect(stored?.openRunId).toBe(played.runId);
    expect(stored?.playerToken).toBe(played.playerToken);

    const signed = h.service.recordFor(stored?.id as string);
    expect(signed?.record.metres).toBe(stored?.metres);
    expect(signed?.record.seedHash).toBe(stored?.seedHash);
    expect(signed?.signature).toBe(stored?.signature);
  });

  it("refuses a second submission against the same run", async () => {
    const played = await playRun(h, wobble(600));
    expect((await submit(played)).accepted).toBe(true);

    const again = await submit(played);
    expect(again.accepted).toBe(false);
    expect(again.rejection).toBe("RUN_ALREADY_SUBMITTED");
  });

  it("refuses a run id it never issued", async () => {
    const played = await playRun(h, wobble(400));
    h.clock.advance(MIN_SUBMISSION_GAP_MS);
    const verdict = await h.service.submit({
      runId: "00000000-0000-4000-8000-000000000000",
      tape: played.tape,
      nickname: "Climber",
      ip: "10.0.0.1",
    });
    expect(verdict.rejection).toBe("UNKNOWN_RUN");
  });

  it("refuses the same tape twice, even against a different run", async () => {
    const first = await playRun(h, wobble(600));
    expect((await submit(first)).accepted).toBe(true);

    const second = await playRun(h, wobble(600), { ip: "10.0.0.2" });
    h.clock.advance(MIN_SUBMISSION_GAP_MS);
    const verdict = await h.service.submit({
      runId: second.runId,
      tape: first.tape,
      nickname: "Climber",
      ip: "10.0.0.2",
    });
    expect(verdict.rejection).toBe("DUPLICATE_TAPE");
  });

  it("flags a tape whose claim disagrees with the replay, and keeps it off the board", async () => {
    const played = await playRun(h, wobble(600));
    const steer = wobble(600);
    const truth = runTape(played.source, steer);
    const lie = encodeTape({
      v: TAPE_VERSION,
      seed: "",
      steer: steer.slice(0, truth.frames),
      fire: new Int8Array(truth.frames),
      factionId: DEFAULT_FACTION,
      claimedMetres: truth.metres + 5000,
      claimedFrames: truth.frames,
      clientBuild: "liar",
    });

    h.clock.advance(MIN_SUBMISSION_GAP_MS);
    const verdict = await h.service.submit({
      runId: played.runId,
      tape: lie,
      nickname: "Climber",
      ip: "10.0.0.1",
    });
    expect(verdict.accepted).toBe(false);
    expect(verdict.rejection).toBe("SCORE_MISMATCH");
    // The authoritative figure is still reported, and still the replayed one.
    expect(verdict.metres).toBe(truth.metres);

    const board = h.service.dailyBoard("2026-09-16", played.playerToken);
    expect(board?.entries).toEqual([]);
    // Kept for investigation rather than discarded, and never signed.
    const stored = h.store.allRuns();
    expect(stored).toHaveLength(1);
    expect(stored[0]?.rejection).toBe("SCORE_MISMATCH");
    expect(stored[0]?.signature).toBe("");
  });

  it("refuses a version 1 tape rather than scoring it against a column it never saw", async () => {
    const played = await playRun(h, wobble(300));
    h.clock.advance(MIN_SUBMISSION_GAP_MS);
    const verdict = await h.service.submit({
      runId: played.runId,
      tape: v1Tape(),
      nickname: "Climber",
      ip: "10.0.0.1",
    });
    expect(verdict.rejection).toBe("UNSUPPORTED_VERSION");
  });

  it("refuses rubbish without trying to replay it, and leaves the run open", async () => {
    const played = await playRun(h, wobble(300));
    h.clock.advance(MIN_SUBMISSION_GAP_MS);
    const rubbish = await h.service.submit({
      runId: played.runId,
      tape: "not base64url at all!!",
      nickname: "Climber",
      ip: "10.0.0.1",
    });
    expect(rubbish.rejection).toBe("BAD_ENCODING");

    // The climb is not lost to a client bug.
    expect((await submit(played)).accepted).toBe(true);
  });
});

describe("rate limiting", () => {
  it("allows one submission per ten seconds", async () => {
    // Both climbs happen before either is sent, so the only thing between the
    // two submissions is the ten seconds under test.
    const first = await playRun(h, wobble(300));
    const second = await playRun(h, wobble(320));

    expect((await submit(first)).accepted).toBe(true);
    const tooSoon = await h.service.submit({
      runId: second.runId,
      tape: second.tape,
      nickname: "Climber",
      ip: "10.0.0.1",
    });
    expect(tooSoon.rejection).toBe("RATE_LIMITED");

    h.clock.advance(MIN_SUBMISSION_GAP_MS);
    expect((await h.service.submit({
      runId: second.runId,
      tape: second.tape,
      nickname: "Climber",
      ip: "10.0.0.1",
    })).accepted).toBe(true);
  });

  it("caps submissions per address per day", async () => {
    for (let i = 0; i < MAX_SUBMISSIONS_PER_DAY; i += 1) {
      const played = await playRun(h, wobble(200 + i, i));
      expect((await submit(played)).rejection).toBeUndefined();
    }
    const over = await playRun(h, wobble(400, 77));
    expect((await submit(over)).rejection).toBe("RATE_LIMITED");

    // A different climber is unaffected.
    const elsewhere = await playRun(h, wobble(420, 99), { ip: "10.0.0.9" });
    expect((await submit(elsewhere, "Other", "10.0.0.9")).accepted).toBe(true);
  });

  it("rate-limits opening a run, per address", async () => {
    const opened = await h.service.open({ ip: "10.0.0.1" });
    expect(opened.ok).toBe(true);

    h.clock.advance(MIN_OPEN_GAP_MS - 1);
    const tooSoon = await h.service.open({ ip: "10.0.0.1" });
    expect(tooSoon.ok).toBe(false);

    // Another address is not held up by it.
    expect((await h.service.open({ ip: "10.0.0.2" })).ok).toBe(true);

    h.clock.advance(MIN_OPEN_GAP_MS);
    expect((await h.service.open({ ip: "10.0.0.1" })).ok).toBe(true);
  });

  it("caps opens per address per day", async () => {
    for (let i = 0; i < MAX_OPENS_PER_DAY; i += 1) {
      h.clock.advance(MIN_OPEN_GAP_MS);
      expect((await h.service.open({ ip: "10.0.0.1" })).ok, `open ${i}`).toBe(true);
    }
    h.clock.advance(MIN_OPEN_GAP_MS);
    const over = await h.service.open({ ip: "10.0.0.1" });
    expect(over.ok).toBe(false);
    if (!over.ok) expect(over.rejection).toBe("RATE_LIMITED");
  });
});
