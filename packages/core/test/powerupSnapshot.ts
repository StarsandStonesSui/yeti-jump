/**
 * A record of where every pickup stands, for Phase 3C ground rule 3.
 *
 * The third of the three. `platformSnapshot.ts` came first in 3A,
 * `enemySnapshot.ts` in 3B, and this is the same instrument pointed at the
 * power-up stream - recorded in the milestone that lands placement, so that
 * from here on a change to any later milestone can be compared rather than
 * argued about.
 *
 * It records **row index and pickup type**, which is everything `pickPowerUp`
 * decides, and nothing about whether a pickup was collected - because that is
 * what the player does, and this is what must not move underneath them. Per
 * column it keeps a digest, with the first few columns kept whole so a failure
 * can be looked at.
 *
 * It runs against the **same 200 seeds** as the platform and enemy snapshots,
 * so all three describe the same columns: if one moves and the others do not,
 * the trio says which stream drifted.
 */
import { createHash } from "node:crypto";
import { Column } from "../src/column.js";
import { bandIndexForY } from "../src/constants.js";
import { PowerUp } from "../src/powerups.js";
import { SNAPSHOT_COLUMNS, SNAPSHOT_ROWS, SNAPSHOT_VERBATIM, snapshotSeed } from "./platformSnapshot.js";
import { TEST_BANDS_PICKUPS, testSource } from "./source.js";

export { SNAPSHOT_COLUMNS, SNAPSHOT_ROWS, SNAPSHOT_VERBATIM, snapshotSeed };

export interface PowerUpSnapshot {
  seed: string;
  /** Rows walked, whether or not they carried a pickup. */
  rows: number;
  /** Rows that carried one. Recorded so a fixture of empty columns is obvious. */
  pickups: number;
  digest: string;
  /** The same digest over bands 1 and 2 only (Phase 3D ground rule 3). */
  lowDigest: string;
  /** Present only for the first few columns: [row, pickup]. */
  verbatim?: [number, number][];
}

/**
 * The dense table, deliberately, and for one more reason than the enemy
 * snapshot had.
 *
 * The shipped table places sixty pickups per thousand eligible rungs, so 400
 * rows of a real column carry about twenty - thin. Worse, **band 1 weights the
 * Ray Gun and the Rocket at zero**, and 400 rows is band 1 and a little of
 * band 2, so a fixture recorded against the shipped table would pin nothing
 * at all about two of the five pickups. `TEST_BANDS_PICKUPS` turns every band
 * up to 400 per thousand with all five equally weighted, and turns enemies
 * **off** - a rung with an enemy carries no pickup (decision D), so leaving
 * them on would hide most of this behind the enemy stream.
 */
export const snapshotPowerUps = (index: number): PowerUpSnapshot => {
  const seed = snapshotSeed(index);
  const column = new Column(testSource(seed, { bands: TEST_BANDS_PICKUPS }));
  const packed: string[] = [];
  const low: string[] = [];
  const verbatim: [number, number][] = [];
  let rows = 0;

  for (let row = 0; row < SNAPSHOT_ROWS; row += 1) {
    if (!column.ensureRow(row)) break;
    if (row > column.topIndex) break; // the summit ended the column
    rows += 1;
    const { pickup, y } = column.rowAt(row);
    if (pickup === PowerUp.NONE) continue;
    const line = `${row},${pickup}`;
    packed.push(line);
    if (bandIndexForY(y) <= 1) low.push(line);
    if (index < SNAPSHOT_VERBATIM) verbatim.push([row, pickup]);
  }

  return {
    seed,
    rows,
    pickups: packed.length,
    digest: createHash("sha256").update(packed.join(";")).digest("hex"),
    lowDigest: createHash("sha256").update(low.join(";")).digest("hex"),
    ...(index < SNAPSHOT_VERBATIM ? { verbatim } : {}),
  };
};

export const snapshotAllPowerUps = (): PowerUpSnapshot[] => {
  const out: PowerUpSnapshot[] = [];
  for (let index = 0; index < SNAPSHOT_COLUMNS; index += 1) out.push(snapshotPowerUps(index));
  return out;
};
