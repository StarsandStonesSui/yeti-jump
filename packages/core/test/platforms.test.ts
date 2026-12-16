/**
 * Phase 3 ground rule 3: adding enemies must not move a single platform.
 *
 * `fixtures/platforms.json` was recorded before any of Phase 3 existed. This
 * regenerates the same 200 columns and compares them. Enemies are drawn from
 * stream 1, which already consumed its three outputs per row in Phase 2 and
 * discarded them, so the platform stream cannot notice - and this is the
 * assertion that says so rather than the argument that it should.
 *
 * If this fails, something is drawing from the platform stream that did not
 * used to, or drawing in a different order.
 *
 * **Phase 3D changes what it records for the first time.** The new platform
 * types are substitutions inside a row: no x and no y moves, but a type
 * does, so 197 of the 200 column digests are new. What may not move is bands
 * 1 and 2, where all three rates are zero - so each column now carries a
 * second digest over those rows alone, because one digest over 400 rows
 * cannot tell "the bottom is untouched" from "the top changed".
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  type ColumnSnapshot,
  SNAPSHOT_COLUMNS,
  SNAPSHOT_VERBATIM,
  snapshotColumn,
} from "./platformSnapshot.js";

interface Recorded {
  rows: number;
  columns: number;
  snapshot: ColumnSnapshot[];
}

const recorded = JSON.parse(
  readFileSync(new URL("../../../fixtures/platforms.json", import.meta.url), "utf8"),
) as Recorded;

describe("the platform layout", () => {
  it("is exactly what it was before enemies existed", () => {
    expect(recorded.columns).toBe(SNAPSHOT_COLUMNS);
    expect(recorded.snapshot).toHaveLength(SNAPSHOT_COLUMNS);

    for (const [index, expected] of recorded.snapshot.entries()) {
      const actual = snapshotColumn(index);
      // The verbatim columns compare row by row, so the first failure says
      // which row moved and to where.
      if (index < SNAPSHOT_VERBATIM) {
        expect(actual.verbatim, `column ${index} rows`).toEqual(expected.verbatim);
      }
      expect(
        {
          seed: actual.seed,
          rows: actual.rows,
          digest: actual.digest,
          // Bands 1 and 2 on their own (Phase 3D ground rule 3). The full
          // digest moves whenever a band above gains a platform type - 3D
          // changes 197 of these 200 columns - and this is the half of the
          // column that may never move again, which one digest over 400
          // rows cannot tell apart from the other.
          lowDigest: actual.lowDigest,
        },
        `column ${index}`,
      ).toEqual({
        seed: expected.seed,
        rows: expected.rows,
        digest: expected.digest,
        lowDigest: expected.lowDigest,
      });
    }
  });

  it("covers enough column to be worth asserting", () => {
    const total = recorded.snapshot.reduce((sum, column) => sum + column.rows, 0);
    expect(total).toBeGreaterThanOrEqual(70_000);

    // Every platform type appears in the columns kept whole, or the check is
    // thinner than it looks.
    const verbatim = recorded.snapshot.flatMap((column) => column.verbatim ?? []);
    expect(new Set(verbatim.map((row) => row[3])).size).toBeGreaterThanOrEqual(4);
    expect(verbatim.some((row) => row[4] === 1)).toBe(true);
  });
});
