import { describe, expect, it } from "vitest";
const MAX_SPACING_LOCAL = 114;
/** The band table lives outside core now; tests resolve it themselves. */
const bandAtTest = (index: number) => BANDS[Math.max(0, Math.min(BANDS.length - 1, index))]!;
import {
  TEST_BAND_COUNT as BAND_COUNT,
  TEST_BANDS as BANDS,
  TEST_SUMMIT_Y as SUMMIT_Y,
  testSource,
} from "./source.js";

import {
  DRAWS_PER_ROW,
  ROWS_PER_CHUNK,
  STREAM_COUNT,
  STREAM_ENEMIES,
  STREAM_POWERUPS,
} from "../src/chunks.js";
import { Column, PlatformType, type Row, isHalfStep, isRung } from "../src/column.js";
import {
  BAND_PX,
  MAX_RISE_FX,
  PLATFORM_W,
  WORLD_W,
  bandIndexForY,
} from "../src/constants.js";
import { SCALE } from "../src/fixed.js";
import { seedOf } from "./helpers.js";

/** Generates a whole column, summit included. */
const fullColumn = (seed: string): Column => {
  const column = new Column(testSource(seed));
  let guard = 0;
  while (!column.complete && guard < 5000) {
    column.ensureRow(column.topIndex + 1);
    guard += 1;
  }
  expect(column.complete).toBe(true);
  return column;
};

describe("bands", () => {
  it("puts a row on a boundary in the band above, from both sides", () => {
    for (let boundary = 0; boundary <= BAND_COUNT; boundary += 1) {
      const y = -(boundary * BAND_PX);
      expect(bandIndexForY(y)).toBe(boundary);
      if (boundary > 0) {
        // One pixel below the boundary is still the band underneath.
        expect(bandIndexForY(y + 1)).toBe(boundary - 1);
      }
    }
  });

  /**
   * Core clamps at the bottom only. It no longer knows how many bands there are
   * - that count is secret and lives in @cosmic-jump/bands - so it cannot clamp at
   * the top, and whoever holds a table resolves the index against it.
   */
  it("clamps at zero and counts upward without a ceiling", () => {
    expect(bandIndexForY(1)).toBe(0);
    expect(bandIndexForY(0)).toBe(0);
    expect(bandIndexForY(-1)).toBe(0);
    expect(bandIndexForY(-BAND_PX)).toBe(1);
    expect(bandIndexForY(SUMMIT_Y)).toBe(BAND_COUNT);
    expect(bandIndexForY(SUMMIT_Y - 10000)).toBe(BAND_COUNT + 2);
  });

  it("has ten bands whose weights each sum to 100", () => {
    expect(BANDS).toHaveLength(BAND_COUNT);
    for (const entry of BANDS) expect(entry.cumulative[3]).toBe(100);
  });

  it("keeps the worst spacing inside three quarters of the maximum rise", () => {
    expect(MAX_SPACING_LOCAL).toBe(114);
    expect(MAX_SPACING_LOCAL * SCALE * 100).toBeLessThanOrEqual(MAX_RISE_FX * 75);
  });
});

