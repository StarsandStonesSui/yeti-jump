/**
 * One run's column, arriving a chunk at a time (amendment 4.1.3, 4.1.8,
 * 4.1.9).
 *
 * This is the client's `ChunkSource`. It never fetches from `chunk()`: the
 * core asks for a chunk in the middle of a frame and must get an answer
 * immediately, so `chunk()` only ever reports what is already in hand and the
 * fetching happens in `pump()`, once a frame, outside the simulation.
 *
 * When a chunk is missing the core refuses the frame and the game pauses. The
 * simulation never sees wall-clock time, so a pause is invisible to it: the
 * tape is the same tape and the trace hash is unaffected.
 *
 * **Every request carries the tape so far** (amendment 4.1.6 v1.2), because the
 * server bounds what it will hand over by replaying it. A refusal is therefore
 * a bug in an honest client rather than a condition to recover from: the server
 * allows exactly the horizon `pump` asks for. So a refusal is logged, the climb
 * shows the buffering state it would show for any missing chunk, and nothing is
 * papered over - a client that carried on without the chunk would be a client
 * whose column disagreed with the server's, which is the one failure this whole
 * route exists to make impossible.
 */
import {
  type ChunkData,
  type ChunkSource,
  PREFETCH_CHUNKS,
  PX_PER_METRE,
  ROCKET_RISE_PX,
  ROWS_PER_CHUNK,
  TICK_HZ,
} from "@cosmic-jump/core";
import { type ChunkKeys, chunkFromWire } from "@cosmic-jump/shared";
import type { Api } from "./api.js";
import { bandIndexForMetres, learnBand, setSummitBand } from "./theme.js";

/** One chunk request, for the development latency log (amendment 4.1.8). */
export interface ChunkTiming {
  index: number;
  /** The frame the request went out on. */
  issuedFrame: number;
  /** The frame the key was in hand, or -1 if it never arrived. */
  arrivedFrame: number;
  roundTripMs: number;
}

export interface LatencyReport {
  requests: number;
  medianMs: number;
  worstMs: number;
  /** Frames the climb spent waiting, which is what the horizon is tuned on. */
  framesWaited: number;
  /** 404s that were not the top of the column. Should always be zero. */
  refusals: number;
}

/**
 * How long a 404'd chunk is left alone before it is asked for again.
 *
 * Wall clock rather than frames, and that is forced rather than chosen: the
 * climb is **paused** while it waits for a chunk, so `state.frame` does not
 * advance and a frame-counted backoff would never expire. `pump` is called
 * every animation frame whether or not the simulation moved, so the clock is
 * the only thing here that is still running. It never reaches the simulation.
 */
const REFUSAL_BACKOFF_MS = 2000;

/**
 * How many 404s for the same chunk before the client stops asking.
 *
 * Three, and then the column is treated as ending there. That is the honest
 * reading of a server that answers 404 three times over six seconds and has
 * never delivered a terminal row: either the column really does end and this
 * server does not say so, or this client is broken. Both are "stop asking and
 * say so" rather than "retry for ever".
 */
const REFUSAL_ATTEMPTS = 3;

export class RunSession implements ChunkSource {
  private readonly held = new Map<number, ChunkData>();
  private readonly inflight = new Set<number>();
  /**
   * Chunks that answered 404, with when they last did and how often.
   *
   * **A 404 is two different answers and the server will not say which**
   * (`service.ts`): "there is nothing above here" and "that chunk is refused"
   * are deliberately indistinguishable, because a client that could tell them
   * apart could binary-search for the summit. So the client decides from what
   * it already holds - see `pump` and `fetch`.
   */
  private readonly gone = new Map<number, { at: number; attempts: number }>();
  /** The chunk carrying the summit row, once it has arrived. The column's top. */
  private terminalChunk: number | null = null;
  /** Set once the client has stopped asking, either at the top or after refusals. */
  private ended = false;
  /** 404s that were not simply the top of the column. Logged, and reported. */
  private refusals = 0;
  /** The highest chunk index ever asked for. */
  private asked = -1;
  private frame = 0;
  private waitingSince = -1;
  /**
   * The tightest rung spacing any band this run has been told about can place.
   *
   * It sizes a Rocket's chunk burst (4.5.4). Taken from the bands in hand
   * rather than from the band table, which is server-side and must stay there
   * (ground rule 7) - and taking it from a subset is **safe in the only
   * direction that matters**. The server sizes the same burst from the tightest
   * spacing in the whole table, which is at most this one, and a smaller
   * spacing makes a larger burst: so the client's burst can never exceed the
   * allowance the server computed, whatever the bands above turn out to be.
   */
  private tightestSpacing = Number.POSITIVE_INFINITY;

