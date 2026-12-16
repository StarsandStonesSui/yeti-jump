import { createHash } from "node:crypto";
import { type ChunkSource, PLATFORM_W, PLAYER_HALF_W, runTape } from "@cosmic-jump/core";
import { describe, expect, it } from "vitest";
import { ServerColumn } from "../src/column.js";
import { analyse } from "../src/signals.js";
import { autoTape } from "../../core/test/helpers.js";
import { CLEAR_BANDS, FIRE_BANDS, deliveredSource, enemyArrivals, wobble } from "./helpers.js";

/**
 * One fixed column, as a client would be handed it. The signals are about the
 * shape of the input, not about which column it was played on, but they need a
 * column to be played against and it has to be the same one every run.
 */
const source: ChunkSource = deliveredSource(
  new ServerColumn(new Uint8Array(createHash("sha256").update("signals").digest())),
);

/** Holds of exactly `hold` frames, alternating, with no neutral time at all. */
const metronome = (frames: number, hold: number): Int8Array => {
  const steer = new Int8Array(frames);
  for (let i = 0; i < frames; i += 1) steer[i] = Math.floor(i / hold) % 2 === 0 ? -1 : 1;
  return steer;
};

/** Long holds broken up by the short corrections a human constantly makes. */
const humanish = (frames: number): Int8Array => {
  const steer = new Int8Array(frames);
  let i = 0;
  let direction = -1;
  let step = 0;
  while (i < frames) {
    const length = step % 3 === 2 ? 2 + (step % 3) : 14 + ((step * 7) % 23);
    for (let k = 0; k < length && i < frames; k += 1, i += 1) steer[i] = direction;
    const gap = step % 4 === 0 ? 5 + (step % 6) : 0;
    for (let k = 0; k < gap && i < frames; k += 1, i += 1) steer[i] = 0;
    direction = direction === -1 ? 1 : -1;
    step += 1;
  }
  return steer;
};

const truncate = (steer: Int8Array): Int8Array => steer.slice(0, runTape(source, steer).frames);

/**
 * The firing signal's fixture: one column, two band tables, one tape.
 *
 * `DENSE_BANDS` differs from the shipped table **only** in the enemy rate and
 * the type weights - spacing, jitter and the platform mix are identical - so
 * the same seed produces the same platforms either way. That is what makes
 * this work: the tape is planned by the autopilot on a column with the enemies
 * turned off, so it climbs the full 2,400 frames, and is then replayed against
 * the same platforms with enemies on them.
 *
 * Planning it on the armed column instead gives a tape forty frames long - the
 * autopilot aims at platform centres and an enemy occupies half a platform, so
 * it walks into the first one - and a fire-reaction test needs five enemies to
 * have arrived.
 *
 * Squids only, because at two hit points Ninja Stars can actually clear them,
 * so a climber holding fire survives to meet eighteen of them.
 */
const fireSeed = new Uint8Array(createHash("sha256").update("fire-signals").digest());

const armedSource: ChunkSource = deliveredSource(
  new ServerColumn(fireSeed, { bands: FIRE_BANDS }),
);
const clearSource: ChunkSource = deliveredSource(
  new ServerColumn(fireSeed, { bands: CLEAR_BANDS }),
);

const arrivalsOn = (steer: Int8Array, factionId: number): number[] =>
  enemyArrivals(armedSource, steer, factionId);

describe("plausibility signals", () => {
  it("notices metronomic input", () => {
    // A 7-frame rhythm jitters in place over the start platform, so the run
    // survives the whole tape whatever the tuning. The length is a whole number
    // of holds: a hold cut short by the end of the tape would read as a
    // correction and defeat the point of the fixture.
    const steer = truncate(metronome(7 * 420, 7));
    expect(steer.length).toBe(7 * 420);
    const { signals, flags } = analyse(source, steer);
    expect(signals.holdCv).toBeLessThan(0.15);
    expect(signals.shortHolds).toBe(0);
    expect(flags).toContain("DWELL_UNIFORM");
    expect(flags).toContain("NO_CORRECTION");
    expect(flags).toContain("DWELL_QUANTISED");
  });

  it("leaves varied human-shaped input alone", () => {
    const { signals, flags } = analyse(source, truncate(humanish(3000)));
    expect(signals.shortHolds).toBeGreaterThan(0);
    expect(flags).not.toContain("NO_CORRECTION");
    expect(flags).not.toContain("DWELL_UNIFORM");
  });

  it("only flags absent dead time on a long run", () => {
    const short = analyse(source, truncate(metronome(200, 20)));
    expect(short.signals.frames).toBeLessThan(1800);
    expect(short.flags).not.toContain("NO_DEAD_TIME");
  });

  it("measures landings against the platform centre", () => {
    const { signals } = analyse(source, truncate(wobble(1200)));
    expect(signals.landings).toBeGreaterThan(0);
    // A landing requires overlap, so it can never be further out than this.
    expect(signals.meanLandingOffsetPx).toBeLessThanOrEqual(PLATFORM_W / 2 + PLAYER_HALF_W);
  });

  it("keeps its counters internally consistent", () => {
    const { signals } = analyse(source, truncate(humanish(2400)));
    expect(signals.fastReactions).toBeLessThanOrEqual(signals.directionChanges);
    expect(signals.neutralFraction).toBeGreaterThanOrEqual(0);
    expect(signals.neutralFraction).toBeLessThanOrEqual(1);
    expect(Number.isInteger(signals.holds)).toBe(true);
    expect(signals.distinctHoldLengths).toBeLessThanOrEqual(signals.holds);
  });

  it("says nothing about an empty tape", () => {
    const { signals, flags } = analyse(source, new Int8Array(0));
    expect(flags).toEqual([]);
    expect(signals.holds).toBe(0);
    expect(signals.meanLandingOffsetPx).toBe(0);
  });
});

