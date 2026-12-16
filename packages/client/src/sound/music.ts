/**
 * Which track plays, and when (prompt M1, milestone 2).
 *
 * The engine knows how to make a track audible; this knows which one it
 * should be. The split is the same one `observer.ts` has from `engine.ts`, and
 * it exists for the same reason: every rule below can then be asked of a fake
 * output that just records the calls, rather than of a browser.
 *
 * Five rules hold it together.
 *
 * - **A band's music is asked for only once the client has been told about
 *   that band** (amendment 4.2.2, ground rule 4). The director never sees a
 *   band count and never computes a slug: it asks `slugFor`, which answers
 *   `""` for a band the server has not mentioned, and `topKnownBand`, which
 *   grows as the climb does. Starfield's track is therefore asked for only
 *   once the summit band has arrived, without anything here knowing that
 *   Starfield is the summit, or that there is a Starfield.
 * - **Music only moves up.** The track is the highest band reached in this
 *   run, not the band the climber is in, so a bounce across a boundary never
 *   swaps tracks back and forth.
 * - **Nothing is fetched while it cannot be heard** (ground rule 7). Muted or
 *   music at zero, and the director asks for nothing at all.
 * - **A track that is not ready yet changes nothing.** `playMusic` on a track
 *   still decoding is a no-op, and the director asks again on its next tick,
 *   which is exactly "keep the current track playing and crossfade as soon as
 *   it is ready".
 * - **It never reads or writes simulation state.** It is given a height in
 *   metres, which the renderer already has, and that is all.
 */
import { BAND_METRES } from "@cosmic-jump/core";
import { PREFETCH_FRACTION } from "../scene/assets.js";
import type { MusicOutput } from "./engine.js";

/** How long a band change takes, in seconds. */
export const CROSSFADE_SECONDS = 3;
/** What the music rides at under a result screen. */
export const RESULT_DUCK = 0.4;
/** How long the dip takes, in seconds. */
export const DUCK_SECONDS = 1;

export interface MusicDeps {
  readonly output: MusicOutput;
  /**
   * A band's opaque scene slug, or `""` if the client has not been told about
   * that band yet. The same answer the art loader works from.
   */
  readonly slugFor: (band: number) => string;
  /** The highest band the client has heard of; -1 before the first chunk. */
  readonly topKnownBand: () => number;
}

export class MusicDirector {
  /** The highest band reached this run. Music never goes below it. */
  private highest = 0;

  constructor(private readonly deps: MusicDeps) {}

  /** The highest band reached this run. For the tests and nothing else. */
  get band(): number {
    return this.highest;
  }

  /**
   * A new run, or back to the start screen: the bottom band again.
   *
   * The crossfade is the ordinary one, so a player pressing Climb again hears
   * the summit give way to the foothills over three seconds rather than
   * being cut off.
   */
  rewind(): void {
    this.highest = 0;
    this.deps.output.duckMusic(1, DUCK_SECONDS);
    this.follow(0);
  }

  /**
   * Called a few times a second with the climber's altitude.
   *
   * Not once a frame, and not from the simulation loop: music changes over
   * three seconds, so frame precision buys nothing and the frame budget is
   * the one thing the climb cannot spare (DECISIONS.md, the frame-rate rule).
   */
  atMetres(metres: number): void {
    const { output } = this.deps;
    // Before the first tap, or with music off, nothing is asked for at all -
    // not the band being climbed and not the one above it (ground rules 5 and
    // 7). Said here rather than only in `follow`, because the prefetch below
    // reaches the output directly.
    if (!output.musicReady || !output.musicAudible) return;
    const top = this.deps.topKnownBand();
    if (top < 0) return;
    const here = Math.max(0, Math.min(top, Math.floor(metres / BAND_METRES)));
    if (here > this.highest) this.highest = here;
    this.follow(this.highest);

    /**
     * The next band's track, prefetched where its art is prefetched.
     *
     * The same fraction on purpose: that point was chosen because it is far
     * enough ahead that the art is decoded before the player arrives and
     * late enough that a run which ends below it never pays for it. A
     * 1.8 MB track has exactly the same shape of cost.
     */
    const through = (metres - this.highest * BAND_METRES) / BAND_METRES;
    if (through >= PREFETCH_FRACTION && this.highest < top) {
      const next = this.deps.slugFor(this.highest + 1);
      if (next !== "") output.prepareMusic(next);
    }
  }

  /** A run ended: the music dips and carries on under the result screen. */
  ducked(on: boolean): void {
    this.deps.output.duckMusic(on ? RESULT_DUCK : 1, DUCK_SECONDS);
  }

  /** The tab went away, or came back. */
  hidden(): void {
    this.deps.output.pauseMusic();
  }

  shown(): void {
    this.deps.output.resumeMusic();
  }

  /**
   * Asks for a band's track, and plays it if it is there.
   *
   * Idempotent and cheap, because it is called on every tick: the engine
   * returns at once for a slug already playing, already resident or already
   * in flight. The retry is the whole mechanism by which a band reached
   * before its music arrived still gets its music.
   */
  private follow(band: number): void {
    const { output, slugFor } = this.deps;
    if (!output.musicReady || !output.musicAudible) return;
    const slug = slugFor(band);
    if (slug === "") return;
    if (output.musicPlaying === slug) return;
    if (output.musicResident.includes(slug)) {
      output.playMusic(slug, output.musicPlaying === null ? 0 : CROSSFADE_SECONDS);
      return;
    }
    output.prepareMusic(slug);
  }

  /**
   * The tick. Called on a timer with whatever the game is showing, so the
   * one place that knows about screens is the page and not this.
   *
   * Off the climb it still runs, and still asks: that is what starts the
   * music on the start screen, and what picks the track up again after a
   * player who had turned music off turns it back on.
   */
  tick(metres: number, climbing: boolean): void {
    if (climbing) this.atMetres(metres);
    else this.follow(this.highest);
  }
}
