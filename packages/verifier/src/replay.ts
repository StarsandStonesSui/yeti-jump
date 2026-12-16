/**
 * Replaying an open run, over and over, without replaying it from scratch
 * (amendment 4.1.6 v1.2, owner decision D12 Option B, Phase 3C).
 *
 * **Why every chunk request now costs a replay.** Progressive reveal as 1.1
 * specified it is only a rate limit: a client could walk the chunk route
 * upwards as fast as the network allowed, collect the whole column and solve
 * it offline. The server closes that by refusing any chunk beyond the player's
 * real height plus the prefetch - and the only statement about height it can
 * trust is the tape, replayed here. A claimed altitude is a number the client
 * chose.
 *
 * **Why it is incremental.** A full replay per chunk request is O(frames), and
 * a climb asks for a chunk every few seconds, so the server work over a long
 * run is quadratic in its length - amendment 4 names this as open question 8
 * and declines to specify an answer. The answer is that each request's tape is
 * almost always the last one with more frames on the end, so the replay is
 * kept and resumed. `TapeRunner` is the same engine the submission replay uses,
 * so resuming is not a second simulation to keep in step with the first.
 *
 * **When it is not.** A tape whose prefix differs from what was already
 * consumed is a different run: the state in hand is for a climb that did not
 * happen. That is `TAPE_REWRITE`, it is recorded, and the replay starts again
 * from frame zero - which is both the honest answer and the safe one.
 */
import { PREFETCH_CHUNKS, ROWS_PER_CHUNK, TapeRunner, chunkOf } from "@cosmic-jump/core";
import { ROCKET_FRAMES, ROCKET_RISE_PX } from "@cosmic-jump/core";
import type { BandParams } from "@cosmic-jump/bands";
import type { ServerColumn } from "./column.js";

/**
 * How many chunks a Rocket's burst may run ahead of the player's own height.
 *
 * Amendment 4.5.4 computes seven at a nominal 78 px rung spacing. The bound
 * has to hold for the **tightest** spacing a band can place, because a bound
 * that is too tight refuses an honest client: 78 less the full 22 px of jitter
 * is 56, which fits `ceil(2000 / (6 x 56))` = 6 chunks of column into the
 * burst's fixed 2,000 px. Derived from the table rather than written down, so
 * a band that tightened its spacing could not silently break it.
 */
export const rocketBurstChunks = (bands: readonly BandParams[]): number => {
  const tightest = bands.reduce(
    (least, band) => Math.min(least, band.spacing - band.jitter),
    Number.POSITIVE_INFINITY,
  );
  if (!Number.isFinite(tightest) || tightest <= 0) return 0;
  return Math.ceil(ROCKET_RISE_PX / (ROWS_PER_CHUNK * tightest));
};

export interface Bound {
  /** The highest chunk index this tape entitles the client to. */
  readonly allowed: number;
  /** The highest row the replay says the player reached. */
  readonly highestRow: number;
  /** Frames the replay consumed. */
  readonly frames: number;
  /** True when a Rocket was burning at the end of the tape. */
  readonly rocketing: boolean;
  /** True when this tape's prefix contradicted the last one. */
  readonly rewritten: boolean;
  /** True when the replay had to start again rather than resume. */
  readonly restarted: boolean;
}

interface Held {
  runner: TapeRunner;
  /** The steer track consumed so far, so the next prefix can be checked. */
  steer: Int8Array;
  fire: Int8Array;
  factionId: number;
  /** Set once and never cleared: a run that rewrote its tape stays flagged. */
  rewritten: boolean;
  /** Chunk requests refused. Recorded with the run (amendment 4.1.6). */
  refusals: number;
  touchedAt: number;
}

/**
 * How many open runs keep a replay in memory.
 *
 * A held replay is a `Column` of a few hundred rows plus one `SimState`, so
 * the cap is about bounding the worst case rather than about the usual one.
 * Past it the least recently touched is dropped, and the next request for that
 * run replays from zero - slower, never wrong, which is the right way round
 * for a cache to fail.
 */
export const REPLAY_CACHE = 512;

export class ReplayCache {
  private readonly held = new Map<string, Held>();

  constructor(
    private readonly burstChunks: number,
    private readonly limit = REPLAY_CACHE,
  ) {}

  /** For the measurements: how many runs are currently held. */
  get size(): number {
    return this.held.size;
  }

  /** Forgets a run's replay. Called when the run is submitted. */
  forget(runId: string): void {
    this.held.delete(runId);
  }

  /** Whether this run has ever sent a tape whose prefix contradicted the last. */
  rewrote(runId: string): boolean {
    return this.held.get(runId)?.rewritten ?? false;
  }

  /** How many of this run's chunk requests were refused. */
  refusals(runId: string): number {
    return this.held.get(runId)?.refusals ?? 0;
  }

  /** Records a refusal against the run, for the submission to carry. */
  refuse(runId: string): void {
    const entry = this.held.get(runId);
    if (entry) entry.refusals += 1;
  }