  readonly timings: ChunkTiming[] = [];
  framesWaited = 0;

  /**
   * The tape so far, encoded, for the server to bound the request by
   * (amendment 4.1.6 v1.2). Set once a run is armed; before that there is no
   * climb, and an empty tape is the honest answer.
   *
   * A supplier rather than a value because it is read at the moment of the
   * request, which is the only moment at which "so far" means anything.
   */
  tapeSoFar: () => string = () => "";

  constructor(
    private readonly api: Api,
    readonly runId: string,
    firstChunks: readonly ChunkKeys[],
  ) {
    for (const chunk of firstChunks) this.adopt(chunk);
  }

  /** Whatever is in hand. Never fetches, never waits. */
  chunk(index: number): ChunkData | null {
    return this.held.get(index) ?? null;
  }

  get holding(): number {
    return this.held.size;
  }

  /**
   * True once there is nothing left above the chunks held: either the summit's
   * own chunk is in hand, or the client has given up asking.
   */
  get complete(): boolean {
    return this.ended || (this.terminalChunk !== null && this.held.has(this.terminalChunk));
  }

  /** 404s that were not the top of the column. Zero on an honest run. */
  get refused(): number {
    return this.refusals;
  }

  /**
   * The highest chunk index ever asked for. For the measurements and for the
   * browser suite, which has no other way to see that a Rocket's burst went
   * out: the burst is a fact about the requests rather than about the column.
   */
  get highestAsked(): number {
    return this.asked;
  }

  /**
   * How many chunks a Rocket's burst needs on top of the ordinary horizon
   * (amendment 4.5.4).
   *
   * Derived from the tightest spacing the bands in hand can place, exactly as
   * the verifier derives its allowance from the band table: the burst covers a
   * fixed 2,000 px, and the most column that can fit into it is the most rows
   * the tightest spacing can pack. The amendment's own arithmetic gives seven
   * chunks at a nominal 78 px; the tightest a band can actually place is less
   * than that, so this is larger, and the verifier's is at least as large
   * again.
   */
  get burstChunks(): number {
    if (!Number.isFinite(this.tightestSpacing) || this.tightestSpacing <= 0) return 0;
    return Math.ceil(ROCKET_RISE_PX / (ROWS_PER_CHUNK * this.tightestSpacing));
  }

  private adopt(wire: ChunkKeys): void {
    this.held.set(wire.index, chunkFromWire(wire));
    this.gone.delete(wire.index);

    // A band's look arrives with the chunk whose rows first fall in it, and
    // never before (amendment 4.2.2).
    for (const band of wire.bands) {
      // The tightest rung this run could meet, for a Rocket's burst. The
      // spacing is jittered down by as much as `jitter`, so the floor is the
      // difference rather than the spacing itself.
      const tightest = band.params.spacing - band.params.jitter;
      if (tightest > 0 && tightest < this.tightestSpacing) this.tightestSpacing = tightest;
      learnBand(band.index, {
        name: band.identity.name,
        base: band.identity.base,
        accent: band.identity.accent,
        ...(band.identity.accentAlt === undefined ? {} : { accentAlt: band.identity.accentAlt }),
        platformSet: band.identity.platformSet,
        weather: band.identity.weather,
        scene: band.identity.scene,
      });
    }
    if (wire.terminal !== undefined) {
      this.terminalChunk = wire.index;
      setSummitBand(bandIndexForMetres(Math.floor(-wire.terminal.y / PX_PER_METRE)));
    }
  }

  /**
   * Keeps the horizon full. Called once a frame with the chunk the column is
   * currently generating into; it holds at most `PREFETCH_CHUNKS` beyond it,
   * which is the whole of amendment 4.1.8 - **plus a Rocket's whole burst at
   * once on the frame one starts** (4.5.4).
   *
   * **The top of the column is known rather than discovered.** Once the chunk
   * carrying the summit row is in hand there is nothing above it, so nothing
   * above it is ever asked for. That matters because of what a 404 means: with
   * the ceiling known, the only 404 a correct client can see is the race where
   * it asked for the chunk above the summit's before the summit's arrived - and
   * that index is never asked for a second time.
   */
  pump(currentChunk: number, frame: number, rocketing = false): void {
    this.frame = frame;
    if (this.ended) return;
    const from = Math.max(0, currentChunk);
    const horizon = from + PREFETCH_CHUNKS + (rocketing ? this.burstChunks : 0);
    // Never above the summit's own chunk: there is no column up there.
    const wanted = this.terminalChunk === null ? horizon : Math.min(horizon, this.terminalChunk);
    const now = performance.now();
    for (let index = from; index <= wanted; index += 1) {
      if (this.held.has(index) || this.inflight.has(index)) continue;
      const refused = this.gone.get(index);
      if (refused !== undefined && now - refused.at < REFUSAL_BACKOFF_MS) continue;
      this.fetch(index);
    }
  }

