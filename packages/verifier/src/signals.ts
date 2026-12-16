/**
 * Plausibility signals (spec 6.2).
 *
 * Computed and stored, never enforced. Phase 1 measures the problem so that
 * thresholds can later be set against real data. Every threshold below is a
 * provisional starting point and none of them gates anything.
 *
 * All signals are drawn from press and release timing, because the steering
 * values themselves carry no information once input is binary. Binary input is
 * HARDER to fingerprint than analogue steering would have been: a tilt signal
 * carries human noise on every frame, a keypress carries only two timestamps.
 */
import {
  type ChunkSource,
  Column,
  PLATFORM_W,
  PLAYER_HALF_H_FX,
  SCALE,
  WORLD_W_FX,
  absoluteY,
  createState,
  step,
} from "@cosmic-jump/core";

/** A direction change this soon after a platform appears beats human reaction latency. */
export const REACTION_FLOOR_FRAMES = 8;
export const REACTION_FLOOR_COUNT = 5;
/**
 * The firing equivalent of `REACTION_FLOOR` (Phase 3B).
 *
 * An enemy enters the view from the top as the camera rises. A player sees it,
 * decides, and presses fire: eight frames is 133 ms, which is at the floor of
 * human visual reaction and well under it once a decision is involved.
 *
 * Three things keep this honest, and the third was added after measuring it.
 *
 * Only a **press** counts, not a held button, so a player who holds fire down
 * continuously - the commonest human pattern - never trips this however many
 * enemies arrive. The window starts when the enemy's row crosses into view,
 * which under progressive reveal is about when the client first learns the row
 * exists, so what is measured is reaction rather than foreknowledge. And at
 * most **one reaction is counted per enemy**, so a burst of presses cannot
 * inflate the count past the number of enemies there were to react to.
 *
 * **The count alone was not enough, and that is a measurement rather than a
 * guess.** A player pressing fire every twenty frames or so has about a third
 * of their presses land inside an eight-frame window by pure coincidence - on
 * a fixture column with eighteen enemies, six accidental "reactions", which
 * would have tripped a bare count of five. So the flag also requires the
 * reactions to be a **share** of the enemies seen: a program reacting
 * deliberately hits nearly all of them, where coincidence hits about a third.
 */
export const FIRE_REACTION_FRAMES = 8;
export const FIRE_REACTION_COUNT = 5;
export const FIRE_REACTION_SHARE = 0.6;
export const SHORT_HOLD_FRAMES = 6;
export const DWELL_UNIFORM_CV = 0.15;
export const PERFECT_LANDING_PX = 8;
export const QUANTISED_RATIO = 0.25;
export const LONG_RUN_FRAMES = 1800;
export const DEAD_TIME_FRACTION = 0.02;

export interface Signals {
  frames: number;
  holds: number;
  meanHoldFrames: number;
  holdCv: number;
  shortHolds: number;
  distinctHoldLengths: number;
  neutralFraction: number;
  directionChanges: number;
  fastReactions: number;
  landings: number;
  meanLandingOffsetPx: number;
  /** Phase 3B. Times fire was pressed, as distinct from frames it was held. */
  firePresses: number;
  /** Of those, how many began within FIRE_REACTION_FRAMES of an enemy appearing. */
  fireReactions: number;
  /** Enemies that came into view at all, so the two counts can be read together. */
  enemiesSeen: number;
}

/**
 * One moment a signal was observed, with the frame it happened on
 * (amendment 8.6.5).
 *
 * **Recorded for the admin replay viewer and for nothing else.** The signals
 * above are aggregates - five fast reactions, a mean landing offset - and an
 * aggregate cannot be marked on a timeline. The owner judging a run has to see
 * *when*: five fast reactions spread over a minute is a person having a good
 * day, and five in two seconds is not.
 *
 * Every moment is recorded whether or not its flag ends up firing, because the
 * threshold is read afterwards and because a run with four fast reactions - one
 * short of the flag - is exactly the run worth looking at while the thresholds
 * are still being checked against real people (§8.6.8).
 *
 * Only the three per-moment signals are here. `DWELL_UNIFORM`,
 * `NO_CORRECTION`, `DWELL_QUANTISED` and `NO_DEAD_TIME` are properties of a
 * whole run and have no moment to mark; the viewer shows those as a run-wide
 * note rather than inventing a position for them.
 */