describe("FIRE_REACTION", () => {
  const FACTION = 1; // Ninja Stars: the shortest cooldown, so the most presses
  /**
   * An autopilot climb on the clear column, not a wobble.
   *
   * Enemies enter the view as the camera rises, and the wobble tape the other
   * signals use jitters in place over the first platform - so the camera never
   * moves, nothing comes into view, and a fire-reaction test played on it
   * would see no enemies and pass by having nothing to measure.
   */
  const steer = autoTape(clearSource, 2400);

  it("trips on a bot that presses fire the instant an enemy appears", () => {
    // The shape it is built to catch: fire pressed on the frame an enemy's
    // row crosses into view, every time, which is reaction with no reacting.
    const arrivals = arrivalsOn(steer, FACTION);
    expect(arrivals.length, "the fixture column should show several enemies").toBeGreaterThan(6);

    // The bot holds fire - it has to, or it dies at the first squid and there
    // is nothing left to react to - and lets go for a single frame before each
    // arrival so that the next frame is a genuine 0-to-1 press, landing exactly
    // when the enemy appears.
    const fire = new Int8Array(steer.length).fill(1);
    for (const frame of arrivals) {
      if (frame - 1 >= 0 && frame - 1 < fire.length) fire[frame - 1] = 0;
    }

    const { signals, flags } = analyse(armedSource, steer, fire, FACTION);
    expect(signals.enemiesSeen).toBeGreaterThan(6);
    expect(signals.firePresses).toBeGreaterThan(4);
    expect(signals.fireReactions).toBeGreaterThanOrEqual(5);
    expect(flags).toContain("FIRE_REACTION");
  });

  it("leaves a player who simply holds fire alone, however many enemies arrive", () => {
    // The most common human pattern, and the one a naive version of this
    // signal would punish: hold the button down and let the cooldown decide.
    // A held button is not a press, so the count stays at one.
    const fire = new Int8Array(steer.length).fill(1);
    const { signals, flags } = analyse(armedSource, steer, fire, FACTION);
    expect(signals.enemiesSeen).toBeGreaterThan(6);
    expect(signals.firePresses).toBe(1);
    expect(signals.fireReactions).toBeLessThan(2);
    expect(flags).not.toContain("FIRE_REACTION");
  });

  it("leaves a frequent presser alone, which a bare count would not have", () => {
    // **The case that made the share rule necessary.** This presses fire on a
    // rhythm of its own - every twenty-three frames, unrelated to the column -
    // and keeps it held the rest of the time so the climber survives. About a
    // third of those presses land inside an eight-frame window by coincidence,
    // which on this fixture is enough reactions to have tripped a bare count
    // of five.
    const fire = new Int8Array(steer.length).fill(1);
    for (let i = 0; i < fire.length; i += 23) fire[i] = 0;
    const { signals, flags } = analyse(armedSource, steer, fire, FACTION);
    expect(signals.firePresses).toBeGreaterThan(20);
    expect(signals.fireReactions, "coincidence happens, and is not enough").toBeLessThan(
      signals.enemiesSeen * 0.6,
    );
    expect(flags).not.toContain("FIRE_REACTION");
  });

  it("says nothing about a run that never fired", () => {
    const { signals, flags } = analyse(armedSource, steer, new Int8Array(steer.length), FACTION);
    expect(signals.firePresses).toBe(0);
    expect(signals.fireReactions).toBe(0);
    expect(flags).not.toContain("FIRE_REACTION");
  });

  it("reports the count beside the flag, so a threshold can be re-set later", () => {
    // Every number behind every flag is stored, because none of these
    // thresholds has been set against real play yet (spec 6.2). A flag with no
    // measurement behind it cannot be re-tuned, only argued about.
    const arrivals = arrivalsOn(steer, FACTION);
    const fire = new Int8Array(steer.length).fill(1);
    for (const frame of arrivals) if (frame - 1 >= 0) fire[frame - 1] = 0;
    const { signals, flags } = analyse(armedSource, steer, fire, FACTION);
    expect(flags).toContain("FIRE_REACTION");
    expect(signals.fireReactions).toBeGreaterThanOrEqual(5);
    expect(signals.enemiesSeen).toBeGreaterThanOrEqual(signals.fireReactions);
    expect(signals.firePresses).toBeGreaterThanOrEqual(signals.fireReactions);
  });

  it("keeps its counters consistent", () => {
    const fire = new Int8Array(steer.length);
    for (let i = 0; i < fire.length; i += 1) fire[i] = Math.floor(i / 17) % 2 === 0 ? 1 : 0;
    const { signals } = analyse(armedSource, steer, fire, FACTION);
    expect(signals.fireReactions).toBeLessThanOrEqual(signals.firePresses);
    // At most one reaction per enemy, which is what makes the share meaningful.
    expect(signals.fireReactions).toBeLessThanOrEqual(signals.enemiesSeen);
    expect(Number.isInteger(signals.firePresses)).toBe(true);
    expect(Number.isInteger(signals.enemiesSeen)).toBe(true);
  });
});
