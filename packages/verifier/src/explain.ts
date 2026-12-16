/**
 * Why a Yeti run was flagged, in plain words, for the admin page.
 *
 * The flags are codes (`REACTION_FLOOR`, `DWELL_QUANTISED`) and the signals
 * are raw numbers. They are what the verdict is computed from, but the owner
 * deciding a run should not need `signals.ts` open to read them. Each sentence
 * here says what the run did, using that run's own numbers, why it is unusual,
 * and, for the weak signals, the ordinary reason a person might do it.
 *
 * **Display only.** Nothing here feeds the verdict. The thresholds are read
 * from `signals.ts` and the weights from `verdict.ts`, so the wording cannot
 * drift away from the rules it describes.
 */
import { TICK_HZ } from "@cosmic-jump/core";
import { PACE_TOLERANCE_MS } from "./pace.js";
import {
  DEAD_TIME_FRACTION,
  FIRE_REACTION_FRAMES,
  FIRE_REACTION_SHARE,
  LONG_RUN_FRAMES,
  PERFECT_LANDING_PX,
  REACTION_FLOOR_COUNT,
  REACTION_FLOOR_FRAMES,
  SHORT_HOLD_FRAMES,
} from "./signals.js";
import { BOT_SCORE, FLAG_WEIGHTS, REVIEW_SCORE } from "./verdict.js";

export interface Reason {
  /** The flag's code, kept beside the sentence so the two can be matched up. */
  flag: string;
  /** What the flag adds to the score: 2 strong, 1 weak, 0 not counted. */
  weight: number;
  text: string;
}

export interface Explanation {
  /** One line on how the reasons add up to the verdict. */
  summary: string;
  reasons: Reason[];
}

const ms = (frames: number): number => Math.round((frames * 1000) / TICK_HZ);
const seconds = (frames: number): string => `${Math.round(frames / TICK_HZ)} seconds`;
const percent = (share: number): string => `${Math.round(share * 100)}%`;
const plural = (count: number, one: string, many = `${one}s`): string =>
  `${count} ${count === 1 ? one : many}`;

/** Why a run was refused outright, separate from the bot signals. */
const REJECTIONS: Readonly<Record<string, string>> = {
  SCORE_MISMATCH:
    "The height or time the game reported did not match the verifier's own replay of the climb, so the run was refused. A modified game, or a bug, does this.",
};