export interface SignalMoment {
  /** The flag this moment counts towards. */
  flag: string;
  frame: number;
}

export interface Analysis {
  signals: Signals;
  flags: string[];
  /** When the per-moment signals happened. Display only (amendment 8.6.5). */
  moments: SignalMoment[];
}

const HALF_WORLD_FX = WORLD_W_FX / 2;
const HALF_PLATFORM_FX = (PLATFORM_W / 2) * SCALE;

const cylinderDistance = (from: number, to: number): number => {
  let delta = to - from;
  if (delta > HALF_WORLD_FX) delta -= WORLD_W_FX;
  else if (delta < -HALF_WORLD_FX) delta += WORLD_W_FX;
  return Math.abs(delta);
};

/** Runs of a single held direction. Neutral stretches are not holds. */
const holdLengths = (steer: Int8Array): number[] => {
  const holds: number[] = [];
  let index = 0;
  while (index < steer.length) {
    const direction = steer[index] as number;
    let length = 1;
    while (index + length < steer.length && steer[index + length] === direction) length += 1;
    if (direction !== 0) holds.push(length);
    index += length;
  }
  return holds;
};

/**
 * `fire` and `factionId` are not optional in spirit, only in signature: the
 * analysis replays the run, and a replay that fired nothing is a **different
 * run** - enemies that the climber shot would survive it, and the climb would
 * end somewhere else, so every landing and reaction measured afterwards would
 * be measured on a climb that never happened. They default to no weapon
 * because that is what a v1 tape is, not because it is a safe fallback.
 */
