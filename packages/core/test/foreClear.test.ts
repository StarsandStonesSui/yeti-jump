/**
 * Amendment 4 v1.6, decision A: no enemy may sit behind a fore column.
 *
 * The framing art covers `FORE_CLEAR` world px at each side of the screen, so
 * an enemy under one is an enemy the player cannot see. This is the test the
 * decision's acceptance criteria ask for, in two halves:
 *
 * 1. **Nothing is behind a column.** Over the same 200 columns the fixtures
 *    use, no placed enemy's body, glove or tentacle reaches into either
 *    column, and none of them wraps across the seam.
 * 2. **The rule was followed, draw for draw.** The enemy stream is replayed
 *    from the documented test key derivation, so the test knows which side
 *    each enemy was *drawn* on. Every enemy is either on that side, or on the
 *    other half of its own platform because the drawn side did not fit - and
 *    every row the stream asked for an enemy on and did not get one is a row
 *    where neither half fits.
 *
 * The second half is what makes the first half meaningful: a placement rule
 * that simply refused to place anything would pass part 1.
 */
import { describe, expect, it } from "vitest";
import {
  CLEAR_RIGHT,
  DRAWS_PER_ROW,
  ENEMY_TYPE_COUNT,
  EnemyType,
  FORCED_STATIC_ROWS,
  FORE_CLEAR,
  PLATFORM_W,
  ROBOT_CYCLE,
  ROBOT_REACH,
  SQUID_CYCLE,
  SQUID_REACH,
  STREAM_ENEMIES,
  WORLD_W,
  bandIndexForY,
  bodyOf,
  enemyLeft,
  enemySpan,
  makeRngFromKey,
  robotReach,
  squidReach,
  ROWS_PER_CHUNK,
  Column,
  PlatformType,
  type Band,
  type Row,
} from "../src/index.js";
import { SNAPSHOT_COLUMNS, SNAPSHOT_ROWS, snapshotSeed } from "./platformSnapshot.js";
import { TEST_BANDS_DENSE, testChunkKey, testSource } from "./source.js";

/**
 * `pickEnemy`, which `column.ts` keeps private. Four lines, copied rather
 * than exported, because the test wants to say what the rule is rather than
 * ask the code what it did.
 */
const pickEnemy = (roll: number, cumulative: readonly number[]): EnemyType | null => {
  for (let type = 0; type < ENEMY_TYPE_COUNT; type += 1) {
    if (roll < (cumulative[type] as number)) return type as EnemyType;
  }
  return null;
};

/** The enemy stream's three draws for every row of a column, by row index. */
const enemyDraws = (seed: string, rows: number): number[][] => {
  const out: number[][] = [];
  const perRow = DRAWS_PER_ROW[STREAM_ENEMIES] as number;
  for (let chunk = 0; chunk * ROWS_PER_CHUNK < rows; chunk += 1) {
    // Every chunk reseeds every stream from its own key (amendment 4.1.5).
    const rng = makeRngFromKey(testChunkKey(seed, chunk, STREAM_ENEMIES));
    for (let i = 0; i < ROWS_PER_CHUNK; i += 1) {
      const taken: number[] = [];
      for (let d = 0; d < perRow; d += 1) taken.push(rng.next());
      out.push(taken);
    }
  }
  return out;
};

const bandOf = (row: Row): Band =>
  TEST_BANDS_DENSE[Math.min(bandIndexForY(row.y), TEST_BANDS_DENSE.length - 1)] as Band;

/** Every row of one snapshot column, with the stream that generated it. */
const walk = (index: number): { rows: Row[]; draws: number[][] } => {
  const seed = snapshotSeed(index);
  const column = new Column(testSource(seed, { bands: TEST_BANDS_DENSE }));
  const rows: Row[] = [];
  for (let row = 0; row < SNAPSHOT_ROWS; row += 1) {
    if (!column.ensureRow(row)) break;
    if (row > column.topIndex) break;
    rows.push(column.rowAt(row));
  }
  return { rows, draws: enemyDraws(seed, rows.length) };
};

