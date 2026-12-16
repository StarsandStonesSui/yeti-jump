import { randomUUID } from "node:crypto";
import { Mode, RULES_VERSION } from "@cosmic-jump/core";
import { HIGHLIGHTS_LIMIT } from "@cosmic-jump/shared";
import { beforeEach, describe, expect, it } from "vitest";
import type { SubmittedRun } from "../src/db.js";
import { DAY, type Harness, harness } from "./helpers.js";

/**
 * The recent-highlights route (the desktop panels brief, item 3).
 *
 * **It is the smallest read-only route the feed could be built on**, which is
 * the condition the brief sets for adding one at all - and the thing worth
 * testing is that it is as small as it claims: newest first, verified runs
 * only, this climb only, and nothing on it that a board could have answered.
 *
 * Nothing here writes, no score depends on it, and it carries no verdict, no
 * signals and no rank.
 */

let h: Harness;

beforeEach(() => {
  h = harness();
});

/** Writes a run straight to the store, which is where the ordering is decided. */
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
    mode: Mode.CLASSIC,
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
    playtest: true,
    latency: {},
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

describe("the highlights route", () => {
  it("answers with nothing for a climb nobody has played", async () => {
    const feed = await h.service.highlights(Mode.CLASSIC);
    expect(feed?.entries).toEqual([]);
  });

  it("lists the newest climbs first, however high they got", async () => {
    store({ metres: 4000, frames: 9000, nickname: "First and highest" });
    h.clock.advance(1000);
    store({ metres: 120, frames: 400, nickname: "Last and lowest" });

    const feed = await h.service.highlights(Mode.CLASSIC);
    // A board would have put the 4,000 m climb on top. This is not a board.
    expect(feed?.entries.map((entry) => entry.name)).toEqual([
      "Last and lowest",
      "First and highest",
    ]);
  });

  it("leaves out a run the verifier refused", async () => {
    store({ metres: 900, frames: 3000, nickname: "Verified" });
    h.clock.advance(1000);
    store({ metres: 9999, frames: 10, nickname: "Refused", rejection: "SCORE_MISMATCH" });

    const feed = await h.service.highlights(Mode.CLASSIC);
    expect(feed?.entries.map((entry) => entry.name)).toEqual(["Verified"]);
  });

  it("leaves out a run scored under older rules", async () => {
    store({ metres: 900, frames: 3000, nickname: "These rules" });
    h.clock.advance(1000);
    store({ metres: 900, frames: 3000, nickname: "Older rules", rulesVersion: RULES_VERSION - 1 });

    const feed = await h.service.highlights(Mode.CLASSIC);
    expect(feed?.entries.map((entry) => entry.name)).toEqual(["These rules"]);
  });

  it("is one climb's own, because the climbs are separate contests", async () => {
    store({ metres: 900, frames: 3000, nickname: "First climb", mode: Mode.CLASSIC });
    store({ metres: 900, frames: 3000, nickname: "Cinder", mode: Mode.CINDER });

    expect((await h.service.highlights(Mode.CLASSIC))?.entries.map((e) => e.name)).toEqual([
      "First climb",
    ]);
    expect((await h.service.highlights(Mode.CINDER))?.entries.map((e) => e.name)).toEqual([
      "Cinder",
    ]);
  });

  it("carries at most a handful", async () => {
    for (let i = 0; i < HIGHLIGHTS_LIMIT + 4; i += 1) {
      h.clock.advance(1000);
      store({ metres: 100 + i, frames: 1000, nickname: `Climber ${i}` });
    }
    const feed = await h.service.highlights(Mode.CLASSIC);
    expect(feed?.entries).toHaveLength(HIGHLIGHTS_LIMIT);
  });

  it("refuses a climb that does not exist", async () => {
    expect(await h.service.highlights(99)).toBeNull();
  });

  /**
   * What it must not carry. A highlight is what somebody did; a verdict, a
   * signal and a flag are what the server thinks of it (§8.6), and a rank is
   * the board's business - the page marks a highlight from the board it is
   * already drawing beside it, so a rank sent from here could disagree with
   * the one printed an inch above.
   */
  it("carries nothing but the climb itself", async () => {
    store({ metres: 900, frames: 3000, nickname: "Climber", verdict: "bot", flags: ["x"] });
    const feed = await h.service.highlights(Mode.CLASSIC);
    const entry = feed?.entries[0];
    expect(entry).toBeDefined();
    expect(Object.keys(entry as object).sort()).toEqual([
      "at",
      "metres",
      "frames",
      "name",
      "named",
      "runId",
      "summited",
    ].sort());
  });

  /**
   * A player token's climb is shown under the nickname they typed, and the
   * decision is the climb's rather than the row's - so a Cosmic Jump run by
   * somebody who has also linked a wallet is still shown Cosmic Jump's way.
   */
  it("names a Cosmic Jump climber by nickname even when a wallet is on the row", async () => {
    store({
      metres: 900,
      frames: 3000,
      nickname: "By nickname",
      walletAddress: `0x${"ab".repeat(32)}`,
    });
    const feed = await h.service.highlights(Mode.CLASSIC);
    expect(feed?.entries[0]?.name).toBe("By nickname");
    expect(feed?.entries[0]?.named).toBe(false);
  });
});
