/**
 * The board switch (amendment 8 §8.8.11), read from one place.
 *
 * **It is off, and that is the owner's decision of 27 November 2026.** The
 * mint gate is on from Y2's first day because a mint cannot be undone; a board
 * row can be hidden at any later date, so hiding it waits until §8.6.8's
 * thresholds have been checked against real people - at the latest for the
 * Mainnet launch in Y3.
 *
 * **With it off, the boards are exactly what they are today**: review runs
 * show, bot runs show, blocked wallets show, and nothing a player can see
 * changes. `test/visibility.test.ts` asserts that, both ways round, because
 * "it changes nothing" is the kind of claim that stops being true quietly.
 *
 * One module, so the boards, the profile and the counts cannot disagree.
 */
import type { SubmittedRun } from "./db.js";
import { setting } from "./config.js";
import { hiddenWhenSwitchedOn, standingOf } from "./standing.js";

/**
 * Whether unverified runs are hidden from the public boards.
 *
 * Off unless it is said so plainly. The harm runs one way: a review run left
 * on the board while the thresholds are still being checked is a row that
 * should not have counted, and a real person's climb taken off the board is a
 * person who thinks the game lost their run.
 */
export const hideUnverifiedFrom = (env: NodeJS.ProcessEnv): boolean => {
  const value = (setting(env, "YETI_HIDE_UNVERIFIED") ?? "").trim().toLowerCase();
  return value === "1" || value === "true" || value === "on";
};

/** What the switch decides, for the boards and the public profile. */
export interface YetiVisibility {
  /** Whether the switch is on, so a page or a test can say which it is. */
  readonly hidingUnverified: boolean;
  /**
   * Whether this run may appear on a public board or profile.
   *
   * `blocked` is whether its wallet is blocked, passed in rather than looked
   * up, so that one board render is one query per wallet rather than one per
   * row.
   */
  shows(run: Pick<SubmittedRun, "verdict" | "decision">, blocked: boolean): boolean;
}

export const yetiVisibility = (hidingUnverified: boolean): YetiVisibility => ({
  hidingUnverified,
  shows: (run, blocked) => {
    if (!hidingUnverified) return true;
    if (blocked) return false;
    return !hiddenWhenSwitchedOn(standingOf(run.verdict, run.decision));
  },
});

/** The switch as it ships: off. Every unit test gets this unless it asks. */
export const showEverything = yetiVisibility(false);