describe("the fore columns (v1.6, decision A)", () => {
  it("never lets a body, a glove or a tentacle into either column", () => {
    let enemies = 0;
    for (let index = 0; index < SNAPSHOT_COLUMNS; index += 1) {
      for (const row of walk(index).rows) {
        if (row.enemy === null) continue;
        enemies += 1;
        const span = enemySpan(row.x, row.enemy.type, row.enemy.side);
        // Unwrapped, which is also the no-wrap check: a span inside
        // [FORE_CLEAR, CLEAR_RIGHT] cannot straddle 0 or WORLD_W.
        expect(
          span.left,
          `column ${index} row ${row.index} type ${row.enemy.type} side ${row.enemy.side} x ${row.x}`,
        ).toBeGreaterThanOrEqual(FORE_CLEAR);
        expect(
          span.right,
          `column ${index} row ${row.index} type ${row.enemy.type} side ${row.enemy.side} x ${row.x}`,
        ).toBeLessThanOrEqual(CLEAR_RIGHT);
      }
    }
    // The assertion above is vacuous on an empty column set.
    expect(enemies).toBeGreaterThan(10_000);
  });

  it("measures the glove and the tentacle at their full reach", () => {
    // `enemySpan` takes the reaches as constants. These are what makes that
    // the whole truth: neither hazard ever extends further than the constant
    // at any point in its cycle, so a span that clears the columns clears
    // them on every frame of the climb.
    let widestSquid = 0;
    for (let frame = 0; frame < SQUID_CYCLE * 3; frame += 1) {
      for (let row = 0; row < 7; row += 1) {
        widestSquid = Math.max(widestSquid, squidReach(row, frame));
      }
    }
    expect(widestSquid).toBe(SQUID_REACH);

    let widestGlove = 0;
    for (let age = 0; age < ROBOT_CYCLE * 2; age += 1) {
      widestGlove = Math.max(widestGlove, robotReach(age));
    }
    expect(widestGlove).toBe(ROBOT_REACH);
  });

  it("moves an enemy to the other half of its own platform, or drops it", () => {
    let placed = 0;
    let onTheDrawnSide = 0;
    let moved = 0;
    let dropped = 0;

    for (let index = 0; index < SNAPSHOT_COLUMNS; index += 1) {
      const { rows, draws } = walk(index);
      for (const row of rows) {
        const rolls = draws[row.index] as number[];
        const band = bandOf(row);
        const eligible =
          row.index > FORCED_STATIC_ROWS && row.type === PlatformType.STATIC && row.angled === 0;
        const wanted =
          eligible && (rolls[0] as number) % 1000 < band.enemyPerMille
            ? pickEnemy((rolls[1] as number) % 100, band.enemyCumulative)
            : null;

        if (wanted === null) {
          expect(row.enemy, `column ${index} row ${row.index}`).toBeNull();
          continue;
        }

        const drawn = ((rolls[2] as number) & 1) as 0 | 1;
        const other = (drawn === 0 ? 1 : 0) as 0 | 1;
        const fits = (side: 0 | 1): boolean => {
          const span = enemySpan(row.x, wanted, side);
          return span.left >= FORE_CLEAR && span.right <= CLEAR_RIGHT;
        };

        if (fits(drawn)) {
          expect(row.enemy, `column ${index} row ${row.index}`).toEqual({
            type: wanted,
            side: drawn,
          });
          placed += 1;
          onTheDrawnSide += 1;
        } else if (fits(other)) {
          // The other half of the SAME platform: same row, same type, same x.
          expect(row.enemy, `column ${index} row ${row.index}`).toEqual({
            type: wanted,
            side: other,
          });
          const body = bodyOf(wanted);
          const left = enemyLeft(row.x, wanted, other);
          // Its inner edge is still on this platform's centre line.
          expect(other === 0 ? left + body.width : left).toBe(row.x + (PLATFORM_W >> 1));
          placed += 1;
          moved += 1;
        } else {
          expect(row.enemy, `column ${index} row ${row.index}`).toBeNull();
          dropped += 1;
        }
      }
    }

    // Coverage: a rule that never moved or never dropped anything would pass
    // the assertions above and mean nothing.
    expect(placed).toBeGreaterThan(10_000);
    expect(onTheDrawnSide).toBeGreaterThan(5_000);
    expect(moved).toBeGreaterThan(1_000);
    expect(dropped).toBeGreaterThan(1_000);
  });

  it("drops only the enemies that have nowhere clear to stand", () => {
    // The arithmetic of the rule, stated independently of the column: for
    // every x a platform can have and every type, which sides are clear.
    // A Pug fits somewhere across most of the world; a Squid and a Robot,
    // which reach 62 px and 28 px either side of a body, lose both halves
    // near each edge - and that is the whole of why rows lose their enemy.
    const reach: Record<number, number> = {};
    for (let type = 0; type < ENEMY_TYPE_COUNT; type += 1) {
      let clear = 0;
      for (let x = 0; x <= WORLD_W - PLATFORM_W; x += 1) {
        const left = enemySpan(x, type as EnemyType, 0);
        const right = enemySpan(x, type as EnemyType, 1);
        const fitsLeft = left.left >= FORE_CLEAR && left.right <= CLEAR_RIGHT;
        const fitsRight = right.left >= FORE_CLEAR && right.right <= CLEAR_RIGHT;
        if (fitsLeft || fitsRight) clear += 1;
      }
      reach[type] = clear;
    }
    const span = WORLD_W - PLATFORM_W + 1;
    // Both Pugs keep the most ground, the Squid the least: its tentacle is a
    // whole platform long and only ever reaches one way.
    expect(reach[EnemyType.PUG]).toBe(reach[EnemyType.PUG_HELMET]);
    expect(reach[EnemyType.PUG] as number).toBeGreaterThan(reach[EnemyType.ROBOT] as number);
    expect(reach[EnemyType.ROBOT] as number).toBeGreaterThan(reach[EnemyType.SQUID] as number);
    // And every one of them has somewhere to stand: a type that fitted
    // nowhere would be a type that had silently left the game.
    for (let type = 0; type < ENEMY_TYPE_COUNT; type += 1) {
      expect(reach[type] as number).toBeGreaterThan(span / 2);
    }
  });
});
