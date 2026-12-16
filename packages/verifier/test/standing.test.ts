/**
 * What a run stands at, and the board switch (amendment 8 §8.8.11).
 *
 * `badges-gate.test.ts` proves these through the routes. These are the unit
 * tests for the two tiny modules everything else depends on, because the
 * whole of Y2's enforcement is four lines of logic and they are worth pinning
 * on their own.
 */
import { describe, expect, it } from "vitest";
import {
  BOT_RUNS_TO_BLOCK,
  SQL_COUNTS_AS_BOT,
  SQL_COUNTS_TOWARDS_BADGES,
  countsAsBot,
  countsTowardsBadges,
  hiddenWhenSwitchedOn,
  isDecision,
  standingOf,
} from "../src/standing.js";
import { hideUnverifiedFrom, showEverything, yetiVisibility } from "../src/visibility.js";

describe("what a run stands at", () => {
  it("is the verdict when nobody has decided", () => {
    expect(standingOf("clean", "")).toBe("clean");
    expect(standingOf("review", "")).toBe("review");
    expect(standingOf("bot", "")).toBe("bot");
  });

  it("treats an unjudged run as clean", () => {
    // A Cosmic Jump run is judged by nothing, and a run nothing turns on
    // should not be a run that blocks anybody.
    expect(standingOf("", "")).toBe("clean");
  });

  /**
   * The thing §8.6.6 left open and the brief settled: Clear is on **every**
   * run and means one thing - "this was a person".
   */
  it("lets Clear override any verdict, including bot", () => {
    expect(standingOf("bot", "cleared")).toBe("cleared");
    expect(standingOf("review", "cleared")).toBe("cleared");
    expect(standingOf("clean", "cleared")).toBe("cleared");
  });

  it("lets Confirm override any verdict, including clean", () => {
    expect(standingOf("clean", "confirmed")).toBe("bot");
    expect(standingOf("review", "confirmed")).toBe("bot");
  });

  it("counts clean and cleared towards a badge, and nothing else", () => {
    expect(countsTowardsBadges("clean")).toBe(true);
    expect(countsTowardsBadges("cleared")).toBe(true);
    expect(countsTowardsBadges("review")).toBe(false);
    expect(countsTowardsBadges("bot")).toBe(false);
  });

  it("counts only bot towards the three", () => {
    expect(countsAsBot("bot")).toBe(true);
    expect(countsAsBot("review")).toBe(false);
    expect(countsAsBot("cleared")).toBe(false);
  });

  it("hides review along with bot when the switch is on", () => {
    expect(hiddenWhenSwitchedOn("review")).toBe(true);
    expect(hiddenWhenSwitchedOn("bot")).toBe(true);
    expect(hiddenWhenSwitchedOn("clean")).toBe(false);
    expect(hiddenWhenSwitchedOn("cleared")).toBe(false);
  });

  it("knows a decision from anything else", () => {
    expect(isDecision("cleared")).toBe(true);
    expect(isDecision("confirmed")).toBe(true);
    expect(isDecision("")).toBe(true);
    expect(isDecision("nearly")).toBe(false);
    expect(isDecision(undefined)).toBe(false);
  });

  it("blocks at three", () => {
    expect(BOT_RUNS_TO_BLOCK).toBe(3);
  });

  /**
   * The SQL and the predicate have to agree, because one is used by the
   * queries and the other by the boards. This checks the fragments mention
   * both columns and both decisions rather than re-implementing SQLite.
   */
  it("has SQL that reads the same two columns", () => {
    for (const fragment of [SQL_COUNTS_TOWARDS_BADGES, SQL_COUNTS_AS_BOT]) {
      expect(fragment).toContain("verdict");
      expect(fragment).toContain("decision");
      expect(fragment).toContain("cleared");
      expect(fragment).toContain("confirmed");
      expect(fragment).toContain("COALESCE");
    }
  });
});

describe("the board switch", () => {
  const run = (verdict: string, decision = "") => ({ verdict, decision }) as never;

  it("ships off, and shows everything", () => {
    expect(showEverything.hidingUnverified).toBe(false);
    for (const verdict of ["clean", "review", "bot", ""]) {
      expect(showEverything.shows(run(verdict), false)).toBe(true);
      // Even a blocked wallet, which is the point: nothing changes today.
      expect(showEverything.shows(run(verdict), true)).toBe(true);
    }
  });

  it("hides review, bot and blocked wallets when it is on", () => {
    const on = yetiVisibility(true);
    expect(on.shows(run("clean"), false)).toBe(true);
    expect(on.shows(run("review"), false)).toBe(false);
    expect(on.shows(run("bot"), false)).toBe(false);
    expect(on.shows(run("review", "cleared"), false)).toBe(true);
    expect(on.shows(run("clean"), true)).toBe(false);
  });

  it("is off unless the setting says so plainly", () => {
    expect(hideUnverifiedFrom({})).toBe(false);
    expect(hideUnverifiedFrom({ COSMIC_JUMP_YETI_HIDE_UNVERIFIED: "" })).toBe(false);
    expect(hideUnverifiedFrom({ COSMIC_JUMP_YETI_HIDE_UNVERIFIED: "0" })).toBe(false);
    expect(hideUnverifiedFrom({ COSMIC_JUMP_YETI_HIDE_UNVERIFIED: "no" })).toBe(false);
    expect(hideUnverifiedFrom({ COSMIC_JUMP_YETI_HIDE_UNVERIFIED: "1" })).toBe(true);
    expect(hideUnverifiedFrom({ COSMIC_JUMP_YETI_HIDE_UNVERIFIED: "true" })).toBe(true);
    expect(hideUnverifiedFrom({ COSMIC_JUMP_YETI_HIDE_UNVERIFIED: "ON" })).toBe(true);
  });
});