  /**
   * Replays `steer` and `fire` for this run and reports what they entitle the
   * client to ask for.
   *
   * The faction is in the tape header and fixed for the run, so a tape that
   * changes it mid-climb is as much a rewrite as one that changes a frame.
   */
  bound(
    runId: string,
    column: ServerColumn,
    steer: Int8Array,
    fire: Int8Array,
    factionId: number,
    at: number,
    /**
     * The run's climb (amendment 5). The service checks the tape against the
     * run before it gets here, so it is the same on every call for one run and
     * a held replay never has to compare it.
     */
    mode = 0,
  ): Bound {
    let entry = this.held.get(runId);
    let rewritten = false;
    let restarted = false;

    if (entry !== undefined && !this.extends(entry, steer, fire, factionId)) {
      rewritten = true;
      entry.rewritten = true;
      this.held.delete(runId);
      const fresh = this.start(runId, column, factionId, at, mode);
      fresh.rewritten = true;
      fresh.refusals = entry.refusals;
      entry = fresh;
      restarted = true;
    }
    if (entry === undefined) {
      entry = this.start(runId, column, factionId, at, mode);
      restarted = true;
    }

    const from = entry.runner.frames;
    entry.runner.advance(steer, fire, from);
    entry.steer = steer;
    entry.fire = fire;
    entry.touchedAt = at;

    const { runner } = entry;
    const rocketing = this.burning(runner, steer.length);
    // **Measured from the furthest row the replay generated, not from the row
    // the player stands on**, and the difference is not slack - it is the
    // honest client's own horizon, reproduced exactly.
    //
    // A client's `pump` asks for `currentChunk + PREFETCH_CHUNKS`, where
    // `currentChunk` is the chunk its column is **generating into**. The
    // column generates a screen and a margin above the camera, and the camera
    // sits 288 px below the player, so generation legitimately runs two to
    // three chunks ahead of the climber. Bounding on the player's own row,
    // which is what the brief says in so many words, refuses a climber at
    // 74 frames the chunk their own column already needs - and the same
    // milestone asks for a hundred honest runs with zero refusals.
    //
    // This replay generates the same rows the client's column does, from the
    // same tape, so `currentChunk` here **is** the client's. There is no
    // fudge factor and nothing to tune: a client that asks beyond its own
    // horizon is asking for a chunk its column has no use for.
    const reach = this.column(runner) + PREFETCH_CHUNKS;
    return {
      allowed: reach + (rocketing ? this.burstChunks : 0),
      highestRow: runner.highestRow,
      frames: runner.frames,
      rocketing,
      rewritten: rewritten || entry.rewritten,
      restarted,
    };
  }

  /**
   * The chunk the replay's column is generating into, which is the same chunk
   * the honest client's column is generating into.
   */
  private column(runner: TapeRunner): number {
    return Math.max(runner.column.currentChunk, chunkOf(runner.highestRow));
  }

  /**
   * Whether a Rocket is still burning at the end of the tape.
   *
   * From the **replay's** own record of when each burst started, not from the
   * state: the allowance has to cover the whole burst, and a client asks for
   * its seven chunks on the Rocket's first frame rather than spread over the
   * 250 that follow.
   */
  private burning(runner: TapeRunner, frames: number): boolean {
    const starts = runner.result().rocketFrames;
    const last = starts[starts.length - 1];
    if (last === undefined) return false;
    return frames - last <= ROCKET_FRAMES;
  }

  private start(
    runId: string,
    column: ServerColumn,
    factionId: number,
    at: number,
    mode = 0,
  ): Held {
    if (this.held.size >= this.limit) {
      const oldest = this.held.keys().next();
      if (!oldest.done) this.held.delete(oldest.value);
    }
    const entry: Held = {
      runner: new TapeRunner(column.source, factionId, mode),
      steer: new Int8Array(0),
      fire: new Int8Array(0),
      factionId,
      rewritten: false,
      refusals: 0,
      touchedAt: at,
    };
    this.held.set(runId, entry);
    return entry;
  }

  /**
   * Whether this tape is the one already replayed with more frames on the end.
   *
   * Compared frame by frame over the **consumed** prefix rather than over the
   * whole of the last tape: a client may legitimately send the same tape
   * twice, and a run that ended has frames in its tape that the replay stopped
   * short of. Compared on the decoded tracks rather than on the encoded
   * string, because the encoding is run-length: extending a held direction by
   * one frame rewrites the last token of an otherwise identical tape.
   */
  private extends(entry: Held, steer: Int8Array, fire: Int8Array, factionId: number): boolean {
    if (factionId !== entry.factionId) return false;
    const consumed = entry.runner.frames;
    if (steer.length < consumed) return false;
    for (let index = 0; index < consumed; index += 1) {
      if (steer[index] !== entry.steer[index]) return false;
      if ((fire[index] ?? 0) !== (entry.fire[index] ?? 0)) return false;
    }
    return true;
  }
}
