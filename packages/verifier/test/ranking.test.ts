import { randomUUID } from "node:crypto";
import { RULES_VERSION } from "@cosmic-jump/core";
import { beforeEach, describe, expect, it } from "vitest";
import type { SubmittedRun } from "../src/db.js";
import { DAY, type Harness, MONTH, harness, playRun, wobble } from "./helpers.js";
import { MIN_SUBMISSION_GAP_MS } from "../src/service.js";

let h: Harness;

beforeEach(() => {
  h = harness();
});

/** Writes a run straight to the store: ordering is the store's job to get right. */
const store = (
  overrides: Partial<SubmittedRun> & Pick<SubmittedRun, "metres" | "frames">,
): SubmittedRun => {
  const record: SubmittedRun = {
    id: randomUUID(),
    day: DAY,
    nickname: "Climber",
    tape: `tape-${randomUUID()}`,
    tapeHash: randomUUID(),
    traceHash: 1,
    claimedMetres: overrides.metres,
    claimedFrames: overrides.frames,
    clientBuild: "test",
    flags: [],
    signals: {},
    rulesVersion: RULES_VERSION,
    summited: false,
    struck: false,
    thorny: false,
    burned: false,
    mode: 0,
    ip: "10.0.0.1",
    createdAt: h.clock.now(),
    rejection: null,
    openRunId: randomUUID(),
    playerToken: "0".repeat(32),
    seedHash: "a".repeat(64),
    signature: "b".repeat(128),
    characterId: "ninja_frog",
    shotsFired: 0,
    defeated: [0, 0, 0, 0],
    pickedUp: [0, 0, 0, 0, 0, 0],
    haloRescues: 0,
    bubblePops: 0,
    haloDefeats: 0,
    // Phase 3H: every run stored during the play-test carries the tag, and
    // the network log is the client's own figures or nothing.
    playtest: true,
    latency: {},
    // Amendment 8: a run written straight to the store belongs to no wallet
    // and was never judged, unless the test says otherwise.
    walletAddress: "",
    verdict: "",
    verdictScore: 0,
    decision: "",
    decidedAt: 0,
    ...overrides,
  };
  h.store.insertRun(record);
  return record;
};

/** A distinct player, written as sixteen bytes of hex would be. */
const player = (n: number): string => String(n).padStart(32, "0");

describe("the daily board", () => {
  it("ranks by altitude, then by frames, then by who got there first", () => {
    store({ metres: 1200, frames: 4000, nickname: "Slow but high" });
    store({ metres: 1200, frames: 2500, nickname: "Fast and high" });
    store({ metres: 900, frames: 100, nickname: "Quick and low" });
    h.clock.advance(1000);
    store({ metres: 1200, frames: 2500, nickname: "Same, later" });

    const board = h.service.dailyBoard(DAY, "");
    expect(board?.entries.map((entry) => entry.nickname)).toEqual([
      "Fast and high",
      "Same, later",
      "Slow but high",
      "Quick and low",
    ]);
    expect(board?.entries.map((entry) => entry.rank)).toEqual([1, 2, 3, 4]);
  });

  it("puts a faster climb to the same altitude ahead", () => {
    const slower = store({ metres: 3200, frames: 9000 });
    const faster = store({ metres: 3200, frames: 8999 });

    const board = h.service.dailyBoard(DAY, "");
    expect(board?.entries[0]?.runId).toBe(faster.id);
    expect(board?.entries[1]?.runId).toBe(slower.id);
  });

  it("carries the summit flag through to the entry", () => {
    store({ metres: 5000, frames: 15000, summited: true, nickname: "Topped out" });
    const board = h.service.dailyBoard(DAY, "");
    expect(board?.entries[0]?.summited).toBe(true);
    expect(board?.entries[0]?.metres).toBe(5000);
  });

  it("runs midnight to midnight in Brisbane", () => {
    const board = h.service.dailyBoard(DAY, "");
    expect(board?.opensAt).toBe(Date.parse("2026-09-15T14:00:00.000Z"));
    expect(board?.closesAt).toBe(Date.parse("2026-09-16T14:00:00.000Z"));
  });

  it("finds the caller's own best, at its true rank", () => {
    store({ metres: 4000, frames: 100, nickname: "Someone else" });
    store({ metres: 900, frames: 500, nickname: "Mine", playerToken: player(7) });
    store({ metres: 300, frames: 200, nickname: "Mine", playerToken: player(7) });

    const board = h.service.dailyBoard(DAY, player(7));
    expect(board?.best?.metres).toBe(900);
    expect(board?.best?.rank).toBe(2);
    // Someone with no token has no best, rather than someone else's.
    expect(h.service.dailyBoard(DAY, "")?.best).toBeNull();
  });

  it("returns nothing for a day that is not a date", () => {
    expect(h.service.dailyBoard("nope", "")).toBeNull();
    expect(h.service.dailyBoard("2026-13-01", "")).toBeNull();
  });
});

