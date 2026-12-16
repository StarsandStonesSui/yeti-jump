/**
 * A record of where every platform is, for Phase 3 ground rule 3.
 *
 * Adding enemies must not move a single platform, and the only way to say
 * that with certainty is to write down where they all were before a line of
 * Phase 3 was written and compare afterwards.
 *
 * It records index, x, y, type and spring - everything the platform stream
 * decides - and nothing about enemies, because this is the thing enemies must
 * not disturb. Per column it keeps a digest rather than the rows themselves:
 * 80,000 rows of JSON is a fixture nobody will ever read, and a digest
 * asserts byte-identity just as well. The first few columns are kept whole so
 * that a failure can be looked at rather than only counted.
 */
import { createHash } from "node:crypto";
import { Column } from "../src/column.js";
import { bandIndexForY } from "../src/constants.js";
import { seedOf } from "./helpers.js";
import { testSource } from "./source.js";

/** Far enough up to reach the bands where breakable and vanishing rows live. */
export const SNAPSHOT_ROWS = 400;
export const SNAPSHOT_COLUMNS = 200;
/** Columns kept row by row, so a failure is readable. */
export const SNAPSHOT_VERBATIM = 3;

export const snapshotSeed = (index: number): string => seedOf(`platforms-${index}`);

export interface ColumnSnapshot {
  seed: string;
  rows: number;
  digest: string;
  /**
   * The same digest over **bands 1 and 2 only** (Phase 3D ground rule 3).
   *
   * The full digest necessarily moves when a band above gains a new platform
   * type; what must not move is the bottom of the column, where the new
   * types have a rate of zero. A second digest is the only way to say that
   * about one fixture: without it the two claims - "bands 1 and 2 are
   * untouched" and "bands 3 and up changed" - cannot both be checked.
   */
  lowDigest: string;
  /** Present only for the first few columns. */
  verbatim?: [number, number, number, number, number][];
}

/** Bands 1 and 2, which are indices 0 and 1. */
const isLowBand = (y: number): boolean => bandIndexForY(y) <= 1;

export const snapshotColumn = (index: number): ColumnSnapshot => {
  const seed = snapshotSeed(index);
  const column = new Column(testSource(seed));
  const packed: string[] = [];
  const low: string[] = [];
  const verbatim: [number, number, number, number, number][] = [];

  for (let row = 0; row < SNAPSHOT_ROWS; row += 1) {
    if (!column.ensureRow(row)) break;
    if (row > column.topIndex) break; // the summit ended the column
    const { index: at, x, y, type, spring } = column.rowAt(row);
    const line = `${at},${x},${y},${type},${spring ? 1 : 0}`;
    packed.push(line);
    if (isLowBand(y)) low.push(line);
    if (index < SNAPSHOT_VERBATIM) verbatim.push([at, x, y, type, spring ? 1 : 0]);
  }

  return {
    seed,
    rows: packed.length,
    digest: createHash("sha256").update(packed.join(";")).digest("hex"),
    lowDigest: createHash("sha256").update(low.join(";")).digest("hex"),
    ...(index < SNAPSHOT_VERBATIM ? { verbatim } : {}),
  };
};

export const snapshotAll = (): ColumnSnapshot[] => {
  const out: ColumnSnapshot[] = [];
  for (let index = 0; index < SNAPSHOT_COLUMNS; index += 1) out.push(snapshotColumn(index));
  return out;
};
