/**
 * A record of where every enemy stands, for Phase 3B ground rule 3.
 *
 * Weapons change what happens to an enemy, never where one is. Platforms have
 * had `platformSnapshot.ts` since 3A; this is the same instrument pointed at
 * the enemy stream, written down before a line of 3B existed so that
 * afterwards it can be compared rather than argued about.
 *
 * It records row index, type and side - everything `pickEnemy` decides - and
 * nothing about damage or defeat, because those are the things 3B adds and
 * this is what must not move underneath them. Per column it keeps a digest,
 * with the first few columns kept whole so a failure can be looked at.
 *
 * It runs against the **same 200 seeds** as the platform snapshot, so the two
 * fixtures describe the same columns: if one moves and the other does not,
 * the pair says which stream drifted.
 */
import { createHash } from "node:crypto";
import { Column } from "../src/column.js";
import { bandIndexForY } from "../src/constants.js";
import { SNAPSHOT_COLUMNS, SNAPSHOT_ROWS, SNAPSHOT_VERBATIM, snapshotSeed } from "./platformSnapshot.js";
import { TEST_BANDS_DENSE, testSource } from "./source.js";

export { SNAPSHOT_COLUMNS, SNAPSHOT_ROWS, SNAPSHOT_VERBATIM, snapshotSeed };

export interface EnemySnapshot {
  seed: string;
  /** Rows walked, whether or not they carried an enemy. */
  rows: number;
  /** Rows that carried one. Recorded so a fixture of all-clear columns is obvious. */
  enemies: number;
  digest: string;
  /** The same digest over bands 1 and 2 only (Phase 3D ground rule 3). */
  lowDigest: string;
  /** Present only for the first few columns: [row, type, side]. */
  verbatim?: [number, number, number][];
}

/**
 * The dense table, deliberately. The shipped table puts fifteen enemies per
 * thousand eligible rows in band 1, so 400 rows of a real column carry only a
 * handful - a fixture that would still pass with most of the placement logic
 * deleted. The dense table turns every band up to 300 per thousand and uses
 * all four types, which is what makes this snapshot able to fail.
 */
export const snapshotEnemies = (index: number): EnemySnapshot => {
  const seed = snapshotSeed(index);
  const column = new Column(testSource(seed, { bands: TEST_BANDS_DENSE }));
  const packed: string[] = [];
  const low: string[] = [];
  const verbatim: [number, number, number][] = [];
  let rows = 0;

  for (let row = 0; row < SNAPSHOT_ROWS; row += 1) {
    if (!column.ensureRow(row)) break;
    if (row > column.topIndex) break; // the summit ended the column
    rows += 1;
    const { enemy, y } = column.rowAt(row);
    if (enemy === null) continue;
    const line = `${row},${enemy.type},${enemy.side}`;
    packed.push(line);
    if (bandIndexForY(y) <= 1) low.push(line);
    if (index < SNAPSHOT_VERBATIM) verbatim.push([row, enemy.type, enemy.side]);
  }

  return {
    seed,
    rows,
    enemies: packed.length,
    digest: createHash("sha256").update(packed.join(";")).digest("hex"),
    lowDigest: createHash("sha256").update(low.join(";")).digest("hex"),
    ...(index < SNAPSHOT_VERBATIM ? { verbatim } : {}),
  };
};

export const snapshotAllEnemies = (): EnemySnapshot[] => {
  const out: EnemySnapshot[] = [];
  for (let index = 0; index < SNAPSHOT_COLUMNS; index += 1) out.push(snapshotEnemies(index));
  return out;
};