describe("rules versioning", () => {
  it("excludes runs scored under older rules", () => {
    const current = store({ metres: 400, frames: 3000, nickname: "Current" });
    store({ metres: 4900, frames: 1000, rulesVersion: RULES_VERSION - 1, nickname: "Older" });

    const board = h.service.dailyBoard(DAY, "");
    expect(board?.entries.map((entry) => entry.nickname)).toEqual(["Current"]);
    expect(board?.entries[0]?.runId).toBe(current.id);
    // Not deleted, just not ranked.
    expect(h.store.allRuns()).toHaveLength(2);
  });

  it("does not let an old run win the caller's best", () => {
    store({ metres: 100, frames: 500, playerToken: player(3) });
    store({ metres: 4900, frames: 500, rulesVersion: RULES_VERSION - 1, playerToken: player(3) });

    expect(h.service.dailyBoard(DAY, player(3))?.best?.metres).toBe(100);
  });

  it("stamps the current rules version on a live submission", async () => {
    const played = await playRun(h, wobble(400));
    h.clock.advance(MIN_SUBMISSION_GAP_MS);
    await h.service.submit({
      runId: played.runId,
      tape: played.tape,
      nickname: "Live",
      ip: "10.0.0.2",
    });

    const stored = h.store.allRuns().find((run) => run.nickname === "Live");
    expect(stored?.rulesVersion).toBe(RULES_VERSION);
  });
});

