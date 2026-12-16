/**
 * Phase 3B ground rule 3: weapons must not move a single enemy.
 *
 * `fixtures/enemies.json` was recorded before a line of 3B was written. This
 * regenerates the same 200 columns and compares them. Weapons are driven by
 * player input, so anything that drew from a PRNG stream when the player
 * fired would shift every row generated afterwards - which is exactly what
 * amendment 4.7.7 forbids and what this test is here to catch.
 *
 * If this fails, something in the weapon path is drawing from a stream, or
 * placement itself has changed.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  type EnemySnapshot,
  SNAPSHOT_COLUMNS,
  SNAPSHOT_VERBATIM,
  snapshotEnemies,
} from "./enemySnapshot.js";

interface Recorded {
  rows: number;
  columns: number;
  snapshot: EnemySnapshot[];
}

const recorded = JSON.parse(
  readFileSync(new URL("../../../fixtures/enemies.json", import.meta.url), "utf8"),
) as Recorded;

describe("enemy placement", () => {
  it("is exactly what it was before weapons existed", () => {
    expect(recorded.columns).toBe(SNAPSHOT_COLUMNS);
    expect(recorded.snapshot).toHaveLength(SNAPSHOT_COLUMNS);

    for (const [index, expected] of recorded.snapshot.entries()) {
      const actual = snapshotEnemies(index);
      // The verbatim columns compare row by row, so a failure names the enemy
      // that moved and what it moved to.
      if (index < SNAPSHOT_VERBATIM) {
        expect(actual.verbatim, `column ${index} enemies`).toEqual(expected.verbatim);
      }
      expect(
        {
          seed: actual.seed,
          rows: actual.rows,
          enemies: actual.enemies,
          digest: actual.digest,
          // Bands 1 and 2 on their own (Phase 3D ground rule 3): the full
          // digest moves whenever a band above gains a platform type, and
          // this is the half of the column that may never move again.
          lowDigest: actual.lowDigest,
        },
        `column ${index}`,
      ).toEqual({
        seed: expected.seed,
        rows: expected.rows,
        enemies: expected.enemies,
        digest: expected.digest,
        lowDigest: expected.lowDigest,
      });
    }
  });

  it("covers enough enemies to be worth asserting", () => {
    const total = recorded.snapshot.reduce((sum, column) => sum + column.enemies, 0);
    expect(total).toBeGreaterThanOrEqual(10_000);

    // All four types and both sides appear in the columns kept whole, or the
    // check is thinner than it looks.
    const verbatim = recorded.snapshot.flatMap((column) => column.verbatim ?? []);
    expect(new Set(verbatim.map((row) => row[1])).size).toBe(4);
    expect(new Set(verbatim.map((row) => row[2])).size).toBe(2);
  });
});
