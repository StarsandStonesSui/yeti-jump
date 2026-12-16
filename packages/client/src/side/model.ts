/**
 * What the side panels say, worked out as plain values.
 *
 * Nothing in this file touches the DOM, the network or storage. It is here so
 * that the two rules the panels have to get right can be tested without a
 * browser:
 *
 * - **the tracker never gives the summit away.** The climb is finite and
 *   players are never told how high it goes (amendment 4.2.2), so the strip
 *   shows the bands this player has stood in and one unlabelled "?" above
 *   them. There is no total, no band count and no summit height anywhere in
 *   what comes out of here - and the "?" is always present, so the strip looks
 *   the same shape to somebody one band from the top as to somebody who has
 *   just summited;
 * - **"X m to beat #N" is arithmetic on rows the board already sent.** No
 *   route was added for it: see the note on `toBeat`.
 */

/** One section of the tracker, lowest first. */
export interface TrackerBand {
  /** The band's index, which is also its place up the strip. */
  readonly index: number;
  /**
   * What it is called, or null for a band this device has been to but whose
   * name it no longer holds - a band reached before this device started
   * remembering them.
   */
  readonly name: string | null;
}

export interface Tracker {
  /** The bands the player has stood in, lowest first. Never any others. */
  readonly bands: readonly TrackerBand[];
  /** Where the climber is now, 0 at the foot of the strip and 1 at the top. */
  readonly at: number | null;
  /** Where their best climb reached, on the same scale. */
  readonly best: number | null;
}

export interface TrackerInput {
  /** The height reached in the run on screen, in metres. Null between runs. */
  readonly metres: number | null;
  /** The best height ever reached in this climb, in metres. */
  readonly bestMetres: number;
  /** How tall a band is. The core's own constant, passed in rather than imported. */
  readonly bandMetres: number;
  /** The names this device holds, by band index. */
  readonly names: Readonly<Record<number, string>>;
}

/**
 * The strip, from a height and a best.
 *
 * The number of sections is `reached + 1`, where `reached` is the band the
 * higher of the two heights falls in - so the strip grows as the player does
 * and is **never** longer than where they have been. A player on their first
 * metre gets one section and the "?" above it, which is the whole of what they
 * are entitled to know.
 *
 * The two markers are fractions of the **labelled** part of the strip: 0 is
 * the foot of the lowest band and 1 is the top of the highest **reached**
 * band. The "?" section is drawn above that and no marker can be in it, which
 * is what keeps the marker from implying how much is left.
 */
export const tracker = (input: TrackerInput): Tracker => {
  const { bandMetres } = input;
  const reach = Math.max(input.metres ?? 0, input.bestMetres, 0);
  const top = bandMetres > 0 ? Math.floor(reach / bandMetres) : 0;
  const bands: TrackerBand[] = [];
  for (let index = 0; index <= top; index += 1) {
    bands.push({ index, name: input.names[index] ?? null });
  }
  // The scale is the labelled part: bands 0 to `top` inclusive.
  const span = (top + 1) * bandMetres;
  const place = (metres: number): number =>
    span <= 0 ? 0 : Math.max(0, Math.min(1, metres / span));
  return {
    bands,
    at: input.metres === null ? null : place(input.metres),
    best: input.bestMetres > 0 ? place(input.bestMetres) : null,
  };
};

/** One row of a board, as much of it as this arithmetic needs. */
export interface BoardRow {
  readonly rank: number;
  readonly metres: number;
}

/**
 * "X m to beat #N", or "X m to make the board".
 *
 * **No new route was added for this, and none is needed.** The brief allowed
 * one if the client could not work the line out from what it already has; it
 * can. A board answer carries the listed rows *and* the caller's own row at
 * its true rank, so:
 *
 * - a player **on** the board is measured against the listed row immediately
 *   above theirs, named by its real rank. Where their rank is below the last
 *   listed one - rank 50 against a board of ten - the row immediately above
 *   them that the client can see is the bottom of the list, and the line says
 *   so: "412 m to beat #10" is true, is the next thing worth aiming at, and
 *   names a rank that is really there. It is never a guess at a rank nobody
 *   sent;
 * - a player **not** on the board is measured against the lowest listed score,
 *   from the best height this device remembers, which is what the brief asks
 *   for.
 *
 * Returns null when there is nothing honest to say: an empty board, or a
 * player who is already first.
 */
export const toBeat = (
  rows: readonly BoardRow[],
  mine: BoardRow | null,
  bestMetres: number,
): string | null => {
  if (rows.length === 0) return null;

  if (mine !== null) {
    if (mine.rank <= 1) return null;
    // The listed row immediately above theirs: the highest rank number that is
    // still a better rank than mine.
    let above: BoardRow | null = null;
    for (const row of rows) {
      if (row.rank >= mine.rank) continue;
      if (above === null || row.rank > above.rank) above = row;
    }
    if (above === null) return null;
    const gap = above.metres + 1 - mine.metres;
    if (gap <= 0) return null;
    return `${gap} m to beat #${above.rank}`;
  }

  let lowest: BoardRow | null = null;
  for (const row of rows) {
    if (lowest === null || row.rank > lowest.rank) lowest = row;
  }
  if (lowest === null) return null;
  const gap = lowest.metres + 1 - Math.max(0, bestMetres);
  if (gap <= 0) return "Your best would make the board";
  return `${gap} m to make the board`;
};

/**
 * "12m ago", "2h ago", "3d ago" - how long ago something happened, short
 * enough to sit at the end of a row.
 *
 * **Rounded down, and never "in the future".** A climb's time comes from the
 * server and the reader's clock is their own, so the two can disagree by
 * minutes; a row reading "in 4m ago" would be the clock's fault and would look
 * like the game's. Anything under a minute, and anything the clocks disagree
 * about, reads "just now".
 */
export const ago = (at: number, now: number): string => {
  const seconds = Math.floor((now - at) / 1000);
  if (seconds < 60) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  const weeks = Math.floor(days / 7);
  return `${weeks}w ago`;
};

/** "1,284 m", in the reader's own grouping. */
export const metres = (value: number): string => `${Math.max(0, Math.round(value)).toLocaleString()} m`;

/** "3 runs", "1 run". */
export const runs = (value: number): string => (value === 1 ? "1 run" : `${value} runs`);