export const analyse = (
  source: ChunkSource,
  steer: Int8Array,
  fire?: Int8Array,
  factionId = 0,
  /** The climb (amendment 5), so the signals are read off the run that happened. */
  mode = 0,
): Analysis => {
  const column = new Column(source);
  const state = createState(column, factionId, mode);

  // Rows enter the view from the top as the camera rises. `entered` walks up
  // the column, and never back down.
  let entered = 0;
  let lastEnterFrame = 0;
  // The last frame a row carrying an enemy came into view, and how many have.
  // Tracked separately from `lastEnterFrame`: a player reacting to a platform
  // and a player reacting to an enemy are different claims, and a column where
  // most rows are empty would otherwise let any platform start the fire window.
  let lastEnemyFrame = Number.NEGATIVE_INFINITY;
  let lastEnemyReacted = true;
  let enemiesSeen = 0;
  const markEntered = (): void => {
    const cameraPx = absoluteY(state, state.cameraY) / SCALE;
    while (entered <= column.topIndex && column.rowAt(entered).y >= cameraPx) {
      if (column.rowAt(entered).enemy !== null) {
        lastEnemyFrame = state.frame;
        lastEnemyReacted = false;
        enemiesSeen += 1;
      }
      entered += 1;
    }
  };
  const enteredBefore = (): number => entered;
  markEntered();

  let previousDirection = 0;
  let directionChanges = 0;
  let fastReactions = 0;
  let landings = 0;
  let landingOffsetTotal = 0;
  let neutralFrames = 0;
  let previousFire = 0;
  let firePresses = 0;
  let fireReactions = 0;
  /** When each per-moment signal happened, for the replay viewer (§8.6.5). */
  const moments: SignalMoment[] = [];

  for (let frame = 0; frame < steer.length && state.outcome === "climbing"; frame += 1) {
    const direction = steer[frame] as number;
    if (direction === 0) neutralFrames += 1;
    if (direction !== 0 && previousDirection !== 0 && direction !== previousDirection) {
      directionChanges += 1;
      if (frame - lastEnterFrame < REACTION_FLOOR_FRAMES) {
        fastReactions += 1;
        moments.push({ flag: "REACTION_FLOOR", frame });
      }
    }
    previousDirection = direction;

    // A press, not a hold: the 0-to-1 edge. A player who keeps fire held is
    // never pressing, so they can never trip this however many enemies come
    // into view - which is the behaviour a human with a weapon usually has.
    const held = (fire?.[frame] ?? 0) as number;
    if (held !== 0 && previousFire === 0) {
      firePresses += 1;
      // One reaction per enemy at most: a burst of presses after one arrival
      // is one reaction, not five, or the count would measure the press rate
      // rather than the reacting.
      if (!lastEnemyReacted && frame - lastEnemyFrame < FIRE_REACTION_FRAMES) {
        fireReactions += 1;
        moments.push({ flag: "FIRE_REACTION", frame });
        lastEnemyReacted = true;
      }
    }
    previousFire = held;

    const fallingBefore = state.vy > 0;
    // A false return means a chunk is missing, which cannot happen on a source
    // the verifier built: it would be a bug here, not a property of the run.
    if (!step(state, direction, held, column)) break;

    if (fallingBefore && state.vy < 0) {
      // A landing snaps y to exactly the platform top, so the row is findable.
      const topPx = (absoluteY(state, state.y) + PLAYER_HALF_H_FX) / SCALE;
      for (let index = state.nextRow; index <= column.topIndex; index += 1) {
        const row = column.rowAt(index);
        if (row.y !== topPx) continue;
        const centre = column.platformX(row, state.frame - 1) * SCALE + HALF_PLATFORM_FX;
        const offset = cylinderDistance(state.x, centre) / SCALE;
        landingOffsetTotal += offset;
        landings += 1;
        // The flag is about the MEAN offset over the run; a moment is one
        // landing that was itself dead centre, which is what the owner can
        // see happening on the timeline.
        if (offset < PERFECT_LANDING_PX) moments.push({ flag: "PERFECT_LANDING", frame });
        break;
      }
    }

    const before = enteredBefore();
    markEntered();
    if (entered !== before) lastEnterFrame = frame;
  }

  const holds = holdLengths(steer);
  const total = holds.reduce((sum, value) => sum + value, 0);
  const mean = holds.length === 0 ? 0 : total / holds.length;
  const variance =
    holds.length === 0
      ? 0
      : holds.reduce((sum, value) => sum + (value - mean) * (value - mean), 0) / holds.length;
  const cv = mean === 0 ? 0 : Math.sqrt(variance) / mean;

  const signals: Signals = {
    frames: steer.length,
    holds: holds.length,
    meanHoldFrames: mean,
    holdCv: cv,
    shortHolds: holds.filter((value) => value < SHORT_HOLD_FRAMES).length,
    distinctHoldLengths: new Set(holds).size,
    neutralFraction: steer.length === 0 ? 0 : neutralFrames / steer.length,
    directionChanges,
    fastReactions,
    landings,
    meanLandingOffsetPx: landings === 0 ? 0 : landingOffsetTotal / landings,
    firePresses,
    fireReactions,
    enemiesSeen,
  };

  const flags: string[] = [];
  if (signals.holds >= 8 && signals.holdCv < DWELL_UNIFORM_CV) flags.push("DWELL_UNIFORM");
  if (signals.holds >= 10 && signals.shortHolds === 0) flags.push("NO_CORRECTION");
  if (signals.fastReactions >= REACTION_FLOOR_COUNT) flags.push("REACTION_FLOOR");
  if (signals.landings >= 5 && signals.meanLandingOffsetPx < PERFECT_LANDING_PX) {
    flags.push("PERFECT_LANDING");
  }
  if (signals.holds >= 12 && signals.distinctHoldLengths / signals.holds <= QUANTISED_RATIO) {
    flags.push("DWELL_QUANTISED");
  }
  if (signals.frames >= LONG_RUN_FRAMES && signals.neutralFraction < DEAD_TIME_FRACTION) {
    flags.push("NO_DEAD_TIME");
  }
  // Recorded, not enforced, like every other signal here (spec 6.2). Both
  // conditions are needed: see FIRE_REACTION_SHARE.
  if (
    signals.fireReactions >= FIRE_REACTION_COUNT &&
    signals.fireReactions >= signals.enemiesSeen * FIRE_REACTION_SHARE
  ) {
    flags.push("FIRE_REACTION");
  }

  return { signals, flags, moments };
};
