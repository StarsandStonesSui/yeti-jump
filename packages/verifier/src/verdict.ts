/**
 * The bot verdict (amendment 8.6).
 *
 * Every verified Yeti run gets one of three verdicts from the plausibility
 * flags its own replay produced. **In Y1 this is shadow mode**: the verdict is
 * computed, stored and listed on the admin page, and it changes nothing a
 * player can see - not a board, not a count, not an answer from any route a
 * player can reach. Y2 switches it on, once the numbers here have been checked
 * against real people (§8.6.8).
 *
 * **No single flag can carry this decision**, and that is a measurement rather
 * than a preference. Every flag in `signals.ts` has a plausible human
 * explanation, and that file says so at length about the one that was actually
 * measured: `FIRE_REACTION_SHARE` exists because a bare count of five
 * reactions was tripped six times by pure coincidence on a fixture column with
 * eighteen enemies. What distinguishes a program is **several at once**.
 *
 * So each flag carries a weight, the weights of the flags that fired are
 * summed, and two thresholds read the sum. One strong signal alone is
 * `review`; two are `bot`; one weak signal alone is `clean`.
 *
 * **Every number in this file is provisional**, exactly as the thresholds
 * inside `signals.ts` describe themselves. They are the dials of §8.6.8, and
 * they are all in one place so that moving them is one diff.
 */

/** The three verdicts. `""` is a run that was never judged - a Cosmic Jump run. */
export type Verdict = "clean" | "review" | "bot";

/**
 * What each flag is worth.
 *
 * **2** is for the three a human essentially cannot produce; **1** is for the
 * six a human can, on a good run, a long run or a bad network.
 *
 * A flag that is not listed scores **0** rather than throwing or defaulting to
 * 1. A later phase that adds a signal should weigh it here deliberately, and
 * until somebody does, an unweighed flag must not quietly start marking people
 * as bots.
 */
export const FLAG_WEIGHTS: Readonly<Record<string, number>> = {
  /** Five direction changes inside 8 frames of a row appearing: 133 ms. */
  REACTION_FLOOR: 2,
  /** Already hardened twice, by a press-not-hold rule and a 60% share. */
  FIRE_REACTION: 2,
  /**
   * Hold lengths drawn from a handful of values. A loop with a counter.
   *
   * **1, not 2, since Y3 (14 December 2026).** In the Testnet period it was
   * the only flag that fired at all, alone, on 5 of 29 Yeti runs, and the
   * owner watched all five and every one was a person (amendment 8 §8.9.7,
   * question 19). On its own it no longer sends a run to review; beside any
   * other sign it still counts.
   */
  DWELL_QUANTISED: 1,
  /** A focused player can be steady for a short run. */
  DWELL_UNIFORM: 1,
  /** No short holds at all is possible on a lucky run. */
  NO_CORRECTION: 1,
  /** A good player lands near the middle. */
  PERFECT_LANDING: 1,
  /** A player who steers constantly for thirty seconds. */
  NO_DEAD_TIME: 1,
  /** A bad network does this, which is what it was built to measure. */
  PACE_MISMATCH: 1,
  /** `service.ts`: it cannot distinguish a client that crashed and resumed. */
  TAPE_REWRITE: 1,
};

/** At or above this, the run is a `bot`. */
export const BOT_SCORE = 4;
/** At or above this, the run is in `review`. */
export const REVIEW_SCORE = 2;

/**
 * How many `bot` runs before a wallet stops appearing and cannot mint
 * (amendment 8.6.1). **Read by nothing in Y1** - it is here because it is one
 * of §8.6.8's dials and they belong together.
 *
 * Three, and deliberately generous: one bad verdict must never block a person,
 * and three independent runs each tripping two strong signals is not an
 * accident.
 */
export const BOT_RUNS_TO_BLOCK = 3;

export interface VerdictResult {
  verdict: Verdict;
  score: number;
  /** The flags that scored, in the order they were given, with their weights. */
  weighed: readonly { flag: string; weight: number }[];
}

/**
 * The verdict for one run, from the flags its replay produced.
 *
 * Pure, and takes nothing but the flags: a verdict that depended on the
 * wallet, the height or the day would be a verdict that could not be
 * recomputed from a stored run, and §8.6.8 is entirely about recomputing them.
 */
export const verdictOf = (flags: readonly string[]): VerdictResult => {
  const weighed = flags
    .map((flag) => ({ flag, weight: FLAG_WEIGHTS[flag] ?? 0 }))
    .filter((entry) => entry.weight > 0);
  const score = weighed.reduce((sum, entry) => sum + entry.weight, 0);
  const verdict: Verdict = score >= BOT_SCORE ? "bot" : score >= REVIEW_SCORE ? "review" : "clean";
  return { verdict, score, weighed };
};