describe("the monthly points board", () => {
  const day = (n: number): string => `2026-09-${String(n).padStart(2, "0")}`;

  it("pays the daily percentile: first 100, last at least 1", () => {
    // Four players, one day.
    store({ day: day(1), metres: 4000, frames: 100, playerToken: player(1), nickname: "A" });
    store({ day: day(1), metres: 3000, frames: 100, playerToken: player(2), nickname: "B" });
    store({ day: day(1), metres: 2000, frames: 100, playerToken: player(3), nickname: "C" });
    store({ day: day(1), metres: 1000, frames: 100, playerToken: player(4), nickname: "D" });

    const board = h.service.monthlyBoard(MONTH, "");
    expect(board?.entries.map((entry) => [entry.nickname, entry.points])).toEqual([
      ["A", 100],
      ["B", 75],
      ["C", 50],
      ["D", 25],
    ]);
  });

  it("gives the only player of a quiet day exactly what it gives the best of a busy one", () => {
    store({ day: day(1), metres: 10, frames: 100, playerToken: player(1), nickname: "Alone" });
    for (let i = 2; i <= 40; i += 1) {
      store({ day: day(2), metres: 5000 - i, frames: 100, playerToken: player(i), nickname: `P${i}` });
    }

    const board = h.service.monthlyBoard(MONTH, "");
    const alone = board?.entries.find((entry) => entry.nickname === "Alone");
    const busyWinner = board?.entries.find((entry) => entry.nickname === "P2");
    expect(alone?.points).toBe(100);
    expect(busyWinner?.points).toBe(100);
    // Which is the point of a percentile: a quiet day cannot be farmed.
    expect(board?.entries[board.entries.length - 1]?.points).toBeGreaterThanOrEqual(1);
  });

  it("counts only a player's best run each day, but every day of the month", () => {
    // One player plays three days; another plays one day five times.
    for (const d of [1, 2, 3]) {
      store({ day: day(d), metres: 1000, frames: 100, playerToken: player(1), nickname: "Steady" });
      store({ day: day(d), metres: 4000, frames: 100, playerToken: player(2), nickname: "Rival" });
    }
    for (let i = 0; i < 5; i += 1) {
      store({ day: day(4), metres: 900 + i, frames: 100, playerToken: player(1), nickname: "Steady" });
    }

    const board = h.service.monthlyBoard(MONTH, "");
    const steady = board?.entries.find((entry) => entry.nickname === "Steady");
    const rival = board?.entries.find((entry) => entry.nickname === "Rival");

    // Three days ranked second of two (50 each), and one day alone (100).
    expect(steady?.points).toBe(50 * 3 + 100);
    expect(steady?.days).toBe(4);
    // Five runs on day 4 counted once, so the day is worth one score.
    expect(rival?.days).toBe(3);
    expect(rival?.points).toBe(300);
    // On these four days the better climber is still ahead, which is right.
    expect(board?.entries[0]?.nickname).toBe("Rival");

    // But nothing caps how many days count, so turning up keeps paying.
    for (const d of [5, 6]) {
      store({ day: day(d), metres: 900, frames: 100, playerToken: player(1), nickname: "Steady" });
    }
    const later = h.service.monthlyBoard(MONTH, "");
    expect(later?.entries[0]?.nickname).toBe("Steady");
    expect(later?.entries[0]?.points).toBe(50 * 3 + 100 * 3);
    expect(later?.entries[0]?.days).toBe(6);
  });

  it("breaks a tie on the higher single best daily run, then on frames", () => {
    // Two players, two days, mirrored: equal points.
    store({ day: day(1), metres: 2000, frames: 500, playerToken: player(1), nickname: "Higher" });
    store({ day: day(1), metres: 1000, frames: 500, playerToken: player(2), nickname: "Lower" });
    store({ day: day(2), metres: 1000, frames: 500, playerToken: player(1), nickname: "Higher" });
    store({ day: day(2), metres: 2000, frames: 500, playerToken: player(2), nickname: "Lower" });

    const board = h.service.monthlyBoard(MONTH, "");
    expect(board?.entries[0]?.points).toBe(board?.entries[1]?.points);
    // Both peaked at 2000, so frames decide: give one a faster climb.
    expect(board?.entries.map((entry) => entry.bestMetres)).toEqual([2000, 2000]);

    const faster = harness();
    const quick = faster.service;
    for (const [token, name, frames] of [
      [player(1), "Quick", 400],
      [player(2), "Slow", 900],
    ] as const) {
      faster.store.insertRun({
        ...{
          id: randomUUID(),
          day: day(1),
          nickname: name,
          tape: randomUUID(),
          tapeHash: randomUUID(),
          traceHash: 1,
          claimedMetres: 2000,
          claimedFrames: frames,
          clientBuild: "test",
          flags: [],
          signals: {},
          rulesVersion: RULES_VERSION,
          summited: false,
          struck: false,
          thorny: false,
          burned: false,
          mode: 0,
          ip: "10.0.0.1",
          createdAt: faster.clock.now(),
          rejection: null,
          openRunId: randomUUID(),
          playerToken: token,
          seedHash: "a".repeat(64),
          signature: "b".repeat(128),
          characterId: "ninja_frog",
          shotsFired: 0,
          defeated: [0, 0, 0, 0],
    pickedUp: [0, 0, 0, 0, 0, 0],
    haloRescues: 0,
    bubblePops: 0,
    haloDefeats: 0,
    playtest: true,
    latency: {},
    walletAddress: "",
    verdict: "",
    verdictScore: 0,
    decision: "",
    decidedAt: 0,
        },
        metres: 2000,
        frames,
      });
    }
    const board2 = quick.monthlyBoard(MONTH, "");
    expect(board2?.entries.map((entry) => entry.nickname)).toEqual(["Quick", "Slow"]);
  });

  it("ignores rejected runs and older rules", () => {
    store({ day: day(1), metres: 4000, frames: 100, playerToken: player(1), nickname: "Real" });
    store({
      day: day(1),
      metres: 5000,
      frames: 10,
      playerToken: player(2),
      nickname: "Cheat",
      rejection: "SCORE_MISMATCH",
    });
    store({
      day: day(1),
      metres: 5000,
      frames: 10,
      playerToken: player(3),
      nickname: "Ancient",
      rulesVersion: RULES_VERSION - 1,
    });

    const board = h.service.monthlyBoard(MONTH, "");
    expect(board?.entries.map((entry) => entry.nickname)).toEqual(["Real"]);
    expect(board?.entries[0]?.points).toBe(100);
  });

  it("finds the caller's own standing", () => {
    store({ day: day(1), metres: 4000, frames: 100, playerToken: player(1), nickname: "A" });
    store({ day: day(1), metres: 10, frames: 100, playerToken: player(2), nickname: "B" });

    expect(h.service.monthlyBoard(MONTH, player(2))?.best).toEqual({
      rank: 2,
      nickname: "B",
      points: 50,
      days: 1,
      bestMetres: 10,
      bestFrames: 100,
    });
    expect(h.service.monthlyBoard(MONTH, "")?.best).toBeNull();
    expect(h.service.monthlyBoard(MONTH, player(9))?.best).toBeNull();
  });

  it("returns nothing for a month that is not one, and an empty board for a quiet one", () => {
    expect(h.service.monthlyBoard("nope", "")).toBeNull();
    expect(h.service.monthlyBoard("2026-9", "")).toBeNull();
    expect(h.service.monthlyBoard("2026-08", "")?.entries).toEqual([]);
  });
});