describe("column generation", () => {
  /**
   * Alignment is a per-chunk property under amendment 4: every chunk reseeds
   * every stream, so a stream's position depends only on how far into the chunk
   * a row is. What must hold is that the position is exactly the row's offset
   * within its chunk times the stream's fixed draw count, for every stream.
   */
  it("consumes exactly its fixed outputs per row, in every stream, in every chunk", () => {
    const column = new Column(testSource(seedOf("alignment")));
    for (let i = 0; i < 1000 && !column.complete; i += 1) {
      column.ensureRow(i);
      const within = i % ROWS_PER_CHUNK;
      expect(column.currentChunk).toBe(Math.floor(i / ROWS_PER_CHUNK));
      for (let stream = 0; stream < STREAM_COUNT; stream += 1) {
        expect(column.streamDraws(stream), `stream ${stream} at row ${i}`).toBe(
          (DRAWS_PER_ROW[stream] as number) * (within + 1),
        );
      }
    }
  });

  it("draws from the enemy and power-up streams even though nothing reads them yet", () => {
    // This is the whole reason they are drawn: Phase 3 must not be able to move
    // a single platform of a seed that already exists.
    const column = new Column(testSource(seedOf("reserved")));
    column.ensureRow(ROWS_PER_CHUNK - 1);
    expect(column.streamDraws(STREAM_ENEMIES)).toBe(3 * ROWS_PER_CHUNK);
    expect(column.streamDraws(STREAM_POWERUPS)).toBe(2 * ROWS_PER_CHUNK);
  });

  it("produces identical rows in a fresh generator", () => {
    const seed = seedOf("repeatable");
    const a = new Column(testSource(seed));
    const b = new Column(testSource(seed));
    a.ensureRow(999);
    // Generated in a different access pattern, to prove laziness is not a factor.
    for (let i = 0; i <= a.topIndex; i += 1) b.ensureRow(i);
    expect(b.topIndex).toBe(a.topIndex);
    for (let i = 0; i <= a.topIndex; i += 1) expect(b.rowAt(i)).toEqual(a.rowAt(i));
  });

  it("keeps every row reachable from the one below, in every band", () => {
    const bandsSeen = new Set<number>();
    for (let s = 0; s < 200; s += 1) {
      const column = fullColumn(seedOf(`reach-${s}`));
      for (let i = 1; i <= column.topIndex; i += 1) {
        const previous = column.rowAt(i - 1);
        const spacing = previous.y - column.rowAt(i).y;
        bandsSeen.add(bandIndexForY(previous.y));

        // Strictly ascending, and never further than one bounce, whichever
        // rows these are: rungs, half-steps, or one of each.
        expect(spacing).toBeGreaterThan(0);
        expect(spacing).toBeLessThanOrEqual(MAX_SPACING_LOCAL);
      }
    }
    // The thin air at the top is specifically covered.
    expect(bandsSeen.has(8)).toBe(true);
    expect(bandsSeen.has(9)).toBe(true);
  });

  /**
   * The rule that matters most in this file. A breakable or vanishing row is
   * gone for the rest of the run once it is touched, so if the climb ever
   * depended on one, destroying it would end the run with no mistake made and
   * no way back. It does not: the rows that cannot be destroyed form a ladder
   * of their own, at the spacing the band asks for.
   */
  it("leaves a climbable ladder even with every half-step gone", () => {
    for (let s = 0; s < 200; s += 1) {
      const column = fullColumn(seedOf(`ladder-${s}`));

      let previous: Row | null = null;
      for (let i = 0; i <= column.topIndex; i += 1) {
        const row = column.rowAt(i);
        // The ladder is the rungs. Phase 3D added two half-step types that
        // survive being touched, so "not breakable or vanishing" is no
        // longer the same question.
        if (isHalfStep(row.type)) continue;

        if (previous !== null) {
          const spacing = previous.y - row.y;
          const from = bandAtTest(bandIndexForY(previous.y));
          expect(spacing).toBeGreaterThan(0);
          expect(spacing).toBeLessThanOrEqual(MAX_SPACING_LOCAL);
          if (row.type !== PlatformType.SUMMIT) {
            expect(spacing).toBeGreaterThanOrEqual(from.spacing - from.jitter);
            expect(spacing).toBeLessThanOrEqual(from.spacing + from.jitter);
          }
        }
        previous = row;
      }
    }
  });

  it("never puts two half-steps in a row", () => {
    for (let s = 0; s < 200; s += 1) {
      const column = fullColumn(seedOf(`pairs-${s}`));
      let previousHalfStep = false;
      for (let i = 0; i <= column.topIndex; i += 1) {
        const type = column.rowAt(i).type;
        const halfStep = isHalfStep(type);
        expect(halfStep && previousHalfStep).toBe(false);
        previousHalfStep = halfStep;
      }
    }
  });

  it("offers half-steps below the rung they sit under", () => {
    let seen = 0;
    for (let s = 0; s < 60; s += 1) {
      const column = fullColumn(seedOf(`halfstep-${s}`));
      for (let i = 1; i < column.topIndex; i += 1) {
        const row = column.rowAt(i);
        if (isRung(row.type)) continue;
        seen += 1;

        // Below the rung above it, and above the rung below it: a step off the
        // ladder, never a replacement for one.
        const below = column.rowAt(i - 1);
        const above = column.rowAt(i + 1);
        expect(row.y).toBeLessThan(below.y);
        expect(row.y).toBeGreaterThan(above.y);

        // Roughly half a step off the anchor, so it is genuinely optional.
        const from = bandAtTest(bandIndexForY(below.y));
        expect(below.y - row.y).toBeLessThanOrEqual((from.spacing + from.jitter) >> 1);
      }
    }
    expect(seen).toBeGreaterThan(200);
  });

  it("keeps platforms inside the world and rows 0-5 plain", () => {
    const column = new Column(testSource(seedOf("layout")));
    column.ensureRow(500);
    expect(column.rowAt(0).y).toBe(0);
    for (let i = 0; i <= 500; i += 1) {
      const row = column.rowAt(i);
      expect(row.x).toBeGreaterThanOrEqual(0);
      expect(row.x).toBeLessThanOrEqual(WORLD_W - PLATFORM_W);
      if (i <= 5) {
        expect(row.type).toBe(PlatformType.STATIC);
        expect(row.spring).toBe(false);
      }
    }
  });

  it("only rolls the platform types its band allows", () => {
    const column = fullColumn(seedOf("weights"));
    for (let i = 6; i <= column.topIndex; i += 1) {
      const row = column.rowAt(i);
      if (row.type === PlatformType.SUMMIT) continue;
      const entry = bandAtTest(bandIndexForY(row.y));
      if (row.type === PlatformType.MOVING) expect(entry.cumulative[1]).toBeGreaterThan(entry.cumulative[0]);
      if (row.type === PlatformType.BREAKABLE) expect(entry.cumulative[2]).toBeGreaterThan(entry.cumulative[1]);
      if (row.type === PlatformType.VANISHING) expect(entry.cumulative[3]).toBeGreaterThan(entry.cumulative[2]);
      if (row.type !== PlatformType.STATIC) expect(row.spring).toBe(false);
    }
  });

  it("swings a moving platform a full range either side of its home position", () => {
    const column = fullColumn(seedOf("moving"));
    const ranges = new Set<number>();
    let seen = 0;
    let checked = 0;

    for (let index = 6; index <= column.topIndex; index += 1) {
      const row = column.rowAt(index);
      if (row.type !== PlatformType.MOVING) continue;
      ranges.add(row.moveRange);
      seen += 1;
      // Sample across the whole climb rather than the first handful, which
      // would all sit in the same band and share one range.
      if (seen % 25 !== 1) continue;
      checked += 1;

      let lowest = Infinity;
      let highest = -Infinity;
      for (let frame = 0; frame < row.movePeriod; frame += 1) {
        const x = column.platformX(row, frame);
        // The world is a cylinder, so measure the offset the short way round.
        let delta = x - row.x;
        if (delta > WORLD_W / 2) delta -= WORLD_W;
        else if (delta < -WORLD_W / 2) delta += WORLD_W;
        lowest = Math.min(lowest, delta);
        highest = Math.max(highest, delta);
        // And the motion is periodic, with no accumulation.
        expect(column.platformX(row, frame + row.movePeriod)).toBe(x);
      }

      expect(lowest).toBe(-row.moveRange);
      expect(highest).toBe(row.moveRange);
      // Symmetric about home: it is a pendulum, not a one-sided slide.
      expect(lowest + highest).toBe(0);
    }

    expect(checked).toBeGreaterThan(5);
    // Different bands really do use different ranges.
    expect(ranges.size).toBeGreaterThan(1);
  });

  it("puts a moving platform in the same place from any starting point", () => {
    const seed = seedOf("moving-pure");
    const a = fullColumn(seed);
    const b = new Column(testSource(seed));

    let index = -1;
    for (let i = 6; i <= a.topIndex; i += 1) {
      if (a.rowAt(i).type === PlatformType.MOVING) {
        index = i;
        break;
      }
    }
    expect(index).toBeGreaterThan(-1);
    b.ensureRow(index);

    // Frame 9000 is knowable without having simulated frames 0 to 8999.
    for (const frame of [0, 1, 97, 9000, 107999]) {
      expect(b.platformX(b.rowAt(index), frame)).toBe(a.platformX(a.rowAt(index), frame));
    }
  });

  it("gives band 1 nothing but plain static ledges", () => {
    const column = fullColumn(seedOf("teaching"));
    for (let i = 0; i <= column.topIndex; i += 1) {
      const row = column.rowAt(i);
      if (bandIndexForY(row.y) !== 0) continue;
      expect(row.type).toBe(PlatformType.STATIC);
    }
  });
});