  /**
   * A 404, which is either the top of the column or a refusal and the server
   * will not say which (`service.ts`, deliberately).
   *
   * Asked for again once, after a backoff. If it answers 404 again it is
   * **reported as a refusal**, because by then the benign reading has been
   * ruled out: the only honest 404 is the race above the summit, and the chunk
   * that carries the summit has had two seconds to arrive and close the
   * ceiling. The climb goes on showing the buffering state it shows for any
   * chunk it does not have, which is the whole of "log it and never desync" -
   * a client that invented the column instead would be a client the server
   * could not verify.
   */
  private noteGone(index: number): void {
    const before = this.gone.get(index);
    const attempts = (before?.attempts ?? 0) + 1;
    this.gone.set(index, { at: performance.now(), attempts });
    if (attempts === 1) return;

    this.refusals += 1;
    console.warn(
      `cosmic-jump: chunk ${index} refused (attempt ${attempts}). An honest client ` +
        `cannot be refused - the server allows exactly the horizon it asks for - ` +
        `so this is a bug. The climb will buffer rather than carry on without it.`,
    );
    if (attempts < REFUSAL_ATTEMPTS) return;
    // Three 404s over six seconds with no summit row delivered: stop asking.
    this.ended = true;
    console.error(`cosmic-jump: giving up on chunk ${index}; the column ends here as far as this client knows`);
  }

  private fetch(index: number): void {
    this.inflight.add(index);
    if (index > this.asked) this.asked = index;
    const issuedFrame = this.frame;
    const startedAt = performance.now();
    void this.api.chunk(this.runId, index, this.tapeSoFar()).then((result) => {
      this.inflight.delete(index);
      if (result.state === "gone") {
        this.noteGone(index);
        return;
      }
      if (result.state === "unreachable") {
        this.timings.push({ index, issuedFrame, arrivedFrame: -1, roundTripMs: -1 });
        return;
      }
      this.adopt(result.chunk);
      this.timings.push({
        index,
        issuedFrame,
        arrivedFrame: this.frame,
        roundTripMs: Math.round(performance.now() - startedAt),
      });
    });
  }

  /** Called on a frame the simulation could not advance, so a wait is counted. */
  noteWaiting(frame: number): void {
    if (this.waitingSince < 0) this.waitingSince = frame;
  }

  /** Called on a frame that did advance. */
  noteRunning(frame: number): void {
    if (this.waitingSince >= 0) {
      this.framesWaited += Math.max(0, frame - this.waitingSince);
      this.waitingSince = -1;
    }
  }

  /**
   * The development latency log (amendment 4.1.8). `ROWS_PER_CHUNK` and
   * `PREFETCH_CHUNKS` are starting points, and the right values are a
   * measurement that cannot be taken until the route exists under real
   * latency. This is that measurement. It never ships.
   */
  report(): LatencyReport {
    const arrived = this.timings
      .filter((timing) => timing.roundTripMs >= 0)
      .map((timing) => timing.roundTripMs)
      .sort((a, b) => a - b);
    const median = arrived.length === 0 ? 0 : (arrived[arrived.length >> 1] as number);
    return {
      requests: this.timings.length,
      medianMs: median,
      worstMs: arrived.length === 0 ? 0 : (arrived[arrived.length - 1] as number),
      framesWaited: this.framesWaited,
      refusals: this.refusals,
    };
  }

  /** One line, for the console at the end of a climb. Development only. */
  reportLine(): string {
    const { requests, medianMs, worstMs, framesWaited, refusals } = this.report();
    const seconds = (framesWaited / TICK_HZ).toFixed(2);
    const refused = refusals === 0 ? "" : `, ${refusals} REFUSED`;
    return `${requests} chunk requests, median ${medianMs} ms, worst ${worstMs} ms, ${framesWaited} frames buffering (${seconds} s)${refused}`;
  }
}
