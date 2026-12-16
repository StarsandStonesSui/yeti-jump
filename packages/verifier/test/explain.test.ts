/**
 * The admin page's plain-language reasons for a verdict (`explain.ts`).
 */
import { describe, expect, it } from "vitest";
import { explainRun } from "../src/explain.js";
import { FLAG_WEIGHTS, verdictOf } from "../src/verdict.js";

const run = (flags: string[], signals: Record<string, number> = {}, rejection: string | null = null) => {
  const { verdict, score } = verdictOf(flags);
  return { flags, signals, verdict, verdictScore: score, rejection };
};

describe("explaining a verdict", () => {
  it("has a sentence for every weighed flag, and none of them is the fallback", () => {
    for (const flag of Object.keys(FLAG_WEIGHTS)) {
      const [reason] = explainRun(run([flag])).reasons;
      expect(reason?.text).not.toContain("no explanation written yet");
      expect(reason?.weight).toBe(FLAG_WEIGHTS[flag]);
    }
  });

  it("quotes the run's own numbers, strongest reason first", () => {
    const why = explainRun(
      run(["NO_CORRECTION", "FIRE_REACTION"], { holds: 14, fireReactions: 9, enemiesSeen: 10 }),
    );
    expect(why.reasons.map((reason) => reason.flag)).toEqual(["FIRE_REACTION", "NO_CORRECTION"]);
    expect(why.reasons[0]?.text).toContain("9 of the 10 enemies it saw (90%)");
    expect(why.reasons[1]?.text).toContain("none of its 14 steering presses");
    expect(why.summary).toMatch(/^1 strong sign and 1 weaker sign, scoring 3/);
    expect(why.summary).toContain("up for review");
  });

  it("says a clean run with nothing flagged is unremarkable", () => {
    const why = explainRun(run([]));
    expect(why.reasons).toEqual([]);
    expect(why.summary).toBe("Nothing unusual was found in how this run was played.");
  });

  it("explains a refused run before its signals", () => {
    const why = explainRun(run(["REACTION_FLOOR"], { fastReactions: 6 }, "SCORE_MISMATCH"));
    expect(why.reasons[0]?.flag).toBe("SCORE_MISMATCH");
    expect(why.reasons[1]?.text).toContain("6 times");
  });

  it("does not invent a sentence for a flag it does not know", () => {
    const [reason] = explainRun(run(["SOMETHING_NEW"])).reasons;
    expect(reason?.weight).toBe(0);
    expect(reason?.text).toContain("does not count towards the verdict");
  });
});