const sentence = (
  flag: string,
  signals: Readonly<Record<string, number>>,
): string => {
  const n = (key: string): number | undefined =>
    typeof signals[key] === "number" ? signals[key] : undefined;

  switch (flag) {
    case "REACTION_FLOOR": {
      const count = n("fastReactions");
      return (
        `Changed direction within ${ms(REACTION_FLOOR_FRAMES)} ms of a new platform appearing ` +
        `${count === undefined ? `${REACTION_FLOOR_COUNT} or more times` : plural(count, "time")}. ` +
        `That is about as fast as a person can react to something they have only just seen, ` +
        `so doing it again and again is hard to do by hand.`
      );
    }
    case "FIRE_REACTION": {
      const hits = n("fireReactions");
      const seen = n("enemiesSeen");
      const share =
        hits !== undefined && seen !== undefined && seen > 0 ? ` (${percent(hits / seen)})` : "";
      return (
        `Fired within ${ms(FIRE_REACTION_FRAMES)} ms of an enemy appearing` +
        (hits !== undefined && seen !== undefined
          ? ` for ${hits} of the ${plural(seen, "enemy", "enemies")} it saw${share}. `
          : ` for most of the enemies it saw. `) +
        `A player firing often catches about a third that fast by luck. ` +
        `More than ${percent(FIRE_REACTION_SHARE)} looks like something reacting on purpose.`
      );
    }
    case "DWELL_QUANTISED": {
      const holds = n("holds");
      const distinct = n("distinctHoldLengths");
      return (
        (holds !== undefined && distinct !== undefined
          ? `Its ${holds} steering presses came in only ${plural(distinct, "different length")}. `
          : `Its steering presses came in only a handful of different lengths. `) +
        `A person's presses vary all the time. A program holding a key for a set count repeats the same few lengths.`
      );
    }
    case "DWELL_UNIFORM": {
      const cv = n("holdCv");
      return (
        `Its steering presses were all nearly the same length` +
        (cv === undefined ? "" : `, varying by only about ${percent(cv)}`) +
        `. People are usually less even than that, though a focused player can be this steady on a short run.`
      );
    }
    case "NO_CORRECTION": {
      const holds = n("holds");
      return (
        `It never made a quick correcting tap: none of its ` +
        (holds === undefined ? "" : `${holds} `) +
        `steering presses was shorter than ${ms(SHORT_HOLD_FRAMES)} ms. ` +
        `Most people nudge back and forth as they line up a jump, but a lucky run can do without.`
      );
    }
    case "PERFECT_LANDING": {
      const offset = n("meanLandingOffsetPx");
      const landings = n("landings");
      return (
        `It landed ` +
        (offset === undefined ? `under ${PERFECT_LANDING_PX} px` : `${offset.toFixed(1)} px`) +
        ` from the middle of the platform on average` +
        (landings === undefined ? "" : `, over ${plural(landings, "landing")}`) +
        `. That is unusually precise, though a good player does land near the middle.`
      );
    }
    case "NO_DEAD_TIME": {
      const frames = n("frames");
      const neutral = n("neutralFraction");
      return (
        `It was steering almost the whole time` +
        (frames === undefined ? ` over a run of more than ${seconds(LONG_RUN_FRAMES)}` : ` over ${seconds(frames)}`) +
        `, letting go for only ` +
        (neutral === undefined ? `under ${percent(DEAD_TIME_FRACTION)}` : percent(neutral)) +
        ` of it. People usually pause now and then, but some do steer constantly.`
      );
    }
    case "PACE_MISMATCH": {
      const lead = n("paceLeadChunks");
      const slack = n("paceSlackMs");
      const early = slack !== undefined && slack < -PACE_TOLERANCE_MS;
      return (
        `The game asked for parts of the climb ` +
        (early
          ? `about ${(Math.abs(slack) / 1000).toFixed(1)} seconds before it could have reached them`
          : lead !== undefined && lead > 0
            ? `${plural(lead, "section")} ahead of where it actually got to`
            : `ahead of where it actually was`) +
        `. That can mean something is reading the course in advance, but a bad network causes it too.`
      );
    }
    case "TAPE_REWRITE":
      return (
        "Its recording of the climb was changed partway through, after the server had already seen the start of it. " +
        "A game that crashed and picked the run back up does the same thing."
      );
    default:
      return `${flag}: a signal with no explanation written yet. It does not count towards the verdict.`;
  }
};

/**
 * The run's reasons, strongest first, and a line on how they add up.
 *
 * Takes the stored flags and signals rather than the run, so that it can be
 * tested on its own and so that it reads only what the verdict read.
 */
export const explainRun = (run: {
  readonly flags: readonly string[];
  readonly signals: Readonly<Record<string, number>>;
  readonly verdict: string;
  readonly verdictScore: number;
  readonly rejection: string | null;
}): Explanation => {
  const reasons = run.flags
    .map((flag, at) => ({ flag, at, weight: FLAG_WEIGHTS[flag] ?? 0, text: sentence(flag, run.signals) }))
    .sort((a, b) => b.weight - a.weight || a.at - b.at)
    .map(({ flag, weight, text }) => ({ flag, weight, text }));

  if (run.rejection !== null) {
    reasons.unshift({
      flag: run.rejection,
      weight: 0,
      text: REJECTIONS[run.rejection] ?? `The run was refused (${run.rejection}).`,
    });
  }

  const scored = reasons.filter((reason) => reason.weight > 0);
  let summary: string;
  if (run.verdict === "") {
    summary = "This run was never judged.";
  } else if (scored.length === 0) {
    summary = "Nothing unusual was found in how this run was played.";
  } else {
    const strong = scored.filter((reason) => reason.weight >= 2).length;
    const weak = scored.length - strong;
    const parts = [
      strong > 0 ? plural(strong, "strong sign") : "",
      weak > 0 ? plural(weak, "weaker sign") : "",
    ].filter((part) => part !== "");
    const outcome =
      run.verdict === "bot"
        ? `${BOT_SCORE} or more marks a run as a bot`
        : run.verdict === "review"
          ? `${REVIEW_SCORE} or more puts a run up for review, and ${BOT_SCORE} marks it as a bot`
          : `it takes ${REVIEW_SCORE} to put a run up for review`;
    summary =
      `${parts.join(" and ")}, scoring ${run.verdictScore}: strong signs count 2 and weaker ones 1, ` +
      `and ${outcome}.` +
      (run.verdict === "clean" ? "" : " No single sign proves anything, so watch the replay before you decide.");
    summary = summary.charAt(0).toUpperCase() + summary.slice(1);
  }
  return { summary, reasons };
};
