/**
 * Tiling seam detection (amendment 2 section 4.3).
 *
 * Every tiling layer must loop with no visible seam. This is the single most
 * common failure in commissioned game art, and it must be verified rather than
 * trusted: a seam that ships is far more expensive to fix than one caught on
 * delivery.
 *
 * Pure arithmetic over pixel rows, so the same code backs both the unit tests
 * and the `pnpm check:tiles` tool.
 */

/** Mean absolute difference between two RGBA rows, on a 0-255 scale. */
export const rowDifference = (a: ArrayLike<number>, b: ArrayLike<number>): number => {
  const length = Math.min(a.length, b.length);
  if (length === 0) return 0;
  let total = 0;
  for (let i = 0; i < length; i += 1) total += Math.abs((a[i] as number) - (b[i] as number));
  return total / length;
};

export interface SeamRows {
  /** The tile's first row, and the one below it. */
  readonly first: ArrayLike<number>;
  readonly second: ArrayLike<number>;
  /** The tile's last row, and the one above it. */
  readonly last: ArrayLike<number>;
  readonly penultimate: ArrayLike<number>;
}

export interface SeamReport {
  /** How far the last row is from the first: the join itself. */
  readonly joinDelta: number;
  /** How that join compares with the ordinary change from row to row. */
  readonly neighbourDelta: number;
  readonly ratio: number;
  readonly seamless: boolean;
  readonly reason: string;
}

/** An absolute join difference below this is invisible whatever the content. */
export const JOIN_TOLERANCE = 6;
/** Above the tolerance, the join may not be much sharper than the rows either side. */
export const RATIO_TOLERANCE = 2.5;

export const seamReport = (rows: SeamRows): SeamReport => {
  const joinDelta = rowDifference(rows.last, rows.first);
  const neighbourDelta =
    (rowDifference(rows.first, rows.second) + rowDifference(rows.penultimate, rows.last)) / 2;
  const ratio = neighbourDelta === 0 ? (joinDelta === 0 ? 0 : Infinity) : joinDelta / neighbourDelta;

  if (joinDelta <= JOIN_TOLERANCE) {
    return { joinDelta, neighbourDelta, ratio, seamless: true, reason: "join is within tolerance" };
  }
  if (ratio <= RATIO_TOLERANCE) {
    return {
      joinDelta,
      neighbourDelta,
      ratio,
      seamless: true,
      reason: "join is no sharper than the rows either side of it",
    };
  }
  return {
    joinDelta,
    neighbourDelta,
    ratio,
    seamless: false,
    reason: `join differs by ${joinDelta.toFixed(1)}, ${ratio.toFixed(1)}x the surrounding change`,
  };
};
