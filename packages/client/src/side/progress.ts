/**
 * What this device remembers about its own climbing, for the side panels.
 *
 * Three things, and nothing a server has to be asked for: the best height
 * reached in a climb, how many runs have been finished in it, and the names of
 * the bands this device has actually been to. The side panels need all three
 * between runs, and a leaderboard cannot supply any of them - a board holds
 * today's or this month's rows, not "your best, ever, here".
 *
 * **Per climb**, because the climbs are separate contests (amendment 5) and
 * Yeti Jump is a third (amendment 6). A best height from the Cinder Dominion
 * says nothing about the first climb, and "X m to beat #N" is measured against
 * the board of the climb being played, so the height it is measured from has
 * to come from the same climb.
 *
 * **Every access is wrapped**, the way `storage.ts` and `sound/engine.ts` wrap
 * theirs. A browser that refuses storage - private mode, cleared site data, a
 * quota that is full - must land the player on a working game with a panel
 * that shows less, never on a page that threw before it drew a frame. This is
 * the least important thing on the screen and must be the least able to break
 * it.
 *
 * **Nothing here is a claim about anything.** It is not sent anywhere, no
 * score depends on it, and a player who edits it changes what their own panel
 * says and nothing else: a run's height is the tape's, replayed by the
 * verifier, and that is the only number any board reads.
 */

/** One climb's history on this device. */
export interface Progress {
  /** The best height reached in this climb, in metres. */
  readonly best: number;
  /** How many runs have ended in this climb. */
  readonly runs: number;
  /**
   * The name of each band this device has been to, by band index.
   *
   * Kept because a band's name arrives with the chunk whose rows fall in it
   * and is forgotten at the end of every run (`theme.ts`), so without this the
   * tracker could not label the bands a player climbed through yesterday.
   *
   * **Only bands actually reached are written.** A chunk carries the bands
   * ahead of the climber as well as the one they are in, so the write is
   * driven by the height reached and never by what the client has been told.
   */
  readonly bands: Readonly<Record<number, string>>;
}

export const EMPTY: Progress = { best: 0, runs: 0, bands: {} };

/** One key per climb, under the game's own namespace. */
const keyFor = (climb: number): string => `cosmic-jump:progress:${climb}`;

/**
 * How many runs this device has started, across every climb.
 *
 * Its own key rather than a sum of the per-climb counts, because what it is
 * for is the keyboard hint - shown for a player's first three runs and then
 * never again (the desktop panels brief, item 2c) - and learning which keys
 * steer is something that happens once, not once per climb.
 */
const STARTS_KEY = "cosmic-jump:runs-started";

/** How many runs the keyboard hint is shown for. */
export const HINT_RUNS = 3;

const read = (key: string): string | null => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};

const write = (key: string, value: string): void => {
  try {
    localStorage.setItem(key, value);
  } catch {
    // A refused write costs the panel its memory and costs the climb nothing.
  }
};

const asBands = (value: unknown): Record<number, string> => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  const out: Record<number, string> = {};
  for (const [index, name] of Object.entries(value as Record<string, unknown>)) {
    const at = Number(index);
    if (!Number.isInteger(at) || at < 0 || typeof name !== "string") continue;
    // A band's name is drawn as text, never as markup, but it is still
    // truncated here: whatever is in storage is this device's and not the
    // game's, and a panel is not the place to find out how long a string can
    // be.
    out[at] = name.slice(0, 40);
  }
  return out;
};

/** One climb's history. Always answers, with zeroes where it knows nothing. */
export const progressFor = (climb: number): Progress => {
  const raw = read(keyFor(climb));
  if (raw === null) return EMPTY;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const best = typeof parsed.best === "number" && Number.isFinite(parsed.best) ? parsed.best : 0;
    const runs = typeof parsed.runs === "number" && Number.isFinite(parsed.runs) ? parsed.runs : 0;
    return {
      best: Math.max(0, Math.floor(best)),
      runs: Math.max(0, Math.floor(runs)),
      bands: asBands(parsed.bands),
    };
  } catch {
    // Something else wrote this key, or it was truncated. A fresh start is
    // the right answer: the alternative is a panel that cannot be drawn.
    return EMPTY;
  }
};

const save = (climb: number, progress: Progress): void => {
  write(keyFor(climb), JSON.stringify(progress));
};

/**
 * Records a finished run: one more run, and a new best if it beat the old one.
 *
 * Returns what the climb's history is now, and **whether the best moved** -
 * which is what the game-over panel says out loud, and is a question only the
 * thing holding the previous value can answer.
 */
export const recordRun = (
  climb: number,
  metres: number,
): { progress: Progress; newBest: boolean } => {
  const before = progressFor(climb);
  const height = Math.max(0, Math.floor(metres));
  const newBest = height > before.best;
  const progress: Progress = {
    best: newBest ? height : before.best,
    runs: before.runs + 1,
    bands: before.bands,
  };
  save(climb, progress);
  return { progress, newBest };
};

/**
 * Records that a band was **reached**, with the name it goes by.
 *
 * Called from the climb, on the frame the climber first crosses into a band -
 * which is the one moment at which showing that band in the tracker reveals
 * nothing, because they are standing in it.
 */
export const recordBand = (climb: number, index: number, name: string): Progress => {
  const before = progressFor(climb);
  if (index < 0 || name === "" || before.bands[index] === name) return before;
  const progress: Progress = {
    ...before,
    bands: { ...before.bands, [index]: name },
  };
  save(climb, progress);
  return progress;
};

/** How many runs this device has started, for the keyboard hint. */
export const runsStarted = (): number => {
  const raw = Number(read(STARTS_KEY) ?? "0");
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 0;
};

/** One more run started. Returns the new count. */
export const noteRunStarted = (): number => {
  const next = runsStarted() + 1;
  write(STARTS_KEY, String(next));
  return next;
};
