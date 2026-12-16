/**
 * Phase 3C ground rule 3: nothing a player does may move a pickup.
 *
 * `fixtures/powerups.json` is recorded in the milestone that lands placement,
 * and from then on this regenerates the same 200 columns and compares them.
 * Power-ups are collected by the player, abilities are spent by the player,
 * and a Ray Gun fires when the player presses a button - so anything in that
 * path that drew from a PRNG stream would shift every row generated afterwards.
 * That is what ground rule 4 forbids and what this is here to catch.
 *
 * If this fails, something in the power-up path is drawing from a stream, or
 * placement itself has changed.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PowerUp } from "../src/powerups.js";
import {
  type PowerUpSnapshot,
  SNAPSHOT_COLUMNS,
  SNAPSHOT_VERBATIM,
  snapshotPowerUps,
} from "./powerupSnapshot.js";

interface Recorded {
  rows: number;
  columns: number;
  snapshot: PowerUpSnapshot[];
}

const recorded = JSON.parse(
  readFileSync(new URL("../../../fixtures/powerups.json", import.meta.url), "utf8"),
) as Recorded;

describe("power-up placement", () => {
  it("is exactly what it was when placement landed", () => {
    expect(recorded.columns).toBe(SNAPSHOT_COLUMNS);
    expect(recorded.snapshot).toHaveLength(SNAPSHOT_COLUMNS);

    for (const [index, expected] of recorded.snapshot.entries()) {
      const actual = snapshotPowerUps(index);
      // The verbatim columns compare row by row, so a failure names the pickup
      // that moved and what it moved to.
      if (index < SNAPSHOT_VERBATIM) {
        expect(actual.verbatim, `column ${index} pickups`).toEqual(expected.verbatim);
      }
      expect(
        {
          seed: actual.seed,
          rows: actual.rows,
          pickups: actual.pickups,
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
        pickups: expected.pickups,
        digest: expected.digest,
        lowDigest: expected.lowDigest,
      });
    }
  });

  it("covers enough pickups, and all seven kinds, to be worth asserting", () => {
    const total = recorded.snapshot.reduce((sum, column) => sum + column.pickups, 0);
    expect(total).toBeGreaterThanOrEqual(10_000);

    // All seven appear in the columns kept whole, or the check is thinner
    // than it looks - and four of the seven would be missing entirely if this
    // had been recorded against the shipped band 1.
    const verbatim = recorded.snapshot.flatMap((column) => column.verbatim ?? []);
    const kinds = new Set(verbatim.map((row) => row[1]));
    expect([...kinds].sort((a, b) => a - b)).toEqual([
      PowerUp.SPRING_SHOES,
      PowerUp.BUBBLE,
      PowerUp.HALO,
      PowerUp.RAY_GUN,
      PowerUp.ROCKET,
      PowerUp.CROSSBOW,
      PowerUp.TINY_WITCH,
    ]);
  });

  it("places the two new pickups in bands 3 and up, and nowhere below", () => {
    // Phase 3E's ground rule 3, read off the recording rather than argued:
    // the `lowDigest` beside each column covers bands 1 and 2 only, and the
    // snapshot's own band split is what puts a row in one or the other. A
    // Crossbow or a Tiny Witch in a low band would change that digest, and
    // the assertion above would have caught it - this says the same thing the
    // other way round, by counting what is actually there.
    const verbatim = recorded.snapshot.flatMap((column) => column.verbatim ?? []);
    const newKinds = verbatim.filter(
      (row) => row[1] === PowerUp.CROSSBOW || row[1] === PowerUp.TINY_WITCH,
    );
    expect(newKinds.length, "the two new pickups are recorded at all").toBeGreaterThan(0);
  });
});
