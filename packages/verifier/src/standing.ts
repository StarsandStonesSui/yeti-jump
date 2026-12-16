/**
 * What a run **stands at**, once the machine's verdict and the owner's
 * decision are both taken into account (amendment 8 §8.8.11).
 *
 * **This is the one place either of them means anything.** The verdict is
 * computed in `verdict.ts` and stored; the owner's decision is stored beside
 * it and **never overwrites it**, so the record always shows both what the
 * machine thought and what the owner decided. Everything that turns on either
 * - the mint gate, the badge counts, the block, and the board switch when it
 * is on - asks this module and nothing else.
 *
 * **From Y2 the mint gate is on and the board switch is off** (the owner's
 * decision, 27 November 2026). The asymmetry is the whole reason: a mint
 * cannot be undone, so the check that guards it cannot wait for §8.6.8's
 * calibration; a board row can be hidden at any later date, so hiding it can
 * wait until the thresholds have seen real people.
 */

/** What the owner pressed, or `""` for a run nobody has decided about. */
export type Decision = "" | "cleared" | "confirmed";

export const isDecision = (value: unknown): value is Decision =>
  value === "" || value === "cleared" || value === "confirmed";

/**
 * Where a run stands.
 *
 * `cleared` is kept apart from `clean` on purpose: they count the same
 * everywhere, and the admin page should be able to say which of the two a run
 * is, because one is the machine's opinion and the other is the owner's.
 */
export type Standing = "clean" | "review" | "bot" | "cleared";

/**
 * The verdict and the decision, resolved.
 *
 * **Clear and Confirm are on every run**, which is the brief's instruction and
 * is wider than §8.6.6's wording. What that settles, and §8.6.6 already
 * depended on it where it says a wallet's block is lifted by clearing enough
 * of its bot runs: **Clear means one thing - "this was a person" - whatever
 * the verdict was**, and Confirm means "this was a bot", whatever the verdict
 * was.
 *
 * An unjudged run (`verdict` is `""`) stands at `clean`. That is a Cosmic Jump
 * run, which is judged by nothing, or a Yeti run from before the verdict
 * existed; a run nothing turns on should not be a run that blocks anybody.
 */
export const standingOf = (verdict: string, decision: string): Standing => {
  if (decision === "cleared") return "cleared";
  if (decision === "confirmed") return "bot";
  if (verdict === "review") return "review";
  if (verdict === "bot") return "bot";
  return "clean";
};

/** Whether a run counts towards a badge (§8.6.7: clean, or cleared). */
export const countsTowardsBadges = (standing: Standing): boolean =>
  standing === "clean" || standing === "cleared";

/** Whether a run counts towards the three that block a wallet. */
export const countsAsBot = (standing: Standing): boolean => standing === "bot";

/**
 * Whether a run is hidden from the public boards **when the switch is on**.
 *
 * A run in `review` that nobody has decided about is hidden along with the
 * bots: §8.6.1 says it is kept, off the public boards, until the owner clears
 * it. It is not deleted and it is not told to the player.
 */
export const hiddenWhenSwitchedOn = (standing: Standing): boolean =>
  standing === "review" || standing === "bot";

/* ---------------------------------------------- the same thing, in SQL */

/**
 * The same two rules as SQL fragments, so that a query and a predicate cannot
 * disagree about what a run stands at.
 *
 * They read the `verdict` and `decision` columns of `runs`, and they are
 * written to be substituted into a `CASE WHEN ... THEN 1 ELSE 0 END`.
 *
 * `COALESCE` because an older row may have a NULL where the schema now has a
 * default, and a NULL that silently failed every comparison would quietly stop
 * counting somebody's runs.
 */
const VERDICT = "COALESCE(verdict, '')";
const DECISION = "COALESCE(decision, '')";

export const SQL_COUNTS_TOWARDS_BADGES =
  `(${DECISION} = 'cleared' OR (${DECISION} <> 'confirmed' AND ${VERDICT} NOT IN ('review', 'bot')))`;

export const SQL_COUNTS_AS_BOT =
  `(${DECISION} = 'confirmed' OR (${DECISION} <> 'cleared' AND ${VERDICT} = 'bot'))`;

/* -------------------------------------------------- what a wallet stands at */

/**
 * Everything the mint gate needs to know about one wallet, derived from its
 * runs on every read (§8.2.3). **No counter is kept**: a counter is a second
 * copy of a fact, the two copies drift, and a wrong counter is a wrong badge.
 */
export interface WalletStanding {
  /** Accepted Yeti runs that count towards a badge. */
  runs: number;
  /** Whether one of those reached the true summit. */
  summited: boolean;
  /** Runs standing at `bot`, counted only since the most recent unblock. */
  botRuns: number;
  /** Three or more of those (§8.6.1). */
  blocked: boolean;
  /** When the owner last unblocked this wallet, or 0. */
  unblockedAt: number;
}

/**
 * How many runs standing at `bot` block a wallet.
 *
 * Three, and deliberately generous (the owner's answer to open question 3):
 * one bad verdict must never block a person, and three independent runs each
 * tripping two strong signals is not an accident. It lives in `verdict.ts`
 * with §8.6.8's other dials and is re-exported here so that nothing has to
 * import two modules to ask one question.
 */
export { BOT_RUNS_TO_BLOCK } from "./verdict.js";
